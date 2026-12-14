// Fire and smoke where a blast scorched the plants (flora-mesh.ts), on two
// shared particle systems of few particles: the game's own flame (the
// flamethrower's) licking up from each spot a moment, then cartoon puffs
// (drawn here: overlapping circles, outlined in the map's ink, a highlight)
// rising, growing, and popping. A spot: a point of a plant (image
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

export type Flames = {
  /** Fire at (x, y, z) (image pixels), as big as `size` (1: a palm's trunk's), then smoke; from game time `t` (s). */
  light(x: number, y: number, z: number, size: number, t: number): void
  /** Each frame, at game time `t` (s). */
  update(t: number): void
  dispose(): void
}

/** Particles at most (flames, smoke); how long (s) a spot burns, then smokes; spots at once. */
const FLAMES = 48, SMOKES = 64, BURN = 1.4, SMOULDER = 3.5, SPOTS = 8

type Spot = { at: Vector3; size: number; from: number }

export function createFlames(scene: Scene): Flames {
  let spots: Spot[] = [], clock = 0, drawn = -1
  const frame = new Mesh('flora fire', scene)
  /** A system: its sprite, its particles' life (s), size (image pixels; times `grow` over their life), rise (pixels/s), colours over
   *  their life; emitting `rate` a second from a spot of size 1, for `lasts` (s). */
  const system = (name: string, texture: DynamicTexture, capacity: number, life: [number, number], size: [number, number],
    grow: [number, number][], rise: [number, number], colors: [number, Color4][], rate: number, lasts: number, spread: number) => {
    const s = new ParticleSystem(`flora ${name}`, capacity, scene)
    s.particleTexture = texture
    for (const [at, k] of grow) s.addSizeGradient(at, k * size[0], k * size[1])
    for (const [at, c] of colors) s.addColorGradient(at, c)
    Object.assign(s, { emitter: frame, isLocal: true })
    Object.assign(s, { minLifeTime: life[0], maxLifeTime: life[1], minEmitPower: rise[0], maxEmitPower: rise[1], blendMode: ParticleSystem.BLENDMODE_STANDARD, emitRate: 0,
      minAngularSpeed: -2, maxAngularSpeed: 2, minInitialRotation: -0.4, maxInitialRotation: 0.4, gravity: new Vector3(0, -40, 0) })
    // (each particle from a spot still burning (smoking), at random, about it; up, as the image's y is down)
    s.startPositionFunction = (_m, at) => {
      const live = spots.filter((p) => clock - p.from < lasts), p = live[Math.floor(Math.random() * live.length)]
      if (!p) return at.set(0, -1e5, 0)
      at.set(p.at.x + (Math.random() - 0.5) * 16 * p.size, p.at.y - 4 * p.size * Math.random(), p.at.z)
    }
    s.startDirectionFunction = (_m, way) => { way.set((Math.random() - 0.5) * spread, -1, 0) }
    s.start()
    return { s, rate, lasts, size, grow }
  }
  const flames = system('flames', svgSprite(scene, FLAME), FLAMES, [0.3, 0.7], [16, 34], [[0, 1], [1, 1]], [40, 100],
    [[0, new Color4(1, 1, 1, 1)], [0.5, new Color4(1, 0.8, 0.6, 1)], [1, new Color4(1, 0.4, 0.1, 0)]], 30, BURN, 0.4)
  // (puffs: few, small, swelling as they rise and drift apart, then gone at once)
  const smoke = system('smoke', puffSprite(scene), SMOKES, [1.4, 2.4], [34, 60], [[0, 0.4], [0.8, 1], [1, 1.12]], [25, 50],
    [[0, new Color4(0.85, 0.85, 0.85, 1)], [0.88, new Color4(1, 1, 1, 1)], [1, new Color4(1, 1, 1, 0)]], 7, SMOULDER, 1)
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
      for (const { s, rate, lasts, size, grow } of [flames, smoke]) {
        s.emitRate = spots.reduce((n, p) => n + (t - p.from < lasts ? rate * p.size : 0), 0)
        s.getSizeGradients()!.forEach((g, n) => Object.assign(g, { factor1: k * size[0] * grow[n][1], factor2: k * size[1] * grow[n][1] }))
        s.updateSpeed = dt / (scene.getAnimationRatio() || 1)
        s.animate()
      }
    },
    dispose() {
      for (const { s } of [flames, smoke]) s.dispose()
      frame.dispose()
    },
  }
}

/** A sprite's texture, transparent, SIZE pixels square: drawn by `draw` (into its 2D context), then sent. */
function sprite(scene: Scene, draw: (c: CanvasRenderingContext2D) => void): DynamicTexture {
  const texture = new DynamicTexture('flora sprite', SIZE, scene, false)
  texture.hasAlpha = true
  const c = texture.getContext() as CanvasRenderingContext2D
  c.clearRect(0, 0, SIZE, SIZE)
  draw(c)
  texture.update(false)
  return texture
}
const SIZE = 128

/** A cartoon puff: overlapping circles, filled flat light grey, outlined in ink (about the map's line at a puff's usual size), a
 *  lighter highlight up and left. */
function puffSprite(scene: Scene): DynamicTexture {
  const blobs = [[0.5, 0.58, 0.24], [0.29, 0.62, 0.16], [0.71, 0.63, 0.15], [0.41, 0.4, 0.18], [0.62, 0.42, 0.15]]
  /** The circles in `fill`, each scaled by `grow` plus `pad`, moved by (dx, dy) (shares of the sprite). */
  const circles = (c: CanvasRenderingContext2D, fill: string, grow: number, pad = 0, dx = 0, dy = 0) => {
    c.fillStyle = fill
    c.beginPath()
    for (const [x, y, r] of blobs) { const rr = (r * grow + pad) * SIZE; c.moveTo((x + dx) * SIZE + rr, (y + dy) * SIZE); c.arc((x + dx) * SIZE, (y + dy) * SIZE, rr, 0, 2 * Math.PI) }
    c.fill()
  }
  return sprite(scene, (c) => {
    circles(c, '#1b1712', 1, 0.045) // (the ink: the same circles, wider by the line, under)
    circles(c, '#c9c6c0', 1)
    circles(c, '#ecebe8', 0.55, 0, -0.06, -0.07)
  })
}

/** An SVG sprite (centred, its alpha kept), drawn once the browser has it. */
function svgSprite(scene: Scene, svg: string): DynamicTexture {
  const texture = sprite(scene, () => {})
  const image = new Image()
  image.onload = () => {
    const c = texture.getContext()
    const k = SIZE / Math.max(image.width, image.height) || 1
    c.drawImage(image, (SIZE - k * image.width) / 2, (SIZE - k * image.height) / 2, k * image.width, k * image.height)
    texture.update(false)
  }
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  return texture
}
