// Warmux relay for Node: rooms, WebRTC signaling and relayed game data over one
// port (LAN, tunnels, any small host). Protocol: protocol.js and
// docs/ARCHITECTURE.md, "Online play".
//
//   WS  /host/<room>, /join/<room>   see protocol.js
//   WS  /rooms                       pushes the room list on every change
//   GET /rooms                       [{ name, version, locked, players, activity, lastActive }]
//   POST /close/<room>               deletes an abandoned room (else 409)
//   GET /healthz                     "ok"
//   GET /info                        { name, maintainer, contact, location, country, key, relayData } (infoFrom)
//   GET /*                           files from `staticDir`, if given
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import {
  ANSWER_MS, CLOSE, DATA, LIMITS, MAX_CLIENTS_PER_ROOM, MAX_FRAME, OPEN, RateLimiter, SIGNAL, STUN, WAIT_MS,
  activity, activityCheck, asksHost, closeAll, frame, idleNotice, isActive, hostBack, hostGone, keptPart, newToken, parseClose, parseFrame, parseKept, parseRoute, parseStatus, paused, resume, roomInfo,
  takeOver, welcome, withStatus,
} from './protocol.js';

const MAX_ROOMS = 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.ogg': 'audio/ogg',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};

// `relayData`: carry game data for peers whose WebRTC connection fails.
// `stats`: log the messages and bytes received per second (to size hosting).
// `waitMs`: { host, heir, resume } to wait for (tests); `answerMs`: ANSWER_MS (tests).
// `now`, `checkMs`: the clock, and how often rooms' activity is checked (tests).
// `info`: what GET /info tells pages about this relay (infoFrom).
export function createRelay({ staticDir, info = {}, relayData = true, iceServers = STUN, heartbeatMs = 30_000,
  stats = false, limits = LIMITS, waitMs, answerMs = ANSWER_MS, now = Date.now, checkMs = 30_000 } = {}) {
  const wait = { ...WAIT_MS, ...waitMs };
  // name -> { host (null while waiting for it or its heir), version, locked, peers, clients: Map<id, ws>, nextId,
  //   token, waiting: null|'host'|'heir'|'resume', expiry, running, seats, live, kept (parts), parts: [bytes],
  //   lastActive, notified (of being idle), shown (its activity in the list) }
  // A client: its ws, with `answered` (the host sent something for it) and `due` (its answer's timer).
  const rooms = new Map();
  const listeners = new Set(); // sockets subscribed to the room list
  const limiters = Object.fromEntries(Object.entries(limits).map(([k, n]) => [k, new RateLimiter(n)]));
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
  const listRooms = () => JSON.stringify([...rooms].map(([name, room]) => roomInfo(name, room, now())));
  const roomsChanged = () => { const list = listRooms(); for (const ws of listeners) ws.send(list); };

  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const { pathname } = new URL(req.url, 'http://relay');
    if (pathname === '/rooms') return reply(res, 200, listRooms(), MIME['.json']);
    const close = req.method === 'POST' && parseClose(req.url);
    if (close) {
      const name = close, room = rooms.get(name);
      if (!room) return reply(res, 404, 'no such room');
      if (activity(room, now()) !== 'abandoned') return reply(res, 409, 'room not abandoned');
      end(name, room);
      return reply(res, 200, 'closed');
    }
    if (pathname === '/healthz') return reply(res, 200, 'ok');
    if (pathname === '/info') return reply(res, 200, JSON.stringify({ ...info, relayData }), MIME['.json']);
    if (staticDir) return serveStatic(res, path.resolve(staticDir), pathname);
    reply(res, 404, 'not found');
  });

  server.on('upgrade', (req, socket, head) => {
    const ip = req.socket.remoteAddress;
    const isList = new URL(req.url, 'http://relay').pathname === '/rooms';
    const route = isList ? { role: 'rooms' } : parseRoute(req.url);
    const room = route && rooms.get(route.name);
    const status = !route ? 400
      : !limiters[route.role].allow(ip) ? 429
      : route.role === 'host' ? (room ? (route.token !== room.token && !(route.takeover && activity(room, now()) === 'abandoned') ? 409 : 0) : rooms.size >= MAX_ROOMS ? 503 : 0)
      : route.role === 'join' ? (!room?.host && room?.waiting !== 'resume' ? 404 : room.clients.size >= MAX_CLIENTS_PER_ROOM ? 503 : 0)
      : 0;
    if (status) return socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.alive = true;
      ws.on('pong', () => { ws.alive = true; });
      if (stats) ws.on('message', (msg) => { received.msgs++; received.bytes += msg.length; });
      if (isList) {
        listeners.add(ws);
        ws.on('close', () => listeners.delete(ws));
        return ws.send(listRooms());
      }
      if (route.role === 'host') host(ws, route);
      else if (!room.host) resumeRoom(ws, route.name, room);
      else join(ws, room, route.name);
    });
  });

  const openPeers = (room) => [...room.clients].filter(([, client]) => client.readyState === client.OPEN)
    .map(([id, client]) => ({ id, ws: client }));

  function host(ws, { name, version, locked, token, takeover }) {
    let room = rooms.get(name);
    if (room && token !== room.token) {
      if (!takeover || activity(room, now()) !== 'abandoned') return ws.close(4009, 'room exists'); // (taken over first)
      end(name, room);
      room = null;
    }
    if (room) { // its host back (its old socket may not look dead yet), or its heir
      clearTimeout(room.expiry);
      hostBack(room, openPeers(room));
      const old = room.host;
      for (const client of room.clients.values()) client.due = clearTimeout(client.due); // (it answers again)
      Object.assign(room, { host: ws, version, locked, waiting: null, lastActive: now(), notified: false });
      old?.close(4000, 'replaced');
    } else {
      rooms.set(name, room = { host: ws, version, locked, peers: 0, clients: new Map(), nextId: 1, token: newToken(), parts: [],
        lastActive: now() });
    }
    ws.send(welcome(iceServers, relayData, room.token));
    roomsChanged();
    ws.on('message', (msg, isBinary) => {
      if (!isBinary && isActive(msg.toString())) return touch(room);
      const status = !isBinary && parseStatus(msg.toString());
      if (status) return void (Object.assign(room, withStatus(room, status)), roomsChanged());
      const kept = !isBinary && parseKept(msg.toString());
      if (kept) return void (room.kept = kept);
      const f = isBinary && parseFrame(msg);
      const part = keptPart(f);
      if (part) return void (room.parts[f.id] = Buffer.from(part));
      const client = f && room.clients.get(f.id);
      if (!client) return;
      client.answered = true;
      clearTimeout(client.due);
      client.due = null;
      if (f.type === SIGNAL) client.send(Buffer.from(f.payload).toString());
      else if (f.type === DATA && relayData) client.send(f.payload);
      else if (f.type === CLOSE) client.close(1000, 'closed by host');
    });
    ws.on('close', (code) => room.host === ws && gone(name, room, code));
  }

  function gone(name, room, code) {
    room.host = null;
    Object.assign(room, hostGone(room, openPeers(room), code));
    keepWaiting(name, room);
  }

  // Until its host, its heir or anyone comes back (a paused room's heir that
  // does not leaves it paused again), else it ends.
  function keepWaiting(name, room) {
    if (!room.token) rooms.delete(name);
    else room.expiry = setTimeout(() => (room.waiting === 'host' ? gone(name, room, 1000)
      : (Object.assign(room, room.waiting === 'heir' ? paused(room) : { token: null }), keepWaiting(name, room))), wait[room.waiting]).unref();
    roomsChanged();
  }

  // Its host did not answer client `id` in time (protocol.js, takeOver).
  function frozen(name, room, id) {
    const host = room.host;
    if (!host) return;
    const peers = openPeers(room).map((p) => ({ ...p, answered: p.ws.answered }));
    const next = takeOver(room, peers, id, room.parts.slice(0, room.kept));
    if (!next) return;
    room.host = null;
    host.close(4000, 'replaced');
    Object.assign(room, next);
    keepWaiting(name, room);
  }

  function resumeRoom(ws, name, room) {
    clearTimeout(room.expiry);
    touch(room);
    Object.assign(room, { token: resume(ws, room.parts.slice(0, room.kept)), waiting: 'heir' });
    keepWaiting(name, room);
  }

  function join(ws, room, name) {
    ws.send(welcome(iceServers, relayData));
    const id = room.nextId++;
    room.clients.set(id, ws);
    room.peers++;
    touch(room);
    roomsChanged();
    room.host?.send(frame(OPEN, id));
    let first = true;
    ws.on('message', (msg, isBinary) => {
      if (!isBinary && isActive(msg.toString())) return touch(room);
      if (!isBinary && room.host && asksHost(room, msg.toString(), first) && !ws.due)
        ws.due = setTimeout(() => (ws.due = null, frozen(name, room, id)), answerMs).unref();
      first &&= isBinary;
      if (!isBinary) room.host?.send(frame(SIGNAL, id, msg));
      else if (relayData) room.host?.send(frame(DATA, id, msg));
    });
    ws.on('close', (code) => {
      clearTimeout(ws.due);
      if (!room.clients.delete(id)) return;
      room.peers--;
      roomsChanged();
      room.host?.send(frame(CLOSE, id, String(code)));
    });
  }

  // A seated player did something (protocol.js, "Activity").
  function touch(room) {
    const was = activity(room, now());
    Object.assign(room, { lastActive: now(), notified: false });
    if (was !== 'active') check();
  }

  // The room ends (deleted, taken over, stale): its sockets are told and closed.
  function end(name, room) {
    clearTimeout(room.expiry);
    rooms.delete(name);
    const sockets = [room.host, ...room.clients.values()].filter(Boolean);
    for (const client of room.clients.values()) clearTimeout(client.due);
    Object.assign(room, { host: null, token: null });
    room.clients.clear();
    closeAll(sockets);
    roomsChanged();
  }

  // Tells rooms' players they went idle, ends stale rooms, updates the list.
  function check() {
    let changed = false;
    for (const [name, room] of rooms) {
      const { notify, stale } = activityCheck(room, now());
      if (stale) { end(name, room); continue; }
      if (notify) {
        room.notified = true;
        const text = idleNotice(room, now());
        for (const ws of [room.host, ...room.clients.values()]) if (ws && ws.readyState === ws.OPEN) ws.send(text);
      }
      const shown = activity(room, now());
      changed ||= shown !== room.shown;
      room.shown = shown;
    }
    if (changed) roomsChanged();
  }
  const checker = setInterval(check, checkMs).unref();

  // Drop peers that stopped answering pings (closing a host also closes its room).
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      else { ws.alive = false; ws.ping(); }
    }
  }, heartbeatMs).unref();

  const received = { msgs: 0, bytes: 0 };
  const statsTimer = stats && setInterval(() => {
    console.log(JSON.stringify({ t: Date.now(), rooms: rooms.size, peers: wss.clients.size, ...received }));
    Object.assign(received, { msgs: 0, bytes: 0 });
  }, 1000).unref();

  const closeServer = server.close.bind(server);
  server.close = (callback) => {
    clearInterval(heartbeat);
    clearInterval(checker);
    clearInterval(statsTimer);
    for (const ws of wss.clients) ws.terminate();
    closeServer(callback);
    server.closeAllConnections();
    return server;
  };
  return server;
}

function reply(res, status, body, type = 'text/plain') {
  res.writeHead(status, { 'Content-Type': type }).end(body);
}

function serveStatic(res, root, pathname) {
  let file;
  try { file = path.join(root, path.normalize(decodeURIComponent(pathname))); } catch { return reply(res, 400, 'bad path'); }
  if (!file.startsWith(root)) return reply(res, 403, 'forbidden');
  if (fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) file = path.join(file, 'index.html');
  fs.createReadStream(file)
    .on('error', () => reply(res, 404, 'not found'))
    .on('open', () => res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' }))
    .pipe(res);
}
