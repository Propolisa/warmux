#!/usr/bin/env node
// Online match between two headless Chromium engines (needs the wasm build in
// web/public/engine/): serves the repository with the relay, hosts and joins a
// room through the engine's own menus, plays for a while and reports traffic:
// relay messages/bytes per second and WebRTC bytes on the wire (getStats).
//   node server/e2e/match.mjs [playSeconds=60] [delayMs=0] [jitterMs=0]
// delayMs/jitterMs simulate a one-way network delay on every received message.
// Exits non-zero unless both engines reached the game over a DataChannel.
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createRelay } from '../relay.js';

const [playSeconds = 60, delayMs = 0, jitterMs = 0] = process.argv.slice(2).map(Number);
const root = path.resolve(import.meta.dirname, '../..');
const { chromium } = createRequire(`${root}/package.json`)('playwright');

const received = []; // relay messages per second
const log = console.log;
console.log = (line) => (line.startsWith('{"t"') ? received.push(JSON.parse(line)) : log(line));
const relay = createRelay({ staticDir: root, stats: true }).listen(0);
await once(relay, 'listening');
const base = `http://localhost:${relay.address().port}`;

const problems = []; // engine errors, desyncs, disconnections
const turns = { host: [], guest: [] }; // when each engine started each turn
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--disable-features=WebRtcHideLocalIpsWithMdns'] });
async function open(name) {
  const page = await (await browser.newContext({ viewport: { width: 960, height: 540 } })).newPage();
  page.on('console', (m) => {
    if (m.text().startsWith('Playing team')) turns[name].push(Date.now());
    if (!/error|assert|sync|disconnect/i.test(m.text()) || /Music|GL Driver/.test(m.text())) return;
    problems.push(`[${name}] ${m.text().slice(0, 200)}`);
    log(problems.at(-1));
  });
  await page.addInitScript(() => {
    const Native = RTCPeerConnection;
    window.peerConnections = [];
    window.RTCPeerConnection = class extends Native {
      constructor(config) { super(config); window.peerConnections.push(this); }
    };
  });
  await page.goto(`${base}/scripts/web-harness.html?menu&map=abyss`);
  await page.waitForFunction(() => window.events?.some((e) => e.type === 'ready'));
  await page.evaluate(([delay, jitter]) => {
    Module.netHost = { address: 'match' };
    Object.assign(Module, { netSimDelayMs: delay, netSimJitterMs: jitter });
  }, [delayMs, jitterMs]);
  await page.waitForTimeout(1500);
  await page.mouse.click(409, 215); // main menu: Network Game
  await page.waitForTimeout(1500);
  return page;
}
// Bytes and packets on the wire (DTLS/SCTP included, IP/UDP not) of all peer connections
const wire = (page) => page.evaluate(async () => {
  const sum = { bytesSent: 0, bytesReceived: 0, packetsSent: 0, messagesSent: 0 };
  for (const pc of window.peerConnections) {
    for (const s of (await pc.getStats()).values()) {
      if (s.type === 'transport') for (const k of ['bytesSent', 'bytesReceived', 'packetsSent']) sum[k] += s[k] ?? 0;
      if (s.type === 'data-channel') sum.messagesSent += s.messagesSent ?? 0;
    }
  }
  return sum;
});

const [host, guest] = await Promise.all([open('host'), open('guest')]);
await host.mouse.click(665, 48); await host.waitForTimeout(300); // "Host a game" tab
await host.mouse.click(430, 510); await host.waitForTimeout(3000); // OK: lobby
await guest.mouse.click(600, 89); // "Server address"
for (let i = 0; i < 12; i++) await guest.keyboard.press('Backspace');
await guest.keyboard.type('match');
const lag = 20 * (delayMs + jitterMs); // lobby round trips under simulated delay
await guest.mouse.click(430, 510); await guest.waitForTimeout(5000 + lag); // OK: join
await guest.mouse.click(714, 243); await guest.waitForTimeout(500 + lag); // a different team group
await guest.mouse.click(430, 510); await guest.waitForTimeout(1500 + lag); // ready
await host.mouse.click(430, 510); // start
await host.waitForTimeout(10_000 + lag); // loading

const pages = { host, guest };
const before = { t: Date.now(), host: await wire(host), guest: await wire(guest) };
const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'Enter', ' ']; // walk, aim, jump, fire
for (const end = Date.now() + playSeconds * 1000; Date.now() < end;) {
  for (const page of Object.values(pages)) {
    const key = keys[Math.floor(Math.random() * keys.length)];
    await page.keyboard.down(key); await page.waitForTimeout(250); await page.keyboard.up(key);
  }
}
const seconds = (Date.now() - before.t) / 1000;
const report = { seconds: Math.round(seconds), delayMs, jitterMs }, sent = {};
for (const [name, page] of Object.entries(pages)) {
  const now = await wire(page);
  sent[name] = now.messagesSent - before[name].messagesSent;
  report[name] = Object.fromEntries(Object.keys(now).map((k) => [`${k}PerSecond`, Math.round((now[k] - before[name][k]) / seconds)]));
  await page.screenshot({ path: `${root}/engine/build-web/match-${name}.png` }).catch(() => {});
}
const relayed = received.filter((r) => r.t >= before.t);
report.relayMsgsPerSecond = Math.max(0, ...relayed.map((r) => r.msgs));
// The spectator starts a turn when the frame that ends the previous one reaches it
report.turnLagMs = turns.host.map((t, i) => Math.abs(t - turns.guest[i])).filter((d) => d >= 0);
await browser.close();
relay.close();
log(JSON.stringify(report, null, 1));
// Only the turn master sends frames: both sending means the turn changed
const ok = sent.host > 0 && sent.guest > 0
  && report.relayMsgsPerSecond < 5 && !problems.length
  && Math.max(...report.turnLagMs) < 1000 + 4 * (delayMs + jitterMs);
log(ok ? 'PASS: peer-to-peer match, turns changed, no errors' : 'FAIL');
process.exit(ok ? 0 : 1);
