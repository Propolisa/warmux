import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkPublishedRelay, mayReplace, parseIndex, parseRecord, readIndexes, verifyRecord, type RelayChoice } from './published-relay'

const GH = 'https://raw.example/relay.txt'
const NTFY = 'https://ntfy.example/topic/json?poll=1&since=all'
const ntfyLine = (message: string) => JSON.stringify({ id: 'x', event: 'message', topic: 'topic', message })

// Keys and records as the relay's installer makes them (warmux-relay-publish.mjs): ECDSA
// P-256 / SHA-256, raw r|s signatures (WebCrypto's own), raw public points, base64url.
const b64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
async function keyPair() {
  const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  return { privateKey, pub: b64url(await crypto.subtle.exportKey('raw', publicKey)) }
}
const record = async (key: CryptoKey, relay: string, ts: number) =>
  `${relay} ${ts} ${b64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`warmux-relay\n${relay}\n${ts}`)))}`
const ours = await keyPair(), theirs = await keyPair()
const KEYS = [ours.pub]
const T = 1_800_000_000

/** fetch answering each index with `bodies[url]` (missing: 404; null: network error). */
function serve(bodies: Record<string, string | null>) {
  vi.stubGlobal('fetch', vi.fn(async (url: URL | string) => {
    const u = new URL(String(url))
    expect(u.searchParams.get('_')).toBeTruthy() // past caches
    u.searchParams.delete('_')
    const body = bodies[u.href]
    if (body === null) throw new TypeError('network')
    return new Response(body ?? 'not found', { status: body === undefined ? 404 : 200 })
  }))
}
afterEach(() => vi.unstubAllGlobals())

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
  it('verifies only our key, over the exact address and time', async () => {
    const r = parseRecord(await record(ours.privateKey, 'wss://a.example', T))!
    expect(await verifyRecord(r, KEYS)).toBe(true)
    expect(await verifyRecord(parseRecord(await record(theirs.privateKey, 'wss://a.example', T))!, KEYS)).toBe(false)
    expect(await verifyRecord({ ...r, relay: 'wss://evil.example' }, KEYS)).toBe(false)
    expect(await verifyRecord({ ...r, ts: T + 1 }, KEYS)).toBe(false)
    expect(await verifyRecord(r, [])).toBe(false)
    expect(await verifyRecord(r, ['not-a-key', ours.pub])).toBe(true)
  })
})

describe('mayReplace', () => {
  it('replaces no choice, its own pick and free-tunnel addresses, not a typed relay or a fresh link', () => {
    expect(mayReplace({ relay: '', relayAuto: false }, false)).toBe(true)
    expect(mayReplace({ relay: 'wss://mine.example', relayAuto: true }, false)).toBe(true)
    expect(mayReplace({ relay: 'wss://old-name.trycloudflare.com', relayAuto: false }, false)).toBe(true)
    expect(mayReplace({ relay: 'wss://friend.example', relayAuto: false }, false)).toBe(false)
    expect(mayReplace({ relay: '', relayAuto: false }, true)).toBe(false)
  })
})

describe('indexes', () => {
  it("ignores strangers' records, newest valid first, from any index", async () => {
    serve({
      [GH]: await record(ours.privateKey, 'wss://old.example', T),
      [NTFY]: [ntfyLine(await record(ours.privateKey, 'wss://new.example', T + 60)), ntfyLine(await record(theirs.privateKey, 'wss://evil.example', T + 999)),
        ntfyLine(`wss://unsigned.example ${T + 999} ${'A'.repeat(86)}`)].join('\n'),
    })
    expect(await readIndexes([GH, NTFY], KEYS)).toEqual(['wss://new.example', 'wss://old.example'])
  })

  it('a replayed old record does not beat the current one; a failing index leaves the others', async () => {
    serve({ [GH]: null, [NTFY]: [ntfyLine(await record(ours.privateKey, 'wss://cur.example', T + 60)), ntfyLine(await record(ours.privateKey, 'wss://old.example', T))].join('\n') })
    expect(await readIndexes([GH, NTFY], KEYS)).toEqual(['wss://cur.example', 'wss://old.example'])
  })

  it('takes the newest published relay that answers', async () => {
    serve({ [GH]: await record(ours.privateKey, 'wss://stale.trycloudflare.com', T), [NTFY]: ntfyLine(await record(ours.privateKey, 'wss://fresh.trycloudflare.com', T + 60)) })
    const s: RelayChoice = { relay: '', relayAuto: false }
    await checkPublishedRelay(s, false, [GH, NTFY], async (r) => r.includes('stale'), KEYS)
    expect(s).toEqual({ relay: 'wss://stale.trycloudflare.com', relayAuto: true }) // the newer one doesn't answer
    await checkPublishedRelay(s, false, [GH, NTFY], async () => true, KEYS)
    expect(s.relay).toBe('wss://fresh.trycloudflare.com')
  })

  it("never takes a stranger's relay", async () => {
    serve({ [NTFY]: ntfyLine(await record(theirs.privateKey, 'wss://evil.example', T)) })
    const s: RelayChoice = { relay: '', relayAuto: false }
    await checkPublishedRelay(s, false, [NTFY], async () => true, KEYS)
    expect(s).toEqual({ relay: '', relayAuto: false })
  })

  it('probes each relay with nothing but its address (no timeout of 0 from map)', async () => {
    serve({ [GH]: await record(ours.privateKey, 'wss://a.example', T) })
    const probe = vi.fn(async (..._: unknown[]) => true)
    await checkPublishedRelay({ relay: '', relayAuto: false }, false, [GH], probe, KEYS)
    expect(probe).toHaveBeenCalledWith('wss://a.example')
    expect(probe.mock.calls[0]).toHaveLength(1)
  })

  it('follows a new address, and gives way to the default when none answers', async () => {
    const s: RelayChoice = { relay: 'wss://old.trycloudflare.com', relayAuto: true }
    serve({ [NTFY]: ntfyLine(await record(ours.privateKey, 'wss://new.trycloudflare.com', T)) })
    await checkPublishedRelay(s, false, [GH, NTFY], async () => true, KEYS)
    expect(s.relay).toBe('wss://new.trycloudflare.com')
    await checkPublishedRelay(s, false, [GH, NTFY], async () => false, KEYS)
    expect(s).toEqual({ relay: '', relayAuto: false })
  })

  it("keeps a typed relay, a fresh link's, and everything when no index answers or no key is trusted", async () => {
    serve({ [GH]: await record(ours.privateKey, 'wss://published.example', T) })
    const typed: RelayChoice = { relay: 'wss://friend.example', relayAuto: false }
    await checkPublishedRelay(typed, false, [GH], async () => true, KEYS)
    expect(typed.relay).toBe('wss://friend.example')
    const linked: RelayChoice = { relay: 'wss://x.trycloudflare.com', relayAuto: false }
    await checkPublishedRelay(linked, true, [GH], async () => true, KEYS)
    expect(linked.relay).toBe('wss://x.trycloudflare.com')
    const untrusting: RelayChoice = { relay: '', relayAuto: false }
    await checkPublishedRelay(untrusting, false, [GH], async () => true, [])
    expect(untrusting.relay).toBe('')
    serve({})
    const auto: RelayChoice = { relay: 'wss://published.example', relayAuto: true }
    await checkPublishedRelay(auto, false, [GH, NTFY], async () => false, KEYS)
    expect(auto.relay).toBe('wss://published.example') // offline: no word from the indexes
  })

  it('leaves the relay alone when the player changes it meanwhile', async () => {
    serve({ [GH]: await record(ours.privateKey, 'wss://published.example', T) })
    const s: RelayChoice = { relay: '', relayAuto: false }
    await checkPublishedRelay(s, false, [GH], async () => { s.relay = 'wss://typed.example'; return true }, KEYS)
    expect(s).toEqual({ relay: 'wss://typed.example', relayAuto: false })
  })
})
