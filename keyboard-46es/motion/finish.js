import * as THREE from '../vendor/three.module.js';

// How each real material looks: numbers per finish, and the shader additions shared by all of them.
// Everything is computed (no textures). The CAD shape stays as it is: grain and catch lights only turn the shading normal.

/**
 * bevel  mm over which a sharp edge catches the light · edge  how much lighter the edge itself is
 * grain  depth of the surface texture · grainMm its size · glow  light scattered inside milky plastic
 */
const FINISHES = {
  pa12: { roughness: 0.74, metalness: 0, bevel: 0.32, edge: 0.1, grain: 0.11, grainMm: 0.15 }, // MJF nylon, dyed black: fine matt powder, seen only close up
  paint: { roughness: 0.4, metalness: 0.12, bevel: 0.3, edge: 0.06 }, // painted aluminium
  resin: { roughness: 0.025, metalness: 0, bevel: 0.35, edge: 0.0, physical: { ior: 1.5, thickness: 1.8, attenuationColor: 0xd9ecee, attenuationDistance: 14 } }, // SLA 8001
  keycap: { roughness: 0.5, metalness: 0, bevel: 0.4, edge: 0.05, glow: 0.05 },
  milky: { roughness: 0.32, metalness: 0, bevel: 0.25, edge: 0.05, glow: 0.12 },
  stem: { roughness: 0.3, metalness: 0, bevel: 0.2, edge: 0.05, glow: 0.05 },
  copper: { roughness: 0.3, metalness: 1, bevel: 0.1, edge: 0 },
  brass: { roughness: 0.27, metalness: 1, bevel: 0.15, edge: 0 },
  blackOxide: { roughness: 0.36, metalness: 0.75, bevel: 0.16, edge: 0.05 },
  steel: { roughness: 0.34, metalness: 1, bevel: 0.14, edge: 0 },
  nickel: { roughness: 0.14, metalness: 1, bevel: 0.14, edge: 0 },
  pcb: { roughness: 0.3, metalness: 0, bevel: 0.12, edge: 0.06 },
  gold: { roughness: 0.25, metalness: 1, bevel: 0.06, edge: 0 },
  chip: { roughness: 0.5, metalness: 0, bevel: 0.12, edge: 0.08 },
  glass: { roughness: 0.08, metalness: 0, glow: 0.2 },
  band: { roughness: 0.35, metalness: 0 },
  lead: { roughness: 0.3, metalness: 1 },
  wire: { roughness: 0.42, metalness: 0, glow: 0.12, minPx: 1.0, radius: 0.24 }, // drawn at least this wide on screen
};

export const view = {
  uMmPerPx: { value: 0.35 }, // size of a screen pixel at the target of the camera
};

let taps = 0; // shadow samples per point, set per quality level

const VERTEX_PARS = `
#ifdef STUDIO_EDGE
attribute vec3 aEdge;
attribute vec3 aBend;
varying vec3 vEdge;
varying vec3 vBend;
#endif
varying vec3 vObj;
uniform float uMmPerPx;
#ifdef STUDIO_MIN_PX
uniform float uLift;
uniform vec2 uMinPx; // least half width in pixels, real radius in mm
#endif
`;
const VERTEX = `
vObj = position;
#ifdef STUDIO_EDGE
vEdge = aEdge;
vBend = aBend;
#endif
#ifdef STUDIO_MIN_PX
transformed += objectNormal * max(0.0, uMinPx.x * uLift * uMmPerPx - uMinPx.y);
#endif
`;
const FRAGMENT_PARS = `
varying vec3 vObj;
uniform float uMmPerPx;
uniform float uGhost;
uniform float uLift;
uniform vec2 uEdge; // width in mm, lift
uniform vec2 uGrain; // depth, size in mm
float studioEdge = 0.0;
#ifdef STUDIO_EDGE
varying vec3 vEdge;
varying vec3 vBend;
#endif
#ifdef STUDIO_GRAIN
uniform mat3 normalMatrix;
float studioHash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
// value noise with its slope
vec4 studioNoise(vec3 x) {
  vec3 i = floor(x), w = fract(x);
  vec3 u = w * w * (3.0 - 2.0 * w), du = 6.0 * w * (1.0 - w);
  float a = studioHash(i), b = studioHash(i + vec3(1, 0, 0)), c = studioHash(i + vec3(0, 1, 0)), d = studioHash(i + vec3(1, 1, 0));
  float e = studioHash(i + vec3(0, 0, 1)), f = studioHash(i + vec3(1, 0, 1)), g = studioHash(i + vec3(0, 1, 1)), h = studioHash(i + vec3(1, 1, 1));
  float k0 = a, k1 = b - a, k2 = c - a, k3 = e - a, k4 = a - b - c + d, k5 = a - c - e + g, k6 = a - b - e + f;
  float k7 = -a + b + c - d + e - f - g + h;
  return vec4(k0 + k1 * u.x + k2 * u.y + k3 * u.z + k4 * u.x * u.y + k5 * u.y * u.z + k6 * u.z * u.x + k7 * u.x * u.y * u.z,
    du * vec3(k1 + k4 * u.y + k6 * u.z + k7 * u.y * u.z, k2 + k5 * u.z + k4 * u.x + k7 * u.z * u.x, k3 + k6 * u.x + k5 * u.y + k7 * u.x * u.y));
}
#endif
`;
const FRAGMENT_NORMAL = `
#include <normal_fragment_maps>
#ifdef STUDIO_GRAIN
{
  float fade = 1.0 - smoothstep(0.3, 1.1, uMmPerPx / uGrain.y);
  if (fade > 0.0) {
    vec4 n = studioNoise(vObj / uGrain.y);
    normal = normalize(normal - normalMatrix * n.yzw * (uGrain.x * fade * 0.5));
    diffuseColor.rgb *= 1.0 + (n.x - 0.5) * uGrain.x * fade;
  }
}
#endif
#ifdef STUDIO_EDGE
{
  float w = max(uEdge.x, uMmPerPx * 1.25);
  vec3 k = clamp(1.0 - vEdge / w, 0.0, 1.0);
  vec3 px = dFdx(-vViewPosition), py = dFdy(-vViewPosition);
  vec3 r1 = cross(py, nonPerturbedNormal), r2 = cross(nonPerturbedNormal, px);
  float det = dot(px, r1);
  vec3 ex = dFdx(vEdge), ey = dFdy(vEdge);
  vec3 turn = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    if (k[i] <= 0.0) continue;
    vec3 inward = (ex[i] * r1 + ey[i] * r2) * sign(det);
    turn -= inward / max(1e-9, length(inward)) * tan(min(1.3, k[i] * vBend[i] * 1.5708));
    studioEdge = max(studioEdge, k[i] * smoothstep(0.04, 0.25, vBend[i]));
  }
  normal = normalize(normal + turn);
  diffuseColor.rgb += uEdge.y * studioEdge * (0.35 + diffuseColor.rgb);
}
#endif
diffuseColor.rgb *= uLift;
`;
const FRAGMENT_ALPHA = `
#ifdef STUDIO_RESIN
{
  // light runs inside clear resin and leaves at its edges and steep sides
  float rim = pow(1.0 - saturate(abs(dot(normal, normalize(vViewPosition)))), 2.5);
  // (over something dark it shows as a bright line, over the pale floor as a tinted one)
  outgoingLight *= mix(vec3(1.0), vec3(0.42, 0.56, 0.60), min(1.0, 0.8 * studioEdge + 0.45 * rim));
  outgoingLight += vec3(0.70, 0.86, 0.90) * (0.24 * studioEdge + 0.08 * rim) * uLift;
}
#endif
if (uGhost > 0.0) {
  float rim = pow(1.0 - saturate(abs(dot(nonPerturbedNormal, normalize(vViewPosition)))), 2.0);
  diffuseColor.a = mix(diffuseColor.a, max(diffuseColor.a, 0.6), min(1.0, uGhost) * max(0.9 * studioEdge, 0.4 * rim));
  diffuseColor.a = max(diffuseColor.a, (uGhost - 1.0) * min(0.9, 0.6 * max(totalSpecular.r, max(totalSpecular.g, totalSpecular.b))));
}
#include <opaque_fragment>
`;

function dress(material, f, hasEdges) {
  const u = {
    uGhost: { value: 0 },
    uLift: { value: 1 },
    uMmPerPx: view.uMmPerPx,
    uEdge: { value: new THREE.Vector2(f.bevel || 0, f.edge || 0) },
    uGrain: { value: new THREE.Vector2(f.grain || 0, f.grainMm || 1) },
    uMinPx: { value: new THREE.Vector2(f.minPx || 0, f.radius || 0) },
  };
  material.userData = { u };
  // Only these switches make a separate shader program; the numbers are uniforms, so most finishes share one
  const defines = [];
  if (hasEdges && f.bevel) defines.push('#define STUDIO_EDGE');
  if (f.grain) defines.push('#define STUDIO_GRAIN');
  if (f.minPx) defines.push('#define STUDIO_MIN_PX');
  if (f.physical) defines.push('#define STUDIO_RESIN');
  const head = defines.join('\n') + '\n';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = head + shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX}`);
    shader.fragmentShader = head + shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
      .replace('#include <normal_fragment_maps>', FRAGMENT_NORMAL)
      .replace('#include <opaque_fragment>', FRAGMENT_ALPHA);
  };
  material.customProgramCacheKey = () => `${head}${taps}`;
  return material;
}

/** Material of a finish. `hasEdges` = the geometry comes from surface.js and carries aEdge / aBend. */
export function createFinish(name, color, hasEdges = true) {
  const f = FINISHES[name];
  const common = { color, roughness: f.roughness, metalness: f.metalness, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
  const material = f.physical
    ? new THREE.MeshPhysicalMaterial({ ...common, ...f.physical, attenuationColor: new THREE.Color(f.physical.attenuationColor), transmission: 0 })
    : new THREE.MeshStandardMaterial(common);
  dress(material, f, hasEdges);
  if (f.glow) material.userData.glow = f.glow;
  return material;
}

const SOFT_SHADOW = `
  // The fraction of the radius carries the phase of the pattern, so that repeated frames add up to a smooth shadow
  float phase = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + fract(shadowRadius)) * 6.2831853;
  vec2 texel = vec2(1.0) / shadowMapSize;
  float reach = floor(shadowRadius), hidden = 0.0, blockers = 0.0;
  for (int i = 0; i < 6; i++) {
    float a = float(i) * 2.3999632 + phase;
    float z = unpackRGBAToDepth(textureLod(shadowMap, shadowCoord.xy + vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / 6.0) * reach * 3.0 * texel, 0.0));
    if (z < shadowCoord.z) { hidden += shadowCoord.z - z; blockers += 1.0; }
  }
  if (blockers > 0.0) {
    float spread = clamp(hidden / blockers * 260.0, 1.2, reach * 3.0);
    shadow = 0.0;
    for (int i = 0; i < STUDIO_TAPS; i++) {
      float a = float(i) * 2.3999632 + phase;
      shadow += step(shadowCoord.z, unpackRGBAToDepth(textureLod(shadowMap, shadowCoord.xy + vec2(cos(a), sin(a)) * sqrt((float(i) + 0.5) / float(STUDIO_TAPS)) * spread * texel, 0.0)));
    }
    shadow /= float(STUDIO_TAPS);
  }
`;
const chunks = THREE.ShaderChunk;
const PLAIN_SHADOWS = chunks.shadowmap_pars_fragment;
const SOFT_BRANCH = '#elif defined( SHADOWMAP_TYPE_PCF_SOFT )';
if (!PLAIN_SHADOWS.includes(SOFT_BRANCH)) throw new Error('three.js shadow code changed: check finish.js');

/** `n` shadow samples with a penumbra that widens with distance; 0 = the plain three.js filter. */
export function setShadowTaps(n) {
  taps = n;
  chunks.shadowmap_pars_fragment = n
    ? PLAIN_SHADOWS.replace(SOFT_BRANCH, `#elif defined( SHADOWMAP_TYPE_PCF_SOFT )\n#define STUDIO_TAPS ${n}\n${SOFT_SHADOW}\n#elif defined( STUDIO_NEVER )`)
    : PLAIN_SHADOWS;
}

// The light panels stand about half a metre away, not at infinity: reflections slide over a flat face as they do in a photo
const REFLECT = 'reflectVec = inverseTransformDirection( reflectVec, viewMatrix );';
if (!chunks.envmap_physical_pars_fragment.includes(REFLECT)) throw new Error('three.js reflection code changed: check finish.js');
chunks.envmap_physical_pars_fragment = chunks.envmap_physical_pars_fragment.replace(REFLECT,
  `${REFLECT}\n\t\t\treflectVec = normalize( reflectVec + ( cameraPosition + inverseTransformDirection( normalize( - vViewPosition ), viewMatrix ) * length( vViewPosition ) ) / 480.0 );`);
