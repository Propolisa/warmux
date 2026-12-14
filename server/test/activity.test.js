// Rooms' activity (protocol.js, "Activity"): active, idle, abandoned, stale,
// with a fake clock, in the rules and through the Node relay.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { ABANDON_MS, ACTIVE, IDLE_MS, STALE_MS, activity, activityCheck, activityDue } from '../protocol.js';
import { createRelay } from '../relay.js';

const MIN = 60_000;

test('a room is active, then idle, then abandoned unless it has a password', () => {
  const open = { lastActive: 0, locked: false }, locked = { lastActive: 0, locked: true };
  assert.equal(activity(open, IDLE_MS - 1), 'active');
  assert.equal(activity(open, IDLE_MS), 'idle');
  assert.equal(activity(open, ABANDON_MS - 1), 'idle');
  assert.equal(activity(open, ABANDON_MS), 'abandoned');
  assert.equal(activity(locked, ABANDON_MS), 'idle');
  assert.equal(activity(locked, 10 * STALE_MS), 'idle');
});

test('the relay is due when a room turns idle, abandoned, then stale', () => {
  const open = { lastActive: 0, locked: false };
  assert.equal(activityDue(open, 0), IDLE_MS);
  assert.equal(activityDue(open, IDLE_MS), ABANDON_MS);
  assert.equal(activityDue(open, ABANDON_MS), STALE_MS);
  assert.equal(activityDue({ ...open, locked: true }, IDLE_MS), STALE_MS);
  assert.equal(activityDue({ ...open, waiting: 'resume' }, ABANDON_MS), Infinity); // a paused room waits PAUSE_MS
});

test('idle players are told once, and a room ends once stale but not while paused', () => {
  const room = { lastActive: 0 };
  assert.deepEqual(activityCheck(room, IDLE_MS - 1), { notify: false, stale: false });
  assert.deepEqual(activityCheck(room, IDLE_MS), { notify: true, stale: false });
  assert.deepEqual(activityCheck({ ...room, notified: true }, IDLE_MS), { notify: false, stale: false });
  assert.deepEqual(activityCheck({ ...room, notified: true }, STALE_MS), { notify: false, stale: true });
  assert.deepEqual(activityCheck({ ...room, notified: true, waiting: 'resume' }, STALE_MS), { notify: false, stale: false });
});

let relay, base, clock = 0;
const later = (ms) => { clock += ms; };
before(async () => {
  relay = createRelay({ now: () => clock, checkMs: 10 }).listen(0);
  await once(relay, 'listening');
  base = `127.0.0.1:${relay.address().port}`;
});
after(() => relay.close());

async function connect(path) {
  const ws = new WebSocket(`ws://${base}${path}`);
  const queue = [], waiters = [];
  ws.on('message', (m) => (waiters.length ? waiters.shift()(m.toString()) : queue.push(m.toString())));
  ws.next = () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r)));
  ws.closed = once(ws, 'close').then(([code]) => code);
  await once(ws, 'open');
  await ws.next(); // welcome
  return ws;
}
const info = async (name) => (await (await fetch(`http://${base}/rooms`)).json()).find((r) => r.name === name);
const until = async (ok) => { while (!(await ok())) await new Promise((r) => setTimeout(r, 10)); };
const remove = (name) => fetch(`http://${base}/close/${name}`, { method: 'POST' }).then((r) => r.status);
const hosts = [];
// A host's attempt: 'taken' (welcomed), or the HTTP status or close code refusing it.
const hostStatus = (path) => new Promise((resolve) => {
  const ws = new WebSocket(`ws://${base}${path}`);
  ws.on('unexpected-response', (_, res) => resolve(res.statusCode));
  ws.once('message', () => (resolve('taken'), hosts.push(ws)));
  ws.once('close', (code) => resolve(code));
});

test('players hear their room went idle, and any activity makes it active again', async () => {
  const host = await connect('/host/quiet?version=1');
  const peer = await connect('/join/quiet');
  await host.next(); // its peer's OPEN
  later(IDLE_MS);
  const told = JSON.parse(await host.next());
  assert.deepEqual(told, { type: 'idle', lastActive: clock - IDLE_MS, abandonAt: clock - IDLE_MS + ABANDON_MS, now: clock });
  assert.deepEqual(JSON.parse(await peer.next()), told);
  assert.equal((await info('quiet')).activity, 'idle');
  peer.send(ACTIVE); // kept by the relay, not sent to its host
  await until(async () => (await info('quiet')).activity === 'active');
  assert.equal((await info('quiet')).lastActive, clock);
  later(IDLE_MS); // told again
  assert.equal(JSON.parse(await host.next()).type, 'idle');
  host.close(1000);
  peer.close(1000);
});

test('an abandoned public room is deleted or taken over by the first who asks', async () => {
  const host = await connect('/host/ghost?version=1');
  const peer = await connect('/join/ghost');
  await host.next();
  assert.equal(await remove('ghost'), 409); // not abandoned yet
  
  assert.equal(await hostStatus('/host/ghost?version=1&takeover=1'), 409);
  later(ABANDON_MS);
  await until(async () => (await info('ghost')).activity === 'abandoned');
  assert.equal(await remove('ghost'), 200); 
  assert.equal(await remove('ghost'), 404); // the second one is refused
  for (const ws of [host, peer]) {
    while (JSON.parse(await ws.next()).type !== 'closed');
    assert.equal(await ws.closed, 4001);
  }
  assert.equal(await info('ghost'), undefined);

  const old = await connect('/host/ghost?version=1'); 
  later(ABANDON_MS);
  const outcomes = await Promise.all([hostStatus('/host/ghost?version=2&takeover=1'), hostStatus('/host/ghost?version=3&takeover=1')]);
  assert.equal(outcomes.filter((o) => o === 'taken').length, 1); // refused: 409 at once, or 4009 once the first took it
  assert.ok(outcomes.every((o) => ['taken', 409, 4009].includes(o)));
  assert.equal(await old.closed, 4001); 
  assert.equal(await remove('ghost'), 409); // its new host's room
  for (const ws of hosts.splice(0)) ws.close(1000);
});

test('a password room is never abandoned, but ends once stale', async () => {
  const host = await connect('/host/vault?version=1&locked=1');
  later(ABANDON_MS);
  await until(async () => (await info('vault')).activity === 'idle');
  assert.equal(await remove('vault'), 409);
  assert.equal(await hostStatus('/host/vault?version=1&takeover=1'), 409);
  later(STALE_MS);
  assert.equal(await host.closed, 4001);
  assert.equal(await info('vault'), undefined);
});

test('a paused room no one comes back to is abandoned', async () => {
  const host = await connect('/host/left?version=1');
  const peer = await connect('/join/left');
  await host.next();
  host.send('{"type":"status","running":true,"seats":2}');
  host.send('{"type":"kept","parts":1}');
  await until(async () => (await info('left'))?.running);
  peer.close(1000);
  await until(async () => (await info('left'))?.players === 1);
  host.close(1000);
  await until(async () => (await info('left'))?.players === 0);
  later(STALE_MS); // a paused room waits PAUSE_MS, not STALE_MS
  await until(async () => (await info('left'))?.activity === 'abandoned');
  assert.equal(await remove('left'), 200);
  assert.equal(await info('left'), undefined);
});
