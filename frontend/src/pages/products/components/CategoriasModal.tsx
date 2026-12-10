import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Tag, X, Trash2, Plus, ImagePlus, ImageOff, Gem, Loader2 } from 'lucide-react';
import { Button, Card } from '../../../components/ui';
import { categoriesApi } from '../../../api/products.api';
import type { Category } from '../../../types';
import { apiUrl, urlConToken } from '../../../lib/api';
import { esNube } from '../../../lib/servidor';

/**
 * Administrar categorias: crear nuevas y borrar las que ya no hagan falta.
 * Borrar una no borra los productos, solo los deja sin categoria (ver
 * CategoriesService.remove() en el backend).
 */
export function CategoriasModal({
  categorias,
  esAdmin,
  onClose,
}: {
  categorias: Category[];
  esAdmin: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [nombre, setNombre] = useState('');

  const crear = useMutation({
    mutationFn: () => categoriesApi.create(nombre),
    onSuccess: (data) => {
      const n = data.clasificadas ?? 0;
      toast.success(
        n > 0
          ? `Categoria creada. ${n} pieza${n === 1 ? '' : 's'} clasificada${n === 1 ? '' : 's'}.`
          : 'Categoria creada.',
      );
      setNombre('');
      queryClient.invalidateQueries({ queryKey: ['categories'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
    },
    onError: (error: any) => {
      toast.error(error?.response?.data?.message ?? 'No se pudo crear la categoria.');
    },
  });

  // Portada de cada categoria para el catalogo web ("Compra por categoria").
  // Solo existe en la API en la nube; con el backend de la PC no se muestra.
  const conPortadas = esAdmin && esNube();
  const portada = useMutation({
    mutationFn: ({ id, archivo }: { id: string; archivo: File | null }) =>
      archivo ? categoriesApi.subirPortada(id, archivo) : categoriesApi.quitarPortada(id),
    onSuccess: (_d, { archivo }) => {
      toast.success(archivo ? 'Portada guardada. El catalogo se actualiza en unos minutos.' : 'Portada quitada.');
      queryClient.invalidateQueries({ queryKey: ['categories'] });
    },
    onError: (error: any) => toast.error(error?.response?.data?.message ?? 'No se pudo guardar la portada.'),
  });

  const eliminar = useMutation({
    mutationFn: (id: string) => categoriesApi.delete(id),
    onSuccess: () => {
      toast.success('Categoria eliminada.');
      queryClient.invalidateQueries({ queryKey: ['categories'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
    },
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
      {/* El scroll va en el div de adentro, no en el Card: Chrome no recorta
          la barra de scroll a las esquinas redondeadas cuando overflow y
          border-radius estan en el mismo elemento. */}
      <Card className="max-h-[90vh] w-full max-w-md overflow-hidden shadow-flotante">
        <div className="max-h-[90vh] overflow-y-auto p-5">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-2 font-display text-base font-semibold text-ink">
            <Tag size={16} /> Categorias de joyas
          </h3>
          <button type="button" onClick={onClose} className="rounded p-1 text-muted hover:bg-porcelain-100">
            <X size={16} />
          </button>
        </div>

        {conPortadas && (
          <p className="mb-2 text-xs text-muted">
            La foto de portada es la que ve el cliente en "Compra por categoria" del catalogo web. Si no pones
            una, se usa la foto de la primera pieza.
          </p>
        )}
        <p className="mb-3 text-xs text-muted">
          Cada pieza se clasifica sola: si la primera palabra de su nombre coincide exacto con una categoria
          (ej. "Anillo solitario..." con la categoria "Anillo"), se le asigna automaticamente.
        </p>

        {/* overflow-hidden afuera + scroll adentro: Chrome no recorta la
            barra de scroll a las esquinas redondeadas cuando ambos van en el
            mismo elemento. */}
        <div className="mb-3 max-h-52 overflow-hidden rounded-lg border border-porcelain-200">
          <div className="max-h-52 divide-y divide-porcelain-200 overflow-y-auto">
            {categorias.length === 0 ? (
              <p className="px-3 py-3 text-sm text-muted">Todavia no hay categorias.</p>
            ) : (
              categorias.map((c) => (
                <div key={c.id} className="flex min-w-0 items-center gap-2.5 px-3 py-2 text-sm">
                  {conPortadas && (
                    <span className="flex h-9 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-porcelain-200 text-muted">
                      {c.portadaUrl ? (
                        <img
                          src={urlConToken(c.portadaUrl.startsWith('http') ? c.portadaUrl : apiUrl(c.portadaUrl))}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <Gem size={14} />
                      )}
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate text-ink">{c.nombre}</span>
                  {conPortadas && (
                    <>
                      <label
                        title={c.portadaUrl ? 'Cambiar portada' : 'Poner portada'}
                        className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded text-muted hover:bg-porcelain-200 hover:text-ink"
                      >
                        {portada.isPending && portada.variables?.id === c.id ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <ImagePlus size={14} />
                        )}
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          disabled={portada.isPending}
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
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded text-muted hover:bg-porcelain-200 hover:text-ink"
                          title="Quitar portada (se usa la foto de la primera pieza)"
                        >
                          <ImageOff size={14} />
                        </button>
                      )}
                    </>
                  )}
                  {esAdmin && (
                    <button
                      type="button"
                      onClick={() => eliminar.mutate(c.id)}
                      disabled={eliminar.isPending}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded text-muted hover:bg-brick-100 hover:text-brick-600"
                      title="Eliminar categoria"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (nombre.trim()) crear.mutate();
          }}
          className="flex gap-2"
        >
          <input
            value={nombre}
            onChange={(e) => setNombre(e.target.value)}
            placeholder="Nombre de la categoria..."
            className="flex-1 rounded-lg border border-porcelain-300 px-3 py-2 text-sm outline-none focus:border-copper-500"
          />
          <Button type="submit" size="sm" disabled={!nombre.trim() || crear.isPending}>
            <Plus size={14} />
          </Button>
        </form>
        </div>
      </Card>
    </div>
  );
}
