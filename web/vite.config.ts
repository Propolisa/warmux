import { execSync } from 'node:child_process'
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
      // (all but AVBD's physics: fetched only where it runs, high Quality with WebGPU; then cached as it is used)
      const shell = ['./', 'catalog.json', 'manifest.webmanifest', 'assets/font/Ubuntu-R.ttf', ...files.filter((f) => f !== 'sw.js' && !/^assets\/avbd-/.test(f))]
      const version = createHash('sha1').update(files.join()).digest('hex').slice(0, 10)
      const sw = `${dir}/sw.js`
      writeFileSync(sw, `self.__PRECACHE__ = ${JSON.stringify(shell)}\nself.__VERSION__ = '${version}'\n${readFileSync(sw, 'utf8')}`)
    },
  }
}

// Relative base works both at a domain root and under GitHub Pages'
// /<repo>/ path; override with VITE_BASE=/warmux/ if absolute URLs are needed.
// What the main menu's footer shows: when and from which commit this build was made.
const build = {
  time: new Date().toISOString(),
  commit: (process.env.GITHUB_SHA ?? execSync('git rev-parse HEAD', { encoding: 'utf8' })).trim(),
}

export default defineConfig({
  base: process.env.VITE_BASE || './',
  define: { __BUILD__: JSON.stringify(build) },
  plugins: [vue(), serviceWorker()],
  build: { target: 'es2022', assetsInlineLimit: 0 },
  server: { host: true },
  preview: { host: true },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
} as never)
