// A relay that publishes its own address (scripts/install-relay.sh): its installer
// keeps the address, which changes when a free tunnel restarts, in a few public
// indexes, each a fallback for the others (an ntfy.sh topic, needing no account,
// and optionally a GitHub repo). Anyone may write to an index, so the page takes
// only records signed by a key it trusts (TRUSTED_KEYS): "<address> <unix seconds>
// <signature>", ECDSA P-256 / SHA-256 (raw r|s, base64url) over
// "warmux-relay\n<address>\n<seconds>". Of all valid records the newest wins, so
// an old one replayed can't displace the current address.
//
// Pages read the indexes at start, every minute, and when they come back into
// view or online, and use the newest published relay that answers by default:
// for players who never chose a relay, who had it from here before
// (`relayAuto`), or whose saved free-tunnel address (*.trycloudflare.com, from an
// older link) is no longer the published one. A relay the player typed stays;
// one a link opened stays for this visit's first minutes (an index may lag
// behind a fresh link). When the published relay stops answering, a page using
// it goes back to the build's default relay until it answers again.

/** Public keys of relays whose published addresses are trusted (`warmux-relay-key`
 *  on the relay's machine prints its key: raw P-256 point, base64url). */
export const TRUSTED_KEYS: string[] = [
  ...((import.meta.env.VITE_RELAY_KEYS as string | undefined) ?? '').split(','),
].map((k) => k.trim()).filter(Boolean)

/** The relay indexes (VITE_RELAY_INDEXES: comma-separated, empty for none): a text
 *  file, or an ntfy.sh topic's JSON (all its messages it still keeps, 12 h). */
export const RELAY_INDEXES: string[] = (import.meta.env.VITE_RELAY_INDEXES as string | undefined ??
  ['https://raw.githubusercontent.com/Propolisa/warmux-relay-address/main/relay.txt',
   'https://ntfy.sh/propolisa-warmux-relay/json?poll=1&since=all'].join(','))
  .split(',').map((u) => u.trim()).filter(Boolean)
const EVERY_MS = 60_000
const LINK_WINS_MS = 5 * 60_000 // raw.githubusercontent.com caches files up to 5 min

export interface RelayChoice { relay: string; relayAuto: boolean }
/** A published record, not yet verified. */
export interface RelayRecord { relay: string; ts: number; sig: string }

/** Whether the published relay may replace `saved` (`fromLink`: a link chose it, recently). */
export function mayReplace(saved: RelayChoice, fromLink: boolean): boolean {
  if (fromLink) return false
  return saved.relayAuto || !saved.relay || /^wss:\/\/[^/]*\.trycloudflare\.com(\/|$)/.test(saved.relay)
}

/** One record line, if well formed (wss:// only: the page is https). */
export function parseRecord(line: string): RelayRecord | undefined {
  const [relay, ts, sig, extra] = line.trim().split(/\s+/)
  if (extra !== undefined || !relay || !/^\d{9,11}$/.test(ts ?? '') || !/^[\w-]{80,90}$/.test(sig ?? '')) return undefined
  if (!/^wss:\/\/[a-z0-9.-]+(:\d+)?(\/[\w./-]*)?$/i.test(relay)) return undefined
  return { relay, ts: Number(ts), sig: sig! }
}

/** An index's records: a text file's lines, or ntfy JSON lines' messages. */
export function parseIndex(text: string): RelayRecord[] {
  const lines = text.trim().split('\n').flatMap((line) => {
    if (!line.trim().startsWith('{')) return [line]
    try {
      const m = JSON.parse(line)
      return m?.event === 'message' && typeof m.message === 'string' ? [m.message] : []
    } catch { return [] }
  })
  return lines.map(parseRecord).filter((r): r is RelayRecord => !!r)
}

const fromB64url = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const keyCache = new Map<string, Promise<CryptoKey | undefined>>()
const importKey = (key: string) => {
  if (!keyCache.has(key)) {
    keyCache.set(key, Promise.resolve().then(() => crypto.subtle.importKey('raw', fromB64url(key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']))
      .catch(() => undefined)) // not a key: trusts nothing
  }
  return keyCache.get(key)!
}

/** Whether `record` is signed by one of `keys`. */
export async function verifyRecord(record: RelayRecord, keys = TRUSTED_KEYS): Promise<boolean> {
  if (!crypto.subtle) return false // not a secure context: nothing can be checked
  const data = new TextEncoder().encode(`warmux-relay\n${record.relay}\n${record.ts}`)
  let sig: Uint8Array<ArrayBuffer>
  try { sig = fromB64url(record.sig) } catch { return false }
  for (const k of keys) {
    const key = await importKey(k)
    if (key && await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig, data).catch(() => false)) return true
  }
  return false
}

/** Whether a relay accepts a connection (its room list socket) within `ms`. */
export function answers(relay: string, ms = 6000): Promise<boolean> {
  return new Promise((resolve) => {
    let ws: WebSocket
    try { ws = new WebSocket(`${relay.replace(/\/$/, '')}/rooms`) } catch { return resolve(false) }
    const done = (ok: boolean) => { clearTimeout(timer); ws.onopen = ws.onerror = null; ws.close(); resolve(ok) }
    const timer = setTimeout(() => done(false), ms)
    ws.onopen = () => done(true)
    ws.onerror = () => done(false)
  })
}

async function readIndex(index: string): Promise<RelayRecord[]> {
  try {
    const url = new URL(index)
    url.searchParams.set('_', String(Date.now())) // past caches (not `t`: ntfy's title filter)
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000) })
    return res.ok ? parseIndex(await res.text()) : []
  } catch { return [] } // offline, or no such index: the others decide
}

/** The validly signed relays of all indexes, newest first, without repeats. */
export async function readIndexes(indexes = RELAY_INDEXES, keys = TRUSTED_KEYS): Promise<string[]> {
  const records = (await Promise.all(indexes.map(readIndex))).flat()
  const valid = await Promise.all(records.map((r) => verifyRecord(r, keys)))
  const newest = new Map<string, number>()
  records.forEach((r, i) => { if (valid[i] && r.ts > (newest.get(r.relay) ?? -1)) newest.set(r.relay, r.ts) })
  return [...newest].sort((a, b) => b[1] - a[1]).map(([relay]) => relay.replace(/\/$/, ''))
}

/** Reads the indexes once and applies the newest published relay that answers to `settings` (see above). */
export async function checkPublishedRelay(settings: RelayChoice, fromLink: boolean, indexes = RELAY_INDEXES,
  probe: (relay: string) => Promise<boolean> = answers, keys = TRUSTED_KEYS): Promise<void> {
  if (!indexes.length || !keys.length || !mayReplace(settings, fromLink)) return
  const before = settings.relay
  const published = await readIndexes(indexes, keys)
  if (!published.length) return
  if (!settings.relayAuto && published.includes(before)) return // a free-tunnel address that is a published one: fine
  const live = await Promise.all(published.map((r) => probe(r)))
  const relay = published[live.indexOf(true)]
  if (settings.relay !== before) return // the player chose meanwhile
  if (relay) { if (relay !== before || !settings.relayAuto) Object.assign(settings, { relay, relayAuto: true }) }
  else if (settings.relayAuto) Object.assign(settings, { relay: '', relayAuto: false })
}

/** Keeps `settings` on the published relay: now, every minute while the page is
 *  visible, and when it becomes visible or online. `linkAt`: when a link chose
 *  the relay on this visit. */
export function watchPublishedRelay(settings: RelayChoice, linkAt: () => number | undefined, indexes = RELAY_INDEXES) {
  if (!indexes.length || !TRUSTED_KEYS.length) return
  let busy = false
  const check = async () => {
    if (busy || document.visibilityState === 'hidden') return
    busy = true
    const at = linkAt()
    try { await checkPublishedRelay(settings, at !== undefined && Date.now() - at < LINK_WINS_MS, indexes) } finally { busy = false }
  }
  void check()
  setInterval(check, EVERY_MS)
  document.addEventListener('visibilitychange', check)
  addEventListener('online', check)
}
