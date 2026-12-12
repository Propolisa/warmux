// The plants' shader code (flora-mesh.ts): sections by `//// name`, the
// constants as $NAME (material.ts's: the relief's toon light). Sections
// named for one language are as they are; `main` is in the subset of GLSL
// material.glsl describes, spelled to either.

//// uniforms glsl
uniform vec4 floraWind;
uniform vec4 floraTrunk;
uniform vec4 floraFrond;
uniform vec4 floraGrass;
uniform vec4 floraGrassDark;
uniform vec4 floraRock;
uniform vec4 floraOutline;
//// uniforms wgsl
uniform floraWind: vec4f;
uniform floraTrunk: vec4f;
uniform floraFrond: vec4f;
uniform floraGrass: vec4f;
uniform floraGrassDark: vec4f;
uniform floraRock: vec4f;
uniform floraOutline: vec4f;
//// vertex-definitions glsl
#ifndef NORMAL
attribute vec3 normal;
#endif
attribute vec4 floraLook;
attribute vec4 floraInst;
attribute vec4 floraKick;
varying vec4 vFlora;
varying vec3 vFloraNormal;
varying vec3 vFloraWorld;
#ifdef FLORA_CHAIN
attribute vec4 floraC0;
attribute vec4 floraC1;
attribute vec4 floraC2;
attribute vec4 floraC3;
attribute vec4 floraSide;
vec3 floraCurve(float s, vec3 a, vec3 b, vec3 c, vec3 d) {
  return a * (-4.5 * (s - 1. / 3.) * (s - 2. / 3.) * (s - 1.)) + b * (13.5 * s * (s - 2. / 3.) * (s - 1.))
    + c * (-13.5 * s * (s - 1. / 3.) * (s - 1.)) + d * (4.5 * s * (s - 1. / 3.) * (s - 2. / 3.));
}
#endif
//// vertex-definitions wgsl
#ifndef NORMAL
attribute normal: vec3f;
#endif
attribute floraLook: vec4f;
attribute floraInst: vec4f;
attribute floraKick: vec4f;
varying vFlora: vec4f;
varying vFloraNormal: vec3f;
varying vFloraWorld: vec3f;
#ifdef FLORA_CHAIN
attribute floraC0: vec4f;
attribute floraC1: vec4f;
attribute floraC2: vec4f;
attribute floraC3: vec4f;
attribute floraSide: vec4f;
fn floraCurve(s: f32, a: vec3f, b: vec3f, c: vec3f, d: vec3f) -> vec3f {
  return a * (-4.5 * (s - 1. / 3.) * (s - 2. / 3.) * (s - 1.)) + b * (13.5 * s * (s - 2. / 3.) * (s - 1.))
    + c * (-13.5 * s * (s - 1. / 3.) * (s - 1.)) + d * (4.5 * s * (s - 1. / 3.) * (s - 2. / 3.));
}
#endif
//// vertex-position glsl
// A frond drawn along a chain (flora-fall.ts, FLORA_CHAIN): its midrib the cubic through floraC0 … 3 (image pixels; C0.w
// its width), the way across it floraSide; per vertex (where along 0 … 1, across −1 … 1, its width's share). Folded
// along the midrib, as flora.ts's fronds.
vec3 floraN = normal;
#ifdef FLORA_CHAIN
{
  float s = position.x;
  float u = position.y;
  vec3 at = floraCurve(s, floraC0.xyz, floraC1.xyz, floraC2.xyz, floraC3.xyz);
  vec3 tangent = normalize(floraCurve(s + 0.02, floraC0.xyz, floraC1.xyz, floraC2.xyz, floraC3.xyz) - floraCurve(s - 0.02, floraC0.xyz, floraC1.xyz, floraC2.xyz, floraC3.xyz));
  vec3 side = normalize(floraSide.xyz - tangent * dot(floraSide.xyz, tangent));
  vec3 up = normalize(cross(side, tangent));
  float w = floraC0.w * position.z;
  positionUpdated = at + w * (u * side - 0.45 * abs(u) * up);
  floraN = abs(u) > 0.5 ? normalize(up + 0.6 * u * side) : up;
}
#endif
//// vertex-position wgsl
var floraN = vertexInputs.normal;
#ifdef FLORA_CHAIN
{
  let s = vertexInputs.position.x;
  let u = vertexInputs.position.y;
  let c0 = vertexInputs.floraC0.xyz;
  let c1 = vertexInputs.floraC1.xyz;
  let c2 = vertexInputs.floraC2.xyz;
  let c3 = vertexInputs.floraC3.xyz;
  let at = floraCurve(s, c0, c1, c2, c3);
  let tangent = normalize(floraCurve(s + 0.02, c0, c1, c2, c3) - floraCurve(s - 0.02, c0, c1, c2, c3));
  let side = normalize(vertexInputs.floraSide.xyz - tangent * dot(vertexInputs.floraSide.xyz, tangent));
  let up = normalize(cross(side, tangent));
  let w = vertexInputs.floraC0.w * vertexInputs.position.z;
  positionUpdated = at + w * (u * side - 0.45 * abs(u) * up);
  floraN = select(up, normalize(up + 0.6 * u * side), abs(u) > 0.5);
}
#endif
//// vertex-worldpos glsl
// Wind and a blast's impulse, along x and y in the world (never z), as far as the vertex's sway (0 at the root).
{
  float age = floraWind.x - floraKick.w;
  float shake = age > 0. && age < 2. ? floraKick.z * exp(-3.5 * age) * sin(13. * age) : 0.;
  float wind = floraWind.z + floraWind.y * (sin(1.6 * floraWind.x + floraInst.x) + 0.35 * sin(3.9 * floraWind.x + 2.3 * floraInst.x));
  worldPos.xy += (vec2(wind, 0.) + floraKick.xy * shake) * floraLook.w * length(finalWorld[1].xyz);
  vFlora = floraLook;
  vFloraNormal = mat3(finalWorld) * floraN * vec3(1., 1., 1. / (floraInst.y * floraInst.y));
  vFloraWorld = worldPos.xyz;
}
//// vertex-worldpos wgsl
{
  let age = uniforms.floraWind.x - vertexInputs.floraKick.w;
  let shake = select(0., vertexInputs.floraKick.z * exp(-3.5 * age) * sin(13. * age), age > 0. && age < 2.);
  let wind = uniforms.floraWind.z + uniforms.floraWind.y * (sin(1.6 * uniforms.floraWind.x + vertexInputs.floraInst.x) + 0.35 * sin(3.9 * uniforms.floraWind.x + 2.3 * vertexInputs.floraInst.x));
  let move = (vec2f(wind, 0.) + vertexInputs.floraKick.xy * shake) * vertexInputs.floraLook.w * length(finalWorld[1].xyz);
  worldPos = vec4f(worldPos.xy + move, worldPos.zw);
  vertexOutputs.vFlora = vertexInputs.floraLook;
  vertexOutputs.vFloraNormal = (finalWorld * vec4f(floraN, 0.)).xyz * vec3f(1., 1., 1. / (vertexInputs.floraInst.y * vertexInputs.floraInst.y));
  vertexOutputs.vFloraWorld = worldPos.xyz;
}
//// fragment-definitions glsl
varying vec4 vFlora;
varying vec3 vFloraNormal;
varying vec3 vFloraWorld;
//// fragment-definitions wgsl
varying vFlora: vec4f;
varying vFloraNormal: vec3f;
varying vFloraWorld: vec3f;
//// main
// The paint, lit in the relief's bands, its rim; the outline (ink) where a ribbon's edge, a trunk's silhouette or a cup's lip is.
{
  vec3 vn = normalize(V(vFloraNormal));
  vec3 v = normalize(EYE.xyz - V(vFloraWorld));
  float facing = dot(vn, v);
  vec3 n = vn * sign(facing + 1e-6);
  float paint = V(vFlora).x;
  mut vec3 c = U(floraTrunk).rgb;
  if (paint > 0.5) { c = U(floraFrond).rgb; }
  if (paint > 1.5) { c = U(floraGrass).rgb; }
  if (paint > 2.5) { c = U(floraGrassDark).rgb; }
  if (paint > 3.5) { c = U(floraRock).rgb; }
  float l = dot(n, vec3($LIGHT));
  float wl = min(fwidth(l), 0.03);
  c = c * ($DARK + $STEP1 * smoothstep($LIT1 - wl, $LIT1 + wl, l) + $STEP0 * smoothstep($LIT0 - wl, $LIT0 + wl, l));
  float r = abs(facing);
  float wr = min(fwidth(r), 0.03);
  c = c * mix($RIMF, 1., smoothstep($RIM - wr, $RIM + wr, r));
  float across = abs(V(vFlora).y);
  float wa = fwidth(across) + 1e-4;
  float edge = 1. - min(1.5 * wa, 0.4);
  mut float ink = smoothstep(edge - 0.5 * wa, edge + 0.5 * wa, across);
  float along = V(vFlora).z;
  float wv = fwidth(along) + 1e-4;
  float lip = 1. - min(1.5 * wv, 0.3);
  ink = max(ink, smoothstep(lip - 0.5 * wv, lip + 0.5 * wv, along));
  if (paint < 0.5 || paint > 3.5) { ink = max(ink, 1. - smoothstep(0.2, 0.2 + 2. * wr + 0.02, r)); } // (a trunk's, a rock's silhouette)
  color = vec4(mix(c, U(floraOutline).rgb, ink), color.a); // (its alpha the mesh's visibility: faint, x-rayed)
}
