import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseIndex, parseRecord, readRecords, signerOf } from './published-relay'

export const GH = 'https://raw.example/relay.txt'
export const NTFY = 'https://ntfy.example/topic/json?poll=1&since=all'
export const ntfyLine = (message: string) => JSON.stringify({ id: 'x', event: 'message', topic: 'topic', message })

// Keys and records as the relay's installer makes them (warmux-relay-publish.mjs): ECDSA
// P-256 / SHA-256, raw r|s signatures (WebCrypto's own), raw public points, base64url.
const b64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export async function keyPair() {
  const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  return { privateKey, pub: b64url(await crypto.subtle.exportKey('raw', publicKey)) }
}
export const record = async (key: CryptoKey, relay: string, ts: number) =>
  `${relay} ${ts} ${b64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`warmux-relay\n${relay}\n${ts}`)))}`

/** fetch answering each index with `bodies[url]` (missing: 404; null: network error). */
export function serve(bodies: Record<string, string | null>) {
  vi.stubGlobal('fetch', vi.fn(async (url: URL | string) => {
    const u = new URL(String(url))
    u.searchParams.delete('_')
    const body = bodies[u.href]
    if (body === null) throw new TypeError('network')
    return new Response(body ?? 'not found', { status: body === undefined ? 404 : 200 })
  }))
}
afterEach(() => vi.unstubAllGlobals())

const ours = await keyPair(), other = await keyPair(), stranger = await keyPair()
const T = 1_800_000_000

describe('records', () => {
  it('parses text files and every ntfy message', async () => {
    const r = await record(ours.privateKey, 'wss://a.trycloudflare.com', T)
    expect(parseRecord(r)).toMatchObject({ relay: 'wss://a.trycloudflare.com', ts: T })
    expect(parseIndex(`${r}\n`)).toHaveLength(1)
    expect(parseIndex(`${ntfyLine(r)}\n${ntfyLine('junk')}\n${ntfyLine(r)}\n{"event":"open"}`)).toHaveLength(2)
  })
  it('takes only wss:// addresses with a time and a signature', async () => {
    const sig = (await record(ours.privateKey, 'wss://x.example', T)).split(' ')[2]
    for (const bad of ['', 'wss://x.example', `wss://x.example ${T}`, `ws://lan:1 ${T} ${sig}`, `https://x.example ${T} ${sig}`,
      `javascript:alert(1) ${T} ${sig}`, `wss://x.example/"> ${T} ${sig}`, `wss://x.example ${T} ${sig} more`])
      expect(parseRecord(bad)).toBeUndefined()
  })
  it('names the signer among the keys, over the exact address and time', async () => {
    const r = parseRecord(await record(ours.privateKey, 'wss://a.example', T))!
    expect(await signerOf(r, [other.pub, ours.pub])).toBe(ours.pub)
    expect(await signerOf(r, [other.pub])).toBeUndefined()
    expect(await signerOf({ ...r, relay: 'wss://evil.example' }, [ours.pub])).toBeUndefined()
    expect(await signerOf({ ...r, ts: T + 1 }, [ours.pub])).toBeUndefined()
    expect(await signerOf(r, ['not-a-key', ours.pub])).toBe(ours.pub)
  })
})

describe('readRecords', () => {
  it("each key's newest valid address, newest first; strangers and replays don't count", async () => {
    serve({
      [GH]: [await record(ours.privateKey, 'wss://ours-old.example', T), await record(other.privateKey, 'wss://other.example', T + 30)].join('\n'),
      [NTFY]: [ntfyLine(await record(ours.privateKey, 'wss://ours-new.example', T + 60)),
        ntfyLine(await record(stranger.privateKey, 'wss://evil.example', T + 999)),
        ntfyLine(`wss://unsigned.example ${T + 999} ${'A'.repeat(86)}`)].join('\n'),
    })
    expect(await readRecords([GH, NTFY], [ours.pub, other.pub])).toEqual([
      { key: ours.pub, relay: 'wss://ours-new.example', ts: T + 60 },
      { key: other.pub, relay: 'wss://other.example', ts: T + 30 },
    ])
  })
  it('a failing index leaves the others; no keys or indexes: nothing', async () => {
    serve({ [GH]: null, [NTFY]: ntfyLine(await record(ours.privateKey, 'wss://a.example', T)) })
    expect(await readRecords([GH, NTFY], [ours.pub])).toEqual([{ key: ours.pub, relay: 'wss://a.example', ts: T }])
    expect(await readRecords([GH, NTFY], [])).toEqual([])
    expect(await readRecords([], [ours.pub])).toEqual([])
  })
})
