import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyRecords, cleanInfo, contactLink, flag, learn, listServers, remember, useAddress, useServer,
  type KnownServer, type RelaySettings,
} from './servers'

const K1 = 'B'.padEnd(87, 'a'), K2 = 'B'.padEnd(87, 'b'), K3 = 'B'.padEnd(87, 'c')
const DEFAULT = 'wss://default.example'
const T = 1_800_000_000
const choice = (over: Partial<RelaySettings> = {}): RelaySettings => ({ relay: '', relayAuto: true, relayKey: '', relayTs: 0, ...over })
const yes = async () => true, no = async () => false
afterEach(() => vi.unstubAllGlobals())

describe('info', () => {
  it('keeps known fields as capped plain text', () => {
    expect(cleanInfo({ name: ' Chris\u0007 server ', maintainer: 'x'.repeat(99), location: 'Bavaria, DE', country: 'DE', key: K1, relayData: true, evil: '<script>' }))
      .toEqual({ name: 'Chris server', maintainer: 'x'.repeat(60), location: 'Bavaria, DE', country: 'DE', key: K1, relayData: true })
    expect(cleanInfo({ country: 'Germany', key: 'short', relayData: 'yes', name: 42 })).toEqual({})
    expect(cleanInfo('nope')).toBeUndefined()
  })
  it('links a contact only as a web address or an email', () => {
    expect(contactLink('https://example.org/me')).toBe('https://example.org/me')
    expect(contactLink('me@example.org')).toBe('mailto:me@example.org')
    for (const bad of ['javascript:alert(1)', 'example.org', 'me@', 'https://x.example/"onmouseover=1', 'data:text/html,hi'])
      expect(contactLink(bad)).toBeUndefined()
    expect(cleanInfo({ contact: 'javascript:alert(1)' })).toEqual({})
  })
  it('draws flags', () => {
    expect(flag('DE')).toBe('🇩🇪')
    expect(flag()).toBe('')
  })
})

describe('servers seen before', () => {
  it('remembers once per address, newest first', () => {
    const list: KnownServer[] = []
    remember('wss://a.example', T, list)
    remember('wss://b.example', T, list)
    remember('wss://A.example/', T + 5, list)
    expect(list.map((k) => [k.address, k.ts])).toEqual([['wss://a.example', T + 5], ['wss://b.example', T]])
  })
  it('one entry per key: the same server at an older address merges in', () => {
    const list: KnownServer[] = []
    const old = remember('wss://old.example', T, list)
    learn(old, { name: 'Home', key: K1 }, list)
    const fresh = remember('wss://new.example', T + 60, list)
    learn(fresh, { name: 'Home', key: K1 }, list)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ address: 'wss://new.example', key: K1, ts: T + 60 })
  })
  it('a link chooses its server, then follows it by the key it tells', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ name: 'Home', key: K1, relayData: true })))
    const s = choice()
    const done = useAddress(s, 'wss://home.trycloudflare.com', DEFAULT)
    expect(s).toMatchObject({ relay: 'wss://home.trycloudflare.com', relayAuto: false, relayKey: '' }) // at once: an invite joins straight away
    await done
    expect(s.relayKey).toBe(K1)
  })
  it("a link to the default relay chooses the default, not Automatic", async () => {
    const s = choice({ relay: 'wss://x.example' })
    await useAddress(s, DEFAULT, DEFAULT)
    expect(s).toMatchObject({ relay: '', relayAuto: false, relayKey: '' })
  })
})

describe('applyRecords', () => {
  it('Automatic takes the newest public server that answers, and gives way to the default when none does', async () => {
    const s = choice()
    const records = [{ key: K1, relay: 'wss://new.example', ts: T + 60 }, { key: K2, relay: 'wss://older.example', ts: T }]
    await applyRecords(s, records, [K1, K2], async (r) => r.includes('older'), [])
    expect(s.relay).toBe('wss://older.example')
    await applyRecords(s, records, [K1, K2], yes, [])
    expect(s.relay).toBe('wss://new.example')
    await applyRecords(s, records, [K1, K2], no, [])
    expect(s.relay).toBe('')
  })
  it("Automatic takes only public servers' records, and keeps its relay when the indexes say nothing", async () => {
    const s = choice({ relay: 'wss://public.example' })
    await applyRecords(s, [{ key: K3, relay: 'wss://seen.example', ts: T + 99 }], [K1], yes, [])
    expect(s.relay).toBe('wss://public.example')
  })
  it('a followed server moves with its newer records only, when the new address answers', async () => {
    const s = choice({ relay: 'wss://a.example', relayAuto: false, relayKey: K3, relayTs: T })
    await applyRecords(s, [{ key: K3, relay: 'wss://older.example', ts: T - 10 }], [K1], yes, [])
    expect(s.relay).toBe('wss://a.example') // an older record (a link was newer)
    await applyRecords(s, [{ key: K3, relay: 'wss://b.example', ts: T + 10 }], [K1], no, [])
    expect(s.relay).toBe('wss://a.example') // doesn't answer (yet)
    await applyRecords(s, [{ key: K3, relay: 'wss://b.example', ts: T + 10 }], [K1], yes, [])
    expect(s).toMatchObject({ relay: 'wss://b.example', relayTs: T + 10 })
  })
  it('a fixed address or the default stays', async () => {
    const fixed = choice({ relay: 'wss://friend.example', relayAuto: false })
    const dflt = choice({ relayAuto: false })
    for (const s of [fixed, dflt]) await applyRecords(s, [{ key: K1, relay: 'wss://pub.example', ts: T }], [K1], yes, [])
    expect(fixed.relay).toBe('wss://friend.example')
    expect(dflt.relay).toBe('')
  })
  it('known servers move to their keys’ newer addresses', async () => {
    const list: KnownServer[] = [{ address: 'wss://old.example', key: K3, ts: T, seen: 0 }]
    await applyRecords(choice({ relayAuto: false }), [{ key: K3, relay: 'wss://new.example', ts: T + 1 }], [], yes, list)
    expect(list[0]).toMatchObject({ address: 'wss://new.example', ts: T + 1 })
  })
  it('leaves the choice alone when the player changes it meanwhile', async () => {
    const s = choice()
    await applyRecords(s, [{ key: K1, relay: 'wss://pub.example', ts: T }], [K1], async () => { s.relayAuto = false; s.relay = 'wss://typed.example'; return true }, [])
    expect(s.relay).toBe('wss://typed.example')
  })
})

describe('the list', () => {
  it('public servers (the default first), then those seen before that are not public', () => {
    const list: KnownServer[] = [
      { address: 'wss://pub-old.example', key: K1, ts: T, seen: 2 },
      { address: 'wss://friend.example', ts: T, seen: 1 },
    ]
    const { publicServers, seen } = listServers(DEFAULT, [{ key: K1, relay: 'wss://pub.example', ts: T + 5 }], list)
    expect(publicServers.map((s) => s.address)).toEqual([DEFAULT, 'wss://pub.example'])
    expect(seen.map((s) => s.address)).toEqual(['wss://friend.example'])
  })
  it('picking a server follows it by its key; the default relay is the default', () => {
    const s = choice()
    useServer(s, { address: 'wss://pub.example', key: K1, ts: T }, DEFAULT)
    expect(s).toMatchObject({ relay: 'wss://pub.example', relayAuto: false, relayKey: K1, relayTs: T })
    useServer(s, { address: DEFAULT }, DEFAULT)
    expect(s).toMatchObject({ relay: '', relayAuto: false, relayKey: '' })
  })
})
