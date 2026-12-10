// The jump buttons' pictures: each jump's real flight, from the game mode's
// jumps as the engine reports them (turn.jumps). A jump (Character::Jump) is a
// speed `strength` at `angle` degrees (y down, facing right; mirrored when the
// character faces left), then gravity: a parabola, i.e. the quadratic Bézier
// through takeoff, the crossing of its tangents (takeoff + velocity × half the
// flight) and landing, at takeoff's height. One scale for the three (their
// sizes compare), each centred in a BOX × BOX view box, facing right.

export type Jump = [strength: number, angle: number]
export type JumpAction = 'jump' | 'high_jump' | 'back_jump'
export interface Arc { d: string; head: string; from: [number, number] }

/** GameMode's defaults, until the engine reports the game mode's. */
export const DEFAULT_JUMPS: Record<JumpAction, Jump> = { jump: [8, -60], high_jump: [11, -80], back_jump: [9, -100] }
export const BOX = 100
const PAD = 16 // room for the arrowhead and the strokes
const HEAD = [20, 13] as const // arrowhead length, half width

const r = (n: number) => Math.round(n * 10) / 10

export function jumpArcs(jumps: Record<JumpAction, Jump>): Record<JumpAction, Arc> {
  // In flights of gravity 1: velocity, flight time, reach and height.
  const flights = Object.entries(jumps).map(([action, [strength, angle]]) => {
    const a = (angle * Math.PI) / 180
    const v = [strength * Math.cos(a), strength * Math.sin(a)]
    const time = Math.max(-2 * v[1], 1e-6)
    return { action, v, time, reach: v[0] * time, height: (v[1] * v[1]) / 2 }
  })
  const k = (BOX - 2 * PAD) / Math.max(...flights.flatMap((f) => [Math.abs(f.reach), f.height]))
  return Object.fromEntries(flights.map(({ action, v, time, reach, height }) => {
    const [x0, y0] = [BOX / 2 - (reach * k) / 2, BOX / 2 + (height * k) / 2]
    const [cx, cy] = [x0 + (v[0] * k * time) / 2, y0 + (v[1] * k * time) / 2]
    const [x2, y2] = [x0 + reach * k, y0]
    // The arrowhead along the landing's direction, its tip past the landing.
    const len = Math.hypot(x2 - cx, y2 - cy) || 1
    const [ux, uy] = [(x2 - cx) / len, (y2 - cy) / len]
    const [tip, base] = [[x2 + ux * HEAD[0] * 0.6, y2 + uy * HEAD[0] * 0.6], [x2 - ux * HEAD[0] * 0.4, y2 - uy * HEAD[0] * 0.4]]
    const head = [tip, [base[0] - uy * HEAD[1], base[1] + ux * HEAD[1]], [base[0] + uy * HEAD[1], base[1] - ux * HEAD[1]]]
    return [action, {
      d: `M${r(x0)} ${r(y0)}Q${r(cx)} ${r(cy)} ${r(x2)} ${r(y2)}`,
      head: head.map((p) => p.map(r).join(',')).join(' '),
      from: [r(x0), r(y0)],
    }]
  })) as Record<JumpAction, Arc>
}
