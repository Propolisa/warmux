import { describe, expect, it } from 'vitest'
import { energyColor, menuGrid, windColor } from './hud'
import { labelShift } from './labels'

describe('HUD colors (graphism.xml)', () => {
  it('interpolates the energy bar like EnergyBar::Actu', () => {
    expect(energyColor(100)).toBe('rgb(21 100 136)')
    expect(energyColor(0)).toBe('rgb(164 0 0)')
    expect(energyColor(50)).toBe('rgb(228 166 0)')
    expect(energyColor(150)).toBe('rgb(21 100 136)') // more than the initial energy
    expect(energyColor(16.5)).toBe('rgb(180 40 0)') // halfway between 0% and 33%
  })
  it('colors the wind by its strength', () => {
    expect(windColor(0)).toBe('rgb(114 206 13)')
    expect(windColor(-100)).toBe('rgb(156 9 9)')
    expect(windColor(50)).toBe(windColor(-50))
  })
})

describe('weapons menu layout (WeaponsMenu::AddWeapon)', () => {
  it('puts categories 1-5 in rows and 6-7 in tool columns, in order', () => {
    const w = (id: string, category: number) => ({ id, category })
    const { rows, tools } = menuGrid([w('a', 1), w('b', 3), w('c', 1), w('d', 6), w('e', 7), w('f', 7), w('x', 0)])
    expect(rows.map((r) => r.map((i) => i.id))).toEqual([['a', 'c'], [], ['b'], [], []])
    expect(tools.map((c) => c.map((i) => i.id))).toEqual([['d'], ['e', 'f']])
  })
})

describe('labels at the top of the screen (labels.ts)', () => {
  const minimap = { top: 8, bottom: 208, left: 300, right: 400 }
  it('leaves labels alone away from the edge and the controls', () => {
    expect(labelShift(300, 260, 297, 100, 160, 0, [minimap])).toBe(0)
  })
  it('holds a label under the top edge while its character shows', () => {
    expect(labelShift(20, -21, 17, 100, 160, 0, [])).toBe(23)
    expect(labelShift(-10, -51, -13, 100, 160, 0, [])).toBe(0) // the character is above the screen
  })
  it('holds a label under a control its character is below', () => {
    expect(labelShift(230, 189, 227, 320, 380, 0, [minimap])).toBe(21)
  })
  it('fades a label whose character is behind a control', () => {
    expect(labelShift(150, 109, 147, 320, 380, 0, [minimap])).toBeNull()
  })
})

describe('the pointer (pointer.ts)', () => {
  const cursors = { pointer_aim: { file: 'interface/whitetheme/cursors/hand-fire.png', x: 7, y: 10 } }
  it("uses cursors.xml's art and hotspot, the system pointer, or none", async () => {
    const { pointerCss } = await import('./pointer')
    const url = (p: string) => `https://x/assets/${p}`
    expect(pointerCss('pointer_aim', cursors, url)).toBe('url("https://x/assets/interface/whitetheme/cursors/hand-fire.png") 7 10, auto')
    expect(pointerCss('', cursors, url)).toBe('')
    expect(pointerCss('none', cursors, url)).toBe('none')
  })
})
