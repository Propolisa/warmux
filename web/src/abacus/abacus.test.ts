import { describe, expect, it } from 'vitest'
import { GROUND, THINGS, groundText, icon, maskText, rod, rowsPicture, shadeText, teamLook, TEAMS } from './glyphs'
import { GLIDE, Glider } from './world'
import source from '../../../engine/src/web/text.cpp?raw'

describe('the text', () => {
  it('has a character for every thing the engine names, in its order', () => {
    const names = source.match(/enum Thing \{([^}]*)\}/)![1].split(',').map((s) => s.trim())
    expect(THINGS.length).toBe(names.length)
    expect(THINGS[names.indexOf('GNU')][0]).toBe('🦄')
  })
  it('writes the ground by quarters, a character a cell', () => {
    expect(GROUND).toHaveLength(16)
    expect(groundText(new Uint8Array([0, 15, 12, 3]), 2)).toBe(' #\n_"')
    const rgba = new Uint8Array(4 * 4 * 4).fill(0) // the lower half opaque
    for (let i = 8; i < 16; i++) rgba[i * 4 + 3] = 255
    expect(maskText(rgba, 4, 4, 2, 2)).toBe('  \n##')
    expect(shadeText([0, 0, 0, 255, 255, 255, 255, 255], 2)).toBe(' @')
  })
  it('has a mark of its own for every weapon', () => {
    const marks = [...new Set(Object.keys(import.meta.glob('../../../engine/data/weapon/*/*')).map((f) => f.split('/').at(-2)!)), 'automatic'].map((id) => [id, icon(id === 'automatic' ? 'weapon/bazooka/bazooka_auto_ico.png' : `weapon/${id}/x.png`)[0]])
    expect(marks.length).toBeGreaterThan(30)
    expect(marks.filter(([name, mark]) => mark === 'x' || marks.some(([other, same]) => other !== name && same === mark))).toEqual([])
  })
  it('draws every fighter as an ampersand, each team in its own colour', () => {
    const looks = TEAMS.map((_, i) => teamLook(i))
    expect(looks.every(([glyph]) => glyph === '&')).toBe(true)
    expect(new Set(looks.map(([, color]) => color)).size).toBe(8)
  })
  it('has rods as long at any value, and pictures safe to put in CSS', () => {
    expect([rod(0), rod(0.5), rod(1)].map((s) => s.length)).toEqual([11, 11, 11])
    expect(rowsPicture('<&\n"', 10, 10)).not.toMatch(/["'<\s]/)
    expect(icon('menu/i_help.png')[0]).toBe('?')
    expect(icon('weapon/unheard_of/zap.png')[0]).toBe('za')
  })
})

describe('Glider', () => {
  const style = () => ({ transform: '', transition: '' })
  it('glides to the next cell in the time since the last step', () => {
    const s = style(), g = new Glider(s)
    g.to(3, 2, 12, 24, 1000)
    expect(s).toEqual({ transform: 'translate(36px, 48px)', transition: 'none' }) // there at once
    g.to(4, 2, 12, 24, 1100)
    expect(s).toEqual({ transform: 'translate(48px, 48px)', transition: 'transform 100ms linear' })
    g.to(4, 2, 12, 24, 1150) // at rest: the glide goes on
    expect(s.transition).toBe('transform 100ms linear')
    g.to(5, 2, 12, 24, 9000)
    expect(s.transition).toBe(`transform ${GLIDE[1]}ms linear`)
  })
  it('cuts to a far cell, or when told', () => {
    const s = style(), g = new Glider(s)
    g.to(0, 0, 12, 24, 0)
    g.to(80, 0, 12, 24, 50)
    expect(s.transition).toBe('none')
    g.to(81, 0, 10, 20, 100, true)
    expect(s).toEqual({ transform: 'translate(810px, 0px)', transition: 'none' })
  })
})
