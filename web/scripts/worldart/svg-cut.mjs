#!/usr/bin/env node
// Offline helper (NOT run in CI): cuts the source SVGs of world-art.py out of
// an artist's drawing in data-src/. Inkscape stamps each area its PNG was
// exported from with inkscape:export-filename (in the character drawings, a
// thin rectangle per body part on a "canevas" layer, or each element of a
// selection exported on its own); for every such area whose
// file is among the given shipped PNGs and whose size is that PNG's, this writes
// <out>/<png name>.svg: the drawing seen through that area, at the PNG's size,
// keeping only what shows there (and the gradients/clips it uses), without the
// helper layers (export frames, anchors, notes) and editor metadata.
//
// Usage:  node web/scripts/worldart/svg-cut.mjs drawing.svgz out-dir a.png=WxH [b.png=WxH ...]   (needs playwright)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const [src, outDir, ...pngs] = process.argv.slice(2)
const wanted = Object.fromEntries(pngs.map((p) => { const [n, s] = p.split('='); return [n, s.split('x').map(Number)] }))

function cut ({ wanted }) {
  const svg = document.querySelector('svg')
  const INK = 'http://www.inkscape.org/namespaces/inkscape'
  const label = (e) => e.getAttribute('inkscape:label') || e.getAttributeNS(INK, 'label') || ''
  const helper = /canevas|canvas|frame|anchor|texte|text|guide/i
  const docBox = (e) => {
    const b = e.getBBox(), m = e.getCTM(), sw = parseFloat(getComputedStyle(e).strokeWidth) || 0
    const pts = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]].map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f])
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), s = getComputedStyle(e).stroke !== 'none' ? sw / 2 * Math.hypot(m.a, m.b) : 0
    return [Math.min(...xs) - s, Math.min(...ys) - s, Math.max(...xs) - Math.min(...xs) + 2 * s, Math.max(...ys) - Math.min(...ys) + 2 * s]
  }
  // a file name, as the artists also wrote it (baseballcap.png for baseball_cap.png)
  const name = (path) => path.split(/[\\/]/).pop().replace(/[-_]/g, '')
  const byName = Object.fromEntries(Object.keys(wanted).map((f) => [name(f), f]))
  // the export areas, rectangles first, and every element an export was stamped on
  const areas = {}, stamped = {}
  for (const e of svg.querySelectorAll('*')) {
    const f = byName[name(e.getAttribute('inkscape:export-filename') || '')]
    if (!f || !e.getBBox) continue
    ;(stamped[f] ??= []).push(e)
    const box = docBox(e), [w, h] = wanted[f]
    if (Math.abs(box[2] - w) > 1 || Math.abs(box[3] - h) > 1) continue
    ;(areas[f] ??= []).push({ box, rect: e.localName === 'rect', el: e })
  }
  // helper layers off; everything else is the art
  const layers = [...svg.querySelectorAll('g')].filter((g) => g.getAttribute('inkscape:groupmode') === 'layer')
  for (const l of layers) if (helper.test(label(l)) || getComputedStyle(l).display === 'none') l.remove()
  for (const e of [...svg.querySelectorAll('text, flowRoot, metadata')]) e.remove()
  for (const e of [...svg.querySelectorAll('*')]) if (/^sodipodi:/.test(e.tagName)) e.remove()
  const leaves = [...svg.querySelectorAll('path, rect, circle, ellipse, line, polyline, polygon, use, image')].filter((e) => !e.closest('defs, clipPath, mask, pattern, marker, symbol'))
  const boxes = new Map(leaves.map((e) => { try { return [e, docBox(e)] } catch { return [e, null] } }))
  const out = {}
  for (const [file, list] of Object.entries(areas)) {
    const area = list.sort((a, b) => b.rect - a.rect)[0]
    const [x, y, w, h] = area.box
    const [pw, ph] = wanted[file]
    // keep the leaves that overlap the area (generously: blur and strokes spill over); an area
    // that is a drawing itself (a selection exported on its own: an item worn over a head) keeps
    // only that selection (Inkscape stamps every selected element); an area drawn on a helper
    // layer is just a frame
    const selection = stamped[file].filter((s) => s.isConnected)
    const inside = (e) => selection.some((s) => s.contains(e))
    const own = !area.rect && leaves.some(inside)
    const keep = new Set(leaves.filter((e) => { const b = boxes.get(e); return (!own || inside(e)) && b && b[0] < x + w + 2 && b[0] + b[2] > x - 2 && b[1] < y + h + 2 && b[1] + b[3] > y - 2 }))
    // and what the kept clones (<use>) show
    for (const e of keep) {
      if (e.localName !== 'use') continue
      const ref = document.getElementById((e.getAttribute('href') || e.getAttribute('xlink:href') || '#').slice(1))
      if (ref) for (const l of [ref, ...ref.querySelectorAll('*')]) if (boxes.has(l)) keep.add(l)
    }
    const c = svg.cloneNode(true)
    const all = [...svg.querySelectorAll('*')], copies = [...c.querySelectorAll('*')]
    const twin = new Map(all.map((e, i) => [e, copies[i]]))
    for (const e of leaves) if (!keep.has(e)) twin.get(e).remove()
    // drop groups left empty, then defs nothing refers to
    for (let again = true; again;) {
      again = false
      for (const g of [...c.querySelectorAll('g')]) if (!g.querySelector('path, rect, circle, ellipse, line, polyline, polygon, use, image')) { g.remove(); again = true }
      const refs = new Set([...c.outerHTML.matchAll(/#([^\s"'()]+)/g)].map((m) => m[1]))
      for (const d of [...c.querySelectorAll('defs > *, defs > defs > *')]) {
        if (d.localName !== 'defs' && !refs.has(d.getAttribute('id'))) { d.remove(); again = true }
      }
    }
    const refs = new Set([...c.outerHTML.matchAll(/#([^\s"'()]+)/g)].map((m) => m[1]))
    for (const e of [c, ...c.querySelectorAll('*')]) {
      for (const a of [...e.attributes]) if (/^(inkscape|sodipodi):/.test(a.name) || (a.name === 'id' && !refs.has(a.value))) e.removeAttribute(a.name)
    }
    const walker = document.createTreeWalker(c, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_COMMENT)
    const junk = []
    for (let n; (n = walker.nextNode());) if (n.nodeType === 8 || (!n.data.trim() && n.parentNode.localName !== 'tspan')) junk.push(n)
    junk.forEach((n) => n.remove())
    for (let d; (d = [...c.querySelectorAll('defs')].find((x) => !x.children.length));) d.remove()
    for (const a of [...c.attributes]) if (/^xmlns:(dc|cc|rdf|svg|sodipodi|inkscape)$/.test(a.name)) c.removeAttribute(a.name)
    // in the PNG's pixels: the area, stretched to the PNG's size as Inkscape's export did
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g')
    g.setAttribute('transform', `matrix(${pw / w} 0 0 ${ph / h} ${-x * pw / w} ${-y * ph / h})`)
    g.append(...[...c.childNodes].filter((n) => n.localName !== 'defs'))
    c.append(g)
    for (const a of ['style', 'version']) c.removeAttribute(a)
    c.setAttribute('width', pw); c.setAttribute('height', ph); c.setAttribute('viewBox', `0 0 ${pw} ${ph}`)
    out[file] = new XMLSerializer().serializeToString(c).replace(/></g, '>\n<')
  }
  return out
}

let text = readFileSync(src)
if (text[0] === 0x1f) text = gunzipSync(text)
const browser = await chromium.launch()
const page = await browser.newPage()
await page.setContent(`<body style="margin:0">${text.toString('utf8').replace(/<\?xml[^>]*>|<!DOCTYPE[^>]*>/g, '')}</body>`)
const out = await page.evaluate(cut, { wanted })
await browser.close()
mkdirSync(outDir, { recursive: true })
for (const [file, svg] of Object.entries(out)) writeFileSync(join(outDir, file + '.svg'), svg + '\n')
console.log(Object.keys(out).join(' '))
