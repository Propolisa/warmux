// @ts-check
// Island 3D's scene script (docs/3D-MAPS.md): palms and grass on the
// generated solid's crests, behind the play plane, in the map's own palm's
// colours (layer3d/flora.ts, flora-mesh.ts). Blasts shake them, flatten the
// grass, break palms (their tops fall); what is dug from under them goes.
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js'
import { FLORA } from '../../src/render/layer3d/flora'
import { createFlora, floraPalette } from '../../src/render/layer3d/flora-mesh'

/** @param {import('../../src/render/layer3d/script').SceneContext} ctx */
export function createScene(ctx) {
  // The play plane: the scene's frame is the ground image's pixels, as is.
  new TransformNode('levelPlane', ctx.scene)
  const { surface, seed, digs, elements } = ctx.map
  if (!surface || !FLORA.island) return
  const flora = createFlora(ctx.scene, surface, FLORA.island, seed, ctx.quality === 'high' ? 1 : 0.5, floraPalette(elements), digs)
  ctx.on('merged', ({ x, y, width, height }) => flora.avoid([x, y, width, height]))
  ctx.on('dig', ({ x, y, radius, replay }) => flora.dig(x, y, radius, !replay))
  ctx.on('wind', (strength) => flora.wind(strength))
  ctx.on('frame', (time) => flora.update(time))
}
