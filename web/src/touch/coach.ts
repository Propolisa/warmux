// Coach marks for the touch controls and the controller: a first-time
// walkthrough, and hints when a player in their first games hesitates during
// their turn. Both are lists of marks (target, caption, gesture) drawn by
// CoachMark.vue; targets are the controls' `data-coach` names ('field' is the
// battlefield). With a controller (coach.pad), marks name its buttons
// (`glyphs`, as printed on the pad) instead of pointing at the screen.
// Lists are functions: their captions are translated when shown.
import { reactive, ref } from 'vue'
import { persisted } from '../store'
import { t } from '../i18n'

export type Gesture = 'tap' | 'hold' | 'drag' | 'long-press' | 'double-tap'
export interface Mark { target: string; caption: string; gesture: Gesture; glyphs?: string[] }
type PadMark = Omit<Mark, 'target' | 'gesture'>

/** Bump when a walkthrough changes: players who saw an older one see it again. */
export const WALKTHROUGH_VERSION = 2
export const touchWalkthrough = (): Mark[] => [
  { target: 'move', caption: t('Push the stick sideways to walk: a little for small careful steps, fully to run'), gesture: 'drag' },
  { target: 'aim', caption: t('Push it up or down to aim: a little for fine aim'), gesture: 'drag' },
  { target: 'fire', caption: t('Hold to charge, release to fire'), gesture: 'hold' },
  { target: 'jump', caption: t('Jump, high jump and back jump'), gesture: 'tap' },
  { target: 'weapon', caption: t('Choose a weapon; − and + set its timer or angle'), gesture: 'tap' },
  { target: 'field', caption: t('Drag the battlefield to look around, tap it to pick a target'), gesture: 'drag' },
  { target: 'field', caption: t('Touch and hold the battlefield to open the weapons menu'), gesture: 'long-press' },
  { target: 'field', caption: t('Double-tap to drop a falling bonus box'), gesture: 'double-tap' },
  { target: 'top', caption: t('More (minimap, volume, chat, help), center the camera, next character'), gesture: 'tap' },
]
/** The controller's walkthrough, for one stick (walk and aim) or two (sticks: 2). */
const padMarks = (): (PadMark & { sticks?: 1 | 2 })[] => [
  { sticks: 1, glyphs: ['LS'], caption: t('Sideways to walk, up or down to aim: a little for precision, fully for speed') },
  { sticks: 2, glyphs: ['LS'], caption: t('Walk: a little for small careful steps, fully to run') },
  { sticks: 2, glyphs: ['RS'], caption: t('Aim: a little for fine aim') },
  { glyphs: ['RT'], caption: t('Hold to charge, release to fire') },
  { glyphs: ['A', 'X', 'B'], caption: t('Jump, high jump and back jump') },
  { glyphs: ['Y', 'LB', 'RB'], caption: t('Weapons menu, previous and next weapon') },
  { glyphs: ['↑', '↓'], caption: t("The weapon's timer or angle") },
  { sticks: 1, glyphs: ['RS', 'L3'], caption: t('Look around, center the camera') },
  { sticks: 2, glyphs: ['L3'], caption: t('Center the camera') },
  { glyphs: ['Start', 'View'], caption: t('Pause; more (minimap, volume, chat, help)') },
]
/** The controller's walkthrough for the current stick mode (also the Help menu's list). */
export const padWalkthrough = (twoSticks = coach.twoSticks): Mark[] =>
  padMarks().filter((m) => !m.sticks || m.sticks === (twoSticks ? 2 : 1)).map((m) => ({ target: 'pad', gesture: 'tap', ...m }))

/** Things a player does (noted by the controls), which hints teach until done. */
export type Deed = 'move' | 'aim' | 'fire' | 'weapon' | 'pan'
/** Hesitation hints, by priority: shown once each, only while `deed` was never
 *  done, and once `after` was. */
const hints = (): (Mark & { deed: Deed; after?: Deed; pad: PadMark | ((twoSticks: boolean) => PadMark) })[] => [
  { deed: 'move', target: 'move', caption: t('Push the stick sideways to walk'), gesture: 'drag', pad: { glyphs: ['LS'], caption: t('Push the stick sideways to walk') } },
  { deed: 'weapon', target: 'field', caption: t('Touch and hold the battlefield to choose a weapon'), gesture: 'long-press', pad: { glyphs: ['Y'], caption: t('Choose a weapon') } },
  { deed: 'aim', target: 'aim', caption: t('Push the stick up or down to aim'), gesture: 'drag', pad: (two) => ({ glyphs: [two ? 'RS' : 'LS'], caption: t('Push the stick up or down to aim') }) },
  { deed: 'fire', after: 'aim', target: 'fire', caption: t('Hold to charge, release to fire'), gesture: 'hold', pad: { glyphs: ['RT'], caption: t('Hold to charge, release to fire') } },
  { deed: 'pan', target: 'field', caption: t('Drag the battlefield to look around'), gesture: 'drag', pad: (two) => (two ? { glyphs: ['L3'], caption: t('Center the camera') } : { glyphs: ['RS'], caption: t('Look around') }) },
]
const HESITATION_MS = 6000
const HINTED_GAMES = 2 // hints only in the first games

const record = persisted('warmux.touch', { walkthrough: 0, padWalkthrough: 0, games: 0, done: [] as Deed[], hinted: [] as Deed[] })

/** pad: the player uses a controller; twoSticks: the two-joystick setting. */
export const coach = reactive({ step: -1, hint: null as Mark | null, pad: false, twoSticks: false })
const walkthrough = () => (coach.pad ? padWalkthrough() : touchWalkthrough())
const seen = (): 'padWalkthrough' | 'walkthrough' => (coach.pad ? 'padWalkthrough' : 'walkthrough')
/** The mark on screen: the walkthrough's step, else a hint. */
export const currentMark = (): Mark | null => walkthrough()[coach.step] ?? coach.hint
export const walkthroughLength = () => walkthrough().length

export function startWalkthrough() { coach.hint = null; coach.step = 0 }
export function nextStep() { if (++coach.step >= walkthrough().length) endWalkthrough() }
export function endWalkthrough() { coach.step = -1; record[seen()] = WALKTHROUGH_VERSION }
/** Shows the walkthrough (touch or controller) unless this version was seen. */
export function offerWalkthrough() { if (record[seen()] < WALKTHROUGH_VERSION && coach.step < 0) startWalkthrough() }
/** Shows the walkthroughs again at the next chance (Help menu). */
export function replayWalkthrough() { record.walkthrough = record.padWalkthrough = 0 }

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
    const due = hints().find((h) => !record.done.includes(h.deed) && !record.hinted.includes(h.deed) && (!h.after || record.done.includes(h.after)))
    if (!due) return
    record.hinted.push(due.deed)
    const pad = typeof due.pad === 'function' ? due.pad(coach.twoSticks) : due.pad
    coach.hint = coach.pad ? { target: 'pad', gesture: 'tap', ...pad } : due
  }, 500)
  return () => clearInterval(timer)
}
