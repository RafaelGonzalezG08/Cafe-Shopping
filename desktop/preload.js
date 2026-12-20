/**
 * Puente minimo entre la interfaz y Electron (contextIsolation activo: la
 * pagina no ve Node ni ipcRenderer, solo lo que se expone aqui).
 *
 * Hoy una sola cosa: los botones de minimizar/maximizar/cerrar los pinta
 * Windows (titleBarOverlay), no la pagina. Para que combinen con la barra de
 * titulo en modo claro Y oscuro, BarraTitulo.tsx manda los colores del tema
 * cada vez que cambia.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cafeShoppingEscritorio', {
  /** @param {{ fondo: string, simbolos: string }} colores en #RRGGBB */
  colorearBarraTitulo: (colores) => ipcRenderer.send('barra-titulo:colores', colores),
  /**
   * Abre WhatsApp Desktop con el chat y el texto listos (whatsapp://); si no
   * esta instalado, el enlace web en el navegador. Sin esto window.open
   * dejaba una ventana de Electron en blanco.
   * @param {{ app: string, web: string }} enlaces
   */
  abrirWhatsapp: (enlaces) => ipcRenderer.invoke('whatsapp:abrir', enlaces),
  /**
   * Envio automatico: deja la factura al agente de AutoHotkey de esta PC (lo
   * que hacia el backend local) y espera su confirmacion.
   * @param {{ telefono: string, mensaje: string, numero: string, png: Uint8Array }} envio
   * @returns {Promise<{ ok: boolean, error?: string }>}
   */
  enviarPorAgente: (envio) => ipcRenderer.invoke('whatsapp:agente', envio),
});
