import { describe, expect, it } from 'vitest'
import { keyLabel, sendAction } from './keys'

// Node has no KeyboardEvent; this is all keys.ts relies on.
globalThis.KeyboardEvent ??= class extends Event {
  key: string; code: string
  constructor(type: string, init: KeyboardEventInit) { super(type, init); this.key = init.key!; this.code = init.code! }
} as never

describe('touch keys', () => {
  it('presses modifiers first and releases them last', () => {
    const seen: string[] = []
    const target = new EventTarget()
    for (const t of ['keydown', 'keyup']) target.addEventListener(t, (e) => {
      const k = e as KeyboardEvent
      seen.push(`${t}:${k.key}:${k.keyCode}`)
    })
    const highJump = { key: 'return', action: 'high_jump', shift: true } as const
    sendAction(target, highJump, true)
    sendAction(target, highJump, false)
    expect(seen).toEqual(['keydown:Shift:16', 'keydown:Enter:13', 'keyup:Enter:13', 'keyup:Shift:16'])
  })

  it('labels bindings like the help screen', () => {
    expect(keyLabel({ key: 'return', action: 'back_jump', control: true })).toBe('Ctrl + Enter')
    expect(keyLabel({ key: 'f10', action: 'fullscreen' })).toBe('F10')
  })
})
