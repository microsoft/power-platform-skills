/**
 * Power Pages OOB — Tailwind config.
 *
 * Copied verbatim into every scaffolded React+Vite site as <PROJECT_ROOT>/tailwind.config.js
 * by scripts/components/install-scaffold-deps.js (Phase 2.1.b of create-site).
 *
 * Mirrors the convention used by a standalone **reference PoC** (no longer in this repo): maps every
 * shadcn HSL CSS var (declared in globals.css) to a Tailwind color utility,
 * adds a custom font-family stack, and safelists the `basis-*` fractional
 * utilities that the OOB Grid composite picks dynamically at render time.
 *
 * Uses ESM syntax because scaffolded Vite projects set `"type": "module"` in
 * package.json, which makes Node treat .js files as ESM. CommonJS would fail
 * to load under PostCSS/Vite's config loader.
 */
import tailwindcssAnimate from 'tailwindcss-animate';

export default {
  darkMode: ['class'],
  content: [
    './pages/**/*.{ts,tsx}',
    './components/**/*.{ts,tsx}',
    './app/**/*.{ts,tsx}',
    './src/**/*.{ts,tsx}',
  ],
  prefix: '',
  safelist: [
    'basis-full', 'basis-1/2', 'basis-1/3', 'basis-1/4', 'basis-1/5', 'basis-1/6',
    'md:basis-full', 'md:basis-1/2', 'md:basis-1/3', 'md:basis-1/4', 'md:basis-1/5', 'md:basis-1/6',
    'lg:basis-full', 'lg:basis-1/2', 'lg:basis-1/3', 'lg:basis-1/4', 'lg:basis-1/5', 'lg:basis-1/6',
    'xl:basis-full', 'xl:basis-1/2', 'xl:basis-1/3', 'xl:basis-1/4', 'xl:basis-1/5', 'xl:basis-1/6',
  ],
  theme: {
    container: {
      center: true,
      padding: '2rem',
      screens: { '2xl': '1400px' },
    },
    extend: {
      borderColor: {
        DEFAULT: 'hsl(var(--border))',
      },
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', 'San Francisco', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'sans-serif'],
      },
      colors: {
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        primary: {
          DEFAULT: 'hsl(var(--primary))',
          foreground: 'hsl(var(--primary-foreground))',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary))',
          foreground: 'hsl(var(--secondary-foreground))',
        },
        destructive: {
          DEFAULT: 'hsl(var(--destructive))',
          foreground: 'hsl(var(--destructive-foreground))',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted))',
          foreground: 'hsl(var(--muted-foreground))',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent))',
          foreground: 'hsl(var(--accent-foreground))',
        },
        popover: {
          DEFAULT: 'hsl(var(--popover))',
          foreground: 'hsl(var(--popover-foreground))',
        },
        card: {
          DEFAULT: 'hsl(var(--card))',
          foreground: 'hsl(var(--card-foreground))',
        },
        sidebar: {
          DEFAULT: 'hsl(var(--sidebar-background))',
          foreground: 'hsl(var(--sidebar-foreground))',
          primary: {
            DEFAULT: 'hsl(var(--sidebar-primary))',
            foreground: 'hsl(var(--sidebar-primary-foreground))',
          },
          accent: {
            DEFAULT: 'hsl(var(--sidebar-accent))',
            foreground: 'hsl(var(--sidebar-accent-foreground))',
          },
          border: 'hsl(var(--sidebar-border))',
          ring: 'hsl(var(--sidebar-ring))',
        },
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      keyframes: {
        'accordion-down': {
          from: { height: '0' },
          to: { height: 'var(--radix-accordion-content-height)' },
        },
        'accordion-up': {
          from: { height: 'var(--radix-accordion-content-height)' },
          to: { height: '0' },
        },
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'fade-out': { from: { opacity: '1' }, to: { opacity: '0' } },
        'slide-up': {
          from: { transform: 'translateY(10px)', opacity: '0' },
          to: { transform: 'translateY(0)', opacity: '1' },
        },
        'slide-down': {
          from: { transform: 'translateY(-10px)', opacity: '0' },
          to: { transform: 'translateY(0)', opacity: '1' },
        },
      },
      animation: {
        'accordion-down': 'accordion-down 0.2s ease-out',
        'accordion-up': 'accordion-up 0.2s ease-out',
        'fade-in': 'fade-in 0.4s ease-in-out',
        'fade-out': 'fade-out 0.4s ease-in-out',
        'slide-up': 'slide-up 0.4s ease-out',
        'slide-down': 'slide-down 0.4s ease-out',
      },
      transitionTimingFunction: {
        apple: 'cubic-bezier(0.23, 1, 0.32, 1)',
      },
    },
  },
  plugins: [tailwindcssAnimate],
};
