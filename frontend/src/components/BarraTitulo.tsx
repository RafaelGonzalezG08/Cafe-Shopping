import { useEffect, useState } from 'react';
import { Gem } from 'lucide-react';

/** Mismo valor que ALTO_BARRA_TITULO en desktop/main.js (y --alto-barra en index.css). */
const ALTO_PX = 36;

interface WindowControlsOverlay {
  visible: boolean;
  addEventListener(tipo: 'geometrychange', fn: () => void): void;
  removeEventListener(tipo: 'geometrychange', fn: () => void): void;
}
type ConWco = Navigator & { windowControlsOverlay?: WindowControlsOverlay };

/** Lo que expone desktop/preload.js (solo existe dentro de la app de escritorio). */
type ConEscritorio = Window & {
  cafeShoppingEscritorio?: { colorearBarraTitulo: (c: { fondo: string; simbolos: string }) => void };
};

function barraActiva(): boolean {
  const wco = (navigator as ConWco).windowControlsOverlay;
  if (wco?.visible) return true;
  // Respaldo: Electron en Windows (main.js crea la ventana con titleBarOverlay).
  if (/Electron\//.test(navigator.userAgent) && /Windows/.test(navigator.userAgent)) return true;
  // Solo en desarrollo: ?barra en la URL permite ver la barra desde un navegador.
  return import.meta.env.DEV && new URLSearchParams(window.location.search).has('barra');
}

/** "251 247 248" (variable CSS del tema) -> "#fbf7f8". */
function hexDeVariable(nombre: string): string {
  const rgb = getComputedStyle(document.documentElement).getPropertyValue(nombre).trim().split(/\s+/).map(Number);
  return `#${rgb.map((n) => Math.max(0, Math.min(255, n || 0)).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Barra de titulo propia de la app de escritorio. Electron dibuja los botones
 * de minimizar/maximizar/cerrar encima de la esquina derecha (titleBarOverlay,
 * ver desktop/main.js); aqui va el resto: logo y nombre, y toda la barra es
 * zona de arrastre. No se muestra en el celular ni en un navegador normal.
 *
 * Va en el tono de la barra lateral (neutro), no en rosa: era lo mas
 * llamativo de toda la pantalla, todo el dia. Como los botones los pinta
 * Windows, cada vez que cambia el tema se le mandan los colores nuevos.
 */
export function BarraTitulo() {
  const [activa, setActiva] = useState(barraActiva);

  useEffect(() => {
    const wco = (navigator as ConWco).windowControlsOverlay;
    const actualizar = () => setActiva(barraActiva());
    wco?.addEventListener('geometrychange', actualizar);
    return () => wco?.removeEventListener('geometrychange', actualizar);
  }, []);

  // El resto de la interfaz se corre hacia abajo con esta variable (ver index.css).
  useEffect(() => {
    document.documentElement.classList.toggle('con-barra-titulo', activa);
    return () => document.documentElement.classList.remove('con-barra-titulo');
  }, [activa]);

  // Colores de los botones de Windows = los del tema actual. Se observa la
  // clase .dark del <html> (la cambia useTheme.ts) en vez de depender de quien
  // alterne el tema.
  useEffect(() => {
    const puente = (window as ConEscritorio).cafeShoppingEscritorio;
    if (!activa || !puente) return;
    const avisar = () =>
      puente.colorearBarraTitulo({ fondo: hexDeVariable('--c-porcelain-side'), simbolos: hexDeVariable('--c-ink') });
    avisar();
    const observador = new MutationObserver(avisar);
    observador.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observador.disconnect();
  }, [activa]);

  if (!activa) return null;

  return (
    <div
      className="fixed inset-x-0 top-0 z-[100] flex select-none items-center gap-2 border-b border-borde bg-porcelain-side px-3 text-ink"
      style={{ height: ALTO_PX, WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      <span className="flex h-5 w-5 items-center justify-center rounded-md bg-copper-600 text-sobre-acento">
        <Gem size={12} />
      </span>
      <span className="font-display text-[13px] font-semibold">Cafe Shopping</span>
    </div>
  );
}
