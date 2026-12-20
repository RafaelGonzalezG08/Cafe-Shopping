import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Button } from '../../../components/ui';
import { borrarCacheFotos, elegirPrecarga, infoCacheFotos, precargaActiva } from '../../../lib/fotos';

const tamano = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/**
 * Fotos de productos guardadas en ESTE dispositivo (ver public/sw-fotos.js):
 * cuanto ocupan, borrarlas para liberar espacio y si se bajan todas por
 * adelantado o solo las que se van viendo.
 */
export function FotosDispositivo() {
  const [info, setInfo] = useState<{ fotos: number; bytes: number } | null | undefined>(undefined);
  const [precarga, setPrecarga] = useState(precargaActiva);
  const [borrando, setBorrando] = useState(false);

  const medir = () => infoCacheFotos().then(setInfo, () => setInfo(null));
  useEffect(() => {
    medir();
  }, []);

  async function borrar() {
    setBorrando(true);
    try {
      await borrarCacheFotos();
      toast.success('Fotos borradas de este dispositivo.');
      await medir();
    } catch {
      toast.error('No se pudieron borrar las fotos.');
    } finally {
      setBorrando(false);
    }
  }

  function cambiarPrecarga(activa: boolean) {
    elegirPrecarga(activa);
    setPrecarga(activa);
    toast.success(activa ? 'Las fotos nuevas se bajaran solas en segundo plano.' : 'Solo se guardaran las fotos que se vean.');
  }

  if (info === null) {
    return <p className="text-sm text-muted">Este dispositivo no permite guardar las fotos.</p>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm">
          {info === undefined
            ? 'Calculando...'
            : info.fotos === 0
              ? 'No hay fotos guardadas en este dispositivo.'
              : `${info.fotos} fotos guardadas · ${tamano(info.bytes)}`}
        </p>
        <Button variant="secondary" onClick={borrar} disabled={borrando || !info?.fotos}>
          {borrando ? 'Borrando...' : 'Borrar fotos guardadas'}
        </Button>
      </div>

      <label className="flex cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          checked={precarga}
          onChange={(e) => cambiarPrecarga(e.target.checked)}
          className="mt-0.5 h-4 w-4 accent-copper-600"
        />
        <span className="text-sm">
          Bajar todas las fotos por adelantado
          <span className="block text-xs text-muted">
            Las fotos de productos nuevos se bajan solas en segundo plano. Apagado, solo se guardan las que se van
            viendo (gasta menos datos en el celular). Si esta encendido, despues de borrar se vuelven a bajar.
          </span>
        </span>
      </label>
    </div>
  );
}
