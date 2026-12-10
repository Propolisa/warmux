#!/usr/bin/env node
// One-off offline step (NOT run in CI): cut the menu buttons and icons out of
// the original Inkscape drawings they were exported from (data-src/*.svgz)
// into web/public/hd/menu/<name>.svg, which gen-catalog.mjs prefers over
// the small engine/data PNGs. Same shapes, colours and shading as the PNGs:
// each window below was fitted to its PNG (pixel error ~1-6 %).
//
// Each frame is optically centred: the window is moved (and grown, never
// cropped) so that the frame's centre is halfway between the bounding-box
// centre and the centroid of the opaque art (soft shadows ignored), as a
// designer would sit a check mark in its button or a picture in its ring;
// round buttons and rings ('circle') are centred on their circle instead.
// Two-frame sprites (normal, hover) keep their layout.
//
// (hd/menu/send_txt.svg, the chat's keyboard, has no drawing: it is the 16 px
// pixel art redrawn by hand on its grid, one frame, as both its uses show it.)
//
// Usage:  node web/scripts/vector-icons.mjs        (needs playwright and npx svgo)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = join(root, 'web', 'public', 'hd', 'menu')
const { chromium } = createRequire(import.meta.url)('playwright')

// name: [source drawing, frame size (px, the PNG's), frame windows [x, y, w, h] in the
// drawing's units (fitted to the PNG; the second one, if any, is the hover frame),
// layout of the frames ('v' below each other, 'h' side by side), centring ('optical', 'circle' or none)]
const JOBS = {
  validate: ['interface/check', [32, 32], [[55.77, -0.83, 31.78, 31.78], [55.77, 30.95, 31.78, 31.78]], 'v'],
  cancel: ['interface/check', [32, 32], [[20.14, -0.59, 31.88, 31.88], [20.14, 31.29, 31.88, 31.88]], 'v'],
  big_left: ['interface/buttons', [40, 40], [[0, 0, 40, 40], [40, 0, 40, 40]], 'h', 'circle'],
  big_right: ['interface/buttons', [40, 40], [[0, 42, 40, 40], [40, 42, 40, 40]], 'h', 'circle'],
  left: ['interface/buttons', [20, 20], [[106.3, 63.28, 20.2, 20.2], [126.5, 63.28, 20.2, 20.2]], 'h', 'circle'],
  right: ['interface/buttons', [20, 20], [[106.27, 43.21, 20.25, 20.25], [126.52, 43.21, 20.25, 20.25]], 'h', 'circle'],
  enabled: ['interface/enabled-disabled-numeric', [110, 110], [[-0.03, -0.03, 109.82, 109.82]], 'v', 'circle'],
  disabled_back: ['interface/enabled-disabled-numeric', [110, 110], [[-0.22, 121.79, 110.17, 110.17]], 'v', 'circle'],
  disabled_front: ['interface/enabled-disabled-numeric', [52, 56], [[141.77, 148.73, 52.3, 56.33]], 'v'],
  annulus_background: ['interface/enabled-disabled-numeric', [110, 110], [[-0.27, 363.15, 110.21, 110.21]], 'v', 'circle'],
  annulus_foreground: ['interface/enabled-disabled-numeric', [110, 110], [[113.02, 363.27, 109.9, 109.9]], 'v', 'circle'],
  init_energy: ['menu_elements', [100, 100], [[0.16, 391.46, 99.58, 99.58]]],
  death_energy: ['menu_elements', [100, 100], [[200.36, 391.74, 99.29, 99.29]]],
  gravity: ['menu_elements', [100, 100], [[103.38, 291.46, 99.65, 99.65]]],
  bip: ['menu_elements', [100, 100], [[1.52, 181.77, 99.38, 99.38]]],
  fps: ['menu_elements', [41, 44], [[442.38, 210.6, 40.87, 43.86]]],
  resolution: ['menu_elements', [41, 44], [[339.05, 210.35, 41.07, 44.08]]],
  music_enable: ['menu_elements', [53, 53], [[229.75, 314.68, 53.37, 53.37]]],
  sound_frequency: ['menu_elements', [53, 41], [[230.15, 212.05, 52.45, 40.58]]],
  display_wind_particles: ['menu_elements', [58, 35], [[433.8, 120.25, 57.92, 34.95]]],
  padlock: ['menu_elements', [20, 20], [[33.77, 626.51, 20.01, 20.01]]],
  team_number: ['menu_elements', [64, 53], [[438.43, 414.67, 64.37, 53.31]]],
  timing_turn: ['menu_elements', [100, 100], [[0.41, 491.68, 99.3, 99.3]]],
  timing_death: ['menu_elements', [100, 100], [[102.29, 491.74, 99.23, 99.23]]],
  timing_switch: ['menu_elements', [100, 100], [[200.19, 491.45, 99.67, 99.67]]],
  max_energy: ['menu_elements', [100, 100], [[103.1, 392.5, 97.98, 97.98]]],
}
// These carry text (clock numbers, flag letters) that a browser would draw in
// whatever font it has: they ship as a 3x WebP rendering, inside an SVG of the
// PNG's size so that they show at the same size. (The drawing's
// add/del_custom_team differ from the PNGs: upscale-art.py does those.)
const RASTER = new Set(['team_number', 'timing_turn', 'timing_death', 'timing_switch', 'max_energy'])
const RASTER_SCALE = 3

const browser = await chromium.launch()
const page = await browser.newPage()
const sources = {}
let total = 0
for (const [name, [src, [fw, fh], windows, layout = 'v', centre = 'optical']] of Object.entries(JOBS)) {
  sources[src] ??= gunzipSync(readFileSync(join(root, 'data-src', `${src}.svgz`))).toString('utf8').replace(/<\?xml[^>]*>|<!DOCTYPE[^>]*>/g, '')
  await page.setContent(`<body style="margin:0">${sources[src]}</body>`)
  const svg = await page.evaluate(async ({ windows, centre, fw, fh, layout }) => {
    const root = document.querySelector('svg')
    // The drawing in a given window, rasterised (alpha only) to find its optical centre.
    const raster = async (x, y, w, h, S) => {
      const c = root.cloneNode(true)
      c.setAttribute('viewBox', `${x} ${y} ${w} ${h}`); c.setAttribute('width', w * S); c.setAttribute('height', h * S)
      const img = new Image()
      img.src = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(c)], { type: 'image/svg+xml' }))
      await img.decode()
      const cv = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height })
      const g = cv.getContext('2d'); g.drawImage(img, 0, 0)
      return g.getImageData(0, 0, cv.width, cv.height)
    }
    const centred = async ([x, y, w, h]) => {
      const S = 8, m = Math.max(w, h) / 2 // look a bit around the window too
      const { data, width, height } = await raster(x - m, y - m, w + 2 * m, h + 2 * m, S)
      let n = 0, sx = 0, sy = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
        const a = data[(j * width + i) * 4 + 3]
        if (a < 128) continue // the art, not its soft shadow
        const px = x - m + (i + 0.5) / S, py = y - m + (j + 0.5) / S
        if (px < x || px > x + w || py < y || py > y + h) continue // only what the PNG shows
        n++; sx += px; sy += py; x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py)
      }
      const [cx, cy] = centre === 'circle' ? [(x0 + x1) / 2, y0 + (x1 - x0) / 2] : [((x0 + x1) / 2 + sx / n) / 2, ((y0 + y1) / 2 + sy / n) / 2]
      // Same size, unless the art would be cut: then grow both ways (keeps the aspect).
      const k = Math.max(1, (cx - x0) / (w / 2), (x1 - cx) / (w / 2), (cy - y0) / (h / 2), (y1 - cy) / (h / 2))
      return [cx - k * w / 2, cy - k * h / 2, k * w, k * h]
    }
    const frames = []
    for (const win of windows) frames.push(centre ? await centred(win) : win)
    // Keep only what any frame shows: drop each layer's children that are outside all windows.
    const ctm = root.getScreenCTM().inverse()
    const inside = (el) => {
      const r = el.getBoundingClientRect()
      if (!r.width && !r.height) return false
      const p = new DOMPoint(r.x, r.y).matrixTransform(ctm), q = new DOMPoint(r.right, r.bottom).matrixTransform(ctm)
      return frames.some(([x, y, w, h]) => p.x < x + w && q.x > x && p.y < y + h && q.y > y)
    }
    for (const layer of root.querySelectorAll(':scope > g'))
      for (const el of [...layer.children]) if (!inside(el)) el.remove()
    // Editor data out (its prefixes would be unbound in the standalone file).
    for (const el of root.querySelectorAll('*')) {
      if (el.localName === 'metadata' || el.localName.includes(':')) { el.remove(); continue }
      for (const a of [...el.attributes]) if (/^(?!xlink:|xml:)\w+:/.test(a.name)) el.removeAttribute(a.name)
    }
    // Inkscape lets blurs (the rings' shadows) spread past the default filter region; so may we.
    for (const f of root.querySelectorAll('filter')) if (f.getAttribute('filterUnits') !== 'userSpaceOnUse') Object.entries({ x: '-50%', y: '-50%', width: '200%', height: '200%' }).forEach(([k, v]) => f.setAttribute(k, v))
    const fmt = (v) => +v.toFixed(3)
    const defs = [...root.querySelectorAll(':scope > defs')].map((d) => d.innerHTML).join('')
    const art = [...root.children].filter((c) => c.tagName !== 'defs' && c.tagName !== 'metadata').map((c) => c.outerHTML).join('')
    const W = layout === 'h' ? fw * frames.length : fw, H = layout === 'h' ? fh : fh * frames.length
    const views = frames.map(([x, y, w, h], i) =>
      `<svg x="${layout === 'h' ? i * fw : 0}" y="${layout === 'h' ? 0 : i * fh}" width="${fw}" height="${fh}" viewBox="${[x, y, w, h].map(fmt).join(' ')}"><use href="#art"/></svg>`)
    if (views.length === 1) return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="${frames[0].map(fmt).join(' ')}"><defs>${defs}</defs>${art}</svg>`
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs>${defs}<g id="art">${art}</g></defs>${views.join('')}</svg>`
  }, { windows, centre, fw, fh, layout })
  mkdirSync(out, { recursive: true })
  const file = join(out, `${name}.svg`)
  if (RASTER.has(name)) {
    const url = await page.evaluate(async ({ svg, S }) => {
      const img = new Image()
      img.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
      await img.decode()
      const cv = Object.assign(document.createElement('canvas'), { width: img.width * S, height: img.height * S })
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height)
      return cv.toDataURL('image/webp', 0.9)
    }, { svg, S: RASTER_SCALE })
    const [w, h] = svg.match(/width="([\d.]+)" height="([\d.]+)"/).slice(1)
    writeFileSync(file, `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><image href="${url}" width="100%" height="100%"/></svg>`)
  } else {
    writeFileSync(file, svg)
    execFileSync('npx', ['-y', 'svgo@4', '--multipass', '-p', '2', '-q', file], { stdio: 'inherit' })
  }
  const size = readFileSync(file).length
  total += size
  console.log(`${file.slice(out.length + 1)} ${size} B`)
}
await browser.close()
console.log(`${Object.keys(JOBS).length} icons, ${total} B`)
