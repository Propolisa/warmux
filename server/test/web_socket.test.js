// Drives the engine's Emscripten JS library (web_socket.js) against the relay,
// the way web_sdlnet.cpp does, with one simulated wasm heap per "browser".
// Node has no WebRTC, so this covers the relayed-data fallback; the WebRTC
// path is covered by the browser match test (e2e/match.mjs).
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { after, before, test } from 'node:test';
import vm from 'node:vm';
import { createRelay } from '../relay.js';

const LIBRARY = new URL('../../engine/lib/warmux/net/web_socket.js', import.meta.url);
const CLOSED = -1, CONNECTING = -2;

let relay, base;
before(async () => {
  relay = createRelay().listen(0);
  await once(relay, 'listening');
  base = `ws://127.0.0.1:${relay.address().port}`;
});
after(() => relay.close());

function browser(Module = {}, globals = {}) {
  const HEAPU8 = new Uint8Array(1 << 16);
  const context = vm.createContext({
    Module, HEAPU8, WebSocket, URL, TextEncoder, TextDecoder, setTimeout, setInterval, clearInterval, queueMicrotask, performance, console,
    fetch, AbortSignal,
    UTF8ToString: (ptr) => new TextDecoder().decode(HEAPU8.subarray(ptr, HEAPU8.indexOf(0, ptr))),
    stringToNewUTF8: (text) => (HEAPU8.set(new TextEncoder().encode(`${text}\0`), 3072), 3072),
    addToLibrary: (lib) => { context.lib = lib; }, ...globals,
  });
  vm.runInContext(fs.readFileSync(LIBRARY, 'utf8'), context);
  context.WxNet = context.lib.$WxNet;
  const net = Object.fromEntries(Object.entries(context.lib)
    .filter(([name]) => name.startsWith('wx_net_') && !name.includes('__'))
    .map(([name, fn]) => [name.slice(7), fn]));
  const put = (text) => (HEAPU8.set(new TextEncoder().encode(`${text}\0`), 1024), 1024);
  return {
    Module, WxNet: context.WxNet, ...net,
    listen: (version) => net.listen(put(version)),
    connect: (address) => net.connect(put(address)),
    send: (h, text) => net.send(h, put(text), text.length),
    failure: () => context.UTF8ToString(net.failure()),
    recv: (h) => {
      const n = net.recv(h, 2048, 4096);
      return n < 0 ? n : new TextDecoder().decode(HEAPU8.subarray(2048, 2048 + n));
    },
  };
}

async function until(check) {
  for (let i = 0; i < 400; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail(`timed out: ${check}`);
}

test('host accepts two browser clients and exchanges data over the relay', async () => {
  const host = browser({ netHost: { address: `${base}/arena`, locked: true } });
  const listener = host.listen('11.04');
  await until(() => host.status(listener) !== CONNECTING);
  assert.equal(host.status(listener), 0);

  const alice = browser();
  const a = alice.connect(`${base}/arena`);
  const bob = browser({ relayUrl: base.replace('ws', 'http') });
  const b = bob.connect('arena');
  await until(() => alice.status(a) === 0 && bob.status(b) === 0);

  await until(() => host.status(listener) === 2);
  const [ha, hb] = [host.accept(listener), host.accept(listener)];
  assert.equal(host.accept(listener), 0);

  const rooms = async () => (await (await fetch(`${base.replace('ws', 'http')}/rooms`)).json()).map(({ lastActive, ...room }) => room);
  assert.deepEqual(await rooms(), [{ name: 'arena', version: '11.04', locked: true, players: 3, running: false, seats: 3, activity: 'active' }]);
  host.room_status(1, 4); // the match runs; a seat more than those connected (a player gone, the AI plays for it)
  await until(async () => (await rooms())[0].running);
  assert.deepEqual(await rooms(), [{ name: 'arena', version: '11.04', locked: true, players: 3, running: true, seats: 4, activity: 'active' }]);

  alice.send(a, 'hello ');
  alice.send(a, 'host');
  await until(() => host.status(ha) === 10);
  assert.equal(host.WxNet.sockets[ha].chunks.length, 1, 'writes of one engine frame go out as one message');
  assert.equal(host.recv(ha), 'hello host');
  assert.equal(host.recv(ha), '');

  host.send(hb, 'hi bob');
  await until(() => bob.status(b) > 0);
  assert.equal(bob.recv(b), 'hi bob');

  alice.close(a);
  await until(() => host.status(ha) === CLOSED);
  assert.equal(host.recv(ha), CLOSED);
  host.close(ha);

  host.close(listener); // stop accepting; the room lives while bob is connected
  const carol = browser();
  const c = carol.connect(`${base}/arena`);
  await until(() => carol.status(c) === CLOSED);

  host.close(hb);
  await until(() => bob.status(b) === CLOSED);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await (await fetch(`${base.replace('ws', 'http')}/rooms`)).json(), []);
});

test('a host whose relay socket drops hosts its room again, its clients kept', async () => {
  const host = browser({ netHost: { address: `${base}/again`, locked: false } });
  host.WxNet.RECONNECT_MS = 10;
  const listener = host.listen('11.04');
  await until(() => host.status(listener) === 0);
  const guest = browser();
  guest.connect(`${base}/again`);
  await until(() => host.status(listener) === 1);
  const dropped = host.WxNet.room.ws;
  dropped.close(4000, 'dropped'); // neither a leave (1000) nor a page gone (1001)
  await until(() => guest.WxNet.host.hostLost);
  await until(() => host.WxNet.room?.ws !== dropped && !guest.WxNet.host.hostLost);
  assert.equal(host.status(listener), 1, 'still hosting');
  host.leave(); // on purpose: the room goes to its heir at once
  await until(() => guest.WxNet.host.hostLeft);
});

test('joining a missing room fails', async () => {
  const lost = browser();
  const h = lost.connect(`${base}/nowhere`);
  await until(() => lost.status(h) === CLOSED);
  assert.equal(lost.send(h, 'x'), CLOSED);
  assert.equal(lost.failure(), 'no-room');
});

// A relay that carries no data (as on Cloudflare) and a WebRTC link that never
// opens: the join fails as unreachable, and nothing of it is left open.
test('a host WebRTC cannot reach, with no relayed fallback, is unreachable', async () => {
  const signaling = createRelay({ relayData: false }).listen(0);
  await once(signaling, 'listening');
  const url = `ws://127.0.0.1:${signaling.address().port}`;
  const pcs = [];
  class RTCPeerConnection { // its channel never opens
    constructor() { pcs.push(this); }
    createDataChannel() { return {}; }
    addEventListener() {}
    async createOffer() { return { type: 'offer', sdp: '' }; }
    async createAnswer() { return { type: 'answer', sdp: '' }; }
    async setLocalDescription(d) { this.localDescription = d; }
    async setRemoteDescription() {}
    async addIceCandidate() {}
    close() { this.closed = true; }
  }
  const host = browser({ netHost: { address: `${url}/far`, locked: false } }, { RTCPeerConnection });
  const listener = host.listen('11.04');
  await until(() => host.status(listener) === 0);

  const guest = browser({}, { RTCPeerConnection });
  guest.WxNet.RTC_TIMEOUT_MS = 50;
  const g = guest.connect(`${url}/far`);
  await until(() => guest.status(g) === CLOSED);
  assert.equal(guest.failure(), 'unreachable');
  await until(() => guest.WxNet.sockets[g].ws.readyState === 3);
  await until(() => host.WxNet.room.peers.size === 0);
  assert.ok(pcs.length === 2 && pcs.every((pc) => pc.closed), 'no WebRTC connection left on either side');
  host.close(listener);
  signaling.close();
});
