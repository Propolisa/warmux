// The "Quality" option's levels. A level the player picks is kept, whatever
// the frame rate. Auto (the default) runs the highest level this device was
// not measured to fail, judged live over every JUDGE_MS of gameplay and
// stepped down when it misses the frame rate. Nothing is guessed from the
// device: the only state is this device's own outcomes, kept per screen,
// refresh rate and renderer version (other conditions measure again).

/**
 * Low: software, the canvas at the frame's size, scaled up by the browser;
 * Medium: the world on the GPU; High: with 4× MSAA. Not "Remastered", Medium
 * and High are the original software path at device pixels.
 */
export const LEVELS = ['low', 'medium', 'high'] as const
export type Level = 0 | 1 | 2
/**
 * Toaster Oven: off the scale, below Low, only ever chosen by hand (it is
 * ugly, and capped at 30 frames a second, so Auto could not judge it). Low
 * with a quarter of its pixels (web/bridge.cpp), and these engine settings
 * whatever the player's.
 */
export const TOASTER = 'toaster'
export const TOASTER_CONFIG = { wind: 0, multisky: false }
/**
 * Abacus: further off still. The engine draws nothing; the page writes the
 * world as text (src/abacus), its menus too. The Toaster Oven's settings.
 */
export const ABACUS = 'abacus'
/** What a setting sets Module.toaster to (web/bridge.cpp): 0 on the scale. */
export const thrift = (setting: Graphics) => (setting === ABACUS ? 2 : setting === TOASTER ? 1 : 0)
/** The "Quality" option's values. */
export type Graphics = 'auto' | typeof ABACUS | typeof TOASTER | (typeof LEVELS)[number]
export const AUTO = -1
/** Gameplay time a level is judged over. */
export const JUDGE_MS = 10_000
/** The frame rate a level must hold (the display's, when lower). */
export const TARGET_FPS = 60
/** A window fails when more than one frame in ten took longer than this many frame budgets (a missed refresh). */
export const MISS = 1.5
export const MISS_SHARE = 0.1
/** Longer gaps (a load, a sleeping device) are not frames; shorter, however slow, are (a GPU that slow fails). */
const GAP_MS = 2000

const KEY = 'warmux-quality'

/** The outcomes of this device, as kept: the lowest level that failed under `conditions`. */
type Outcomes = { conditions: string; failed: number }

export type Store = Pick<Storage, 'getItem' | 'setItem'>

/** The level to run, and what frame times change it to. */
export interface Quality {
  level: Level
  /** One frame of gameplay, `ms` after the last: the new level when it changes, else null. */
  frame(ms: number): Level | null
}

/** The policy of the option's `setting` (AUTO or a level the player chose). */
export function quality(setting: Level | typeof AUTO, store: Store, conditions: string, refreshHz: number, top: Level): Quality {
  if (setting === AUTO) return new AutoQuality(store, conditions, refreshHz, top)
  return { level: Math.min(setting, top) as Level, frame: () => null }
}

export class AutoQuality implements Quality {
  level: Level
  private samples: number[] = []
  private total = 0
  private budget: number

  /**
   * `conditions`: what the outcomes hold for (screen size, refresh rate,
   * renderer version); `top`: the highest level this device can run at all.
   */
  constructor(private store: Store, private conditions: string, refreshHz: number, top: Level) {
    this.budget = 1000 / Math.min(TARGET_FPS, refreshHz)
    this.level = Math.max(0, Math.min(top, this.failed() - 1)) as Level
  }

  frame(ms: number): Level | null {
    if (ms > GAP_MS) return null
    this.samples.push(ms)
    this.total += ms
    if (this.total < JUDGE_MS) return null
    const failed = fails(this.samples, this.budget)
    this.samples = []
    this.total = 0
    if (!failed || this.level === 0) return null
    this.save(this.level)
    return (this.level = (this.level - 1) as Level)
  }

  private failed(): number {
    try {
      const o = JSON.parse(this.store.getItem(KEY) ?? 'null') as Outcomes | null
      if (o?.conditions === this.conditions) return o.failed
    } catch { /* unreadable: measure again */ }
    return LEVELS.length
  }

  private save(failed: number) {
    try { this.store.setItem(KEY, JSON.stringify({ conditions: this.conditions, failed: Math.min(failed, this.failed()) } satisfies Outcomes)) } catch { /* private mode */ }
  }
}

/** Whether frames lasting `ms` (each, pauses excluded) miss the frame rate of `budget` ms per frame. */
export function fails(ms: number[], budget: number): boolean {
  const frames = ms.filter((s) => s <= GAP_MS)
  return frames.filter((s) => s > MISS * budget).length > MISS_SHARE * frames.length
}

/** The display's refresh rate (Hz, to the nearest 5), timed over animation frames (TARGET_FPS on a hidden page, which has none). */
export function refreshRate(frames = 30): Promise<number> {
  return new Promise((resolve) => {
    const times: number[] = []
    setTimeout(() => resolve(TARGET_FPS), 2000)
    const step = (now: number) => {
      if (times.push(now) <= frames) return void requestAnimationFrame(step)
      const gaps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b)
      resolve(Math.round(1000 / gaps[gaps.length >> 1] / 5) * 5)
    }
    requestAnimationFrame(step)
  })
}
