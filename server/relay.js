// Warmux relay: game rooms over WebSocket (see docs/ARCHITECTURE.md, "Online play").
//
//   WS  /host/<room>?version=<v>&locked=1   create a room; this socket carries every client
//   WS  /join/<room>                         join a room; this socket is a plain byte stream
//   GET /rooms                               [{ name, version, locked, players }]
//   GET /healthz                             "ok"
//   GET /*                                   files from `staticDir`, if given
//
// The host's socket multiplexes its clients. Every binary frame on it starts with
// a 5-byte header: u8 type (OPEN | DATA | CLOSE) and u32 big-endian connection id.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer } from 'ws';

export const OPEN = 1;
export const DATA = 2;
export const CLOSE = 3;
export const HEADER_SIZE = 5;

const ROOM_NAME = /^[\w .-]{1,32}$/;
const MAX_ROOMS = 1000;
const MAX_CLIENTS_PER_ROOM = 15;
const MAX_FRAME = 1 << 20;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.ogg': 'audio/ogg',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};

export function frame(type, id, payload = Buffer.alloc(0)) {
  const buf = Buffer.allocUnsafe(HEADER_SIZE + payload.length);
  buf[0] = type;
  buf.writeUInt32BE(id, 1);
  payload.copy(buf, HEADER_SIZE);
  return buf;
}

// `stats`: log the messages and bytes received per second (to size hosting).
export function createRelay({ staticDir, heartbeatMs = 30_000, stats = false } = {}) {
  const rooms = new Map(); // name -> { host, version, locked, clients: Map<id, ws>, nextId }
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });

  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const { pathname } = new URL(req.url, 'http://relay');
    if (pathname === '/rooms') {
      const list = [...rooms].map(([name, r]) =>
        ({ name, version: r.version, locked: r.locked, players: 1 + r.clients.size }));
      return reply(res, 200, JSON.stringify(list), MIME['.json']);
    }
    if (pathname === '/healthz') return reply(res, 200, 'ok');
    if (staticDir) return serveStatic(res, path.resolve(staticDir), pathname);
    reply(res, 404, 'not found');
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://relay');
    const [, role, rawName = ''] = url.pathname.split('/');
    const name = safeDecode(rawName);
    const room = rooms.get(name);
    const status = !ROOM_NAME.test(name) || (role !== 'host' && role !== 'join') ? 400
      : role === 'host' ? (room ? 409 : rooms.size >= MAX_ROOMS ? 503 : 0)
      : !room ? 404 : room.clients.size >= MAX_CLIENTS_PER_ROOM ? 503 : 0;
    if (status) return socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    wss.handleUpgrade(req, socket, head, (ws) => {
      watchAlive(ws);
      if (stats) ws.on('message', (msg) => { received.msgs++; received.bytes += msg.length; });
      if (role === 'host') host(ws, name, url.searchParams);
      else join(ws, room);
    });
  });

  function host(ws, name, params) {
    if (rooms.has(name)) return ws.close(4009, 'room exists');
    const room = { host: ws, version: params.get('version') ?? '', locked: params.get('locked') === '1',
      clients: new Map(), nextId: 1 };
    rooms.set(name, room);
    ws.on('message', (msg, isBinary) => {
      const client = isBinary && msg.length >= HEADER_SIZE && room.clients.get(msg.readUInt32BE(1));
      if (!client) return;
      if (msg[0] === DATA) client.send(msg.subarray(HEADER_SIZE));
      else if (msg[0] === CLOSE) client.close(1000);
    });
    ws.on('close', () => {
      rooms.delete(name);
      for (const client of room.clients.values()) client.close(1001, 'host left');
    });
  }

  function join(ws, room) {
    const id = room.nextId++;
    room.clients.set(id, ws);
    room.host.send(frame(OPEN, id));
    ws.on('message', (msg, isBinary) => isBinary && room.host.send(frame(DATA, id, msg)));
    ws.on('close', () => room.clients.delete(id) && room.host.send(frame(CLOSE, id)));
  }

  // Drop peers that stopped answering pings (closing a host also closes its room).
  function watchAlive(ws) {
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
  }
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

function safeDecode(text) {
  try { return decodeURIComponent(text); } catch { return ''; }
}

function serveStatic(res, root, pathname) {
  let file = path.join(root, path.normalize(safeDecode(pathname)));
  if (!file.startsWith(root)) return reply(res, 403, 'forbidden');
  if (fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) file = path.join(file, 'index.html');
  fs.createReadStream(file)
    .on('error', () => reply(res, 404, 'not found'))
    .on('open', () => res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' }))
    .pipe(res);
}
