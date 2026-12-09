import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2, X } from 'lucide-react';
import { apiUrl, urlConToken } from '../lib/api';
import { generarImagenFactura } from '../lib/facturaImagen';

/** URL final de la imagen (absoluta o servida por el backend), con cache-buster opcional. */
function resolverSrc(pngUrl: string, refreshKey?: number | string) {
  const base = pngUrl.startsWith('http') ? pngUrl : apiUrl(pngUrl);
  const conCacheBuster =
    refreshKey == null ? base : `${base}${base.includes('?') ? '&' : '?'}v=${refreshKey}`;
  return urlConToken(conCacheBuster);
}

/**
 * Visor a pantalla completa de la factura. Clic fuera o Escape para cerrar.
 * Se usa suelto en pantallas que ya tienen su propia miniatura (Transacciones).
 */
export function FacturaLightbox({
  pngUrl,
  refreshKey,
  onClose,
}: {
  pngUrl: string;
  refreshKey?: number | string;
  onClose: () => void;
}) {
  useEffect(() => {
    const alEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', alEscape);
    return () => document.removeEventListener('keydown', alEscape);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-espresso-950/80 p-4"
      onClick={onClose}
    >
      <button
        onClick={onClose}
        className="absolute right-4 top-4 rounded-full bg-white/90 p-2 text-ink shadow-lg transition-colors hover:bg-white"
        aria-label="Cerrar"
      >
        <X size={20} />
      </button>
      <img
        src={resolverSrc(pngUrl, refreshKey)}
        alt="Factura"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[92vh] max-w-full rounded-lg bg-white shadow-2xl"
      />
    </div>
  );
}

/**
 * Miniatura de la factura. Al hacer clic se abre a pantalla completa para
 * leerla bien.
 *
 * Si la venta todavia no tiene imagen (recien creada, o desactualizada tras
 * un abono o una correccion) y se pasa `saleId`, la dibuja este mismo
 * dispositivo, la sube y la muestra (ver lib/facturaImagen.ts).
 */
export function FacturaImagen({
  saleId,
  pngUrl,
  refreshKey,
  className = '',
}: {
  saleId?: string;
  pngUrl?: string | null;
  refreshKey?: number | string;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const [ampliada, setAmpliada] = useState(false);
  const [generada, setGenerada] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    if (pngUrl || !saleId) return;
    let vivo = true;
    setError(false);
    // Si la imagen se invalido (abono) con el componente abierto, no seguir
    // mostrando la que se habia dibujado antes.
    setGenerada(null);
    generarImagenFactura(saleId)
      .then((invoice) => {
        if (!vivo) return;
        setGenerada(invoice.pngUrl ?? null);
        // Que las demas pantallas (lista de ventas, cobros) vean la imagen nueva.
        queryClient.invalidateQueries({ queryKey: ['sale', saleId] });
        queryClient.invalidateQueries({ queryKey: ['sales'] });
      })
      .catch(() => vivo && setError(true));
    return () => {
      vivo = false;
    };
  }, [saleId, pngUrl, intento, queryClient]);

  const src = pngUrl ?? generada;

  if (!src) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-porcelain-300 py-10 text-center text-muted">
        {saleId && !error ? (
          <>
            <Loader2 size={18} className="animate-spin" />
            <p className="text-xs">Generando la factura...</p>
          </>
        ) : (
          <>
            <p className="text-xs">No se pudo generar la imagen de la factura.</p>
            {saleId && (
              <button
                type="button"
                onClick={() => setIntento((n) => n + 1)}
                className="text-xs font-semibold text-copper-600 hover:text-copper-700"
              >
                Reintentar
              </button>
            )}
          </>
        )}
      </div>
    );
  }
  const pngUrlFinal = src;

  return (
    <>
      <img
        src={resolverSrc(pngUrlFinal, refreshKey)}
        alt="Factura"
        onClick={() => setAmpliada(true)}
        className={`cursor-zoom-in rounded-lg border border-porcelain-200 transition-opacity hover:opacity-90 ${className}`}
      />
      {ampliada && (
        <FacturaLightbox pngUrl={pngUrlFinal} refreshKey={refreshKey} onClose={() => setAmpliada(false)} />
      )}
    </>
  );
}
