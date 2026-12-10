import { api } from '../lib/api';
import { MATERIAL_LABEL, type Category, type Material, type Product } from '../types';
import { generarXlsx } from '../lib/excel';
import { reducirFotoProducto, reducirPortada } from '../lib/reducirImagen';

export type ProductFormValues = {
  nombre: string;
  precioUnitario: string;
  costoUnitario: string;
  material: Material;
  stock: string;
  /** Tallas / medidas que el negocio ofrece de esta pieza (el cliente elige en el catalogo). */
  tallas: string[];
  file: File | null;
};

export interface GrupoDuplicado {
  nombre: string;
  precioUnitario: number;
  tamanoFotoBytes: number;
  mantiene: { id: string; sku: string };
  elimina: { id: string; sku: string }[];
}

export interface VistaPreviaLimpieza {
  grupos: GrupoDuplicado[];
  sinFoto: { id: string; sku: string; nombre: string }[];
  totalABaja: number;
}

export interface VistaPreviaEliminarDuplicados {
  grupos: GrupoDuplicado[];
  totalEliminables: number;
  omitidosPorVentas: { id: string; sku: string; nombre: string }[];
}

async function buildFormData(values: ProductFormValues) {
  const formData = new FormData();
  formData.append('nombre', values.nombre.trim());
  formData.append('precioUnitario', String(Number(values.precioUnitario) || 0));
  formData.append('costoUnitario', String(Number(values.costoUnitario) || 0));
  formData.append('material', values.material);
  formData.append('stock', String(Number(values.stock) || 0));
  formData.append('tallas', JSON.stringify(values.tallas ?? []));
  // La foto se reduce aqui (ver lib/reducirImagen.ts): la nube no puede hacerlo.
  if (values.file) formData.append('file', await reducirFotoProducto(values.file));
  return formData;
}

export const productsApi = {
  list: (all = false) => api.get<Product[]>('/products', { params: { all: all || undefined } }).then((r) => r.data),
  create: async (values: ProductFormValues) =>
    api
      .post('/products', await buildFormData(values), { headers: { 'Content-Type': 'multipart/form-data' } })
      .then((r) => r.data),
  update: async (id: string, values: ProductFormValues) =>
    api
      .put(`/products/${id}`, await buildFormData(values), { headers: { 'Content-Type': 'multipart/form-data' } })
      .then((r) => r.data),
  delete: (id: string) => api.delete(`/products/${id}`).then((r) => r.data),
  restore: (id: string) => api.put(`/products/${id}`, { activo: true }).then((r) => r.data),
  previewDuplicados: () =>
    api.get<VistaPreviaLimpieza>('/products/duplicados/vista-previa').then((r) => r.data),
  limpiarDuplicados: () =>
    api.post<{ bajaDuplicados: number; bajaSinFoto: number }>('/products/duplicados/limpiar').then((r) => r.data),
  previewEliminarDuplicados: () =>
    api
      .get<VistaPreviaEliminarDuplicados>('/products/duplicados/vista-previa-eliminar')
      .then((r) => r.data),
  eliminarDuplicados: () =>
    api.post<{ eliminados: number }>('/products/duplicados/eliminar').then((r) => r.data),
  bulkBaja: (ids: string[]) => api.post<{ actualizados: number }>('/products/bulk/baja', { ids }).then((r) => r.data),
  bulkReactivar: (ids: string[]) =>
    api.post<{ actualizados: number }>('/products/bulk/reactivar', { ids }).then((r) => r.data),
  bulkEliminar: (ids: string[]) =>
    api
      .post<{ eliminados: number; omitidosPorVentas: number }>('/products/bulk/eliminar', { ids })
      .then((r) => r.data),
  /**
   * Excel del inventario, armado en el dispositivo (ver lib/excel.ts). El
   * costo solo sale si la lista lo trae, y la API solo se lo da a ADMIN.
   */
  exportXlsx: async () => {
    const [productos, categorias] = await Promise.all([
      api.get<Product[]>('/products', { params: { all: true } }).then((r) => r.data),
      api.get<Category[]>('/categories').then((r) => r.data),
    ]);
    const nombreCategoria = new Map(categorias.map((c) => [c.id, c.nombre]));
    return generarXlsx(
      'Inventario',
      productos.map((p) => ({
        SKU: p.sku,
        Nombre: p.nombre,
        Categoria: (p.categoriaId && nombreCategoria.get(p.categoriaId)) || '',
        Material: MATERIAL_LABEL[p.material] ?? p.material,
        Precio: Number(p.precioUnitario),
        ...(p.costoUnitario !== undefined ? { Costo: Number(p.costoUnitario) } : {}),
        Stock: p.stock,
        Sizes: (p.tallas ?? []).join(', '),
        Estado: p.activo ? 'Activo' : 'Dado de baja',
      })),
    );
  },
};

export const categoriesApi = {
  list: () => api.get<Category[]>('/categories').then((r) => r.data),
  create: (nombre: string) =>
    api.post<{ clasificadas?: number }>('/categories', { nombre }, { skipErrorToast: true }).then((r) => r.data),
  delete: (id: string) => api.delete(`/categories/${id}`).then((r) => r.data),
  /** Portada de la categoria en el catalogo web (solo la API en la nube). */
  subirPortada: async (id: string, archivo: File) => {
    const form = new FormData();
    form.append('file', await reducirPortada(archivo));
    return api.post<Category>(`/categories/${id}/portada`, form, { skipErrorToast: true }).then((r) => r.data);
  },
  quitarPortada: (id: string) => api.delete(`/categories/${id}/portada`).then((r) => r.data),
};
