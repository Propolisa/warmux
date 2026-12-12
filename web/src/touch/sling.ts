// The aim stick's slingshot: the thumb lands (the anchor) and pulls back;
// the shot goes the other way. The pull's direction is the firing angle and
// the way the character faces, its length the draw: the strength of a weapon
// that charges. Pulled back into the dead zone, the shot is off. Angles as
// the engine's (turn.aim): degrees facing right, y down, so up is negative.

/** px of pull for a full draw. */
export const REACH = 54
/** px around the anchor where nothing is drawn: a release there fires nothing. */
export const DEAD = 12

export type Facing = -1 | 1
export interface Draw { angle: number; facing: Facing; power: number }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** The draw of a pull (dx, dy: thumb − anchor, px, y down) within the weapon's
 *  angles; null in the dead zone. A pull straight up or down keeps `facing`. */
export function draw(dx: number, dy: number, [lo, hi]: readonly [number, number], facing: Facing): Draw | null {
  const len = Math.hypot(dx, dy)
  if (len < DEAD) return null
  const side: Facing = Math.abs(dx) < DEAD / 2 ? facing : dx < 0 ? 1 : -1
  const angle = clamp((Math.atan2(-dy, Math.abs(dx)) * 180) / Math.PI, lo, hi)
  return { angle, facing: side, power: Math.min(1, (len - DEAD) / (REACH - DEAD)) }
}

/** The shot's flight as dots from the anchor (px, y down, in proportion to
 *  REACH): a parabola that reaches further with the power, or a straight line
 *  for a weapon that doesn't charge (bullets). The last dot is the ball. */
export function flight({ angle, facing, power }: Draw, charges: boolean, dots = 9): [number, number][] {
  const a = (angle * Math.PI) / 180
  const speed = REACH * (charges ? 0.6 + power : 1.5)
  const gravity = charges ? REACH : 0
  return Array.from({ length: dots }, (_, i) => {
    const t = (i + 1) / dots
    return [facing * Math.cos(a) * speed * t, Math.sin(a) * speed * t + (gravity * t * t) / 2]
  })
}
