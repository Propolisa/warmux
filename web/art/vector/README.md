# World art as vectors

The SVGs that `web/scripts/world-art.py` turns into the game world's art
(`web/public/hd/world/`; see docs/ARCHITECTURE.md, "World art"). Each file is
named after the image it replaces: `<path under engine/data>.svg`, in that
image's pixels (viewBox = its size; a sprite sheet keeps its frames in their
grid cells).

- `source/`: the artists' own drawings, cut out of `data-src/` by
  `world-art.py --cut`. The source of truth: used as they are, only checked for
  major differences from the shipped image. Do not edit; re-cut.
- `overrides/`: drawn by hand for images that have no drawing. Each one
  reconstructs the shipped image: its geometry is fitted to that image's
  pixels (simple shapes: rectangles, ellipses, arcs, straight strokes), its
  construction follows the matching parts of the sourced art (below), and
  rendered at 1x it must match the shipped image pixel for pixel within the
  pipeline's tolerance. An override wins over a source.
- `style.json`: how the sourced characters are drawn, measured from `source/`
  per body part (stroke widths at export scale, joins and caps, outline to fill
  luminance, paint kinds).

## Style of the characters (from style.json)

A part is a filled shape with an outline stroke about 1 px wide at export
scale, round joins and caps, the stroke a darker shade of the fill (luminance
about 0.6 to 0.75 of it); heads and bodies are often shaded with a radial
gradient, arms flat with a highlight; no blur. Where an image's own pixels
show a different construction (no outline, square ends, a gradient), the
pixels win: style from the other characters, shapes from the image.

## Overrides

| Images | Why | How |
|---|---|---|
| `body/android/*` | the android team has no drawing in data-src | Body: rectangle with rounded bottom corners and a 2 px band. Head: circular dome, straight antennas with square ends. Arms and feet: rectangles with cut corners. Hand: shaded like a cylinder (linear gradient across, darker toward the tip). Eyelids: plain ellipses. Eyes: circles fading out. The black and sick variants: the same shapes in their PNG's colours. Pupils: empty (the PNGs are transparent). Grave: every team's grave (the artists' drawing, identical pixels in all teams) with android's face fitted on it. The PNGs have hard pixel edges, so the 1x match is exact inside and off by antialiasing on the edges. |
