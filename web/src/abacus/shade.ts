// Pictures with no character of their own (the maps' previews) in shades of
// text, made once each, when first shown.
import { reactive } from 'vue'
import { rowsPicture, shadeText, textPicture } from './glyphs'

const COLS = 56, ROWS = 21, WIDTH = 336, HEIGHT = 252
const made = reactive(new Map<string, string>())
const blank = textPicture(['...', '#fff'])

export function shaded(url: string): string {
  if (!url) return ''
  const known = made.get(url)
  if (known) return known
  queueMicrotask(() => { // (not while a view renders: it reads the map)
    if (made.has(url)) return
    made.set(url, blank)
    const img = new Image()
    img.onload = () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: COLS, height: ROWS }), g = canvas.getContext('2d')
      if (!g) return
      g.drawImage(img, 0, 0, COLS, ROWS)
      made.set(url, rowsPicture(shadeText(g.getImageData(0, 0, COLS, ROWS).data, COLS), WIDTH, HEIGHT))
    }
    img.src = url
  })
  return blank
}
