// Envio automatico por WhatsApp desde la app de escritorio cuando trabaja con
// la NUBE.
//
// Con el backend de la PC, el backend dejaba el pedido (.job) en la cola del
// agente de AutoHotkey (send_whatsapp_agent.ahk) y este pegaba la factura en
// WhatsApp Desktop solo. Con la nube eso se corto: la nube no alcanza las
// carpetas de la PC y respondia "envio directo", y la PC abria WhatsApp a
// mano (y encima una ventana en blanco). Pero la app de escritorio SI corre en
// la misma PC que el agente: aqui hace lo que antes hacia el backend (mismo
// formato de .job, ver backend/src/invoices/whatsapp.service.ts).
const { randomUUID } = require('crypto');
const fs = require('fs/promises');
const path = require('path');

/** Lo mismo que esperaba el backend: el agente tiene sus propios tiempos x4 para PCs lentas. */
const ESPERA_MAX_MS = 240000;
const REVISAR_CADA_MS = 1500;
const MAX_BYTES = 8 * 1024 * 1024;
const FIRMA_PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Copia de normalizePhone del backend: el agente busca el chat por +codigo+numero. */
function normalizarTelefono(telefono) {
  const crudo = String(telefono || '').trim();
  const digitos = crudo.replace(/[^0-9]/g, '');
  if (crudo.startsWith('+')) return `+${digitos}`;
  if (digitos.length === 10 && /^(809|829|849)/.test(digitos)) return `+1${digitos}`;
  return `+${digitos}`;
}

/**
 * Deja el pedido al agente y espera su confirmacion.
 * @param {string} uploadsDir carpeta uploads de los datos de la app
 * @param {{ telefono: string, mensaje: string, numero: string, png: Uint8Array }} envio
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
async function enviarPorAgente(uploadsDir, envio) {
  const { telefono, mensaje, numero, png } = envio || {};
  const bytes = png instanceof Uint8Array ? png : null;
  if (!bytes || bytes.length > MAX_BYTES || !FIRMA_PNG.every((b, i) => bytes[i] === b)) {
    return { ok: false, error: 'La imagen de la factura no es valida.' };
  }
  const digitos = String(telefono || '').replace(/\D/g, '');
  if (digitos.length < 7) return { ok: false, error: 'El cliente no tiene un telefono valido.' };
  // El nombre sale de lo que manda la pagina: solo letras, numeros y guiones,
  // para que nunca escriba fuera de la carpeta de facturas.
  const nombre = /^[A-Za-z0-9-]{1,60}$/.test(String(numero)) ? `${numero}.png` : `envio-${randomUUID()}.png`;

  const cola = path.join(uploadsDir, 'whatsapp-queue');
  const resultados = path.join(uploadsDir, 'whatsapp-results');
  const facturas = path.join(uploadsDir, 'invoices');
  await Promise.all([cola, resultados, facturas].map((d) => fs.mkdir(d, { recursive: true })));

  await fs.writeFile(path.join(facturas, nombre), bytes);
  const id = randomUUID();
  // El mensaje va al final: puede tener "=" y saltos de linea (el agente lee hasta el final).
  const pedido = [`phone=${normalizarTelefono(telefono)}`, `filename=${nombre}`, `message=${String(mensaje || '')}`].join('\n');
  // Se escribe con otro nombre y se renombra: el agente nunca ve un .job a medias.
  const temporal = path.join(cola, `${id}.tmp`);
  await fs.writeFile(temporal, pedido, 'utf8');
  await fs.rename(temporal, path.join(cola, `${id}.job`));

  const archivoResultado = path.join(resultados, `${id}.result`);
  const limite = Date.now() + ESPERA_MAX_MS;
  while (Date.now() < limite) {
    try {
      const crudo = await fs.readFile(archivoResultado, 'utf8');
      await fs.unlink(archivoResultado).catch(() => {});
      const linea = crudo.split(/\r?\n/, 1)[0].trim();
      if (linea.startsWith('OK')) return { ok: true };
      return { ok: false, error: linea.replace(/^ERROR:\s*/, '') || 'El agente de WhatsApp reporto un error.' };
    } catch {
      await new Promise((r) => setTimeout(r, REVISAR_CADA_MS));
    }
  }
  // Si el agente no lo tomo, se quita de la cola: si arrancara mas tarde
  // mandaria una factura vieja sin que nadie lo espere.
  await fs.unlink(path.join(cola, `${id}.job`)).catch(() => {});
  return {
    ok: false,
    error: 'El agente de WhatsApp no confirmo el envio a tiempo. Revisa que WhatsApp Desktop este abierto.',
  };
}

module.exports = { enviarPorAgente, normalizarTelefono };
