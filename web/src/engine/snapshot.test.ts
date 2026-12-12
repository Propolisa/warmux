import { describe, expect, it, vi } from 'vitest'

vi.mock('./session', () => ({}))
vi.mock('../store', () => ({}))
vi.mock('../log', () => ({}))
vi.stubGlobal('location', { search: '' })
vi.stubGlobal('addEventListener', () => {})
const { FORMAT, parseSnapshot, snapshotName, toBase64 } = await import('./snapshot')

describe('debug snapshots', () => {
  it('encodes a replay as base64, in pieces, as atob reads it back', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7919) & 255)
    expect(Uint8Array.from(atob(toBase64(bytes)), (c) => c.charCodeAt(0))).toEqual(bytes)
  })
  it('names the file after the map and the game time', () => {
    expect(snapshotName('island3d', 125_900, new Date(2026, 11, 3, 9, 5, 7))).toBe('warmux-island3d-2m05s-20261203-090507.json')
    expect(snapshotName('a b/c', 0, new Date(2026, 0, 1))).toBe('warmux-a_b_c-0m00s-20260101-000000.json')
  })
  it('opens only its own format', () => {
    const s = { format: FORMAT, version: 1, game: { map: 'x', time: 0, x: 0, y: 0, zoom: 1, replay: '' } }
    expect(parseSnapshot(JSON.stringify(s)).game.map).toBe('x')
    expect(() => parseSnapshot('{"format":"other"}')).toThrow()
    expect(() => parseSnapshot('not json')).toThrow()
  })
})
