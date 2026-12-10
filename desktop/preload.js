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
});
