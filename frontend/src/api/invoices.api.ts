import { api } from '../lib/api';
import type { Invoice } from '../types';

export const invoicesApi = {
  /** HTML de la factura para dibujarla en este dispositivo, con su huella. */
  html: (saleId: string) =>
    api
      .get<{ numero: string; html: string; huella: string }>(`/invoices/venta/${saleId}/html`)
      .then((r) => r.data),

  subirImagen: (saleId: string, png: Blob, huella: string) => {
    const form = new FormData();
    form.append('huella', huella);
    form.append('imagen', png, 'factura.png');
    return api
      .post<Invoice>(`/invoices/venta/${saleId}/imagen`, form, { skipErrorToast: true })
      .then((r) => r.data);
  },
};
