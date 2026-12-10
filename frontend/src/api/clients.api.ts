import { api } from '../lib/api';
import type { Client } from '../types';
import { generarXlsx } from '../lib/excel';

export const clientsApi = {
  search: (search?: string) => api.get<Client[]>('/clients', { params: { search: search || undefined } }).then((r) => r.data),
  get: (id: string) => api.get<Client>(`/clients/${id}`).then((r) => r.data),
  create: (payload: Partial<Client>) => api.post<Client>('/clients', payload).then((r) => r.data),
  delete: (id: string) => api.delete(`/clients/${id}`).then((r) => r.data),
  bulkDelete: (ids: string[]) =>
    api
      .post<{ eliminados: number; omitidos: { id: string; nombre: string; motivo: string }[] }>(
        '/clients/bulk/eliminar',
        { ids },
      )
      .then((r) => r.data),
  /** Excel de clientes, armado en el dispositivo (ver lib/excel.ts). Mismas columnas que antes. */
  exportXlsx: async () => {
    const clientes = await api.get<Client[]>('/clients').then((r) => r.data);
    return generarXlsx(
      'Clientes',
      clientes.map((c) => ({
        Nombre: c.nombre,
        Telefono: c.telefono,
        Email: c.email ?? '',
        Direccion: c.direccion ?? '',
        Notas: c.notas ?? '',
        'Cliente desde': c.createdAt.slice(0, 10),
      })),
    );
  },
};
