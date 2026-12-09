import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { CLOSE, DATA, HEADER_SIZE, OPEN, createRelay, frame } from '../relay.js';

let relay, base;
before(async () => {
  relay = createRelay().listen(0);
  await once(relay, 'listening');
  base = `127.0.0.1:${relay.address().port}`;
});
after(() => relay.close());

// Collects binary messages so tests can await them in order.
async function connect(path) {
  const ws = new WebSocket(`ws://${base}${path}`);
  const queue = [], waiters = [];
  ws.on('message', (m) => (waiters.length ? waiters.shift()(m) : queue.push(m)));
  ws.next = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)));
  await once(ws, 'open');
  return ws;
}

const header = (m) => ({ type: m[0], id: m.readUInt32BE(1), body: m.subarray(HEADER_SIZE).toString() });

test('host and two clients exchange data through one room', async () => {
  const host = await connect('/host/arena?version=11.04&locked=1');
  const a = await connect('/join/arena');
  const b = await connect('/join/arena');
  const openA = header(await host.next()), openB = header(await host.next());
  assert.deepEqual([openA.type, openB.type], [OPEN, OPEN]);
  assert.notEqual(openA.id, openB.id);

  const rooms = await (await fetch(`http://${base}/rooms`)).json();
  assert.deepEqual(rooms, [{ name: 'arena', version: '11.04', locked: true, players: 3 }]);

  a.send(Buffer.from('from a'));
  b.send(Buffer.from('from b'));
  assert.deepEqual(header(await host.next()), { type: DATA, id: openA.id, body: 'from a' });
  assert.deepEqual(header(await host.next()), { type: DATA, id: openB.id, body: 'from b' });

  host.send(frame(DATA, openB.id, Buffer.from('to b')));
  assert.equal((await b.next()).toString(), 'to b');

  a.close();
  assert.deepEqual(header(await host.next()), { type: CLOSE, id: openA.id, body: '' });
  host.send(frame(CLOSE, openB.id));
  await once(b, 'close');

  host.close();
  await once(host, 'close');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(await (await fetch(`http://${base}/rooms`)).json(), []);
});

test('rejects unknown rooms, taken names and bad paths', async () => {
  const status = (path) => new Promise((resolve) =>
    new WebSocket(`ws://${base}${path}`).on('unexpected-response', (_, res) => resolve(res.statusCode)));
  assert.equal(await status('/join/nobody'), 404);
  const host = await connect('/host/taken');
  assert.equal(await status('/host/taken'), 409);
  assert.equal(await status('/host/'), 400);
  assert.equal(await status('/other/taken'), 400);
  host.close();
});

test('healthz and CORS', async () => {
  const res = await fetch(`http://${base}/healthz`);
  assert.equal(await res.text(), 'ok');
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
});
