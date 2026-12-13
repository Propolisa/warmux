// @ts-check
// Island 3D's scene script (docs/3D-MAPS.md): palms and grass on the
// generated solid's crests, behind the play plane, and in front of it a
// ledge out of the relief below the skyline with grass and bushes on it, in
// the map's own palm's colours (layer3d/flora.ts, flora-mesh.ts, skirt.ts).
// Blasts shake them, flatten the grass, break palms (their tops fall apart
// in the script's physics: trunk segments tumbling, soft fronds); what
// is dug from under them goes, and the ledge is cut as the plane is; what the
// water reaches goes.
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js'
import { Mesh } from '@babylonjs/core/Meshes/mesh.js'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js'
import { FLORA } from '../../src/render/layer3d/flora'
import { createFlora, floraPalette } from '../../src/render/layer3d/flora-mesh'
import { Skirt } from '../../src/render/layer3d/skirt'

/** @param {import('../../src/render/layer3d/script').SceneContext} ctx */
export function createScene(ctx) {
  // The play plane: the scene's frame is the ground image's pixels, as is.
  new TransformNode('levelPlane', ctx.scene)
  const { surface, seed, digs, elements } = ctx.map
  const look = FLORA.island
  if (!surface || !look) return
  const density = ctx.quality === 'high' ? 1 : 0.5, colors = floraPalette(elements)
  const layers = [createFlora(ctx.scene, surface, look, seed, density, colors, digs)]
  // In front: the skirt (a ledge, mounds running down into the sea), in the plane's own look (its pattern, its holes cut
  // alike) in a darker, warmer sand (a surface of its own, nearer), and what grows on it, each plant's soft shadow under it.
  const skin = ctx.map.skin([0.9, 0.85, 0.74], { pattern: true })
  if (look.front && skin) {
    const skirt = new Skirt(surface, look.front, seed, density)
    const ledge = new Mesh('skirt', ctx.scene)
    const { positions, normals, uvs2, indices } = skirt.geometry()
    Object.assign(new VertexData(), { positions, normals, uvs2, indices }).applyToMesh(ledge, false)
    ledge.material = skin
    const front = createFlora(ctx.scene, surface, look, seed, density, colors, digs, skirt)
    ctx.front(front.shadows ? [ledge, front.shadows] : [ledge], { xray: false }) // (the plane's look: the sprites over it)
    ctx.front(front.meshes)
    layers.push(front)
  }
  ctx.on('merged', ({ x, y, width, height }) => layers.forEach((l) => l.avoid([x, y, width, height])))
  ctx.on('dig', ({ x, y, radius, replay }) => layers.forEach((l) => l.dig(x, y, radius, !replay)))
  ctx.on('wind', (strength) => layers.forEach((l) => l.wind(strength)))
  ctx.on('water', (y) => layers.forEach((l) => l.water(y)))
  ctx.on('frame', (time) => layers.forEach((l) => l.update(time)))
  // Palms fall apart in the script's physics: segments and soft fronds. Its world is made as the map loads (waited for).
  const physics = ctx.physics()
  return Promise.all(layers.map((l) => l.usePhysics(physics))).then(() => {})
}
