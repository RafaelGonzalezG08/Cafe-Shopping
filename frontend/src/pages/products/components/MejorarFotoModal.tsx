import { useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { Button, Card } from '../../../components/ui';
import {
  componerEstudio,
  FONDOS,
  mensajeError,
  prepararPieza,
  quitarFondo,
  type FondoEstudio,
} from '../../../lib/mejorarFoto';

/**
 * Antes y despues de "Mejorar foto". Nada cambia hasta que el usuario elige
 * "Usar la mejorada": la foto original queda intacta si la descarta.
 */
export function MejorarFotoModal({
  original,
  onUsar,
  onClose,
}: {
  /** Direccion de la foto actual (archivo nuevo o la guardada). */
  original: string;
  onUsar: (foto: File) => void;
  onClose: () => void;
}) {
  const [fondo, setFondo] = useState<FondoEstudio>('blanco');
  const [error, setError] = useState<string | null>(null);
  const [resultado, setResultado] = useState<{ archivo: File; url: string } | null>(null);
  const pieza = useRef<HTMLCanvasElement | null>(null);

  // Una sola llamada a la nube por foto: cambiar de fondo despues es local.
  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const foto = await (await fetch(original)).blob();
        const sinFondo = await quitarFondo(foto);
        if (!vivo) return;
        pieza.current = await prepararPieza(sinFondo);
        if (vivo) await pintar('blanco');
      } catch (e) {
        // Error de la nube (o sin conexion): su mensaje; si no, el del dispositivo.
        const deLaNube = (e as { isAxiosError?: boolean })?.isAxiosError;
        const texto = deLaNube || !(e instanceof Error) ? await mensajeError(e) : e.message;
        if (vivo) setError(texto);
      }
    })();
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [original]);

  useEffect(() => () => {
    if (resultado) URL.revokeObjectURL(resultado.url);
  }, [resultado]);

  async function pintar(nuevo: FondoEstudio) {
    if (!pieza.current) return;
    setFondo(nuevo);
    const archivo = await componerEstudio(pieza.current, nuevo);
    setResultado({ archivo, url: URL.createObjectURL(archivo) });
  }

  return (
    <div className="capa-modal z-[60]">
      <Card className="hoja max-h-[92vh] w-full max-w-lg overflow-hidden">
        <div className="max-h-[92vh] overflow-y-auto p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-display font-bold text-ink">Mejorar foto</h2>
            <button onClick={onClose} className="btn-icono text-muted hover:bg-porcelain-200" aria-label="Cerrar">
              <X size={18} />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <figure>
              <img src={original} alt="Foto original" className="aspect-square w-full rounded-lg border border-porcelain-200 object-cover" />
              <figcaption className="mt-1 text-center text-xs text-muted">Antes</figcaption>
            </figure>
            <figure>
              {resultado ? (
                <img src={resultado.url} alt="Foto mejorada" className="aspect-square w-full rounded-lg border border-porcelain-200 object-cover" />
              ) : (
                <div className="flex aspect-square w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-porcelain-300 p-3 text-center text-xs text-muted">
                  {error ? (
                    <span className="text-brick-600">{error}</span>
                  ) : (
                    <>
                      <Loader2 size={18} className="animate-spin" />
                      Quitando el fondo...
                    </>
                  )}
                </div>
              )}
              <figcaption className="mt-1 text-center text-xs text-muted">Despues</figcaption>
            </figure>
          </div>

          {resultado && (
            <div className="mt-4">
              <p className="mb-2 text-[13px] font-medium text-muted">Fondo</p>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(FONDOS) as FondoEstudio[]).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => void pintar(f)}
                    aria-pressed={fondo === f}
                    className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm ${
                      fondo === f ? 'border-copper-600 bg-copper-600 text-sobre-acento' : 'border-porcelain-300 text-ink hover:bg-porcelain-200'
                    }`}
                  >
                    <span
                      className="h-4 w-4 rounded-full border border-porcelain-300"
                      style={{ background: `radial-gradient(${FONDOS[f].centro}, ${FONDOS[f].borde})` }}
                    />
                    {FONDOS[f].nombre}
                  </button>
                ))}
              </div>
              <p className="mt-3 text-xs text-muted">
                La pieza no se redibuja: solo se le quita el fondo y se ajusta la luz. Revisa que se vea completa antes
                de usarla.
              </p>
            </div>
          )}

          <div className="mt-5 flex gap-2">
            <Button type="button" variant="secondary" className="flex-1" onClick={onClose}>
              Dejar la original
            </Button>
            <Button type="button" className="flex-1" disabled={!resultado} onClick={() => resultado && onUsar(resultado.archivo)}>
              Usar la mejorada
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
