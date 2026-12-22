import * as THREE from '../vendor/three.module.js';
import { PALETTE } from './materials.js';
import { setShadowTaps, view } from './finish.js';

// The photo studio around the model: light panels, soft shadows, contact shade, outline of the parts in hand, tone and
// quality levels. One frame = scene pass (HDR, 4x MSAA) -> shade from depth -> outline mask -> finishing pass. When the
// view rests, a few more frames with slightly moved light and pixel are averaged and then nothing is drawn any more.

export const LEVELS = {
  high: { dpr: 2, shadowMap: 2048, taps: 12, aoScale: 1, slices: 3, steps: 6, clear: true, rest: 32 },
  medium: { dpr: 1.6, shadowMap: 1024, taps: 8, aoScale: 0.5, slices: 2, steps: 5, clear: false, rest: 10 },
  low: { dpr: 1.5, shadowMap: 1024, taps: 0, aoScale: 0, slices: 0, steps: 0, clear: false, rest: 0 },
};
export const ORDER = ['low', 'medium', 'high'];

const KEY_LIGHT = new THREE.Vector3(-150, 210, 390); // behind and above on the left: tops are lit, fronts fall into shade
const KEY_POWER = 1.6;
const ROOM = 0.66; // strength of the panels and the room against the key light
const EXPOSURE = 1.0;

const VERTEX = 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }';

const SHADE = `
#include <common>
varying vec2 vUv;
uniform sampler2D tDepth;
uniform mat4 uProj;
uniform vec2 uSize;
uniform float uFrame, uRadius;
vec3 at(vec2 uv) {
  float d = textureLod(tDepth, uv, 0.0).x * 2.0 - 1.0;
  float z = -uProj[3][2] / (d + uProj[2][2]);
  vec2 ndc = uv * 2.0 - 1.0;
  return vec3((ndc + vec2(uProj[2][0], uProj[2][1])) * -z / vec2(uProj[0][0], uProj[1][1]), z);
}
void main() {
  if (textureLod(tDepth, vUv, 0.0).x >= 1.0) { gl_FragColor = vec4(1.0); return; }
  vec2 px = 1.0 / uSize;
  vec3 p = at(vUv);
  vec3 l = p - at(vUv - vec2(px.x, 0.0)), r = at(vUv + vec2(px.x, 0.0)) - p;
  vec3 b = p - at(vUv - vec2(0.0, px.y)), t = at(vUv + vec2(0.0, px.y)) - p;
  vec3 n = normalize(cross(abs(l.z) < abs(r.z) ? l : r, abs(b.z) < abs(t.z) ? b : t));
  vec3 v = normalize(-p);
  float reach = clamp(uRadius * uProj[1][1] * uSize.y * 0.5 / -p.z, 5.0, uSize.y * 0.22);
  vec2 cell = mod(floor(gl_FragCoord.xy), 4.0);
  float n1 = fract((cell.x * 4.0 + mod(cell.x + cell.y, 4.0)) / 16.0 + uFrame * 0.6180340);
  float n2 = fract((cell.y * 4.0 + mod(cell.x * 3.0 + cell.y, 4.0)) / 16.0 + uFrame * 0.7548777);
  float sum = 0.0;
  for (int s = 0; s < SLICES; s++) {
    float phi = (float(s) + n1) * PI / float(SLICES);
    vec2 dir = vec2(cos(phi), sin(phi));
    vec3 along = vec3(dir, 0.0);
    vec3 axis = normalize(cross(along - dot(along, v) * v, v));
    vec3 pn = n - axis * dot(n, axis);
    float pl = max(length(pn), 1e-4);
    float cn = clamp(dot(pn, v) / pl, 0.0, 1.0);
    float an = sign(dot(along - dot(along, v) * v, pn)) * acos(cn);
    float low0 = cos(an + 0.5 * PI), low1 = cos(an - 0.5 * PI);
    float h0 = low0, h1 = low1;
    for (int j = 0; j < STEPS; j++) {
      float q = (float(j) + n2) / float(STEPS);
      vec2 off = dir * (q * q * reach + 1.3) * px;
      vec3 d0 = at(vUv + off) - p, d1 = at(vUv - off) - p;
      float l0 = length(d0), l1 = length(d1);
      h0 = max(h0, mix(low0, dot(d0 / l0, v), clamp(2.0 - 2.0 * l0 / uRadius, 0.0, 1.0)));
      h1 = max(h1, mix(low1, dot(d1 / l1, v), clamp(2.0 - 2.0 * l1 / uRadius, 0.0, 1.0)));
    }
    float a0 = -acos(clamp(h1, -1.0, 1.0)), a1 = acos(clamp(h0, -1.0, 1.0));
    float s2 = sin(an);
    sum += pl * (cn + 2.0 * a0 * s2 - cos(2.0 * a0 - an) + cn + 2.0 * a1 * s2 - cos(2.0 * a1 - an)) * 0.25;
  }
  gl_FragColor = vec4(clamp(sum / float(SLICES), 0.0, 1.0));
}`;

const SMOOTH = `
varying vec2 vUv;
uniform sampler2D tShade, tDepth;
uniform mat4 uProj;
uniform vec2 uSize;
float z(vec2 uv) { return uProj[3][2] / (textureLod(tDepth, uv, 0.0).x * 2.0 - 1.0 + uProj[2][2]); }
void main() {
  float z0 = z(vUv), sum = 0.0, w = 0.0;
  for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) {
    vec2 uv = vUv + (vec2(float(i), float(j)) - 1.5) / uSize;
    float k = exp(-abs(z(uv) - z0) * 0.9) + 1e-4;
    sum += textureLod(tShade, uv, 0.0).x * k;
    w += k;
  }
  gl_FragColor = vec4(sum / w);
}`;

const FINISHING = `
varying vec2 vUv;
uniform sampler2D tColor, tShade, tMask;
uniform vec2 uSize;
uniform vec3 uMark;
uniform float uShade, uMasked, uLine, uAlpha, uExposure;
vec3 neutral(vec3 c) { // Khronos PBR Neutral: keeps hue and saturation of the parts
  float x = min(c.r, min(c.g, c.b));
  c -= x < 0.08 ? x - 6.25 * x * x : 0.04;
  float peak = max(c.r, max(c.g, c.b));
  if (peak < 0.76) return c;
  float d = 0.24, top = 1.0 - d * d / (peak + d - 0.76);
  c *= top / peak;
  return mix(c, vec3(top), 1.0 - 1.0 / (0.15 * (peak - top) + 1.0));
}
void main() {
  vec3 c = textureLod(tColor, vUv, 0.0).rgb;
  if (uShade > 0.0) {
    float a = textureLod(tShade, vUv, 0.0).x;
    c *= pow(vec3(a), vec3(1.0, 1.04, 1.1) * uShade);
  }
  c = neutral(c * uExposure);
  c = mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  if (uMasked > 0.0) {
    // r = a part in hand is here, g = it is in front, b = which one
    vec4 m = textureLod(tMask, vUv, 0.0);
    float seen = 0.0, hidden = 0.0, seam = 0.0;
    for (int i = 0; i < 16; i++) {
      float a = float(i) * 0.39269908;
      vec2 dir = vec2(cos(a), sin(a)) / uSize;
      vec4 o = textureLod(tMask, vUv + dir * uLine, 0.0);
      vec4 q = textureLod(tMask, vUv + dir * uLine * 0.45, 0.0);
      seen += o.g;
      hidden += o.r;
      seam += step(0.5 / 255.0, abs(q.b - m.b)) * step(0.5, q.g);
    }
    float out0 = (1.0 - m.g) * smoothstep(0.0, 4.0, seen);
    float in0 = m.g * smoothstep(0.0, 5.0, seam) * 0.7;
    float dim = (1.0 - m.g) * (1.0 - out0) * max((1.0 - m.r) * smoothstep(0.0, 4.0, hidden) * 0.45, m.r * 0.09);
    c = mix(c, uMark, max(max(out0, in0), dim));
  }
  gl_FragColor = vec4(c + (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0, uAlpha);
}`;

const pass = (fragmentShader, uniforms, extra = {}) => new THREE.ShaderMaterial({
  vertexShader: VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false, ...extra,
});

/** Scene colour that comes out of the finishing pass as the given screen colour. */
export function sceneColorFor(hex) {
  const c = new THREE.Color(hex);
  const top = Math.max(c.r, c.g, c.b);
  if (top < 0.72) return c.addScalar(0.04).multiplyScalar(1 / EXPOSURE);
  const d = 0.24;
  const peak = top <= 0.76 ? top : (d * d) / (1 - top) - d + 0.76;
  const g = 1 - 1 / (0.15 * (peak - top) + 1);
  for (const k of ['r', 'g', 'b']) c[k] = (((c[k] - g * top) / (1 - g)) * peak) / top + 0.04;
  return c.multiplyScalar(1 / EXPOSURE);
}

/** Light panels in a bright room, as the reflections and the soft light of every part. +Z is up. */
function buildPanels(renderer) {
  const room = new THREE.Scene();
  const shell = new THREE.Mesh(new THREE.SphereGeometry(20, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 vDir; void main() {
      float z = normalize(vDir).z;
      vec3 c = mix(vec3(0.30, 0.31, 0.33), vec3(0.52, 0.53, 0.55), smoothstep(-0.05, 0.9, z));
      c = mix(c, vec3(0.50, 0.475, 0.435), smoothstep(0.06, -0.35, z)); // light from the paper under the model
      gl_FragColor = vec4(c, 1.0); }`,
  }));
  room.add(shell);
  const panel = (w, h, at, light, tint = 0xffffff) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(light), side: THREE.DoubleSide }));
    m.position.set(...at);
    m.up.set(0, 1, 0.01);
    m.lookAt(0, 0, 0);
    room.add(m);
  };
  panel(9, 6, [-2.5, 3.5, 9], 5.2, 0xfffaf2); // large box above and behind
  panel(3, 9, [-10, -1, 4], 3.4, 0xf3f7ff); // strip on the left
  panel(2.2, 8, [10.5, 2, 3.4], 4.2, 0xfff4e6); // strip on the right
  panel(12, 1.2, [0, 11, 3.2], 5.0, 0xf6faff); // low bar behind: line of light on far edges
  panel(8, 2.4, [1, -10, 5.5], 1.7, 0xffffff); // weak front fill
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(room, 0.012).texture;
  pmrem.dispose();
  room.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  return env;
}

/** Shade under the model from the height of what stands over the floor: a tight one at the contact and a wide one. */
function createFloor(size) {
  const W = 512, H = 320;
  const options = { depthBuffer: true, type: THREE.UnsignedByteType };
  const targets = [new THREE.WebGLRenderTarget(W, H, options), new THREE.WebGLRenderTarget(W, H, { ...options, depthBuffer: false })];
  const below = new THREE.OrthographicCamera(-size.x / 2, size.x / 2, size.y / 2, -size.y / 2, 0, 160);
  below.position.set(0, 0, -0.2);
  below.up.set(0, 1, 0);
  below.lookAt(0, 0, 10);
  below.layers.set(2);
  below.updateMatrixWorld(true);
  const height = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexShader: 'varying float vH; void main() { vec4 p = modelViewMatrix * vec4(position, 1.0); vH = -p.z; gl_Position = projectionMatrix * p; }',
    fragmentShader: 'varying float vH; void main() { gl_FragColor = vec4(exp(-vH / 7.0), exp(-vH / 48.0), 0.0, 1.0); }',
  });
  const blur = pass(`varying vec2 vUv; uniform sampler2D tMap; uniform vec2 uStep; void main() {
    vec2 s = vec2(0.0); float w = 0.0;
    for (int i = -12; i <= 12; i++) {
      float x = float(i) / 12.0, k = exp(-4.0 * x * x);
      s += k * vec2(texture2D(tMap, vUv + uStep * x * 0.35).r, texture2D(tMap, vUv + uStep * x * 1.9).g); w += k;
    }
    gl_FragColor = vec4(s / w, 0.0, 1.0); }`, { tMap: { value: null }, uStep: { value: new THREE.Vector2() } });
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false,
    uniforms: { tMap: { value: targets[0].texture }, uMatrix: { value: new THREE.Matrix4().multiplyMatrices(below.projectionMatrix, below.matrixWorldInverse) }, uFade: { value: 1 } },
    vertexShader: 'uniform mat4 uMatrix; varying vec2 vAt; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vAt = (uMatrix * w).xy * 0.5 + 0.5; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `varying vec2 vAt; uniform sampler2D tMap; uniform float uFade; void main() {
      vec2 s = texture2D(tMap, vAt).rg;
      vec2 e = smoothstep(vec2(0.0), vec2(0.12), min(vAt, 1.0 - vAt));
      gl_FragColor = vec4(0.10, 0.075, 0.05, (0.55 * s.r + 0.42 * s.g * s.g) * e.x * e.y * uFade); }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size.x, size.y), material);
  mesh.position.z = -0.12;
  mesh.renderOrder = -2;
  return { targets, below, height, blur, mesh, material, size };
}

function createTargets(w, h, level) {
  const depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
  const main = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4, depthTexture });
  const flat = { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
  const aw = Math.max(1, Math.round(w * level.aoScale)), ah = Math.max(1, Math.round(h * level.aoScale));
  const shade = level.aoScale ? [0, 1].map(() => new THREE.WebGLRenderTarget(aw, ah, { ...flat, format: THREE.RedFormat })) : [];
  const near = { ...flat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
  const mask = new THREE.WebGLRenderTarget(w, h, near);
  const sum = level.rest ? new THREE.WebGLRenderTarget(w, h, { ...near, type: THREE.HalfFloatType }) : null;
  return {
    w, h, main, shade, mask, sum,
    dispose() {
      depthTexture.dispose();
      for (const t of [main, ...shade, mask, sum]) t?.dispose();
    },
  };
}

export function createStudio(renderer, scene, { floorSize, levelName }) {
  let name = levelName;
  let level = LEVELS[name];
  let targets = null;
  let resting = 0; // frames averaged so far in the current rest
  let frames = 0;
  let shadowDirty = true;
  let size = { w: 1, h: 1 };
  const screen = new THREE.Scene();
  const quad = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)));
  quad.frustumCulled = false;
  screen.add(quad);
  const screenCamera = new THREE.Camera();

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.transmissionResolutionScale = 0.75;

  scene.environment = buildPanels(renderer);
  scene.environmentIntensity = ROOM;
  scene.background = sceneColorFor(PALETTE.bg);
  const key = new THREE.DirectionalLight(0xfff8f0, KEY_POWER);
  key.castShadow = true;
  Object.assign(key.shadow.camera, { left: -250, right: 250, top: 190, bottom: -190, near: 60, far: 900 });
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.25;
  scene.add(key, key.target);
  const floor = createFloor(floorSize);

  const shadeMat = pass(SHADE, { tDepth: { value: null }, uProj: { value: null }, uSize: { value: new THREE.Vector2() }, uFrame: { value: 0 }, uRadius: { value: 13 } }, { defines: { SLICES: 2, STEPS: 5 } });
  const smoothMat = pass(SMOOTH, { tShade: { value: null }, tDepth: { value: null }, uProj: { value: null }, uSize: { value: new THREE.Vector2() } });
  const finishMat = pass(FINISHING, {
    tColor: { value: null }, tShade: { value: null }, tMask: { value: null }, uSize: { value: new THREE.Vector2() }, uMark: { value: new THREE.Vector3() },
    uShade: { value: 0 }, uMasked: { value: 0 }, uLine: { value: 2 }, uAlpha: { value: 1 }, uExposure: { value: EXPOSURE },
  }, { transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.ZeroFactor });
  const showMat = pass('varying vec2 vUv; uniform sampler2D tMap; void main() { gl_FragColor = vec4(texture2D(tMap, vUv).rgb, 1.0); }', { tMap: { value: null } });
  const maskMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: true,
    blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    uniforms: { tDepth: { value: null }, uSize: { value: new THREE.Vector2() }, uId: { value: 0 }, uThrough: { value: 0 } },
    vertexShader: 'attribute float aMark; uniform float uId; varying float vId; void main() { vId = (uId + aMark) / 255.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D tDepth; uniform vec2 uSize; uniform float uThrough; varying float vId; void main() {
      float front = step(gl_FragCoord.z, texture2D(tDepth, gl_FragCoord.xy / uSize).x + 0.00012 + 1.5 * fwidth(gl_FragCoord.z));
      if (uThrough > 0.9) front = 1.0;
      gl_FragColor = vec4(max(front, step(0.1, uThrough)), front, front * vId, 1.0); }`,
  });

  // three.js calls this before each object it draws with the mask material
  maskMat.onBeforeRender = (r, sc, cam, geometry, object) => {
    maskMat.uniforms.uId.value = object.userData.markId;
    maskMat.uniforms.uThrough.value = object.userData.through || 0;
    maskMat.uniformsNeedUpdate = true;
  };

  function draw(material, target) {
    quad.material = material;
    renderer.setRenderTarget(target);
    renderer.render(screen, screenCamera);
  }

  function applyLevel() {
    setShadowTaps(level.taps);
    key.shadow.mapSize.set(level.shadowMap, level.shadowMap);
    key.shadow.map?.dispose();
    key.shadow.map = null;
    shadeMat.defines = { SLICES: Math.max(1, level.slices), STEPS: Math.max(1, level.steps) };
    shadeMat.needsUpdate = true;
    shadowDirty = true;
  }

  /** Light as seen from the side the camera is on: looking at the underside is like turning the module over on the bench. */
  const turned = new THREE.Euler();
  let turnAt = null;
  function aim(elevationDeg, jx = 0, jy = 0) {
    const u = Math.max(0, Math.min(1, (4 - elevationDeg) / 22));
    const turn = u * u * (3 - 2 * u) * Math.PI;
    if (turn !== turnAt) { turnAt = turn; shadowDirty = true; }
    turned.set(turn, 0, 0);
    key.position.copy(KEY_LIGHT).add(new THREE.Vector3(jx, jy * 0.8, 0)).applyEuler(turned);
    scene.environmentRotation.set(-turn, 0, 0);
  }

  function drawFloor() {
    if (!floor.mesh.parent?.visible) return;
    const hold = scene.background;
    scene.background = null;
    scene.overrideMaterial = floor.height;
    renderer.setRenderTarget(floor.targets[0]);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, floor.below);
    scene.overrideMaterial = null;
    scene.background = hold;
    for (const [from, to, x, y] of [[0, 1, 46 / floor.size.x, 0], [1, 0, 0, 46 / floor.size.y]]) {
      floor.blur.uniforms.tMap.value = floor.targets[from].texture;
      floor.blur.uniforms.uStep.value.set(x, y);
      draw(floor.blur, floor.targets[to]);
    }
  }

  /** Scene -> targets -> one finished picture in `out` (null = screen) mixed over it with `alpha`. */
  function compose(world, camera, t, out, { marked = 0, markColor = PALETTE.orange, lineWidth = 2, frame = 0, alpha = 1 } = {}) {
    renderer.setRenderTarget(t.main);
    renderer.render(world, camera);
    if (level.aoScale) {
      const [a, b] = t.shade;
      shadeMat.uniforms.tDepth.value = smoothMat.uniforms.tDepth.value = t.main.depthTexture;
      shadeMat.uniforms.uProj.value = smoothMat.uniforms.uProj.value = camera.projectionMatrix;
      shadeMat.uniforms.uSize.value.set(a.width, a.height);
      smoothMat.uniforms.uSize.value.set(a.width, a.height);
      shadeMat.uniforms.uFrame.value = frame;
      draw(shadeMat, a);
      smoothMat.uniforms.tShade.value = a.texture;
      draw(smoothMat, b);
      finishMat.uniforms.tShade.value = b.texture;
    }
    if (marked) {
      const hold = world.background, seen = camera.layers.mask;
      world.background = null;
      world.overrideMaterial = maskMat;
      camera.layers.set(1);
      maskMat.uniforms.tDepth.value = t.main.depthTexture;
      maskMat.uniforms.uSize.value.set(t.w, t.h);
      renderer.setRenderTarget(t.mask);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(world, camera);
      camera.layers.mask = seen;
      world.overrideMaterial = null;
      world.background = hold;
    }
    const u = finishMat.uniforms;
    u.tColor.value = t.main.texture;
    u.tMask.value = t.mask.texture;
    u.uSize.value.set(t.w, t.h);
    u.uShade.value = level.aoScale ? 1.15 : 0;
    u.uMasked.value = marked ? 1 : 0;
    u.uLine.value = lineWidth;
    u.uAlpha.value = alpha;
    const c = new THREE.Color(markColor).convertLinearToSRGB();
    u.uMark.value.set(c.r, c.g, c.b);
    const auto = renderer.autoClear;
    renderer.autoClear = alpha >= 1;
    draw(finishMat, out);
    renderer.autoClear = auto;
  }

  let last = null;
  let drawnAt = 0;
  function drawView(camera, options, frame) {
    drawnAt = performance.now();
    frames++;
    const mark = { ...options, frame, lineWidth: 2.1 * renderer.getPixelRatio() * (size.w < 560 ? 0.8 : 1) };
    if (frame === 0 || !targets.sum) {
      compose(scene, camera, targets, targets.sum, mark);
    } else {
      mark.alpha = 1 / (frame + 1);
      compose(scene, camera, targets, targets.sum, mark);
    }
    if (targets.sum) {
      showMat.uniforms.tMap.value = targets.sum.texture;
      draw(showMat, null);
    }
    renderer.setRenderTarget(null);
  }

  applyLevel();
  return {
    floor,
    get level() { return name; },
    get frames() { return frames; },
    /** Something moved a moment ago or the resting picture is still being averaged. */
    busy: () => performance.now() - drawnAt < 250,
    get clear() { return level.clear; },
    lightLike(world) {
      world.environment = scene.environment;
      world.environmentIntensity = ROOM;
      const light = new THREE.DirectionalLight(key.color, KEY_POWER);
      light.position.copy(KEY_LIGHT);
      world.add(light);
    },
    setLevel(next) {
      if (next === name) return;
      name = next;
      level = LEVELS[name];
      applyLevel();
      scene.traverse((o) => { if (o.material && !o.material.isLineBasicMaterial) o.material.needsUpdate = true; });
      this.resize(size.w, size.h);
    },
    resize(w, h) {
      size = { w, h };
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, level.dpr));
      renderer.setSize(w, h, false);
      const px = renderer.getDrawingBufferSize(new THREE.Vector2());
      if (targets && targets.w === px.x && targets.h === px.y && Boolean(targets.sum) === Boolean(level.rest) && targets.level === name) return;
      targets?.dispose();
      targets = createTargets(px.x, px.y, level);
      targets.level = name;
    },
    /** One frame of a changed view. `moved` = parts moved or changed, so shadows are drawn again. */
    render(camera, { elevationDeg, moved, ...options }) {
      const visibleMm = (camera.top - camera.bottom) / camera.zoom;
      view.uMmPerPx.value = visibleMm / targets.h;
      shadeMat.uniforms.uRadius.value = Math.max(5, Math.min(16, visibleMm * 0.055));
      aim(elevationDeg);
      key.shadow.radius = 5;
      if (moved || shadowDirty) {
        renderer.shadowMap.needsUpdate = true;
        shadowDirty = false;
        drawFloor();
      }
      last = { camera, elevationDeg, options };
      resting = 1;
      drawView(camera, options, 0);
    },
    /** True while the resting picture still gets better; each call draws one more frame of it. */
    refine() {
      if (!last || !level.rest || resting >= level.rest) return false;
      const i = resting++;
      const { camera, elevationDeg, options } = last;
      const spot = Math.sqrt((i + 0.5) / level.rest) * 26, turn = i * 2.3999632; // the light is a panel, not a point
      aim(elevationDeg, Math.cos(turn) * spot, Math.sin(turn) * spot);
      key.shadow.radius = 2 + ((i * 0.618034) % 1) * 0.99;
      renderer.shadowMap.needsUpdate = true;
      camera.setViewOffset(targets.w, targets.h, ((i * 0.7548777) % 1) - 0.5, ((i * 0.5698403) % 1) - 0.5, targets.w, targets.h);
      drawView(camera, options, i);
      camera.clearViewOffset();
      shadowDirty = true;
      return resting < level.rest;
    },
    /** Picture of a small scene as sRGB pixels, top row first (parts list). */
    snapshot(world, camera, w, h) {
      const t = createTargets(w * 2, h * 2, level);
      const out = new THREE.WebGLRenderTarget(w * 2, h * 2, { depthBuffer: false });
      const small = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false });
      const pixels = new Uint8Array(w * h * 4);
      const mmPerPx = view.uMmPerPx.value, radius = shadeMat.uniforms.uRadius.value;
      return {
        take() {
          const visibleMm = (camera.top - camera.bottom) / camera.zoom;
          view.uMmPerPx.value = visibleMm / t.h;
          shadeMat.uniforms.uRadius.value = visibleMm * 0.08;
          compose(world, camera, t, out);
          showMat.uniforms.tMap.value = out.texture;
          draw(showMat, small);
          renderer.readRenderTargetPixels(small, 0, 0, w, h, pixels);
          const image = new ImageData(w, h);
          for (let y = 0; y < h; y++) image.data.set(pixels.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
          return image;
        },
        done() {
          view.uMmPerPx.value = mmPerPx;
          shadeMat.uniforms.uRadius.value = radius;
          for (const x of [t, out, small]) x.dispose();
          renderer.setRenderTarget(null);
        },
      };
    },
    /** Milliseconds one frame takes on this machine, the graphics card included. */
    time(n = 3) {
      const gl = renderer.getContext(), px = new Uint8Array(4);
      const flush = () => { renderer.setRenderTarget(null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
      drawView(last.camera, last.options, 0);
      flush();
      const t0 = performance.now();
      for (let i = 0; i < n; i++) { renderer.shadowMap.needsUpdate = true; drawView(last.camera, last.options, 0); }
      flush();
      return (performance.now() - t0) / n;
    },
  };
}
