import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { extname, join } from 'path';
import { EstadoFactura, MetodoPago } from '../common/enums';
import { UPLOADS_DIR } from '../common/paths';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { StorageService } from './storage.service';
import { WhatsappService } from './whatsapp.service';
import { WhatsappQueueService } from './whatsapp-queue.service';
import { renderInvoiceHtml } from './invoice.template';

@Injectable()
export class InvoicesService {
  private readonly logger = new Logger(InvoicesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly whatsapp: WhatsappService,
    private readonly cola: WhatsappQueueService,
  ) {}

  /**
   * HTML de la factura de una venta, para que el dispositivo que la necesita
   * (PC o celular) la dibuje y suba la imagen. Ya no se dibuja aqui: eso
   * dependia del Chromium de la app de escritorio, y la idea es que el
   * backend pueda vivir en la nube sin navegador.
   *
   * `huella` identifica exactamente este HTML: al subir la imagen se compara
   * con el HTML de ese momento, y si la venta cambio entre medio (un abono,
   * una correccion) se rechaza en vez de guardar una factura vieja.
   */
  async htmlParaDibujar(saleId: string) {
    const { html, numero } = await this.armarHtml(saleId);
    return { numero, html, huella: huella(html) };
  }

  /** Guarda la imagen PNG que dibujo un dispositivo a partir de htmlParaDibujar(). */
  async guardarImagen(saleId: string, png: Buffer, huellaUsada: string) {
    if (!esPng(png)) throw new BadRequestException('La imagen de la factura debe ser un PNG.');
    const { html, numero } = await this.armarHtml(saleId);
    if (huella(html) !== huellaUsada) {
      throw new ConflictException(
        'La venta cambio mientras se dibujaba la factura. Se va a dibujar de nuevo.',
      );
    }

    // El agente de WhatsApp de la PC busca el archivo por este nombre exacto
    // (ver whatsapp-queue.service.ts): no cambiarlo.
    const url = await this.storage.upload(png, `invoices/${numero}.png`);
    // El ?v= evita que el navegador muestre la imagen anterior (mismo nombre
    // de archivo) cuando la factura se vuelve a dibujar tras un abono.
    return this.prisma.invoice.update({
      where: { saleId },
      data: { pngUrl: `${url}?v=${Date.now()}`, pdfUrl: null, estado: EstadoFactura.GENERADA, ultimoError: null },
    });
  }

  /**
   * La venta cambio (correccion, abono): la imagen guardada ya no la
   * representa. Se borra la referencia para que el proximo dispositivo que
   * la necesite la vuelva a dibujar, en vez de mostrar o enviar una factura
   * con montos viejos.
   */
  async marcarDesactualizada(saleId: string) {
    await this.prisma.invoice.updateMany({
      where: { saleId },
      data: { pngUrl: null, pdfUrl: null, estado: EstadoFactura.PENDIENTE },
    });
  }

  private async armarHtml(saleId: string) {
    const sale = await this.prisma.sale.findUnique({
      where: { id: saleId },
      include: {
        items: true,
        client: true,
        user: { select: { nombre: true } },
        invoice: true,
        payments: true,
      },
    });
    if (!sale) throw new NotFoundException('Venta no encontrada.');
    if (!sale.invoice) throw new NotFoundException('La venta no tiene una factura asociada.');

    const business = await this.getBusinessProfile();
    // El render corre en una pagina "data:text/html" (ver nativo.js ->
    // renderizarParaBackend): no tiene origen ni carpeta propia, asi que una
    // ruta relativa como "/uploads/logo/x.webp" nunca puede cargar - el logo
    // simplemente no aparecia. Se incrusta como base64 para que no dependa
    // de resolver ninguna ruta.
    const logoParaFactura = await this.resolverLogoParaFactura(business.logoUrl);
    const html = renderInvoiceHtml(sale as any, sale.invoice.numero, {
      ...business,
      logoUrl: logoParaFactura,
    });
    return { html, numero: sale.invoice.numero };
  }

  /**
   * Pone la factura de una venta en la cola de envio por WhatsApp y responde
   * al instante. El envio real lo hace WhatsappQueueService en segundo plano,
   * con reintentos. El frontend consulta `whatsappEstado` de la factura para
   * mostrar "en cola" / "enviada" / "error".
   *
   * Si la peticion NO vino de la propia PC (`esPc` en false, ver
   * common/network.util.ts -> esConexionLocal), no se encola para el agente:
   * ese agente pega el mensaje en el WhatsApp Desktop DE LA PC, no tiene
   * ningun sentido si quien pidio el envio esta en su propio celular. En ese
   * caso se devuelve el texto y la imagen para que el propio navegador del
   * celular lo mande (ver respuestaEnvioDirecto).
   */
  async sendWhatsapp(saleId: string, userId: string | undefined, esPc: boolean) {
    const sale = await this.prisma.sale.findUnique({
      where: { id: saleId },
      include: { client: true, invoice: true },
    });
    if (!sale) throw new NotFoundException('Venta no encontrada.');
    if (!sale.client?.telefono) {
      throw new BadRequestException('La venta no tiene un cliente con telefono asociado.');
    }

    const invoice = this.exigirImagen(sale.invoice);

    const business = await this.getBusinessProfile();
    // Siempre de "usted" (nunca "tu"): se ve mas profesional. Al contado el
    // mensaje es breve, sin el monto (ya va en la imagen adjunta) y dando
    // las gracias. A credito se deja el mensaje con el monto: ahi si
    // importa que el cliente vea de una cuanto quedo debiendo.
    const firma = `${business.nombre}\n_un placer al comprar_`;
    const mensaje =
      sale.metodoPago === MetodoPago.CREDITO
        ? `Hola ${sale.client.nombre}, gracias por su compra en ${business.nombre}. Adjuntamos su factura ${invoice.numero} por un total de ${Number(sale.total).toFixed(2)}.`
        : `¡Hola ${sale.client.nombre}! Gracias por su compra. Aquí tiene su factura ${invoice.numero}.\n\n${firma}`;

    if (!esPc) {
      return this.respuestaEnvioDirecto(mensaje, invoice.pngUrl, sale.client.telefono);
    }
    return this.cola.encolar(saleId, mensaje, userId);
  }

  async findBySaleId(saleId: string) {
    const invoice = await this.prisma.invoice.findUnique({ where: { saleId } });
    if (!invoice) throw new NotFoundException('Factura no encontrada.');
    return invoice;
  }

  /**
   * Envia un recordatorio de saldo pendiente por WhatsApp (usado por Cobros).
   * Reusa el mismo agente .ahk que el envio normal de facturas: adjunta el
   * PNG de la factura de la venta (generandolo si hiciera falta) junto con
   * el texto del recordatorio, en vez del link manual wa.me de antes.
   */
  async sendDebtReminder(saleId: string, saldo: number, userId: string | undefined, esPc: boolean) {
    const sale = await this.prisma.sale.findUnique({
      where: { id: saleId },
      include: { client: true, invoice: true },
    });
    if (!sale) throw new NotFoundException('Venta no encontrada.');
    if (!sale.client?.telefono) {
      throw new BadRequestException('El cliente no tiene un telefono registrado.');
    }

    const invoice = this.exigirImagen(sale.invoice);

    const business = await this.getBusinessProfile();
    // De "usted", igual que el mensaje de venta: se ve mas profesional.
    const mensaje =
      `Hola ${sale.client.nombre}, le saludamos de ${business.nombre}. ` +
      `Le recordamos su saldo pendiente de RD$ ${saldo.toFixed(2)} (factura ${invoice.numero}). ` +
      `Cualquier duda, con gusto le ayudamos. ¡Gracias!`;

    if (!esPc) {
      return this.respuestaEnvioDirecto(mensaje, invoice.pngUrl, sale.client.telefono);
    }
    await this.cola.encolar(saleId, mensaje, userId);
    return { ok: true, whatsappEstado: 'EN_COLA' as const };
  }

  /**
   * Cuando quien pide el envio no esta en la propia PC, no tiene sentido
   * encolar para el agente de AutoHotkey (ver comentario en sendWhatsapp):
   * se le devuelve el mensaje y la imagen al frontend para que el navegador
   * del celular lo mande el mismo (Web Share API con el PNG adjunto, o el
   * link wa.me de solo texto como respaldo si el navegador no soporta
   * compartir archivos).
   */
  private respuestaEnvioDirecto(mensaje: string, imagenUrl: string, telefono: string) {
    return { modo: 'directo' as const, mensaje, imagenUrl, telefono };
  }

  /**
   * Convierte el logo (guardado como ruta relativa "/uploads/logo/x.webp")
   * en un data URI base64, para que se vea en la factura. Si ya es una URL
   * absoluta (BACKEND_PUBLIC_URL configurado) se deja tal cual, porque esa
   * si carga bien desde cualquier pagina. Si el archivo no se puede leer, la
   * factura sigue generandose igual, solo que sin logo.
   */
  private async resolverLogoParaFactura(
    logoUrl: string | null | undefined,
  ): Promise<string | null> {
    if (!logoUrl) return null;
    if (/^https?:\/\//i.test(logoUrl)) return logoUrl;

    const relativa = logoUrl.replace(/^\/uploads\//, '');
    const ruta = join(UPLOADS_DIR, relativa);
    try {
      const buffer = await fs.readFile(ruta);
      const ext = extname(ruta).slice(1).toLowerCase() || 'png';
      const mime = ext === 'jpg' ? 'jpeg' : ext;
      return `data:image/${mime};base64,${buffer.toString('base64')}`;
    } catch (error) {
      this.logger.warn(
        `No se pudo leer el logo (${ruta}) para incrustarlo en la factura: ${error}`,
      );
      return null;
    }
  }

  /**
   * El envio necesita la imagen ya dibujada. El frontend la dibuja y sube
   * antes de pedir el envio (ver asegurarImagenFactura en el frontend), asi
   * que esto solo salta si se llama al endpoint sin pasar por la app.
   */
  private exigirImagen<T extends { pngUrl: string | null } | null>(invoice: T): NonNullable<T> & { pngUrl: string } {
    if (!invoice?.pngUrl) {
      throw new BadRequestException(
        'La factura todavia no tiene su imagen. Abrela desde Ventas para que se genere y vuelve a intentarlo.',
      );
    }
    return invoice as NonNullable<T> & { pngUrl: string };
  }

  private async getBusinessProfile() {
    const profile = await this.prisma.businessProfile.findFirst();
    return (
      profile ?? {
        nombre: 'Cafe Shopping',
        logoUrl: null,
        direccion: null,
        identifFiscal: null,
      }
    );
  }

  get integrationsStatus() {
    return {
      whatsapp: this.whatsapp.isConfigured,
    };
  }
}

function huella(html: string): string {
  return createHash('sha256').update(html).digest('hex');
}

/** Firma de los primeros 8 bytes de un PNG: no se guarda cualquier archivo como factura. */
function esPng(buffer: Buffer): boolean {
  return (
    buffer.length > 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  );
}
