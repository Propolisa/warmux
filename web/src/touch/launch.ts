// How each weapon is used on a touch screen, past the aim stick (Sling.vue),
// which aims and charges as the engine says (turn.aim, turn.charge): the
// launch button's picture and name when the stick turns into it (a weapon
// that doesn't aim, or once its angle is locked: in flight, hooked), a target
// picked on the map first, the steering pad once it flies (or a button held
// to thrust, for the jet pack), and the coach line that tells what to do.
// The pictures are drawn by hand in the game's GUI style
// (web/art/vector/ui/launch-*.svg). A weapon not listed here aims (or is
// used) as the stick and button already say.
import throwIcon from '../../art/vector/ui/launch-throw.svg'
import dropIcon from '../../art/vector/ui/launch-drop.svg'
import useIcon from '../../art/vector/ui/launch-use.svg'
import callIcon from '../../art/vector/ui/launch-call.svg'
import detonateIcon from '../../art/vector/ui/launch-detonate.svg'
import teleportIcon from '../../art/vector/ui/launch-teleport.svg'
import buildIcon from '../../art/vector/ui/launch-build.svg'
import thrustIcon from '../../art/vector/ui/launch-thrust.svg'
import { t } from '../i18n'

export type LaunchKind = 'throw' | 'drop' | 'use' | 'call' | 'detonate' | 'teleport' | 'build' | 'thrust'
export type Steer = 'move_left' | 'up' | 'down' | 'move_right' // the engine's actions

export interface Flow {
  /** The launch button: what pressing it does. 'thrust' is held: it thrusts
   *  (up) while held, switching the weapon on first when it is off
   *  (turn.flying); the walking stick steers. */
  kind: LaunchKind
  /** For a weapon that fires at a click (its ChooseTarget shoots), the map
   *  is tapped first: a reticle stays there, the launch button confirms it
   *  (as a click there). The others that take a target keep the engine's
   *  (the anvil, the automatic bazooka: tap, then fire). */
  target?: true
  /** The target's direction can be turned (the air attack's planes come from
   *  the side the character faces). */
  facing?: true
  /** The weapon's angle turns by steps (the girder: the mouse wheel). */
  rotate?: true
  /** Arrows to steer with, big, once the angle is locked (in flight, hooked)
   *  or always for a weapon that never aims. */
  steer?: readonly Steer[]
  /** The arrows steer a launched thing (turn.flying): shown, the jumps and
   *  weapons aside, only while it flies. */
  flies?: true
  /** The coach line, while the weapon is in hand. */
  hint?: () => string
}

const LR = ['move_left', 'move_right'] as const
/** Weapons (engine ids, turn.weapon) by how they are used (engine/src/weapon). */
export const FLOWS: Record<string, Flow> = {
  bounce_ball: { kind: 'throw' }, // thrown at its fixed angle
  dynamite: { kind: 'drop' }, // set down at the feet, lit
  minelauncher: { kind: 'drop' },
  air_attack: { kind: 'call', target: true, facing: true, hint: () => t('Tap the map to place the target, choose where the planes come from, then call them in') },
  anvil_launcher: { kind: 'call', hint: () => t('Tap the map to place the target, then call the anvil in') },
  teleportation: { kind: 'teleport', target: true, hint: () => t('Tap the map where you want to go, then teleport') },
  construct: { kind: 'build', target: true, rotate: true, hint: () => t('Tap the map to place the girder, turn it, then build') },
  automatic_bazooka: { kind: 'use', hint: () => t('Tap the map to mark the target, then pull back to fire') }, // the engine keeps its mark
  tux: { kind: 'detonate', steer: LR, flies: true, hint: () => t('Pull back to launch, steer with the arrows, press to blow it up') },
  gnulauncher: { kind: 'detonate', hint: () => t('Pull back to fire, press again to blow it up') }, // in flight
  polecatlauncher: { kind: 'detonate', hint: () => t('Pull back to fire, press again to blow it up') },
  suicide: { kind: 'detonate' },
  jetpack: { kind: 'thrust', hint: () => t('Hold the jet button to fly, steer with the stick') },
  grapple: { kind: 'use', steer: ['move_left', 'up', 'down', 'move_right'], flies: true, hint: () => t('Pull back to shoot the rope, swing and climb with the arrows, press to let go') },
  parachute: { kind: 'use', hint: () => t('The parachute opens by itself as you fall: jump off, then steer with the stick') },
  lowgrav: { kind: 'use', hint: () => t('Press to lower the gravity until you change weapons') },
  airhammer: { kind: 'use', hint: () => t('Hold to drill down') },
  skip_turn: { kind: 'use' },
}

const NONE: Flow = { kind: 'use' }
export const flowOf = (weapon: string | undefined): Flow => (weapon && FLOWS[weapon]) || NONE
export const launchKind = (weapon: string | undefined): LaunchKind => flowOf(weapon).kind

const ICONS: Record<LaunchKind, string> = {
  throw: throwIcon, drop: dropIcon, use: useIcon, call: callIcon, detonate: detonateIcon, teleport: teleportIcon, build: buildIcon, thrust: thrustIcon,
}
export const launchIcon = (kind: LaunchKind) => ICONS[kind]

/** The button's accessible name (translated, reactive on the language). */
export function launchLabel(kind: LaunchKind): string {
  switch (kind) {
    case 'throw': return t('Throw')
    case 'drop': return t('Drop')
    case 'call': return t('Call in')
    case 'detonate': return t('Detonate')
    case 'use': return t('Use')
    case 'teleport': return t('Teleport')
    case 'build': return t('Build')
    case 'thrust': return t('Thrust')
  }
}
