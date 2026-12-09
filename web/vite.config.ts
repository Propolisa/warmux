import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// Relative base works both at a domain root and under GitHub Pages'
// /<repo>/ path; override with VITE_BASE=/warmux/ if absolute URLs are needed.
export default defineConfig({
  base: process.env.VITE_BASE || './',
  plugins: [vue()],
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
  server: { host: true },
  preview: { host: true },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
} as any)
