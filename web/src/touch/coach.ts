// Coach marks for the touch controls: a first-time walkthrough, and hints when
// a player in their first touch games hesitates during their turn. Both are
// lists of marks (target, caption, gesture) drawn by CoachMark.vue; targets are
// the controls' `data-coach` names ('field' is the battlefield).
import { reactive, ref } from 'vue'
import { persisted } from '../store'

export type Gesture = 'tap' | 'hold' | 'drag' | 'long-press' | 'double-tap'
export interface Mark { target: string; caption: string; gesture: Gesture }

/** Bump when WALKTHROUGH changes: players who saw an older one see it again. */
export const WALKTHROUGH_VERSION = 1
export const WALKTHROUGH: Mark[] = [
  { target: 'move', caption: 'Hold an arrow to walk', gesture: 'hold' },
  { target: 'aim', caption: 'Hold up or down to aim', gesture: 'hold' },
  { target: 'fine', caption: 'Precise mode: smaller steps and finer aim', gesture: 'tap' },
  { target: 'fire', caption: 'Hold to charge, release to fire', gesture: 'hold' },
  { target: 'jump', caption: 'Jump, high jump and back jump', gesture: 'tap' },
  { target: 'weapon', caption: 'Choose a weapon; − and + set its timer or angle', gesture: 'tap' },
  { target: 'field', caption: 'Drag the battlefield to look around, tap it to pick a target', gesture: 'drag' },
  { target: 'field', caption: 'Touch and hold the battlefield to open the weapons menu', gesture: 'long-press' },
  { target: 'field', caption: 'Double-tap to drop a falling bonus box', gesture: 'double-tap' },
  { target: 'top', caption: 'More (minimap, volume, chat, help), center the camera, next character', gesture: 'tap' },
]

/** Things a player does (noted by the controls), which hints teach until done. */
export type Deed = 'move' | 'aim' | 'fire' | 'weapon' | 'pan'
/** Hesitation hints, by priority: shown once each, only while `deed` was never
 *  done, and once `after` was. */
const HINTS: (Mark & { deed: Deed; after?: Deed })[] = [
  { deed: 'move', target: 'move', caption: 'Hold an arrow to walk', gesture: 'hold' },
  { deed: 'weapon', target: 'field', caption: 'Touch and hold the battlefield to choose a weapon', gesture: 'long-press' },
  { deed: 'aim', target: 'aim', caption: 'Hold up or down to aim', gesture: 'hold' },
  { deed: 'fire', after: 'aim', target: 'fire', caption: 'Hold to charge, release to fire', gesture: 'hold' },
  { deed: 'pan', target: 'field', caption: 'Drag the battlefield to look around', gesture: 'drag' },
]
const HESITATION_MS = 6000
const HINTED_GAMES = 2 // hints only in the first touch games

const record = persisted('warmux.touch', { walkthrough: 0, games: 0, done: [] as Deed[], hinted: [] as Deed[] })

export const coach = reactive({ step: -1, hint: null as Mark | null })
/** The mark on screen: the walkthrough's step, else a hint. */
export const currentMark = () => WALKTHROUGH[coach.step] ?? coach.hint

export function startWalkthrough() { coach.hint = null; coach.step = 0 }
export function nextStep() { if (++coach.step >= WALKTHROUGH.length) endWalkthrough() }
export function endWalkthrough() { coach.step = -1; record.walkthrough = WALKTHROUGH_VERSION }
/** Shows the walkthrough unless this version was seen. */
export function offerWalkthrough() { if (record.walkthrough < WALKTHROUGH_VERSION && coach.step < 0) startWalkthrough() }
/** Shows the walkthrough again at the next chance (Help menu). */
export function replayWalkthrough() { record.walkthrough = 0 }

export function did(deed: Deed) { if (!record.done.includes(deed)) record.done.push(deed) }
export function gameEnded() { record.games++ }

// Hesitation: no input for HESITATION_MS while `playing()` → the first hint due.
const lastInput = ref(performance.now())
export function input() {
  lastInput.value = performance.now()
  coach.hint = null // any input dismisses a hint
}
export function watchHesitation(playing: () => boolean): () => void {
  const timer = setInterval(() => {
    if (!playing() || coach.step >= 0 || coach.hint || record.games >= HINTED_GAMES) return
    if (performance.now() - lastInput.value < HESITATION_MS) return
    const due = HINTS.find((h) => !record.done.includes(h.deed) && !record.hinted.includes(h.deed) && (!h.after || record.done.includes(h.after)))
    if (!due) return
    record.hinted.push(due.deed)
    coach.hint = due
  }, 500)
  return () => clearInterval(timer)
}
