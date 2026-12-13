// A map's parts in 2D and 3D: what its config.xml declares (engine/data/map/
// map.dtd, docs/ARCHITECTURE.md "3D layers"), read here for the page, the
// catalog (web/scripts/gen-catalog.mjs imports this file as it is: no imports,
// erasable types only) and the tests.
//
//   <parts>
//     <part kind="3d" model="generator:amoebas" mask="shapes" depth="150" pattern="dots" colors="#913b3b #c38484" />
//     <part kind="3d" model="generator:island" mask="rock.png" x="40" y="900" />
//     <part kind="3d" model="house.glb" mask="house.png" x="300" y="420" />
//     <part kind="3d" layer="sky 1" model="hills.glb" />
//   </parts>
//
// What no 3d part covers is 2d, as it always was: its layer's image. A 3d
// part is drawn from a model (a glb file in the map's directory, or one a
// generator makes when the map loads) in place of its layer's pixels; the
// engine never sees the model: the ground's pixels are the play plane's mask,
// for collisions, as they were. A part across the play plane gives its mask
// there, which its model's slice at z = 0 must equal; one wholly in front
// of the plane or behind it gives none.

export type Part = {
  kind: '2d' | '3d'
  /** The engine's layer it belongs to, as the renderer names them: 'ground' (the play plane), 'sky 0' (the farthest) … */
  layer: string
  /** 3d: a glb file (under the map's directory) or a generator's name. */
  model: { file: string } | { generator: string } | null
  /**
   * 3d: the part's mask at the play plane (where its slice at z = 0 is):
   * 'shapes', a generated ground's shapes (before the images merged onto
   * them), or an image whose pixels of alpha ≥ the map's alpha_threshold are
   * the mask; null: the part does not cross the plane.
   */
  mask: 'shapes' | { file: string } | null
  /** Where the model's and the mask's origin is, in the layer's pixels. */
  x: number
  y: number
  /** A generator's thickness, at most, pixels (half in front of the plane, half behind). */
  depth: number
  /**
   * 3d: a pattern drawn on the model in place of its colours, in 3D (so it
   * wraps round it), never repeating, the same on every peer: 'dots', round
   * blobs of the second colour on the first; 'pebbles', irregular ones of the
   * second and third. null: the model's own colours.
   */
  pattern: { kind: PatternKind; colors: [number, number, number][] } | null
}

export const PATTERNS = { dots: 2, pebbles: 3 } as const // each kind's colours
export type PatternKind = keyof typeof PATTERNS

/** What a generated ground looks like (map/random_map.cpp reads the same). */
/** A map's look; `closed`: the image's edges its pad lies past (empty: nothing there), as contour.ts Mask's. */
export type Look = { texture: string | null; border: [number, number, number]; borderSize: number; alphaThreshold: number; closed: number }

export const GENERATORS = ['island', 'amoebas'] as const
export type Generator = (typeof GENERATORS)[number]
/** Five characters' width (engine/src/character/body.h: every skin is drawn in a 30 px wide frame). */
export const DEPTH = 150

const comments = (xml: string) => xml.replace(/<!--[\s\S]*?-->/g, '')
const attrs = (tag: string): Record<string, string> =>
  Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1], m[2]]))
const value = (xml: string, name: string) => xml.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`))?.[1]

/** A config.xml's parts (none: a 2D map). Throws on a part that breaks the contract. */
export function readParts(xml: string): Part[] {
  const block = comments(xml).match(/<parts>([\s\S]*?)<\/parts>/)?.[1] ?? ''
  return [...block.matchAll(/<part\b[^>]*>/g)].map((m) => part(attrs(m[0])))
}

const invalid = (what: string, value: string) => new Error(`part: ${what}: "${value}"`)

function part(a: Record<string, string>): Part {
  const kind = a.kind
  if (kind !== '2d' && kind !== '3d') throw invalid('kind, neither 2d nor 3d', kind)
  const number = (name: string, dflt: number) => {
    const v = a[name] === undefined ? dflt : Number(a[name])
    if (!Number.isFinite(v)) throw invalid(name + ', not a number', a[name])
    return v
  }
  const layer = a.layer ?? 'ground'
  const model: Part['model'] = !a.model ? null : a.model.startsWith('generator:') ? { generator: a.model.slice(10) } : { file: a.model }
  const mask = !a.mask ? null : a.mask === 'shapes' ? 'shapes' : { file: a.mask }
  if (kind === '2d') {
    if (model || mask) throw new Error('part: a 2d part is its layer\'s image: no model, no mask')
  } else if (!model) throw new Error('part: a 3d part needs a model')
  else if ('generator' in model && !(GENERATORS as readonly string[]).includes(model.generator))
    throw invalid('generator, none of ' + GENERATORS.join(', '), model.generator)
  else if ('generator' in model && !mask) throw new Error('part: a generator lifts a mask into a solid: it needs one')
  else if ('file' in model && !/\.glb$/i.test(model.file)) throw invalid('model, not a .glb', model.file)
  if (mask && layer !== 'ground') throw new Error('part: only the ground layer has a play plane to mask')
  const depth = number('depth', DEPTH)
  if (depth <= 0) throw new Error('part: depth must be positive')
  return { kind, layer, model, mask, x: number('x', 0), y: number('y', 0), depth, pattern: pattern(a, kind) }
}

function pattern(a: Record<string, string>, kind: '2d' | '3d'): Part['pattern'] {
  if (!a.pattern) return null
  if (kind === '2d') throw new Error('part: a 2d part is its layer\'s image: no pattern')
  const name = a.pattern as PatternKind
  if (!(name in PATTERNS)) throw invalid('pattern, none of ' + Object.keys(PATTERNS).join(', '), a.pattern)
  const colors = (a.colors ?? '').trim().split(/\s+/).filter(Boolean)
  if (colors.length !== PATTERNS[name] || !colors.every((c) => /^#[0-9a-f]{6}$/i.test(c)))
    throw invalid('colors, ' + PATTERNS[name] + ' as #rrggbb for ' + name, a.colors ?? '')
  return { kind: name, colors: colors.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as [number, number, number]) }
}

/** A config.xml's scene script (`<scene>name</scene>`: web/maps/<name>/scene.js, docs/3D-MAPS.md), or null. */
export const readScene = (xml: string): string | null => value(comments(xml), 'scene') || null

/** Whether a config.xml declares a 3D part: the map needs a renderer with 3D layers to be seen as made. */
export const needs3d = (xml: string) => readParts(xml).some((p) => p.kind === '3d')

/** A generated ground's look from its config.xml: its texture, its border's colour and width, its alpha threshold. */
export function readLook(xml: string): Look {
  const x = comments(xml)
  const surface = x.match(/<surface\b[^>]*name="texture"[^>]*>/)?.[0]
  const color = x.match(/<color\b[^>]*name="border_color"[^>]*>/)?.[0]
  const c = color ? attrs(color) : {}
  const pad = (name: string) => { const tag = x.match(new RegExp(`<point\\b[^>]*name="${name}"[^>]*>`))?.[0]; return tag ? attrs(tag) : {} }
  const [ul, lr] = [pad('upper_left_pad'), pad('lower_right_pad')], padded = value(x, 'add_pad') === '1'
  return {
    texture: surface ? attrs(surface).file ?? null : null,
    border: [Number(c.r ?? 0), Number(c.g ?? 0), Number(c.b ?? 0)],
    borderSize: Number(value(x, 'border_size') ?? 8),
    alphaThreshold: Number(value(x, 'alpha_threshold') ?? 255),
    closed: padded ? (Number(ul.x) > 0 ? 1 : 0) | (Number(lr.x) > 0 ? 2 : 0) | (Number(ul.y) > 0 ? 4 : 0) | (Number(lr.y) > 0 ? 8 : 0) : 0,
  }
}

export type Side = 'behind' | 'plane' | 'front'

/**
 * Where a 3D part draws, from its model's depth (z, away from the viewer): a
 * part with a mask is the ground, across the plane (drawn before the
 * sprites, their depth tested against it); else wholly behind the plane,
 * wholly in front (drawn after the sprites, over them), or across it.
 */
export function sideOf(part: Pick<Part, 'mask'>, minZ: number, maxZ: number): Side {
  if (part.mask) return 'plane'
  return minZ >= 0 ? 'behind' : maxZ <= 0 ? 'front' : 'plane'
}
