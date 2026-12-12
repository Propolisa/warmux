#!/usr/bin/env node
// Opens a debug snapshot (web/src/engine/snapshot.ts) in headless Chromium as
// its player saw it: the page at their size, pixel ratio and touch, the game
// played to its moment and paused there, the same view. Then a screenshot,
// and the snapshot's own screenshot beside it, to compare. Serves web/dist
// (npm run build, with the engine of scripts/build-web.sh), or BASE.
//   node web/scripts/snapshot.mjs <snapshot.json> [out.png]
//     BASE=http://localhost:5173/  another server of the client (a dev server)
//     GPU=0                        software rendering (SwiftShader otherwise)
// As a module, for a script that goes on from there (unpause, step, diff):
//   const { page, snapshot, close } = await openSnapshot('s.json')
import { createServer } from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = path.resolve(import.meta.dirname, '..', '..')
const { chromium } = createRequire(import.meta.url)('playwright')
const SNAPSHOT_PATH = '/__snapshot.json'
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg' }

/** web/dist, and the snapshot at SNAPSHOT_PATH. */
function serve(dir, snapshotFile) {
  return createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    const file = name === SNAPSHOT_PATH ? snapshotFile : path.join(dir, name.endsWith('/') ? `${name}index.html` : name)
    if (file !== snapshotFile && !file.startsWith(dir) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' })
    fs.createReadStream(file).pipe(res)
  }).listen(0)
}

/** Opens the snapshot; resolves once its moment is shown (throws if the page says it failed). */
export async function openSnapshot(file, { base = process.env.BASE, gpu = process.env.GPU !== '0', timeout = 300_000 } = {}) {
  const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'))
  const server = base ? null : serve(path.join(root, 'web', 'dist'), path.resolve(file))
  const origin = base ?? `http://localhost:${server.address().port}/`
  // ?snapshot= takes a URL: ours, or (another server) the file's contents as a data URL
  const url = server ? SNAPSHOT_PATH : `data:application/json;base64,${fs.readFileSync(file).toString('base64')}`
  const browser = await chromium.launch({ args: [...(gpu ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--disable-gpu']), '--autoplay-policy=no-user-gesture-required'] })
  const { viewport: [width, height], dpr, touch } = snapshot.device
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, hasTouch: touch, serviceWorkers: 'block' })
  const page = await context.newPage()
  page.on('pageerror', (e) => console.log('[page:error]', e.message))
  page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning' || process.env.VERBOSE) && console.log(`[page:${m.type()}]`, m.text()))
  const close = async () => { await browser.close(); server?.close() }
  await page.goto(`${new URL(`?snapshot=${encodeURIComponent(url)}`, origin)}`)
  const state = await page.waitForFunction(() => document.documentElement.dataset.snapshot, null, { timeout, polling: 250 })
  if ((await state.jsonValue()) !== 'ready') { await close(); throw new Error('the snapshot did not open (see the page messages above)') }
  return { browser, page, snapshot, close }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, out = file.replace(/\.json$/, '') + '-loaded.png'] = process.argv.slice(2)
  if (!file) { console.error('usage: node web/scripts/snapshot.mjs <snapshot.json> [out.png]'); process.exit(2) }
  const t0 = Date.now()
  const { page, snapshot, close } = await openSnapshot(file)
  const { map, time, x, y, zoom } = snapshot.game
  console.log(`${map} at ${(time / 1000).toFixed(2)} s, view (${x}, ${y}) ×${zoom}, opened in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
  console.log(`shown at ${await page.evaluate(() => document.documentElement.dataset.snapshotTime)} ms of game time`)
  await page.screenshot({ path: out })
  console.log(`screenshot: ${out}`)
  if (snapshot.screenshot) {
    const original = out.replace(/\.png$/, '') + '-original.jpg'
    fs.writeFileSync(original, Buffer.from(snapshot.screenshot.split(',')[1], 'base64'))
    console.log(`the player's: ${original}`)
  }
  await close()
}
