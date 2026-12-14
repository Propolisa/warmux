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

**Rule: toon shading where the shading steps, fitted gradients where it ramps.**
Where an image's colour changes over 2 px or less, or in steps, a drawing made
by hand has a flat fill with a few crisp bands: one or two highlight shapes and
one shadow shape. Where it ramps smoothly over more than 2 px, the gradient is
fitted to the pixels (`python3 -m worldart.draft <png> --gradient`): linear or
radial by the smaller least-squares error, direction or centre from the colour
field, and the fewest stops that keep the profile within 6/255; then checked by
eye on the sheet. A data-src drawing of the same family with gradients confirms
them (buckshot and bounce_ball keep theirs; the data-src drops are radial).

**Drafts traced, then simplified.** A drawing by hand starts from
`python3 -m worldart.draft <png> [--tones N]`: the alpha and the main tones
traced (potrace, curves joined, corners and extremes kept), which places the
tips, corners and shoulders; then reduced by hand to the shapes below and styled.

**Shapes a designer would draw.** Prefer the simplest shape that a designer
would have drawn (circle, ellipse, capsule, rounded rectangle, dome) over a
literal fit of pixel corners; the 1x check chooses between such shapes, it
does not invent odd ones.

**Rule: draw from the clearest depiction, not the small sprite.** Before
drawing a small sprite, look for a larger or clearer picture of the same thing:
its `*_ico.png` weapon icon, interface icons and menu art, a data-src drawing,
other frames or sizes of it, the upstream repository. Draw the design from
that (its parts, outline colour, seams, pins and highlights, light direction),
then fit it to the sprite's silhouette, position and colours. Trace the
sprite's pixels only when no better depiction exists.

## Overrides

| Images | Why | How |
|---|---|---|
| `body/android/*` | the android team has no drawing in data-src | Body: rectangle with rounded bottom corners and a 2 px band. Head: circular dome, straight antennas with square ends. Arms: capsules. Feet: rounded rectangles, the heel rounded wide (a capsule misses the square toe). Hand: a tapering cuff with a rounded-V tip, flat fill, the outline a U open at the top where it joins the arm (like the other characters' hands), a narrow tapering highlight stripe (a user decision, beyond the 2 px rule). The arms and feet keep closed outlines: their PNGs have outline-coloured end rows. Eyelids and eyes: plain ellipses. The black and sick variants: the same shapes in their PNG's colours. Pupils: empty (the PNGs are transparent). Grave: every team's grave (the artists' drawing, identical pixels in all teams) with android's face on it (plate, dome, thin antennas, X eyes; flat colours). The PNGs have hard pixel edges, so the 1x match is exact inside and off by antialiasing on the edges. Accepted differences: the eyes' PNGs were exported softened (edge ramps 2 px wide, no crisp shape gives them), drawn crisp by decision; the hands' highlight follows their light centre pixels; black_head's PNG was exported softened (every edge half a pixel out), drawn with its outlines that much wider. |
| `water/*/<liquid>.png` | the strips have no drawing | A 1 px wide column: chocolate, dirtywater, lava, radioactive and water a vertical linear gradient (their pixels ramp over 15 to 20 px); wine flat bands (its pixels step). |
| `water/*/*_drop.png` | no drawing | Water and lava: a teardrop with wide shoulders and the fitted radial gradient (their pixels ramp over 4 px, like the data-src drops). Wine: a round blob in toon bands (its pixels step), dark along the upper left, its light band translucent as in its pixels. |
| `body/all_skins_objects/{c1,c2,cowboy_hat,helmet,jetpack-fire}.png` | drawn in `clothes.svgz` but not stamped, and each worn over a head there (a cut through an area would keep the head) | The artists' elements only (the hard hat's dome and brim, the cowboy hat, the space helmet, a jet's flame), seen through the export area found by matching (the comment in each file names them); the flame's outline 0.8 px wide instead of 1, as in its PNG. |
| `body/all_skins_objects/jetpack.png` | the drawing's tank is narrower than the PNG, with an open top | A cylinder seen side-on: elliptic ends, a 1 px grey outline, a horizontal linear gradient (its pixels ramp over 8 px), the lid a flat band with an elliptic highlight and a dark rim line. |
| `body/all_skins_objects/yoyo.png` | no drawing in data-src (an old one in the upstream repository is another sheet) | Per frame a translucent 1 px string and a ball (a dark red disc, darker outline, black hub) at the heights of its pixels (36 frames). |
| `body/hexley/sick_head.png` | the shipped image combines the drawing's sick head with the hood, each turned | The artists' sick head, beak (without the tongue, hidden in the PNG) and hood (the hat), each placed and turned as fitted to the PNG; transforms baked into the path data (SVGO's rounding of rotations moves far-off paths). |
| `object/ill_bubble.png` | the drawing in `objects/ill_bubble.svgz` is larger and paler than the PNG | Its construction (a sphere with a radial gradient and a ring), in the PNG's size and colours: the fitted radial gradient (its pixels ramp over 8 px), the ring a flat 2.3 px stroke. |
| `object/{blue,yellow,pink}_star.png` | no drawing | A regular five-point star fitted to the pixels (centre, radius, inner ratio, outline width): a flat fill and a flat outline with round joins (their colours step). |
| `object/star.png`, `object/smoke.png`, `object/smoke2.png`, `object/dark_smoke.png` | no drawing; soft effects | Circles with fitted radial (or linear) gradients where the pixels ramp: the sparkle a glow, two soft rays and specks; smoke a translucent sphere; smoke2 its form, translucent and blurred (its noise texture accepted); dark_smoke a black disc, a navy linear ramp and a grey highlight. |
| `object/smoke3.png` | no drawing | One sphere with the fitted radial gradient, the same in every frame, blurred 0, 2.5, 7 and 14 px as the frames are (fitted per frame). |
| `object/smokea.png`, `object/kaboom.png`, `object/kaboomk.png`, `object/fire.png` | no drawing; many shapes per frame | Traced (potrace) per tone: smokea five tones under one soft blur; the bursts and flames per frame, their colour clusters nested from the outside in, translucent layers compensated so the stack gives the frame's colour and alpha. |
| `weapon/rail_gun/rail_gun_laser.png`, `weapon/snipe_rifle/snipe_rifle_laser.png` | no drawing | A plus of flat bands: core colour inside, the lighter tint at the ends. |
| `weapon/cluster_bomb/cluster.png`, `weapon/cluzooka/cluster.png` | no drawing | cluster_bomb: the pellet traced from the pixels (a dark green silhouette, the body its fitted linear gradient from the light top left). cluzooka: a black circle (its alpha is a pixel circle) with one light highlight. |
| `weapon/airhammer/airhammer_impact.png`, `weapon/mine/mine_impact.png` | crater masks without a drawing | One flat shape each: a rectangle with an elliptic bottom, a circle. |
| `weapon/rail_gun/rail_bullet.png`, `weapon/grapple/grapple_node.png` | no drawing | A flat rectangle; a ring. |
| `weapon/gnu/gnulauncher.png`, `weapon/polecat/polecatlauncher.png` | the shipped images are the sourced gnu (its first frame) and polecat turned upside down | The cut drawing (`source/weapon/gnu`, `source/weapon/polecat`) in a group rotated 180°. |
| `weapon/grapple/grapple.png` | drawn in `data-src/armes01.svgz` beside other weapons, not stamped | The drawing cut at the export area found by matching, the neighbouring weapons' shapes left out. |
| `weapon/air_attack/air_attack.png` | the plane is the small one in `data-src/weapons/air_attack.svgz`; the arrow has no drawing | The drawing's plane at the matched export area, its bombs left out; the arrow a flat arrow with a dark outline after the pixels. Accepted: the export is darker. |
| `weapon/snipe_rifle/snipe_rifle.png`, `weapon/rail_gun/rail_gun.png` (identical pixels) | the drawing in `data-src/weapons/snipe_rifle.svgz` is another version (laser, strut, shorter scope) | Traced from the pixels and simplified: flat dark body, a stock frame, slanted grip and magazine, a fore grip rod; the scope its fitted vertical gradient (it ramps over 3 px). |
| `weapon/cluster_bomb/clusterbomb.png`, `weapon/disco_grenade/disco_grenade.png`, `weapon/grenade/grenade.png`, `weapon/blowtorch/blowtorch.png`, `weapon/footbomb/bilson.png`, `weapon/slap/slap.png`, `weapon/flamethrower/flame.png` | no drawing; each weapon's `*_ico.png` icon shows the same design larger | Drawn from the icon (pin, ring and neck, seams, skull, lettering, creases, tank bands) and fitted to the sprite's silhouette and colours: flat toon bands where the pixels step, a fitted gradient where they ramp (the bombs' radial light from the top left, the brass tank and leather ball across). |
| `weapon/mine/mine.png`, `weapon/mine/mine_anim.png` | no drawing; the mine's skull is the one in the Warmux logo | The logo's own skull (`engine/data/icon/warmux.svg`, path3029, its curves unchanged) on a simple mine: a round body with its fitted radial light from the top left and six short tapered spikes on a hexagon. mine_anim: its two frames, grey and red. Accepted: a redesign by decision, slightly off the blurry shipped sprite at 1x. |
| `weapon/bazooka/{brown,green,yellow}_bazooka.png`, `weapon/cluzooka/dark_bazooka.png` | no drawing; the icons show the tube's sections | The tube as its sections (muzzle, body, sight, grip, rear cone) with a fitted vertical gradient each; the yellow one its ladder antenna and red lights. |
| `weapon/dynamite/dynamite.png`, `weapon/dynamite/dynamite_ani.png` | no drawing | Rounded-rectangle stick and fuse; each frame of the burning sheet its fuse length and a spark star at the shipped spark's position and size. |
| `weapon/bazooka/baz_cible.png`, `weapon/grapple/grapple_hook.png`, `weapon/riot_bomb/missile.png` | no drawing and no larger depiction (the riot icon shows the launcher) | Traced from the pixels (worldart.draft), simplified; the target's eye translucent white with its pink shaded rims. |
| `weapon/blowtorch/fire.png`, `weapon/gun/gun_fire.png`, `weapon/polecat/polecat_fart.png`, `weapon/rail_gun/gun_fire.png`, `weapon/snipe_rifle/gun_fire.png` | soft effects without a drawing | A fitted elliptical radial gradient (colour and opacity stops, premultiplied fit) clipped to the traced outline; the muzzle flashes a glow and a tapered streak. Accepted: the rail and sniper flashes fade in blotchy steps a smooth gradient only approximates. |
| `map/*/…jpg`, `map/randomamoebas/sky.png` (skies) | painted, photographic or rendered full-bleed layers without a drawing | Made with `python3 -m worldart.painted`. Plain gradients (`ramp`) become a fitted linear gradient (randomamoebas, greenhills sky); paradis also gets its soft clouds as fading ellipses. Painted or soft layers (`picture`: hell, leafs, catacombes, towers, pillars, tic-tac-toe, apocalypse, desert, hive, abyss, construction, aquarium; crystal, whose stripes fan out, which one linear gradient cannot) become a rectangle painted with the shipped picture. A layer the artists exported blurred as a depth cue (`picture:<px>`: chess sky, sky0, sky1; arcaderoom background; construction sky1, sky2, whose drawings are crisp) is the same picture, stored lossless, and its blur is recorded in the manifest (`"blur"`). |
| `map/*/…png` (painted grounds and props: catacombes background1, vulcano background, hive fg, moon-4m map, towers map, pillars fg, urbanheights radar_fg, apocalypse, tic-tac-toe fg, …) | painted or rendered layers without a drawing, or whose drawing is another scene (island, funky_island, cheese emmental, icebergs) | `painted edge`: the outline traced from the image's alpha (potrace), filled with the shipped picture. The edge is geometry and stays crisp at any zoom; the paint inside is the original pixels. Where such a layer has toon parts that must be crisp at 7x, they are traced tones on top (hell's noose). Hell's bones are a traced fill with a constant-width outline. `painted soft_edge` is for a layer with soft edges, such as a wide antialiased fringe or thin parts that are only partly opaque (monkeybubble map, the hive bee strip). It uses the outline of every pixel the layer covers, one pixel out, clipping the picture, so the picture's own alpha draws the fringe. |
| `map/*/…png` (soft sprites: apocalypse vent, flakes, rain, leaves; arcaderoom wind_particle) | small soft or animated sprites without a drawing | `painted glow`: tone shapes (k-means) stacked one per alpha level, each in its band's colour, under a 1 px blur. `painted frames:<pitch>`: a strip of cross-fading frames, one flat colour per frame and its alpha as stacked outlines. The arcaderoom invaders are their pixel-art cells instead: per frame the cell grid fitted, cells of one colour and alpha merged into rectangles. Small icons are worldart.draft tones. |
| maps cut from their drawings (`worldart/cut.py` MAPS) | the artists' drawing, at the export area found by registration, with only the layers or elements (`#@id`) the image was exported from | Text in the drawings (clock numerals, poster names) is turned into glyph outlines by Inkscape before cutting. A hand fix on top of a cut is an override copied from the source: frog map.png has the leaping frog moved to its shipped place and the lily pads (not in the drawing) traced as tones. Skencil drawings (`.sk`) are converted by `worldart/sk2svg.py`. banquise.png places the drawing's penguin, orca and fish where the export has them (a similarity transform per element fitted to the pixels) and traces the redrawn iceberg and igloo. |
| `map/hell/hell.png`, `map/randomisland/sky.jpg` | cartoon layers without a drawing | Palette traced: the layer's main flat colours, each pixel the nearest (in RGB and in chroma, so greys stay grey), traced as shapes over a silhouette in the outline colour; a sky and sea as fitted gradients, a sand ramp as its linear gradient. |

A picture a drawing names by file name (`<image href="sky.jpg">`) is the
shipped image of that folder; the pipeline inlines it to check and ships it
beside the SVG as WebP.

## UI pictures (`ui/`)

Pictures of the page's own controls that the game never had, drawn by hand in
its GUI style (the menu and weapon icons: chunky shapes, a dark outline about
2.5 px in a 64 px box, a darker shade of the fill or near-black, round joins,
a radial or linear light from the top left and a white highlight; the
validate check's green `#52d40b` on dark green for motion arrows, apart from
the jump buttons' blue arcs beside them; the HUD's navy `#2b356c` for speed
lines). Bundled by Vite as SVG
files, so crisp at any pixel ratio; not part of the world art pipeline.

| Pictures | Use |
|---|---|
| `launch-{throw,drop,use,call,detonate,thrust}.svg` | the touch launch button (`web/src/touch/launch.ts` maps the weapons to them): a ball and its arc; a lit dynamite stick set down; a red push button; a bomb falling on a target; a detonator's plunger; a jet pack's two tanks firing, going up |
