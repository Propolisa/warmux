import { describe, expect, it, vi } from 'vitest'

vi.mock('../i18n', () => ({ t: (msgid: string, ...args: unknown[]) => msgid.replace(/%[sdu]/g, () => String(args.shift())) }))
const { actionLabel, keyLabel } = await import('./keys')

describe('key labels', () => {
  it('labels bindings like the help screen', () => {
    expect(keyLabel({ key: 'return', action: 'back_jump', control: true })).toBe('Ctrl + Enter')
    expect(keyLabel({ key: 'f10', action: 'fullscreen' })).toBe('F10')
  })
  it('names actions as the engine', () => {
    expect(actionLabel('weapon_8')).toBe('Explosion delay of 8')
    expect(actionLabel('move_camera_up')).toBe('Move camera up')
  })
})
