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
- `accepted.json`: drawings by hand that miss the 1x check on purpose, or that
  look wrong on a sheet (an empty image), and why (decisions, not errors).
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

**Rule: no gradient, blur or fade for a feature 2 px or less across in the
shipped image.** Pixel variation at that size is antialiasing: by default a
crisp flat shape whose 1x render gives those pixels; a stroke only where the
other characters build that part with one or a band wider than an edge shows.
A gradient only where shading runs across more than 2 pixels of the image.

**Shapes a designer would draw.** Prefer the simplest shape that a designer
would have drawn (circle, ellipse, capsule, rounded rectangle, dome) over a
literal fit of pixel corners; the 1x check chooses between such shapes, it
does not invent odd ones.

## Overrides

| Images | Why | How |
|---|---|---|
| `body/android/*` | the android team has no drawing in data-src | Body: rectangle with rounded bottom corners and a 2 px band. Head: circular dome, straight antennas with square ends. Arms: capsules. Feet: rounded rectangles, the heel rounded wide (a capsule misses the square toe). Hand: flat fill and outline, like the other characters' hands, with a small soft highlight on the tip (a user decision, beyond the 2 px rule). Eyelids and eyes: plain ellipses. The black and sick variants: the same shapes in their PNG's colours. Pupils: empty (the PNGs are transparent). Grave: every team's grave (the artists' drawing, identical pixels in all teams) with android's face on it (plate, dome, thin antennas, X eyes; flat colours). The PNGs have hard pixel edges, so the 1x match is exact inside and off by antialiasing on the edges. Accepted differences: the eyes' PNGs were exported softened (edge ramps 2 px wide, no crisp shape gives them), drawn crisp by decision; the hands' highlight is fitted to their light centre pixels. |
| `map/*/…jpg`, `map/randomamoebas/sky.png` (skies) | painted, photographic or rendered full-bleed layers without a drawing | Plain gradients as a fitted linear gradient (randomamoebas, crystal); paradis also its soft clouds as fading ellipses. Painted or soft ones (hell, leafs, catacombes, towers, pillars, tic-tac-toe, apocalypse, desert, hive) a rectangle painted with the shipped picture. |
| `map/*/…png` (catacombes background1, vulcano background, hive fg, moon-4m map, towers map, pillars fg, urbanheights radar_fg, apocalypse, tic-tac-toe fg) | painted or rendered layers without a drawing | The outline traced from the image's alpha (smooth curves, potrace), filled with the shipped picture: the edge is geometry, crisp at any zoom; the paint inside is the original pixels. |

A picture a drawing names by file name (`<image href="sky.jpg">`) is the
shipped image of that folder; the pipeline inlines it to check and ships it
beside the SVG as WebP.
