#!/usr/bin/env node
// Offline helper of world-art.py (NOT run in CI): reads SVG files and
// prints, per file, every shape the browser would paint, in paint order, as
// JSON on stdout. The browser does the SVG semantics (CSS cascade, <use>,
// transforms, hidden layers, inherited opacity, gradient references), so the
// mesher only sees plain data:
//   { w, h, shapes: [{ d, m, fill, stroke, sw, join, cap, miter, rule, op, clips, blur, group, dash, dashoff, use, og }], skipped }
// d: path data in the shape's user space; m: [a b c d e f] user space -> SVG
// viewport (= image pixels, the SVGs are sized like the image they stand for);
// fill/stroke: null, { c: [r g b a] }, a gradient { g: 'linear'|'radial',
// v: [x1 y1 x2 y2] | [cx cy r fx fy fr], gm: gradient space -> user space, stops:
// [[offset r g b a]], spread: 0 pad 1 reflect 2 repeat } or a picture
// { img: data URL, im: unit square -> user space, a }, with fill-/stroke-opacity
// folded into the alphas;
// op: opacity of the shape and its groups multiplied; clips: clip paths
// (and masks, as their shapes' outline) of the shape and its groups, each
// { m, shapes: [{ d, m }] }; blur: Gaussian blur standard deviation in user units; group:
// null or the blurred group the shape is in, { id, blur (its user units), m, op (its opacity) }; og: null
// or the outermost see-through group (opacity under 1) the shape is in, { id, op (the opacity there) }:
// it is drawn as one layer, so a shape there opaque within it hides what it covers of the group's
// shapes under it; use:
// null or the <use>s the shape is drawn by, outermost first, [{ id, ref, m, op, clips (how many are from outside it) }].
//
// Usage:  node web/scripts/worldart/svg-shapes.mjs a.svg [b.svg ...] > shapes.json   (needs playwright)
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')

function extract () {
  const svg = document.querySelector('svg')
  const NS = 'http://www.w3.org/2000/svg'
  const byId = (url) => { const id = url && url.startsWith('url(') && url.match(/#([^"')]+)/); return id ? document.getElementById(id[1]) : null }
  // <use> -> a group holding a copy of what it references (nested uses too), so every shape has a CTM.
  for (let use; (use = svg.querySelector('use'));) {
    const ref = document.getElementById((use.getAttribute('href') || use.getAttribute('xlink:href') || '#').slice(1))
    const g = document.createElementNS(NS, 'g')
    for (const a of use.attributes) if (!/^(x|y|width|height|href|xlink:href)$/.test(a.name)) g.setAttribute(a.name, a.value)  // its id too: a <use> of this <use>
    g.setAttribute('transform', `${use.getAttribute('transform') || ''} translate(${use.x.baseVal.value} ${use.y.baseVal.value})`)
    // a repeatable motif (the mesh may draw it as an instance), nested ones too
    if (ref) g.setAttribute('data-wx-use', ref.id)
    if (ref && !ref.contains(use)) {
      const copy = ref.cloneNode(true)
      copy.removeAttribute('id')
      if (copy.localName === 'symbol') { const s = document.createElementNS(NS, 'g'); s.append(...copy.childNodes); g.append(s) } else g.append(copy)
    }
    use.replaceWith(g)
  }
  const mat = (m) => [m.a, m.b, m.c, m.d, m.e, m.f]
  const own = (el) => { const t = el.transform && el.transform.baseVal.consolidate(); return t ? mat(t.matrix) : [1, 0, 0, 1, 0, 0] }
  const num = (el, a) => { const v = el.getAttribute(a); return v === null ? null : v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v) }
  const pathData = (el) => {
    const n = (a) => num(el, a) || 0
    switch (el.localName) {
      case 'path': return el.getAttribute('d') || ''
      case 'rect': {
        const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(n)
        let rx = num(el, 'rx'), ry = num(el, 'ry'); rx = Math.min(rx ?? ry ?? 0, w / 2); ry = Math.min(ry ?? rx, h / 2)
        if (!rx || !ry) return `M${x} ${y}h${w}v${h}h${-w}z`
        return `M${x + rx} ${y}h${w - 2 * rx}a${rx} ${ry} 0 0 1 ${rx} ${ry}v${h - 2 * ry}a${rx} ${ry} 0 0 1 ${-rx} ${ry}` +
          `h${-(w - 2 * rx)}a${rx} ${ry} 0 0 1 ${-rx} ${-ry}v${-(h - 2 * ry)}a${rx} ${ry} 0 0 1 ${rx} ${-ry}z`
      }
      case 'circle': case 'ellipse': {
        const cx = n('cx'), cy = n('cy'), rx = num(el, 'r') ?? n('rx'), ry = num(el, 'r') ?? n('ry')
        return `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0z`
      }
      case 'line': return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`
      case 'polyline': case 'polygon': return 'M' + el.getAttribute('points') + (el.localName === 'polygon' ? 'z' : '')
    }
  }
  const rgba = (css, op) => { const v = css.match(/[\d.]+/g).map(Number); return [v[0], v[1], v[2], (v[3] ?? 1) * op] }
  const attr = (chain, a) => { for (const g of chain) if (g.hasAttribute(a)) return g.getAttribute(a); return null }
  const paint = (el, css, op) => {
    if (css === 'none') return null
    const g = byId(css)
    if (!g) return css.startsWith('url(') ? null : { c: rgba(css, op) }
    if (g.localName === 'pattern') {
      // a picture (texture) fill: <pattern patternUnits="userSpaceOnUse"><image/></pattern>
      const im = g.querySelector('image')
      if (!im) return null
      const n = (e, a) => num(e, a) || 0
      const pt = g.patternTransform && g.patternTransform.baseVal.consolidate()
      const im2user = mul(mul(pt ? mat(pt.matrix) : [1, 0, 0, 1, 0, 0], [1, 0, 0, 1, n(g, 'x'), n(g, 'y')]),
        [n(im, 'width'), 0, 0, n(im, 'height'), n(im, 'x'), n(im, 'y')])
      return { img: im.getAttribute('href') || im.getAttribute('xlink:href'), im: im2user, a: op }
    }
    const chain = [g]
    for (let h; (h = byId(`url(${chain.at(-1).getAttribute('xlink:href') || chain.at(-1).getAttribute('href')})`)) && !chain.includes(h);) chain.push(h)
    const stops = [...(chain.find((c) => c.querySelector('stop')) || g).querySelectorAll('stop')].map((s) => {
      const st = getComputedStyle(s)
      return [Math.min(1, Math.max(0, num(s, 'offset') || 0)), ...rgba(st.stopColor, Number(st.stopOpacity) * op)]
    })
    if (!stops.length) return null
    if (stops.length === 1) return { c: stops[0].slice(1) }
    const v = (a, d) => { const s = attr(chain, a); return s === null ? d : s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s) }
    const radial = g.localName === 'radialGradient'
    const coords = radial ? [v('cx', 0.5), v('cy', 0.5), v('r', 0.5)] : [v('x1', 0), v('y1', 0), v('x2', 1), v('y2', 0)]
    if (radial) coords.push(v('fx', coords[0]), v('fy', coords[1]), v('fr', 0))
    const tChain = chain.find((c) => c.hasAttribute('gradientTransform'))
    let gm = tChain ? mat(tChain.gradientTransform.baseVal.consolidate().matrix) : [1, 0, 0, 1, 0, 0]
    if ((attr(chain, 'gradientUnits') || 'objectBoundingBox') === 'objectBoundingBox') {
      const b = el.getBBox()
      gm = mul([b.width, 0, 0, b.height, b.x, b.y], gm)
    }
    const spread = ['pad', 'reflect', 'repeat'].indexOf(attr(chain, 'spreadMethod') || 'pad')
    return { g: radial ? 'radial' : 'linear', v: coords, gm, stops, spread: Math.max(0, spread) }
  }
  const mul = (p, q) => [p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1], p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3],
    p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5]]
  // A clip path's (or mask's) shapes, in the user space of the element that refers to it.
  const clipShapes = (c, el) => {
    const out = []
    const walk = (n, m) => {
      for (const k of n.children) {
        const km = mul(m, own(k))
        if (k.localName === 'g') walk(k, km)
        else { const d = pathData(k); if (d) out.push({ d, m: km }) }
      }
    }
    let base = own(c)
    if (c.getAttribute('clipPathUnits') === 'objectBoundingBox' || (c.localName === 'mask' && c.getAttribute('maskContentUnits') === 'objectBoundingBox')) {
      const b = el.getBBox(); base = mul([b.width, 0, 0, b.height, b.x, b.y], base)
    }
    walk(c, base)
    return out
  }
  const shapes = [], skipped = {}
  // A fill with a pattern of shapes (not a picture): its tiles' shapes, each clipped to its tile
  // and to the filled shape, as shapes of their own; true when the fill was such a pattern.
  const tiles = (el, d, m, st, op, clips, group) => {
    const chain = []
    for (let g = byId(st.fill); g && g.localName === 'pattern' && !chain.includes(g); g = byId(`url(${g.getAttribute('xlink:href') || g.getAttribute('href')})`)) chain.push(g)
    const content = chain.find((g) => g.children.length)
    if (!content || content.querySelector('image')) return false
    const v = (a, dflt) => { const g = chain.find((c) => c.hasAttribute(a)); return g ? num(g, a) : dflt }
    const probe = svg.appendChild(document.createElementNS(NS, 'path'))
    probe.setAttribute('d', d)
    const b = probe.getBBox()
    probe.remove()
    let [x, y, w, h] = [v('x', 0), v('y', 0), v('width', 0), v('height', 0)]
    const t = chain.find((c) => c.hasAttribute('patternTransform'))
    let pt = t ? mat(t.patternTransform.baseVal.consolidate().matrix) : [1, 0, 0, 1, 0, 0]
    if ((chain.find((c) => c.hasAttribute('patternUnits'))?.getAttribute('patternUnits') || 'objectBoundingBox') === 'objectBoundingBox') {
      [x, y, w, h] = [b.x + x * b.width, b.y + y * b.height, w * b.width, h * b.height]
    }
    const inner = (chain.find((c) => c.hasAttribute('patternContentUnits'))?.getAttribute('patternContentUnits') === 'objectBoundingBox')
      ? [b.width, 0, 0, b.height, 0, 0] : [1, 0, 0, 1, 0, 0]
    if (!(w > 0 && h > 0)) return true  // paints nothing
    // the tiles over the shape's box, in pattern space
    const det = pt[0] * pt[3] - pt[1] * pt[2], inv = [pt[3] / det, -pt[1] / det, -pt[2] / det, pt[0] / det,
      (pt[2] * pt[5] - pt[3] * pt[4]) / det, (pt[1] * pt[4] - pt[0] * pt[5]) / det]
    const corners = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]
      .map(([px, py]) => [inv[0] * px + inv[2] * py + inv[4], inv[1] * px + inv[3] * py + inv[5]])
    const [i0, i1] = [Math.floor((Math.min(...corners.map((c) => c[0])) - x) / w), Math.ceil((Math.max(...corners.map((c) => c[0])) - x) / w)]
    const [j0, j1] = [Math.floor((Math.min(...corners.map((c) => c[1])) - y) / h), Math.ceil((Math.max(...corners.map((c) => c[1])) - y) / h)]
    if ((i1 - i0) * (j1 - j0) > 2000) { skipped['pattern of too many tiles'] = (skipped['pattern of too many tiles'] || 0) + 1; return true }
    const filled = { m, shapes: [{ d, m: [1, 0, 0, 1, 0, 0] }], kind: 'clip' }
    const fop = op * Number(st.fillOpacity)
    for (let i = i0; i < i1; i++) {
      for (let j = j0; j < j1; j++) {
        const tm = mul(mul(m, pt), [1, 0, 0, 1, x + i * w, y + j * h])
        const tile = { m: tm, shapes: [{ d: `M0 0h${w}v${h}h${-w}z`, m: [1, 0, 0, 1, 0, 0] }], kind: 'clip' }
        for (const k of content.children) visit(k, fop, [...clips, filled, tile], mul(tm, inner), group)
      }
    }
    return true
  }
  // the standard deviation of an element's blur filter (user units), 0 for none
  const blurOf = (st) => {
    const f = byId(st.filter)
    if (!f) return 0
    const b = f.querySelector('feGaussianBlur')
    if (f.querySelectorAll('*').length !== (b ? 1 : 0)) skipped['filter other than a blur'] = (skipped['filter other than a blur'] || 0) + 1
    return b ? parseFloat(b.getAttribute('stdDeviation')) || 0 : 0
  }
  let groups = 0
  // pm: the parent's matrix, for the content of a pattern (no CTM there); group: the blurred
  // group the element is in ({ id, blur, m, op }: its shapes are blurred together)
  let uses = 0, ogs = 0
  const visit = (el, op, clips, pm = null, group = null, use = null, og = null) => {
    const st = getComputedStyle(el)
    if ((!pm && st.display === 'none') || /^(defs|clipPath|mask|marker|pattern|symbol|linearGradient|radialGradient|filter|metadata|title|desc|style|script)$/.test(el.localName) ||
        el.namespaceURI !== NS) return
    op *= Number(st.opacity)
    if (op <= 0) return
    const m = pm ? mul(pm, own(el)) : el.getCTM() ? mat(el.getCTM()) : null
    for (const [prop, kind] of [['clipPath', 'clip'], ['mask', 'mask']]) {
      const c = byId(st[prop])
      if (c && m) clips = [...clips, { m, shapes: clipShapes(c, el), kind }]
    }
    if (el.localName === 'g' || el.localName === 'svg' || el.localName === 'a' || el.localName === 'switch') {
      const blur = blurOf(st)
      if (blur && m && !group) group = { id: ++groups, blur, m, op }
      if (Number(st.opacity) < 1 && !og) og = { id: ++ogs, op }
      // a use's shapes: { id, ref, m (the motif's space -> the image), op and clips from outside it }
      if (!pm && m && el.hasAttribute('data-wx-use')) use = [...(use || []), { id: ++uses, ref: el.getAttribute('data-wx-use'), m, op, clips: clips.length }]
      for (const k of el.children) visit(k, op, clips, pm && m, group, use, og)
      return
    }
    if (el.localName === 'image') {  // an embedded picture: its box, painted with it (as a picture-filled rect)
      if (st.visibility !== 'visible' || !m) return
      const x = num(el, 'x') || 0, y = num(el, 'y') || 0, w = num(el, 'width'), h = num(el, 'height')
      if (!(w > 0 && h > 0)) return
      shapes.push({ d: `M${x} ${y}h${w}v${h}h${-w}z`, m, fill: { img: el.getAttribute('href') || el.getAttribute('xlink:href'), im: [w, 0, 0, h, x, y], a: 1, own: true },
        stroke: null, sw: 0, join: 'miter', cap: 'butt', miter: 4, rule: 'nonzero', op, clips, blur: blurOf(st), group, dash: null, dashoff: 0, use, og })
      return
    }
    const d = pathData(el)
    if (d === undefined) { skipped[el.localName] = (skipped[el.localName] || 0) + 1; return }
    if (st.visibility !== 'visible' || !m) return
    const patterned = tiles(el, d, m, st, op, clips, group)
    const blur = blurOf(st)
    const fill = patterned ? null : paint(el, st.fill, Number(st.fillOpacity))
    const stroke = parseFloat(st.strokeWidth) > 0 ? paint(el, st.stroke, Number(st.strokeOpacity)) : null
    if (!fill && !stroke) return
    shapes.push({ d, m, fill, stroke, sw: parseFloat(st.strokeWidth), join: st.strokeLinejoin, cap: st.strokeLinecap,
      miter: Number(st.strokeMiterlimit), rule: st.fillRule, op, clips, blur, group, use, og,
      dash: st.strokeDasharray === 'none' ? null : st.strokeDasharray.split(/[ ,]+/).map(parseFloat), dashoff: parseFloat(st.strokeDashoffset) || 0 })
  }
  visit(svg, 1, [])
  // data-blur on the root: the layer was exported blurred (a depth cue) by that many px; drawn as
  // the picture itself, the blur recorded so that a renderer may blur it natively instead
  return { w: svg.width.baseVal.value, h: svg.height.baseVal.value, shapes, skipped, blur: parseFloat(svg.getAttribute('data-blur')) || 0 }
}

const browser = await chromium.launch()
const page = await browser.newPage()
const out = []
for (const file of process.argv.slice(2)) {
  let text = readFileSync(file)
  if (text[0] === 0x1f) text = gunzipSync(text)
  await page.setContent(`<body style="margin:0">${text.toString('utf8').replace(/<\?xml[^>]*>|<!DOCTYPE[^>]*>/g, '')}</body>`)
  out.push(await page.evaluate(extract))
}
await browser.close()
process.stdout.write(JSON.stringify(out))
