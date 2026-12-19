// Relays that publish their own address (scripts/install-relay.sh): the installer
// keeps the address, which changes when a free tunnel restarts, in a few public
// indexes, each a fallback for the others (an ntfy.sh topic, needing no account,
// and optionally a GitHub repo). Anyone may write to an index, so a record counts
// only when signed: "<address> <unix seconds> <signature>", ECDSA P-256 / SHA-256
// (raw r|s, base64url) over "warmux-relay\n<address>\n<seconds>". Each key is one
// server, and its newest valid record its address, so an old record replayed can't
// displace the current one. Which keys count, and what follows from the records:
// servers.ts.

/** Public keys of the public servers, in order of preference (`warmux-relay-key` on a
 *  relay's machine prints its key: raw P-256 point, base64url). */
export const TRUSTED_KEYS: string[] = [
  'BA3ISPpMYiEwwH37cEiqHaUF_90sNFWhQsqoXYmtf0M_3us0qyCSjy4QqkSf4i2Cfj1-wzqtCWOS-n-ty4K4iZk', // the project's own relay
  ...((import.meta.env.VITE_RELAY_KEYS as string | undefined) ?? '').split(','),
].map((k) => k.trim()).filter(Boolean)

/** The relay indexes (VITE_RELAY_INDEXES: comma-separated, empty for none): a text
 *  file, or an ntfy.sh topic's JSON (all its messages it still keeps, 12 h). */
export const RELAY_INDEXES: string[] = (import.meta.env.VITE_RELAY_INDEXES as string | undefined ??
  ['https://raw.githubusercontent.com/Propolisa/warmux-relay-address/main/relay.txt',
   'https://ntfy.sh/propolisa-warmux-relay/json?poll=1&since=all'].join(','))
  .split(',').map((u) => u.trim()).filter(Boolean)

/** A published record, not yet verified. */
export interface RelayRecord { relay: string; ts: number; sig: string }
/** A server's address as its key last published it. */
export interface PublishedRelay { key: string; relay: string; ts: number }

/** One record line, if well formed (wss:// only: the page is https). */
export function parseRecord(line: string): RelayRecord | undefined {
  const [relay, ts, sig, extra] = line.trim().split(/\s+/)
  if (extra !== undefined || !relay || !/^\d{9,11}$/.test(ts ?? '') || !/^[\w-]{80,90}$/.test(sig ?? '')) return undefined
  if (!/^wss:\/\/[a-z0-9.-]+(:\d+)?(\/[\w./-]*)?$/i.test(relay)) return undefined
  return { relay: relay.replace(/\/$/, ''), ts: Number(ts), sig: sig! }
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

/** Which of `keys` signed `record`, if any. */
export async function signerOf(record: RelayRecord, keys: string[]): Promise<string | undefined> {
  if (!crypto.subtle) return undefined // not a secure context: nothing can be checked
  const data = new TextEncoder().encode(`warmux-relay\n${record.relay}\n${record.ts}`)
  let sig: Uint8Array<ArrayBuffer>
  try { sig = fromB64url(record.sig) } catch { return undefined }
  for (const k of keys) {
    const key = await importKey(k)
    if (key && await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig, data).catch(() => false)) return k
  }
  return undefined
}

/** How long a relay takes to accept a connection (its room list socket), in ms;
 *  undefined when it doesn't within `ms`. */
export function pingRelay(relay: string, ms = 6000): Promise<number | undefined> {
  return new Promise((resolve) => {
    const start = performance.now()
    let ws: WebSocket
    try { ws = new WebSocket(`${relay.replace(/^http/, 'ws').replace(/\/$/, '')}/rooms`) } catch { return resolve(undefined) }
    const done = (ok: boolean) => {
      clearTimeout(timer); ws.onopen = ws.onerror = null; ws.close()
      resolve(ok ? Math.max(1, Math.round(performance.now() - start)) : undefined)
    }
    const timer = setTimeout(() => done(false), ms)
    ws.onopen = () => done(true)
    ws.onerror = () => done(false)
  })
}
/** Whether a relay accepts a connection within `ms`. */
export const answers = async (relay: string, ms = 6000) => (await pingRelay(relay, ms)) !== undefined

async function readIndex(index: string): Promise<RelayRecord[]> {
  try {
    const url = new URL(index)
    url.searchParams.set('_', String(Date.now())) // past caches (not `t`: ntfy's title filter)
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000) })
    return res.ok ? parseIndex(await res.text()) : []
  } catch { return [] } // offline, or no such index: the others decide
}

/** Each of `keys`' newest validly signed address, from all indexes; newest first. */
export async function readRecords(indexes: string[], keys: string[]): Promise<PublishedRelay[]> {
  if (!indexes.length || !keys.length) return []
  const records = (await Promise.all(indexes.map(readIndex))).flat()
  const signers = await Promise.all(records.map((r) => signerOf(r, keys)))
  const newest = new Map<string, PublishedRelay>()
  records.forEach((r, i) => {
    const key = signers[i]
    if (key && r.ts > (newest.get(key)?.ts ?? -1)) newest.set(key, { key, relay: r.relay, ts: r.ts })
  })
  return [...newest.values()].sort((a, b) => b.ts - a.ts)
}
