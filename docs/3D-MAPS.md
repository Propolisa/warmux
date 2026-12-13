# Authoring 3D maps: scene scripts

A 3D map is a 2D map first. The engine plays on its 2D ground: the
collision mask is the only gameplay truth, the same on every peer. What a
renderer with 3D layers adds is decoration (docs/ARCHITECTURE.md "3D
layers"):

- **parts** (`<parts>` in the map's `config.xml`): glb models, or a
  generator's solid lifted from the 2D ground, drawn in place of a layer's
  pixels;
- **a scene script** (`<scene>`): Babylon.js content of the map's own, made
  by a committed JavaScript module, which hears the game's events. Island 3D's
  palms and grass are one (`web/maps/island/scene.js`).

Other renderers, and the Low Quality (software), draw the map flat, without
either.

## A scene script

1. Write `web/maps/<name>/scene.js`, plain JavaScript (JSDoc for types; no
   build step of your own: the web build bundles it).
2. List it in `web/maps/index.ts`: `<name>: () => import('./<name>/scene.js')`.
3. Name it in the map's `config.xml`: `<scene><name></scene>` (several maps
   may share one).

A minimal script, a crate sitting on the ground 300 px from the left, 40 px
behind the play plane:

```js
// @ts-check
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js'
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js'

/** @param {import('../../src/render/layer3d/script').SceneContext} ctx */
export function createScene(ctx) {
  // The play plane. Its frame is the ground image's pixels: x right, y down, z away from the viewer.
  const plane = new TransformNode('levelPlane', ctx.scene)
  const crate = MeshBuilder.CreateBox('crate', { size: 30 }, ctx.scene)
  crate.parent = plane
  crate.position.set(300, ctx.map.height - 15, 40 + 15) // (its front face 40 px behind the plane)
  ctx.on('explosion', ({ x, y, radius, replay }) => {
    if (!replay && Math.hypot(x - 300, y - crate.position.y) < radius + 40) crate.rotation.z += 0.3 * (ctx.rng('crate', x, y)() - 0.5)
  })
}
```

## The levelPlane

`createScene` must make a node (a mesh or a transform node) named
`levelPlane`. Its local frame is the play plane: one unit a pixel of the
ground's image, x right, y down, z away from the viewer, the plane at z = 0.
The renderer moves everything the script made so that this node lies exactly
on the game's play plane, at any zoom and pan. Put the node where it suits
your models (scaled, turned, moved), and the rest relative to it.

**In front of the plane** (z < 0 in its frame) only by exception, and
declared: `ctx.front(meshes)`. A script's meshes are drawn with the ground,
behind every sprite, whatever their depth; those put in front are then drawn
again over the sprites, at a quarter (x-ray: their nearest faces only), so a
fighter, an object, a projectile or the aim behind a foreground plant still
shows through it. `ctx.front(meshes, { xray: false })` is for relief in the
plane's own look (`ctx.map.skin()`): drawn with the ground only, the sprites
over it as over the plane, its holes cut as the plane's and also wherever it
is seen over one (so it never shows where the ground is dug away). Draw only
the relief that does not look as the plane does (a top in a shade of its own:
`skin(top)`, flat, cheap): every pixel of it is shaded again over the plane.
Keep what is in front low, below the skyline (the first ground pixel straight
above it), so the playable contour stays in
view: nearer, a mesh is drawn larger and pans faster (the parallax it is
there for), while input, aim and the parallax compensation still treat the
play plane as flat. In development the renderer warns of a mesh reaching in
front of the plane that was not declared. Moves in a script (sway, falls)
keep z.

```js
const skin = ctx.map.skin([0.9, 0.85, 0.74]) // the plane's sand, darker, its holes cut as the plane's
const mound = new Mesh('mound', ctx.scene)
// ... a mound's top: a height field, z < 0
mound.material = skin
ctx.front([mound], { xray: false })
const fern = MeshBuilder.CreatePlane('fern', { size: 60 }, ctx.scene) // rooted on the mound, below the skyline
fern.position.set(400, 1200, -80)
ctx.front([fern])
```

## The context

| | |
|---|---|
| `ctx.scene` | the Babylon scene; what is made in `createScene` or in an event's handler is the script's (placed with the plane, drawn, disposed with it) |
| `ctx.map` | `name`; `width`, `height` (the ground image's pixels); `seed` (the same on every page); `readFile(file)` (the map's files); `elements` (its merged images, decoded RGBA: sample their colours); `surface` (a generated solid's: inset, depth, `solid(x, y, z)`; null without one); `digs.at(x, y)` (how far outside the nearest hole, < 0: dug); `skin(top?, { pattern }?)` (a new material as the play plane's solid looks, holes cut through it as through the plane; `top`: all of it one colour, the pattern's base colour times that rgb: no pattern to shade, cheap; with `pattern`, its pattern and band kept, their colours times `top`) |
| `ctx.quality` | `'medium'` or `'high'`: draw less on `'medium'` (phones) |
| `ctx.rng(...keys)` | a random stream (a function returning [0, 1)) from the map's seed and the keys |
| `ctx.time` | the game's time, seconds |
| `ctx.front(meshes, { xray })` | puts meshes in front of the plane (above) |
| `ctx.physics()` | a promise of the script's physics world (below), or null if Havok cannot run |
| `ctx.on(event, handler)` | the events below |

Events (positions in the ground image's pixels):

| | |
|---|---|
| `start` | the script is made and the past events replayed |
| `dig` `{x, y, radius, replay}` | a hole dug in the ground |
| `explosion` `{x, y, radius, strength, replay}` | an explosion that dug a hole (`strength`: its radius) |
| `merged` `{x, y, width, height}` | an image merged into the ground (a tree, a chest the fighters stand on) |
| `turn` `(data)` | a new turn (the engine's turn event) |
| `wind` `(strength)` | the wind changed (−100 … 100) |
| `water` `(y)` | the water rose: its top as drawn (its waves' highest, image pixels); also once at the start if known. What it reaches should go (nothing grows under the sea) |
| `frame` `(time, dt)` | each frame drawn, the game's time and the time since the last (seconds) |

**Replays.** A script is made again whenever the renderer is (a lost GPU
context, the Quality changed, a snapshot opened): the digs and merged images
made before are sent again first, with `replay: true`. Apply their outcome
at once, without motion, so the scene is as it was.

## Physics

`ctx.physics()` resolves to a Havok world of the script's own
(`layer3d/physics.ts`), made on the first call. Havok's wasm starts loading
as the 3D map does, in parallel. Ask for it in `createScene` and return the
promise of what you make with it (colliders, say): the game's loading
waits for a promise `createScene` returns, so none of that is made as the
game plays. Its frame is the image's, in metres (`UNIT` = 100
pixels), y up; `world(x, y, z)` and `image(v)` convert points and
velocities, `placed(node, local, from, out)` gives the matrix that draws a
body's mesh (made at `from`, image pixels) where the body is now.

- A static wall fills all in front of the play plane (z < `WALL`, 2 px):
  nothing crosses it. A floor lies under the image.
- `terrain(x0, x1, z0, z1, top, step)` adds a static mesh patch of a solid's
  top (`top(x, z)`: its y, or null), replacing those it overlaps (keep them
  in aligned chunks: a dig then makes only its own again, cheap);
  `box(...)` a static box.
- `step(t, moving)` steps it to the game's time in 1/60 s steps; call it
  each frame, `moving` false when nothing moves (then it costs nothing).
- Bodies: Babylon's physics v2 (`PhysicsBody`, shapes, constraints) on
  nodes of `physics.scene`, never drawn: draw your meshes from them.

Keep it small (Island 3D's wrecks: at most 12 bodies, gone after resting)
and cosmetic: frame rates differ, so a body may not land the same on every
page. Low quality has no 3D layer, so no physics.

## Determinism

Every peer draws its own scene: nothing of it is sent, and it never touches
the game. It shows the same everywhere as long as it is a function of the
events and the seeds:

- randomness from `ctx.rng` only, never `Math.random`;
- time from `ctx.time` and `frame`'s arguments, never `Date` or
  `performance.now`; integrate motion in fixed steps;
- no reading of the page, the network or local storage.

An error thrown by a script is caught and logged; the script is dropped and
the game goes on without it.

## Performance

The world must stay smooth on low-end phones (the smoke test measures 1×,
4× and 6× CPU throttling):

- many copies of a thing: one mesh, thin instances (`thinInstanceSetBuffer`),
  a few draw calls in all;
- per-frame work in the vertex shader (sway, shakes as per-instance
  impulses), not in JavaScript loops over every instance;
- fewer instances on `ctx.quality === 'medium'`;
- flat, unlit materials (the house style: flat fills, toon bands, outlines;
  see `layer3d/flora-mesh.ts`), no shadows, no post-processing;
- bounded motion: few active at once, settling, then gone.
