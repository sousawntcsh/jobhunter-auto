// Tailwind: paleta do projeto (altere à vontade).
import type { Config } from 'tailwindcss'

const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#10243A',
        brand: { DEFAULT: '#0E7C86', dark: '#0A5F67' },
        paper: '#F5F8F9',
        line: '#D5DEE2',
      },
    },
  },
  plugins: [],
}
export default config
