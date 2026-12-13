#!/usr/bin/env node
// Online play end to end in the built client (web/dist, or the directory
// given), two to three headless Chromium players over the local relay
// (server/relay.js, which also serves the client), driven through the page's
// own menus: Online menu, the Vue network lobby (teams, alliance, chat,
// ready, start; the host's room has a password, the guests join it by its
// invite link), a classic game of three with a few shots, not waiting for
// away players (Game tab); a guest hides its page for a while: back, it warps
// to the present within 2 s; then
//   1. a guest closes its tab mid-game: the others notice within seconds,
//      the guest's teams leave and the game goes on; the other guest closes
//      its tab too: the game ends with the results;
//   2. the host picks the map and a blitz game of 10 s turns in its lobby
//      (Game tab), the guest sees both (read-only); the game, under them,
//      ends normally and both return to the lobby, play again; the guest
//      hides its page: the game waits for it (the host is told, its clock
//      stands still) until it is back;
//      the host, which chose that the AI plays for it when away, closes its
//      tab mid-game: the guest hosts the match as it runs, the AI playing
//      the host's teams, to its end; alone, back to the Online menu, it
//      hosts the room again;
//   3. two players join it (one with two teams: named once); the host starts
//      a vote to kick one out, the other votes no: a tie, the host's way: out
//      it goes, told so, and joins again; the host's OK
//      fails (its Game tab has no valid rules): it is told why; the host leaves
//      its lobby: the earliest joined is the new host, the other rejoins
//      it, both are told, and a game starts under the new host;
//   4. that host stops answering (its page frozen, as a phone's in the
//      background): the guest is told it lost connection and waits, it comes
//      back and the game goes on; its relay socket drops (no leave): the
//      relay keeps its room and its guest, it hosts the room again and the
//      game goes on. (A host that closes its tab migrates at once: round 2.)
//      The guest pauses, saying the AI plays for it when it is away: after
//      the grace the host's AI plays its turn; back, it plays the next.
//   0. a host starts alone: the match waits for friends (its clock stands
//      still); with its page hidden, a friend opens the invite link: the host's
//      title and a notification say so; back, the friend joins the match; the
//      host's page hidden, then frozen (a phone's in the background), the
//      relay hands the room to the friend, who hosts the match, waiting for
//      the host's teams; awake, the old host rejoins it as a player;
//   node scripts/web-net-smoke.mjs [dist=web/dist]
// SHOTS=<dir>: screenshots there. BASE=<url of a served client>: use it
// instead (the relay still runs here). RELAY=<wss url>: play over that relay
// (e.g. the public one) instead of the local one. VERBOSE=1: log every console
// line of the players. Exits non-zero on any failure.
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

// One player: a fresh profile (setup: its saved game setup, e.g. the Game tab's rules).
async function player(name, device, setup) {
  const context = await browser.newContext(device)
  await context.addInitScript(() => { // its WebSockets, to drop one (round 4)
    const Socket = WebSocket
    window.sockets = []
    window.WebSocket = class extends Socket { constructor(...args) { super(...args); window.sockets.push(this) } }
  })
  await context.addInitScript(() => { // the system notifications it is shown (notify.ts), allowed when asked
    window.notified = []
    const shown = (title, options) => window.notified.push(`${title}: ${options?.body}`)
    window.Notification = class { static permission = 'default'
      static async requestPermission() { return (this.permission = 'granted') }
      constructor(title, options) { shown(title, options) } close() {} }
    if (window.ServiceWorkerRegistration) ServiceWorkerRegistration.prototype.showNotification = async (title, options) => shown(title, options)
  })
  if (setup) {
    await context.addInitScript((s) => localStorage.setItem('warmux.setup', JSON.stringify({ map: 'random', mode: 'classic', teams: [], ...s })), setup)
  }
  // Drawn in software (not "Remastered", "Quality" Medium): three emulated GPUs would starve the
  // runner's CPU. Drawing never touches the simulation (Game::CallDraw asserts it; web-smoke.mjs draws on the GPU).
  await context.addInitScript(() => localStorage.getItem('warmux.settings') || localStorage.setItem('warmux.settings', JSON.stringify({ graphics: 'medium', remastered: false })))
  const page = await context.newPage()
  page.turns = 0
  page.on('console', (m) => {
    const text = m.text()
    if (text.startsWith('Playing team')) page.turns++
    if (process.env.VERBOSE || /network peer (lost|left|dropped)/.test(text)) log(`[${name}] ${text}`)
    // (the engine's stderr is console.error: only what goes wrong counts)
    if (/assert|abort|exception|out of sync|wrong sync|desync|unreachable/i.test(text)) problems.push(`[${name}] ${text.slice(0, 200)}`)
  })
  page.on('pageerror', (e) => problems.push(`[${name}] ${e.message}`))
  page.name = name
  await page.goto(`${base}/?server=${encodeURIComponent(relayUrl)}#online`, { timeout: 60_000 })
  await page.getByRole('tab', { name: 'Host a game' }).waitFor({ timeout: 60_000 }) // slow on a busy runner
  return page
}
const shot = (page, file) => shots && page.screenshot({ path: `${shots}/${file}.png` })
const ok = (page) => page.getByRole('button', { name: 'OK', exact: true }).last().click()
const lobby = (page) => page.locator('.lobby')
const HIDDEN_S = 6 // a guest hides its page that long (round 1)
const inGame = (page, timeout = 90_000) => page.locator('.pause-btn').waitFor({ timeout })
// What the browser does when a page is hidden or shown (SDL: SDL_WINDOWEVENT_HIDDEN/SHOWN).
const hide = (page, hidden) => page.evaluate((hidden) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
  document.hasFocus = () => !hidden
  document.dispatchEvent(new Event('visibilitychange'))
}, hidden)
// The game's clock (the bar's), in seconds.
const clock = async (page) => {
  const [m, s] = (await page.locator('.bar .clock .global').first().innerText()).split(':').map(Number)
  return m * 60 + s
}

async function host(page, room, locked = false) {
  await page.getByRole('tab', { name: 'Host a game' }).click()
  await page.getByLabel("Player's name?").fill(page.name)
  await page.getByLabel('Game name:').fill(room)
  if (locked) await page.getByRole('checkbox', { name: 'Password:' }).check() // a generated password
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
// The invite link a player copies in its lobby.
async function inviteLink(page) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: 'Invite' }).click()
  await page.getByText('Link copied').waitFor()
  return page.evaluate(() => navigator.clipboard.readText())
}
// A guest opens it: in the lobby at once with a saved name, else after giving one.
async function joinByLink(page, link, named) {
  if (named) await page.getByLabel("Player's name?").fill(page.name)
  await page.goto(link)
  if (!named) {
    await page.getByLabel("Player's name?").fill(page.name)
    await ok(page)
  }
  await lobby(page).waitFor({ timeout: 60_000 })
  if (page.url().includes('password')) throw new Error(`[${page.name}] password left in ${page.url()}`)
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
    const color = (team) => team.locator('.alliance .dot').first().textContent() // its alliance's number
    const mine = guest.locator('.team:not(.remote)').first()
    const hosts = guest.locator('.team.remote', { has: guest.locator('.player', { hasText: hostPage.name }) })
    await until('the guest sees the host team', async () => (await hosts.count()) > 0)
    if (await color(mine) === await color(hosts.first())) {
      const before = await color(mine)
      await mine.locator('.alliance').click()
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
// The lobby's banner (and first chat line) after its host left.
async function migrated(page, expected) {
  const banner = page.locator('.lobby p.host-notice')
  await banner.waitFor({ timeout: 30_000 })
  await until(`${page.name} told "${expected}"`, async () => (await banner.innerText()) === expected, 10_000)
  if ((await page.locator('.log li').first().innerText()) !== expected) throw new Error(`[${page.name}] no chat line "${expected}"`)
  log(`[${page.name}] ${expected}`)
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

// The turn passes: only its player fires (others firing would spend the next
// turn before it is seen), until the next turn starts.
async function passTurn(pages) {
  const turn = pages[0].turns
  const active = await pages[0].locator('.bar .player').innerText()
  const mover = pages.filter((p) => active.includes(p.name))
  await until('the next turn', async () => pages[0].turns > turn || (await play(mover, 1), false), 75_000)
}

// PART=1 runs rounds 0-1, PART=2 rounds 2-4 (they share nothing), so CI runs both at once.
const part = (n) => !process.env.PART || process.env.PART === String(n)
let failed = false
try {
  if (part(1)) {
  // --- round 0: a host starts alone; a friend joins the match; the host is alerted ---
  {
    const [h, l] = await Promise.all([player('Hana', DESKTOP), player('Levi', DESKTOP)])
    let link
    await step('a host starts alone, notified of activity: the match waits', async () => {
      await host(h, 'smoke-0')
      await h.getByRole('checkbox', { name: /^Notify me/ }).check()
      await until('notifications allowed', () => h.getByRole('checkbox', { name: /^Notify me/ }).isChecked())
      link = await inviteLink(h)
      await ok(h)
      await inGame(h)
      await h.locator('.alone').waitFor({ timeout: 10_000 })
      const before = await clock(h)
      await h.waitForTimeout(3000)
      if (await clock(h) !== before) throw new Error('the match alone did not wait')
      await shot(h, 'alone-waiting')
    })
    await step('hidden, the host hears a friend join', async () => {
      await hide(h, true)
      await l.getByLabel("Player's name?").fill(l.name)
      await l.goto(link)
      await inGame(l)
      await until('the host title says so', async () => (await h.title()) === '(smoke-0): Levi has joined!')
      const notified = await h.evaluate(() => window.notified)
      if (!notified.includes('smoke-0: Levi has joined!')) throw new Error(`notifications: ${JSON.stringify(notified)}`)
      await hide(h, false)
      await h.evaluate(() => dispatchEvent(new Event('focus')))
      await until('the host title restored', async () => !(await h.title()).includes('Levi'), 5000)
    })
    await step('the friend joins the match: it goes on', async () => {
      await l.getByRole('button', { name: 'Join the match' }).last().click({ timeout: 60_000 })
      await until('the match goes on', async () => (await h.locator('.alone').count()) === 0 && (await clock(h)) > 0, 60_000)
    })
    // A phone's page in the background: frozen, its sockets alive (the browser answers pings)
    const cdp = await h.context().newCDPSession(h)
    await step('hidden, then frozen, the host is replaced: the friend hosts the match, waiting for it', async () => {
      // (before the first turn starts, at 2 s: it starts there again for the old host, back)
      const heir = l.waitForEvent('console', { predicate: (m) => m.text().includes('we host the room now'), timeout: 30_000 })
      await hide(h, true)
      await cdp.send('Page.setWebLifecycleState', { state: 'frozen' })
      await cdp.send('Debugger.enable')
      await cdp.send('Debugger.pause') // (a CDP freeze still runs network events)
      await heir // its link silent, it asked the relay, which handed it the room
      await l.locator('.away', { hasText: 'Hana is away: waiting' }).waitFor({ timeout: 20_000 })
      await shot(l, 'replaced-heir')
    })
    await step('awake, the old host rejoins as a player: the match goes on, one host', async () => {
      const rejoins = h.waitForEvent('console', { predicate: (m) => m.text().includes('another host now'), timeout: 10_000 })
      await cdp.send('Debugger.resume')
      await cdp.send('Page.setWebLifecycleState', { state: 'active' })
      await hide(h, false)
      await rejoins
      await h.waitForEvent('console', { predicate: (m) => m.text().includes('[warmux] net connected'), timeout: 30_000 }) // (in by its seat)
      await inGame(h, 60_000) // ("Caught up" only when it had to: not on a slow runner's short history)
      await l.locator('.away', { hasText: 'Hana is away' }).waitFor({ state: 'detached', timeout: 30_000 })
      const before = await clock(l)
      await until('the match goes on', async () => (await clock(l)) > before && (await clock(h)) > before, 30_000)
      const rooms = (await (await fetch(`http://localhost:${port}/rooms`)).json()).filter((r) => r.name === 'smoke-0')
      if (rooms.length !== 1 || rooms[0].players !== 2) throw new Error(`rooms: ${JSON.stringify(rooms)}`)
      await shot(h, 'replaced-old-host-back')
    })
    await Promise.all([h.context().close(), l.context().close()])
  }

  // --- round 1: lobby, a classic game of three, the guests close their tabs ---------
  const [a, b, f] = await Promise.all([player('Alice', DESKTOP), player('Bob', PHONE), player('Fay', DESKTOP)])
  await step('host a room with a password, join it by its invite link', async () => {
    await host(a, 'smoke-1', true)
    await a.getByRole('tab', { name: 'Game' }).click() // others play on while one is away
    await a.getByRole('checkbox', { name: 'Wait for paused players' }).uncheck()
    await a.getByRole('tab', { name: /^Teams/ }).click()
    const link = await inviteLink(a)
    log(`invite: ${link}`)
    if (!/#join\?room=smoke-1&key=[\w-]{22}(&relay=|$)/.test(link)) throw new Error(`invite link: ${link}`)
    await shot(a, 'invite-copied')
    await joinByLink(b, link, false)
    await joinByLink(f, link, true)
    await until('host sees 3 players', async () => (await players(a)).length === 3)
  })
  await step('lobby: change team and alliance, chat', async () => {
    const mine = b.locator('.team:not(.remote)').first()
    await mine.waitFor()
    const before = await mine.getAttribute('data-team')
    await mine.getByRole('button', { name: /^Team:/ }).click()
    await until('team changed', async () => (await b.locator('.team:not(.remote)').first().getAttribute('data-team')) !== before)
    const group = b.locator('.team:not(.remote) .alliance').first()
    const alliance = () => group.locator('.dot').textContent()
    const was = await alliance()
    await group.click()
    await until('alliance changed', async () => (await alliance()) !== was)
    await until('host sees the guest teams', async () => (await a.locator('.team.remote').count()) === 2)
    await b.getByRole('textbox', { name: 'Chat' }).fill('hello from the phone')
    await b.getByRole('textbox', { name: 'Chat' }).press('Enter')
    await until('host reads the chat', async () => (await a.locator('.log').innerText()).includes('hello from the phone'))
  })
  await shot(a, 'lobby-host')
  await shot(b, 'lobby-guest-phone')
  await step('ready, start, load', () => start(a, [b, f]))
  // The game starts once every player has loaded (its screen before)
  await step('the first turn', () => until('the first turn', async () => [a, b, f].every((p) => p.turns >= 1), 90_000))
  await shot(a, 'game-host')
  await step('a guest hides its page during a turn: back, it catches up within 2 s', async () => {
    // Another's turn with time left (nobody fires in it): the frames keep coming
    const fays = async () => (await a.locator('.bar .player').innerText()).includes(f.name)
    const left = async () => Number(await a.locator('.bar .clock .turn').innerText()) || 0
    await until('a turn of the others', async () => {
      if (!await fays() && await left() >= HIDDEN_S + 10) return true
      await passTurn([a, b, f])
    }, 90_000)
    const hidden = await clock(a)
    await hide(f, true)
    await f.waitForTimeout(HIDDEN_S * 1000)
    // As far behind as the host's game went on meanwhile (on a busy machine its
    // slow page runs the game slower than the wall clock: Game::MainLoop)
    const ran = await clock(a) - hidden
    const behind = await clock(a) - await clock(f)
    const caughtUp = f.waitForEvent('console', { predicate: (m) => m.text().startsWith('Caught up'), timeout: 10_000 })
    const shown = Date.now()
    await hide(f, false)
    log(`[${f.name}] ${(await caughtUp).text()}`)
    timings.catchUpMs = since(shown)
    await shot(f, 'caught-up-guest')
    await until('the clocks agree', async () => Math.abs(await clock(a) - await clock(f)) <= 1, 3_000)
    log(`hidden ${HIDDEN_S} s (the host ran ${ran} s), ${behind} s behind: in sync again after ${timings.catchUpMs} ms`)
    if (behind < Math.max(ran - 2, 3) || timings.catchUpMs > 2500) throw new Error(`${behind} s behind (the host ran ${ran} s), caught up in ${timings.catchUpMs} ms`)
  })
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
    await play([a, f], 60, async () => a.turns > turns[0] && f.turns > turns[1])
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
  }

  if (part(2)) {
  // --- round 2: a short game, back to the lobby, again; the host closes its tab --
  const [c, d] = await Promise.all([player('Carol', DESKTOP), player('Dave', PHONE, { rules: { rules: 'none' } })])
  await step('round 2: host and join', async () => { await host(c, 'smoke-2'); await join(d, 'smoke-2') })
  await step('round 2: the host picks the map and the rules, the guest sees them', async () => {
    await c.getByRole('option', { name: 'Cheese' }).click()
    await c.getByRole('tab', { name: 'Game' }).click()
    const mode = (page) => page.getByRole('spinbutton', { name: 'Game mode' })
    while ((await mode(c).getAttribute('aria-valuetext')) !== 'Blitz') await mode(c).getByRole('button', { name: 'Increase' }).click()
    await c.getByRole('alertdialog').click() // the original's word on blitz
    const turn = (page) => page.getByRole('spinbutton', { name: 'Duration of a turn' })
    while ((await turn(c).getAttribute('aria-valuetext')) !== '10') await turn(c).getByRole('button', { name: 'Decrease' }).click()
    if (!await c.getByRole('checkbox', { name: 'Wait for paused players' }).isChecked()) throw new Error('not waiting by default')
    if (await c.getByRole('checkbox', { name: 'The AI plays for away players' }).isChecked()) throw new Error('the AI stands in by default')
    await shot(c, 'lobby-rules-host')
    await d.getByRole('tab', { name: 'Map' }).click() // a tab of its own on phones
    await d.getByRole('option', { name: 'Cheese', selected: true }).waitFor({ timeout: 10_000 })
    await shot(d, 'lobby-map-guest-phone')
    await d.getByRole('tab', { name: 'Game' }).click()
    await until('the guest sees blitz', async () => (await mode(d).getAttribute('aria-valuetext')) === 'Blitz', 10_000)
    await until('the guest sees 10 s turns', async () => (await turn(d).getAttribute('aria-valuetext')) === '10', 10_000)
    await shot(d, 'lobby-rules-guest-phone')
    for (const p of [c, d]) await p.getByRole('tab', { name: /^Teams/ }).click()
  })
  await step('round 2: a blitz game to its end', async () => {
    await start(c, [d], { twice: true })
    let clock = 0
    await until('the guest has a turn clock', async () => (clock = Number(await d.locator('.clock .turn').first().innerText().catch(() => ''))) > 0)
    if (clock > 10) throw new Error(`the guest's turn clock: ${clock} s`)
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
  await step('round 2: the guest hides its page: the game waits for it, the host is told', async () => {
    const away = c.locator('.away', { hasText: 'Dave is away: waiting...' })
    await hide(d, true)
    await away.waitFor({ timeout: 10_000 })
    const frozen = await clock(c)
    await c.waitForTimeout(2000)
    if (await clock(c) !== frozen) throw new Error(`the host's clock ran: ${frozen} s, then ${await clock(c)} s`)
    await shot(c, 'away-host')
    const t = Date.now()
    await hide(d, false)
    await away.waitFor({ state: 'detached', timeout: 10_000 })
    timings.awayBackMs = since(t)
    await until('the clock runs again', async () => (await clock(c)) > frozen, 10_000)
  })
  await c.locator('.pause-btn').click()
  await c.getByRole('checkbox', { name: 'The AI plays for me when I am away' }).check()
  await c.getByRole('button', { name: 'Back to battle' }).click()
  const gone = Date.now()
  await c.context().close()
  await step('host closes its tab mid-game: the guest hosts the match to its end, then the room', async () => {
    const notice = 'Carol left; you are now the host'
    await d.locator('.left-notice .host-notice', { hasText: notice }).waitFor({ timeout: 20_000 })
    timings.midGameMigrationMs = since(gone)
    if (timings.midGameMigrationMs > 15_000) throw new Error('a host that closed its tab is waited for')
    await shot(d, 'host-left-heir-phone')
    await play([d], 90, () => d.getByText('Winner', { exact: true }).isVisible())
    if ((await d.locator('.host-notice').innerText()) !== notice) throw new Error('no host notice with the results')
    await shot(d, 'host-left-results-heir-phone')
    await ok(d)
    await host(d, 'smoke-2')
  })

  // --- round 3: the room again: two join, a failed start, its host leaves --------
  const [e, g] = await Promise.all([player('Erin', DESKTOP), player('Gus', DESKTOP)])
  await step('round 3: join the room; two teams, one name', async () => {
    await join(e, 'smoke-2')
    await join(g, 'smoke-2')
    await g.locator('.count').getByRole('button', { name: 'Increase' }).click()
    await until('Gus has two teams', async () => (await e.locator('.team.remote', { has: e.locator('.player', { hasText: 'Gus' }) }).count()) === 2)
    const names = await players(e)
    log(`players: ${names.join(' | ')}`)
    if (!names.some((p) => /^Gus\b/.test(p)) || names.some((p) => p.includes('+'))) throw new Error(`player names: ${names}`)
    await shot(e, 'lobby-names')
  })
  await step('round 3: a vote to kick Gus out, a tie: the host has it', async () => {
    await d.getByRole('button', { name: 'Vote to kick Gus' }).click() // the host: yes
    await e.getByRole('button', { name: 'No', exact: true }).click()
    await g.getByText('They are voting on you!').waitFor({ timeout: 5_000 }).catch(() => {}) // (may be over already)
    await g.locator('.net-message', { hasText: 'You were voted out' }).waitFor({ timeout: 10_000 })
    await d.getByText('Gus kicked from game').waitFor({ timeout: 5_000 })
    await until('Gus is out', async () => (await players(d)).length === 2)
    await shot(g, 'voted-out')
    await g.locator('.net-message').click()
    await join(g, 'smoke-2') // no hard feelings
    await until('Gus is back', async () => (await players(e)).length === 3)
  })
  await step('round 3: the host cannot start (invalid rules): it is told', async () => {
    for (const guest of [e, g]) await ok(guest)
    await until('the host sees the guests ready', async () => (await players(d)).filter((p) => /\bready\b/.test(p) && !/not ready/.test(p)).length === 2)
    await ok(d)
    const question = d.locator('.engine-question')
    await question.waitFor({ timeout: 10_000 })
    const text = await question.innerText()
    if (!text.includes('Unable to start the game')) throw new Error(`told: ${text}`)
    await shot(d, 'start-failed-host-phone')
    await question.click()
    await question.waitFor({ state: 'detached', timeout: 5_000 })
  })
  await step('round 3: the host leaves its lobby: the earliest joined hosts it', async () => {
    const t = Date.now()
    await d.getByRole('button', { name: 'Cancel', exact: true }).last().click()
    await d.getByRole('tab', { name: 'Host a game' }).waitFor({ timeout: 10_000 })
    await migrated(e, 'Dave left; you are now the host')
    await migrated(g, 'Dave left; Erin is now the host')
    timings.lobbyMigrationMs = since(t)
    await until('the new host sees the other', async () => (await players(e)).length === 2)
    await shot(e, 'host-left-lobby-heir')
    await shot(g, 'host-left-lobby-guest')
  })
  await step('round 3: a game under the new host', () => start(e, [g]))
  await d.context().close()

  // --- round 4: the host drops, and comes back ------------------------------------
  const away = g.locator('.host-away')
  await step('host frozen: the guest is told it lost connection, and waits for it', async () => {
    const cdp = await e.context().newCDPSession(e)
    await cdp.send('Debugger.enable')
    await cdp.send('Debugger.pause') // no heartbeat any more, its sockets stay open
    await away.waitFor({ timeout: 20_000 })
    const text = await away.innerText()
    if (!text.includes('Erin lost connection: waiting for them to come back...')) throw new Error(`told: ${text}`)
    await shot(g, 'host-away-guest')
    await cdp.send('Debugger.resume')
    await away.waitFor({ state: 'detached', timeout: 10_000 })
  })
  await step('host dropped by the relay: it keeps its room and its guest, the host hosts it again', async () => {
    const lost = g.waitForEvent('console', { predicate: (m) => m.text().includes('relay: host-lost'), timeout: 10_000 })
    const back = e.waitForEvent('console', { predicate: (m) => m.text().includes('relay connection back'), timeout: 10_000 })
    // Neither 1000 (a leave) nor 1001 (the page gone): as a network lost (1006). WebRTC goes on.
    await e.evaluate(() => window.sockets.filter((s) => s.url.includes('/host/')).forEach((s) => s.close(4000, 'dropped')))
    await lost
    await back
    const turns = [e.turns, g.turns]
    await play([e, g], 60, async () => e.turns > turns[0] && g.turns > turns[1])
    if (await g.locator('.net-message, .host-notice').count()) throw new Error('the guest was told its host left')
    const rooms = await (await fetch(`http://localhost:${port}/rooms`)).json()
    const listed = rooms.find((r) => r.name === 'smoke-2') // its match runs, both online
    if (listed?.players !== 2 || !listed.running || listed.seats !== 2) throw new Error(`rooms: ${JSON.stringify(rooms)}`)
  })
  await step('the guest pauses, the AI to play for it: the host plays its turns, until it is back', async () => {
    await g.locator('.pause-btn').click()
    await g.getByRole('checkbox', { name: 'The AI plays for me when I am away' }).check()
    const standIn = e.locator('.away', { hasText: 'Gus is away: the AI plays for them' })
    await standIn.waitFor({ timeout: 20_000 }) // after the grace (10 s)
    await shot(e, 'stand-in-host')
    // Only the host's stand-in thinks there (its own teams are human)
    let played = false
    e.on('console', (m) => { if (/^ai-(calib|result|say)/.test(m.text())) played = true })
    await play([e], 90, async () => played)
    if (!played) throw new Error('the AI did not play for the paused guest')
    // Its stand-in turn ends first (an AI may use all its time): the clock says when
    const left = Number(await e.locator('.bar .clock .turn').innerText()) || 60
    await g.getByRole('button', { name: 'Back to battle' }).click()
    await standIn.waitFor({ state: 'detached', timeout: (left + 15) * 1000 })
  })
  }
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
