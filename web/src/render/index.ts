// The world on the GPU (docs/ARCHITECTURE.md "World renderer"): a canvas over
// the engine's, drawing each frame the engine records (Module.onScene, see
// engine/src/web/scene.h) instead of the engine drawing it in software.
// Loaded lazily, only when it is used.
import { createBabylon } from './babylon'
import { EFFECTS } from './layers'
import type { Backend } from './backend'
import { GroundMemory, WorldScene, type SceneList } from './scene'
import { WorldArt } from './art'
import type { Layer3dModule } from './layer3d'

/** What the renderer needs of the engine's Module (and for the map's 3D parts, its files: layer3d/). */
export type SceneModule = {
  canvas: HTMLCanvasElement; onScene?: (list: SceneList | null) => void; sceneEpoch?: number
  sceneStats?: WorldScene['stats'] // the last frame's quads and draws
} & Partial<Layer3dModule>

// The art loaded stays for the next renderer (Quality or Remastered toggled).
const arts = new Map<string, WorldArt>()
const artAt = (base: URL) => arts.get(base.href) ?? arts.set(base.href, new WorldArt(base)).get(base.href)!
// So does what it knows of the ground (a new one is sent the ground as it is now).
const ground = new GroundMemory()

/**
 * Renders the engine's world until the returned function detaches it (the
 * engine draws in software again), as a Babylon scene (babylon.ts): with
 * WebGL2, or with `api` 'webgpu' WebGPU, WebGL2 where it has none or loses its
 * device. Fails without either. `art`: where the vector art is
 * (web/public/hd/world), else the original images are drawn. ?debug=depth
 * (each layer tinted by its depth) or ?debug=glow (a glow layer) show the
 * scene's effects. The function returned says whether the renderer takes 3D
 * layers (`supports3dLayers`).
 */
export async function attachWorldRenderer(module: SceneModule, { antialias = false, art = null as URL | null, api = 'webgl2' as 'webgpu' | 'webgl2' } = {}): Promise<(() => void) & { supports3dLayers: boolean }> {
  const debug = new URLSearchParams(location.search).get('debug') ?? ''
  const create = async (webgpu: boolean) => {
    const canvas = Object.assign(document.createElement('canvas'), { className: 'wx-world' }) // one kind of context each
    const backend = await createBabylon(canvas, { antialias, webgpu, debug, module: module.FS ? (module as Layer3dModule) : null })
    return backend && { canvas, backend }
  }
  const made = (api === 'webgpu' && (await create(true))) || (await create(false))
  if (!made) throw new Error('no WebGL2')
  let detach: (() => void) | null = null
  // A new WebGL2 renderer in place of one whose device is lost (WebGPU) or
  // whose context came back from a loss (phones drop them in the background).
  const restart = async (made: Awaited<ReturnType<typeof create>>) => {
    detach?.()
    detach = made ? attach(module, made.canvas, made.backend, art, debug) : () => {}
    if (!made) return
    let done = false // whichever comes first; detached, its context is released
    const again = async () => { if (!done && detach) { done = true; restart(await create(false)) } }
    made.canvas.addEventListener('webglcontextlost', (e) => e.preventDefault()) // else it never comes back
    made.canvas.addEventListener('webglcontextrestored', again)
    made.backend.lost.then(again)
  }
  await restart(made)
  // supports3dLayers: its scene can take 3D layers (meshes at depth among the 2D ones)
  return Object.assign(() => { detach?.(); detach = null }, { supports3dLayers: true })
}

function attach(module: SceneModule, canvas: HTMLCanvasElement, backend: Backend, art: URL | null, debug: string): () => void {
  const under = module.canvas
  const scene = new WorldScene(backend, art && artAt(art), ground, EFFECTS[debug] ?? null)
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
