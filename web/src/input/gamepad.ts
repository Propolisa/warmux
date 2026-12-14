// Game controllers (Gamepad API, standard mapping, Xbox names). Polled once a
// frame. In the menus (and in dialogs in game: the weapons menu, the "more"
// sheet), the D-pad or left stick moves the focus, A presses, B goes back,
// LB/RB switch tabs (spatial.ts); Y closes the weapons menu. In game:
//   left stick   walk (sideways) and aim (up/down), proportional (axis.ts);
//                two-joystick setting: left stick walks, right stick aims
//   right stick  look around (one-stick mode)
//   A / B / X    jump / back jump / high jump
//   RT (hold)    charge, release to fire; rumbles harder as the power grows
//   Y            weapons menu;  LB / RB  previous / next weapon
//   D-pad        up/down: the weapon's timer or angle; left/right: careful steps
//   L3 / R3      center the camera
//   LT (hold)    zoom out toward the whole map, by how far it is pressed; back once released
//   Start        pause (resume in the pause menu), or cancels a charging shot;  View  the "more" sheet
//   LT           while a vote to kick runs (VotePrompt): to the vote, A votes, B back to the game
// The touch controls hide while a controller is in use (pad.inUse), until the
// screen is touched again.
import { reactive, ref, watch } from 'vue'
import { Axis, deflection, split } from './axis'
import { activate, back, hasScope, navigate, switchTab, type Dir } from './spatial'
import { command, game, active } from '../engine/session'
import { vote } from '../engine/vote'
import { hud } from '../hud/hud'
import { settings, view } from '../store'
import { coach, did, input, nextStep } from '../touch/coach'
import { peek } from '../camera/controller'
import { t } from '../i18n'

export const pad = reactive({ inUse: false, toast: '' })
/** The in-game "more" sheet (TouchControls), also opened by View. */
export const moreSheet = ref(false)

const BUTTON = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, VIEW: 8, START: 9, L3: 10, R3: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 }
/** Held as long as their button. */
const HOLD: [button: number, action: string][] = [[BUTTON.A, 'jump'], [BUTTON.B, 'back_jump'], [BUTTON.X, 'high_jump'], [BUTTON.RT, 'shoot']]
/** Full charge of a weapon (weapon.cpp MAX_TIME_LOADING); the power grows with its square. */
const FULL_CHARGE_MS = 3500
/** D-pad left/right: the slowest walk. */
const CAREFUL = 0.01
const REPEAT_DELAY = 400, REPEAT_EVERY = 130 // ms, held directions in menus

const key = (action: string, pressed: boolean) => command({ type: 'key', action, pressed })
const walk = new Axis(['move_left', 'move_right'], { slow: true }, key)
const aim = new Axis(['down', 'up'], { slow: true, min: 0.04 }, key)
const cameraX = new Axis(['move_camera_left', 'move_camera_right'], {}, key)
const cameraY = new Axis(['move_camera_up', 'move_camera_down'], {}, key)
const AXES = [walk, aim, cameraX, cameraY]

// ---- rumble ----------------------------------------------------------------
let rumbler: Gamepad | null = null
/** A shake of `strength` (0..1): the controller's in use, else the phone's
 *  (touch only); nothing where neither exists. */
export function rumble(strength: number, ms: number) {
  const actuator = pad.inUse ? rumbler?.vibrationActuator : null
  if (actuator) actuator.playEffect('dual-rumble', { duration: ms, strongMagnitude: strength, weakMagnitude: Math.min(1, strength * 1.5) }).catch(() => {})
  else if (!pad.inUse && matchMedia('(pointer: coarse)').matches) navigator.vibrate?.(Math.round(ms * strength))
}
watch(() => game.phase === 'playing' && !!game.turn?.mine, (mine) => mine && rumble(0.4, 200)) // your turn
watch(() => game.energy, (now, before) => now >= 0 && before > now && rumble(1, 300)) // hurt

// ---- state between frames --------------------------------------------------
let prev: boolean[] = []
const held = new Set<string>()
let charging = 0 // when RT went down (ms), 0 if not held
let lastShake = 0
let lastDir: Dir | null = null, repeatAt = 0
let playing = false

function releaseAll() {
  AXES.forEach((a) => a.stop())
  held.forEach((action) => key(action, false))
  held.clear()
  charging = 0
  peek(0)
}

function toast(text: string) {
  pad.toast = text
  setTimeout(() => pad.toast === text && (pad.toast = ''), 3000)
}

/** The pad last used (any input this frame), else the first one connected. */
let index = -1
function current(): Gamepad | null {
  const pads = navigator.getGamepads?.().filter((p): p is Gamepad => !!p?.connected) ?? []
  const used = pads.find((p) => p.buttons.some((b) => b.pressed) || p.axes.some((a) => Math.abs(a) > 0.5))
  if (used) index = used.index
  return pads.find((p) => p.index === index) ?? pads[0] ?? null
}

// ---- menus -----------------------------------------------------------------
function direction(gp: Gamepad, down: boolean[]): Dir | null {
  if (down[BUTTON.UP]) return 'up'
  if (down[BUTTON.DOWN]) return 'down'
  if (down[BUTTON.LEFT]) return 'left'
  if (down[BUTTON.RIGHT]) return 'right'
  const [x, y] = gp.axes
  if (Math.max(Math.abs(x), Math.abs(y)) < 0.5) return null
  return Math.abs(x) > Math.abs(y) ? (x < 0 ? 'left' : 'right') : y < 0 ? 'up' : 'down'
}

function menus(gp: Gamepad, down: boolean[], pressed: (b: number) => boolean, now: number) {
  const dir = direction(gp, down)
  if (dir && (dir !== lastDir || now >= repeatAt)) {
    navigate(dir)
    repeatAt = now + (dir === lastDir ? REPEAT_EVERY : REPEAT_DELAY)
  }
  lastDir = dir
  if (pressed(BUTTON.A)) activate()
  if (pressed(BUTTON.B)) back()
  if (pressed(BUTTON.LB)) switchTab(-1)
  if (pressed(BUTTON.RB)) switchTab(1)
  if (pressed(BUTTON.START) && game.phase === 'paused') command({ type: 'resume' })
  if (pressed(BUTTON.VIEW) && moreSheet.value) moreSheet.value = false
  if (pressed(BUTTON.Y) && hud.menu.open) command({ type: 'weapons-menu' })
}

// ---- game ------------------------------------------------------------------
function play(gp: Gamepad, down: boolean[], pressed: (b: number) => boolean, released: (b: number) => boolean, now: number) {
  const mine = !!game.turn?.mine
  const left = deflection(gp.axes[0] ?? 0, gp.axes[1] ?? 0)
  const right = deflection(gp.axes[2] ?? 0, gp.axes[3] ?? 0)
  const careful = down[BUTTON.LEFT] ? -CAREFUL : down[BUTTON.RIGHT] ? CAREFUL : 0
  const [x, y] = split(left)
  const [walkBy, aimBy] = settings.twoSticks ? [left[0], -right[1]] : [x, -y] // up aims up
  walk.set(mine ? walkBy || careful : 0)
  aim.set(mine ? aimBy : 0)
  const [lookX, lookY] = settings.twoSticks ? [0, 0] : right
  cameraX.set(lookX)
  cameraY.set(lookY)
  if (walkBy || careful) did('move')
  if (aimBy) did('aim')
  if (lookX || lookY) did('pan')

  for (const [button, action] of HOLD) {
    if (pressed(button) && mine) { key(action, true); held.add(action) }
    if (released(button) && held.delete(action)) key(action, false)
  }
  if (pressed(BUTTON.RT) && mine) charging = now
  if (charging && now - lastShake > 100) { // the power, felt
    lastShake = now
    rumble(0.1 + 0.8 * Math.min(1, ((now - charging) / FULL_CHARGE_MS) ** 2), 120)
  }
  if (released(BUTTON.RT) && charging) { charging = 0; rumble(1, 180); did('fire') }

  if (pressed(BUTTON.Y)) { command({ type: 'weapons-menu' }); did('weapon') }
  if (pressed(BUTTON.LB)) command({ type: 'cycle-weapon', step: -1 })
  if (pressed(BUTTON.RB)) command({ type: 'cycle-weapon', step: 1 })
  if (pressed(BUTTON.UP)) command({ type: 'wheel', up: true })
  if (pressed(BUTTON.DOWN)) command({ type: 'wheel', up: false })
  if (pressed(BUTTON.L3) || pressed(BUTTON.R3)) { key('center', true); key('center', false) }
  if (pressed(BUTTON.START) && charging) { charging = 0; key('quit', true); key('quit', false) } // as Esc: the charging shot cancelled
  else if (pressed(BUTTON.START)) command({ type: 'pause' })
  if (pressed(BUTTON.VIEW)) moreSheet.value = true
  if (pressed(BUTTON.LT) && vote.current) vote.focused = true
  peek(vote.current ? 0 : gp.buttons[BUTTON.LT]?.value ?? 0)
}

function poll(now: number) {
  requestAnimationFrame(poll)
  const gp = current()
  if (!gp) return
  rumbler = gp
  const [before, down] = [prev, (prev = gp.buttons.map((b) => b.pressed))]
  const pressed = (b: number) => !!down[b] && !before[b]
  const released = (b: number) => !down[b] && !!before[b]
  const anyPress = down.some((d, b) => d && !before[b])
  if (anyPress || gp.axes.some((a) => Math.abs(a) > 0.5)) {
    pad.inUse = true
    input() // dismisses a hint, resets hesitation
    active() // (the room's activity, for the relay)
  }
  if (!pad.inUse) return

  const inGame = view.value === 'game' && game.phase === 'playing' && !hasScope()
  if (inGame !== playing) { releaseAll(); lastDir = null }
  playing = inGame
  if (inGame && anyPress && coach.step >= 0) nextStep() // the walkthrough goes on, as with a touch
  if (inGame) play(gp, down, pressed, released, now)
  else menus(gp, down, pressed, now)
}

/** Starts listening to controllers (once, for the page's lifetime). */
export function startGamepads() {
  if (!('getGamepads' in navigator)) return
  addEventListener('gamepadconnected', (e) => toast(`${t('Controller connected')}: ${e.gamepad.id.replace(/\s*\(.*\)\s*/g, ' ').trim()}`))
  addEventListener('gamepaddisconnected', () => {
    toast(t('Controller disconnected'))
    if (!current()) { releaseAll(); pad.inUse = false }
  })
  addEventListener('pointerdown', () => { if (pad.inUse) { releaseAll(); pad.inUse = false } }, { capture: true, passive: true })
  watch(() => pad.inUse, (on) => {
    document.documentElement.classList.toggle('pad-nav', on) // focus rings (base.css)
    coach.pad = on
    if (coach.step >= 0) coach.step = 0 // the other walkthrough, from its start
  }, { immediate: true })
  watch(() => settings.twoSticks, (two) => (coach.twoSticks = two), { immediate: true })
  requestAnimationFrame(poll)
}
