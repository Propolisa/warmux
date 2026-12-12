// Warmux relay on Cloudflare Workers + Durable Objects (free plan): the
// protocol of relay.js (see protocol.js), signaling only: game data goes
// peer-to-peer over WebRTC, so DATA frames are not relayed here. One Room
// object per room and one Lobby object for the room list, both using the
// WebSocket Hibernation API (no timers but an alarm for a dropped host, an
// heir that never came back or a paused room's end), so idle sockets cost no
// duration. A paused room's match is kept in its storage, a part per value
// (`kept:<i>`).
//
// Secrets (optional, for TURN): TURN_KEY_ID, TURN_KEY_API_TOKEN.
import {
  CLOSE, KEPT_PARTS_MAX, MAX_CLIENTS_PER_ROOM, OPEN, SIGNAL, STUN, WAIT_MS, frame, hostBack, hostGone, keptPart, newToken, parseFrame,
  parseKept, parseRoute, parseStatus, paused, resume, roomInfo, welcome,
} from './protocol.js';

const CORS = { 'Access-Control-Allow-Origin': '*' };
const text = (body, status = 200, type = 'text/plain') =>
  new Response(body, { status, headers: { ...CORS, 'Content-Type': type } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const upgrade = request.headers.get('Upgrade') === 'websocket';
    const ip = request.headers.get('CF-Connecting-IP') ?? '';
    const lobby = env.LOBBY.get(env.LOBBY.idFromName('lobby'));
    if (url.pathname === '/healthz') return text('ok');
    if (url.pathname === '/rooms') {
      if (upgrade && !(await env.PEER_LIMITER.limit({ key: ip })).success) return text('too many requests', 429);
      return lobby.fetch(request);
    }
    const route = upgrade && parseRoute(request.url);
    if (!route) return text('not found', 404);
    const limiter = route.role === 'host' ? env.HOST_LIMITER : env.PEER_LIMITER;
    if (!(await limiter.limit({ key: ip })).success) return text('too many requests', 429);
    const headers = new Headers(request.headers);
    headers.set('X-Ice-Servers', JSON.stringify(await iceServers(env)));
    return env.ROOMS.get(env.ROOMS.idFromName(route.name)).fetch(new Request(request, { headers }));
  },
};

// Short-lived Cloudflare TURN credentials when configured, else public STUN.
async function iceServers(env) {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return STUN;
  const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl: 86400 }),
  }).catch(() => null);
  return res?.ok ? (await res.json()).iceServers : STUN;
}

function accept(ctx, tag, attachment, welcomeText) {
  const [client, server] = Object.values(new WebSocketPair());
  ctx.acceptWebSocket(server, [tag]);
  server.serializeAttachment(attachment);
  if (welcomeText) server.send(welcomeText);
  return new Response(null, { status: 101, webSocket: client });
}

export class Room {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }

  host() { return this.ctx.getWebSockets('host').find((ws) => ws.readyState === WebSocket.OPEN); }
  peer(id) { return this.ctx.getWebSockets(`peer${id}`)[0]; }
  peers() {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN && !ws.deserializeAttachment().host)
      .map((ws) => ({ id: ws.deserializeAttachment().id, ws }));
  }

  // room: { name, version, locked, nextId, token (null once it ended), waiting: null|'host'|'heir'|'resume', running, seats, kept }
  async fetch(request) {
    const route = parseRoute(request.url);
    const iceServers = JSON.parse(request.headers.get('X-Ice-Servers'));
    const host = this.host();
    if (route.role === 'host') {
      const room = await this.ctx.storage.get('room');
      if ((room?.token || host) && route.token !== room?.token) return text('room exists', 409);
      if (room?.token) { // its host back (its old socket may not look dead yet), or its heir
        await this.ctx.storage.deleteAlarm();
        hostBack(room, this.peers());
        host?.close(4000, 'replaced');
      }
      const token = room?.token ?? newToken();
      await this.ctx.storage.put('room', { ...(room?.token && room), name: route.name, version: route.version, locked: route.locked, nextId: room?.nextId ?? 1, token, waiting: null });
      const res = accept(this.ctx, 'host', { host: true }, welcome(iceServers, false, token));
      await this.publish();
      return res;
    }
    const room = await this.ctx.storage.get('room');
    if (!host && room?.waiting === 'resume') return this.resume(room);
    if (!host) return text('no such room', 404);
    if (this.ctx.getWebSockets().length > MAX_CLIENTS_PER_ROOM) return text('room full', 503);
    const id = room.nextId++;
    await this.ctx.storage.put('room', room);
    const res = accept(this.ctx, `peer${id}`, { id }, welcome(iceServers, false));
    host.send(frame(OPEN, id));
    await this.publish();
    return res;
  }

  async webSocketMessage(ws, msg) {
    const { host, id } = ws.deserializeAttachment();
    if (!host) {
      if (typeof msg === 'string') this.host()?.send(frame(SIGNAL, id, msg));
      return;
    }
    const status = typeof msg === 'string' && parseStatus(msg);
    if (status) {
      await this.ctx.storage.put('room', { ...(await this.ctx.storage.get('room')), ...status });
      return this.publish();
    }
    const kept = typeof msg === 'string' && parseKept(msg);
    if (kept) return this.ctx.storage.put('room', { ...(await this.ctx.storage.get('room')), kept });
    const f = parseFrame(typeof msg === 'string' ? new TextEncoder().encode(msg) : msg);
    const part = keptPart(f);
    if (part) return this.ctx.storage.put(`kept:${f.id}`, part.slice());
    const peer = f && this.peer(f.id);
    if (peer && f.type === SIGNAL) peer.send(new TextDecoder().decode(f.payload));
    else if (peer && f.type === CLOSE) peer.close(1000, 'closed by host');
  }

  async webSocketClose(ws, code) {
    const { host, id } = ws.deserializeAttachment();
    try { ws.close(1000); } catch {}
    if (!host) this.host()?.send(frame(CLOSE, id, String(code)));
    // (an error and a close may both report a host; its replacement may be there)
    else if (!this.host() && !(await this.ctx.storage.get('room'))?.waiting) return this.hostGone(code);
    await this.publish();
  }

  async webSocketError(ws) { await this.webSocketClose(ws, 1006); }

  async hostGone(code) {
    const room = await this.ctx.storage.get('room');
    return this.wait(room, hostGone(room, this.peers(), code));
  }

  // Until its host, its heir or anyone comes back (`next.waiting`), else the room ends.
  async wait(room, next) {
    await this.ctx.storage.put('room', { ...room, token: next.token, waiting: next.waiting });
    if (next.token) await this.ctx.storage.setAlarm(Date.now() + WAIT_MS[next.waiting]);
    else await this.ctx.storage.delete(Array.from({ length: KEPT_PARTS_MAX }, (_, i) => `kept:${i}`));
    await this.publish(!next.token);
  }

  // The dropped host did not come back in time (the room migrates), its heir
  // (the room ends, or is paused again), or anyone to a paused room (it ends).
  async alarm() {
    const room = await this.ctx.storage.get('room');
    if (!room?.waiting || this.host()) return;
    if (room.waiting === 'host') return this.hostGone(1000);
    return this.wait(room, room.waiting === 'heir' ? paused(room) : { token: null, waiting: null });
  }

  // The first one back to a paused room gets its match, and the room as its heir.
  async resume(room) {
    const keys = Array.from({ length: room.kept }, (_, i) => `kept:${i}`);
    const parts = await this.ctx.storage.get(keys);
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const token = resume(server, keys.map((key) => parts.get(key)));
    await this.wait(room, { token, waiting: 'heir' });
    return new Response(null, { status: 101, webSocket: client });
  }

  // Tells the lobby about this room (or that it is gone).
  async publish(gone = false) {
    const room = await this.ctx.storage.get('room');
    const peers = this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN).length - 1;
    const info = !gone && (this.host() || room.token) && roomInfo(room.name, { ...room, peers: Math.max(peers, 0) });
    await this.env.LOBBY.get(this.env.LOBBY.idFromName('lobby'))
      .fetch('https://lobby/update', { method: 'POST', body: JSON.stringify({ name: room.name, info }) });
  }
}

export class Lobby {
  constructor(ctx) { this.ctx = ctx; }

  async list() { return JSON.stringify([...(await this.ctx.storage.list({ prefix: 'room:' })).values()]); }

  async fetch(request) {
    if (new URL(request.url).pathname === '/update') {
      const { name, info } = await request.json();
      if (info) await this.ctx.storage.put(`room:${name}`, info);
      else await this.ctx.storage.delete(`room:${name}`);
      const list = await this.list();
      for (const ws of this.ctx.getWebSockets()) ws.send(list);
      return text('ok');
    }
    if (request.headers.get('Upgrade') === 'websocket') return accept(this.ctx, 'listener', {}, await this.list());
    return text(await this.list(), 200, 'application/json');
  }

  async webSocketMessage() {}
  async webSocketClose(ws) { try { ws.close(1000); } catch {} }
}
