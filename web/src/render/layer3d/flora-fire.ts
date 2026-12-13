// Fire and smoke where a blast scorched the plants (flora-mesh.ts): the
// game's own sprites (the flamethrower's flame, a smoke puff) on two shared
// particle systems of few particles: flames licking up from each spot a
// moment, then smoke trailing off, rising. A spot: a point of a plant (image
// pixels), how big. The particles are in the frame of an empty mesh made
// with the plants (under the scene script's root, as they are: image
// pixels), drawn with what is behind (babylon.ts). All local to the page.
import type { Scene } from '@babylonjs/core/scene.js'
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem.js'
import { Mesh } from '@babylonjs/core/Meshes/mesh.js'
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js'
import { Color4 } from '@babylonjs/core/Maths/math.color.js'
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import FLAME from '../../../art/vector/source/weapon/flamethrower/flame_bullet.png.svg?raw'
import SMOKE from '../../../art/vector/overrides/object/smoke2.png.svg?raw'

export type Flames = {
  /** Fire at (x, y, z) (image pixels), as big as `size` (1: a palm's trunk's), then smoke; from game time `t` (s). */
  light(x: number, y: number, z: number, size: number, t: number): void
  /** Each frame, at game time `t` (s). */
  update(t: number): void
  dispose(): void
}

/** Particles at most (flames, smoke); how long (s) a spot burns, then smokes; spots at once. */
const FLAMES = 48, SMOKES = 64, BURN = 1.4, SMOULDER = 3.5, SPOTS = 8
/** Particles a second from a spot of size 1. */
const RATE = 30

type Spot = { at: Vector3; size: number; from: number }

export function createFlames(scene: Scene): Flames {
  let spots: Spot[] = [], clock = 0, drawn = -1
  const frame = new Mesh('flora fire', scene)
  const system = (name: string, svg: string, capacity: number, life: [number, number], size: [number, number], rise: [number, number],
    colors: [Color4, Color4, Color4], lasts: number) => {
    const s = new ParticleSystem(`flora ${name}`, capacity, scene)
    s.particleTexture = sprite(scene, svg)
    Object.assign(s, { emitter: frame, isLocal: true })
    Object.assign(s, { minLifeTime: life[0], maxLifeTime: life[1], minSize: size[0], maxSize: size[1], minEmitPower: rise[0], maxEmitPower: rise[1],
      color1: colors[0], color2: colors[1], colorDead: colors[2], blendMode: ParticleSystem.BLENDMODE_STANDARD, emitRate: 0,
      minAngularSpeed: -2, maxAngularSpeed: 2, minInitialRotation: -0.4, maxInitialRotation: 0.4, gravity: new Vector3(0, -40, 0) })
    // (each particle from a spot still burning (smoking), at random, about it; up, as the image's y is down)
    s.startPositionFunction = (_m, at) => {
      const live = spots.filter((p) => clock - p.from < lasts), p = live[Math.floor(Math.random() * live.length)]
      if (!p) return at.set(0, -1e5, 0)
      at.set(p.at.x + (Math.random() - 0.5) * 16 * p.size, p.at.y - 4 * p.size * Math.random(), p.at.z)
    }
    s.startDirectionFunction = (_m, way) => { way.set((Math.random() - 0.5) * 0.4, -1, 0) }
    s.start()
    return { s, lasts, size }
  }
  const flames = system('flames', FLAME, FLAMES, [0.3, 0.7], [16, 34], [40, 100],
    [new Color4(1, 1, 1, 1), new Color4(1, 0.8, 0.6, 1), new Color4(1, 0.4, 0.1, 0)], BURN)
  const smoke = system('smoke', SMOKE, SMOKES, [1.2, 2.2], [20, 46], [25, 55],
    [new Color4(0.42, 0.4, 0.38, 0.9), new Color4(0.25, 0.23, 0.22, 0.85), new Color4(0.6, 0.6, 0.6, 0)], SMOULDER)
  return {
    light(x, y, z, size, t) {
      spots.push({ at: new Vector3(x, y, z), size, from: t })
      if (spots.length > SPOTS) spots.shift()
    },
    update(t) {
      // (stepped here, at game time, once a frame drawn: the scene's frame graph only draws them; times in seconds)
      if (scene.getFrameId() === drawn) return
      const dt = Math.max(0, t - clock)
      clock = t; drawn = scene.getFrameId()
      spots = spots.filter((p) => t - p.from < SMOULDER)
      const k = Vector3.TransformNormal(Vector3.Right(), frame.getWorldMatrix()).length() // (sizes: in the world's, not the frame's)
      for (const { s, lasts, size } of [flames, smoke]) {
        s.emitRate = spots.reduce((n, p) => n + (t - p.from < lasts ? RATE * p.size : 0), 0)
        Object.assign(s, { minSize: k * size[0], maxSize: k * size[1], updateSpeed: dt / (scene.getAnimationRatio() || 1) })
        s.animate()
      }
    },
    dispose() {
      for (const { s } of [flames, smoke]) s.dispose()
      frame.dispose()
    },
  }
}

/** An SVG drawn into a texture (64 pixels square, centred, its alpha kept), once the browser has it. */
function sprite(scene: Scene, svg: string): DynamicTexture {
  const texture = new DynamicTexture('flora sprite', 64, scene, false)
  texture.hasAlpha = true
  const image = new Image()
  image.onload = () => {
    const c = texture.getContext()
    c.clearRect(0, 0, 64, 64)
    const k = 64 / Math.max(image.width, image.height) || 1
    c.drawImage(image, 32 - (k * image.width) / 2, 32 - (k * image.height) / 2, k * image.width, k * image.height)
    texture.update(false)
  }
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  return texture
}
