// The launch button's picture and name (Sling.vue): for a weapon that doesn't
// aim (turn.aim null), by what pressing it does. The pictures are drawn by
// hand in the game's GUI style (web/art/vector/ui/launch-*.svg, see its README).
// A weapon not listed here gets USE.
import throwIcon from '../../art/vector/ui/launch-throw.svg'
import dropIcon from '../../art/vector/ui/launch-drop.svg'
import useIcon from '../../art/vector/ui/launch-use.svg'
import callIcon from '../../art/vector/ui/launch-call.svg'
import detonateIcon from '../../art/vector/ui/launch-detonate.svg'
import { t } from '../i18n'

export type LaunchKind = 'throw' | 'drop' | 'use' | 'call' | 'detonate'

/** Weapons (engine ids, turn.weapon) by what their launch button does. Those
 *  that aim show the button only while their angle is locked (in flight, hooked). */
export const WEAPONS: Record<LaunchKind, readonly string[]> = {
  throw: ['bounce_ball'], // thrown at its fixed angle
  drop: ['dynamite', 'minelauncher'], // set down at the feet, lit
  call: ['air_attack', 'anvil_launcher'], // falls from the sky on the target tapped
  detonate: ['suicide', 'gnulauncher', 'polecatlauncher'], // blows up now (the gnu, the polecat: in flight)
  use: ['jetpack', 'parachute', 'lowgrav', 'airhammer', 'skip_turn', 'teleportation', 'construct', 'grapple'],
}
const KIND = new Map(Object.entries(WEAPONS).flatMap(([kind, ids]) => ids.map((id) => [id, kind as LaunchKind])))

export const launchKind = (weapon: string | undefined): LaunchKind => (weapon && KIND.get(weapon)) || 'use'

const ICONS: Record<LaunchKind, string> = { throw: throwIcon, drop: dropIcon, use: useIcon, call: callIcon, detonate: detonateIcon }
export const launchIcon = (kind: LaunchKind) => ICONS[kind]

/** The button's accessible name (translated, reactive on the language). */
export function launchLabel(kind: LaunchKind): string {
  switch (kind) {
    case 'throw': return t('Throw')
    case 'drop': return t('Drop')
    case 'call': return t('Call in')
    case 'detonate': return t('Detonate')
    case 'use': return t('Use')
  }
}
