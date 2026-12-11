// The world on the GPU (docs/ARCHITECTURE.md "World renderer"): a canvas over
// the engine's, drawing each frame the engine records (Module.onScene, see
// engine/src/web/scene.h) instead of the engine drawing it in software.
// Loaded lazily, only when it is used.
import { createWebGL } from './webgl'
import { WorldScene, type SceneList } from './scene'

/** What the renderer needs of the engine's Module. */
export type SceneModule = {
  canvas: HTMLCanvasElement; onScene?: (list: SceneList | null) => void; sceneEpoch?: number
  sceneStats?: WorldScene['stats'] // the last frame's quads and draws
}

/**
 * Renders the engine's world until the returned function detaches it (the
 * engine draws in software again). Null without WebGL2.
 */
export function attachWorldRenderer(module: SceneModule, { antialias = false } = {}): (() => void) | null {
  const under = module.canvas, canvas = document.createElement('canvas')
  canvas.className = 'wx-world'
  const backend = createWebGL(canvas, antialias)
  if (!backend) return null
  const scene = new WorldScene(backend)
  module.sceneStats = scene.stats
  // Exactly over the engine's canvas (which keeps the input), as large in device pixels
  Object.assign(canvas.style, { position: 'fixed', pointerEvents: 'none', visibility: 'hidden', zIndex: getComputedStyle(under).zIndex })
  under.after(canvas)
  const fit = () => {
    const r = under.getBoundingClientRect()
    Object.assign(canvas.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` })
  }
  const watch = new ResizeObserver(fit)
  watch.observe(under)
  fit()

  module.sceneEpoch = (module.sceneEpoch ?? 0) + 1 // the engine sends everything again
  module.onScene = (list) => {
    canvas.style.visibility = list ? 'visible' : 'hidden'
    if (!list) return
    if (canvas.width !== under.width || canvas.height !== under.height) Object.assign(canvas, { width: under.width, height: under.height })
    const frame = new Int32Array(list.heap.buffer, list.list + 4, 2) // the FRAME record's size, first
    scene.render(list, Math.max(1, Math.floor(Math.min(canvas.width / frame[0], canvas.height / frame[1]))))
  }
  return () => {
    delete module.onScene
    watch.disconnect()
    scene.dispose()
    canvas.remove()
  }
}
