// Touch controls are plain KeyboardEvents sent to the canvas (they bubble to
// window, where SDL listens), using the engine's default bindings from
// engine/data/warmux_default_config.xml (catalog.keyBindings).
import type { KeyBinding } from './bridge'

/** SDL key name → DOM key / code / legacy keyCode (SDL's Emscripten backend reads keyCode). */
const DOM_KEYS: Record<string, [key: string, code: string, keyCode: number]> = {
  left: ['ArrowLeft', 'ArrowLeft', 37], up: ['ArrowUp', 'ArrowUp', 38],
  right: ['ArrowRight', 'ArrowRight', 39], down: ['ArrowDown', 'ArrowDown', 40],
  return: ['Enter', 'Enter', 13], space: [' ', 'Space', 32], tab: ['Tab', 'Tab', 9],
  escape: ['Escape', 'Escape', 27], pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34],
  shift: ['Shift', 'ShiftLeft', 16], control: ['Control', 'ControlLeft', 17], alt: ['Alt', 'AltLeft', 18],
  kp_plus: ['+', 'NumpadAdd', 107], kp_minus: ['-', 'NumpadSubtract', 109],
}
function domKey(name: string): [string, string, number] {
  if (DOM_KEYS[name]) return DOM_KEYS[name]
  if (/^f\d+$/.test(name)) return [name.toUpperCase(), name.toUpperCase(), 111 + Number(name.slice(1))]
  if (/^\d$/.test(name)) return [name, `Digit${name}`, name.charCodeAt(0)]
  return [name, `Key${name.toUpperCase()}`, name.toUpperCase().charCodeAt(0)]
}

const MODIFIERS = ['shift', 'control', 'alt'] as const

export function sendKey(target: EventTarget, name: string, down: boolean) {
  const [key, code, keyCode] = domKey(name)
  const event = new KeyboardEvent(down ? 'keydown' : 'keyup', { key, code, bubbles: true, cancelable: true })
  for (const prop of ['keyCode', 'which']) Object.defineProperty(event, prop, { get: () => keyCode })
  target.dispatchEvent(event)
}

/** Press (or release) the key combination bound to an engine action. */
export function sendAction(target: EventTarget, binding: KeyBinding, down: boolean) {
  const mods = MODIFIERS.filter((m) => binding[m])
  const sequence = down ? [...mods, binding.key] : [binding.key, ...mods.reverse()]
  for (const name of sequence) sendKey(target, name, down)
}

const KEY_LABELS: Record<string, string> = {
  left: '←', right: '→', up: '↑', down: '↓', return: 'Enter', space: 'Space', escape: 'Esc',
  pageup: 'PgUp', pagedown: 'PgDn', kp_plus: 'Num +', kp_minus: 'Num −', control: 'Ctrl',
}
export const keyLabel = (b: KeyBinding) =>
  [...MODIFIERS.filter((m) => b[m]), b.key]
    .map((k) => KEY_LABELS[k] ?? k[0].toUpperCase() + k.slice(1))
    .join(' + ')

export const actionLabel = (action: string) =>
  (action[0].toUpperCase() + action.slice(1)).replace(/_/g, ' ').replace(/(\D)(\d)/, '$1 $2')
