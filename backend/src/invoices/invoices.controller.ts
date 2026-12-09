import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { InvoicesService } from './invoices.service';
import { PrismaService } from '../prisma/prisma.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';

// Una factura a 3x pesa ~100-300 KB; el techo es solo para no aceptar
// cualquier archivo enorme por este endpoint.
const MAX_IMAGEN_FACTURA = 8 * 1024 * 1024;

@ApiTags('invoices')
@ApiBearerAuth()
@Controller('invoices')
@UseGuards(JwtAuthGuard)
export class InvoicesController {
  constructor(
    private readonly invoicesService: InvoicesService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('integrations-status')
  integrationsStatus() {
    return this.invoicesService.integrationsStatus;
  }

  /** HTML de la factura de una venta, para que el dispositivo la dibuje. */
  @Get('venta/:saleId/html')
  htmlParaDibujar(@Param('saleId') saleId: string) {
    return this.invoicesService.htmlParaDibujar(saleId);
  }

  /** Recibe el PNG que dibujo el dispositivo (ver htmlParaDibujar). */
  @Post('venta/:saleId/imagen')
  @UseInterceptors(FileInterceptor('imagen', { limits: { fileSize: MAX_IMAGEN_FACTURA } }))
  guardarImagen(
    @Param('saleId') saleId: string,
    @UploadedFile() imagen: Express.Multer.File | undefined,
    @Body('huella') huella: string | undefined,
  ) {
    if (!imagen) throw new BadRequestException('No se recibio la imagen de la factura.');
    if (!huella) throw new BadRequestException('Falta la huella de la factura.');
    return this.invoicesService.guardarImagen(saleId, imagen.buffer, huella);
  }

  @Get(':id/download')
  async download(
    @Param('id') id: string,
    @Query('format') format: 'png' | 'pdf' = 'png',
    @Res() res: Response,
  ) {
    const invoice = await this.prisma.invoice.findUnique({ where: { id } });
    if (!invoice) throw new NotFoundException('Factura no encontrada.');

    const url = format === 'pdf' ? invoice.pdfUrl : invoice.pngUrl;
    if (!url) {
      throw new NotFoundException(
        'La factura aun no ha sido generada en ese formato. Genera la venta primero.',
      );
    }
    return res.redirect(url);
  }
}
