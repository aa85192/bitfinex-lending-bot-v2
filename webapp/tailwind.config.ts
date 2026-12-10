import type { Config } from 'tailwindcss'

// 顏色來自 app/globals.css 的 CSS 變數（RGB 三元組），深色／淺色隨系統切換
const token = (name: string) => `rgb(var(--${name}) / <alpha-value>)`

const config: Config = {
  content: [
    './app/**/*.{ts,tsx}',
    './components/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        bg: token('bg'),
        deep: token('deep'),
        surface: token('surface'),
        raised: token('raised'),
        ink: token('ink'),
        ink2: token('ink2'),
        muted: token('muted'),
        accent: token('accent'),
        pos: token('pos'),
        neg: token('neg'),
        warn: token('warn'),
      },
      fontFamily: {
        sans: ['var(--font-sans)'],
      },
      transitionTimingFunction: {
        out: 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
    },
  },
  plugins: [],
}

export default config
