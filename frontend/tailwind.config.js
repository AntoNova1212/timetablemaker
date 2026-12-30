/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        display: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
      },
      colors: {
        bg: 'var(--color-bg)',
        surface: 'var(--color-surface)',
        'surface-subtle': 'var(--color-surface-subtle)',
        ink: 'var(--color-text)',
        muted: 'var(--color-muted)',
        border: 'var(--color-border)',
        primary: {
          DEFAULT: 'var(--color-primary)',
          hover: 'var(--color-primary-hover)',
          fg: 'var(--color-primary-fg)',
          soft: 'var(--color-primary-soft)',
        },
        secondary: {
          DEFAULT: 'var(--color-secondary-bg)',
          border: 'var(--color-secondary-border)',
          fg: 'var(--color-secondary-text)',
          hover: 'var(--color-secondary-hover)',
        },
        cell: {
          DEFAULT: 'var(--color-cell-bg)',
          border: 'var(--color-cell-border)',
          hover: 'var(--color-cell-hover)',
        },
        lunch: {
          DEFAULT: 'var(--color-lunch-bg)',
          fg: 'var(--color-lunch-text)',
        },
        'badge-guest': {
          DEFAULT: 'var(--color-badge-guest-bg)',
          fg: 'var(--color-badge-guest-text)',
        },
        'badge-ct': {
          DEFAULT: 'var(--color-badge-ct-bg)',
          fg: 'var(--color-badge-ct-text)',
        },
        accent: {
          DEFAULT: 'var(--color-accent)',
          fg: 'var(--color-accent-fg)',
          soft: 'var(--color-accent-soft)',
        },
        warning: {
          DEFAULT: 'var(--color-warning)',
          soft: 'var(--color-warning-soft)',
          border: 'var(--color-warning-border)',
        },
        danger: {
          DEFAULT: 'var(--color-error)',
          soft: 'var(--color-error-soft)',
          border: 'var(--color-error-border)',
        },
      },
      borderRadius: {
        DEFAULT: '8px',
        lg: '8px',
      },
      boxShadow: {
        card: '0 1px 2px rgba(15, 23, 42, 0.05)',
        elevated: '0 8px 24px -8px rgba(15, 23, 42, 0.16)',
      },
    },
  },
  plugins: [],
};
