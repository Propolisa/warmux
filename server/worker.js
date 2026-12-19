// Warmux relay on Cloudflare Workers + Durable Objects (free plan): the
// protocol of relay.js (see protocol.js), signaling only: game data goes
// peer-to-peer over WebRTC, so DATA frames are not relayed here. One Room
// object per room and one Lobby object for the room list, both using the
// WebSocket Hibernation API (no timers but an alarm for a dropped host, an
// heir that never came back, a paused room's end or, while its host is
// there, a peer's answer due: protocol.js, takeOver; and the room's activity:
// protocol.js, "Activity"; `schedule` sets it for the earliest), so idle
// sockets cost no duration. A paused room's match is kept in its storage, a part per value
// (`kept:<i>`).
//
// Secrets (optional, for TURN): TURN_KEY_ID, TURN_KEY_API_TOKEN.
import {
  ANSWER_MS, CLOSE, KEPT_PARTS_MAX, MAX_CLIENTS_PER_ROOM, OPEN, SIGNAL, STUN, WAIT_MS, PING, activity, activityCheck, activityDue,
  asksHost, closeAll, frame, hostBack, hostGone, idleNotice, infoFrom, isActive, keptPart, newToken, parseClose, parseFrame, parseKept, parseRoute, parseStatus, paused, resume, roomInfo, takeOver, welcome, withStatus,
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
    if (url.pathname === '/info') return text(JSON.stringify({ ...infoFrom(env), relayData: false }), 200, 'application/json'); // signaling only
    if (url.pathname === '/rooms') {
      if (upgrade && !(await env.PEER_LIMITER.limit({ key: ip })).success) return text('too many requests', 429);
      return lobby.fetch(request);
    }
    const close = request.method === 'POST' && parseClose(request.url);
    if (close) {
      if (!(await env.HOST_LIMITER.limit({ key: ip })).success) return text('too many requests', 429);
      return env.ROOMS.get(env.ROOMS.idFromName(close)).fetch(request);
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

  // room: { name, version, locked, nextId, token (null once it ended), waiting: null|'host'|'heir'|'resume', expiresAt (of
  //   that wait), running, seats, live, kept, lastActive, notified (of being idle), shown (its activity in the list) }
  // A peer's attachment: { id, asked (it sent text), answered (the host sent something for it), due (its answer, ms) }
  async fetch(request) {
    if (parseClose(request.url)) { // deletes it if abandoned
      const room = await this.ctx.storage.get('room');
      if (!room?.token) return text('no such room', 404);
      if (activity(room) !== 'abandoned') return text('room not abandoned', 409);
      await this.end(room);
      return text('closed');
    }
    const route = parseRoute(request.url);
    const iceServers = JSON.parse(request.headers.get('X-Ice-Servers'));
    let host = this.host();
    if (route.role === 'host') {
      let room = await this.ctx.storage.get('room');
      if ((room?.token || host) && route.token !== room?.token) {
        if (!route.takeover || !room?.token || activity(room) !== 'abandoned') return text('room exists', 409);
        await this.end(room, false); // (published with its new host: the first one wins)
        room = host = null;
      }
      if (room?.token) { // its host back (its old socket may not look dead yet), or its heir
        await this.ctx.storage.deleteAlarm();
        hostBack(room, this.peers());
        for (const { ws } of this.peers()) ws.serializeAttachment({ ...ws.deserializeAttachment(), due: 0 }); // (it answers again)
        host?.close(4000, 'replaced');
      }
      const token = room?.token ?? newToken();
      await this.ctx.storage.put('room', { ...(room?.token && room), name: route.name, version: route.version, locked: route.locked,
        nextId: room?.nextId ?? 1, token, waiting: null, lastActive: Date.now(), notified: false });
      const res = accept(this.ctx, 'host', { host: true }, welcome(iceServers, false, token));
      await this.schedule();
      await this.publish();
      return res;
    }
    const room = await this.ctx.storage.get('room');
    if (!host && room?.waiting === 'resume') return this.resume(room);
    if (!host) return text('no such room', 404);
    if (this.ctx.getWebSockets().length > MAX_CLIENTS_PER_ROOM) return text('room full', 503);
    const id = room.nextId++;
    await this.ctx.storage.put('room', { ...room, lastActive: Date.now(), notified: false });
    const res = accept(this.ctx, `peer${id}`, { id }, welcome(iceServers, false));
    host.send(frame(OPEN, id));
    await this.publish();
    return res;
  }

  async webSocketMessage(ws, msg) {
    const { host, id, ended } = ws.deserializeAttachment();
    if (ended) return;
    if (isActive(msg)) return this.touch();
    if (!host) {
      const att = ws.deserializeAttachment();
      if (typeof msg !== 'string' || !this.host()) return;
      this.host().send(frame(SIGNAL, id, msg));
      if (att.due || (att.asked && msg !== PING)) return; // (only its first text and its pings ask)
      ws.serializeAttachment({ ...att, asked: true });
      if (!asksHost(await this.ctx.storage.get('room'), msg, !att.asked)) return;
      const due = Date.now() + ANSWER_MS;
      ws.serializeAttachment({ ...att, asked: true, due });
      const alarm = await this.ctx.storage.getAlarm();
      if (!alarm || alarm > due) await this.ctx.storage.setAlarm(due);
      return;
    }
    const status = typeof msg === 'string' && parseStatus(msg);
    if (status) {
      await this.ctx.storage.put('room', withStatus(await this.ctx.storage.get('room'), status));
      return this.publish();
    }
    const kept = typeof msg === 'string' && parseKept(msg);
    if (kept) return this.ctx.storage.put('room', { ...(await this.ctx.storage.get('room')), kept });
    const f = parseFrame(typeof msg === 'string' ? new TextEncoder().encode(msg) : msg);
    const part = keptPart(f);
    if (part) return this.ctx.storage.put(`kept:${f.id}`, part.slice());
    const peer = f && this.peer(f.id);
    const att = peer?.deserializeAttachment();
    if (att && (!att.answered || att.due)) peer.serializeAttachment({ ...att, answered: true, due: 0 });
    if (peer && f.type === SIGNAL) peer.send(new TextDecoder().decode(f.payload));
    else if (peer && f.type === CLOSE) peer.close(1000, 'closed by host');
  }

  async webSocketClose(ws, code) {
    const { host, id, ended } = ws.deserializeAttachment();
    try { ws.close(1000); } catch {}
    if (ended) return; // (of a room that ended: not of the one that may have taken its name)
    if (!host) this.host()?.send(frame(CLOSE, id, String(code)));
    // (an error and a close may both report a host; its replacement may be there; or the room ended)
    else if (!this.host()) {
      const room = await this.ctx.storage.get('room');
      if (room?.token && !room.waiting) return this.hostGone(code);
    }
    await this.publish();
  }

  async webSocketError(ws) { await this.webSocketClose(ws, 1006); }

  async hostGone(code) {
    const room = await this.ctx.storage.get('room');
    return this.wait(room, hostGone(room, this.peers(), code));
  }

  // Until its host, its heir or anyone comes back (`next.waiting`), else the room ends.
  async wait(room, next) {
    await this.ctx.storage.put('room', { ...room, token: next.token, waiting: next.waiting,
      expiresAt: next.token && Date.now() + WAIT_MS[next.waiting] });
    if (next.token) await this.schedule();
    else await this.ctx.storage.delete(Array.from({ length: KEPT_PARTS_MAX }, (_, i) => `kept:${i}`));
    await this.publish(!next.token);
  }

  // The dropped host did not come back in time (the room migrates), its heir
  // (the room ends, or is paused again), or anyone to a paused room (it ends).
  // Then its activity (protocol.js, "Activity").
  async alarm() {
    const room = await this.ctx.storage.get('room');
    if (!room?.token) return;
    if (this.host() && !room.waiting) await this.answers(room);
    else if (room.waiting && !this.host() && !(room.expiresAt > Date.now())) {
      if (room.waiting === 'host') await this.hostGone(1000);
      else await this.wait(room, room.waiting === 'heir' ? paused(room) : { token: null, waiting: null });
    }
    await this.activity();
    await this.schedule();
  }

  // Its players are told it went idle, the list that it is idle or abandoned; a stale room ends.
  async activity() {
    const room = await this.ctx.storage.get('room');
    if (!room?.token) return;
    const { notify, stale } = activityCheck(room);
    if (stale) return this.end(room);
    if (notify) for (const ws of this.ctx.getWebSockets()) if (ws.readyState === WebSocket.OPEN) ws.send(idleNotice(room, Date.now()));
    const shown = activity(room);
    await this.ctx.storage.put('room', { ...room, notified: room.notified || notify, shown });
    if (shown !== room.shown) await this.publish();
  }

  // A seated player did something.
  async touch() {
    const room = await this.ctx.storage.get('room');
    if (!room?.token) return;
    await this.ctx.storage.put('room', { ...room, lastActive: Date.now(), notified: false });
    if (activity(room) !== 'active') await this.activity();
    await this.schedule();
  }

  // The alarm, for the earliest of: the end of its wait, its peers' answers
  // due, its activity due.
  async schedule() {
    let room = await this.ctx.storage.get('room');
    if (!room?.token) return this.ctx.storage.deleteAlarm();
    if (room.waiting && room.expiresAt === undefined) // (a wait set before rooms had activity: its alarm)
      await this.ctx.storage.put('room', room = { ...room, expiresAt: (await this.ctx.storage.getAlarm()) ?? Date.now() });
    const host = this.host();
    const due = Math.min(room.waiting && !host ? room.expiresAt ?? Date.now() : Infinity, activityDue(room),
      ...(host && !room.waiting ? this.peers().map((p) => p.ws.deserializeAttachment().due).filter(Boolean) : []));
    if (Number.isFinite(due)) await this.ctx.storage.setAlarm(due);
    else await this.ctx.storage.deleteAlarm();
  }

  // The room ends (deleted, taken over, stale): its sockets are told and closed.
  async end(room, publish = true) {
    await this.ctx.storage.put('room', { ...room, token: null, waiting: null });
    await this.ctx.storage.delete(Array.from({ length: KEPT_PARTS_MAX }, (_, i) => `kept:${i}`));
    await this.ctx.storage.deleteAlarm();
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) ws.serializeAttachment({ ...ws.deserializeAttachment(), ended: true });
    closeAll(sockets);
    if (publish) await this.publish(true);
  }

  // Its host must have answered the peers whose answer is due by now, else
  // the room is handed on (protocol.js, takeOver); the next one due, later.
  async answers(room) {
    const peers = this.peers().map((p) => ({ ...p, ...p.ws.deserializeAttachment() }));
    const late = peers.find((p) => p.due && p.due <= Date.now());
    if (late) {
      const keys = Array.from({ length: room.kept || 0 }, (_, i) => `kept:${i}`);
      const parts = await this.ctx.storage.get(keys);
      const next = takeOver(room, peers, late.id, keys.map((key) => parts.get(key)).filter(Boolean));
      if (next) {
        const host = this.host();
        await this.wait(room, next); // (waiting: its socket's close is no host gone)
        return host.close(4000, 'replaced');
      }
      late.ws.serializeAttachment({ ...late.ws.deserializeAttachment(), due: 0 });
    }
  }

  // The first one back to a paused room gets its match, and the room as its heir.
  async resume(room) {
    const keys = Array.from({ length: room.kept }, (_, i) => `kept:${i}`);
    const parts = await this.ctx.storage.get(keys);
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const token = resume(server, keys.map((key) => parts.get(key)));
    await this.wait({ ...room, lastActive: Date.now(), notified: false }, { token, waiting: 'heir' });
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
