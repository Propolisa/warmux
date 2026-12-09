import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

// Writes the build's file list and version into dist/sw.js (see public/sw.js).
function serviceWorker(): Plugin {
  let files: string[] = []
  return {
    name: 'warmux-sw',
    apply: 'build',
    generateBundle(_, bundle) { files = Object.keys(bundle) },
    writeBundle({ dir }) {
      const shell = ['./', 'catalog.json', 'manifest.webmanifest', 'assets/font/Ubuntu-R.ttf', ...files.filter((f) => f !== 'sw.js')]
      const version = createHash('sha1').update(files.join()).digest('hex').slice(0, 10)
      const sw = `${dir}/sw.js`
      writeFileSync(sw, `self.__PRECACHE__ = ${JSON.stringify(shell)}\nself.__VERSION__ = '${version}'\n${readFileSync(sw, 'utf8')}`)
    },
  }
}

// Relative base works both at a domain root and under GitHub Pages'
// /<repo>/ path; override with VITE_BASE=/warmux/ if absolute URLs are needed.
export default defineConfig({
  base: process.env.VITE_BASE || './',
  plugins: [vue(), serviceWorker()],
  build: { target: 'es2022', assetsInlineLimit: 0 },
  server: { host: true },
  preview: { host: true },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
} as never)
