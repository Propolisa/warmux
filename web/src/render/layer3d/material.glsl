// The 3D parts' shader code (material.ts): sections by `//// name`, the
// constants as $NAME. Sections named for one language are as they are; the
// others are in a subset of GLSL both are spelled from (material.ts toGlsl,
// toWgsl): uniforms U(), varyings V(), one declaration a line (`mut`: one
// assigned again), functions fn1 / fn2 / fn3 (returning a float, vec2, vec3),
// the loop over a cell's 2 × 2 × 2 neighbours LOOP, a texture read TEX(), the
// camera's position (the scene's) EYE.

//// uniforms glsl
uniform vec4 layer3dBand;
uniform vec4 layer3dDigInfo;
uniform vec4 layer3dEye;
uniform vec4 layer3dBase;
uniform vec4 layer3dDot;
uniform vec4 layer3dDot2;
uniform vec4 layer3dMore;
uniform vec4 layer3dFieldInfo;
uniform vec4 layer3dProfile;
//// uniforms wgsl
uniform layer3dBand: vec4f;
uniform layer3dDigInfo: vec4f;
uniform layer3dEye: vec4f;
uniform layer3dBase: vec4f;
uniform layer3dDot: vec4f;
uniform layer3dDot2: vec4f;
uniform layer3dMore: vec4f;
uniform layer3dFieldInfo: vec4f;
uniform layer3dProfile: vec4f;
//// vertex-definitions glsl
#ifndef UV2
attribute vec2 uv2;
#endif
#ifndef NORMAL
attribute vec3 normal;
#endif
varying vec4 vLayer3d;
varying vec4 vLayer3dNormal;
varying vec3 vLayer3dWorld;
//// vertex-definitions wgsl
#ifndef UV2
attribute uv2: vec2f;
#endif
#ifndef NORMAL
attribute normal: vec3f;
#endif
varying vLayer3d: vec4f;
varying vLayer3dNormal: vec4f;
varying vLayer3dWorld: vec3f;
//// vertex-position glsl
#ifdef LAYER3D_ON_PLANE
positionUpdated.z = max(positionUpdated.z, 0.); // (in front of the play plane: onto it)
#endif
//// vertex-position wgsl
#ifdef LAYER3D_ON_PLANE
positionUpdated.z = max(positionUpdated.z, 0.);
#endif
//// vertex-main glsl
vLayer3d = vec4(position, uv2.x);
vLayer3dNormal = vec4(mat3(finalWorld) * normal, uv2.y);
vLayer3dWorld = worldPos.xyz;
//// vertex-main wgsl
vertexOutputs.vLayer3d = vec4f(vertexInputs.position, vertexInputs.uv2.x);
vertexOutputs.vLayer3dNormal = vec4f((finalWorld * vec4f(vertexInputs.normal, 0.)).xyz, vertexInputs.uv2.y);
vertexOutputs.vLayer3dWorld = worldPos.xyz;
//// fragment-definitions glsl
varying vec4 vLayer3d;
varying vec4 vLayer3dNormal;
varying vec3 vLayer3dWorld;
uniform sampler2D layer3dDigTexture;
uniform sampler2D layer3dField;
//// fragment-definitions wgsl
varying vLayer3d: vec4f;
varying vLayer3dNormal: vec4f;
varying vLayer3dWorld: vec3f;
var layer3dDigTextureSampler: sampler;
var layer3dDigTexture: texture_2d<f32>;
var layer3dFieldSampler: sampler;
var layer3dField: texture_2d<f32>;
//// fragment-begin glsl
vec3 layer3dCut = vec3(1e4);
// (a skin in front of the plane: cut, its rims, as where the eye's ray through it meets the plane)
bool layer3dSkin = layer3dEye.w > 0.;
vec2 layer3dAt = vLayer3d.xy;
if (layer3dSkin) layer3dAt += (layer3dEye.xy - vLayer3d.xy) * (min(vLayer3d.z, 0.) / (min(vLayer3d.z, 0.) - layer3dEye.z));
if (layer3dDigInfo.w > 0.) {
  layer3dCut = texture2D(layer3dDigTexture, (layer3dAt / layer3dDigInfo.z + 0.5) / layer3dDigInfo.xy).rgb * $DECODE;
}
// (in a hole: all of it till its crater is carved, then only the plane: the crater's walls stay)
if (layer3dCut.x < 0. && (layer3dCut.z >= 0. || vLayer3d.z <= $PLANE || layer3dSkin)) discard;
//// fragment-begin wgsl
var layer3dCut = vec3f(1e4);
let layer3dSkin = uniforms.layer3dEye.w > 0.;
var layer3dAt = fragmentInputs.vLayer3d.xy;
if (layer3dSkin) {
  let layer3dZ = min(fragmentInputs.vLayer3d.z, 0.);
  layer3dAt += (uniforms.layer3dEye.xy - fragmentInputs.vLayer3d.xy) * (layer3dZ / (layer3dZ - uniforms.layer3dEye.z));
}
if (uniforms.layer3dDigInfo.w > 0.) {
  layer3dCut = textureSample(layer3dDigTexture, layer3dDigTextureSampler, (layer3dAt / uniforms.layer3dDigInfo.z + 0.5) / uniforms.layer3dDigInfo.xy).rgb * $DECODE;
}
if (layer3dCut.x < 0. && (layer3dCut.z >= 0. || fragmentInputs.vLayer3d.z <= $PLANE || layer3dSkin)) { discard; }
//// blobs
fn3 layer3dHash(vec3 q) {
  mut vec3 p = fract(q * vec3(.1031, .1030, .0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yzz) * p.zyx);
}
fn2 layer3dBlobs(vec3 q) {
  float c = U(layer3dBase).w;
  float s = U(layer3dMore).z;
  vec3 w = sin(q.yzx * (2.3 / c) + s) + 0.5 * sin(q.zxy * (5.1 / c) - s);
  vec3 p = (q + U(layer3dMore).x * c * w) * vec3(1., 1., 0.5); // cells twice as deep: most planes cut a blob
  vec3 b = floor(p / c - 0.5);
  mut vec2 d = vec2(1e4);
  float m = $MERGE * c;
  for (LOOP) {
    vec3 k = b + vec3(mod(float(i), 2.), mod(floor(float(i) / 2.), 2.), floor(float(i) / 4.));
    vec3 h = layer3dHash(k + s);
    vec3 h2 = layer3dHash(k.zxy - s);
    float drift = 0.5 + 0.5 * sin(dot(k, vec3(.37, .29, .23)) + s) * sin(dot(k, vec3(-.21, .33, .17)) - s);
    if (h2.x >= U(layer3dMore).y + 0.2 * (1. - drift)) {
      float e = length(p - (k + h) * c) - mix(U(layer3dDot).w, U(layer3dDot2).w, mix(h2.y, drift, 0.6));
      if (h2.z < U(layer3dMore).w) {
        float t = clamp(0.5 + 0.5 * (d.x - e) / m, 0., 1.);
        d.x = mix(d.x, e, t) - m * t * (1. - t);
      } else {
        float t = clamp(0.5 + 0.5 * (d.y - e) / m, 0., 1.);
        d.y = mix(d.y, e, t) - m * t * (1. - t);
      }
    }
  }
  return d;
}
//// main
if (layer3dSkin && U(layer3dBase).w <= 0.) { // (a flat skin, index.ts: its colour as lit facing the eye, and the rims)
  mut vec3 c = U(layer3dBand).rgb;
  if (layer3dCut.y < 0. && layer3dCut.x >= 0.) { c = c * 0.5; }
  color = vec4(c, color.a);
} else {
  vec3 vn = normalize(V(vLayer3dNormal).xyz);
  vec3 v = normalize(EYE.xyz - V(vLayer3dWorld)); // toward the eye, from this pixel
  // (a generated solid behind the plane: seen past the silhouette (how far beyond its border the eye's ray through it meets the
  // plane, the way out: that far less its inset at its depth, the profile's) only over a crest, its border facing up; a side's
  // sliver is not: the island closes on its outline)
  if (U(layer3dFieldInfo).w > 0. && V(vLayer3d).z > 0. && V(vLayer3dNormal).w > 0.) {
    vec2 hit = V(vLayer3d).xy + (U(layer3dEye).xy - V(vLayer3d).xy) * (V(vLayer3d).z / (V(vLayer3d).z - U(layer3dEye).z));
    vec4 q = TEX(layer3dField, (V(vLayer3d).xy / U(layer3dFieldInfo).z + 0.5) / U(layer3dFieldInfo).xy);
    vec2 way = 2. * q.gb - 1.;
    float deep = min(V(vLayer3d).z / (U(layer3dProfile).x * V(vLayer3dNormal).w), 1.);
    float within = U(layer3dProfile).y * (1. - sqrt(1. - deep * deep));
    if (dot(V(vLayer3d).xy - hit, way) - within > $OVERHANG * smoothstep(0.2, 0.7, way.y)) { discard; }
  }
  bool wall = layer3dCut.x < $WALL && dot(vn, v) < 0.;
  mut float inset = V(vLayer3d).w;
  bool dug = inset >= 0.5 * $DUG; // a crater's walls (carve.ts, half: their insets come interpolated, a hair under): burnt, darker deeper, outlined where they meet the solid's surface
  vec3 facet = normalize(cross(dFdx(V(vLayer3d).xyz), dFdy(V(vLayer3d).xyz))); // (a crater's walls faceted as rock: each face its own normal)
  mut vec3 n = vn;
  if (dug) { n = facet; }
  float share = V(vLayer3dNormal).w;
  if (U(layer3dFieldInfo).w > 0. && share > 0.) {
    vec4 t = TEX(layer3dField, (V(vLayer3d).xy / U(layer3dFieldInfo).z + 0.5) / U(layer3dFieldInfo).xy);
    // How far in and which way: the field's, smooth (beyond its reach, the mesh's: the profile is flat there).
    float field = (256. * t.r + t.a) / 257.;
    inset = mix(field * $FIELD, inset, step(0.999, field));
    float o = 1. - clamp(inset / U(layer3dProfile).y, 0., 1.);
    n = normalize(vec3((1. - 2. * t.gb) * U(layer3dProfile).x * share * o, sign(V(vLayer3d).z) * U(layer3dProfile).y * sqrt(1. - o * o)));
  }
  n = n * sign(dot(n, v) + 1e-6);
  mut vec3 c = baseColor.rgb * U(vDiffuseColor).rgb;
  if (U(layer3dBase).w > 0.) {
    vec2 d = layer3dBlobs(V(vLayer3d).xyz);
    vec2 w = fwidth(d) + 1e-4;
    c = mix(U(layer3dDot2).rgb, U(layer3dBase).rgb, smoothstep(-w.y, w.y, d.y));
    c = mix(U(layer3dDot).rgb, c, smoothstep(-w.x, w.x, d.x));
  }
  if (inset < U(layer3dBand).w) { c = U(layer3dBand).rgb; }
  if (dug) {
    // Burnt: as dark as the engine's band within its width of the hole's edge (the rim, the band's width: the hole's distance less the rim's), lighter further in.
    float band = max(layer3dCut.x - layer3dCut.y, 1.);
    c = c * mix($SCORCH, $BURNT, 1. - smoothstep(0.6 * band, band, -layer3dCut.x));
    c = c * mix($DUGNEAR, $DUGFAR, clamp(V(vLayer3d).z / $DUGDEEP, 0., 1.));
  }
  float l = dot(n, vec3($LIGHT));
  float wl = clamp(fwidth(l), 0.006, 0.03); // (at least a little: a flat facet on a band's edge is not speckled)
  c = c * ($DARK + $STEP1 * smoothstep($LIT1 - wl, $LIT1 + wl, l) + $STEP0 * smoothstep($LIT0 - wl, $LIT0 + wl, l));
  float r = dot(n, v);
  float wr = clamp(fwidth(r), 0.006, 0.03);
  if (!dug) { c = c * mix($RIMF, 1., smoothstep($RIM - wr, $RIM + wr, r)); } // (a crater's concave walls have no silhouette)
  float e = (inset - $DUG) / $DUG;
  float we = fwidth(e);
  if (dug) { c = c * mix(1., $EDGEF, smoothstep(1. - 2. * we, 1. - we, e)); }
  if (layer3dCut.y < 0. && layer3dCut.x >= 0.) { c = c * 0.5; } // (the rim, on the plane: not a crater's walls)
  if (wall) { c = U(layer3dBand).rgb * 0.45; }
  color = vec4(c, color.a); // (its alpha the mesh's visibility: faint, x-rayed)
}
