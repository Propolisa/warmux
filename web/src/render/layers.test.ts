import { describe, expect, it } from 'vitest'
import { compose, depth, EFFECTS, layer, LAYER_GROUND, LAYER_INTERFACE, LAYER_LABELS, LAYER_OBJECTS, look, order, PLAIN, readLayer, type Draw } from './layers'

describe('layers', () => {
  it('reads a LAYER record: id, z, transform', () => {
    const words = new ArrayBuffer(16 * 4), i = new Int32Array(words), f = new Float32Array(words)
    i[0] = 11; i[1] = 2; f[2] = -0.5; f.set([2, 0, 0, 2, -10, 4], 3)
    expect(readLayer(i, f, 0)).toEqual({ id: 2, name: 'sky 2', z: -0.5, m: [2, 0, 0, 2, -10, 4], screen: false, text: false, front: false })
    expect(layer(LAYER_GROUND, 0).name).toBe('ground')
    expect(layer(LAYER_LABELS, 0.002)).toMatchObject({ text: true, front: true }) // over the ground's 3D parts too
    expect(layer(LAYER_GROUND, 0).front).toBe(false)
    expect(layer(LAYER_INTERFACE, 1).screen).toBe(true)
  })

  it('composes transforms: b, then a', () => {
    expect(compose([2, 0, 0, 2, 1, 1], [1, 0, 0, 1, 5, 6])).toEqual([2, 0, 0, 2, 11, 13])
  })

  it('puts the back at depth 1, the front at 0, a layer\'s later draws nearer', () => {
    expect(depth(-1, 0)).toBe(1)
    expect(depth(1, 0)).toBe(0)
    expect(depth(0, 1)).toBeLessThan(depth(0, 0))
    expect(depth(0, 1e9)).toBeGreaterThan(depth(0.002, 0)) // steps stay in their layer's band
  })

  it('orders opaque draws front to back, then the rest back to front, the screen last', () => {
    const sky = layer(0, -1), ground = layer(LAYER_GROUND, 0), objects = layer(LAYER_OBJECTS, 0.002), screen = layer(LAYER_INTERFACE, 1)
    const d = (name: string, l: Draw['layer'], step: number, opaque: boolean) => ({ name, layer: l, step, opaque })
    const draws = [d('far sky', sky, 0, true), d('ground', ground, 0, false), d('sprite', objects, 0, false),
      d('box', objects, 1, true), d('label', objects, 2, false), d('hud', screen, 0, false)]
    expect(order(draws).map((x) => x.name)).toEqual(['box', 'far sky', 'ground', 'sprite', 'label', 'hud'])
  })

  it('leaves text and the screen out of effects', () => {
    expect(look(layer(0, -1), EFFECTS.depth)).not.toEqual(PLAIN)
    expect(look(layer(LAYER_LABELS, 0.002), EFFECTS.depth)).toEqual(PLAIN)
    expect(look(layer(LAYER_INTERFACE, 1), EFFECTS.fog)).toEqual(PLAIN)
    expect(look(layer(0, -1), null)).toEqual(PLAIN)
  })
})
