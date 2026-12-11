#!/usr/bin/env node
// Browser smoke test of the wasm engine (after scripts/build-web.sh): serves
// the repository, opens scripts/web-harness.html in headless Chromium, starts
// a local game through the bridge, plays a few seconds and measures the frame
// rate, also on a throttled CPU (low-end phone): with the world drawn on the
// GPU (web/src/render, bundled here when the web workspace's dependencies are
// installed), then in software, and the level the "Quality" option's Auto
// would settle on at each rate (web/src/render/quality.ts).
//   node scripts/web-smoke.mjs [outdir]   screenshots (+ video with VIDEO=1)
import { createServer } from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const root = path.resolve(import.meta.dirname, '..')
const out = path.resolve(process.argv[2] ?? `${root}/engine/build-web/smoke`)
const { chromium } = createRequire(import.meta.url)('playwright')
fs.mkdirSync(out, { recursive: true })

const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' }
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
  const build = (entry, out) => require('esbuild').build({ entryPoints: [`${root}/web/src/render/${entry}`], bundle: true, format: 'esm',
    minify: true, outfile: `${root}/engine/build-web/${out}`, logLevel: 'error' })
  await build('index.ts', 'render.js')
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
await context.close()
await browser.close()
server.close()
console.log(JSON.stringify({ ...result, errors }, null, 1))
process.exit(errors.length ? 1 : 0)
