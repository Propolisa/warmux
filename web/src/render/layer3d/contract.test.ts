import { describe, expect, it } from 'vitest'
import amoebas3d from '../../../../engine/data/map/amoebas3d/config.xml?raw'
import island3d from '../../../../engine/data/map/island3d/config.xml?raw'
import { needs3d, readLook, readParts, sideOf } from './contract'
import { DigField } from './digs'
import { shapes } from './generators'

const config = (parts: string) => `<resources><name>x</name><parts>${parts}</parts></resources>`

describe("a map's parts (config.xml)", () => {
  it('reads 3d parts, their defaults and their places', () => {
    expect(readParts(config('<part kind="3d" model="generator:island" mask="shapes" />'))).toEqual([
      { kind: '3d', layer: 'ground', model: { generator: 'island' }, mask: 'shapes', x: 0, y: 0, depth: 150, pattern: null }])
    expect(readParts(config('<part kind="3d" layer="sky 1" model="hills.glb" x="5" y="-7" depth="40"/>'))[0])
      .toMatchObject({ layer: 'sky 1', model: { file: 'hills.glb' }, mask: null, x: 5, y: -7, depth: 40 })
    expect(readParts(config('<part kind="2d" />'))[0]).toMatchObject({ kind: '2d', model: null })
    expect(readParts(config('<part kind="3d" model="a.glb" pattern="pebbles" colors="#dcd399 #D3D078 #c6be61" />'))[0].pattern)
      .toEqual({ kind: 'pebbles', colors: [[220, 211, 153], [211, 208, 120], [198, 190, 97]] })
  })
  it('refuses parts that break the contract', () => {
    for (const bad of [
      '<part kind="4d" model="a.glb" />', '<part kind="2d" model="a.glb" />', '<part kind="3d" />',
      '<part kind="3d" model="generator:cave" mask="shapes" />', '<part kind="3d" model="generator:island" />',
      '<part kind="3d" model="a.obj" />', '<part kind="3d" layer="sky 0" model="a.glb" mask="a.png" />',
      '<part kind="3d" model="a.glb" depth="0" />', '<part kind="3d" model="a.glb" x="left" />',
      '<part kind="3d" model="a.glb" pattern="stripes" colors="#000000 #ffffff" />', '<part kind="3d" model="a.glb" pattern="dots" colors="#000000" />',
      '<part kind="3d" model="a.glb" pattern="dots" colors="black white" />', '<part kind="2d" pattern="dots" colors="#000000 #ffffff" />',
    ]) expect(() => readParts(config(bad)), bad).toThrow()
  })
  it('tells 3D maps from 2D ones, comments aside', () => {
    expect(needs3d('<resources><name>x</name></resources>')).toBe(false)
    expect(needs3d(config('<!-- <part kind="3d" model="a.glb" /> -->'))).toBe(false)
    expect(needs3d(config('<part kind="2d" />'))).toBe(false)
    for (const [map, xml] of Object.entries({ amoebas3d, island3d })) {
      expect(needs3d(xml), map).toBe(true)
      expect(readLook(xml).texture).toBe('texture.png')
    }
  })
  it('draws a part with a mask across the plane, else on the side of it its model is', () => {
    expect(sideOf({ mask: 'shapes' }, -75, 75)).toBe('plane')
    expect(sideOf({ mask: null }, -110, -5)).toBe('front')
    expect(sideOf({ mask: null }, 0, 300)).toBe('behind')
    expect(sideOf({ mask: null }, -10, 10)).toBe('plane')
  })
})

describe('the ground as the engine shares it', () => {
  it('reads the shapes file (width, height, alpha) at the alpha threshold', () => {
    const file = new Uint8Array([3, 0, 0, 0, 1, 0, 0, 0, 255, 254, 0])
    expect(shapes(file, 255)).toEqual({ width: 3, height: 1, data: new Uint8Array([1, 0, 0]) })
    expect(shapes(file, 128).data).toEqual(new Uint8Array([1, 1, 0]))
  })
  it('keeps the holes dug as distances: inside, the rim, outside', () => {
    const f = new DigField(200, 100)
    f.dig(100, 50, 20, 10)
    const near = (v: number, want: number) => expect(Math.abs(v - want)).toBeLessThan(0.5)
    near(f.at(100, 70)[0], 0) // on the hole's edge
    expect(f.at(100, 50)[0]).toBeLessThan(-7) // dug (as deep as kept)
    const [hole, rim] = f.at(125, 50)
    near(hole, 5); near(rim, -5) // in the darkened rim
    expect(f.at(160, 50)[1]).toBeGreaterThan(20) // untouched
  })
})
