import type { Config } from 'tailwindcss'
import { heroui } from '@heroui/react'

// Shared design tokens from docs/design_handoff_admin_dashboard/README.md.
// Tenant-specific colors are NOT here — those vary per tenant and are emitted
// as CSS custom properties at request time by TenantThemeStyle.
const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
    './node_modules/@heroui/theme/dist/**/*.{js,ts,jsx,tsx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        // Headings. Body/UI text keeps the system stack (Tailwind's default
        // `font-sans`), which the handoff specifies separately.
        display: ['var(--font-manrope)', 'system-ui', 'sans-serif'],
      },
      colors: {
        // Per-tenant colors, resolved from the CSS variables TenantThemeStyle
        // emits. They exist as Tailwind colors so utilities like
        // `hover:bg-tenant-primary-hover` work; the actual value still varies
        // per tenant at runtime.
        tenant: {
          primary: 'hsl(var(--tenant-primary))',
          'primary-hover': 'hsl(var(--tenant-primary-hover))',
          'primary-tint': 'hsl(var(--tenant-primary-tint))',
          'primary-tint-text': 'hsl(var(--tenant-primary-tint-text))',
          // 28% primary against white: the border clickable cards take on
          // hover. At rest a card's border is transparent (.card-surface in
          // globals.css), so this is where the tenant colour shows.
          'primary-edge': 'color-mix(in srgb, hsl(var(--tenant-primary)) 28%, white)',
          secondary: 'hsl(var(--tenant-secondary))',
          'accent-tint': 'hsl(var(--tenant-accent-tint))',
          'accent-tint-text': 'hsl(var(--tenant-accent-tint-text))',
        },
        ink: {
          DEFAULT: '#111827', // body text
          soft: '#374151', // secondary text
          muted: '#4B5563', // secondary text, lighter
          label: '#5B6472', // labels
          faint: '#8A93A1', // uppercase section labels, help text
        },
        // The page ground the admin surfaces sit on; also used for inset
        // wells such as the logo placeholder.
        surface: '#F7F8FA',
        edge: {
          field: '#8C94A1', // field borders — 3:1 vs white
          DEFAULT: '#E3E6EB', // dividers, card borders
          soft: '#EEF0F3', // lighter dividers
        },
        // Status colours from the handoff. Tenant-independent on purpose: a
        // published/confirmed badge must read the same in every theme, since
        // it reports state rather than branding.
        status: {
          'ok-bg': '#DCF3E4',
          'ok-text': '#14532D',
          'ok-dot': '#15803D',
          'pending-bg': '#FEF3C7',
          'pending-text': '#78350F',
          'ok-border': '#9FD4B2',
          'ok-soft': '#F0FAF3',
          'neutral-bg': '#F1F3F6',
          'neutral-text': '#4B5563',
        },
        // NB: deliberately NOT named `danger`. HeroUI defines its own `danger`
        // palette, and extending that key here replaces it wholesale — which
        // dropped its DEFAULT and left `color="danger"` buttons with no
        // background at all (white text on white). These are our destructive
        // text colours only; HeroUI's own danger scale is left intact.
        destructive: {
          DEFAULT: '#B91C1C', // destructive list actions
          solid: '#BE123C', // destructive modal button
          hover: '#9F1239',
        },
      },
      borderRadius: {
        card: '16px',
        'card-sm': '14px',
        control: '9px',
      },
      boxShadow: {
        card: '0 1px 2px rgba(17,24,39,0.03)',
        modal: '0 24px 48px -12px rgba(17,24,39,0.25)',
      },
      letterSpacing: {
        tight: '-0.02em', // headings
        label: '0.1em', // uppercase section labels
        'label-wide': '0.12em',
      },
    },
  },
  plugins: [heroui()],
}
export default config
