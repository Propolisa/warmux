// glTF binary (.glb): what a 3D part's model is, authored or generated. The
// writer makes one mesh with one material (its colour from a tiled image);
// the reader gets a file's triangles (positions, in its scene's frame), for
// checking a model against its mask.
import type { MeshData } from './pillow'

/** The material's extras the page reads (layer3d/material.ts): the border colour's band, like the 2D ground's; a generated solid's profile. */
export type Extras = { band?: { color: [number, number, number]; width: number }; profile?: object }

const GLB = 0x46546c67, JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942
const FLOAT = 5126, UINT = 5125, ARRAY_BUFFER = 34962, ELEMENT_ARRAY_BUFFER = 34963, REPEAT = 10497

const pad4 = (n: number) => (n + 3) & ~3

/** A glb of `mesh`, its colour `texture` (PNG bytes, tiled by the mesh's uvs) times `color` (linear RGBA), the insets as TEXCOORD_1. */
export function writeGlb(mesh: MeshData, texture: Uint8Array | null, extras: Extras = {}, color = [1, 1, 1, 1]): Uint8Array {
  const parts: Uint8Array[] = []
  const views: object[] = []
  let length = 0
  const view = (bytes: Uint8Array, target?: number) => {
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.byteLength, ...(target && { target }) })
    parts.push(bytes)
    length += pad4(bytes.byteLength)
    return views.length - 1
  }
  const bytes = (a: Float32Array | Uint32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
  const { positions: p } = mesh
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < p.length; i++) { min[i % 3] = Math.min(min[i % 3], p[i]); max[i % 3] = Math.max(max[i % 3], p[i]) }
  const count = p.length / 3
  const accessors = [
    { bufferView: view(bytes(p), ARRAY_BUFFER), componentType: FLOAT, count, type: 'VEC3', min, max },
    { bufferView: view(bytes(mesh.normals), ARRAY_BUFFER), componentType: FLOAT, count, type: 'VEC3' },
    { bufferView: view(bytes(mesh.uvs), ARRAY_BUFFER), componentType: FLOAT, count, type: 'VEC2' },
    { bufferView: view(bytes(mesh.insets), ARRAY_BUFFER), componentType: FLOAT, count, type: 'VEC2' },
    { bufferView: view(bytes(mesh.indices), ELEMENT_ARRAY_BUFFER), componentType: UINT, count: mesh.indices.length, type: 'SCALAR' },
  ]
  const image = texture && view(texture)
  const json = {
    asset: { version: '2.0', generator: 'warmux layer3d' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, TEXCOORD_1: 3 }, indices: 4, material: 0 }] }],
    materials: [{
      pbrMetallicRoughness: { baseColorFactor: color, metallicFactor: 0, roughnessFactor: 1, ...(image != null && { baseColorTexture: { index: 0 } }) },
      doubleSided: true, extras,
    }],
    ...(image != null && {
      textures: [{ source: 0, sampler: 0 }], samplers: [{ wrapS: REPEAT, wrapT: REPEAT }],
      images: [{ bufferView: image, mimeType: 'image/png' }],
    }),
    accessors, bufferViews: views, buffers: [{ byteLength: length }],
  }
  const text = new TextEncoder().encode(JSON.stringify(json))
  const jsonLength = pad4(text.byteLength)
  const out = new Uint8Array(12 + 8 + jsonLength + 8 + length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, GLB, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.byteLength, true)
  dv.setUint32(12, jsonLength, true); dv.setUint32(16, JSON_CHUNK, true)
  out.fill(0x20, 20, 20 + jsonLength) // JSON padded with spaces
  out.set(text, 20)
  const bin = 20 + jsonLength
  dv.setUint32(bin, length, true); dv.setUint32(bin + 4, BIN_CHUNK, true)
  let at = bin + 8
  for (const part of parts) { out.set(part, at); at += pad4(part.byteLength) }
  return out
}

type Gltf = {
  scene?: number; scenes?: { nodes: number[] }[]
  nodes: { mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[]
  meshes: { primitives: { attributes: Record<string, number>; indices?: number; mode?: number }[] }[]
  accessors: { bufferView: number; byteOffset?: number; componentType: number; count: number }[]
  bufferViews: { byteOffset?: number; byteStride?: number }[]
}

/** A glb's triangles: every mesh of its scene, its nodes' transforms applied (positions x y z, indices). */
export function readGlb(glb: Uint8Array): { positions: Float32Array; indices: Uint32Array } {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
  if (dv.getUint32(0, true) !== GLB) throw new Error('not a glb')
  const jsonLength = dv.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as Gltf
  const bin = 20 + jsonLength + 8
  const read = (a: number, size: number): number[] => {
    const acc = json.accessors[a], v = json.bufferViews[acc.bufferView]
    const kind = { 5126: 4, 5125: 4, 5123: 2, 5121: 1 }[acc.componentType]!
    const stride = v.byteStride ?? kind * size, base = bin + (v.byteOffset ?? 0) + (acc.byteOffset ?? 0)
    const out: number[] = []
    for (let i = 0; i < acc.count; i++) for (let c = 0; c < size; c++) {
      const o = base + i * stride + c * kind
      out.push(acc.componentType === 5126 ? dv.getFloat32(o, true) : kind === 4 ? dv.getUint32(o, true) : kind === 2 ? dv.getUint16(o, true) : dv.getUint8(o))
    }
    return out
  }
  const positions: number[] = [], indices: number[] = []
  const visit = (n: number, parent: number[]) => {
    const node = json.nodes[n], m = multiply(parent, local(node))
    for (const prim of node.mesh != null ? json.meshes[node.mesh].primitives : []) {
      if ((prim.mode ?? 4) !== 4) continue // triangles only
      const p = read(prim.attributes.POSITION, 3), first = positions.length / 3
      for (let i = 0; i < p.length; i += 3) positions.push(...apply(m, p[i], p[i + 1], p[i + 2]))
      const idx = prim.indices != null ? read(prim.indices, 1) : Array.from({ length: p.length / 3 }, (_, i) => i)
      for (const i of idx) indices.push(first + i)
    }
    for (const c of node.children ?? []) visit(c, m)
  }
  for (const n of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(n, IDENTITY)
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** A node's transform, column-major. */
function local({ matrix, translation: [tx, ty, tz] = [0, 0, 0], rotation: [x, y, z, w] = [0, 0, 0, 1], scale: [sx, sy, sz] = [1, 1, 1] }: Gltf['nodes'][number]): number[] {
  if (matrix) return matrix
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ]
}

function multiply(a: number[], b: number[]): number[] {
  const out = new Array<number>(16)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]
    out[c * 4 + r] = s
  }
  return out
}

const apply = (m: number[], x: number, y: number, z: number) =>
  [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]]
