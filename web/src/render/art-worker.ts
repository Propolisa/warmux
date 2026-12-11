// The world art's meshes read off the main thread (art.ts WorldArt): fetched,
// read (their pictures decoded) and flattened if asked; null if they cannot be.
import { load } from './art'

self.onmessage = async (e: MessageEvent<{ id: number; url: string; flat: boolean }>) => {
  const { id, url, flat } = e.data
  const mesh = await load(url, flat).catch(() => null)
  const buffers = mesh ? [mesh.vertices.buffer, mesh.indices.buffer, mesh.ramps.buffer, ...(mesh.pictures ? [mesh.pictures.pixels.buffer] : [])] : []
  ;(self as unknown as Worker).postMessage({ id, mesh }, buffers as ArrayBuffer[])
}
