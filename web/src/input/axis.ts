// Analog input (touch joystick, controller sticks) on the engine's digital
// actions. The engine walks and aims at two speeds, normal and "slowly" (a
// tenth: character.cpp MakeSteps, UpdateFiringAngle), so a deflection becomes
// a speed between them and the axis holds the slower and the faster action in
// turn, each for its share of a short period (duty cycle). Every change
// presses the new action before releasing the old one, so the character never
// stops in between; and they are ordinary actions, so network games and
// replays see nothing new.

/** Speed of the engine's "slowly" actions, relative to the normal ones. */
export const SLOW = 0.1
/** Duty cycle period (ms): short enough not to be felt, long for the network. */
export const PERIOD = 240
/** Stick deflection (0..1) ignored around the center. */
export const DEAD_ZONE = 0.15
/** Shares below/above these are rounded to none/all: no flickering slivers. */
const SNAP = 0.15

export type Send = (action: string, pressed: boolean) => void
export interface AxisOptions {
  /** Has `<action>_slowly` variants (walk, aim); otherwise on/off (camera). */
  slow?: boolean
  /** Speed at the smallest deflection: below SLOW, the slow action pulses. */
  min?: number
}

/** A stick's raw position (unit disc) → its deflection past the dead zone,
 *  rescaled so that the edge of the dead zone is 0 and full travel 1. */
export function deflection(x: number, y: number): [number, number] {
  const len = Math.hypot(x, y)
  if (len <= DEAD_ZONE) return [0, 0]
  const scale = Math.min(1, (len - DEAD_ZONE) / (1 - DEAD_ZONE)) / len
  return [x * scale, y * scale]
}

/** One stick for walking (x) and aiming (y): the weaker component is dropped
 *  unless it is at least half the stronger one, so a sideways push doesn't
 *  also aim, and the other way round. */
export function split([x, y]: [number, number]): [number, number] {
  const ax = Math.abs(x), ay = Math.abs(y)
  return [ax < ay / 2 ? 0 : x, ay < ax / 2 ? 0 : y]
}

/** The speed level (0, SLOW or 1) to hold at `phase` (0..1 of the period)
 *  for a deflection `d` (0..1): the speed grows with its square, from `min`. */
export function level(d: number, { slow = false, min = slow ? SLOW : 1 }: AxisOptions, phase: number): number {
  if (d <= 0) return 0
  const levels = slow ? [0, SLOW, 1] : [0, 1]
  const speed = min + (1 - min) * Math.min(1, d) ** 2
  const i = levels.findIndex((l) => l >= speed)
  const lo = levels[i - 1] ?? 0, hi = levels[i]
  let share = hi === lo ? 1 : (speed - lo) / (hi - lo)
  share = share < SNAP ? 0 : share > 1 - SNAP ? 1 : share
  return phase < share ? hi : lo
}

const running = new Set<Axis>()
function tickAll(now: number) {
  for (const axis of running) if (!axis.tick(now)) running.delete(axis)
  if (running.size) requestAnimationFrame(tickAll)
}

/** A pair of opposite actions (`[negative, positive]`) driven by a value in
 *  -1..1 (already past the dead zone). */
export class Axis {
  private value = 0
  private held = ''
  constructor(private actions: [string, string], private options: AxisOptions, private send: Send) {}

  set(value: number) {
    this.value = value
    if (!value && !this.held) return
    if (!running.size) requestAnimationFrame(tickAll)
    running.add(this)
  }

  /** Presses what the value asks for at `now`; false once idle. */
  tick(now: number): boolean {
    const speed = level(Math.abs(this.value), this.options, (now % PERIOD) / PERIOD)
    const base = this.actions[this.value < 0 ? 0 : 1]
    const action = speed === 0 ? '' : speed === 1 ? base : `${base}_slowly`
    if (action !== this.held) {
      if (action) this.send(action, true)
      if (this.held) this.send(this.held, false)
      this.held = action
    }
    return !!(this.value || this.held)
  }

  /** Releases at once (turn over, controls hidden). */
  stop() {
    this.value = 0
    this.tick(0)
  }
}
