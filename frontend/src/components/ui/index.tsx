import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { Check, ChevronDown, Loader2, Trash2, X } from 'lucide-react';

export function Card({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`rounded-xl2 bg-porcelain-100 shadow-neu ${className}`} {...props} />
  );
}

/** Placeholder de carga -- una sola definicion en vez del `<div animate-pulse>` repetido a mano en cada pagina. */
export function Skeleton({ className = 'h-40' }: { className?: string }) {
  return <Card className={`animate-pulse ${className}`} />;
}

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-ink [overflow-wrap:anywhere]">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

/**
 * Filtro "Desde / Hasta". En el celular van los dos en una fila (mitad y
 * mitad); antes cada uno ocupaba su propia linea y empujaba la lista hacia
 * abajo. En PC quedan compactos a la izquierda.
 */
export function RangoFechas({
  desde,
  hasta,
  onDesde,
  onHasta,
  className = '',
}: {
  desde: string;
  hasta: string;
  onDesde: (v: string) => void;
  onHasta: (v: string) => void;
  className?: string;
}) {
  const campo = 'h-10 w-full min-w-0 rounded-lg px-2.5 text-sm md:h-9 md:w-40';
  return (
    <div className={`grid grid-cols-2 gap-2 md:flex md:items-end md:gap-3 ${className}`}>
      <label className="min-w-0">
        <span className="mb-1 block text-[13px] font-medium text-muted">Desde</span>
        <input type="date" value={desde} max={hasta || undefined} onChange={(e) => onDesde(e.target.value)} className={campo} />
      </label>
      <label className="min-w-0">
        <span className="mb-1 block text-[13px] font-medium text-muted">Hasta</span>
        <input type="date" value={hasta} min={desde || undefined} onChange={(e) => onHasta(e.target.value)} className={campo} />
      </label>
    </div>
  );
}

const BADGE_STYLES: Record<string, string> = {
  neutral: 'bg-porcelain-200 text-ink',
  copper: 'bg-copper-100 text-copper-700',
  sage: 'bg-sage-100 text-sage-600',
  brick: 'bg-brick-100 text-brick-600',
  rose: 'bg-rose-100 text-rose-600',
};

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: keyof typeof BADGE_STYLES }) {
  return (
    // Insignias: una sola linea; si el texto no cabe, se corta con elipsis en
    // vez de empujar la fila (max-w-full + truncate).
    <span
      className={`inline-flex max-w-full items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${BADGE_STYLES[tone]}`}
    >
      <span className="truncate">{children}</span>
    </span>
  );
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
}

const VARIANT_STYLES: Record<string, string> = {
  // Un rosa solido (sin degradado ni relieve). text-sobre-acento es blanco en
  // claro y oscuro en modo oscuro: asi el texto pasa 4.5:1 en los dos.
  primary: 'bg-copper-600 text-sobre-acento hover:bg-copper-700',
  secondary: 'neu-btn',
  ghost: 'text-muted hover:bg-porcelain-200 hover:text-ink',
  danger: 'bg-brick-500 text-sobre-acento hover:bg-brick-600',
};

export function Button({ variant = 'primary', size = 'md', className = '', ...props }: ButtonProps) {
  return (
    <button
      // min-h: zona de toque comoda (36/40px; 44px en el celular via
      // index.css). Texto largo: salta de linea centrado en vez de salirse
      // del boton; los iconos no se encogen.
      className={`inline-flex max-w-full items-center justify-center gap-2 rounded-lg text-center font-semibold leading-tight transition-colors disabled:cursor-not-allowed disabled:opacity-60 [&>svg]:shrink-0 ${
        size === 'sm' ? 'min-h-9 px-3 py-1.5 text-sm' : 'min-h-10 px-4 py-2 text-sm'
      } ${VARIANT_STYLES[variant]} ${className}`}
      {...props}
    />
  );
}

export interface SelectOption {
  value: string;
  label: string;
}

/**
 * Reemplazo del <select> nativo: el de Windows se abre con su propio menu
 * azul del sistema operativo, que no se puede pintar con los colores de la
 * app. Este se ve y se comporta igual en cualquier PC, con el mismo lenguaje
 * visual (bordes, focus, hover) que el resto de los controles.
 */
export function Select({
  value,
  onChange,
  options,
  className = '',
  size = 'md',
}: {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  className?: string;
  size?: 'sm' | 'md';
}) {
  const [abierto, setAbierto] = useState(false);
  const [posicion, setPosicion] = useState<{ top: number; left: number; width: number } | null>(null);
  const boton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const actual = options.find((o) => o.value === value);

  // El panel se renderiza en un portal (fuera del arbol de este componente)
  // porque varias pantallas lo usan dentro de contenedores con overflow-hidden
  // (ej. las secciones plegables de Configuracion, que lo necesitan para la
  // animacion de alto): sin el portal, ese overflow le cortaba el menu.
  useLayoutEffect(() => {
    if (!abierto || !boton.current) return;
    function actualizarPosicion() {
      const r = boton.current!.getBoundingClientRect();
      const izquierdaMax = window.innerWidth - r.width - 8;
      setPosicion({ top: r.bottom + 4, left: Math.min(r.left, Math.max(izquierdaMax, 8)), width: r.width });
    }
    actualizarPosicion();
    window.addEventListener('resize', actualizarPosicion);
    window.addEventListener('scroll', actualizarPosicion, true);
    return () => {
      window.removeEventListener('resize', actualizarPosicion);
      window.removeEventListener('scroll', actualizarPosicion, true);
    };
  }, [abierto]);

  useEffect(() => {
    if (!abierto) return;
    function alClickFuera(e: MouseEvent) {
      const objetivo = e.target as Node;
      if (boton.current?.contains(objetivo) || panel.current?.contains(objetivo)) return;
      setAbierto(false);
    }
    function alEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') setAbierto(false);
    }
    document.addEventListener('mousedown', alClickFuera);
    document.addEventListener('keydown', alEscape);
    return () => {
      document.removeEventListener('mousedown', alClickFuera);
      document.removeEventListener('keydown', alEscape);
    };
  }, [abierto]);

  return (
    <div className={className}>
      <button
        ref={boton}
        type="button"
        onClick={() => setAbierto((a) => !a)}
        className={`flex w-full min-w-0 items-center justify-between gap-2 rounded-lg bg-porcelain-100 text-left text-sm outline-none transition-shadow ${
          size === 'sm' ? 'px-2.5 py-1.5' : 'px-3 py-2'
        } ${abierto ? 'shadow-[inset_0_0_0_1px_rgb(var(--c-copper-600)),0_0_0_3px_rgb(var(--c-copper-600)/0.18)]' : 'shadow-neu-inset hover:shadow-neu-pressed'}`}
      >
        <span className="truncate text-ink">{actual?.label ?? ''}</span>
        <ChevronDown
          size={15}
          className={`shrink-0 text-muted transition-transform ${abierto ? 'rotate-180' : ''}`}
        />
      </button>

      {abierto &&
        posicion &&
        createPortal(
          <div
            ref={panel}
            style={{ top: posicion.top, left: posicion.left, minWidth: posicion.width }}
            // overflow-hidden afuera + scroll adentro: Chrome no recorta la
            // barra de scroll a las esquinas redondeadas cuando ambos van en
            // el mismo elemento.
            className="fixed z-50 max-h-64 w-max max-w-[calc(100vw-16px)] overflow-hidden rounded-xl bg-porcelain-100 shadow-flotante"
          >
            <div className="max-h-64 overflow-y-auto py-1">
              {options.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => {
                    onChange(o.value);
                    setAbierto(false);
                  }}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm transition-colors ${
                    o.value === value ? 'bg-copper-50 font-semibold text-copper-700' : 'text-ink hover:bg-porcelain-200'
                  }`}
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">{o.label}</span>
                  {o.value === value && <Check size={14} className="shrink-0" />}
                </button>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

export function EmptyState({ title, description }: { title: string; description?: string }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl2 border border-dashed border-borde px-4 py-14 text-center">
      <p className="font-display font-semibold text-ink">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-muted">{description}</p>}
    </div>
  );
}

/**
 * Confirmacion generica para eliminar algo sensible (una venta, un abono, un
 * gasto): pide la clave de quien esta logueado como ultimo freno antes de
 * borrar. Un solo componente para las tres pantallas en vez de repetir el
 * mismo formulario tres veces.
 */
export function ConfirmPasswordModal({
  titulo,
  mensaje,
  etiquetaClave = 'Clave',
  textoBoton = 'Eliminar',
  pendiente,
  onConfirm,
  onClose,
}: {
  titulo: string;
  mensaje?: ReactNode;
  etiquetaClave?: string;
  textoBoton?: string;
  pendiente: boolean;
  onConfirm: (password: string) => void;
  onClose: () => void;
}) {
  const [password, setPassword] = useState('');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-espresso-950/50 p-4">
      {/* El scroll va en el div de adentro, no en el Card: Chrome no recorta
          la barra de scroll a las esquinas redondeadas cuando overflow y
          border-radius estan en el mismo elemento. */}
      <Card className="max-h-[90vh] w-full max-w-sm overflow-hidden shadow-flotante">
        <div className="max-h-[90vh] overflow-y-auto p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display font-bold text-ink">{titulo}</h2>
            <button onClick={onClose} className="rounded p-1 text-muted hover:bg-porcelain-200">
              <X size={18} />
            </button>
          </div>

          {mensaje && <div className="mb-4 rounded-lg bg-brick-100 p-3 text-sm text-brick-700">{mensaje}</div>}

          <label className="mb-1 block text-[13px] font-medium text-muted">
            {etiquetaClave}
          </label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Confirma tu clave"
            autoFocus
            className="mb-4 w-full rounded-lg px-3 py-2 text-sm outline-none"
          />

          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={onClose}>
              Cancelar
            </Button>
            <Button
              variant="danger"
              className="flex-1"
              disabled={!password || pendiente}
              onClick={() => onConfirm(password)}
            >
              {pendiente ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
              {pendiente ? 'Eliminando...' : textoBoton}
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
