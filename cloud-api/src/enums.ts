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
