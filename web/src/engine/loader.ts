// Downloads of the engine (warmux.wasm) and its data packs (<pack>.data),
// counted in real bytes against the sizes the build wrote to packs.json, so
// progress is exact even when the host compresses (Content-Length is then
// the compressed size). One download per file, shared by every caller; a
// stalled download is retried, and everyone watching is told.

import { t } from '../i18n'

export interface Pack { name: string; map?: string; music?: string; size: number }
export interface Manifest { packs: Pack[]; wasm: { size: number }; version: string }

// Engine files keep their names across builds, so their URLs carry the
// build's content hash: no cache (HTTP or service worker) serves a stale one.
let version = ''
export const engineUrl = (file: string) => new URL(`engine/${file}${version && `?v=${version}`}`, document.baseURI).href

const STALL_MS = 8000 // no byte for this long: retry
const RETRIES = 3

let manifest: Promise<Manifest | null> | undefined
/** packs.json, or null when no engine was built (development without wasm). */
export const getManifest = () => (manifest ??= fetch(engineUrl('packs.json'), { cache: 'no-cache' }).then(
  async (r): Promise<Manifest | null> => {
    if (!r.ok) return r.status === 404 ? null : Promise.reject(new Error(`packs.json: HTTP ${r.status}`))
    const m: Manifest = await r.json()
    version = m.version
    return m
  },
  () => null,
))

interface Download { loaded: number; total: number; stalled: boolean; data: Promise<ArrayBuffer> }
const downloads = new Map<string, Download>()
const watchers = new Set<() => void>()
const notify = () => watchers.forEach((w) => w())

/** Downloads `file` (of `size` bytes) once; later calls share the same download. */
export function download(file: string, size: number): Promise<ArrayBuffer> {
  const known = downloads.get(file)
  if (known) return known.data
  const d: Download = { loaded: 0, total: size, stalled: false, data: null! }
  downloads.set(file, d)
  d.data = fetchWithRetry(file, d).finally(notify)
  d.data.catch(() => downloads.delete(file)) // a later call starts over
  return d.data
}

async function fetchWithRetry(file: string, d: Download): Promise<ArrayBuffer> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchOnce(file, d)
    } catch (err) {
      if (attempt >= RETRIES) throw new Error(t('Could not download %s: %s', file, (err as Error).message))
      d.stalled = true
      notify()
    }
  }
}

async function fetchOnce(file: string, d: Download): Promise<ArrayBuffer> {
  const abort = new AbortController()
  let timer = setTimeout(() => abort.abort(), STALL_MS)
  const res = await fetch(engineUrl(file), { signal: abort.signal })
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
  const out = new Uint8Array(d.total)
  let at = 0
  const reader = res.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    clearTimeout(timer)
    timer = setTimeout(() => abort.abort(), STALL_MS)
    if (at + value.length > out.length) throw new Error('larger than packs.json says (stale cache?)')
    out.set(value, at)
    at += value.length
    Object.assign(d, { loaded: at, stalled: false })
    notify()
  }
  clearTimeout(timer)
  if (at !== d.total) throw new Error(t('got %s of %s bytes', at, d.total))
  return out.buffer
}

/** Compiles `file` (WebAssembly, of `size` bytes) while it downloads
 *  (instantiateStreaming), counting its bytes like download(); falls back to a
 *  whole download when streaming is unavailable or fails. */
export async function instantiate(file: string, size: number, imports: WebAssembly.Imports) {
  try {
    const res = await fetch(engineUrl(file))
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    const d: Download = { loaded: 0, total: size, stalled: false, data: new Promise(() => {}) }
    downloads.set(file, d)
    const counted = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) { d.loaded = Math.min(size, d.loaded + chunk.length); notify(); out.enqueue(chunk) },
    }))
    return await WebAssembly.instantiateStreaming(new Response(counted, { headers: { 'Content-Type': 'application/wasm' } }), imports)
  } catch (err) {
    console.warn('[warmux] streaming compile failed, downloading whole:', err)
    downloads.delete(file)
    return WebAssembly.instantiate(await download(file, size), imports)
  }
}

/** Calls `report(loaded, total, stalled)` whenever the given files progress; returns the unsubscribe. */
export function watch(files: [file: string, size: number][], report: (loaded: number, total: number, stalled: boolean) => void) {
  const update = () => {
    let loaded = 0, total = 0, stalled = false
    for (const [file, size] of files) {
      const d = downloads.get(file)
      total += size
      loaded += d ? d.loaded : 0
      stalled ||= !!d?.stalled
    }
    report(loaded, total, stalled)
  }
  watchers.add(update)
  update()
  return () => watchers.delete(update)
}
