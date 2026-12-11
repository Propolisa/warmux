// Protocol tests, run against the Node relay, or against any deployment
// (e.g. `npx wrangler dev`) with RELAY_URL=http://host:port (signaling only).
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { CLOSE, DATA, OPEN, SIGNAL, frame, parseFrame } from '../protocol.js';
import { createRelay } from '../relay.js';

const remote = process.env.RELAY_URL;
let relay, base;
before(async () => {
  if (remote) return (base = remote.replace(/^http/, 'ws'));
  relay = createRelay({ limits: { host: 17, join: 60, rooms: 60 }, waitMs: { host: 500 } }).listen(0); // tests make 17 host attempts
  await once(relay, 'listening');
  base = `ws://127.0.0.1:${relay.address().port}`;
});
after(() => relay?.close());
const http = (path) => fetch(`${base.replace(/^ws/, 'http')}${path}`);
const unique = (name) => `${name}-${process.pid}-${Date.now() % 100000}`;

// Queues messages (text as strings, binary as frames) so tests can await them in order.
async function connect(path) {
  const ws = new WebSocket(`${base}${path}`);
  const queue = [], waiters = [];
  ws.on('message', (m, isBinary) => {
    const msg = isBinary ? m : m.toString();
    waiters.length ? waiters.shift()(msg) : queue.push(msg);
  });
  ws.next = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)));
  await once(ws, 'open');
  ws.welcome = JSON.parse(await ws.next());
  return ws;
}
const read = async (host) => {
  const f = parseFrame(await host.next());
  return { type: f.type, id: f.id, body: Buffer.from(f.payload).toString() };
};
const status = (path) => new Promise((resolve) =>
  new WebSocket(`${base}${path}`).on('unexpected-response', (_, res) => resolve(res.statusCode)));

test('host and two peers signal (and relay data) through one room', async () => {
  const room = unique('arena');
  const list = await connect('/rooms'); // the room list is pushed on change
  const host = await connect(`/host/${room}?version=11.04&locked=1`);
  assert.equal(host.welcome.type, 'welcome');
  assert.ok(host.welcome.iceServers.length);
  const a = await connect(`/join/${room}`);
  const b = await connect(`/join/${room}`);
  const openA = await read(host), openB = await read(host);
  assert.deepEqual([openA.type, openB.type], [OPEN, OPEN]);
  assert.notEqual(openA.id, openB.id);

  const rooms = await (await http('/rooms')).json();
  assert.deepEqual(rooms.find((r) => r.name === room), { name: room, version: '11.04', locked: true, players: 3, running: false, seats: 3 });
  let pushed;
  do pushed = JSON.parse(await list.next());
  while (pushed.find((r) => r.name === room)?.players !== 3);

  // Its match runs, with a seat more than those connected (a player gone, the AI plays for it)
  host.send('{"type":"status","running":true,"seats":4}');
  do pushed = JSON.parse(await list.next());
  while (!pushed.find((r) => r.name === room)?.running);
  assert.deepEqual(pushed.find((r) => r.name === room), { name: room, version: '11.04', locked: true, players: 3, running: true, seats: 4 });
  host.send('{"type":"status","running":"yes","seats":4}'); // ignored

  a.send('{"sdp":"offer"}');
  assert.deepEqual(await read(host), { type: SIGNAL, id: openA.id, body: '{"sdp":"offer"}' });
  host.send(frame(SIGNAL, openA.id, '{"sdp":"answer"}'));
  assert.equal(await a.next(), '{"sdp":"answer"}');

  if (b.welcome.relayData) {
    b.send(Buffer.from('from b'));
    assert.deepEqual(await read(host), { type: DATA, id: openB.id, body: 'from b' });
    host.send(frame(DATA, openB.id, Buffer.from('to b')));
    assert.equal((await b.next()).toString(), 'to b');
  }

  a.close(1000);
  assert.deepEqual(await read(host), { type: CLOSE, id: openA.id, body: '1000' }); // with its close code
  host.send(frame(CLOSE, openB.id));
  await once(b, 'close');

  host.close();
  do pushed = JSON.parse(await list.next());
  while (pushed.some((r) => r.name === room));
  list.close();
});

test('the earliest joined peer takes over a room its host left', async () => {
  const room = unique('migrate');
  const host = await connect(`/host/${room}?version=11.04&locked=1`);
  const a = await connect(`/join/${room}`);
  const b = await connect(`/join/${room}`);
  await read(host); await read(host); // both OPEN
  const closed = (ws) => new Promise((resolve) => ws.on('close', (code, reason) => resolve(reason.toString())));
  const reasons = [closed(a), closed(b)];
  host.close(1000, 'host left'); // on purpose (or 1001, the page went away): at once
  const heir = JSON.parse(await a.next()), other = JSON.parse(await b.next());
  assert.equal(heir.type, 'host-left');
  assert.match(heir.token, /\S{16}/);
  assert.deepEqual(other, { type: 'host-left' });
  assert.deepEqual(await Promise.all(reasons), ['host left', 'host left']);

  // Listed meanwhile, with its lock; only the heir may host it.
  assert.equal((await (await http('/rooms')).json()).find((r) => r.name === room)?.locked, true);
  assert.equal(await status(`/join/${room}`), 404);
  assert.equal(await status(`/host/${room}?token=nope`), 409);
  assert.equal(await status(`/host/${room}?token=${host.welcome.token}`), 409, 'its old host is no more');
  const next = await connect(`/host/${room}?version=11.04&locked=1&token=${heir.token}`);
  const c = await connect(`/join/${room}`);
  assert.equal((await read(next)).type, OPEN);
  c.close();
  assert.equal((await read(next)).type, CLOSE);
  next.close();
  for (let i = 0; i < 50 && (await (await http('/rooms')).json()).some((r) => r.name === room); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(!(await (await http('/rooms')).json()).some((r) => r.name === room), 'gone once its last host left alone');
});

test('a host that drops keeps its room and its peers until it is back', async () => {
  const room = unique('drop');
  const host = await connect(`/host/${room}?version=11.04&locked=0`);
  assert.match(host.welcome.token, /\S{16}/);
  const a = await connect(`/join/${room}`);
  const { id } = await read(host);
  host.terminate(); // no close frame: a network lost (1006)
  assert.deepEqual(JSON.parse(await a.next()), { type: 'host-lost' });
  assert.equal(await status(`/join/${room}`), 404);
  assert.equal(await status(`/host/${room}`), 409);

  const back = await connect(`/host/${room}?version=11.04&locked=0&token=${host.welcome.token}`);
  assert.equal(back.welcome.token, host.welcome.token);
  assert.deepEqual(JSON.parse(await a.next()), { type: 'host-back' });
  a.send('{"candidate":"c"}');
  assert.deepEqual(await read(back), { type: SIGNAL, id, body: '{"candidate":"c"}' });
  // A host back before its old socket looks dead takes its place.
  const again = await connect(`/host/${room}?version=11.04&locked=0&token=${host.welcome.token}`);
  await once(back, 'close');
  a.close(1000);
  assert.deepEqual(await read(again), { type: CLOSE, id, body: '1000' }, 'a peer that left (a dropped one says 1006)');
  again.close(1000);
});

test('a dropped host that does not come back leaves its room to its heir', { skip: !!remote }, async () => {
  const room = unique('gone');
  const host = await connect(`/host/${room}`);
  const a = await connect(`/join/${room}`);
  await read(host);
  host.terminate();
  assert.deepEqual(JSON.parse(await a.next()), { type: 'host-lost' });
  const heir = JSON.parse(await a.next()); // after waitMs.host
  assert.equal(heir.type, 'host-left');
  assert.equal(await status(`/host/${room}?token=${host.welcome.token}`), 409);
  (await connect(`/host/${room}?token=${heir.token}`)).close(1000);
});

test('rejects unknown rooms, taken names and bad paths', async () => {
  const room = unique('taken');
  assert.equal(await status(`/join/${unique('nobody')}`), 404);
  const host = await connect(`/host/${room}`);
  assert.equal(await status(`/host/${room}`), 409);
  assert.equal(await status('/host/'), remote ? 404 : 400);
  host.close();
});

test('limits rooms created per IP and minute', { skip: !!remote }, async () => {
  for (let i = 0; i < 3; i++) (await connect(`/host/${unique(`r${i}`)}`)).close();
  assert.equal(await status(`/host/${unique('one-too-many')}`), 429);
});

test('healthz and CORS', async () => {
  const res = await http('/healthz');
  assert.equal(await res.text(), 'ok');
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
});
