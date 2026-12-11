// The 3D layer's generated parts made off the main thread (index.ts): the
// solid, its glb and its profile field cost a second or more on a big map.
import { make, type Job } from './generators'

self.onmessage = (e: MessageEvent<Job>) => {
  const made = make(e.data)
  ;(self as unknown as Worker).postMessage(made, [made.glb.buffer, made.field.data.buffer])
}
