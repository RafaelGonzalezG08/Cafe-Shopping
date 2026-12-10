/** @type {import('tailwindcss').Config} */

// Cada color es un triplete R G B en una variable CSS (ver index.css). Asi
// "bg-copper-500/20" sigue funcionando y el modo oscuro solo cambia las
// variables, no las clases de cada pantalla.
const c = (nombre) => `rgb(var(--c-${nombre}) / <alpha-value>)`;

export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        display: ['Sora', 'Inter', 'system-ui', 'sans-serif'],
        // Serif con cursiva de verdad, para el lema bajo la marca.
        lema: ['Fraunces', 'Georgia', 'serif'],
      },
      colors: {
        espresso: {
          950: c('espresso-950'),
          900: c('espresso-900'),
          800: c('espresso-800'),
          700: c('espresso-700'),
        },
        // Capas planas (ver index.css): fondo de pagina -> superficie -> campo.
        fondo: c('fondo'),
        borde: { DEFAULT: c('borde'), fuerte: c('borde-fuerte') },
        // Texto sobre el boton rosa: blanco en claro, oscuro en modo oscuro.
        'sobre-acento': c('sobre-acento'),
        // 50 = papel blanco real (facturas), 100 = superficie (tarjetas),
        // 200 = campo / hover, 300 = borde, side = barra lateral.
        porcelain: {
          50: c('porcelain-50'),
          100: c('porcelain-100'),
          200: c('porcelain-200'),
          300: c('porcelain-300'),
          side: c('porcelain-side'),
        },
        // Acento principal: la paleta rosa del cliente (#e57d90 … #ffcdd4).
        copper: {
          50: c('copper-50'),
          100: c('copper-100'),
          200: c('copper-200'),
          300: c('copper-300'),
          400: c('copper-400'),
          500: c('copper-500'),
          600: c('copper-600'),
          700: c('copper-700'),
        },
        // Esmeralda (exito / saldado) — distinto del rosa a proposito.
        sage: {
          100: c('sage-100'),
          500: c('sage-500'),
          600: c('sage-600'),
          700: c('sage-700'),
        },
        // Vino / borgona (alertas, deuda).
        brick: {
          100: c('brick-100'),
          500: c('brick-500'),
          600: c('brick-600'),
          700: c('brick-700'),
        },
        // Rosa cuarzo — acento secundario.
        rose: {
          100: c('rose-100'),
          400: c('rose-400'),
          500: c('rose-500'),
          600: c('rose-600'),
        },
        ink: c('ink'),
        muted: c('muted'),
      },
      // Los nombres "neu" vienen del estilo con relieve; hoy son un borde de
      // 1px dibujado con sombra (no cambia medidas, asi ninguna pantalla se
      // mueve) y una sombra suave solo para lo que flota.
      boxShadow: {
        neu: '0 0 0 1px rgb(var(--c-borde)), 0 1px 2px rgb(var(--sombra) / 0.05)',
        'neu-sm': '0 0 0 1px rgb(var(--c-borde))',
        'neu-inset': 'inset 0 0 0 1px rgb(var(--c-borde))',
        'neu-pressed': 'inset 0 0 0 1px rgb(var(--c-borde-fuerte))',
        ticket: '0 0 0 1px rgb(var(--c-borde)), 0 2px 8px rgb(var(--sombra) / 0.08)',
        flotante: '0 0 0 1px rgb(var(--c-borde)), 0 12px 32px rgb(var(--sombra) / 0.16), 0 2px 6px rgb(var(--sombra) / 0.08)',
      },
      borderRadius: {
        xl2: '1.25rem',
      },
    },
  },
  plugins: [],
};
