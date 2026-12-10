import { describe, expect, it } from 'vitest'
import { energyColor, menuGrid, windColor } from './hud'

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
