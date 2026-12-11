#!/usr/bin/env node
// Browser smoke test of the wasm engine (after scripts/build-web.sh): serves
// the repository, opens scripts/web-harness.html in headless Chromium, starts
// a local game through the bridge, plays a few seconds and measures the frame
// rate, also on a throttled CPU (low-end phone): with the world drawn on the
// GPU (web/src/render, bundled here when the web workspace's dependencies are
// installed), then in software, and the level the "Quality" option's Auto
// would settle on at each rate (web/src/render/quality.ts). Then a generated
// map: its ground's polygons as sent to the renderer must cover its pixels.
//   node scripts/web-smoke.mjs [outdir]   screenshots (+ video with VIDEO=1)
import { createServer } from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const root = path.resolve(import.meta.dirname, '..')
const out = path.resolve(process.argv[2] ?? `${root}/engine/build-web/smoke`)
const { chromium } = createRequire(import.meta.url)('playwright')
fs.mkdirSync(out, { recursive: true })

const types = { '.html': 'text/html', '.js': 'text/javascript', '.ts': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' }
const server = createServer((req, res) => {
  const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!file.startsWith(root) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' })
  fs.createReadStream(file).pipe(res)
}).listen(0)
// The GPU world renderer, bundled for the harness (esbuild comes with Vite)
let render = ''
try {
  const require = createRequire(`${root}/web/package.json`)
  // (Vite's `?raw` imports: the file's text)
  const raw = { name: 'raw', setup(b) {
    b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: path.resolve(a.resolveDir, a.path.slice(0, -4)), namespace: 'raw' }))
    b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: fs.readFileSync(a.path, 'utf8'), loader: 'text' }))
  } }
  const build = (entry, out) => require('esbuild').build({ entryPoints: [`${root}/web/src/render/${entry}`], bundle: true, format: 'esm',
    minify: true, outfile: `${root}/engine/build-web/${out}`, logLevel: 'error', plugins: [raw] })
  await build('index.ts', 'render.js')
  await build('layer3d/worker.ts', 'worker.ts') // (the 3D layer's worker, by its source's name beside the bundle)
  await build('quality.ts', 'quality.mjs') // Auto's judgement, run here on the frame times measured
  render = '?render=/engine/build-web/render.js'
} catch (e) { console.log(`no GPU renderer (${e.code ?? e.message}): software only`) }
const url = `http://localhost:${server.address().port}/scripts/web-harness.html${render}`

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] })
const context = await browser.newContext({
  viewport: { width: 960, height: 540 }, deviceScaleFactor: 1,
  ...(process.env.VIDEO && { recordVideo: { dir: out, size: { width: 960, height: 540 } } }),
})
const page = await context.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => (m.type() === 'error' || process.env.VERBOSE) && console.log(`[page:${m.type()}]`, m.text()))
const event = (type, timeout = 60_000) =>
  page.waitForFunction((t) => window.events?.some((e) => e.type === t), type, { timeout, polling: 100 })
// Frames presented by the engine per second (counted at its yield point),
// and the game frames' durations.
const fps = async (ms) => {
  const n = await page.evaluate(() => { window.frameTimes = []; return Module.frames })
  await page.waitForTimeout(ms)
  const [frames, times] = await page.evaluate(() => [Module.frames, window.frameTimes])
  return [Math.round((frames - n) * 1000 / ms), times.slice(1).map((t, i) => t - times[i])]
}

let t = Date.now()
await page.goto(url)
await event('ready')
console.log(`ready in ${Date.now() - t} ms`)

t = Date.now()
await page.evaluate(() => Module.ccall('wx_start_game', null, ['string'], [JSON.stringify({
  map: window.map, mode: 'classic',
  teams: [{ id: 'tux', player: 'human', characters: 4 }, { id: 'firefox', player: 'ai', characters: 4 }],
})]))
await event('game-started')
console.log(`game started in ${Date.now() - t} ms`)
await page.waitForTimeout(3000)
await page.screenshot({ path: `${out}/game.png` })

// Walk and aim at once at a speed between "slowly" and normal, as the analog
// sticks do (web/src/input/axis.ts: the slow and the normal action in turn):
// the character keeps walking (no standing pose in between) and keeps aiming.
await page.waitForFunction(() => window.events.findLast((e) => e.type === 'turn')?.data?.mine, null, { timeout: 90_000, polling: 100 })
const steer = await page.evaluate(async () => {
  const send = (o) => Module.ccall('wx_command', null, ['string'], [JSON.stringify(o)])
  const key = (action, pressed) => send({ type: 'key', action, pressed })
  const state = () => JSON.parse(Module.ccall('wx_active_character', 'string', [], []))
  send({ type: 'weapon', id: 'bazooka' })
  await new Promise((r) => setTimeout(r, 500))
  const samples = [state()]
  // Aim toward the side with room: the angle may start at a limit.
  const bases = ['move_right', samples[0].angle > 0 ? 'up' : 'down']
  let held = ''
  for (let i = 0; i < 12; i++) {
    const pace = i % 2 ? '_slowly' : ''
    for (const base of bases) { key(base + pace, true); if (held) key(base + held, false) }
    held = pace
    for (const end = performance.now() + 120; performance.now() < end;) {
      await new Promise(requestAnimationFrame)
      samples.push(state())
    }
  }
  for (const base of bases) key(base + held, false)
  const [first, last] = [samples[0], samples.at(-1)]
  // Stops: the walk giving way to the standing pose (a fall's landing may, once).
  const stops = samples.filter((s, i) => i && samples[i - 1].movement === 'walk' && s.movement === 'breathe').length
  return { walked: last.x - first.x, aimed: Math.abs(first.angle - last.angle), from: first.angle, to: last.angle, stops }
})
console.log('walk and aim at once:', JSON.stringify(steer))
if (steer.stops > 1 || steer.aimed <= 0) errors.push(`walk and aim at once: ${JSON.stringify(steer)}`)

// Walk and jump a bit so the frames are not idle.
await page.locator('#canvas').click()
for (const key of ['ArrowRight', 'ArrowRight', 'Enter', 'ArrowLeft']) {
  await page.keyboard.down(key); await page.waitForTimeout(400); await page.keyboard.up(key)
}
// Frames per second at 1×, 4× and 6× CPU throttling, prefixed: on the GPU, then in software.
const result = {}
const cdp = await context.newCDPSession(page)
const RATES = [1, 4, 6]
const durations = {} // per level, per rate
const rates = async (prefix, level) => {
  for (const rate of RATES) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate })
    let ms
    ;[result[`${prefix}fps${rate > 1 ? `_cpu_x${rate}` : ''}`], ms] = await fps(3000)
    ;(durations[level] ??= []).push(ms)
  }
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
}
// The zoom (map/camera.h), view only: the whole map in view, then a sweep
// between it and the closest, a new zoom every frame (redrawn in full).
const zoom = (z) => page.evaluate((z) => Module.ccall('wx_command', null, ['string'], [JSON.stringify({ type: 'zoom', zoom: z, x: 480, y: 270 })]), z)
const zoomRates = async (prefix) => {
  await zoom(0) // the least there is: the whole map
  await rates(`${prefix}zoom_fit_`)
  await page.screenshot({ path: `${out}/game-${prefix}zoom-fit.png` })
  await page.evaluate(() => requestAnimationFrame(window.sweep = (t) => {
    Module.ccall('wx_command', null, ['string'], [JSON.stringify({ type: 'zoom', zoom: 0.25 * 8 ** ((1 - Math.cos(t / 1000 * Math.PI)) / 2), x: 480, y: 270 })])
    if (window.sweep) requestAnimationFrame(window.sweep)
  }))
  await rates(`${prefix}zoom_sweep_`)
  await page.evaluate(() => { window.sweep = null })
  await zoom(1)
}
if (render) {
  result.gpu = await page.evaluate(() => Module.sceneStats) // quads and draw calls of a frame
  await rates('gpu_', 'high')
  await page.screenshot({ path: `${out}/game-gpu.png` })
  await zoomRates('gpu_')
  await page.evaluate(() => window.detachRenderer())
  await page.waitForTimeout(500)
}
await rates('', 'medium')
// The level Auto settles on at each rate (render/quality.ts): the highest one
// whose frames pass its judgement (over 3 s here, JUDGE_MS in a game), else Low.
if (render) {
  const { LEVELS, TARGET_FPS, fails } = await import(`${root}/engine/build-web/quality.mjs`)
  RATES.forEach((rate, i) => {
    const level = LEVELS.toReversed().find((l) => durations[l] && !fails(durations[l][i], 1000 / TARGET_FPS)) ?? 'low'
    result[`auto${rate > 1 ? `_cpu_x${rate}` : ''}`] = level
  })
}
await zoomRates('')
await page.screenshot({ path: `${out}/game-later.png` })

// Keys typed into a page's text field are the field's (SDL would prevent their
// default: nothing typed); with no field focused, the game gets them.
await page.evaluate(() => document.body.append(Object.assign(document.createElement('input'), { id: 'field' })))
await page.locator('#field').focus()
await page.keyboard.type('Bob x')
await page.keyboard.press('Backspace')
const typed = await page.locator('#field').inputValue()
await page.evaluate(() => document.getElementById('field').remove())
// Listening before the press (a pending evaluate may run after it: the wait never ended)
await page.evaluate(() => { window.gameKey = new Promise((r) => addEventListener('keydown', (e) => r(e.defaultPrevented), { once: true })) })
await page.keyboard.press('ArrowLeft')
const gameKey = page.evaluate(() => window.gameKey)
// Outside a match the page says so (<html data-keys="page">): Tab moves on
// between its controls instead of reaching the game.
await page.evaluate(() => {
  document.documentElement.dataset.keys = 'page'
  document.body.append(...['a', 'b'].map((id) => Object.assign(document.createElement('button'), { id })))
  document.getElementById('a').focus()
})
await page.keyboard.press('Tab')
const tabbed = await page.evaluate(() => {
  const on = document.activeElement.id
  for (const id of ['a', 'b']) document.getElementById(id).remove()
  delete document.documentElement.dataset.keys
  return on === 'b'
})
const keys = { typed, game: await gameKey, tabbed }
console.log('keys:', JSON.stringify(keys))
if (keys.typed !== 'Bob ' || !keys.game || !keys.tabbed) errors.push(`keys: ${JSON.stringify(keys)}`)

await page.evaluate(() => Module.ccall('wx_command', null, ['string'], ['{"type":"quit"}']))
await event('quit', 15_000)

// A generated ground (map/random_map.cpp): its polygons as the renderer gets
// them (engine/src/web/scene.cpp GROUND_FILL), filled even-odd at 1 ground
// pixel, against the ground's opaque pixels: intersection over union.
if (render) {
  await page.goto(`${url}&map=randomamoebas`)
  await event('ready')
  await page.evaluate(() => Module.ccall('wx_start_game', null, ['string'], [JSON.stringify({
    map: window.map, mode: 'classic', teams: [{ id: 'tux', player: 'human', characters: 1 }, { id: 'firefox', player: 'human', characters: 1 }] })]))
  await page.waitForFunction(() => window.events.findLast((e) => e.type === 'turn')?.data?.mine, null, { timeout: 90_000, polling: 100 })
  result.ground_iou = await page.evaluate(() => new Promise((done) => {
    const shown = Module.onScene
    Module.sceneEpoch = (Module.sceneEpoch ?? 0) + 1 // everything sent again
    Module.onScene = (list) => {
      shown?.(list)
      const i = list && new Int32Array(list.heap.buffer, list.list, list.count)
      if (!i?.some((w, r) => r % 16 === 0 && w === 5)) return
      Module.onScene = shown
      let size = [0, 0], origin = [0, 0], alpha = new Uint8Array(0)
      const canvas = new OffscreenCanvas(1, 1), g = canvas.getContext('2d', { willReadFrequently: true })
      for (let r = 0; r < list.count; r += 16) {
        if (i[r] === 5) {
          size = [i[r + 1], i[r + 2]]; origin = [i[r + 5], i[r + 6]]; alpha = new Uint8Array(size[0] * size[1])
          Object.assign(canvas, { width: size[0], height: size[1] })
          g.translate(origin[0], origin[1])
          g.fillStyle = '#fff'
        }
        if (i[r] === 8) {
          const points = new Float32Array(list.heap.buffer, i[r + 7], i[r + 6] * 2)
          g.beginPath()
          for (let k = 0; k < points.length; k += 2) g.lineTo(points[k], points[k + 1])
          g.fill('evenodd')
        }
        if (i[r] === 6 && i[r + 3])
          for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++)
            if (i[r + 2] + y < size[1] && i[r + 1] + x < size[0]) alpha[(i[r + 2] + y) * size[0] + i[r + 1] + x] = list.heap[i[r + 3] + y * i[r + 4] + x * 4 + 3]
      }
      const drawn = g.getImageData(0, 0, size[0], size[1]).data
      let both = 0, either = 0
      alpha.forEach((a, p) => { const d = drawn[p * 4 + 3] >= 128; both += +(a >= 128 && d); either += +(a >= 128 || d) })
      done(Math.round(both / either * 1000) / 1000)
    }
  }))
  console.log(`generated ground covered by its polygons: IoU ${result.ground_iou}`)
  if (!(result.ground_iou > 0.98)) errors.push(`generated ground IoU ${result.ground_iou}`)

  // Remastered, the same ground's look: its polygons' colour (the rim, along
  // the ground's edge) and its pattern's lighter dots must be drawn, each over
  // a share of the ground in view.
  await page.evaluate(() => window.detachRenderer())
  await page.evaluate(() => window.attachRenderer({ art: true }))
  await page.waitForTimeout(6000)
  result.ground_look = await page.evaluate(() => new Promise((done) => {
    const shown = Module.onScene
    Module.sceneEpoch = (Module.sceneEpoch ?? 0) + 1 // its fills sent again
    let rim = null
    Module.onScene = (list) => {
      shown?.(list)
      if (!list) return
      const i = new Int32Array(list.heap.buffer, list.list, list.count)
      for (let r = 0; r < list.count && !rim; r += 16) if (i[r] === 8) rim = [i[r + 2], i[r + 3], i[r + 4]]
      if (!rim) return
      Module.onScene = shown
      const world = document.querySelector('canvas.wx-world'), g = new OffscreenCanvas(world.width, world.height).getContext('2d')
      g.drawImage(world, 0, 0) // (in the frame's task: its pixels still there)
      const { data, width, height } = g.getImageData(0, 0, world.width, world.height)
      const near = (p, c, d = 14) => Math.abs(data[p] - c[0]) <= d && Math.abs(data[p + 1] - c[1]) <= d && Math.abs(data[p + 2] - c[2]) <= d
      const dot = (p) => data[p] > rim[0] + 15 && data[p + 1] > rim[1] + 15 && Math.abs(data[p + 1] - data[p + 2]) < 16 // lighter than the rim, the same hue
      let ground = 0, dots = 0, edge = 0
      for (let y = 0; y < height; y++) for (let x = 16; x < width - 16; x++) {
        const p = (y * width + x) * 4
        if (near(p, rim)) { ground++; if (!near(p - 64, rim, 60) || !near(p + 64, rim, 60)) edge++ } // the rim: something else within 16 px
        else if (dot(p)) { ground++; dots++ }
      }
      done({ rim_edge: Math.round(edge / width / height * 1e4) / 1e4, dots: Math.round(dots / width / height * 1e4) / 1e4 })
    }
  }))
  console.log(`remastered generated ground: ${JSON.stringify(result.ground_look)} (shares of the frame)`)
  if (!(result.ground_look.rim_edge > 0.002 && result.ground_look.dots > 0.01)) errors.push(`remastered generated ground: ${JSON.stringify(result.ground_look)}`)
}
await context.close()
await browser.close()
server.close()
console.log(JSON.stringify({ ...result, errors }, null, 1))
process.exit(errors.length ? 1 : 0)
