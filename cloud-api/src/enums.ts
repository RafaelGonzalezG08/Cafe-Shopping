// Mismos valores que backend/src/common/enums.ts (en la base son texto).

export const Rol = {
  ADMIN: 'ADMIN',
  CAJERO: 'CAJERO',
  CONTABILIDAD: 'CONTABILIDAD',
} as const;
export type Rol = (typeof Rol)[keyof typeof Rol];

export const ROLES: Rol[] = [Rol.ADMIN, Rol.CAJERO, Rol.CONTABILIDAD];

/** Usuario de sistema de las ventas web: no cuenta como usuario real. */
export const EMAIL_USUARIO_VENTAS_WEB = 'ventas-web@cafeshopping.local';

export const Material = {
  PLATA: 'PLATA',
  ORO: 'ORO',
  GOLDFILLED: 'GOLDFILLED',
  ACERO: 'ACERO',
  OTRO: 'OTRO',
} as const;
export type Material = (typeof Material)[keyof typeof Material];
export const MATERIALES = Object.values(Material);

export const MetodoPago = {
  EFECTIVO: 'EFECTIVO',
  TARJETA: 'TARJETA',
  TRANSFERENCIA: 'TRANSFERENCIA',
  CREDITO: 'CREDITO',
  OTRO: 'OTRO',
} as const;
export type MetodoPago = (typeof MetodoPago)[keyof typeof MetodoPago];
export const METODOS_PAGO = Object.values(MetodoPago);

export const EstadoFactura = {
  PENDIENTE: 'PENDIENTE',
  GENERADA: 'GENERADA',
  ENVIADA: 'ENVIADA',
  ERROR: 'ERROR',
} as const;

export const EstadoDeuda = {
  PENDIENTE: 'PENDIENTE',
  PARCIAL: 'PARCIAL',
  PAGADA: 'PAGADA',
  VENCIDA: 'VENCIDA',
} as const;
export type EstadoDeuda = (typeof EstadoDeuda)[keyof typeof EstadoDeuda];
export const ESTADOS_DEUDA = Object.values(EstadoDeuda);

/** Estados con saldo, en positivo (ver nota de ESTADOS_DEUDA_CON_SALDO en el backend). */
export const ESTADOS_DEUDA_CON_SALDO = ['PENDIENTE', 'PARCIAL', 'VENCIDA'] as const;

export const EstadoPedido = {
  PENDIENTE: 'PENDIENTE',
  EMPACADO: 'EMPACADO',
  ENTREGADO: 'ENTREGADO',
} as const;
