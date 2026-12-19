// The servers (relays) a player can pick on the Online screen, and which one is in use.
//
// * Public servers: the build's default relay, and each server whose published
//   address (published-relay.ts) is signed by a key in TRUSTED_KEYS.
// * Seen before: servers this page reached by an invite link, a QR code
//   (?server=) or a typed address, remembered here ("warmux.servers"). A server
//   that tells its key (GET /info, scripts/install-relay.sh) is followed by it:
//   its own signed records move it when its address changes (that key counts
//   for that server alone, never for picking one).
//
// The choice (in the settings): `relayAuto`, the newest public server that
// answers, else the default relay; or `relayKey`, a server followed by its key
// (`relayTs`: when its address in use was published or chosen, so an older record
// never moves it back); or else a fixed address (`relay`, '' for the default).
// Pages read the indexes at start, every minute, and when they come back into
// view or online.

import { reactive, ref } from 'vue'
import { pingRelay, readRecords, RELAY_INDEXES, TRUSTED_KEYS, type PublishedRelay } from './published-relay'

/** What a relay tells about itself (GET /info; server/protocol.js, infoFrom). */
export interface ServerInfo {
  name?: string; maintainer?: string; contact?: string; location?: string; country?: string; key?: string
  /** Whether it carries game data itself, for players without WebRTC (the Node relay). */
  relayData?: boolean
}
/** A server seen before: its address now (`ts`: when that was published or seen). */
export interface KnownServer { address: string; key?: string; ts: number; info?: ServerInfo; seen: number }
export interface RelaySettings { relay: string; relayAuto: boolean; relayKey: string; relayTs: number }

const now = () => Math.floor(Date.now() / 1000)
const sameAddress = (a: string, b: string) => a.replace(/\/$/, '').toLowerCase() === b.replace(/\/$/, '').toLowerCase()

// ---- what relays tell about themselves ---------------------------------------------------
const CAPS: Record<string, number> = { name: 60, maintainer: 60, contact: 120, location: 60 }
/** `raw` (GET /info) as a ServerInfo: known fields only, plain text, capped; a contact
 *  only as a web address or an email. */
export function cleanInfo(raw: unknown): ServerInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>, info: ServerInfo = {}
  for (const [field, max] of Object.entries(CAPS)) {
    const v = typeof r[field] === 'string' ? (r[field] as string).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : ''
    if (v) (info as Record<string, string>)[field] = v
  }
  if (info.contact && !contactLink(info.contact)) delete info.contact
  if (typeof r.country === 'string' && /^[A-Z]{2}$/.test(r.country)) info.country = r.country
  if (typeof r.key === 'string' && /^[\w-]{80,100}$/.test(r.key)) info.key = r.key
  if (typeof r.relayData === 'boolean') info.relayData = r.relayData
  return info
}
/** A contact as a link: an http(s) address as is, an email as mailto:. */
export function contactLink(contact: string): string | undefined {
  if (/^https?:\/\/[^\s"'<>]+$/i.test(contact)) return contact
  if (/^[^\s@"'<>]+@[^\s@"'<>]+\.[a-z]{2,}$/i.test(contact)) return `mailto:${contact}`
  return undefined
}
/** A country code's flag ("DE" → 🇩🇪). */
export const flag = (country?: string) =>
  country ? String.fromCodePoint(...[...country.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : ''

const httpOf = (address: string) => `${address.replace(/^ws/, 'http').replace(/\/$/, '')}/`
async function fetchInfo(address: string): Promise<ServerInfo | undefined> {
  try {
    const res = await fetch(new URL('info', httpOf(address)), { signal: AbortSignal.timeout(6000) })
    return res.ok ? cleanInfo(await res.json()) : undefined
  } catch { return undefined }
}

// ---- servers seen before -------------------------------------------------------------------------
const STORE = 'warmux.servers', KEEP = 30
function load(): KnownServer[] {
  try {
    const list = JSON.parse(localStorage.getItem(STORE) ?? '[]')
    return Array.isArray(list) ? list.filter((k) => typeof k?.address === 'string').map((k) => ({ ...k, info: cleanInfo(k.info) })) : []
  } catch { return [] }
}
export const known = reactive<KnownServer[]>(typeof localStorage === 'undefined' ? [] : load())
const save = () => { try { localStorage.setItem(STORE, JSON.stringify(known.slice(0, KEEP))) } catch { /* full or private */ } }

/** Remembers a server seen at `address` (now, unless `ts` says when that was its address). */
export function remember(address: string, ts = now(), list: KnownServer[] = known): KnownServer {
  let entry = list.find((k) => sameAddress(k.address, address))
  if (entry) list.splice(list.indexOf(entry), 1)
  else entry = { address, ts, seen: 0 }
  list.unshift(entry) // the latest first
  entry.seen = Date.now()
  entry.ts = Math.max(entry.ts, ts)
  if (list === known) save()
  return entry
}
/** Learns what `entry` tells about itself; a key it tells also identifies it (one entry per key). */
export function learn(entry: KnownServer, info: ServerInfo | undefined, list: KnownServer[] = known) {
  if (!info) return
  entry.info = info
  if (info.key) {
    entry.key = info.key
    for (const other of list.filter((k) => k !== entry && k.key === info.key)) {
      list.splice(list.indexOf(other), 1) // the same server at an older address
      if (other.ts > entry.ts) Object.assign(entry, { address: other.address, ts: other.ts })
    }
  }
  if (list === known) save()
}
export function forget(entry: KnownServer) {
  const i = known.indexOf(entry)
  if (i >= 0) { known.splice(i, 1); save() }
}

// ---- the choice ------------------------------------------------------------------------------------
/** A link or typed address chose `address` ('' or the default relay: the default). It is
 *  remembered, and, once it tells its key, followed by it. */
export async function useAddress(s: RelaySettings, address: string, defaultRelay: string) {
  const isDefault = !address || sameAddress(address, defaultRelay)
  Object.assign(s, { relay: isDefault ? '' : address, relayAuto: false, relayKey: '', relayTs: now() })
  if (isDefault) return
  const entry = remember(address)
  learn(entry, await fetchInfo(address))
  if (entry.key && s.relay === address && !s.relayAuto && !s.relayKey) s.relayKey = entry.key
}
/** The player picked a listed server: followed by its key when it has one. */
export function useServer(s: RelaySettings, server: { address: string; key?: string; ts?: number }, defaultRelay: string, info?: ServerInfo) {
  const isDefault = sameAddress(server.address, defaultRelay)
  Object.assign(s, { relay: isDefault ? '' : server.address, relayAuto: false, relayKey: isDefault ? '' : server.key ?? '', relayTs: server.ts ?? now() })
  if (!isDefault) learn(remember(server.address, server.ts), info)
}
export function useAuto(s: RelaySettings) {
  Object.assign(s, { relayAuto: true, relayKey: '' })
  void checkNow()
}

/** Applies freshly read records: known servers move to their keys' newer addresses; the
 *  followed server too, and Automatic takes the newest public one that answers (else the
 *  default relay). `trusted`: the public servers' keys. */
export async function applyRecords(s: RelaySettings, records: PublishedRelay[], trusted: string[],
  probe: (relay: string) => Promise<boolean>, list: KnownServer[] = known) {
  let moved = false
  for (const r of records) {
    for (const k of list) if (k.key === r.key && r.ts > k.ts) { Object.assign(k, { address: r.relay, ts: r.ts }); moved = true }
  }
  if (moved && list === known) save()
  const before = { ...s }
  const unchanged = () => s.relay === before.relay && s.relayKey === before.relayKey && s.relayAuto === before.relayAuto
  if (s.relayKey) {
    const r = records.find((x) => x.key === s.relayKey)
    if (!r || r.ts <= s.relayTs || sameAddress(r.relay, s.relay)) return
    if (await probe(r.relay) && unchanged()) Object.assign(s, { relay: r.relay, relayTs: r.ts })
  } else if (s.relayAuto) {
    const candidates = records.filter((r) => trusted.includes(r.key))
    if (!candidates.length) return // no word from the indexes: keep what is there
    const live = await Promise.all(candidates.map((r) => probe(r.relay)))
    const r = candidates[live.indexOf(true)]
    if (!unchanged()) return
    if (r) { if (!sameAddress(r.relay, s.relay)) Object.assign(s, { relay: r.relay, relayTs: r.ts }) }
    else if (s.relay) s.relay = '' // none answers: the default relay, until one does
  }
}

// ---- watching --------------------------------------------------------------------------------------
/** The public servers' newest addresses (from the last check). */
export const published = ref<PublishedRelay[]>([])
let checkNow: () => Promise<void> = async () => {}

/** Keeps the choice and the known servers current: now, every minute while the page is
 *  visible, and when it becomes visible or online. */
export function watchServers(s: RelaySettings, trusted = TRUSTED_KEYS, indexes = RELAY_INDEXES) {
  let busy = false
  checkNow = async () => {
    if (busy || document.visibilityState === 'hidden' || !indexes.length) return
    busy = true
    try {
      const keys = [...new Set([...trusted, ...known.map((k) => k.key).filter((k): k is string => !!k)])]
      const records = await readRecords(indexes, keys)
      published.value = records.filter((r) => trusted.includes(r.key))
      await applyRecords(s, records, trusted, async (relay) => (await pingRelay(relay)) !== undefined)
    } finally { busy = false }
  }
  void checkNow()
  setInterval(checkNow, 60_000)
  document.addEventListener('visibilitychange', () => void checkNow())
  addEventListener('online', () => void checkNow())
}

// ---- the list on the Online screen --------------------------------------------------------------------
export interface ListedServer { address: string; key?: string; ts?: number; isDefault?: boolean; known?: KnownServer }
/** What the list shows of each server, filled in while it is open. */
export const infos = reactive(new Map<string, ServerInfo | null>())
export const pings = reactive(new Map<string, number | null>()) // null: doesn't answer

/** The public servers (the default relay first) and those seen before that aren't public. */
export function listServers(defaultRelay: string, pub = published.value, list: KnownServer[] = known) {
  const publicServers: ListedServer[] = [{ address: defaultRelay, isDefault: true },
    ...pub.map((r) => ({ address: r.relay, key: r.key, ts: r.ts }))]
  const isPublic = (k: KnownServer) => publicServers.some((p) => (k.key && p.key === k.key) || sameAddress(p.address, k.address))
  const seen: ListedServer[] = list.filter((k) => !isPublic(k)).map((k) => ({ address: k.address, key: k.key, ts: k.ts, known: k }))
  return { publicServers, seen }
}
/** Asks each server for its info and measures its ping (the list being open). */
export async function survey(servers: ListedServer[]) {
  await Promise.all(servers.map(async ({ address, known: k }) => {
    const [info, ms] = await Promise.all([fetchInfo(address), pingRelay(address)])
    infos.set(address, info ?? k?.info ?? null)
    pings.set(address, ms ?? null)
    if (k && info) learn(k, info)
  }))
}
export const refreshServers = () => checkNow()
