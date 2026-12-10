import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Gem, Loader2 } from 'lucide-react';
import { authApi } from '../api/auth.api';
import { useAuthStore } from '../store/auth.store';
import {
  borrarAvisoCierre,
  guardarUltimoCorreo,
  leerAvisoCierre,
  leerUltimoCorreo,
} from '../lib/sesion';
import { Button } from '../components/ui';
import { haceCuanto } from '../lib/format';
import { abiertaDesdeLaNube, elegirServidor, esNube, servidorActual, type Servidor } from '../lib/servidor';

function Encabezado({ subtitulo }: { subtitulo: string }) {
  return (
    <div className="mb-8 flex flex-col items-center text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-copper-400 to-copper-600 shadow-neu-sm">
        <Gem size={24} className="text-white" />
      </div>
      <h1 className="font-display text-xl font-bold text-ink">Cafe Shopping</h1>
      <p className="mt-1 text-sm text-muted">{subtitulo}</p>
    </div>
  );
}

const ETIQUETA = 'mb-1 block text-xs font-semibold uppercase tracking-wide text-muted';

/**
 * Esta PC o la nube. Mientras se prueba la nube, el negocio sigue en la PC:
 * por eso el valor por defecto es la PC y el cambio es a mano. No aparece si
 * la app se abrio desde la direccion de la nube (ahi no hay PC que elegir).
 *
 * Al cambiar se recarga la pagina: asi no queda nada en memoria (cache de
 * consultas, primer arranque) del otro servidor.
 */
function SelectorServidor() {
  if (abiertaDesdeLaNube) return null;
  const actual = servidorActual();
  const opcion = (s: Servidor, texto: string) => (
    <button
      type="button"
      onClick={() => {
        if (s === actual) return;
        elegirServidor(s);
        window.location.reload();
      }}
      className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
        s === actual ? 'bg-copper-500 text-white shadow-neu-sm' : 'text-muted hover:text-ink'
      }`}
    >
      {texto}
    </button>
  );
  return (
    <div className="mt-4">
      <p className="mb-1.5 text-center text-xs text-muted">Conectarse a</p>
      <div className="flex gap-1 rounded-xl bg-porcelain-200 p-1">
        {opcion('pc', 'Esta PC')}
        {opcion('nube', 'La nube')}
      </div>
    </div>
  );
}

export default function Login() {
  // null = todavia consultando al servidor si es el primer arranque.
  const [necesitaConfiguracion, setNecesitaConfiguracion] = useState<boolean | null>(null);

  useEffect(() => {
    let vivo = true;
    authApi
      .necesitaConfiguracion()
      // Si el servidor no contesta se muestra el login normal: la franja de
      // "Sin conexion con la PC" ya avisa del problema real.
      .then((v) => vivo && setNecesitaConfiguracion(v))
      .catch(() => vivo && setNecesitaConfiguracion(false));
    return () => {
      vivo = false;
    };
  }, []);

  if (necesitaConfiguracion === null) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-porcelain-100">
        <Loader2 size={28} className="animate-spin text-muted" />
      </div>
    );
  }

  return necesitaConfiguracion ? <CrearAdministrador /> : <IniciarSesion />;
}

function IniciarSesion() {
  const navigate = useNavigate();
  const login = useAuthStore((s) => s.login);
  // El ultimo correo con el que se entro: asi solo se pide la contraseña.
  // "Usar otro correo" lo suelta por si entra otro usuario (cajero, etc.).
  const [recordado, setRecordado] = useState(leerUltimoCorreo);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [avisoCierre] = useState(leerAvisoCierre);
  // Se borra en un efecto, no al leerla: en desarrollo React ejecuta los
  // inicializadores de useState dos veces y la segunda ya no la encontraba.
  useEffect(() => {
    borrarAvisoCierre();
  }, []);
  // La cuenta ya esta abierta en otro dispositivo (respuesta 409 SESION_ACTIVA).
  const [otraSesion, setOtraSesion] = useState<{ dispositivo: string; ultimaInteraccion: string } | null>(null);

  const correoUsado = recordado || email.trim();

  async function entrar(forzar: boolean) {
    setLoading(true);
    setError(null);
    try {
      const data = await authApi.login(correoUsado, password, forzar);
      guardarUltimoCorreo(correoUsado);
      login(data.accessToken, data.user);
      navigate('/');
    } catch (err: any) {
      const detalle = err?.response?.data?.detalle;
      if (err?.response?.status === 409 && detalle?.codigo === 'SESION_ACTIVA') {
        setOtraSesion({ dispositivo: detalle.dispositivo, ultimaInteraccion: detalle.ultimaInteraccion });
      } else if (!err?.response) {
        setError('No hay conexion con la computadora del negocio. Revisa la red y reintenta.');
      } else {
        setError(recordado ? 'Contraseña incorrecta.' : 'Correo o contraseña incorrectos.');
      }
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setOtraSesion(null);
    void entrar(false);
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-porcelain-100 px-4">
      <div className="w-full max-w-sm">
        <Encabezado
          subtitulo={recordado ? 'Escribe tu contraseña para continuar' : 'Inicia sesion para continuar'}
        />

        <form onSubmit={handleSubmit} className="rounded-xl2 bg-porcelain-100 p-6 shadow-neu">
          {avisoCierre && (
            <p className="mb-4 rounded-lg bg-copper-100 px-3 py-2 text-xs text-copper-700">
              {avisoCierre} Escribe tu contraseña para seguir donde estabas.
            </p>
          )}

          {recordado ? (
            <div className="mb-4">
              <label className={ETIQUETA}>Usuario</label>
              <div className="flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 shadow-neu-inset">
                <span className="min-w-0 truncate text-sm text-ink">{recordado}</span>
                <button
                  type="button"
                  onClick={() => {
                    setRecordado('');
                    setPassword('');
                    setError(null);
                  }}
                  className="shrink-0 text-xs font-semibold text-copper-600 hover:text-copper-700"
                >
                  Usar otro correo
                </button>
              </div>
            </div>
          ) : (
            <>
              <label className={ETIQUETA}>Correo</label>
              <input
                type="email"
                required
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mb-4 w-full rounded-lg px-3 py-2.5 text-sm outline-none"
                placeholder="tucorreo@ejemplo.com"
              />
            </>
          )}

          <label className={ETIQUETA}>Contraseña</label>
          <input
            type="password"
            required
            autoFocus={Boolean(recordado)}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mb-2 w-full rounded-lg px-3 py-2.5 text-sm outline-none"
            placeholder="••••••••"
          />

          {error && <p className="mb-3 text-sm text-brick-500">{error}</p>}

          {otraSesion ? (
            <div className="mt-3 rounded-lg border border-copper-300 bg-copper-50 p-3 text-sm">
              <p className="font-semibold text-ink">Tu cuenta ya esta abierta en otro dispositivo</p>
              <p className="mt-0.5 text-xs text-muted">
                {otraSesion.dispositivo} · ultima actividad {haceCuanto(otraSesion.ultimaInteraccion)}
              </p>
              <p className="mt-2 text-xs text-muted">
                Solo se puede usar la cuenta en un lugar a la vez. Si entras aqui, esa sesion se cierra.
              </p>
              <div className="mt-3 flex gap-2">
                <Button type="button" variant="secondary" size="sm" className="flex-1" onClick={() => setOtraSesion(null)}>
                  Cancelar
                </Button>
                <Button type="button" size="sm" className="flex-1" disabled={loading} onClick={() => void entrar(true)}>
                  {loading && <Loader2 size={14} className="animate-spin" />}
                  Cerrar la otra y entrar
                </Button>
              </div>
            </div>
          ) : (
            <Button type="submit" disabled={loading} className="mt-3 w-full">
              {loading && <Loader2 size={16} className="animate-spin" />}
              Entrar
            </Button>
          )}
        </form>
        <SelectorServidor />
      </div>
    </div>
  );
}

/**
 * Primer arranque de una instalacion nueva: el dueño crea su propio
 * administrador. No hay usuario ni clave de fabrica. Esta pantalla solo
 * aparece mientras la base no tiene ningun usuario, asi que al actualizar la
 * app (la base se conserva) no vuelve a salir.
 */
function CrearAdministrador() {
  const navigate = useNavigate();
  const login = useAuthStore((s) => s.login);
  const [nombre, setNombre] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [repetir, setRepetir] = useState('');
  // En la nube no hay "solo desde esta PC": crear el primer administrador pide
  // el codigo de configuracion que se puso al publicar la API.
  const [codigo, setCodigo] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 6) {
      setError('La contraseña debe tener al menos 6 caracteres.');
      return;
    }
    if (password !== repetir) {
      setError('Las contraseñas no coinciden.');
      return;
    }
    setLoading(true);
    try {
      const data = await authApi.configurar({
        nombre: nombre.trim(),
        email: email.trim(),
        password,
        ...(esNube() ? { codigo: codigo.trim() } : {}),
      });
      guardarUltimoCorreo(email);
      login(data.accessToken, data.user);
      navigate('/');
    } catch (err: any) {
      const msg = err?.response?.data?.message;
      setError(
        Array.isArray(msg) ? msg.join(' ') : msg || 'No se pudo crear el administrador. Intenta de nuevo.',
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-porcelain-100 px-4 py-8">
      <div className="w-full max-w-sm">
        <Encabezado subtitulo="Bienvenido. Crea tu usuario administrador para empezar." />

        <form onSubmit={handleSubmit} className="rounded-xl2 bg-porcelain-100 p-6 shadow-neu">
          <label className={ETIQUETA}>Tu nombre</label>
          <input
            required
            autoFocus
            value={nombre}
            onChange={(e) => setNombre(e.target.value)}
            className="mb-4 w-full rounded-lg px-3 py-2.5 text-sm outline-none"
            placeholder="Maria Perez"
          />

          <label className={ETIQUETA}>Correo</label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mb-4 w-full rounded-lg px-3 py-2.5 text-sm outline-none"
            placeholder="tucorreo@ejemplo.com"
          />

          <label className={ETIQUETA}>Contraseña</label>
          <input
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mb-4 w-full rounded-lg px-3 py-2.5 text-sm outline-none"
            placeholder="Minimo 6 caracteres"
          />

          <label className={ETIQUETA}>Repite la contraseña</label>
          <input
            type="password"
            required
            value={repetir}
            onChange={(e) => setRepetir(e.target.value)}
            className="mb-2 w-full rounded-lg px-3 py-2.5 text-sm outline-none"
            placeholder="••••••••"
          />

          {esNube() && (
            <>
              <label className={ETIQUETA}>Codigo de configuracion</label>
              <input
                required
                value={codigo}
                onChange={(e) => setCodigo(e.target.value)}
                className="mb-2 w-full rounded-lg px-3 py-2.5 text-sm uppercase outline-none"
                autoComplete="off"
              />
            </>
          )}

          {error && <p className="mb-3 text-sm text-brick-500">{error}</p>}

          <Button type="submit" disabled={loading} className="mt-3 w-full">
            {loading && <Loader2 size={16} className="animate-spin" />}
            Crear administrador y entrar
          </Button>

          <p className="mt-4 text-center text-xs text-muted">
            Guarda bien estos datos: son los que usaras cada vez que abras la aplicacion.
          </p>
        </form>
        <SelectorServidor />
      </div>
    </div>
  );
}
