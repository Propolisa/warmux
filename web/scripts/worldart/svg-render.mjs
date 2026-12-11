#!/usr/bin/env node
// Offline helper of world-art.py (NOT run in CI): rasterises SVGs with the
// browser, on a transparent background, to compare them with the originals.
//
// Usage:  node web/scripts/worldart/svg-render.mjs jobs.json   (needs playwright)
//   jobs.json: [{ "svg": "a.svg", "out": "a.png", "scale": 3, "crop": [x, y, w, h] }]
//   (PNG: the SVG's size, or the crop's in the SVG's pixels, x scale)
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch()
const page = await browser.newPage()
for (const { svg, out, scale, crop } of JSON.parse(readFileSync(process.argv[2], 'utf8'))) {
  const text = readFileSync(svg, 'utf8').replace(/<\?xml[^>]*>|<!DOCTYPE[^>]*>/g, '')
  await page.setContent(`<body style="margin:0;background:transparent">${text}</body>`)
  const [w, h] = await page.evaluate(([s, crop]) => {
    const e = document.querySelector('svg')
    if (crop) e.setAttribute('viewBox', crop.join(' '))
    const w = (crop ? crop[2] : e.width.baseVal.value) * s, h = (crop ? crop[3] : e.height.baseVal.value) * s
    e.setAttribute('width', w); e.setAttribute('height', h); e.style.display = 'block'
    return [Math.round(w), Math.round(h)]
  }, [scale, crop])
  await page.setViewportSize({ width: w, height: h })
  await page.screenshot({ path: out, omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } })
}
await browser.close()
