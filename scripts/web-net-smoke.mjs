#!/usr/bin/env node
// Online play end to end in the built client (web/dist, or the directory
// given), two to three headless Chromium players over the local relay
// (server/relay.js, which also serves the client), driven through the page's
// own menus: Online menu, the Vue network lobby (teams, alliance, chat,
// ready, start), a classic game with a few shots, then
//   1. a guest closes its tab mid-game: the host notices within seconds,
//      the guest's teams leave, the game ends with the results;
//   2. a blitz game ends normally and both return to the lobby, play again;
//   3. the host closes its tab mid-game: the guest is told and leaves;
//   4. a host leaves its lobby: the guest is told and back in the Online menu.
//   node scripts/web-net-smoke.mjs [dist=web/dist]
// SHOTS=<dir>: screenshots there. BASE=<url of a served client>: use it
// instead (the relay still runs here). Exits non-zero on any failure.
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createRelay } from '../server/relay.js'

const root = path.resolve(import.meta.dirname, '..')
const dist = path.resolve(process.argv[2] ?? `${root}/web/dist`)
const shots = process.env.SHOTS && path.resolve(process.env.SHOTS)
const { chromium, devices } = createRequire(import.meta.url)('playwright')
if (shots) fs.mkdirSync(shots, { recursive: true })
if (!process.env.BASE && !fs.existsSync(`${dist}/engine/packs.json`)) {
  console.error(`no client with an engine in ${dist} (scripts/build-web.sh, then npm run build -w web)`)
  process.exit(2)
}

const relay = createRelay({ staticDir: process.env.BASE ? undefined : dist }).listen(0)
await once(relay, 'listening')
const port = relay.address().port
const relayUrl = `ws://localhost:${port}`
const base = process.env.BASE ?? `http://localhost:${port}`

const t0 = Date.now()
const timings = {}
const problems = []
const since = (t) => Date.now() - t
const log = (msg) => console.log(`[${(since(t0) / 1000).toFixed(1)}s] ${msg}`)
async function step(name, fn) {
  const t = Date.now()
  log(`${name}...`)
  const r = await fn()
  timings[name] = since(t)
  return r
}

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--disable-features=WebRtcHideLocalIpsWithMdns', '--autoplay-policy=no-user-gesture-required'] })
const DESKTOP = { viewport: { width: 960, height: 540 }, deviceScaleFactor: 2 }
const PHONE = { ...devices['Pixel 7'], deviceScaleFactor: 2 } // landscape is how one plays
PHONE.viewport = { width: PHONE.viewport.height, height: PHONE.viewport.width }

// One player: a fresh profile (rules: the host's Game tab, from its saved setup).
async function player(name, device, rules) {
  const context = await browser.newContext(device)
  if (rules) {
    await context.addInitScript((r) => localStorage.setItem('warmux.setup', JSON.stringify({ map: 'random', mode: 'classic', teams: [], rules: r })), rules)
  }
  const page = await context.newPage()
  page.turns = 0
  page.on('console', (m) => {
    const text = m.text()
    if (text.startsWith('Playing team')) page.turns++
    if (/network peer lost/.test(text)) log(`[${name}] ${text}`)
    // (the engine's stderr is console.error: only what goes wrong counts)
    if (/assert|abort|exception|out of sync|desync|unreachable/i.test(text) && !/Missed assertion "!need_rebuild"/.test(text)) problems.push(`[${name}] ${text.slice(0, 200)}`)
  })
  page.on('pageerror', (e) => problems.push(`[${name}] ${e.message}`))
  page.name = name
  await page.goto(`${base}/?server=${encodeURIComponent(relayUrl)}#online`)
  await page.getByRole('tab', { name: 'Host a game' }).waitFor()
  return page
}
const shot = (page, file) => shots && page.screenshot({ path: `${shots}/${file}.png` })
const ok = (page) => page.getByRole('button', { name: 'OK', exact: true }).last().click()
const lobby = (page) => page.locator('.lobby')
const inGame = (page, timeout = 90_000) => page.locator('.pause-btn').waitFor({ timeout })

async function host(page, room) {
  await page.getByRole('tab', { name: 'Host a game' }).click()
  await page.getByLabel("Player's name?").fill(page.name)
  await page.getByLabel('Game name:').fill(room)
  await ok(page)
  await lobby(page).waitFor({ timeout: 60_000 })
}
async function join(page, room) {
  await page.getByLabel("Player's name?").fill(page.name)
  const option = page.getByRole('option', { name: new RegExp(room) })
  for (let i = 0; !(await option.count()); i++) {
    if (i > 20) throw new Error(`room ${room} not listed`)
    await page.getByRole('button', { name: 'Refresh' }).click()
    await page.waitForTimeout(250)
  }
  await option.click()
  await ok(page)
  await lobby(page).waitFor({ timeout: 60_000 })
}
// The lobby's players as the page shows them: "name ready|not ready|(host)".
const players = (page) => page.locator('.players li').allInnerTexts()
async function until(what, check, timeout = 30_000) {
  for (const end = Date.now() + timeout; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (await check()) return
  throw new Error(`timed out: ${what}`)
}
// Both players ready, the host starts; both reach the game.
async function start(hostPage, guest, { twice = false } = {}) {
  await until('the guest has a team', async () => (await guest.locator('.team:not(.remote)').count()) > 0)
  // Each player's first team asks for alliance 0, as in the original: pick another one.
  const color = (sel) => guest.locator(`${sel} .group`).first().evaluate((e) => e.style.background)
  if (await color('.team:not(.remote)') === await color('.team.remote')) {
    const before = await color('.team:not(.remote)')
    await guest.locator('.team:not(.remote) .group').first().click()
    await until('alliance changed', async () => (await color('.team:not(.remote)')) !== before)
  }
  await ok(guest)
  await ok(guest) // a duplicate: ignored while waiting for the host
  await until('the host sees the guest ready', async () => (await players(hostPage)).some((p) => /\bready\b/.test(p) && !/not ready/.test(p)))
  // twice: a duplicate start command, which must not start the next game by itself
  const button = hostPage.getByRole('button', { name: 'OK', exact: true }).last()
  await (twice ? button.dblclick() : button.click())
  await Promise.all([inGame(hostPage), inGame(guest)])
}
// Everyone presses fire (only the one whose turn it is fires) and walks a bit.
async function play(pages, seconds, done) {
  for (const p of pages) await p.locator('#canvas').focus()
  for (const end = Date.now() + seconds * 1000; ;) {
    if (done && await done()) return
    if (Date.now() > end) {
      if (done) throw new Error(`not over after ${seconds} s`)
      return
    }
    for (const p of pages) {
      await p.keyboard.down(' '); await p.waitForTimeout(400); await p.keyboard.up(' ')
      await p.keyboard.down('ArrowRight'); await p.waitForTimeout(150); await p.keyboard.up('ArrowRight')
    }
  }
}

let failed = false
try {
  // --- round 1: lobby, a classic game, a guest closes its tab -------------------
  const [a, b] = await Promise.all([player('Alice', DESKTOP), player('Bob', PHONE)])
  await step('host and join a room', async () => {
    await host(a, 'smoke-1')
    await join(b, 'smoke-1')
    await until('host sees 2 players', async () => (await players(a)).length === 2)
  })
  await step('lobby: change team and alliance, chat', async () => {
    const mine = b.locator('.team:not(.remote)').first()
    await mine.waitFor()
    const before = await mine.getAttribute('data-team')
    await mine.getByRole('button', { name: /^Team:/ }).click()
    await until('team changed', async () => (await b.locator('.team:not(.remote)').first().getAttribute('data-team')) !== before)
    const group = b.locator('.team:not(.remote) .group').first()
    const color = await group.evaluate((e) => e.style.background)
    await group.click()
    await until('alliance changed', async () => (await group.evaluate((e) => e.style.background)) !== color)
    await until('host sees the guest team', async () => (await a.locator('.team.remote').count()) === 1)
    await b.getByRole('textbox', { name: 'Chat' }).fill('hello from the phone')
    await b.getByRole('textbox', { name: 'Chat' }).press('Enter')
    await until('host reads the chat', async () => (await a.locator('.log').innerText()).includes('hello from the phone'))
  })
  await shot(a, 'lobby-host')
  await shot(b, 'lobby-guest-phone')
  await step('ready, start, load', () => start(a, b))
  await step('play a few turns', async () => {
    await play([a, b], 25)
    log(`turns started: host ${a.turns}, guest ${b.turns}`)
    if (a.turns < 2 || b.turns < 2) throw new Error('no turn change')
  })
  await shot(a, 'game-host')
  const left = Date.now()
  await b.context().close()
  await step('guest closes its tab: the host notices', async () => {
    await a.locator('.left-notice, .podium').first().waitFor({ timeout: 20_000 })
    timings.guestLeftDetectedMs = since(left)
    log(`host noticed the guest leaving after ${timings.guestLeftDetectedMs} ms`)
    await shot(a, 'guest-left-host')
    // Its teams are abandoned: gone at their next turn (Game::Run), so the
    // game ends once the host's turn does; the host fires to end it sooner.
    await play([a], 60, () => a.getByText('Winner', { exact: true }).isVisible())
    await shot(a, 'guest-left-results')
    await ok(a)
    await a.getByRole('tab', { name: 'Host a game' }).waitFor({ timeout: 15_000 }) // alone: back to the Online menu
  })
  await a.context().close()

  // --- round 2: a short game, back to the lobby, again; the host closes its tab --
  const BLITZ = { rules: 'blitz', turnDuration: 10, characterSwitching: 'always', initialEnergy: 100, maxEnergy: 100,
    deathModeDelay: 1200, deathModeDamage: 5, gravity: 30, weapons: {} }
  const [c, d] = await Promise.all([player('Carol', DESKTOP, BLITZ), player('Dave', PHONE)])
  await step('round 2: host and join', async () => { await host(c, 'smoke-2'); await join(d, 'smoke-2') })
  await step('round 2: a blitz game to its end', async () => {
    await start(c, d, { twice: true })
    await Promise.all([c.getByText('Winner', { exact: true }).waitFor({ timeout: 90_000 }), d.getByText('Winner', { exact: true }).waitFor({ timeout: 90_000 })])
  })
  await step('round 2: back to the lobby', async () => {
    await shot(d, 'results-guest-phone')
    await ok(c); await ok(d)
    await Promise.all([lobby(c).waitFor({ timeout: 15_000 }), lobby(d).waitFor({ timeout: 15_000 })])
    await c.waitForTimeout(1500)
    if (await c.locator('.pause-btn').count()) throw new Error('a stale start command started a game')
    await shot(c, 'lobby-again-host')
  })
  await step('round 2: play again', () => start(c, d))
  const gone = Date.now()
  await c.context().close()
  await step('host closes its tab: the guest is told', async () => {
    const told = d.locator('.net-message')
    await told.waitFor({ timeout: 20_000 })
    timings.hostLeftDetectedMs = since(gone)
    log(`guest told after ${timings.hostLeftDetectedMs} ms: ${await told.innerText()}`)
    await shot(d, 'host-left-guest-phone')
    await d.getByRole('tab', { name: 'Host a game' }).waitFor({ timeout: 5_000 })
    await told.click()
    await told.waitFor({ state: 'detached', timeout: 5_000 })
  })

  // --- round 3: the host leaves its lobby ----------------------------------------
  const e = await player('Erin', DESKTOP)
  await step('host leaves the lobby: the guest is told', async () => {
    await host(e, 'smoke-3')
    await join(d, 'smoke-3')
    const t = Date.now()
    await e.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    await e.getByRole('tab', { name: 'Host a game' }).waitFor({ timeout: 10_000 })
    const told = d.locator('.net-message')
    await told.waitFor({ timeout: 20_000 })
    timings.hostLeftLobbyDetectedMs = since(t)
    log(`guest told after ${timings.hostLeftLobbyDetectedMs} ms: ${await told.innerText()}`)
    await d.getByRole('tab', { name: 'Host a game' }).waitFor({ timeout: 5_000 })
    await shot(d, 'host-left-lobby-guest-phone')
  })
} catch (err) {
  failed = true
  console.error(`FAIL: ${err.message}`)
  for (const ctx of browser.contexts()) for (const p of ctx.pages()) await shot(p, `fail-${p.name}`)
}
await browser.close()
relay.close()
timings.totalMs = since(t0)
console.log(JSON.stringify({ timings, problems }, null, 1))
const pass = !failed && !problems.length
console.log(pass ? 'PASS: online play end to end' : 'FAIL')
process.exit(pass ? 0 : 1)
