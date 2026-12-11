// The world on the GPU (docs/ARCHITECTURE.md "World renderer"): a canvas over
// the engine's, drawing each frame the engine records (Module.onScene, see
// engine/src/web/scene.h) instead of the engine drawing it in software.
// Loaded lazily, only when it is used.
import { createWebGL } from './webgl'
import { createWebGPU } from './webgpu'
import type { Backend } from './backend'
import { GroundMemory, WorldScene, type SceneList } from './scene'
import { WorldArt } from './art'

/** What the renderer needs of the engine's Module. */
export type SceneModule = {
  canvas: HTMLCanvasElement; onScene?: (list: SceneList | null) => void; sceneEpoch?: number
  sceneStats?: WorldScene['stats'] // the last frame's quads and draws
}

// The art loaded stays for the next renderer (Quality or Remastered toggled).
const arts = new Map<string, WorldArt>()
const artAt = (base: URL) => arts.get(base.href) ?? arts.set(base.href, new WorldArt(base)).get(base.href)!
// So does what it knows of the ground (a new one is sent the ground as it is now).
const ground = new GroundMemory()

/**
 * Renders the engine's world until the returned function detaches it (the
 * engine draws in software again): with WebGL2, or with `api` 'webgpu' WebGPU
 * (webgpu.ts, not yet the default), WebGL2 where it has none or loses its
 * device. Fails without either. `art`: where the vector art is
 * (web/public/hd/world), else the original images are drawn.
 */
export async function attachWorldRenderer(module: SceneModule, { antialias = false, art = null as URL | null, api = 'webgl2' as 'webgpu' | 'webgl2' } = {}): Promise<() => void> {
  const create = () => Object.assign(document.createElement('canvas'), { className: 'wx-world' })
  const gpu = api === 'webgpu' ? await createWebGPU(create(), antialias) : null
  const webgl = () => createWebGL(create(), antialias) // a fresh canvas: one kind of context each
  const backend = gpu ?? webgl()
  if (!backend) throw new Error('no WebGL2')
  let detach = () => {}
  // A new WebGL2 renderer in place of the one whose device is lost (WebGPU)
  // or whose context came back from a loss (phones drop them in the background).
  const restart = (backend = webgl()) => {
    detach()
    detach = backend ? attach(module, backend, art) : () => {}
    backend?.canvas.addEventListener('webglcontextlost', (e) => e.preventDefault()) // else it never comes back
    backend?.canvas.addEventListener('webglcontextrestored', () => restart(), { once: true })
  }
  restart(backend)
  gpu?.lost.then(() => restart())
  return () => detach()
}

function attach(module: SceneModule, backend: Backend, art: URL | null): () => void {
  const under = module.canvas, canvas = backend.canvas
  const scene = new WorldScene(backend, art && artAt(art), ground)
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
