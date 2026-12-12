// The 3D parts' craters carved off the main thread (carve.ts): Manifold's
// wasm (CSG2's library) loaded from the build's own files, never a CDN. The
// digs sent while it works are carved together.
import Manifold from 'manifold-3d'
import wasm from 'manifold-3d/manifold.wasm?url'
import { InitializeCSG2Async } from '@babylonjs/core/Meshes/csg2.js'
import { Carved, type Dig, type Geometry } from './carve'

/** To the worker: a part to carve (its mesh, in the parts' pixels), or digs. */
export type CarveRequest = { part: number; geometry: Geometry } | { digs: Dig[] }
/** From it: the chunks changed (each part's, of its `count`), and the digs now carved in all. */
export type CarveReply = { parts: { part: number; count: number; chunks: { index: number; geometry: Geometry }[] }[]; digs: Dig[] }

const parts = new Map<number, Carved>(), digs: Dig[] = [], pending: Dig[] = []
let queue: Promise<void> = (async () => {
  const module = await Manifold({ locateFile: () => wasm })
  module.setup()
  await InitializeCSG2Async({ manifoldInstance: module.Manifold, manifoldMeshInstance: module.Mesh })
})()

self.onmessage = (e: MessageEvent<CarveRequest>) => {
  const request = e.data
  if ('digs' in request) {
    if (!pending.length) queue = queue.then(carve)
    pending.push(...request.digs)
  } else queue = queue.then(() => {
    const part = new Carved(request.geometry)
    parts.set(request.part, part)
    part.carve(digs)
    reply([[request.part, part, part.chunks.map((_, i) => i)]], digs)
  })
  queue = queue.catch((err) => console.warn('[warmux] 3D craters:', err))
}

function carve() {
  const batch = pending.splice(0)
  digs.push(...batch)
  reply([...parts].map(([id, part]) => [id, part, part.carve(batch)]), batch)
}

function reply(changed: [number, Carved, number[]][], carved: Dig[]) {
  const message: CarveReply = {
    parts: changed.map(([part, carved, chunks]) => ({ part, count: carved.chunks.length, chunks: chunks.map((index) => ({ index, geometry: carved.geometry(index) })) })),
    digs: carved,
  }
  postMessage(message, { transfer: message.parts.flatMap((p) => p.chunks.flatMap(({ geometry: g }) => [g.positions.buffer, g.normals.buffer, g.uvs.buffer, g.uvs2.buffer, g.indices.buffer])) })
}
