// The world's materials' shaders (babylon.ts), in GLSL for WebGL2 and in WGSL
// for WebGPU: the same programs, as Babylon's ShaderMaterial takes them.
// Every mesh is placed by Babylon's `world` and `viewProjection` (the layer's
// transform at its depth, under the orthographic camera) and shaded by its
// layer's look (layers.ts: tint, then fog), the effects' slot.
//   image   quads, thin instances: per instance the 16 floats of a quad
//           (backend.ts QUAD_FLOATS) in the instance matrix
//   ground  a ground tile over the generated ground's shapes, darkened and dug by its mask
//   paint   the vector art's meshes, with their paints (art.ts), thin instances:
//           per instance its map and tint (backend.ts MESH_FLOATS)
//   flat    polygons, each vertex its colour (premultiplied), at its depth
import { RAMP } from './art'

export type Program = { vertex: string; fragment: string }

// ---------------------------------------------------------------- GLSL

const glslQuadVertex = `precision highp float;
attribute vec3 position;
attribute vec4 world0, world1, world2, world3;
uniform mat4 world, viewProjection;
varying vec2 texel;
varying vec4 rect, color;
void main() {
  vec2 p = position.xy * world0.zw;
  gl_Position = viewProjection * world * vec4(mat2(world1.xy, world1.zw) * p + world2.xy, world2.w, 1.0);
  texel = world0.xy + p * world2.z;
  rect = vec4(world0.xy + 0.5, world0.xy + world0.zw * world2.z - 0.5);
  color = vec4(world3.rgb * world3.a, world3.a);
}`
const glslLook = `uniform vec4 tint, fog;
vec4 look(vec4 c) {
  c *= tint;
  return vec4(mix(c.rgb, fog.rgb * c.a, fog.a), c.a);
}`
// Sharp bilinear: the texel's own colour inside, a blend with its neighbour
// over the last screen pixel before the edge (texels stay crisp when
// magnified, rotated ones without jaggies); never outside the source.
const glslSharp = `uniform sampler2D image;
uniform vec2 size;
varying vec2 texel;
varying vec4 rect, color;
vec4 sharp() {
  vec2 box = clamp(fwidth(texel), 1e-5, 1.0);
  vec2 t = texel - 0.5 * box;
  vec2 st = clamp(floor(t) + clamp((fract(t) - (1.0 - box)) / box, 0.0, 1.0) + 0.5, rect.xy, rect.zw);
  return texture2D(image, st / size).bgra;
}
${glslLook}`

const glsl: Record<string, Program> = {
  image: { vertex: glslQuadVertex, fragment: `precision highp float;
${glslSharp}
void main() { gl_FragColor = look(sharp() * color); }` },

  // Its pixels over the shapes' layer (if layered), then darkened and dug as
  // the mask says, the mask filtered and cut at each step's middle over one
  // screen pixel (the edges of holes smooth curves at any zoom); nothing where
  // the ground is empty all around (3 × 3 pixels: the shapes' slivers its pixels miss).
  ground: { vertex: glslQuadVertex, fragment: `precision highp float;
${glslSharp}
uniform sampler2D mask, layer;
uniform vec4 layerAt;
uniform float layered;
float edge(float v) { return clamp((v - 0.5) / max(fwidth(v), 1e-4) + 0.5, 0.0, 1.0); }
vec4 at(vec2 d) { return texture2D(mask, (texel + d) / size); }
void main() {
  vec4 c = sharp();
  if (layered > 0.5) c += texture2D(layer, (gl_FragCoord.xy + layerAt.xy) / layerAt.zw) * (1.0 - c.a);
  vec3 m = at(vec2(0.0)).rgb;
  float empty = min(min(at(vec2(-0.5, -0.5)).b, at(vec2(0.5, -0.5)).b), min(at(vec2(-0.5, 0.5)).b, at(vec2(0.5, 0.5)).b));
  float halved = m.g * 255.0 / 32.0, times = 0.0;
  for (int k = 0; k < 7; k++) times += edge(halved - float(k));
  c.rgb *= exp2(-times);
  gl_FragColor = look(c * (1.0 - edge(m.r)) * step(empty, 0.999) * color);
}` },

  // Image pixels to the layer by world; each vertex's paint: flat (the first
  // stop), linear or radial (a ramp row, t from the paint's space), or a
  // picture (times the first stop).
  paint: { vertex: `precision highp float;
attribute vec3 position;
attribute vec4 paint;
attribute vec3 paintU, paintV, focal;
attribute vec4 world0, world1, world2, world3; // per instance: a b c d, tx ty, tint
uniform mat4 world, viewProjection;
varying vec2 uv;
varying vec4 kind, shade; // shade: the instance's tint
varying vec3 focus;
void main() {
  vec3 p = vec3(position.xy, 1.0);
  gl_Position = viewProjection * world * vec4(mat2(world0.xy, world0.zw) * position.xy + world1.xy, world1.z, 1.0);
  uv = vec2(dot(paintU, p), dot(paintV, p));
  kind = paint;
  focus = focal;
  shade = world2;
}`, fragment: `precision highp float;
uniform sampler2D ramps, picture;
uniform vec2 rows, pictureSize;
varying vec2 uv;
varying vec4 kind, shade; // kind: type, spread, ramp row, texture
varying vec3 focus;
${glslLook}
vec2 spread(vec2 t, float s) {
  if (s < 0.5) return clamp(t, 0.0, 1.0);
  if (s < 1.5) return 1.0 - abs(mod(t, 2.0) - 1.0);
  return fract(t);
}
// The two-point conical gradient: circles from the focal one (focus.xy,
// radius focus.z) at t = 0 to the unit circle at the origin at t = 1.
float radial(vec2 p) {
  vec2 d = p - focus.xy, cd = -focus.xy;
  float dr = 1.0 - focus.z;
  float a = dot(cd, cd) - dr * dr, b = dot(d, cd) + focus.z * dr, c = dot(d, d) - focus.z * focus.z;
  if (abs(a) < 1e-5) return c / (2.0 * b);
  return (b + sqrt(max(b * b - a * c, 0.0))) / a;
}
void main() {
  float row = (kind.z + 0.5) / rows.y;
  vec4 first = texture2D(ramps, vec2(0.5 / ${RAMP}.0, row));
  vec4 c = first;
  if (kind.x > 2.5) c = texture2D(picture, (vec2(kind.w, focus.x) + spread(uv / focus.yz, kind.y) * focus.yz) / pictureSize) * first; // (in the atlas: art.ts)
  else if (kind.x > 0.5) {
    float t = spread(vec2(kind.x < 1.5 ? uv.x : radial(uv)), kind.y).x;
    c = texture2D(ramps, vec2((t * ${RAMP - 1}.0 + 0.5) / ${RAMP}.0, row));
  }
  gl_FragColor = look(c * shade);
}` },

  flat: { vertex: `precision highp float;
attribute vec3 position;
attribute vec4 color;
uniform mat4 world, viewProjection;
varying vec4 paint;
void main() { gl_Position = viewProjection * world * vec4(position, 1.0); paint = color; }`, fragment: `precision highp float;
varying vec4 paint;
${glslLook}
void main() { gl_FragColor = look(paint); }` },
}

// ---------------------------------------------------------------- WGSL

const wgslQuadVertex = `attribute position: vec3f;
attribute world0: vec4f;
attribute world1: vec4f;
attribute world2: vec4f;
attribute world3: vec4f;
uniform world: mat4x4f;
uniform viewProjection: mat4x4f;
varying texel: vec2f;
varying rect: vec4f;
varying color: vec4f;
@vertex fn main(input: VertexInputs) -> FragmentInputs {
  let p = vertexInputs.position.xy * vertexInputs.world0.zw;
  let xy = mat2x2f(vertexInputs.world1.xy, vertexInputs.world1.zw) * p + vertexInputs.world2.xy;
  vertexOutputs.position = uniforms.viewProjection * uniforms.world * vec4f(xy, vertexInputs.world2.w, 1.0);
  vertexOutputs.texel = vertexInputs.world0.xy + p * vertexInputs.world2.z;
  vertexOutputs.rect = vec4f(vertexInputs.world0.xy + 0.5, vertexInputs.world0.xy + vertexInputs.world0.zw * vertexInputs.world2.z - 0.5);
  vertexOutputs.color = vec4f(vertexInputs.world3.rgb * vertexInputs.world3.a, vertexInputs.world3.a);
}`
const wgslLook = `uniform tint: vec4f;
uniform fog: vec4f;
fn look(color: vec4f) -> vec4f {
  let c = color * uniforms.tint;
  return vec4f(mix(c.rgb, uniforms.fog.rgb * c.a, uniforms.fog.a), c.a);
}`
const wgslSharp = `var imageSampler: sampler;
var image: texture_2d<f32>;
uniform size: vec2f;
varying texel: vec2f;
varying rect: vec4f;
varying color: vec4f;
fn sharp(texel: vec2f, rect: vec4f) -> vec4f {
  let box = clamp(fwidth(texel), vec2f(1e-5), vec2f(1.0));
  let t = texel - 0.5 * box;
  let st = clamp(floor(t) + clamp((fract(t) - (1.0 - box)) / box, vec2f(0.0), vec2f(1.0)) + 0.5, rect.xy, rect.zw);
  return textureSampleLevel(image, imageSampler, st / uniforms.size, 0.0).bgra;
}
${wgslLook}`

const wgsl: Record<string, Program> = {
  image: { vertex: wgslQuadVertex, fragment: `${wgslSharp}
@fragment fn main(input: FragmentInputs) -> FragmentOutputs {
  fragmentOutputs.color = look(sharp(fragmentInputs.texel, fragmentInputs.rect) * fragmentInputs.color);
}` },

  ground: { vertex: wgslQuadVertex, fragment: `${wgslSharp}
var maskSampler: sampler;
var mask: texture_2d<f32>;
var layerSampler: sampler;
var layer: texture_2d<f32>;
uniform layerAt: vec4f;
uniform layered: f32;
fn edge(v: f32, width: f32) -> f32 { return clamp((v - 0.5) / max(width, 1e-4) + 0.5, 0.0, 1.0); }
fn at(texel: vec2f) -> vec4f { return textureSampleLevel(mask, maskSampler, texel / uniforms.size, 0.0); }
@fragment fn main(input: FragmentInputs) -> FragmentOutputs {
  let texel = fragmentInputs.texel;
  var c = sharp(texel, fragmentInputs.rect);
  let m = at(texel);
  let halved = m.g * 255.0 / 32.0;
  let w = fwidth(halved);
  let dug = edge(m.r, fwidth(m.r));
  let under = textureSampleLevel(layer, layerSampler, (fragmentInputs.position.xy + uniforms.layerAt.xy) / uniforms.layerAt.zw, 0.0);
  if (uniforms.layered > 0.5) { c += under * (1.0 - c.a); }
  let empty = min(min(at(texel + vec2f(-0.5, -0.5)).b, at(texel + vec2f(0.5, -0.5)).b), min(at(texel + vec2f(-0.5, 0.5)).b, at(texel + vec2f(0.5, 0.5)).b));
  var times = 0.0;
  for (var k = 0; k < 7; k++) { times += edge(halved - f32(k), w); }
  fragmentOutputs.color = look(vec4f(c.rgb * exp2(-times), c.a) * (1.0 - dug) * step(empty, 0.999) * fragmentInputs.color);
}` },

  paint: { vertex: `attribute position: vec3f;
attribute paint: vec4f;
attribute paintU: vec3f;
attribute paintV: vec3f;
attribute focal: vec3f;
attribute world0: vec4f;
attribute world1: vec4f;
attribute world2: vec4f;
attribute world3: vec4f;
uniform world: mat4x4f;
uniform viewProjection: mat4x4f;
varying uv: vec2f;
varying kind: vec4f;
varying shade: vec4f;
varying focus: vec3f;
@vertex fn main(input: VertexInputs) -> FragmentInputs {
  let p = vec3f(vertexInputs.position.xy, 1.0);
  let xy = mat2x2f(vertexInputs.world0.xy, vertexInputs.world0.zw) * vertexInputs.position.xy + vertexInputs.world1.xy;
  vertexOutputs.position = uniforms.viewProjection * uniforms.world * vec4f(xy, vertexInputs.world1.z, 1.0);
  vertexOutputs.shade = vertexInputs.world2;
  vertexOutputs.uv = vec2f(dot(vertexInputs.paintU, p), dot(vertexInputs.paintV, p));
  vertexOutputs.kind = vertexInputs.paint;
  vertexOutputs.focus = vertexInputs.focal;
}`, fragment: `var rampsSampler: sampler;
var ramps: texture_2d<f32>;
var pictureSampler: sampler;
var picture: texture_2d<f32>;
uniform rows: vec2f;
uniform pictureSize: vec2f;
varying uv: vec2f;
varying kind: vec4f;
varying shade: vec4f;
varying focus: vec3f;
${wgslLook}
fn spread(t: vec2f, s: f32) -> vec2f {
  if (s < 0.5) { return clamp(t, vec2f(0.0), vec2f(1.0)); }
  if (s < 1.5) { return 1.0 - abs(t - 2.0 * floor(t / 2.0) - 1.0); }
  return fract(t);
}
fn radial(p: vec2f, focus: vec3f) -> f32 {
  let d = p - focus.xy;
  let cd = -focus.xy;
  let dr = 1.0 - focus.z;
  let a = dot(cd, cd) - dr * dr;
  let b = dot(d, cd) + focus.z * dr;
  let c = dot(d, d) - focus.z * focus.z;
  if (abs(a) < 1e-5) { return c / (2.0 * b); }
  return (b + sqrt(max(b * b - a * c, 0.0))) / a;
}
@fragment fn main(input: FragmentInputs) -> FragmentOutputs {
  let kind = fragmentInputs.kind;
  let uv = fragmentInputs.uv;
  let row = (kind.z + 0.5) / uniforms.rows.y;
  let box = vec4f(kind.w, fragmentInputs.focus); // the picture in the atlas (art.ts)
  let at = uv / box.zw;
  let dx = dpdx(uv) / uniforms.pictureSize;
  let dy = dpdy(uv) / uniforms.pictureSize;
  let first = textureSampleLevel(ramps, rampsSampler, vec2f(0.5 / ${RAMP}.0, row), 0.0);
  var c = first;
  if (kind.x > 2.5) { c = textureSampleGrad(picture, pictureSampler, (box.xy + spread(at, kind.y) * box.zw) / uniforms.pictureSize, dx, dy) * first; }
  else if (kind.x > 0.5) {
    let t = spread(vec2f(select(radial(uv, fragmentInputs.focus), uv.x, kind.x < 1.5)), kind.y).x;
    c = textureSampleLevel(ramps, rampsSampler, vec2f((t * ${RAMP - 1}.0 + 0.5) / ${RAMP}.0, row), 0.0);
  }
  fragmentOutputs.color = look(c * fragmentInputs.shade);
}` },

  flat: { vertex: `attribute position: vec3f;
attribute color: vec4f;
uniform world: mat4x4f;
uniform viewProjection: mat4x4f;
varying paint: vec4f;
@vertex fn main(input: VertexInputs) -> FragmentInputs {
  vertexOutputs.position = uniforms.viewProjection * uniforms.world * vec4f(vertexInputs.position, 1.0);
  vertexOutputs.paint = vertexInputs.color;
}`, fragment: `varying paint: vec4f;
${wgslLook}
@fragment fn main(input: FragmentInputs) -> FragmentOutputs { fragmentOutputs.color = look(fragmentInputs.paint); }` },
}

export const PROGRAMS = { glsl, wgsl }
export type ProgramName = keyof typeof glsl
