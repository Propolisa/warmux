import { describe, expect, it } from 'vitest'
import { F, character } from '../hud/frame'
import { expectedCaps } from './layer3d/caps'
import { AUTO, AutoQuality, JUDGE_MS, LEVELS, TOASTER, quality } from './quality'

describe('Toaster Oven', () => {
  it('is no level of the scale: Auto stops at Low', () => {
    expect(LEVELS as readonly string[]).not.toContain(TOASTER)
    const store = { getItem: () => null, setItem: () => {} }
    const auto = quality(AUTO, store, 'a', 60, 2) as AutoQuality
    for (let t = 0; t < 5 * JUDGE_MS; t += 500) auto.frame(500)
    expect(LEVELS[auto.level]).toBe('low')
  })

  it('draws no 3D maps, as Low', () => {
    expect(expectedCaps(TOASTER, true, true).supports3dLayers).toBe(false)
    expect(expectedCaps('low', true, true).supports3dLayers).toBe(false)
    expect(expectedCaps('medium', true, true).supports3dLayers).toBe(true)
  })

  it('leaves the characters after the header (engine/src/web/overlay.cpp)', () => {
    const d = new Float32Array(F.base + 1 + 7)
    d[F.characters] = 1
    d.set([10, 20, 100], F.base + 1)
    expect(character(d, 0)).toMatchObject({ x: 10, y: 20, energy: 100 })
  })
})
