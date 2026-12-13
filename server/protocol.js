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

// { role: 'host'|'join', name, version, locked, token } for a WebSocket path, else null
export function parseRoute(url) {
  const { pathname, searchParams } = new URL(url, 'http://relay');
  const [, role, raw = '', extra] = pathname.split('/');
  let name = '';
  try { name = decodeURIComponent(raw); } catch {}
  if ((role !== 'host' && role !== 'join') || extra !== undefined || !ROOM_NAME.test(name)) return null;
  return { role, name, version: searchParams.get('version') ?? '', locked: searchParams.get('locked') === '1',
    token: searchParams.get('token') ?? '' };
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

export const roomInfo = (name, room) => ({ name, version: room.version, locked: room.locked,
  players: room.waiting === 'resume' ? 0 : 1 + room.peers, running: !!room.running, seats: room.seats ?? 1 + room.peers });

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
