import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { esNube } from '../lib/servidor';
import {
  LayoutDashboard,
  ShoppingCart,
  Gem,
  Users,
  Receipt,
  Wallet,
  BarChart3,
  History,
  PiggyBank,
  Package,
  Settings,
  LogOut,
  HandCoins,
  Moon,
  Sun,
  X,
  Menu,
  WifiOff,
} from 'lucide-react';
import { useAuthStore } from '../store/auth.store';
import { api } from '../lib/api';
import { urlFoto, usePrecargaFotos } from '../lib/fotos';
import { useTheme } from '../lib/useTheme';
import { useConexionPc } from '../lib/useConexionPc';
import { useCierrePorInactividad } from '../lib/useCierrePorInactividad';
import { cerrarSesion } from '../lib/cerrarSesion';
import { Button, Card } from './ui';
import type { BusinessProfile, Role } from '../types';

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  roles?: Role[];
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/pos', label: 'Punto de venta', icon: ShoppingCart, roles: ['ADMIN', 'CAJERO'] },
  { to: '/productos', label: 'Productos', icon: Gem, roles: ['ADMIN'] },
  { to: '/ventas', label: 'Ventas', icon: Receipt },
  { to: '/pedidos', label: 'Pedidos', icon: Package },
  { to: '/cobros', label: 'Cobros', icon: HandCoins, roles: ['ADMIN', 'CAJERO', 'CONTABILIDAD'] },
  { to: '/clientes', label: 'Clientes', icon: Users },
  { to: '/gastos', label: 'Gastos', icon: Wallet, roles: ['ADMIN', 'CONTABILIDAD'] },
  { to: '/reportes', label: 'Reportes', icon: BarChart3, roles: ['ADMIN', 'CONTABILIDAD'] },
  { to: '/transacciones', label: 'Transacciones', icon: History, roles: ['ADMIN', 'CONTABILIDAD'] },
  { to: '/costos', label: 'Costos', icon: PiggyBank, roles: ['ADMIN'] },
];

/**
 * Barra inferior del celular: los accesos de todos los dias, al alcance del
 * pulgar (el menu lateral queda en "Mas"). Se toman en este orden los que el
 * rol puede ver, hasta 3. Nombres cortos para que quepan a 360px.
 */
const ACCESOS_PULGAR: { to: string; corto: string }[] = [
  { to: '/pos', corto: 'Vender' },
  { to: '/ventas', corto: 'Ventas' },
  { to: '/cobros', corto: 'Cobros' },
  { to: '/', corto: 'Inicio' },
  { to: '/clientes', corto: 'Clientes' },
];

/** Solo ADMIN administra la configuracion del negocio. */
const ROLES_CONFIGURACION: Role[] = ['ADMIN'];

/** El rol se guarda como ADMIN / CAJERO / CONTABILIDAD; en pantalla, en palabras. */
const NOMBRE_ROL: Record<string, string> = { ADMIN: 'Administrador', CAJERO: 'Cajero', CONTABILIDAD: 'Contabilidad' };

export function Layout() {
  const { user } = useAuthStore();
  const { esOscuro, alternar } = useTheme();
  const [confirmandoSalir, setConfirmandoSalir] = useState(false);
  /** En celular el menu lateral empieza escondido; en PC (md+) siempre se ve, sin importar esto. */
  const [menuAbierto, setMenuAbierto] = useState(false);
  const conectado = useConexionPc();
  // Fotos de productos nuevas al dispositivo, en segundo plano.
  usePrecargaFotos();
  useCierrePorInactividad();

  const { data: profile } = useQuery<BusinessProfile>({
    queryKey: ['settings', 'business-profile'],
    queryFn: async () => (await api.get('/settings/business-profile')).data,
    staleTime: 60_000,
  });

  const visibleItems = NAV_ITEMS.filter((item) => !item.roles || (user && item.roles.includes(user.role)));
  const puedeVerConfiguracion = Boolean(user && ROLES_CONFIGURACION.includes(user.role));
  const accesosPulgar = ACCESOS_PULGAR.flatMap((a) => {
    const item = visibleItems.find((i) => i.to === a.to);
    return item ? [{ ...item, corto: a.corto }] : [];
  }).slice(0, 3);
  const logoSrc = profile?.logoUrl
    ? urlFoto(profile.logoUrl)
    : null;

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-fondo">
      {!conectado && (
        <div className="flex shrink-0 items-center justify-center gap-2 bg-brick-500 px-3 py-1.5 text-xs font-medium text-white">
          <WifiOff size={14} />
          Sin conexión con {esNube() ? 'la nube (revisa el internet)' : 'la PC'} — reintentando…
        </div>
      )}

      <div className="flex flex-1 overflow-hidden">
      {/* Fondo oscuro detras del menu en celular; tocarlo lo cierra. No existe en PC. */}
      {menuAbierto && (
        <div
          // z-[45]/z-[46]: por ENCIMA de la barra superior del celular (z-40),
          // que antes quedaba pintada sobre el menu abierto; por debajo de los
          // modales (z-50).
          className="fixed inset-0 z-[45] bg-espresso-950/50 md:hidden"
          onClick={() => setMenuAbierto(false)}
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-[46] flex h-dvh w-72 shrink-0 flex-col border-r border-borde bg-porcelain-side text-ink transition-transform duration-200 md:static md:translate-x-0 ${
          menuAbierto ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div
          className="flex shrink-0 items-center gap-2.5 px-5 pb-5"
          style={{ paddingTop: 'max(1.25rem, env(safe-area-inset-top))' }}
        >
          <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-copper-600">
            {logoSrc ? (
              <img src={logoSrc} alt="Logo" className="h-full w-full object-cover" />
            ) : (
              <Gem size={18} strokeWidth={2.25} className="text-sobre-acento" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate font-display text-[15px] font-semibold leading-none tracking-tight text-ink">
              {profile?.nombre || 'Cafe Shopping'}
            </p>
            <p className="mt-1 font-lema text-[13px] italic leading-none text-copper-600">
              un placer al comprar
            </p>
          </div>
          <button
            onClick={() => setMenuAbierto(false)}
            aria-label="Cerrar menu"
            className="shrink-0 rounded-lg p-1.5 text-muted hover:bg-porcelain-200 md:hidden"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-2">
          {visibleItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              onClick={() => setMenuAbierto(false)}
              className={({ isActive }) =>
                // Activo: tinte rosa con texto vino (6.3:1); el resto, gris legible con hover.
                `flex min-w-0 items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-copper-50 text-copper-700'
                    : 'text-muted hover:bg-porcelain-200 hover:text-ink'
                }`
              }
            >
              <Icon size={18} strokeWidth={2} className="shrink-0" />
              <span className="truncate">{label}</span>
            </NavLink>
          ))}
        </nav>

        <div
          className="mx-3 mt-2 shrink-0 border-t border-porcelain-300 px-0 pt-3"
          style={{ marginBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
        >
          <div className="mb-2 flex items-center gap-2.5 rounded-lg bg-porcelain-200 px-3 py-2">
            <div className="flex h-8 w-8 items-center justify-center shrink-0 rounded-full bg-copper-50 font-display text-xs font-semibold text-copper-700">
              {user?.nombre?.slice(0, 2).toUpperCase()}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-ink">{user?.nombre}</p>
              <p className="truncate text-xs text-muted">{NOMBRE_ROL[user?.role ?? ''] ?? user?.role}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setConfirmandoSalir(true)}
              className="flex flex-1 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-muted transition-colors hover:bg-brick-100 hover:text-brick-600"
            >
              <LogOut size={17} strokeWidth={2} />
              Cerrar sesion
            </button>
            <button
              onClick={alternar}
              title={esOscuro ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
              aria-label={esOscuro ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
              className="flex shrink-0 items-center justify-center rounded-lg p-2.5 text-muted shadow-neu-sm transition-colors hover:bg-porcelain-200 hover:text-ink"
            >
              {esOscuro ? <Sun size={18} strokeWidth={2} /> : <Moon size={18} strokeWidth={2} />}
            </button>
            {puedeVerConfiguracion && (
              <NavLink
                to="/configuracion"
                title="Configuracion"
                onClick={() => setMenuAbierto(false)}
                className={({ isActive }) =>
                  `flex shrink-0 items-center justify-center rounded-lg p-2.5 transition-colors ${
                    isActive
                      ? 'bg-copper-50 text-copper-700'
                      : 'text-muted shadow-neu-sm hover:bg-porcelain-200 hover:text-ink'
                  }`
                }
              >
                <Settings size={18} strokeWidth={2} />
              </NavLink>
            )}
          </div>
        </div>
      </aside>

      {confirmandoSalir && (
        <div className="capa-modal z-50">
          {/* El scroll va en el div de adentro, no en el Card: Chrome no
              recorta la barra de scroll a las esquinas redondeadas cuando
              overflow y border-radius estan en el mismo elemento -- se veia
              un pedacito de barra recta saliendose de la curva. */}
          <Card className="hoja max-h-[90vh] w-full max-w-sm overflow-hidden shadow-flotante">
            <div className="max-h-[90vh] overflow-y-auto p-5">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-display font-semibold text-ink">Cerrar sesion</h2>
                <button
                  onClick={() => setConfirmandoSalir(false)}
                  className="btn-icono text-muted hover:bg-porcelain-200"
                >
                  <X size={18} />
                </button>
              </div>
              <p className="mb-4 text-sm text-muted">Seguro que quieres cerrar tu sesion?</p>
              <div className="flex gap-2">
                <Button variant="secondary" className="flex-1" onClick={() => setConfirmandoSalir(false)}>
                  Cancelar
                </Button>
                <Button variant="danger" className="flex-1" onClick={() => void cerrarSesion()}>
                  <LogOut size={16} />
                  Cerrar sesion
                </Button>
              </div>
            </div>
          </Card>
        </div>
      )}

      <main className="flex-1 overflow-y-auto">
        <div
          // z-40: por debajo de los modales (z-50) pero por encima de
          // cualquier cosa sticky/absolute dentro de una pagina (insignias de
          // "seleccionado" en tarjetas, barras de seleccion multiple...). Con
          // z-10 empataba con esas y, al hacer scroll, la insignia terminaba
          // pintandose ENCIMA de esta barra en vez de quedar tapada por ella.
          className="sticky top-0 z-40 flex items-center gap-3 border-b border-borde bg-porcelain-100 px-4 pb-3 md:hidden"
          style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
        >
          <button
            onClick={() => setMenuAbierto(true)}
            aria-label="Abrir menu"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink shadow-neu-sm active:bg-porcelain-200"
          >
            <Menu size={20} />
          </button>
          <p className="min-w-0 truncate font-display text-sm font-semibold text-ink">
            {profile?.nombre || 'Cafe Shopping'}
          </p>
        </div>
        <div
          className="mx-auto max-w-6xl px-4 pt-6 md:px-10 md:pt-8"
          style={{ paddingBottom: '1.5rem' }}
        >
          <Outlet />
        </div>
      </main>
      </div>

      {/* Solo celular. En el flujo (no fixed): nunca tapa el final de una lista. */}
      <nav
        aria-label="Accesos rapidos"
        className="grid shrink-0 grid-cols-4 border-t border-borde bg-porcelain-100 md:hidden"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        {accesosPulgar.map(({ to, corto, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/'}
            className={({ isActive }) =>
              `flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium transition-colors ${
                isActive ? 'text-copper-700' : 'text-muted active:bg-porcelain-200'
              }`
            }
          >
            {({ isActive }) => (
              <>
                <span className={`flex h-7 w-12 items-center justify-center rounded-full ${isActive ? 'bg-copper-50' : ''}`}>
                  <Icon size={19} strokeWidth={2} />
                </span>
                <span className="max-w-full truncate">{corto}</span>
              </>
            )}
          </NavLink>
        ))}
        <button
          onClick={() => setMenuAbierto(true)}
          className="flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium text-muted active:bg-porcelain-200"
        >
          <span className="flex h-7 w-12 items-center justify-center rounded-full">
            <Menu size={19} strokeWidth={2} />
          </span>
          Mas
        </button>
      </nav>
    </div>
  );
}
