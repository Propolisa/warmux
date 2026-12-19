// Relay protocol shared by the Node relay (relay.js) and the Cloudflare Worker
// (worker.js); see docs/ARCHITECTURE.md, "Online play". Runs on Node and Workers.
//
// Peers connect with WebSocket to /host/<room>?version=<v>&locked=0|1 or
// /join/<room>; the first message they receive is the text `welcome(...)`.
// A joining peer's socket carries text messages (signaling for the host, e.g.
// WebRTC offer/ICE) and, if the relay allows it, binary game data.
// The host's socket multiplexes its peers: every binary frame is
// u8 type, u32 big-endian peer id, payload (signaling payloads are UTF-8 JSON).
//
// A room has a token, known to its host only (its welcome's `token`): with
// it, and only with it, the room may be hosted again (/host/<room>?...&token=).
//
// A host leaves on purpose (`leftOnPurpose`: wx_net_leave, the tab closed) or
// drops (network lost, app in the background). A dropped host's room waits
// for it, with its peers, for HOST_RETURN_MS: they get `{"type":"host-lost"}`,
// then `{"type":"host-back"}` when it hosts the room again with its token.
// Else, or at once when it left, the room migrates: every peer gets
// `{"type":"host-left"}` and its socket closes ('host left'). The earliest
// joined peer is the heir: its message also has the room's new `token`, with
// which it hosts the room again; the others then rejoin. The room stays
// listed meanwhile, for MIGRATE_MS at most.
//
// A peer's CLOSE frame to the host carries its socket's close code (text), so
// the host can tell a peer that left from one that dropped (and may be back).
//
// The host's text messages are its match's state for the room list,
// `{"type":"status","running":bool,"seats":n}` (sent when it changes and when
// it hosts the room again): a running match, and how many seats it has
// (players present, away or gone with their teams played by the AI), beside
// `players`, how many are connected; and `{"type":"kept","parts":n}`.
//
// Activity: a seated player's own doing, not its page's: a host or peer
// socket's `{"type":"active"}` (the page sends it on its player's input, once
// a minute at most; the relay keeps it to itself), a peer joining, a host
// hosting the room. Pings, statuses and kept parts are not: an open tab, or a
// match the AI plays alone, would keep a room alive for ever. The relay keeps
// `lastActive` per room; `activity()` says what that makes it: active, then
// idle after IDLE_MS (every open socket of the room gets
// `{"type":"idle","lastActive":t,"abandonAt":t2,"now":t3}` once), then, if public, abandoned after
// ABANDON_MS: anyone may take it over (/host/<room>?takeover=1: the room ends,
// and the newcomer hosts a fresh one under its name) or delete it (POST
// /close/<room>); the first wins, the second is refused (409). A room that
// ends this way, or after STALE_MS without activity with its host there, tells
// every socket `{"type":"closed"}` and closes it (4001 'room closed'). Password
// rooms are never abandoned. A paused room (no one online) still waits
// PAUSE_MS for its players, unless, public, someone takes it over or deletes
// it once abandoned. The room list's entries carry `activity` and `lastActive`.
//
// Paused rooms: at each turn's start the host sends its match as a newcomer
// would get it, sealed with the room's password (KEEP frames, id: the part's
// index, KEPT_PART_MAX bytes at most; then `kept`: how many parts there are).
// When the host of a running match leaves without peers, the room keeps it,
// listed with no one online, for PAUSE_MS: the first one to join gets the
// parts (`welcome` with `paused`, then each as binary), then `host-left` with
// the room's new token: it hosts the room again, as an heir, and plays on.
export const OPEN = 1;   // a peer joined
export const DATA = 2;   // game bytes (relayed fallback when WebRTC fails)
export const CLOSE = 3;  // a peer left, or the host drops it
export const SIGNAL = 4; // text between host and peer
export const KEEP = 5;   // a part of the host's match, kept for a paused room
export const HEADER_SIZE = 5;

export const MAX_CLIENTS_PER_ROOM = 15; // the engine allows 8 players
export const MAX_FRAME = 1 << 20;
export const STUN = [{ urls: 'stun:stun.cloudflare.com:3478' }];
// Per client IP and minute
export const LIMITS = { host: 10, join: 60, rooms: 60 };
export const MIGRATE_MS = 20_000;
export const HOST_RETURN_MS = 120_000;
export const PAUSE_MS = 7 * 24 * 3_600_000;
export const WAIT_MS = { host: HOST_RETURN_MS, heir: MIGRATE_MS, resume: PAUSE_MS }; // a room waits that long for its host, its heir, or anyone
export const ANSWER_MS = 6_000;
// Room activity (see "Activity" above): the one place for its thresholds.
export const IDLE_MS = 15 * 60_000;       // no activity that long: idle (its players are told)
export const ABANDON_MS = 30 * 60_000;    // that long: a public room is abandoned (anyone may take it over or delete it)
export const STALE_MS = 24 * 3_600_000;   // that long with its host there: the room ends (a password room's only end but its host's)
export const KEPT_PARTS_MAX = 64;
export const KEPT_PART_MAX = 120 * 1024; // a Durable Object's stored value holds 128 KiB

// A socket closed on purpose (1000: a leave, 1001: the page went away), not
// dropped (1006, or a test's own code).
export const leftOnPurpose = (code) => code === 1000 || code === 1001;

const ROOM_NAME = /^[\w .-]{1,32}$/;

export function frame(type, id, payload = new Uint8Array(0)) {
  if (typeof payload === 'string') payload = new TextEncoder().encode(payload);
  const buf = new Uint8Array(HEADER_SIZE + payload.length);
  buf[0] = type;
  new DataView(buf.buffer).setUint32(1, id);
  buf.set(payload, HEADER_SIZE);
  return buf;
}

// { type, id, payload } of a host frame, or null if malformed
export function parseFrame(data) {
  const bytes = new Uint8Array(data);
  if (bytes.length < HEADER_SIZE) return null;
  const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
  return { type: bytes[0], id, payload: bytes.subarray(HEADER_SIZE) };
}

// { role: 'host'|'join', name, version, locked, token, takeover } for a WebSocket path, else null
export function parseRoute(url) {
  const { pathname, searchParams } = new URL(url, 'http://relay');
  const [, role, raw = '', extra] = pathname.split('/');
  let name = '';
  try { name = decodeURIComponent(raw); } catch {}
  if ((role !== 'host' && role !== 'join') || extra !== undefined || !ROOM_NAME.test(name)) return null;
  return { role, name, version: searchParams.get('version') ?? '', locked: searchParams.get('locked') === '1',
    token: searchParams.get('token') ?? '', takeover: searchParams.get('takeover') === '1' };
}

// The room's name of a `/close/<room>` path (deleting an abandoned room), else null.
export function parseClose(url) {
  const [, role, raw = '', extra] = new URL(url, 'http://relay').pathname.split('/');
  let name = '';
  try { name = decodeURIComponent(raw); } catch {}
  return role === 'close' && extra === undefined && ROOM_NAME.test(name) ? name : null;
}

// First message to every peer: how to reach the others (and, to a host, its room's token).
export const welcome = (iceServers, relayData, token) => JSON.stringify({ type: 'welcome', iceServers, relayData, token });
export const newToken = () => crypto.randomUUID();
const tell = (peers, msg) => peers.forEach(({ ws }) => ws.send(JSON.stringify(msg)));

// The host left: tells its peers ([{ id, ws }]) and closes their sockets.
// Returns the heir's token (the earliest joined peer, unless given), or null without peers.
// (`frozen`: the host was replaced, takeOver: its players come back.)
export function migrate(peers, heir = Math.min(...peers.map((p) => p.id)), frozen = false) {
  if (!peers.length) return null;
  const token = newToken();
  for (const { id, ws } of peers) {
    ws.send(JSON.stringify({ type: 'host-left', ...(id === heir && { token }), ...(frozen && { frozen }) }));
    ws.close(1001, 'host left');
  }
  return token;
}

// The room's host socket closed (`code`), or (code 1000) a dropped host did
// not come back in time. Returns what the room does now: `token`, null when
// it ends (no peers, no match kept), and whom it is `waiting` for (WAIT_MS):
// its host, its heir, or anyone to resume its match.
export function hostGone(room, peers, code) {
  if (!peers.length) return paused(room);
  if (leftOnPurpose(code)) return { token: migrate(peers), waiting: 'heir' };
  tell(peers, { type: 'host-lost' });
  return { token: room.token, waiting: 'host' };
}

// A room without host nor peers: paused if it keeps a running match, else it ends.
export const paused = (room) => (room.running && room.kept ? { token: room.token, waiting: 'resume' } : { token: null, waiting: null });

// The first one back to a paused room gets its match (`parts`, in order), and
// the room as its heir: returns the room's new token.
export function resume(ws, parts, frozen = false) {
  const token = newToken();
  ws.send(JSON.stringify({ type: 'welcome', paused: true }));
  for (const part of parts) ws.send(part);
  ws.send(JSON.stringify({ type: 'host-left', token, ...(frozen && { frozen }) }));
  ws.close(1001, 'host left');
  return token;
}

// A peer's text that the host must answer in time (see the top): its first, or a ping.
export const PING = '{"type":"ping"}';
export const asksHost = (room, text, first) => !!(room.live && room.running && room.kept && (first || text === PING));

// The host did not answer peer `id` in time: the room's next state (as
// hostGone's) once it is handed on, or null if it stays (no match to hand).
// `peers`: [{ id, ws, answered }]; `parts`: the kept match.
export function takeOver(room, peers, id, parts) {
  const answered = peers.filter((p) => p.answered).map((p) => p.id);
  if (answered.length) return { token: migrate(peers, Math.min(...answered), true), waiting: 'heir' };
  const newcomer = peers.find((p) => p.id === id);
  if (!newcomer || !room.running || !room.kept || parts.length < room.kept) return null;
  migrate(peers.filter((p) => p !== newcomer), 0, true); // (no heir: they join it again)
  return { token: resume(newcomer.ws, parts, true), waiting: 'heir' };
}

// The host is back (or its heir came): its peers may hear of it.
export const hostBack = (room, peers) => room.waiting === 'host' && tell(peers, { type: 'host-back' });

export const roomInfo = (name, room, now = Date.now()) => ({ name, version: room.version, locked: room.locked,
  players: room.waiting === 'resume' ? 0 : 1 + room.peers, running: !!room.running, seats: room.seats ?? 1 + room.peers,
  activity: activity(room, now), lastActive: room.lastActive ?? now });

// What a room's `lastActive` makes it at `now` (see "Activity" above).
export function activity(room, now = Date.now()) {
  const quiet = now - (room.lastActive ?? now);
  return quiet >= ABANDON_MS && !room.locked ? 'abandoned' : quiet >= IDLE_MS ? 'idle' : 'active';
}

// When the room's activity next calls for the relay (ms since the epoch, or
// Infinity): it turns idle (its players are told), abandoned (the list says
// so), or stale (it ends; not a paused room, which waits PAUSE_MS).
export function activityDue(room, now = Date.now()) {
  const since = room.lastActive ?? now;
  const due = [IDLE_MS, !room.locked && ABANDON_MS, room.waiting !== 'resume' && STALE_MS].filter(Boolean)
    .map((ms) => since + ms).filter((t) => t > now);
  return due.length ? Math.min(...due) : Infinity;
}

export const ACTIVE = '{"type":"active"}';
export const isActive = (text) => text === ACTIVE;
// To its players: since when the room is idle, and when anyone may take it over
// or delete it (0: never, it has a password), by the relay's clock (`now`).
export const idleNotice = (room, now = Date.now()) => JSON.stringify({ type: 'idle', lastActive: room.lastActive,
  abandonAt: room.locked ? 0 : room.lastActive + ABANDON_MS, now });
export const CLOSED = '{"type":"closed"}';
// The room ended (deleted, taken over, stale): tells its sockets and closes them.
export function closeAll(sockets) {
  for (const ws of sockets) {
    try { ws.send(CLOSED); ws.close(4001, 'room closed'); } catch {}
  }
}
// The relay's work at the room's activity due time: tell its players it is idle
// (once: `notified`, until activity again), end it if stale. Returns
// { notify, stale } and the room's `notified` to store.
export function activityCheck(room, now = Date.now()) {
  const quiet = now - (room.lastActive ?? now);
  return { notify: quiet >= IDLE_MS && !room.notified, stale: quiet >= STALE_MS && room.waiting !== 'resume' };
}

// { running, seats, live } of a host's status message, or null if it is none.
export function parseStatus(text) {
  let s = null;
  try { s = JSON.parse(text); } catch {}
  return s?.type === 'status' && typeof s.running === 'boolean' && Number.isInteger(s.seats) && s.seats >= 0 && s.seats <= MAX_CLIENTS_PER_ROOM + 1
    ? { running: s.running, seats: s.seats, live: s.live === true } : null;
}

// A room's state after its host's status: a match that starts keeps nothing yet.
export const withStatus = (room, status) => ({ ...room, ...status, ...(status.running && !room.running && { kept: 0 }) });

// The part count of a host's `kept` message, or null if it is none.
export function parseKept(text) {
  let s = null;
  try { s = JSON.parse(text); } catch {}
  return s?.type === 'kept' && Number.isInteger(s.parts) && s.parts > 0 && s.parts <= KEPT_PARTS_MAX ? s.parts : null;
}

// A KEEP frame's part, or null if it is none (or too large).
export const keptPart = (f) => (f?.type === KEEP && f.id < KEPT_PARTS_MAX && f.payload.length <= KEPT_PART_MAX ? f.payload : null);

// Counts events per key over fixed one-minute windows.
export class RateLimiter {
  constructor(perMinute) { this.perMinute = perMinute; this.counts = new Map(); this.minute = 0; }
  allow(key, now = Date.now()) {
    const minute = Math.floor(now / 60_000);
    if (minute !== this.minute) { this.minute = minute; this.counts.clear(); }
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    return n <= this.perMinute;
  }
}

// What a relay tells pages about itself (GET /info), for the game's server list:
// its name, maintainer, contact (a web address or an email), location and country
// (two letters), and the public key its published addresses are signed with
// (scripts/install-relay.sh). Taken from WARMUX_NAME, WARMUX_MAINTAINER,
// WARMUX_CONTACT, WARMUX_LOCATION, WARMUX_COUNTRY and WARMUX_KEY; empty ones are left out.
export const INFO_FIELDS = { name: 60, maintainer: 60, contact: 120, location: 60, country: 2, key: 100 };
export function infoFrom(env) {
  const info = {};
  for (const [field, max] of Object.entries(INFO_FIELDS)) {
    const value = String(env[`WARMUX_${field.toUpperCase()}`] ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
    if (value) info[field] = value;
  }
  return info;
}
