#!/usr/bin/env node
// A guest that cannot reach its host, in the built client (web/dist, or the
// directory given): the local relay carries no data, as the Cloudflare one,
// and the guest's browser blocks WebRTC (its ICE candidates never leave).
// It must see "Connecting to..." and then why it can't join, back in the
// Online menu, never a lobby without its host. Another guest, whose WebRTC
// works, joins the same host and is told who hosts by name. About 30 s.
//   node scripts/web-net-unreachable.mjs [dist=web/dist]
// SHOTS=<dir>: screenshots there. RELAY=<ws url>: signal through that relay
// instead (e.g. `wrangler dev` in server/, the Cloudflare one, which carries
// no data either). Exits non-zero on any failure.
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createRelay } from '../server/relay.js'

const root = path.resolve(import.meta.dirname, '..')
const dist = path.resolve(process.argv[2] ?? `${root}/web/dist`)
const shots = process.env.SHOTS && path.resolve(process.env.SHOTS)
const { chromium } = createRequire(import.meta.url)('playwright')
if (shots) fs.mkdirSync(shots, { recursive: true })
if (!fs.existsSync(`${dist}/engine/packs.json`)) {
  console.error(`no client with an engine in ${dist} (scripts/build-web.sh, then npm run build -w web)`)
  process.exit(2)
}

const relay = createRelay({ staticDir: dist, relayData: false }).listen(0)
await once(relay, 'listening')
const base = `http://localhost:${relay.address().port}`
const relayUrl = process.env.RELAY ?? `ws://localhost:${relay.address().port}`
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--disable-features=WebRtcHideLocalIpsWithMdns'] })
const t0 = Date.now()
const log = (msg) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`)
const shot = (page, file) => shots && page.screenshot({ path: `${shots}/${file}.png` })

// WebRTC as behind two strict NATs: no candidate is sent or received.
function blockWebRTC() {
  const strip = (d) => d && { type: d.type, sdp: d.sdp.replace(/^a=candidate.*\r\n/gm, '') }
  globalThis.RTCPeerConnection = class extends RTCPeerConnection {
    set onicecandidate(f) {}
    addIceCandidate() { return Promise.resolve() }
    setRemoteDescription(d) { return super.setRemoteDescription(strip(d)) }
    get localDescription() { return strip(super.localDescription) }
  }
}

async function player(name, blocked) {
  const context = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 2 })
  if (blocked) await context.addInitScript(blockWebRTC)
  const page = await context.newPage()
  page.name = name
  page.on('pageerror', (e) => problems.push(`[${name}] ${e.message}`))
  await page.goto(`${base}/?server=${encodeURIComponent(relayUrl)}#online`, { timeout: 60_000 })
  await page.getByRole('tab', { name: 'Host a game' }).waitFor({ timeout: 60_000 })
  await page.getByLabel("Player's name?").fill(name)
  return page
}
const ok = (page) => page.getByRole('button', { name: 'OK', exact: true }).last().click()
async function join(page, room) {
  const option = page.getByRole('option', { name: new RegExp(room) })
  for (let i = 0; !(await option.count()); i++) {
    if (i > 20) throw new Error(`room ${room} not listed`)
    await page.getByRole('button', { name: 'Refresh' }).click()
    await page.waitForTimeout(250)
  }
  await option.click()
  await ok(page)
}

const problems = []
let failed = false
try {
  const [alice, bob, carol] = await Promise.all([player('Alice'), player('Bob', true), player('Carol')])
  await alice.getByRole('tab', { name: 'Host a game' }).click()
  await alice.getByLabel('Game name:').fill('far')
  await ok(alice)
  await alice.locator('.lobby').waitFor({ timeout: 60_000 })

  log('a guest whose WebRTC is blocked joins...')
  const start = Date.now()
  await join(bob, 'far')
  await bob.getByText('Connecting to far...').waitFor({ timeout: 10_000 })
  await shot(bob, 'connecting')
  const message = bob.locator('.net-message')
  await message.waitFor({ timeout: 30_000 })
  const text = await message.innerText()
  log(`told after ${Date.now() - start} ms: ${text}`)
  if (!text.startsWith("Can't reach the host: your network or the host's blocks direct connections")) throw new Error(`told: ${text}`)
  if (await bob.locator('.lobby').count()) throw new Error('a lobby opened')
  await bob.getByRole('tab', { name: 'Host a game' }).waitFor({ timeout: 5_000 }) // back in the Online menu
  await shot(bob, 'unreachable')

  log('a guest whose WebRTC works joins...')
  await join(carol, 'far')
  await carol.locator('.lobby').waitFor({ timeout: 30_000 })
  const players = async (page) => (await page.locator('.players li').allInnerTexts()).map((p) => p.replace(/\s+/g, ' '))
  for (let i = 0; (await players(alice)).length !== 2; i++) {
    if (i > 50) throw new Error(`host's players: ${await players(alice)}`)
    await alice.waitForTimeout(100)
  }
  if (!(await players(carol)).includes('Alice (host)')) throw new Error(`guest's players: ${await players(carol)}`)
  const chat = await carol.locator('.log').innerText()
  if (!chat.includes('Alice just connected') || chat.includes('Unnamed')) throw new Error(`guest's chat: ${chat}`)
  await shot(carol, 'guest-lobby')
  log(`the host sees ${(await players(alice)).join(' | ')}; the guest's chat names it`)
} catch (err) {
  failed = true
  console.error(`FAIL: ${err.message}`)
  for (const ctx of browser.contexts()) for (const p of ctx.pages()) await shot(p, `fail-${p.name}`)
}
await browser.close()
relay.close()
const pass = !failed && !problems.length
console.log(problems.join('\n'))
console.log(pass ? 'PASS: an unreachable host is told, a reachable one named' : 'FAIL')
process.exit(pass ? 0 : 1)
