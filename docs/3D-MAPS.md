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

**Nothing in front of the plane** (z < 0 in its frame): what is there would
hide the fighters. A script's meshes are drawn with the ground, behind every
sprite, whatever their depth; in development the renderer warns of a mesh
reaching in front of the plane. Moves in a script (sway, falls) keep z.

## The context

| | |
|---|---|
| `ctx.scene` | the Babylon scene; what is made in `createScene` or in an event's handler is the script's (placed with the plane, drawn, disposed with it) |
| `ctx.map` | `name`; `width`, `height` (the ground image's pixels); `seed` (the same on every page); `readFile(file)` (the map's files); `elements` (its merged images, decoded RGBA: sample their colours); `surface` (a generated solid's: inset, depth, `solid(x, y, z)`; null without one); `digs.at(x, y)` (how far outside the nearest hole, < 0: dug) |
| `ctx.quality` | `'medium'` or `'high'`: draw less on `'medium'` (phones) |
| `ctx.rng(...keys)` | a random stream (a function returning [0, 1)) from the map's seed and the keys |
| `ctx.time` | the game's time, seconds |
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
| `frame` `(time, dt)` | each frame drawn, the game's time and the time since the last (seconds) |

**Replays.** A script is made again whenever the renderer is (a lost GPU
context, the Quality changed, a snapshot opened): the digs and merged images
made before are sent again first, with `replay: true`. Apply their outcome
at once, without motion, so the scene is as it was.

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
