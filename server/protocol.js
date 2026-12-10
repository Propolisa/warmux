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
// Host migration: when the host of a room with peers leaves, every peer gets
// `{"type":"host-left"}` and its socket closes ('host left'). The earliest
// joined peer is the heir: its message also has a `token`, with which it
// hosts the room again (/host/<room>?...&token=); the others then rejoin. The
// room stays listed meanwhile, for MIGRATE_MS at most.
export const OPEN = 1;   // a peer joined
export const DATA = 2;   // game bytes (relayed fallback when WebRTC fails)
export const CLOSE = 3;  // a peer left, or the host drops it
export const SIGNAL = 4; // text between host and peer
export const HEADER_SIZE = 5;

export const MAX_CLIENTS_PER_ROOM = 15; // the engine allows 8 players
export const MAX_FRAME = 1 << 20;
export const STUN = [{ urls: 'stun:stun.cloudflare.com:3478' }];
// Per client IP and minute
export const LIMITS = { host: 10, join: 60, rooms: 60 };
export const MIGRATE_MS = 20_000;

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

// First message to every peer: how to reach the others.
export const welcome = (iceServers, relayData) => JSON.stringify({ type: 'welcome', iceServers, relayData });

// The host left: tells its peers ([{ id, ws }]) and closes their sockets.
// Returns the heir's token (the earliest joined peer), or null without peers.
export function migrate(peers) {
  if (!peers.length) return null;
  const token = crypto.randomUUID();
  const heir = Math.min(...peers.map((p) => p.id));
  for (const { id, ws } of peers) {
    ws.send(JSON.stringify(id === heir ? { type: 'host-left', token } : { type: 'host-left' }));
    ws.close(1001, 'host left');
  }
  return token;
}

export const roomInfo = (name, room) =>
  ({ name, version: room.version, locked: room.locked, players: 1 + room.peers });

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
