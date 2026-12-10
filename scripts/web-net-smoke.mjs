#!/usr/bin/env node
// Online play end to end in the built client (web/dist, or the directory
// given), two to three headless Chromium players over the local relay
// (server/relay.js, which also serves the client), driven through the page's
// own menus: Online menu, the Vue network lobby (teams, alliance, chat,
// ready, start), a classic game of three with a few shots, then
//   1. a guest closes its tab mid-game: the others notice within seconds,
//      the guest's teams leave and the game goes on; the other guest closes
//      its tab too: the game ends with the results;
//   2. a blitz game ends normally and both return to the lobby, play again;
//   3. the host closes its tab mid-game: the guest is told and leaves;
//   4. a host leaves its lobby: the guest is told and back in the Online menu;
//   5. a host stops answering (its page frozen): the guest is told the
//      connection was lost.
//   node scripts/web-net-smoke.mjs [dist=web/dist]
// SHOTS=<dir>: screenshots there. BASE=<url of a served client>: use it
// instead (the relay still runs here). RELAY=<wss url>: play over that relay
// (e.g. the public one) instead of the local one. Exits non-zero on any failure.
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
const relayUrl = process.env.RELAY ?? `ws://localhost:${port}`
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
    if (/network peer (lost|left)/.test(text)) log(`[${name}] ${text}`)
    // (the engine's stderr is console.error: only what goes wrong counts)
    if (/assert|abort|exception|out of sync|desync|unreachable/i.test(text)) problems.push(`[${name}] ${text.slice(0, 200)}`)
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
// Every player ready, the host starts; all reach the game.
async function start(hostPage, guests, { twice = false } = {}) {
  for (const guest of guests) {
    await until('the guest has a team', async () => (await guest.locator('.team:not(.remote)').count()) > 0)
    // Each player's first team asks for alliance 0, as in the original: pick another than the host's.
    const color = (team) => team.locator('.group').first().evaluate((e) => e.style.background)
    const mine = guest.locator('.team:not(.remote)').first()
    const hosts = guest.locator('.team.remote', { has: guest.locator('.player', { hasText: hostPage.name }) })
    await until('the guest sees the host team', async () => (await hosts.count()) > 0)
    if (await color(mine) === await color(hosts.first())) {
      const before = await color(mine)
      await mine.locator('.group').click()
      await until('alliance changed', async () => (await color(mine)) !== before)
    }
    await ok(guest)
    await ok(guest) // a duplicate: ignored while waiting for the host
  }
  await until('the host sees the guests ready', async () => (await players(hostPage)).filter((p) => /\bready\b/.test(p) && !/not ready/.test(p)).length === guests.length)
  // twice: a duplicate start command, which must not start the next game by itself
  const button = hostPage.getByRole('button', { name: 'OK', exact: true }).last()
  await (twice ? button.dblclick() : button.click())
  await Promise.all([hostPage, ...guests].map((p) => inGame(p)))
}
// The guest is told why its game ended (App.vue), back in the Online menu;
// the message is dismissed by a click.
async function told(page, from, name, expected) {
  const message = page.locator('.net-message')
  await message.waitFor({ timeout: 20_000 })
  timings[`${name}Ms`] = since(from)
  const text = await message.innerText()
  log(`guest told after ${timings[`${name}Ms`]} ms: ${text}`)
  if (text !== expected) throw new Error(`told "${text}", not "${expected}"`)
  await page.getByRole('tab', { name: 'Host a game' }).waitFor({ timeout: 5_000 })
  await shot(page, name)
  await message.click()
  await message.waitFor({ state: 'detached', timeout: 5_000 })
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
  // --- round 1: lobby, a classic game of three, the guests close their tabs ---------
  const [a, b, f] = await Promise.all([player('Alice', DESKTOP), player('Bob', PHONE), player('Fay', DESKTOP)])
  await step('host and join a room', async () => {
    await host(a, 'smoke-1')
    await join(b, 'smoke-1')
    await join(f, 'smoke-1')
    await until('host sees 3 players', async () => (await players(a)).length === 3)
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
    await until('host sees the guest teams', async () => (await a.locator('.team.remote').count()) === 2)
    await b.getByRole('textbox', { name: 'Chat' }).fill('hello from the phone')
    await b.getByRole('textbox', { name: 'Chat' }).press('Enter')
    await until('host reads the chat', async () => (await a.locator('.log').innerText()).includes('hello from the phone'))
  })
  await shot(a, 'lobby-host')
  await shot(b, 'lobby-guest-phone')
  await step('ready, start, load', () => start(a, [b, f]))
  await step('play a few turns', async () => {
    await play([a, b, f], 20)
    log(`turns started: host ${a.turns}, guests ${b.turns}, ${f.turns}`)
    if (a.turns < 2 || b.turns < 2 || f.turns < 2) throw new Error('no turn change')
  })
  await shot(a, 'game-host')
  const left = Date.now()
  await b.context().close()
  await step('a guest closes its tab: the others notice, the game goes on', async () => {
    await Promise.all([a, f].map((p) => p.locator('.left-notice').waitFor({ timeout: 20_000 })))
    timings.guestLeftDetectedMs = since(left)
    log(`the others noticed the guest leaving after ${timings.guestLeftDetectedMs} ms`)
    for (const p of [a, f]) {
      const text = await p.locator('body').innerText()
      if (!text.includes('Bob left the game') || /\(relay\)|\(\)/.test(text)) throw new Error(`[${p.name}] left notice: ${text}`)
    }
    await shot(f, 'guest-left-other-guest')
    const turns = [a.turns, f.turns]
    await play([a, f], 60, async () => a.turns >= turns[0] + 2 && f.turns >= turns[1] + 2)
    log(`turns since: host ${a.turns - turns[0]}, guest ${f.turns - turns[1]}`)
  })
  const left2 = Date.now()
  await f.context().close()
  await step('the other guest closes its tab: the host notices', async () => {
    await a.locator('.left-notice, .podium').first().waitFor({ timeout: 20_000 })
    log(`host noticed after ${since(left2)} ms`)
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
    await start(c, [d], { twice: true })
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
  await step('round 2: play again', () => start(c, [d]))
  const gone = Date.now()
  await c.context().close()
  await step('host closes its tab: the guest is told', () => told(d, gone, 'host-left-guest-phone', 'The host left the game.'))

  // --- round 3: the host leaves its lobby ----------------------------------------
  const e = await player('Erin', DESKTOP)
  await step('host leaves the lobby: the guest is told', async () => {
    await host(e, 'smoke-3')
    await join(d, 'smoke-3')
    const t = Date.now()
    await e.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    await e.getByRole('tab', { name: 'Host a game' }).waitFor({ timeout: 10_000 })
    await told(d, t, 'host-left-lobby-guest-phone', 'The host left the game.')
  })

  // --- round 4: the host stops answering (as if its network failed) --------------
  await step('host frozen: the guest is told the connection was lost', async () => {
    await host(e, 'smoke-4')
    await join(d, 'smoke-4')
    const cdp = await e.context().newCDPSession(e)
    await cdp.send('Debugger.enable')
    await cdp.send('Debugger.pause') // no heartbeat any more, its sockets stay open
    await told(d, Date.now(), 'connection-lost-guest-phone', 'The connection to the host was lost.')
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
