import { describe, expect, it } from 'vitest'
import { actionLabel, keyLabel } from './keys'

describe('key labels', () => {
  it('labels bindings like the help screen', () => {
    expect(keyLabel({ key: 'return', action: 'back_jump', control: true })).toBe('Ctrl + Enter')
    expect(keyLabel({ key: 'f10', action: 'fullscreen' })).toBe('F10')
  })
  it('names actions', () => expect(actionLabel('weapon_8')).toBe('Weapon 8'))
})
