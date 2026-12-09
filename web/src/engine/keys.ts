// Key labels for the help and key-binding screens, from the engine's
// bindings (engine/data/warmux_default_config.xml → catalog.keyBindings).
import type { KeyBinding } from './bridge'

const MODIFIERS = ['shift', 'control', 'alt'] as const

const KEY_LABELS: Record<string, string> = {
  left: '←', right: '→', up: '↑', down: '↓', return: 'Enter', space: 'Space', escape: 'Esc',
  pageup: 'PgUp', pagedown: 'PgDn', kp_plus: 'Num +', kp_minus: 'Num −', control: 'Ctrl',
}
export const keyLabel = (b: KeyBinding) =>
  [...MODIFIERS.filter((m) => b[m]), b.key]
    .map((k) => KEY_LABELS[k] ?? k[0].toUpperCase() + k.slice(1))
    .join(' + ')

export const actionLabel = (action: string) =>
  (action[0].toUpperCase() + action.slice(1)).replace(/_/g, ' ').replace(/([a-z])(\d)/i, '$1 $2')
