import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Laptop, LogOut, Smartphone } from 'lucide-react';
import { authApi, type SesionActiva } from '../../../api/auth.api';
import { haceCuanto } from '../../../lib/format';

/**
 * Quien esta usando la app ahora mismo y desde donde. Cada cuenta puede
 * estar abierta en un solo dispositivo; el admin puede cerrar la sesion de
 * otro (ej. un celular que se perdio con la app abierta).
 */
export function UsuariosConectados() {
  const queryClient = useQueryClient();
  const { data: sesiones = [], isLoading } = useQuery<SesionActiva[]>({
    queryKey: ['auth', 'sesiones'],
    queryFn: () => authApi.sesiones(),
    refetchInterval: 30_000,
  });

  const cerrar = useMutation({
    mutationFn: (id: string) => authApi.cerrarSesionDe(id),
    onSuccess: () => {
      toast.success('Sesion cerrada.');
      queryClient.invalidateQueries({ queryKey: ['auth', 'sesiones'] });
    },
  });

  return (
    <div className="mb-4">
      <p className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted">
        <span className="h-2 w-2 rounded-full bg-sage-500" />
        Conectados ahora
      </p>
      {isLoading ? (
        <p className="text-xs text-muted">Cargando...</p>
      ) : sesiones.length === 0 ? (
        <p className="text-xs text-muted">Nadie conectado.</p>
      ) : (
        <div className="divide-y divide-porcelain-200 rounded-lg border border-porcelain-200">
          {sesiones.map((s) => {
            const Icono = /Celular|iPhone/.test(s.dispositivo) ? Smartphone : Laptop;
            return (
              <div key={s.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Icono size={16} className="shrink-0 text-muted" />
                  <div className="min-w-0">
                    <p className="truncate text-ink">
                      {s.usuario.nombre}
                      {s.esActual && <span className="ml-1.5 text-xs text-muted">(tu)</span>}
                    </p>
                    <p className="truncate text-xs text-muted">
                      {s.dispositivo} · {haceCuanto(s.ultimaInteraccion)}
                    </p>
                  </div>
                </div>
                {!s.esActual && (
                  <button
                    type="button"
                    onClick={() => cerrar.mutate(s.id)}
                    disabled={cerrar.isPending}
                    title="Cerrar esta sesion"
                    className="flex shrink-0 items-center gap-1 rounded px-2 py-1 text-xs font-semibold text-brick-600 hover:bg-brick-100"
                  >
                    <LogOut size={13} /> Cerrar
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
