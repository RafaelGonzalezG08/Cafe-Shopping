import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Gem, ImageOff, ImagePlus, Loader2 } from 'lucide-react';
import { categoriesApi, productsApi } from '../../../api/products.api';
import { apiUrl, urlConToken } from '../../../lib/api';
import { esNube } from '../../../lib/servidor';
import type { Category, Product } from '../../../types';

const urlFoto = (url: string) => urlConToken(url.startsWith('http') ? url : apiUrl(url));

/**
 * Portadas de "Compra por categoria" del catalogo web, vistas como las ve el
 * cliente: cada tarjeta con su foto y un boton para cambiarla. Sin portada
 * propia el catalogo usa la foto de la primera pieza de la categoria (lo
 * mismo que se muestra aqui, marcado como tal).
 *
 * Tambien se puede desde Productos -> Categorias; aqui esta donde se busca al
 * pensar en el catalogo. Solo con la nube: la PC no guarda portadas.
 */
export function PortadasCategorias() {
  const queryClient = useQueryClient();
  const nube = esNube();
  const { data: categorias = [] } = useQuery<Category[]>({
    queryKey: ['categories'],
    queryFn: categoriesApi.list,
    enabled: nube,
  });
  // Mismo criterio que el catalogo (cloud-api/src/catalogo/servicio.ts):
  // piezas activas, con existencia y con foto, en orden de nombre.
  const { data: productos = [] } = useQuery<Product[]>({
    queryKey: ['products', 'activos'],
    queryFn: () => productsApi.list(false),
    enabled: nube,
  });

  const portada = useMutation({
    mutationFn: ({ id, archivo }: { id: string; archivo: File | null }) =>
      archivo ? categoriesApi.subirPortada(id, archivo) : categoriesApi.quitarPortada(id),
    onSuccess: (_d, { archivo }) => {
      toast.success(
        archivo
          ? 'Portada guardada. El catalogo se actualiza solo en unos minutos.'
          : 'Portada quitada: se usa la foto de la primera pieza.',
      );
      queryClient.invalidateQueries({ queryKey: ['categories'] });
    },
    onError: (error: any) => toast.error(error?.response?.data?.message ?? 'No se pudo guardar la portada.'),
  });

  if (!nube) {
    return (
      <p className="text-xs text-muted">
        Las portadas de categoria se manejan desde la nube. Inicia sesion en "La nube" para cambiarlas.
      </p>
    );
  }

  const tarjetas = categorias
    .map((c) => {
      const piezas = productos.filter((p) => p.categoriaId === c.id && p.stock > 0 && p.imageUrl);
      return { ...c, piezas: piezas.length, primeraFoto: piezas[0]?.imageUrl ?? null };
    })
    .filter((c) => c.piezas > 0 || c.portadaUrl);

  if (tarjetas.length === 0) {
    return <p className="text-xs text-muted">Todavia no hay categorias con piezas publicadas.</p>;
  }

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))] gap-3">
      {tarjetas.map((c) => {
        const foto = c.portadaUrl ?? c.primeraFoto;
        const ocupada = portada.isPending && portada.variables?.id === c.id;
        return (
          <div key={c.id} className="flex min-w-0 flex-col overflow-hidden rounded-xl bg-porcelain-100 shadow-neu-sm">
            <div className="relative aspect-[4/3] overflow-hidden bg-porcelain-200">
              {foto ? (
                // absolute: con h-full dentro de una caja con aspect-ratio, la imagen
                // imponia su propio alto y la miniatura salia cuadrada.
                <img src={urlFoto(foto)} alt="" className="absolute inset-0 h-full w-full object-cover" />
              ) : (
                <span className="flex h-full items-center justify-center text-muted">
                  <Gem size={22} />
                </span>
              )}
              {!c.portadaUrl && foto && (
                <span className="absolute left-2 top-2 rounded-full bg-espresso-950/70 px-2 py-0.5 text-[11px] text-white">
                  Foto de la primera pieza
                </span>
              )}
              {ocupada && (
                <span className="absolute inset-0 flex items-center justify-center bg-espresso-950/40 text-white">
                  <Loader2 size={22} className="animate-spin" />
                </span>
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-2 p-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink">{c.nombre}</p>
                <p className="text-xs text-muted">
                  {c.piezas} {c.piezas === 1 ? 'pieza' : 'piezas'}
                </p>
              </div>
              <div className="mt-auto flex gap-1.5">
                <label
                  className={`flex min-h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-copper-600 px-2 text-xs font-semibold text-sobre-acento hover:bg-copper-700 ${
                    portada.isPending ? 'pointer-events-none opacity-60' : ''
                  }`}
                >
                  <ImagePlus size={14} className="shrink-0" />
                  <span className="truncate">{c.portadaUrl ? 'Cambiar foto' : 'Poner foto'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const archivo = e.target.files?.[0];
                      e.target.value = '';
                      if (archivo) portada.mutate({ id: c.id, archivo });
                    }}
                  />
                </label>
                {c.portadaUrl && (
                  <button
                    type="button"
                    onClick={() => portada.mutate({ id: c.id, archivo: null })}
                    disabled={portada.isPending}
                    title="Quitar portada (se usa la foto de la primera pieza)"
                    aria-label={`Quitar portada de ${c.nombre}`}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted shadow-neu-sm hover:bg-porcelain-200 hover:text-ink"
                  >
                    <ImageOff size={14} />
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
