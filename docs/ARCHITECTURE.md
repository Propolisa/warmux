# Warmux Web — Architecture

One C++ engine, two targets (native desktop, WebAssembly), a Vue shell for
menus, and a tiny relay for online play.

```
engine/   C++ game engine + data (SDL2). Builds native or wasm from one CMake tree.
web/      Vite + Vue 3 client: menus, settings, touch controls, hosts the canvas.
server/   Node relay: game rooms over WebSocket (LAN, localtunnel, any VPS).
scripts/  Build / packaging entry points used by both humans and CI.
docs/     This file and contributor notes.
old/      Historical release archives (read-only, not built).
```

## Rendering seam

The engine renders everything (destructible terrain, sprites, particles) into
SDL surfaces in software: it composes a frame in a software `SDL_Surface`
(dirty rectangles only, as upstream), uploaded with `SDL_UpdateTexture` and
presented by `SDL_Renderer` (WebGL on the web), one textured quad scaled to
the device. That path stays, as the fallback.

## World renderer (GPU)

On the web the page can draw the game world on the GPU instead, crisp at
any resolution, while the simulation stays the original's (collisions and the
ground's alpha are the engine's, at original resolution; drawing never touches
simulation state, as `Game::CallDraw` asserts).

**Capture** (`engine/src/web/scene.{h,cpp}`). While `Game::Draw` runs and the
page has a renderer (`Module.onScene`), what would be drawn onto the main
window is recorded into a display list instead, at the narrowest points:
`Surface` blits and primitives onto the main window (boxes, lines), `Sprite`
blits (the unrotated frame with its rotation, scale, flip and alpha as an
affine map, placed as the software path places its rotozoomed surface: no
rotozoom is computed), and the ground as one layer (`Ground::Draw`). The list
is a flat array of 16-word records in wasm memory (layout in `scene.cpp`),
handed to the page once a frame, synchronously, from `Game::Draw`; then
`Video::Flip` presents nothing. A surface is sent once (its id in its SDL
`userdata`; again only when touched, e.g. the water's waves), and forgotten
when freed. The ground is mirrored cell by cell (64 px): all of it on load
(`Tile::LoadImage`), then the cells `Map::Dig`/`PutSprite`/`MergeSprite`
changed. A new renderer (`Module.sceneEpoch`) gets everything again. Not
recorded: circles and polygons (debug drawings only, in the world). Each
surface carries where its pixels come from (`web::SceneOrigin`: the image
file `ResourceManager::LoadImage` read, kept through `Crop` and format
conversions, so a sprite's frame knows its cell), sent with it, so the page
can draw the image's vector art instead. Records are in view pixels; the
`FRAME` record carries the camera's zoom to frame pixels.

**Layers.** The engine says which layer it draws into (`LAYER` records: an
id, a z, a transform): the sky's layers (parallax: each its whole image,
moved and scaled), the wind, the ground, the objects, their labels, the water,
the interface. The page draws them as a 2.5D scene: each layer's draws at its
depth, opaque ones front to back writing depth, the rest back to front testing
it, the interface over it all (`layers.ts`, free of any GPU API). The camera
is in perspective, its eye over the view's centre (`babylon.ts` EYE), each
layer scaled about the eye as far as its depth so that its plane looks exactly
as it would orthographically: parallax, sizes and input are the engine's, and
only what has depth in it (a map's 3D parts) shows the perspective, its sides
as the view pans.

**Page** (`web/src/render/`, Babylon.js core, tree-shaken, loaded only when
used):

| file          | role                                                                   |
|---------------|------------------------------------------------------------------------|
| `index.ts`    | `attachWorldRenderer(Module)` (async): its canvas over the engine's (which keeps the input), `onScene`; WebGL2, or WebGPU (`api: 'webgpu'`) falling back to WebGL2; `?debug=depth` / `?debug=glow` |
| `scene.ts`    | reads the display list: images into atlas pages (2048², shelves) or grids of 1024² tiles when large (only the tiles in view drawn), the ground's tiles and mask, a generated ground's shapes or the map's ground mesh; quads batched per texture, art meshes per frame, as instances |
| `layers.ts`   | the layers: records, names, depth, draw order, effects (looks)         |
| `atlas.ts`    | the shelf packer                                                       |
| `art.ts`      | the vector art: the manifest, WXM1 meshes read into vertices, gradient ramps and pictures packed in one atlas (in a worker, `art-worker.ts`), a map's ground flattened |
| `quality.ts`  | the "Quality" option's levels and Auto's policy                        |
| `backend.ts`  | what the GPU side provides: textures, instanced quads and meshes, polygons, the ground's layer and tiles |
| `babylon.ts`  | that, as one Babylon `Scene`: pooled meshes and `ShaderMaterial`s with thin instances, rendered by a `FrameGraph`: `shapes` (the ground's layer), `back` (skies, wind, ground), `front` (objects, labels, water; depth cleared first, so they are over 3D ground too), `screen`; the ground's layer (the view and a margin of a sixteenth) drawn again only when what it holds changed or it moved past its margin (or, still, by part of a pixel), else sampled moved |
| `shaders.ts`  | the materials' shaders, GLSL and WGSL                                  |

Every quad is one shader: an affine map from source pixels to frame pixels,
premultiplied BGRA textures (engine pixels as they are, swizzled in the
shader), sampled "sharp bilinear" (texels stay square when magnified, blended
over one screen pixel at their edges, so rotated sprites have no jaggies) and
clamped to the source rectangle. The frame keeps the engine's size and
whole-number zoom, as the software path.

**Remastered** (Options, on by default). A quad whose image has vector art
(`manifest.json`, "World art" below) and whose source is one of its frames'
cells is drawn as that frame's mesh, by the same affine map; any other image,
or one whose mesh is still loading, is drawn as the original, so nothing is
ever missing. The mesh shader paints each triangle from its vertex's paint:
flat (the first stop), linear or radial (`t` in the paint's space, its row of
a 256-texel ramp texture, the stops premultiplied), or a picture (texels of a
mipmapped texture, times the first stop). Remastered off, the original draws the
original images, in software.

**Ground.** The page keeps the ground's pixels as first sent (its reference;
`GroundMemory`, kept for the next renderer, which is sent the ground as it is
now) and compares each cell sent again with them: pixels gone are dug,
pixels halved darkened (a hole's edge, `TileItem::Darken`), others put there
(a girder) become the reference. A mask beside each ground tile holds dug,
darkened and empty; the ground shader draws the reference cut along the
mask's 0.5 contours, filtered and one screen pixel wide, so holes have smooth
edges at any zoom and are the original's pixels at 1. Circles dug
(`Map::Dig`, sent as `GROUND_DIG`) put their distance in the mask where they
agree with the pixels, so explosions' holes and darkened rims are round.
A generated map (`map/random_map.cpp`) has no image to remaster: its
generator's polygons (the Bézier shapes and their border, exact, not their
pixels) and the images merged onto them are recorded as drawn (`GROUND_FILL`,
`GROUND_IMAGE`) and, remastered, drawn into an offscreen layer, each shape in
front of those before (by depth): the polygons (triangulated, one mesh, kept),
then their textures' tiles, each only where its polygon is the one in front
(depth equal), then the merged images, each the texture's vector art if it
has some. The ground shader cuts that layer by the same mask, where the ground is
empty all around (the polygons' slivers its pixels miss) too.
A map's ground whose image has vector art (`GROUND_SIZE` names its file) is
drawn alike, remastered, where shown over a device pixel an image pixel (under,
its pixels are as sharp; 5 % either way before it changes): its mesh into that layer once loaded (its motifs'
uses drawn out at load, `flatten`: one draw, not one per use), its
cells sent again as only what was put there since; until then, and without
art, the original pixels.
`scripts/web-smoke.mjs` checks the polygons cover the generated ground's
pixels (IoU > 0.98).

Measured (headless Chromium as in `scripts/web-smoke.mjs`: SwiftShader, 960×540,
the smallest map; main-thread time per frame from the frame's
`requestAnimationFrame` to the engine's next one):

| path                 | main thread 1× / 4× / 6× CPU     | fps 1× / 4× / 6× |
|----------------------|----------------------------------|------------------|
| software             | 11.8 / 28.5 / 48.4 ms            | 55 / 28 / 18     |
| GPU                  | 1.5 / 8.3 / 7.9 ms               | 45 / 21 / 21     |
| GPU + 4× MSAA        | 1.9 / 6.0 / 7.2 ms               | 32 / 21 / 18     |

The GPU path costs the main thread a sixth of the software path's (the
engine no longer rasterizes; the page's part is ~0.3 ms for ~70 quads in ~11
draws). Its fps here are bound by SwiftShader, which rasterizes on the same
CPU (MSAA costs it most; off by default, as textured quads gain nothing
from it): a pessimistic proxy, not a phone's GPU. Babylon's
`ThinEngine` plus the renderer: 54 KB gzipped (206 KB minified).

**Quality** (`quality.ts`; the Options' "Quality": Auto, Low, Medium, High,
each told in one line). Low: software, the canvas at the frame's size, scaled
up by the browser; Medium: the GPU world renderer; High: the same with 4×
MSAA (antialiased mesh edges). Remastered off, Medium and High are the
software path at device pixels. A level the player picks is kept as it is: no measuring, no
fallback. Auto runs the highest level this device was not measured to fail
(High where WebGL2 exists, so MSAA goes first), judges each `JUDGE_MS` (10 s) of gameplay against
`TARGET_FPS` (60) or the display's refresh rate if lower (a window fails when
more than one frame in ten lasts over 1.5 frame budgets; a frame is the time
between the engine's frames, the GPU's included, however slow, but over 2 s or
while the page is hidden), and on failure
steps down one level, without a hitch, for good. The only state is the
lowest failed level in `localStorage`, keyed by screen size, pixel ratio,
refresh rate, engine version and Remastered: no device tables or CPU guesses. The smoke
test reports the level Auto settles on under 1×/4×/6× CPU throttling.

**Toaster Oven** (`TOASTER`), below Low and off the dial's scale (`WxSpin`'s
`off` choices: « at the stop, or turning well past it, breaks the dial), is
only ever chosen by hand. `Module.toaster` halves the frame's sides from
Low's (`FitVideoToCanvas`), so a quarter of the pixels; the camera's base zoom
(`Camera::SetBase`) makes up for it, so the view shows as much of the world,
and the page sizes its labels and minimap by `view.unit`. At most 30 frames a
second are drawn, up to 12 simulation steps catch up in one (3 otherwise: real
time down to 4 fps instead of 17, if the steps fit), and wind particles and
the multi-layer sky are off whatever the player's settings (`TOASTER_CONFIG`;
they are kept for the other levels); the page's CSS animations are off during
a game too (`.still`, `App.vue`). The simulation is the same: it plays
online with any other level.

**Abacus** (`ABACUS`), a step further off the dial (it falls off), is text:
white on black, every fighter an `&` in its team's colour, other colour only
for health, danger, pickups and water. `Module.toaster` 2: the Toaster Oven's
pace and settings, but `Game::Draw` skips the world and nothing is presented.
`web/text.cpp` sends `Module.onText` the ground by quarters of cells (12 × 24
of the original's pixels; read again only when the view moves by a cell or the
ground changes) and what stands in it: an id, a kind and a cell each.
Everything shown rests on cells, the camera too (`Camera::GetPosition`, so
what is pointed at agrees); the simulation keeps its exact positions, in step
with any peer's. The page (`web/src/abacus`) writes the ground in a `<pre>` and
glides each thing, and the view around them, from cell to cell in CSS
transitions as long as the last step took (`Glider`): smooth however few
frames the game manages. An aim line and the angle in figures make up for the
coarse cells. The menus are the same components under `theme.css`; `art()`
gives characters for pictures (`glyphs.ts`), the maps' previews are shaded in
text (`shade.ts`), dials are rods of beads.

## 3D layers

A map may declare parts of its layers as 3D (`<parts>` in its config.xml,
`engine/data/map/map.dtd`; read by `web/src/render/layer3d/contract.ts`).
What no 3D part covers stays 2D: its layer's image, as always.

- **A part** is a glb model: either a file of the map's, or one that a
  generator makes when the map loads. `generator:island` and
  `generator:amoebas` lift the random maps' shapes into a solid
  (`layer3d/generators.ts`, `pillow.ts`). The engine never sees the model.
  It keeps the 2D ground for collisions and for every peer.
- **The slice invariant**: a part that crosses the play plane gives a 2D
  mask there (the engine's shapes, or an image). Its model's slice at z = 0
  must be exactly that mask, pixel for pixel (`slice.ts`, tested). A part
  wholly in front of the plane or behind it needs no mask. Each part sorts
  itself by its z range (`sideOf`):
  - **behind** and **plane**: drawn with the ground, before the depth is
    cleared. They never hide the play plane's objects. A part with a mask
    has nothing in front of the plane: its front half is flattened onto it
    in the vertex shader (`onPlane`), its look unchanged. The plane is then
    exactly the mask whatever the perspective, and the solid lies behind it.
    The images merged into the ground (trees, chests) are drawn under it,
    with the 2D ground's tiles holding them (with art, the images through
    the shapes' layer, as the tiles alone do not show them), so what the
    part does not cover stays as the engine has it: the fighters stand on
    those images too.
  - **front**: depth-tested against the objects, so it can occlude them
    (for example, the reeds of Amoebas 3D).
- **Generated solids**:
  - The border is a marching-squares contour, smoothed within the ±0.5 px
    pixel corridor.
  - It is triangulated with rings on a quarter-circle profile, up to
    `depth` px thick, and cut flat where the image ends (the ground goes
    on), but rounded as at any border where the map's pad lies past it
    (`add_pad`: nothing there).
  - Behind the plane it shows past the silhouette (parallax) only over a
    crest, where its border faces up; elsewhere (a side, an underside) the
    material drops it, so the solid closes on its 2D outline.
  - The look is drawn by one material plugin (`material.ts`,
    `material.glsl`, spelled to GLSL and WGSL):
    - a procedural pattern, `dots` or `pebbles`, seeded by the map's draw;
    - toon light bands and a dark rim;
    - the 2D border colour as a band.
  - Normals come from a 16-bit profile field texture, so they stay smooth
    whatever the mesh.
- **Craters** are cut twice: at once by the material, then carved out of the
  meshes with Babylon's CSG2 (Manifold).
  - The engine's 2D mask stays the truth for play. `GROUND_DIG` records go
    into a distance field texture (`digs.ts`). Until a crater is carved, the
    material discards inside its circle at every depth (a cylinder), with its
    rim darkened as in 2D.
  - Each part on the play plane is carved in a worker
    (`carve-worker.ts`, `carve.ts`). The part is split once into closed
    chunks of 512 px, so a dig remeshes only the chunks its crater reaches.
    The digs of a frame, and those sent while the worker is busy, are carved
    together. The chunks' meshes replace the part as they come back.
  - A crater is a rough, faceted ellipsoid behind the plane, its own shape
    seeded by the dig's centre and radius (no engine state, nothing sent
    between peers): its centre behind the plane, deeper or shallower than
    wide, tilted, its surface pushed by a few waves. In front of 1 px behind
    the plane it is clipped to the dig's cylinder, so nothing of the plane
    outside the engine's circle is ever cut.
  - Behind, a crater reaches at most half the solid's depth at each point:
    a bowl whose back wall stands however thin the solid (never a stencil
    through to the sky). Only within 24 px below the part's top does it cut
    through, so the bowl's back rim sits below the old skyline. What remains
    stands behind the plane, where the engine has no ground: it is scenery.
  - Once carved, the material cuts only the plane (2 px deep) inside the
    circle, so the plane stays exactly the mask, and the crater's walls show
    through it. They are burnt: as dark as the engine's band (its ground ×
    0.42) within the band's width of the hole's edge, so the 2D band goes on
    into the bowl, and lighter further in. They are faceted and lit by their
    own faces' normals, a little darker with depth, and outlined where they
    meet the solid's surface (the worker marks those vertices). A later crater
    through burnt walls shows burnt walls of its own: the burn is on the
    walls a carve leaves.
  - Manifold's wasm comes with the build (a Vite `?url` asset next to the
    worker), never from a CDN. If the worker fails, the cut stays the
    material's cylinder. A new renderer (a lost context) carves again from the
    digs the engine sends again.
- **Load cost**:
  - Making a solid is about 1 s for a big map. It runs in a worker
    (`layer3d/worker.ts`), which receives the shapes and returns the glb and
    the field as transferred buffers.
  - The main thread only loads the glb (with the lazily imported glTF
    loader) and uploads two textures.
  - Until the parts are ready, the ground is drawn flat.
- **In the world renderer**: `scene.ts` forwards `GROUND_SIZE` and
  `GROUND_DIG` to `Backend.layer3d`. `babylon.ts` loads the layer3d module
  with the first map that has parts. Once the parts are made, it draws them
  in place of the 2D ground: behind and across the plane in the `back`
  task, in front of it in the `front` task.
- **Made while the game loads**: `babylon.ts` starts the parts as soon as
  the engine has written its ground's shapes (well before the game starts),
  not at the ground's first draw. `Module.layer3dReady()` settles once they
  are made, the scene script's `createScene` promise has settled (Island 3D: its physics world) and every part's and script mesh's
  shader is compiled. `engine/session.ts` keeps the loading screen up after
  `game-started` until then (at most 10 s; typically under a second, the
  island's model generation being the longest part), so nothing of the 3D
  layer is made or compiled as the game plays. (The engine's game is not
  held meanwhile: only its first moments are under the loading screen.)
- **Scene scripts** (authoring: docs/3D-MAPS.md): a map may name one
  (`<scene>name</scene>`: `web/maps/<name>/scene.js`, listed in
  `web/maps/index.ts`, bundled). `layer3d/script.ts` runs its
  `createScene(ctx)` once the parts are made, adopts what it makes under
  one node placed so that the script's `levelPlane` node lies on the play
  plane, draws its meshes with the parts behind the plane (and those it puts
  in front, `ctx.front`, again over the objects at a quarter in the
  `xray` task, after a depth clear: their nearest faces only, so no sprite is
  hidden), and sends it the
  game's events: digs (GROUND_DIG, also as explosions), merged images
  (GROUND_IMAGE), the engine's turn and HUD wind events (chained on
  `Module.onEngineEvent`), and each frame with the game's time
  (`Module.gameTime`). Those sent before it ran are sent again first
  (`replay`), so a script made again (context loss, sceneEpoch) shows the
  same. Nothing is sent over the network; a script's errors drop it.
- **Flora** (Island 3D's script, `layer3d/flora.ts`, `flora-mesh.ts`):
  - Placement: from the solid's profile field and the map's seed alone
    (integer hashes): grass tufts in patches (value noise) and a few palms
    (at least 180 px apart) where the solid's back faces up (the way in at
    least 0.72 down: crests, never cliffs or overhangs), in a thin band
    inside the border (grass 2–22 px, palms 5–16 px: their feet at the
    skyline, the trunk in view, no nearer ridge before it, the crown clear
    of rock at its depth). Each plant's depth is squashed so that its reach
    stays behind the plane (z ≥ 0, tested).
  - Look: the map's 2D palm's colours (its greens light and dark, its
    trunk's browns), the relief's toon bands and rim (`material.ts`
    constants), outlines about 1.5 px wide at ribbon edges, the trunk's
    silhouette and each cup's lip. Real geometry: stacked trunk cups,
    folded serrated fronds, tapered blades.
  - Cost: thin instances, 5 meshes (a palm's base and top, three tufts),
    wind and blast shakes in the vertex shader (per-instance impulse: way,
    strength, start). Half the grass on Medium, none on Low (software).
  - Blasts: dug from under them, plants shrink away; near, grass is
    flattened and palms snap; farther, shaken. Palms keep clear of the
    images merged into the ground.
  - Falls (`layer3d/flora-fall.ts`, `physics.ts`): a snapped palm falls
    apart in the script's physics (docs/3D-MAPS.md "Physics"), broken at
    the joint nearest the blast (torn out whole when dug from under): its
    trunk's 11 segments, each a body (drawn as one cup mesh, thin
    instances) on springy joints, a blast breaking one (the one it shakes
    hardest), the stump swaying on its springy root; and its 9 fronds, soft
    ribbons (drawn along their midribs by the vertex shader: a cubic through
    4 points), their feet on the crown until wrenched off. At High with
    WebGPU, AVBD's GPU solver: one world built as the map loads (every
    palm, the ground as cells a dig turns off), so a break makes nothing;
    else our verlet (rigid particle triangles, springy breakable links;
    ribbons of 4 rungs at High, hinged planes at Medium). The ground: the
    solid's top sampled every 8 px and depth as the map loads, a dig's
    columns looked at again; between the play plane's wall (z < 2 px) and a
    wall behind. Hard knocks of the crown shed leaf flakes (a few a knock,
    9 a wreck at most; falling down, drag-bound, a sideways sway; gone in
    2 s). Stepped on game time in 1/60 s steps only while one moves; broken
    palms settle and stay. Local and cosmetic: wrecks may land differently
    on each page.
  - In front of the plane (`layer3d/skirt.ts`): a height field of relief: a
    low ledge (14 px) under up-facing stretches of the skyline (in stretches
    along it, only where the skyline is straight above) and, 240–420 px
    under the skyline, broad mounds (200 px nearer), each with a spur
    running on down out of it into the sea, to the seabed (the image's
    bottom: no floating platform); nowhere nearer than 1.2 times its
    distance from the silhouette, which parallax (at most 2/3 of the depth)
    never carries it past. Only the mounds' tops and spurs are
    drawn, in the plane's look a darker sand (`ctx.map.skin(top, { pattern
    })`: its pattern and band tinted; flat normals, shaded as the plane;
    holes cut where the eye's ray through it meets the plane over one): the
    rest would look as the plane does, its pixels shaded twice. On the ledge, small grass and bushes; on each mound
    a big bush, grass clumps and maybe a rock, each with a soft contact
    shadow; every top stays 10 px below the skyline. The relief is drawn
    with the ground only; the plants again in the `xray` task. Same blasts
    as behind but no palms (none fit below the skyline): shaken, flattened,
    dug away. Half on Medium.
- **Availability**: a renderer reports `supports3dLayers`
  (`layer3d/caps.ts`).
  - Elsewhere, maps that need it (`needs3d` in the catalog) are greyed out
    and cannot be chosen. When one is hovered, focused or tapped, the
    caption gives its name and the settings that enable it.
  - If such a map is chosen anyway (by a network game's master), it is
    played flat.

## World art: SVG and meshes

The images the world draws (characters, map layers, weapons, objects, water)
also exist as vector art in `web/public/hd/world/`, named after their path
under `engine/data`: `<path>.svg` (the art, in the original image's pixels; a
sprite sheet keeps its frames in their grid cells) and `<path>.wxm` (the same
as a mesh for the GPU renderer); `manifest.json` maps each image path (with
its extension) to `{"svg", "mesh"}`, for the images whose art passed the
checks. Edges are geometry, fills are paint parameters: no textures of the
art itself.

The SVGs come from `web/art/vector/` (its README): `source/`, the artists'
drawings cut out of `data-src/` (the source of truth), and `overrides/`,
reconstructions drawn by hand where there is no drawing. One offline script,
not run in CI, makes the rest: `python3 web/scripts/world-art.py --cut`
(re-cut the sources), then `python3 web/scripts/world-art.py [filters]`
(stages in `web/scripts/worldart/`, tunables in its `config.py`): SVGO;
checks; meshes; comparison pages and a report of the images still without
SVG. An artists' drawing is only checked for major differences from the
shipped image (a part missing or extra, another silhouette, a large area in
another colour, after a blur), an override pixel for pixel at 1x, each mesh
against its SVG. Curves become polylines within a quarter of a screen pixel
at the largest zoom (`ZOOM`, 7: the 2x view on a 3.5 device-pixel screen),
finer for sprites under about 34 px.

**WXM1** (gzip-compressed; little-endian, every section 4-byte aligned):

| Section | Contents |
|---|---|
| header | `"WXM1"`, u32 counts: frames, paints, stops, vertices, indices, textures |
| frames | u32 first index, u32 index count, f32 minX minY maxX maxY (the grid cell, image px) |
| paints | 16 f32: type (0 flat, 1 linear, 2 radial, 3 texture), spread (0 pad, 1 reflect, 2 repeat), first stop, stop count, a b c d e f (image px → paint space: u = a·x + c·y + e, v = b·x + d·y + f), fx fy fr, texture, 0, 0 |
| stops | f32 offset, u8 r g b a (straight alpha, the shape's opacity folded in) |
| vertices | f32 x y (image px) for all, then u16 paint per vertex (padded) |
| indices | u32, triangles, per frame in paint order |
| textures | u32 length + WebP bytes (padded) |

Linear: t = u. Radial: the unit circle at the origin, focal point (fx, fy),
focal radius fr. Texture (a picture fill, or a blurred shape rendered to an
image): (u, v) is the position in that texture's pixels, its colour
multiplied by the first stop; spread is its wrap mode. No texture is over
2048 px a side: a larger picture is cut into tiles (each with a 1 px border
copied from its neighbours), a paint each, the triangles cut at the seams.
Triangles do not overlap where an opaque region lies above
(hidden parts are cut away), stay inside their frame's cell and carry no
antialiasing geometry.

After the textures may come extension blocks (4-byte aligned): u32 tag, u32
version, u32 body length, the body. A reader skips a tag or version it does
not know. **INST** v1, instances of repeated motifs (an SVG's `<use>`s of the
same shapes, one-frame images only):

| Part | Contents |
|---|---|
| counts | u32 motifs, u32 instances |
| motifs | u32 first index, u32 index count, f32 minX minY maxX maxY (motif space) |
| instances | u32 frame, u32 motif, u32 at, f32 a b c d e f (motif space → image px) |

A motif's triangles share the vertices, paints and indices, after every
frame's range (no frame refers to them). An instance is drawn in paint order,
at `at`: after the first `at` indices of its frame's range (a multiple of 3;
0 is under everything); instances are listed by (frame, at), equal `at` in
paint order. Its paints are evaluated at the motif's own point (a gradient
or texture moves with it). Instances are not cut, nor is anything under
them; a reader without instancing draws each one expanded at its `at`.

## Frame pacing (render interpolation)

The simulation runs fixed 20 ms steps (deterministic: network lockstep and
replays depend on it); drawing runs at the display's rate. `Game::MainLoop`
runs the steps real time has reached (at most 3 per frame, else the game
slows down), then draws one frame and presents it: natively on vsync (or at
`max_fps` when presents do not wait), on the web on `requestAnimationFrame`.
While a frame is drawn (`GameTime::IsDrawing`), physical objects
(`Physics::GetPos`) and the camera read as where they are between the
previous and the current step; the simulation only ever sees step values
(checked by `engine/scripts/determinism-native.sh`). Spawns, teleports and
objects entering the world (`ObjectsList::AddObject`) call
`SkipDrawInterpolation()`; a step's move over half the view on an axis (a
wrap, a respawn) is drawn at its end too, never streaked across. Online spectators pause their clock whenever the
next frame has not arrived (that delay becomes their jitter buffer) and run
10% fast to shed it once frames stayed queued for a few seconds
(`Game::PaceSpectator`). A spectator over a second behind (its page was
hidden or frozen while the others played on) warps back to the present
instead: the backlog plays out within 1.8 s, fast at first, easing into
normal speed (the lag shrinks as (1 − t/T)²); a frame runs the steps it owes
for up to 100 ms, so minutes of play (a step costs ~0.1 ms) take the same 2 s
at a few frames a second. One-shot sound effects are skipped while it runs
over twice the normal speed (`JukeBox::SetQuiet`). Only the pace changes, never the steps.

## Engine on the web

* SDL 1.2 → SDL2 port; the same code builds natively (`cmake`) and for the web
  (`emcmake cmake`) using Emscripten ports (SDL2, image, mixer, ttf, gfx, png).
* Single-threaded on the web (no SharedArrayBuffer, so plain GitHub Pages
  works). Nested menu/game loops yield to the browser via Asyncify at the
  frame-present point.
* Large images (a map's ground and skies, over 512×512) are decoded by the
  browser off the main thread (`web::DecodeImage`, `engine/src/web/image.cpp`):
  `createImageBitmap`, then WebGL draws them swizzled to SDL's ARGB8888 and reads
  them back a strip at a time without blocking, straight into the surface's
  final format. Like `web::Breathe`, it yields but is no safe point, and never
  inside a page call (IMG_Load then). WebGL rather than a 2D canvas, which
  premultiplies alpha: PNGs stay byte for byte libpng's (ground collisions and
  checksums included); JPEG skies differ from libjpeg by a few levels.
* The session's log (`web/src/log.ts`, first import of `main.ts`): everything
  the console gets (the engine's stdout and stderr, the page's and
  `web_socket.js`'s warnings, `net` events) and uncaught errors, timed, the
  last 2000 lines. "Copy log" (`CopyLog.vue`: every error box, Options →
  Graphics) copies it after a header (build, browser, relay, touch), room keys
  and tokens hidden; a blocked clipboard shows it selected instead. `?debug`
  adds a small panel of its warnings and errors (sticky; `?debug=0` ends it).
* Data is split into lazily fetched packs: `core` (gfx, sound, xml, Latin
  font), one pack per map, one per music track (`music-*`, fetched when the engine is to play it: `need-music` → `music-loaded`), and `cjk-font`.

## JS ↔ engine bridge (`web/src/engine/bridge.ts` ↔ `engine/src/web/bridge.cpp`)

All payloads are JSON strings. Exported C functions (`EMSCRIPTEN_KEEPALIVE`):

| export                        | purpose                                                       |
|-------------------------------|---------------------------------------------------------------|
| `wx_catalog() -> json`        | teams, maps, game modes (incl. saved ones), custom teams      |
| `wx_game_mode(name) -> json`  | a game mode's rules and weapon settings, for the Game tab     |
| `wx_set_config(json)`         | every Options menu value, into the engine's `Config` + save   |
| `wx_start_game(json)`         | map, mode + Game tab overrides, teams (player name, group, AI, characters), `network`; or `replay` (a saved replay's file) |
| `wx_command(json)`            | game: pause, resume, quit, resize, weapon, key, aim, shoot-at, fuse, wheel, weapons-menu, cycle-weapon, chat, replay, answer, snapshot, seek, view; menus: save-team, delete-team, save-mode, save-replay; network: lobby-chat, lobby-leave, lobby-ready, lobby-teams, lobby-team, lobby-map, lobby-rules, map-ready, vote |
| `wx_replays() -> json`        | the saved replays (ReplayMenu's info: version, date, duration, comment, map, teams) |

Engine → UI events go through one hook, `Module.onEngineEvent(type, json)`:
`ready`, `game-started`, `menu` (`pause`/`help`/`options`), `game-over`
(results; `recorded` when its replay can be saved), `quit`, `error`, `net`
(`connected`, `error`, `disconnected` `left`/`host-left`/`lost`), `lobby`, `need-map`, `peer-left`,
`away` (who the game waits for, see "Away players"), `vote`,
`question`, `replay-saved`, `snapshot`, `pointer`, `turn` (whose turn, weapon, weapons menu
open, bottom bar size, the active character's facing, the weapon's firing angles when it aims, its fuse when it may be set, and whether it charges, the game mode's jumps; for the touch controls), `energy` (local teams' total, for rumble).

The bridge only feeds the engine's own code paths: options go through the
`Config` setters the native Options menu uses; teams become the
`ConfigTeam` list the native game menu reads; the Game tab is applied by
`web::ApplyGameRules()`, called from `GameMenu::SaveOptions()` right where
the native `GameModeEditor::ValidGameMode()` applies its widgets; custom
teams and saved game modes are written by `CustomTeam::Save()` and
`GameMode::ExportToFile()` under `$HOME` (IndexedDB), so native and web
files agree. The engine starts in the background as soon as a menu needs
engine-side data (Teams editor, game setup), which also makes games start
faster.

**In-game menus.** The engine's pause, help and options menus are the UI's:
`Game::MenuQuitPause()` / `MenuHelpPause()` and the options key call
`web::ShowMenu(name)`, which emits `menu` and keeps the game waiting (network
still polled) until `wx_command` resume or quit. So Esc, the clock of the
bottom bar and the UI's pause button all lead to the same Vue pause menu.
The UI closes its menus on Esc *release*, as the engine acts on release, so
the key never reaches the game.

**In-game HUD** (`web/src/hud`, `engine/src/web/hud.cpp`). On the web the
engine no longer draws its bottom bar, small interface, replay toolbar and
weapons menu (`Interface::WebHud()`): once a frame
`web::ReportHud()` sends what they would show, each only on change: `hud`
(the character under the cursor or playing: name, energy of
`init_energy`, team, head commander; the active weapon, name, ammo (-1:
unlimited); wind -100..100; every team's energy, rank, color; `shown` (F9,
walking), `mine` (a local human plays), `menu`), `hud-time` (turn seconds
or null, the hourglass' `total`, `emergency`, game `clock`; at most once a
second), `weapons-menu` (`open`; while open `current`, `usable` and the
weapons: id, name, category 1-7, ammo, `wait` turns) and, in replays,
`replay` (`toolbar` shown, `paused`, `speed` 1-8, `progress` 0-1). Vue draws them in
HTML/CSS/SVG and sends the clicks back through `wx_command`: `hud-click` /
`hud-long-click` {target: character, weapon, clock} run the bar's own click
logic (`Interface::WebClick`), `pick-weapon` {id} is `WeaponsMenu::Pick` (as a
click on the engine's menu), `close-weapons-menu`, `replay` {action: play
(pause/resume), stop, skip, skip-long, slower, faster, bar} is
`Interface::ReplayClick` (`WebReplay`; `bar` is the wind's switch between
the replay toolbar and the normal bar), and `hud-rect` {bottom}
keeps the strength bar above the HTML bar. Right click and keys still open
and close the menu in the engine. The HUD publishes the rectangle it covers
as `--hud-rect-{left,top,width,height}` and `--hud-clear` on `:root` (and
`hud.rect`) for the controls that must avoid it.

Everything else in screen space is the page's too (`engine/src/web/overlay.cpp`,
`hud/WorldOverlay.vue`, `hud/Minimap.vue`): the engine skips drawing game
messages, the map's author, the weapon help, the strength bar, the fps
counter, the network wait, the minimap and the names, energy bars and losses
over the characters, so the canvas shows only the world. On change it sends
`overlay` (messages with color and time, `author` lines, `help` {id, text},
`fps`, `waiting`, `minimap` shown, `water` color) and `labels` (the
characters: team, name, color); when the ground redraws its preview,
`Module.onMinimap(w, h, rgba)`; and once per drawn frame (from `Game::Draw`)
`Module.onFrame(Float32Array)` with what moves: the frame size, strength and
last strength, the water line and camera in minimap pixels, the zoom and
its range, then per character its head's frame position, energy, loss, flags and minimap
position, then the boxes (layout in `hud/frame.ts`). The page applies frames
to the DOM directly, without reactivity. Labels and the minimap are sized
in frame pixels (`--fp`: CSS px per frame pixel), the rest like the HUD
(`--u`). `minimap` {x, y} centres the camera. The minimap shrinks to stay
above the touch controls (`hud.controlsTop`). Labels near the top stay
readable (`hud/labels.ts`): held under the screen's top edge and under the
controls marked `data-label-avoid` (minimap, pause and top touch buttons)
while their character is below them, faded out while it is behind one.

The pointer over the world is the canvas' CSS cursor: `Mouse::Draw` draws
nothing and `pointer` {name} reports the cursors.xml pointer (the catalog's
`cursors`: art and hotspot), '' for the standard one, `none` while hidden;
`hud/pointer.ts` sets `--wx-cursor`, which `#canvas` reads with `!important`
over SDL's inline cursor.

**Questions** (`gui/question.cpp`: network errors, disconnection...) are
the page's: `Question::Ask` calls `web::Ask`, which emits `question` {text,
warning} and waits in `wait_for_page` (network polled) until `wx_command`
`answer` (the default choice); App.vue shows it (`WxQuestion`) in game or
not. Inside a page call nothing can wait: the question gets its default.

**Replays.** As natively, the results offer "Save replay?" and the main
menu has Replay (`views/ReplayMenu.vue`). The engine saves the finished
game's recording at `game-over` (`/tmp/last-game.wrf`); `save-replay`
{name, comment} writes it into the personal data dir (IndexedDB) with that
comment and answers `replay-saved`. `wx_replays` lists them;
`wx_start_game` {replay} plays one (`StartPlaying`, from `WaitForGame`)
once the page mounted its map's pack, with the same page HUD; the replay's
version and map are checked first (the engine exits on either error).
Its end, its stop button or Quit lead back to the replays.

**Debug snapshots** (`web/src/engine/snapshot.ts`). "Download debug
snapshot" (the pause menu, the touch controls' "more" sheet) saves one JSON
file (`warmux-<map>-<m>m<ss>s-<date>.json`) for a bug report: the game as a
replay so far (`wx_command` `snapshot`: `Replay::SaveReplay` mid-game into
`/tmp/snapshot.wrf`, read by the page; version, map, teams, rules, seed and
every action run, base64), its game time and view (centre in world pixels,
zoom); the settings (but name and relay) and the "Quality" level in effect;
the page's size, pixel ratio, touch, user agent, GPU and renderer caps; the
session's log; and a JPEG of the canvases, read in the task that drew the
next frame. `?snapshot=<url>`, or the file dropped on the page out of a game,
opens one: its drawing settings and level are applied (and kept), its replay
plays (`wx_start_game` {snapshot}), `seek` {time} runs its steps at once
(`Game::RequestTime`) and pauses there (a paused replay waits at its end
instead of ending), `view` {x, y, zoom} frames the view (the camera no longer
follows), then `<html data-snapshot="ready">`. The engine is deterministic,
so the state is the frame the snapshot was taken at, exactly (its game time,
to the 20 ms step); what differs is the page around it: the replay toolbar
in place of the bar, the device's own renderer and size unless matched.
`node web/scripts/snapshot.mjs <file> [out.png]` opens one in headless
Chromium at its page size, pixel ratio and touch (serving `web/dist`, or
`BASE`), screenshots it and writes the snapshot's own beside it; as a
module, `openSnapshot(file)` gives the page to drive further.

**Canvas resolution.** The canvas' backing store is its displayed size in
device pixels (ResizeObserver `devicePixelContentBoxSize`, else CSS size ×
`devicePixelRatio`), so the browser never scales it. The engine renders a
frame of that size divided by a whole zoom (the frame's short side nearest
480 lines under 500 CSS pixels, else 600) and SDL scales it up by that
integer, nearest-neighbour: crisp pixels, the world at its usual apparent
size, the CPU cost of the frame. The "Quality" option's Low level gives the
canvas the frame's own size instead, scaled by the browser
(`image-rendering: pixelated`).

**Zoom** (`map/camera.{h,cpp}`, `web/src/camera`). View only: the
simulation never reads it, and each player's is their own. The camera's
zoom (frame pixels per world pixel: 1 is the original's view, up to
`Camera::MAX_ZOOM` 2, down to the whole map in view, or `MIN_ZOOM` 0.5 if
it already fits) makes the camera the frame's size divided by it, so all
that follows, scrolls or clamps the camera (auto-follow, scroll on border,
dragging, the minimap) works in the zoomed view; where the map is smaller
than the view, the camera centres it, the sky around it (not the original's
black margins) and its water below. The world is still drawn in view pixels (world pixels from the
camera): in software the main window's blits and primitives scale them to
frame pixels (`SDL_BlitScaled`, nearest; `Camera::ViewToFrame` keeps
touching rectangles touching), so a frame costs its size at any zoom; the
GPU renderer gets the zoom in the display list's `FRAME` record. The sky's
layers (`map/sky.cpp`) stand between infinity (the first, which keeps frame
pixels) and the ground, layer i of n at nearness i / n: their scale blends
the ground's and infinity's under the zoom (`Surface::BlitStretched`). At
zoom 1 each scrolls as in the original (its image's range over the world's,
quirks included: some outrun the ground); zoomed by 4/3 or more (eased
between) each moves at its nearness's share of the ground's motion on screen
(the farthest still), never more than at zoom 1, about the frame's centre and
never past its edges. `wx_command` `zoom` {zoom, x, y} keeps the
world point under frame pixel (x, y) where it is (the view moves at once,
not interpolated); `ReportFrame` sends the zoom, its range and the labels'
zoomed frame positions (their size does not change).

The page (`camera/zoom.ts`, pure and tested; `camera/controller.ts`, the
events) multiplies a target, clamped to the range, and eases the zoom it
sends toward it, exponentially in log scale (`SMOOTHING_MS`): frame-rate
independent and never past the target, so a gesture comes to rest at the
whole map without bouncing. Gestures, each anchored where it happens: a
two-finger pinch on the canvas (at the midpoint; once the second finger
lands, the touches stay away from SDL and `cancel-press`, `Mouse::CancelPress`,
makes the first finger's press no click and no long press); the mouse wheel
(×1.25 a notch) and a trackpad's pinch (ctrl + wheel, the browser's page
zoom prevented) at the cursor, shift + wheel being the original's wheel
(timer, girder angle; PageUp/PageDown and the arrows too); the + and − keys,
free in the original, at the centre; a controller's LT, held, zooms out by
its pressure toward the whole map and back once released. The smoke
(`zoom_fit_`, `zoom_sweep_`) measured the software renderer at 960×540
holding 60/30/23 fps (1×/4×/6× CPU) with the whole map in view and
60/31/21 sweeping, against 60/33/30 at zoom 1.

**Touch controls** (`web/src/touch`) replace the engine's touch control
bar on the web: HTML buttons press the engine's actions by name
(`wx_command` `key`, through `ManMachineInterface::HandleAction`, so key
bindings don't matter), and the battlefield keeps the engine's own gestures
(SDL turns touches into mouse events): tap to target, drag to pan, double-tap
to drop a bonus box, and touch-and-hold for the weapons menu (`Mouse`, for
touches only). Coach marks (`coach.ts`) walk new players through them and
hint at what they never did when they hesitate. The jump buttons draw each
jump's flight (`jumps.ts`: the game mode's strength and angle, a parabola under
gravity, one scale for the three), mirrored while the character faces left.

The aim stick (`Sling.vue`, `sling.ts`) is a slingshot: the thumb lands (the
anchor) and pulls back; the character faces and aims the other way, the pull's
length is the draw. Aiming goes through a frame-bound action of its own,
`ACTION_CHARACTER_AIM` (absolute firing angle and facing, `wx_command` `aim`,
a few a second while drawing), and the release fires through
`ACTION_WEAPON_SHOOT_AT` (a share of the weapon's maximum strength, `shoot-at`)
for a weapon that charges, the shoot key otherwise; pulled back into the
middle, nothing. Both are network actions, so other players and replays see
the shot as it was. While drawing, the weapons' loading sound is made with Web
Audio (`sound.ts` `drawSound`: a filtered square wave, as `load.ogg`) so that
its pitch follows the draw as the original's follows the charging time. A
weapon that doesn't aim (`turn.aim` null) turns the stick into a launch button
(hold, release) showing what pressing it does (`touch/launch.ts`: throw, drop,
use, call in, detonate; one table of weapon ids, pictures drawn by hand in
`web/art/vector/ui/`), and gives up and down back to the walking stick (jet pack, ninja
rope). The weapon button opens the weapons menu; held, it steps the fuse
(`fuse`: `ACTION_WEAPON_SET_TIMEOUT`, round from the longest to 1 s, shown on
the button) or else the girder's angle (`wheel`). Keyboard and controller charge by time, as natively; Esc while a shot
charges cancels it (`ACTION_WEAPON_CANCEL_SHOOTING`, its release opening no
menu), and so does a controller's Start.

**Analog input** (`web/src/input`). The engine walks and aims at two speeds
(normal, and the "slowly" actions at a tenth), so the touch joysticks
(floating: the thumb's landing point is the center) and controller sticks
go through `axis.ts`: past a dead zone, the deflection sets a speed that
grows with its square, and the axis holds the slow and the normal action in
turn for their share of a 240 ms period (below the slow speed, for fine aim,
the slow action pulses). Changes press the new action before releasing the
old one; being ordinary actions, network games and replays are unaffected.
On a controller, one stick walks (sideways) and aims (up/down); the
two-joystick setting (Options → Misc, web only) splits them. On touch the
walking stick only walks, the aim stick aims. `gamepad.ts` polls the Gamepad API
(standard mapping) for play, rumble (`dual-rumble`: charge, fire, turn
start, hurt through the `energy` event; `navigator.vibrate` on touch) and
the menus, which `spatial.ts` navigates by geometry: focus moves to the
nearest control in the pushed direction within the topmost dialog
(`role="dialog"`, e.g. the weapons menu, or `data-pad-scope`), A clicks, B
clicks its `data-pad-back` (else sends it Escape). LB/RB cycle weapons in
game (`wx_command` `cycle-weapon`). The touch controls keep clear of the HUD
through `hud.rect` (one computed, `lift`), in CSS pixels.

**Settings.** "Quality" is the page's (`web/src/render/quality.ts`, below
the world renderer); the engine always draws 32-bit surfaces on the web.
"Fullscreen?" drives the browser's
Fullscreen API. "Maximum FPS" is the engine's frame cap, as natively.

**Language.** Both the engine and the menus are translated from the same
`engine/po` files. `scripts/pack-data.mjs` compiles each `.po` to `.mo` in
its own `locale-<lang>` pack (mounted at `/locale`); the engine's `_()` is
the plain gettext of musl, Emscripten's libc (`ENABLE_NLS`, with
`setlocale(LC_MESSAGES)` in `InitI18N`, since musl ignores `$LANGUAGE`), and
fribidi (built by `scripts/build-web-deps.sh`) reorders right-to-left text
as natively. `web/scripts/gen-catalog.mjs` turns the same files into
`assets/locale/<lang>.json` for the Vue menus, whose labels are the
engine's msgids (`t()` in `web/src/i18n.ts`). The page's own text (touch
and controller coaching, the network lobby, the Online menu...) is
translated in `web/po/<lang>.po`: `web/scripts/i18n.mjs` collects the
page's msgids (the literals of its `t('…')` calls) and merges both
catalogs, the engine's winning; `web/src/i18n.test.ts` fails on a page
msgid without a translation, a placeholder mismatch or visible text that
bypasses `t()`. The UI fetches that JSON and
mounts the language's pack (plus `font-cjk` for Japanese and Chinese, the
fonts `warmux_default_config.xml` assigns them) before passing the language
to the engine, so a switch in Options applies to both at once.

## Online play

Browsers cannot listen on sockets, so every peer, including the host,
connects outward to a relay (`server/`, `@warmux/relay`) that only holds
rooms and passes WebRTC signaling. Game data then flows peer-to-peer over
reliable, ordered DataChannels (TCP-like), in a star: the engine's host
forwards everything, as it always did over TCP. When WebRTC cannot connect
(10 s) and the relay allows it, data falls back to being relayed over the
same WebSockets; otherwise the guest is told it can't reach the host (its
network or the host's blocks direct connections: another network, or TURN
on the relay, would do), with nothing of the attempt left open on either side. The engine protocol is unchanged. The relay also lists rooms
(replacing the old index server and libcurl).

Two deployments of one protocol (`server/protocol.js`):

* **Node** (`server/relay.js`, only `ws`): LAN, tunnels, any small host; relays
  data as the fallback, can serve the built client (`--static`).
* **Cloudflare Workers + Durable Objects** (`server/worker.js`), free plan:
  signaling only (no data relay), one Room object per room, one Lobby object
  for the list, WebSocket Hibernation (no timers), per-IP rate limits, and
  short-lived Cloudflare TURN credentials when configured.

**Address format.** A room address is `wss://relay.host[/prefix]/<room>`
(`ws://` on a LAN; `http(s)://` is accepted too). A bare `<room>` means the
relay at `Module.relayUrl`, else the page's own origin. Room names match
`[A-Za-z0-9_ .-]{1,32}`.

**Room keys.** A room's password never leaves the page: host and guests
alike hand the engine the room's key, `base64url(SHA-256("warmux:<room>:<password>"))`
cut to 22 characters (`roomKey`, `crypto.subtle`, or a built-in SHA-256 on an
http LAN page), and the host compares keys as it did passwords (no engine
change; a room with a key is `locked` in the list).

**Invite links** (`web/src/invite.ts`, the lobby's Invite and Share):
`<page>#join?room=<room>[&key=<key>][&relay=<url>]`, the relay left out
when it is the build's default (an older link's `password=` still joins: its
key is derived). After the hash, the key never reaches a
server; the page reads it, takes the link's relay as the player's (as
`?server=`), replaces the hash with `#online` and joins at once with the saved
name, else once the player gave one. A hosted game's password checkbox
suggests a random one (`wobbly-banana-bazooka-4821…`, 40 bits).

**Endpoints** (one port, path based):

| endpoint                                  | purpose                                                 |
|-------------------------------------------|---------------------------------------------------------|
| WS `/host/<room>?version=<v>&locked=0\|1`  | create a room (409 taken, 429 over the per-IP limit); `&token=` takes over one its host left; `&takeover=1` one abandoned |
| WS `/join/<room>`                         | join (404 if missing)                                   |
| WS `/rooms`                               | the room list, pushed on every change (use this in UIs) |
| GET `/rooms`                              | `[{name, version, locked, players, running, seats, activity, lastActive}]`, CORS-open |
| POST `/close/<room>`                      | delete an abandoned room (409 if it is not, 404 if gone)  |
| GET `/healthz`                            | `ok`                                                    |
| GET `/info`                               | `{name, maintainer, contact, location, country, key, relayData}` for the game's server list, CORS-open (`WARMUX_*` settings, protocol.js `infoFrom`) |

**Server list** (`web/src/servers.ts`, `components/ServerPicker.vue`). The Online
screen picks the relay: Automatic, a public server (the build's default relay, and
each relay whose published address is signed by a key in `TRUSTED_KEYS`,
`published-relay.ts`), one seen before (invite links, `?server=` QR codes, typed
addresses; kept in `warmux.servers`), or an address typed there. Each shows its
`GET /info` and a ping measured by the page. A server is followed by its key when it
has one: its newer signed records (`scripts/install-relay.sh` publishes them to
ntfy.sh and optionally GitHub) move it when a free tunnel's address changes; a
seen server's key counts for that server alone.

Every peer first receives the text `{"type":"welcome", iceServers,
relayData}`, a host also the room's `token` (only with it may the room be
hosted again). A joining peer sends and receives signaling as text (`{sdp}`,
`{candidate}`, or `{"type":"relay"}` to choose the fallback) and fallback
data as binary. On the host's socket every binary frame is `u8 type, u32 peer
id (big endian), payload`: 1 = peer joined, 2 = data, 3 = peer left/drop it,
4 = signaling text; a peer's CLOSE carries its socket's close code (text). Per IP and minute: 10 rooms, 60 joins or list
subscriptions.

**Host leaving, dropping, migration** (`hostGone` in `protocol.js`, used by
both relays). A host stops hosting only when it leaves on purpose: its socket
closes with 1000 (`wx_net_leave`: back, quit; the page's `pagehide`) or 1001
(the browser closing or leaving the page). Then, at once, the relay keeps the
room listed (name, lock) for 20 s and sends every peer `{"type":"host-left"}`
before closing its socket (`host left`); the earliest joined peer's message
also carries a new `token`. That heir hosts the room again with the token (no
one else may meanwhile), and the others rejoin it. A host whose socket only
drops (1006: network lost, a phone's app in the background; the Node relay
pings every 30 s) keeps its room and its peers for `HOST_RETURN_MS` (2 min):
they get `{"type":"host-lost"}`; its page hosts the room again with its token
every 2 s (replacing its old socket if the relay still holds it), and they
get `{"type":"host-back"}`. Its WebRTC links do not go through the relay, so
a game goes on meanwhile. A host not back in time is handed over as if it had
left.

**Engine seam.** `engine/lib/warmux/net/web_sdlnet.cpp` implements the subset
of SDL_net's TCP API that `WSocket` uses over the JS library `web_socket.js`
(one stream interface, two transports: DataChannel, relayed WebSocket), so
`WSocket` callers and the protocol are untouched: listening hosts the room
named by `Module.netHost = {address, locked}`, `WSocket::ConnectTo(address,
port)` joins (port ignored). Blocking waits use `emscripten_sleep`
(Asyncify); with no network thread on the web, the main loop and the loops
waiting for peers call `NetworkThread::Poll()`. Everything the engine writes
during one frame leaves as one message (`Module.netBatchMs` batches longer).
A join that fails says why rather than the engine's catch-all "The server
rejected the connection." (`wx_net_failure`, `WxNet.refused`; the page's
`JOIN_FAILURES` in session.ts): no such room (gone), the relay refused it
(full, changing hosts: told apart by whether `GET /rooms` lists the room), the
relay unreachable, the host never answered (loading, page in the
background), the host closed the link (its game started or it is full), the
host left meanwhile, the link failed, WebRTC unreachable. A host's lobby
takes new players again after a game (`NetworkServer::AcceptIncomingInLobby`;
it stopped at the game's start and, natively, reopened only when a full
game lost a player).

**Measured traffic** (`npm run e2e -w server`: two headless Chromium engines
play over the relay through the engine menus; numbers per second of play).
The turn master sends one action per physics frame (50 fps), so traffic is
the same whether or not anyone moves; the lobby is silent, loading a game
sends about 27 KB per peer.

| per link, from the turn master          | messages/s | bytes/s on the wire¹ | +ACKs back |
|-----------------------------------------|-----------:|---------------------:|-----------:|
| before coalescing (relayed WS, 50 fps)  | 100–109    | 1,250 (payload only) | –          |
| one message per frame (default, 33 fps)  | 33         | 2,200                | 824        |
| `netBatchMs = 60`                        | 13         | 1,365                | 314        |

¹ DTLS + SCTP + payload from `RTCPeerConnection.getStats`; add 28 B IP/UDP and
4 B TURN per packet when relayed by TURN (~99 B per frame message).

**Free-plan budget** for the owner's target of 100 full matches a day: 8
players (the engine's `max_teams`), 45 min each, star topology, worst case
(a client is turn master, every message forwarded by the host to 6 others).

| resource (free limit)                         | per full match                                                                 | 100 matches          | margin |
|-----------------------------------------------|--------------------------------------------------------------------------------|----------------------|-------:|
| Worker requests (100k/day)                    | 8 list subscriptions + 1 host + 7 joins, ×2 for reconnects ≈ 32                | 3,200/day            | 31×    |
| DO requests (100k/day)                        | 16 forwarded + 16 lobby updates + ~105 signaling msgs ÷ 20 ≈ 38                | 3,800/day            | 26×    |
| DO duration (13,000 GB-s/day)                 | ≤ 40 wake-ups × 10 s before hibernating × 128 MB ≈ 50 GB-s                     | 5,000 GB-s/day       | 2.6×   |
| TURN, every peer relayed (1,000 GB/month)     | 7 receivers × (50 × 99 B + ACKs 2 KB/s) ≈ 49 KB/s → 131 MB                     | 394 GB/month         | 2.5×   |
| same with `netBatchMs = 60`                   | ≈ 21 KB/s → 57 MB                                                              | 170 GB/month         | 5.9×   |

Without coalescing (two messages per frame) TURN would need about twice as
much and miss the 2× margin. Lobby screens must subscribe to `WS /rooms`
rather than poll `GET /rooms` (each poll costs a Worker and a DO request).
Over a free daily limit, Cloudflare answers errors until 00:00 UTC: new rooms
and joins fail, but matches already running continue (their data is
peer-to-peer); over the TURN allowance, Cloudflare bills $0.05/GB.

**Running a relay.**

```sh
node server/cli.js --static web/dist   # LAN: open http://<lan-ip>:8080, rooms at ws://<lan-ip>:8080/<room>
npx localtunnel --port 8080            # internet: rooms at wss://<name>.loca.lt/<room>
PORT=3000 node server/cli.js           # any VPS / free Node host ($PORT); --stats logs traffic
```

Cloudflare (free account): from `server/`, `npx wrangler login`, then
`npx wrangler deploy`; the relay is `wss://warmux-relay.<subdomain>.workers.dev`
(CI deploys it from main and builds the page with it as the default relay,
given the repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`). For TURN (peers behind strict NATs), create a
TURN key in the dashboard (Realtime → TURN) and add it as secrets:
`npx wrangler secret put TURN_KEY_ID` and `npx wrangler secret put
TURN_KEY_API_TOKEN`; without them peers get STUN only. Local check: `npx wrangler dev`, then
`RELAY_URL=http://127.0.0.1:8787 node --test test/relay.test.js`.

Native builds still use plain TCP (host:port); bridging native clients into
relay rooms is a possible follow-up.

### Network lobby and lost players

**Lobby.** The page draws the lobby (`web/src/views/NetworkLobby.vue`); the
engine keeps its rules. `RunNetworkGame` (`web/bridge.cpp`) connects, then
runs the engine's own `NetworkMenu` headless (`NetworkMenu::RunWeb`,
`engine/src/web/lobby.cpp`). A client's lobby opens (`net` `connected`) only
once its host answered with its game info (`NetworkMenu::WaitForHost`, 15 s at
most, else "The connection to the host was lost."): the handshake alone does
not make a lobby with its host and teams. In the lobby, each pass does what `HandleEvents` and `Draw` do
natively (network polled, received actions run, a lost connection closes
it), runs the page's queued commands and emits `lobby` when its snapshot
changed: `master`, `server`, `waiting` (a client that validated), `mode`
and its `rules` (values and weapons, as `wx_game_mode`), `maxTeams`, `teams`
(slots: id, name, player, group, characters, ai, `local`), `room` (its options: `wait`, `timeout` in minutes, `ai`), `choices` (selectable team ids), `map` and `maps`, `players` (id,
name, ready, master, me, teams) and `chat` (the menu's messages with their
colour). Commands do what the widgets' clicks do: `lobby-chat` {text},
`lobby-teams` {count} (`RequestTeam` / `RequestTeamRemoval`), `lobby-team`
{team, id?, group?, characters?, player?} (`SetLocalTeam`, `TeamBox`
fields), `lobby-map` {id} and `lobby-rules` {mode, rules, room} (master only: its
map and Game tab; `room` {wait, timeout, ai} as in the snapshot's `room`), `lobby-ready` (`signal_ok`: a
client validates, the master starts) and `lobby-leave`. Commands are queued
only while the lobby is open, ignored while a client waits for the master,
and the queue is cleared when a game starts, so a late or repeated click
cannot start the next game. A client loads the map the master chose: the
engine emits `need-map` {id} and waits (network polled) for `map-ready`
{id}, sent once the page mounted its pack. After the results, a connected
player is back in the same lobby.

**Game options.** The lobby's map picker and Game tab are the local game's
(`MapPicker`, `GameModeEditor`): the master edits its game setup, the others
see the master's choices read-only (a disabled fieldset). The rules travel
as natively, as the game mode itself (`ACTION_RULES_SET_GAME_MODE`,
`SendGameMode`): to a player who joins, with its game info; to everyone on
each `lobby-rules` (`web::SetGameRules` loads the mode with the tab over it);
and to everyone again at the start.

**Liveness** (`engine/lib/warmux/net/web_socket.js`). A peer is lost when
its DataChannel closes or errors, ICE fails, the relay reports its socket
closed on purpose (after a 2 s grace for peer-to-peer channels, unless data
still arrives) or the host's relay connection closes (`host left`). A peer
that only goes silent (nothing, data or the 1 s heartbeat on a second
negotiated channel, for 5 s) is `away`: lost only once silent for 2 min (its
host) or 30 s (a client: its turn may stall the game meanwhile), so a phone
in the background or a network that drops for a while does not end anything.
A guest whose host is away is told "<host> lost connection: waiting for them
to come back..." (`net` `host-away`, `host-back`; GameView), with a Quit
button; mid game, the game just waits for its frames as for a slow peer. Its
socket then reads as closed and the engine handles it as a TCP disconnect.
A client also knows whether its host closed the connection (the room or
its link closed by the relay, the channel closed or aborted by the peer:
it left) or the connection failed (`wx_net_host_left`).

**Host leaving.** The room goes on (see "Host migration" above). A host that
leaves on purpose (`Network::Disconnect`) closes its room before its links
(`wx_net_leave`), so the relay migrates it rather than dropping its peers
one by one. A client that lost its host, however the link closed (unless
it just went silent), waits up to 5 s for the relay's verdict (`web::HostMigration`, `wx_net_migration`): the heir
hosts the room again with the same name and password, the others retry
joining it (for up to 20 s), and the page gets `net` `migrating` {message:
host|join}, then `connected` and the new lobby. The page tells everyone, as
a banner and the first chat line of the lobby: "Alice left; you are now the
host" or "Alice left; Bob is now the host" (`hostNotice`, session.ts). Mid
game, the match goes on under the heir (see "Host continuation" below). A
client's lost link to its host is no "just disconnected" chat line
(`WARMUX_DisconnectHost`): the page tells of it. A guest whose link to a host
that dropped fails meanwhile waits for the relay's word (`wx_net_migration`
-2): the host back, it rejoins the room (`net` `migrating` `rejoin`); handed
over, it migrates. A host silent for 2 min with no word from the relay ends
the game: "The connection to the host was lost."

**Away players** (`engine/src/network/away.cpp`). A player whose page is
hidden (`CheckInactive`, which keeps polling the network meanwhile) or who
opened the pause, help or options menu is away (`Away::SetMine`); so is a
peer whose link went silent (`away` in Liveness), which its host announces
for it. The room's options, set by the host under the Game tab and carried
after the game mode in `ACTION_RULES_SET_GAME_MODE`, say whether the game
waits for them ("Wait for paused players", on by default) and for how long
at most ("Give up waiting after" 1 to 10 min; unlimited by default), and
whether the AI then plays for them ("The AI plays for away players", off by
default; else each player's own "The AI plays for me when I am away", in the
lobby and the pause menu: see "Unlimited-time matches"). Who is
away is news, each peer hearing it in its own time (frame-less
`ACTION_ANNOUNCE_PAUSE`, which also carries the player's own choice); while the game waits for someone the turn master
sends no frame, so nobody's turn timer or game clock runs, and when they are
back it just goes on. A player going away flushes its last frames, then hands
its teams over: on its turn the runner (the game master, unless it is away
too) plays it (`Away::Drives`), which here means waiting. Past the timeout, or
with waiting off, the turn master says in a frame (`ACTION_PLAYER_AWAY`) that
the AI plays their teams, or that they sit out (`Team::sits_out`: their turns
skipped, an ongoing one ended); back, another
frame brings them in again and the player warps to the present like any
late spectator. A silent link only holds the game (nobody plays for it)
until its 30 s grace ends and it is dropped. The page gets `away` {wait,
timeout, players: id, name, team, for (ms), out, ai, left} and shows a banner per
player (`AwayBanner.vue`: "Bob is away: waiting... 0:42", or what is left
of the timeout, or "the AI plays for them", or "playing on without them"), with a thumb to vote them out.

**Vote kick** (`web/src/engine/vote.ts`, `VotePrompt.vue`). Any player may
start a vote against another, in the lobby (a thumb by their name) or in a
game (the players button under the pause button, the away banner). Ballots
are frame-less `ACTION_VOTE` {voter, kind, target}, relayed to every page as
`vote` events (`wx_command` `vote` {kind: start, yes, no, kicked, kept,
target}); starting a vote is a yes. Everyone but the target votes for 30 s
in a prompt that never blocks the game (thumbs, live tally, countdown ring;
LT focuses it on a gamepad). Only ballots cast count: a strict majority
decides and a tie goes the host's way. The host's page closes the vote
(early, once everyone voted) and announces `kicked` or `kept`; on `kicked`
its engine drops the target as if it left (a kicked host migrates the room
as usual) and the target's page leaves, telling its player "You were voted
out. No hard feelings!".

**Players leaving.** As natively, a left player's teams are abandoned
(`WARMUX_DisconnectPlayer`) and the page gets `peer-left` {name} ("%s left
the game"). The game master then removes them at the same frame for every
peer with the frame-bound `ACTION_GAME_ABANDON_TEAM` (their characters die
without exploding): at once when one of its teams plays, or when a left
team's turn stalls, which it takes over (`Game::AbandonLeftTeams`). The game
goes on, or ends with the results if one alliance remains. (Natively the
stalled team is deleted, which leaves it in its group.) A client whose host
left stops its game; when the engine leaves `RunNetworkGame` it emits `net`
`disconnected` (`left` when the player chose to, `host-left` when a
client's host closed the game and no heir took over, else `lost`) and the
page shows why (App.vue `net-message`) over the Online menu. The master's last
frame pack is flushed at the end of a game, so clients finish it too.

A player's name is shown once even with several teams (`Player::UpdateNickname`
joins distinct names), with its teams' flags in the lobby's player list. A
master whose OK cannot start the game (its game mode does not load or has
no such rules) is told so by a question instead of nothing.

`scripts/web-net-smoke.mjs` plays it all through the page in two to three
headless Chromium players over a local relay (away players waited for or
played without, a vote kick won on a tie), or another with `RELAY=`
(about three minutes, in CI's web job). `scripts/web-net-unreachable.mjs` (30 s)
joins a host with WebRTC blocked over a relay that carries no data: the guest
is told why, never left in a lobby without its host.

### Unlimited-time matches

Goal: a match that never has to end because someone went offline. Any
player, the host included, may leave between turns (or during one), for as
long as they like, and come back to the same match; the computer plays for
them if the room or they say so; newcomers may join a running match on fair
terms. Status of each part is at the end of this section.

**Words.** A player is *present* when its page runs the game loop and the
frames say it is in; *away* when its page is hidden or paused (`self`, it
said so after flushing its last frames) or its link went silent (not
`self`); *left* when its link closed. The *succession order* of devices is
the game master first, then every other device by ascending engine player id
(`NextPlayerId` hands them out in join order), which is the relay's heir
order (earliest joined) too: one order for the host's heir and for the
*runner*, so they never disagree. The runner is the first device in that
order that is present (an away device's game loop does not run: see
`CheckInactive`, so it cannot play for anyone).

**Who plays an away player's turn** (`Away::StandsIn`, `Waited`, `Drive`).
`room.ai` is the host's room option "The AI plays for away players";
`player.ai` is each player's own "The AI plays for me when I am away" (page
setting, `settings.aiStandIn`), which travels to every peer with its away
news (`ACTION_ANNOUNCE_PAUSE` {player, away, self, ai}) and once when a game
starts. `wait` and `timeout` are the room's existing options. `GRACE` is
10 s: long enough for a look at the pause menu, short enough not to stall
the others.

| room.ai | player.ai | wait | the game waits for them (holds every frame) | then their teams |
|---------|-----------|------|----------------------------------------------|------------------|
| on      | any       | on   | `GRACE`, or `timeout` if shorter             | are played by the AI (runner) |
| on      | any       | off  | not at all                                   | are played by the AI (runner) |
| off     | on        | on   | `GRACE`, or `timeout` if shorter             | are played by the AI (runner) |
| off     | on        | off  | not at all                                   | are played by the AI (runner) |
| off     | off       | on   | `timeout` (unlimited when 0)                 | sit out (turns skipped) |
| off     | off       | off  | not at all                                   | sit out (turns skipped) |

Exactly one row applies, read from the state the turn master has when it
writes its next frame; its decision then rides that frame
(`ACTION_PLAYER_AWAY` {player, SITS_OUT | STANDS_IN | BACK, teams}), so every
peer switches at the same frame. A player whose link only went silent
(not `self`) is held at most until its link is dropped (30 s, Liveness),
never played for: its last frames may still be on their way. Once dropped it
has *left*: its teams are kept when the AI would play for it (either AI
setting) or the room waits for away players, and the same table decides
from the next frame, without waiting (frame `STANDS_IN` or `SITS_OUT`
instead of `ACTION_GAME_ABANDON_TEAM`); otherwise they are abandoned as
before. Kept, they wait for it to come back (below).

**Where the AI runs, and why there.** The AI runs on one device, the runner,
as the turn master: it plays the away team through `ActionHandler::NewAction`
like a human, and its frames go out as usual. Seeding the AI identically on
every peer would make every device think in lockstep: each would need the
AI's whole internal state (its memory, its own xorshift, its planner slices)
to be identical at all times, a peer that catches up or joins would have to
rebuild it, and replays would need it too. The frames already carry the
result to everyone, replays included, so nothing new has to agree. The AI's
brain is created on the runner when it starts driving a stand-in turn
(`Team::StandIn`), and dropped when the player is back.

**AI runner succession.** The runner drives the active team when its owner
is away `self` (or left with a stand-in) and it has executed every frame it
received (`GetQueuedFrames() == 0`: the owner flushed its last frames before
its news). A runner that goes away flushes its frames and stops; the next
present device in the succession order, having heard that and executed
those frames, takes the turn over from that frame boundary and plans again
from there (no half-sent frames are replayed: the AI plays from the state
the frames left, deterministically for every peer, as they all execute the
same frames). Coming back is frame-bound: a returning device is present
again only once the frame `BACK` for it executes, at which frame the device
that wrote it stops driving and the earlier one in the order starts, so two
devices never drive at once. Exactly (`Away::Runs`): a present device runs
when every device before it is away or back but not yet let in; a device back
but not yet let in runs only when every other device is away or back too,
every one before it away, and it has been back for `SETTLE_MS` (1 s, longer
than news take to arrive), so that when everyone was away, the first one back
lets itself in, and one back just after yields to it. A silent device (its
link quiet, its frames perhaps on their way) counts as present until it is
dropped.

**Edge cases.**

| case | resolution |
|------|------------|
| away during their own turn | Waited for per the table (the turn's clock stops with the frames); then the AI finishes that turn from the current frame, or the turn ends (sits out). |
| away between turns | Nothing happens until one of their teams is due: with a stand-in the AI plays it after what is left of the wait; else the game waits, then skips it. |
| back during an AI turn | The AI finishes the turn: the turn master holds the `BACK` frame while one of their teams plays a stand-in turn, and sends it once another team plays; the human plays the next one. |
| back while waited for | `BACK` at once: they play their own turn where it stood. |
| back after sitting out | `BACK` at the next frame; skipped turns are not given back. |
| host away (paused, hidden) | Its page still forwards frames (`CheckInactive` polls the network); the runner moves to the next present device; its own teams follow the table like anyone's. |
| host frozen (a phone's page in the background) | The relay hands the room to a peer within seconds ("Frozen hosts", below); the host's teams follow the table as an away player's; awake, it rejoins as a player. |
| out of sync (a desync) | The page rejoins by its seat from the host's history within seconds, its teams waited for as a frozen host's ("Desyncs", below); looping, it leaves. |
| host left or dropped for good | The relay migrates the room (heir: earliest joined); the heir hosts the match as it runs, its old host's teams kept as a left player's; the others come back to it (below). |
| AI runner away mid-turn | Its last frames are flushed before its news; the next present device takes over from the last frame everyone executed and plans again. |
| AI runner and host both away | Same: the first present device in the succession order runs it (the host still relays). |
| AI runner's link drops (silent) | Held up to 30 s like any silent link (its frames may be in flight), then it has left; the next present device takes over. |
| everyone away | No device runs the game loop, so nothing is played and nobody's clock runs: the match pauses; the first one back resumes it (with stand-ins, playing the others' turns). |
| everyone left (all devices offline) | The relay keeps the match, sealed, for seven days; the first one back hosts it again from the start of its last turn, the others rejoin by their seats ("Paused rooms", below). |
| the last human leaves, AI teams remain | The game master's AI teams keep playing only while a device runs; a match with no human left ends with its results (nobody to watch or resume it). |
| vote kick against a stand-in | The vote is between present players (`vote.ts` already excludes the target); `kicked` is heard by every engine (`ACTION_VOTE`), so the kicked player's teams are abandoned when its link closes, never kept for the AI. |
| settings changed mid-game | `room.*` is the lobby's and only changes there (the Game tab is not shown in a match). `player.ai` may change in the pause menu: it travels at once and applies from the next decision of the turn master; an ongoing stand-in turn or sit-out is not undone by it, only the next. |
| timeout racing a reconnect | The turn master decides in its frame stream: whichever news it has when it writes the frame wins, and every peer sees the same frame. A `BACK` arriving after `SITS_OUT` simply brings them back the frame after. |
| two players back at once | Each gets its own `BACK`, in the turn master's order (`away` map, by player id) in the same or consecutive frames; nothing depends on their order. When nobody was present, the lower id lets itself in first after `SETTLE_MS`, then the other by frame. |
| the same player away twice in one turn | The away entry restarts its clock only once it was let back by frame; news in between are merged. |
| join during someone's turn | Applied by frame at the next turn boundary (planned, below). |
| a left player comes back | With its seat token, to the same running game: it gets the game (below), its kept teams back by frame, after a stand-in turn of theirs; never a second seat. |
| its page reloaded before its old link was dropped | The token is that of a connected player: the host closes the old link at once (it has left, its teams kept), then takes the new one back. |
| a newcomer (no kept seat) joins a running game | Taken in: it gets the game and catches up, then may ask for teams, which come in on fair terms at the next turn (below). |
| it asks while a frame names teams for it, or after the teams ran out or the game is full | One answer per ask: the frame names at most what is free, every peer builds the same; none named, it may ask again. |
| a team joined by then, for a later joiner | Not in the setup it is sent: the history's own frame brings it in, as for everyone. |
| a voted-out player comes back | Refused, by its seat token, as a returning player or as a newcomer. |
| the host alone in its game | It listens on (the network poll no longer stops when nobody is connected), so the others can come back. |
| join while the host migrates | Refused: the relay answers 503 "changing hosts" during migration (as today); the page retries once the room is hosted again. |

**Join a running match** (`network/join.h`). A newcomer is taken in as one
coming back is (below, `Seat::Welcome`): it gets the game and its history and
catches up, watching. Then the page offers it to join (`join` {max}: the
most teams it may ask for) and it asks for `k` (`ACTION_GAME_JOIN_ASK`,
frame-less: everyone hears it). The turn master names the teams, the first
free ones, in a frame (`ACTION_GAME_JOIN_TEAMS`); every peer builds them at
the start of the next turn (`Game::SetState`, before the next team is
picked; never mid-turn), from the same state:

* *Characters*: `n` = the mean living-character count of the living teams,
  rounded half up, at least 1; `k` is capped at `n`.
* *Health*: each living team's living characters' energies, sorted from
  highest, are resampled to `n` ranks (rank `r` reads the sorted list at
  position `(r - 1)(m - 1)/(n - 1)`, linearly interpolated, `m` its count);
  rank `r` gets the mean over teams, rounded half up, at least 1.
* *Several teams*: one player gets one averaged share, split: rank `r` goes
  to team `(r - 1) mod k`, so the strongest ranks spread evenly. All `k`
  teams form one new alliance (group), so they share one turn per round
  like any alliance. Giving each team a full share would give that player
  `k` times the health and characters of anyone else.
* *Spawn and first turn*: characters are placed as at a game start
  (`PutRandomly`, `RandomSync`: the same spot on every peer); the new group
  is appended to the turn order and first plays when the rotation reaches
  it; it gets the mode's starting ammo plus the weapons already released
  (by the fewest turns a living team has played). In a blitz game the new
  alliance's clock is the mean of the others'.

The history a joiner replays is every peer's replay record, so it records
only what runs, where it runs: a box drop asked by a player who is not the
turn master is not recorded (it drops nothing); the turn master drops it by
an action of the next frame, run and recorded as any (`Game::RequestBonusBoxDrop`).
Dropped at once, on a peer's request run mid-frame, it fell a frame earlier
on the turn master than elsewhere, its turn ended a frame earlier, and each
side then waited for the other's frames.

**Starting alone** (`Game::AwaitsRivals`, `Away` `Alone`). A host needs
nobody to start: alone in its lobby, its OK starts the match with whatever
teams it has, one or more (`NetworkMenu::signal_ok`; elsewhere a match still
needs two alliances). A match that started with one alliance in play is not
over while that alliance is the only one, until another comes in by a join
frame (`Game::RivalCame`): every peer reads it from the starting teams and
the frames, joiners and replays included. While its host is alone in such a
match, with its own teams and the room's "Wait for paused players" on (the
default), the turn master holds every frame as for an away player: no clock,
nothing sent, the relay quiet but for the paused-room parts kept at the
first turn's start; the page shows "Waiting for friends to join... share the
link" with the invite (`away` {alone}). With waiting off, it plays its own
teams on. A friend who opens the link is a newcomer to a running match
(below): it catches up, the game goes on, and it joins with its teams at the
next turn, as a new alliance. The lobby's host also has Ready: the game then
starts by itself once at least one friend came and every one is ready (the
page sends OK). A host whose page is hidden still takes newcomers in: its
inactive loop polls the network on every wake (the page's timer events would
never let a quiet 100 ms pass), and a device with no teams (watching, maybe
still catching up) never keeps one with teams from running the game
(`Away::Runs`), so a host back from hiding lets its newcomer catch up.

**Activity alerts** (`web/src/notify.ts`, the Options' Alerts tab, the lobby's
"Notify me"). While the page is hidden or its window not in front, a network
game's events reach the player as they chose per kind (one table, `KINDS`,
whose ids a later push sender could reuse): in the tab's title,
"(<room>): Levi has joined!", alternating with the page's title until it is
back in front; and as a system notification, through the service worker's
registration (an installed app's too; a click focuses the game,
`public/sw.js`), once turned on, which is when the browser's permission is
asked. Kinds: a player joins, leaves, is ready, chats; the game starts, our
turn, the game ends, the host changes; a vote needs us, we may join the
match, we are kicked, the connection ends. By default the title tells of
joins, the start, our turn and a kick; notifications are off until turned
on. Events are those the page already hears; joins, leaves and readiness
come from diffing the players (the engine reports them also while the page
is hidden, `web::ReportPlayers`), chat from the lobby's lines. Only a living
page alerts: a closed tab, or an app the phone's system stopped, hears
nothing (Web Push would need a server key). A hidden page's game loop does
not run, so "your turn" alerts only a page in the background but visible.

**Returning after leaving** (`network/seat.h`). Every page keeps a seat
token per relay and room (`invite.ts` `seatToken`, the 50 latest rooms) and
sends it with its handshake; the host keeps each player's, and a left
player's with its kept teams. A running game's host keeps listening, and
takes in only a player whose token is that of one who left and whose teams
it kept (`Seat::Admits`; anyone else's link is closed). Then, in one go,
before the newcomer is sent anything else: it flushes its pack of frames to
the others, moves the kept teams to the newcomer's new player id and tells
everyone (`ACTION_PLAYER_SEAT`: from then on they are the newcomer's, played
as a returning away player's until the frame `BACK`), and sends it the
game (`ACTION_GAME_JOIN_RUNNING`): its map, seed, room rules, teams in play
order and players with their teams, who is away, then its history (the
replay recorded so far, `Replay::Recorded`, in 60 kB pieces) and what it has
queued but not run yet. The newcomer starts the game from that setup as
every peer did (no start handshake), queues the history before whatever came
since (`ActionHandler::QueueFirst`), and runs it at catch-up speed
(`Game::PaceSpectator`); the frame after the history, it takes the room's
away news as the host had them (`ACTION_GAME_JOINED`, never sent nor
stored: until then the history's frames find nobody away). Names are not
identities: the token decides; nor are reused ids (the host never gives
an id again, `Seat::Taken`: a left player's kept teams are filed under it).
A version mismatch is refused as any join is
(the room's `version`), and told so. The page's transport sends in 64 KiB
pieces (a data channel's message, the relay's frame and an engine packet
all have size limits).

**Host continuation.** Every peer runs the same frames, so the heir
already holds the match: its `Game::Run`, its link to the host lost, hosts
the room again (`web::HostAgain`, `Network::ServerTakeOver`: a server with
the same player, id and teams, the lobby kept) and plays on. Losing its host
link, a client keeps everyone it heard of as left players (`Away::HostLost`:
their teams kept, played by the AI or sitting out per the table, the host's
included), so the others come back as returning players: they leave the
match (no results), rejoin the heir, and are sent the game and its history
by it (`Seat::Welcome`), its replay being the match from then on (frames the
old host forwarded to some only are forgotten: everyone starts again from the
heir's). The old host comes back the same way, by its seat. The heir knows
the seats it must take back from digests: each page tells its host
base64url(SHA-256(token)) (`Seat::Digest`, `invite.ts` `seatDigest`), never
the token, and the host passes every player's on to all
(`ACTION_SEAT_DIGEST`). The page shows "Alice left; you are now the host"
over the match for a few seconds (`hostNews`, GameView.vue); the others see
it while they rejoin.

**Paused rooms.** At each turn's start the host hands the relay its match
as a newcomer would get it (`Seat::Keep`, `NetworkServer::Keep`: the
handshake's answers, everyone's seat digests, then the game and its history
as `Seat::Welcome` sends them), in parts of 96 KiB (a Durable Object value
holds 128 KiB at most); only parts that changed go again. All but the first
(the version) are sealed with AES-GCM under SHA-256 of the room and its
password, so the relay keeps what it cannot read. When the host of a running
match leaves with no one else online, the room stays listed for seven days
with no one online; the first to come back by the invite link gets the
parts, unseals them, joins as if the host were there, and finds the host gone
with itself as heir: it hosts the room again (as above) and plays on from the
start of the last turn. The others come back by their seats. The history
it replays may add teams (a newcomer's join frames) for players it lost with
that host before the frames ran: they go to whoever took that seat back
(`Away::SeatOf`, the returning host's own page included), else to the left
player's kept entry (`Away::Adopt`, a player lost with its host kept even
before it has teams), never left ownerless and abandoned (which once killed
every character of a brought-back room at once). A wrong
password fails to unseal and is told so as any join. The Worker keeps the
parts in its storage (`kept:<i>`), the Node relay in memory.

**Frozen hosts.** A phone puts a page in the background and soon freezes
it: its script runs no more, but its sockets stay open (the browser answers
the relay's pings), so the relay alone cannot tell. A page that answers
pings says so in its status (`live`). While its match runs and is kept (past
the alone hold or a turn's start: loading is over, no long task blocks the
page), the relay gives such a host `ANSWER_MS` (6 s) to send anything for a
peer, from the peer's first text (its WebRTC offer, which the host answers
in its socket's handler, engine or not) or its `{"type":"ping"}` (sent when
its link to the host goes silent, `HEARTBEAT_TIMEOUT_MS`: 5 s; the host
answers `pong`). Missed, the relay hands the room on (`takeOver`): to the
earliest peer the host had answered, as when a host leaves, else to that
peer, as the first one back to a paused room (the match from its kept
parts); every `host-left` then says `frozen`. A newcomer is in within about
6 s of its offer, a player already in within about 11 s of the freeze. The
heir waits for the players it lost with that host as for players away
(`Away::HostLost(frozen)`: "Wait for paused players", "Give up waiting
after", the AI stand-ins), not as for players who left. The relay closes the
old host's socket with 4000 'replaced': waking, its page leaves the match
(`wx_net_replaced`, `Game::Run`) and rejoins the room as a player by its seat,
its teams given back (`Seat`, `Away::Reseat`); the page log says
"relay: our room has another host now". A host alone in a match it started
alone hands the relay its match when the hold begins, so a friend who opens
the link meanwhile gets it. The page leaves its room on `pagehide` only
when it is unloaded, not when it goes to the back-forward cache.

**Desyncs.** Every page checks the turn master's random seed
(`ACTION_NETWORK_VERIFY_RANDOM_SYNC`). On the web a mismatch never stops the
game with a question: the host is right. A client that finds itself out of
step, or that the host tells so (`ACTION_NETWORK_RESYNC` with its player id,
when the host finds the mismatch in its frames), leaves the match and rejoins
it at once by its seat, running the host's history at catch-up speed
(`web::Resync`, `RunNetworkGame`'s migration). Its teams are waited for as a
frozen host's are (`Away::Resyncs`), and the others play on. The page shows a
quiet "Resynchronizing…" notice, not a dialog, until it is back. The host
tells a player once: not again while the player is gone, nor for its stale
frames within `RESYNC_QUIET_MS` (10 s); a page still joining or catching up
ignores mismatches and orders to resync (they are about its last link's
frames, still queued at the host), and its catch-up (`ACTION_GAME_JOINED`)
clears them at the host. A page that has to resync a fourth time in
a chain, each within two minutes of the last (`RESYNC_MAX`, `RESYNC_MS`: a
loop, however slow; "three in two minutes" missed a 40 s loop), gives up and leaves with "The game
went out of sync and could not recover.", telling its host first (its
teams then follow the table as a left player's, not waited for). Test builds (`WX_TEST_HOOKS`) take a
`test-desync` command that skews the page's seed.

**Restarting a match.** The host's pause menu has "Restart match" (after a
confirmation): a fresh game from the start for everyone, same room, players
and rules, through the ordinary next-round path rather than new machinery.
The host sends the frame-less `ACTION_GAME_RESTART` and every page ends its
match at once as a round over without results (`web::Restart`, `Game::Run`:
the network stays). Back in the lobby (`NetworkMenu::PrepareForNewGame`), the
teams that joined mid-match leave the list (`Join::Leave`: the lobby's are the
ones picked there; they were once counted twice). Each page then picks its
teams of the match again with their alliances (`WebTake`, one step each half
second, since a client's team comes when its host grants it). A client
validates once it hears its host is back in its lobby (`web::HostInLobby`);
what it sends earlier the host, still ending its match, would not take. The
host starts once every client has validated and the alliances differ
(`RestartReady`). After `RESTART_MS` (20 s) without that, the lobby is the
host's to start by hand. The next match is kept by the relay at its first
turn, replacing the old one's parts, which also makes a restart the way out
of a stale or broken room.

**Idle and abandoned rooms.** A public room nobody plays in any more should
not hold its name, nor clutter the list, for days. The relay keeps each
room's `lastActive` and what that makes it (`activity()`, `server/protocol.js`,
"Activity"; the thresholds `IDLE_MS`, `ABANDON_MS`, `STALE_MS` are there and
nowhere else):

![A room's life by its activity](net-rooms.svg)

(Generated by `node scripts/docs-room-diagram.mjs` from those constants, with
the game's own menu art; docs only, not in the bundle.)

* **Activity** is what a seated player does: the page sends
  `{"type":"active"}` on its player's input (pointer, key, wheel, controller;
  `active()` in `session.ts`, once a minute at most, `Module.netActive`,
  `web_socket.js`), which the relay keeps to itself; a peer joining and the
  host hosting the room count too. Pings, statuses and kept parts do not: an
  open tab, or a match the AI plays alone, would keep a room alive for ever.
  The relay cannot read the game data (peer to peer, sealed when kept), so
  the page has to say so.
* **Idle** after `IDLE_MS` (15 min) without activity: listed "Idle for N min",
  and every socket of the room open then gets `{"type":"idle", lastActive,
  abandonAt, now}` (by the relay's clock), once until the next activity. The page shows it over the game
  and the lobby (`AwayBanner.vue`: for how long, and when a public room may be
  taken; "I'm here"), and as an alert of its own kind ("The room is idle":
  the tab's title, and a system notification through the Notification API
  when the page is hidden and the player turned them on, `notify.ts`). There
  is no Web Push: a closed tab, or an app the phone stopped, hears nothing.
* **Abandoned** after `ABANDON_MS` (30 min), public rooms only: listed
  "Abandoned" with two actions for anyone. **Take over** hosts the room afresh
  under its name (`/host/<room>?takeover=1`, `NetworkSetup.takeover`,
  `Module.netTakeover`): the old room ends, and the taker starts a new match
  from its lobby as for any room it hosts, the old seats released (a room
  that nobody plays has nothing worth the restart path's care for its
  players). **Delete** removes it (`POST /close/<room>`). The relay checks and
  acts at once, so the first one wins: the second gets 409 (or 404), and the
  page says "Someone else took this room over or deleted it first."
* **Ending** a room this way sends every socket `{"type":"closed"}` and
  closes it with 4001 'room closed': the page goes back to the Online menu
  with "This room was closed: it was abandoned.", and a host does not host it
  again (`hostClosed`). On the Worker, its sockets are marked so their late
  close events touch nothing of the room that may have taken the name.
* **Password rooms** are never abandoned, so never offered to anyone. Their
  end is their host's leaving as before, or `STALE_MS` (24 h) without activity
  with their host still there (the same for public rooms, which are long
  abandoned by then). A paused room (no one online) keeps its `PAUSE_MS`
  (seven days), unless it is public and someone takes it over or deletes it
  once abandoned.

The Node relay checks rooms every `checkMs` (30 s; tests fake its clock,
`server/test/activity.test.js`); the Worker's Room sets its one alarm for the
earliest of its wait's end (`expiresAt`), its peers' answers due and its
activity's next step (`schedule`), and needs no timer. Older pages send no
activity, so their rooms read as idle once the relay has it: the page and the
relay ship together.

**Room list.** The host tells the relay its match's state, the only text
message on its socket (`{"type":"status", running, seats}`, `wx_net_room_status`
from `Away::Report` when it changes, again each time it hosts the room): a
running match is listed as "2 / 3 online, playing" (`players` connected of
its `seats`: players present or away, and those gone whose teams the AI
plays). On the Durable Object a status costs one request and one list update,
sent only on change. Joinable while a team slot is free once joining a
running match is built.

**Status.** Built: the precedence table (`Away::ai`, the players' own
choice, `GRACE_MS`), the AI runner and its succession (`Away::Runs`,
`Drives`, `Team::StandIn`), a stand-in turn finished before a return, left
players' teams kept for the AI (`Away::Keeps`, `Game::AbandonLeftTeams`),
kicked ones never (`Away::Kicked`). `scripts/web-net-smoke.mjs` pauses a
guest that chose a stand-in: after the grace, the host's AI plays its turn,
and back, it plays the next; the room list shows its match running. Also
checked by hand (a scratch script on the same helpers): a host hiding its
page with the room's option on, its guest's AI playing for it, then both
playing on in sync; a guest closing its tab, the host's AI playing its team
on; a guest closing its tab and coming back by its invite link to the same
game, caught up, its teams its own again and played in sync; a newcomer
opening the invite link of a running match, caught up, joining it with two
teams that share one averaged share (the same on every page), and playing
its turn in sync. Host continuation: the smoke's host closes its tab
mid-game, its heir plays on to the results (the AI playing the host's
teams); by hand (a scratch script), three players, the host closes its tab:
the heir plays on, the other guest rejoins it within seconds, caught up and
in sync, and the old host comes back by its seat to its teams. Paused
rooms, by hand (a scratch script): a guest leaves, then the host; the room is
listed with no one online; the guest comes back by its link and hosts the
match on, the old host comes back by its seat, both in sync.

## Computer opponent (`engine/src/ai/`)

The AI runs only on the machine that owns its team and acts through
`ActionHandler::NewAction` like a human, so it can never desync a network
game. It never draws from `RandomSync`: `AIMind` keeps its own xorshift
(seeded `0x5eed41` under `--unrandom`, else from `RandomLocal` once per
game), so particles and other render-side draws cannot change a decision.

* `ai_personality`: ten traits (aggression, caution, grudge,
  recklessness, showmanship, loyalty, pyromania, cowardice, drama, cunning)
  derived from a stable FNV-1a hash of the team and character ids (never
  `std::hash`), then nudged by the team's and character's `disposition`
  words in `team.xml` (`ai_manifest`, documented in
  `engine/data/team/README.md`; unknown words warn with a suggestion).
* `ai_memory`: who hurt whom, by how much and when. Grudges decay with
  turns; revenge targets the character, then the team, then the player
  responsible, scaled by the grudge trait.
* `ai_world` / `ai_engine` / `ai_ballistics`: a snapshot of the map
  (terrain probes, wind, fighters, crates, water) and a simplified,
  deterministic re-implementation of the engine's projectile, explosion,
  knockback, fall and drowning rules used to score candidate shots.
* `ai_planner`: a time-sliced search over the team's tools (ballistic,
  thrown, placed, melee, teleport, airstrike, anvil...), each candidate a
  `Plan` scored as damage dealt minus damage taken, weighted by grudges and
  by the traits' taste for each tool (`kToolStyles`; the strongest trait is
  the character's signature). Situational worth is one table
  (`kSceneWorth`): a scene sensed per fighter (adjacent, unseen, exposed,
  clustered, long line, boxed in) raises the tools it suits. Each tool is
  searched in the order of the character's taste and the match's boredom
  with it (`Novelty`: what everyone fired lately, fading), and the field's
  cost is the turn's, not the search's. The choice is the character's
  (`Personal`): among each tool's best plan within the skill's band of the
  best (no sure kill given up, no worse self-harm), a taste- and
  novelty-weighted pick whose temperature is the temper's, looser early in
  a match (less so for `strong`). A tool past 5% of the match's shots
  (counted from 20 virtual shots spread over the tools on offer) is kept
  for kills only, and only if no other tool makes them; a feeble blow
  gives way to a move or a dig, for at most two quiet turns in a row. Plans may span
  turns (teleport or jetpack to a vantage point, then strike). It never
  passes: without a blow it walks, escapes (tool), digs at a cover (a
  harmless shot near an enemy, any tool near enough, picked by taste and
  novelty), shoots speculatively or hops; a tool that never went off
  (refused by the engine, or its commands hung 20 s) is barred for the
  turn and gets one more think, and a turn nothing ended takes a last
  shot, another every 3 s while none goes off (`Fallback`, `Speculate`,
  `Show`, `AIBrain::Refuse`). Difficulty
  levels (`dumb`, `default`, `strong`) only change `Skills`: search budget,
  angle and refine counts, aim noise, choice band and lookahead. Temperament shows on
  screen: a wounded coward first walks out of the enemies' line of fire
  (or away from them), a reckless one charges its target, and range taste
  makes cowards prefer far targets and long-range tools, hotheads close
  ones and the bat or dynamite. Melee aims from the engine's hand position
  at the victim's hit box, and knocks fly that box with bounces and skids.
  Every move is scored on its simulated outcome: a plan that kills its own
  fighter is vetoed (the kamikaze aside), shots near the shooter get a
  safety margin, and stand/walk spots pay for barrels, mines, edges over
  the water and pits (`Peril`, `PathPeril`). Hiding is a search over walk
  and teleport spots scored by `Exposure` (lines of fire, distance, open
  sky) plus peril.
* Graves (`Graves`/`GraveSim`): one search over (setup, finisher) pairs.
  Setups are contact shots already scored that land by a victim's feet;
  the top few are simulated with their crater (`Overlay` holes; explosions
  dig before they push, as the engine) and valued now ("grave:undermine":
  the ground gives way) or by how much they improve next turn's best
  finisher over undug ground ("grave:pit"). Show-offs and tricksters like
  them more; gloaters announce them and the digger gloats when the victim
  dies within three turns. Barrels by an enemy are shot directly, and
  barrel and mine chains are followed.
* Flights step through a per-turn `DistanceField` (8 px cells, built in
  slices) when far from the ground and fall back to pixel tests near it.
  Each shot's predicted impact is logged against the engine's real
  explosion (`ai-calib:`).
* Closed loop: after each walk or flight the plan checks where the actor
  ended and where its victim is; off by a body's width (or the victim gone),
  it is made again from there with the same tool favoured (`ai-replan:`).
* `ai_gags`: 53 hand-authored gags (taunts, mourning, kamikaze, slapping a
  teammate who missed, batting into the water, crate snatching...), each a
  trigger predicate, a chance, a cooldown and personality weights. The
  `Director` spaces them (one gag per four turns game-wide, plus each
  gag's cooldown and cap per game). `WARMUX_AI_GAG=id,...` (native) forces gags for testing.
  `WARMUX_AI_TRACE=1` (native) logs each decision's traits, think time, the
  best plans (`ai-best:`) and each tool's best (`ai-tools:`).
* `ai_brain` / `ai_command`: turns a plan into timed commands (walk, aim,
  charge, fire) and says its barks through `ACTION_AI_SAY`, a frame-less
  action shown like chat, stored in replays and translated with gettext.

Thinking is budgeted in work units, not wall time: `kSlice` units per 20 ms
game step (the slowest slice is under 1 ms native), so the same seed always
gives the same decisions on any device. `engine/tests/ai_tests.cpp`
(native, `ai_tests`) covers personalities, memory, ballistics, planner
scenarios and every gag's trigger; `engine/scripts/ai-match.sh` plays a
headless AI-only match and, with `RUNS=2`, replays it at another speed and
compares the decisions.

## Budgets

* Every gate (build + test) finishes in under 5 minutes; incremental native
  build and web build each under 1 minute.
* 60 fps on a low-end phone at the default internal resolution.
* First playable load: `core` pack + one map, not the 229 MB data tree.
