import * as THREE from '../vendor/three.module.js';
import { createFinish } from './finish.js';

export const PALETTE = Object.freeze({
  bg: 0xf2eee6,
  bgCss: '#F2EEE6',
  ink: 0x1e1e1e,
  inkCss: '#1E1E1E',
  orange: 0xe8612c,
  orangeCss: '#E8612C',
  blue: 0x2b6cb0,
  blueCss: '#2B6CB0',
  monoLight: 0xe6e1d6,
  monoMid: 0xd4cec2,
  monoDark: 0xbcb5a8,
  xrayTint: 0x2a2d30,
});

// Groups that stay solid while the core is shown; the rest turns into a ghost
const CORE_GROUPS = new Set(['G2-PLATE', 'G3-FIT', 'G4-SWITCH', 'G5-WIRE']);

// Colours that depend on what the owner has: change them here only (3D views and parts list follow).
export const OWNED = {
  case: 0xb0aeaa, // provisional: painted PSD60 case
  keycap: 0xebe7df, // provisional: 1u keycaps
  keycapWide: 0xddd7cb, // provisional: the three wider keycaps
};

// Finish and colour as in the hand. Printed parts, the case and the hardware follow the material, colour and layer in the
// data, so new or renamed bodies need nothing here; this table is for the parts made of several materials.
const PART_FINISH = {
  keycaps: ['keycap'], // coloured by width in sceneBuilder.js
  usb: ['steel', 0x9aa1a8],
  'switch-lower': ['milky', 0xe4ddc8],
  'switch-upper': ['milky', 0xf1ecde],
  'switch-stem': ['stem', 0xf0b91f],
  'switch-contact': ['copper', 0xd39a5c],
  'matrix-wires': ['wire'],
};
const CONTROLLER_FINISH = {
  '#1f6d60': ['pcb', 0x14594d],
  '#d6a34a': ['gold', 0xe0ae55],
  '#929ea8': ['steel', 0xb9c0c6],
  '#292e35': ['chip'],
  '#272c33': ['chip'],
  '#33363c': ['chip'],
  '#caaa53': ['chip', 0xb99a5a],
  '#a5abaf': ['steel', 0xc3c7ca],
};
const DIODE_FINISH = { '#e06d2b': ['glass', 0xd8561c], '#1e1e1e': ['band', 0x141414], '#b89f78': ['lead', 0xd2cdc4] };

/** Black nylon is one neutral dark grey; the lightness in the data only keeps parts apart where they overlap. */
function nylonColor(baseHex) {
  const { l } = new THREE.Color(baseHex).getHSL({}, THREE.SRGBColorSpace);
  return new THREE.Color().setHSL(0, 0, 0.66 * l, THREE.SRGBColorSpace).getHex();
}

function hardwareFinish(baseHex, layer) {
  if (layer === 'magnets') return ['nickel', 0xe3e4e4];
  const { h, s, l } = new THREE.Color(baseHex).getHSL({}, THREE.SRGBColorSpace);
  if (l < 0.25) return ['blackOxide', 0x43464b];
  return s > 0.4 && h < 0.17 ? ['brass', 0xd9a648] : ['steel', 0xb4babf];
}

function finishOf(partId, baseHex, isCover, layer, part) {
  if (isCover) return ['resin', 0xf2f8fa];
  if (partId === 'controller') return CONTROLLER_FINISH[baseHex] || ['chip'];
  if (partId === 'diodes') return DIODE_FINISH[baseHex] || ['band'];
  if (PART_FINISH[partId]) return PART_FINISH[partId];
  if (part?.fastener) return hardwareFinish(baseHex, layer);
  if (/alumin/i.test(part?.material)) return ['paint', OWNED.case];
  return ['pa12', nylonColor(baseHex)];
}

export function createPartMaterials(partId, groupCode, baseHex, isCover = false, layer = '', part = null) {
  const [finish, hex] = finishOf(partId, baseHex, isCover, layer, part);
  const color = new THREE.Color(hex ?? baseHex ?? '#87959f');
  const procedural = partId === 'diodes' || partId === 'matrix-wires';
  const surface = createFinish(finish, color, !procedural);
  const edge = new THREE.LineBasicMaterial({
    color: PALETTE.ink,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  return {
    surface,
    edge,
    finish,
    color,
    dark: color.getHSL({}).l < 0.3,
    xrayColor: new THREE.Color(PALETTE.xrayTint),
    remake: () => createFinish(finish, color, !procedural),
    isCover,
    isFastener: Boolean(part?.fastener),
    groupCode,
    partId,
    layer,
  };
}

/** Drawn edges of a part. Finding them is slow, so it waits for buildEdges(): on first use, or while the page is idle. */
export function createEdgesOverlay(geometry, edgeMaterial, thresholdDeg = 32) {
  const lines = new THREE.LineSegments(new THREE.BufferGeometry(), edgeMaterial);
  lines.renderOrder = 2;
  lines.visible = false;
  lines.raycast = () => {};
  (edgeMaterial.userData.waiting ||= []).push(() => {
    lines.geometry = new THREE.EdgesGeometry(geometry, thresholdDeg);
    lines.visible = true;
  });
  return lines;
}

export function buildEdges(edgeMaterial) {
  const waiting = edgeMaterial.userData.waiting;
  if (!waiting) return false;
  edgeMaterial.userData.waiting = null;
  waiting.forEach((build) => build());
  return true;
}

/**
 * Unified X-Ray scan target classifier used by both 3D markers and HUD telemetry
 * so blue indicator color and OK counters are always 1:1 synchronized (Bug B fix).
 */
export function evaluateScanTarget(target, scanZ, bandMm = 2.0) {
  const dz = target.worldPos.z - scanZ;
  if (dz <= -bandMm * 0.45) return 'passed';
  if (dz <= bandMm) return 'active';
  return 'pending';
}

export function createScanPlane(bbox) {
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  bbox.getSize(size);
  bbox.getCenter(center);

  const w = size.x + 36;
  const d = size.y + 36;
  const group = new THREE.Group();
  group.name = 'xray-scan-plane';
  group.visible = false;

  const planeMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(PALETTE.orange) },
      uOpacity: { value: 0.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float ex = min(vUv.x, 1.0 - vUv.x);
        float ey = min(vUv.y, 1.0 - vUv.y);
        float edge = 1.0 - smoothstep(0.0, 0.035, min(ex, ey));
        float gridX = step(0.96, fract(vUv.x * 24.0));
        float gridY = step(0.96, fract(vUv.y * 10.0));
        float alpha = (0.10 + 0.16 * max(gridX, gridY) + 0.55 * edge) * uOpacity;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, d), planeMat);
  plane.position.set(center.x, center.y, 0);
  plane.renderOrder = 10;
  group.add(plane);

  const borderGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(w, d));
  const borderMat = new THREE.LineBasicMaterial({
    color: PALETTE.orange,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  const border = new THREE.LineSegments(borderGeo, borderMat);
  border.position.set(center.x, center.y, 0);
  border.renderOrder = 11;
  group.add(border);

  return { group, planeMat, borderMat };
}

export function createScanIndicators(targets) {
  const count = targets.length;
  const geo = new THREE.OctahedronGeometry(1.45, 0);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.95,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, count));
  mesh.name = 'xray-scan-indicators';
  mesh.renderOrder = 20;
  mesh.visible = false;
  mesh.frustumCulled = false;

  const dummy = new THREE.Object3D();
  const cOrange = new THREE.Color(PALETTE.orange);
  const cBlue = new THREE.Color(PALETTE.blue);
  const cDim = new THREE.Color(0x9a9488);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < count; i++) {
    dummy.position.set(0, 0, 0);
    dummy.scale.setScalar(0.0001);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    mesh.setColorAt(i, cDim);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  function update(scanZ, activeOpacity, hiddenLayers = null, bandMm = 2.0) {
    if (activeOpacity <= 0.005 || count === 0) {
      mesh.visible = false;
      return {
        fastenersOk: 0,
        pinsOk: 0,
        padsOk: 0,
        fastenersTotal: 0,
        pinsTotal: 0,
        padsTotal: 0,
        detected: 0,
      };
    }
    mesh.visible = true;
    mat.opacity = 0.94 * activeOpacity;

    let fastenersOk = 0;
    let pinsOk = 0;
    let padsOk = 0;
    let fastenersTotal = 0;
    let pinsTotal = 0;
    let padsTotal = 0;
    let detected = 0;

    for (let i = 0; i < count; i++) {
      const t = targets[i];
      if (hiddenLayers && t.layer && hiddenLayers.has(t.layer)) {
        dummy.position.copy(t.worldPos);
        dummy.scale.setScalar(0.0001);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        continue;
      }

      if (t.kind === 'fastener') fastenersTotal++;
      else if (t.kind === 'pin') pinsTotal++;
      else if (t.kind === 'pad') padsTotal++;

      const status = evaluateScanTarget(t, scanZ, bandMm);
      const dz = t.worldPos.z - scanZ;
      let scale = 0.0001;
      if (status === 'passed') {
        scale = t.kind === 'pin' ? 0.72 : t.kind === 'pad' ? 0.65 : 0.95;
        tmpColor.copy(cBlue);
        if (t.kind === 'fastener') fastenersOk++;
        else if (t.kind === 'pin') pinsOk++;
        else if (t.kind === 'pad') padsOk++;
      } else if (status === 'active') {
        const u = Math.max(0, 1.0 - Math.abs(dz) / bandMm);
        scale = (t.kind === 'pin' ? 0.95 : 1.25) * (0.9 + 0.45 * u);
        tmpColor.copy(cOrange);
        detected++;
      } else {
        scale = 0.25;
        tmpColor.copy(cDim);
      }
      dummy.position.copy(t.worldPos);
      dummy.scale.setScalar(scale * activeOpacity);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tmpColor);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    return {
      fastenersOk,
      pinsOk,
      padsOk,
      fastenersTotal,
      pinsTotal,
      padsTotal,
      detected,
    };
  }

  return { mesh, update };
}

/**
 * Local-axis bolt insertion guides: dashed axis line (with computeLineDistances)
 * + thin 0.28 mm cylinder + seated hole target ring with blue lock pulse.
 * Mounted inside assemblyRoot so all vectors stay in exact local CAD coordinates.
 */
export function createBoltAxisGuides(fastenerInstances) {
  const root = new THREE.Group();
  root.name = 'bolt-axis-guides';

  const cylGeo = new THREE.CylinderGeometry(0.28, 0.28, 1.0, 6);
  cylGeo.rotateX(Math.PI / 2); // Align cylinder height along local Z

  const items = [];
  for (const inst of fastenerInstances) {
    const holder = new THREE.Group();
    holder.name = `guide-${inst.id}`;
    holder.visible = false;

    const ax = inst.axis_local; // e.g. [0, 0, -1] for top-down, [0, 0, +1] for bottom-up
    const stroke = inst.stroke_mm;
    const [cx, cy, cz] = inst.center_local;
    const startX = -ax[0] * stroke;
    const startY = -ax[1] * stroke;
    const startZ = -ax[2] * stroke;

    // 1. Dashed insertion axis line
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0,
      startX, startY, startZ,
    ], 3));
    const lineMat = new THREE.LineDashedMaterial({
      color: PALETTE.orange,
      dashSize: 2.2,
      gapSize: 1.4,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const line = new THREE.LineSegments(lineGeo, lineMat);
    line.computeLineDistances();
    line.renderOrder = 14;
    holder.add(line);

    // 2. Thin 0.28 mm high-visibility guide cylinder (scales dynamically with remaining stroke)
    const cylMat = new THREE.MeshBasicMaterial({
      color: PALETTE.orange,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    const cyl = new THREE.Mesh(cylGeo, cylMat);
    cyl.renderOrder = 13;
    holder.add(cyl);

    // 3. Hole target ring at seated plane
    const rOuter = Math.max(2.1, inst.diameter_mm * 0.85);
    const rInner = Math.max(1.25, rOuter - 0.85);
    const ringGeo = new THREE.RingGeometry(rInner, rOuter, 20);
    const ringMat = new THREE.MeshBasicMaterial({
      color: PALETTE.orange,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(0, 0, ax[2] <= 0 ? 0.8 : -0.8);
    ring.renderOrder = 16;
    holder.add(ring);

    holder.position.set(cx, cy, cz);
    root.add(holder);
    items.push({ inst, holder, lineMat, cyl, cylMat, ring, ringMat });
  }

  function update(fastenersState, groupExplodeZ, stepIndexByGroup, hiddenLayers, partOffsets = null) {
    let visibleCount = 0;
    const progressByPart = fastenersState?.progressByPart || {};
    const guideOpacityByPart = fastenersState?.guideOpacityByPart || {};

    for (const item of items) {
      const { inst, holder, lineMat, cyl, cylMat, ring, ringMat } = item;
      const op = guideOpacityByPart[inst.part_id] || 0;
      if (op <= 0.01 || (hiddenLayers && hiddenLayers.has(inst.layer))) {
        holder.visible = false;
        continue;
      }
      holder.visible = true;
      visibleCount++;

      const gIdx = stepIndexByGroup.get(inst.group) ?? 0;
      const gz = (groupExplodeZ[gIdx] || 0) + (partOffsets?.get(inst.part_id) || 0);
      holder.position.set(inst.center_local[0], inst.center_local[1], inst.center_local[2] + gz);

      const prog = progressByPart[inst.part_id] ?? 1;
      const remain = Math.max(0, 1 - prog);
      const len = Math.max(0.01, inst.stroke_mm * remain);
      const ax = inst.axis_local;

      cyl.visible = remain > 0.04;
      cyl.scale.set(1, 1, len);
      cyl.position.set(-ax[0] * len * 0.5, -ax[1] * len * 0.5, -ax[2] * len * 0.5);
      cylMat.opacity = 0.42 * op * Math.min(1, remain * 1.6);

      lineMat.opacity = 0.82 * op * (remain > 0.04 ? 1 : 0.25);

      const locked = prog >= 0.94;
      ringMat.color.setHex(locked ? PALETTE.blue : PALETTE.orange);
      ringMat.opacity = (locked ? 0.95 : 0.85) * op;
      const pulse = locked ? 1.18 : 1.0 + 0.12 * Math.sin(prog * Math.PI * 3);
      ring.scale.setScalar(pulse);
    }
    return visibleCount;
  }

  return { root, items, update };
}

export function createBoundingBoxDrawer(bbox) {
  const min = bbox.min;
  const max = bbox.max;
  const c = [
    new THREE.Vector3(min.x, min.y, min.z),
    new THREE.Vector3(max.x, min.y, min.z),
    new THREE.Vector3(max.x, max.y, min.z),
    new THREE.Vector3(min.x, max.y, min.z),
    new THREE.Vector3(min.x, min.y, max.z),
    new THREE.Vector3(max.x, min.y, max.z),
    new THREE.Vector3(max.x, max.y, max.z),
    new THREE.Vector3(min.x, max.y, max.z),
  ];
  const pairs = [
    [0, 1], [1, 2], [2, 3], [3, 0],
    [0, 4], [1, 5], [2, 6], [3, 7],
    [4, 5], [5, 6], [6, 7], [7, 4],
  ];
  const positions = new Float32Array(pairs.length * 2 * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({
    color: PALETTE.orange,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geo, mat);
  lines.name = 'bbox-drawer';
  lines.renderOrder = 15;
  lines.visible = false;

  const tmp = new THREE.Vector3();
  function update(drawProgress, opacity) {
    if (opacity <= 0.005 || drawProgress <= 0.001) {
      lines.visible = false;
      return;
    }
    lines.visible = true;
    mat.opacity = opacity;
    const posAttr = geo.attributes.position;
    for (let i = 0; i < pairs.length; i++) {
      const startSlot = (i / pairs.length) * 0.65;
      const localP = Math.max(0, Math.min(1, (drawProgress - startSlot) / 0.35));
      const a = c[pairs[i][0]];
      const b = c[pairs[i][1]];
      tmp.lerpVectors(a, b, localP);
      posAttr.setXYZ(i * 2, a.x, a.y, a.z);
      posAttr.setXYZ(i * 2 + 1, tmp.x, tmp.y, tmp.z);
    }
    posAttr.needsUpdate = true;
  }

  return { lines, update };
}

const RECEDE = new THREE.Color(0x98958f); // where the colour of finished work moves while other parts are in hand
const INK_ON_DARK = 0xb9b4aa;
const STATE = { orange: new THREE.Color(PALETTE.orange), blue: new THREE.Color(PALETTE.blue), work: new THREE.Color() };

/**
 * Colours, see-through parts and drawn edges for one frame. Parts keep their material; the ones in hand are `marked`
 * and the studio draws an outline around them, finished work steps back. Returns { marked, markColor, changed }.
 * `clear` = resin is drawn with refraction (high quality), `drawing` 0..1 = clear outlines, for the straight views.
 */
export function applyMaterialStates(materialRecords, state) {
  const {
    xray = 0,
    coreFocus = 0,
    ghostOpacity = 1,
    highlightGroup = null,
    closeupKeyId = null,
    closeupCapOpacity = 1,
    closeupSwitchAlert = null, // 'warn' | 'ok' | null
    closeupBlink = 0,
    activeFastenerParts = null, // Set<string> | null
    highlightParts = null, // Set<string> | null (from BOM/legend hover/click)
    highlightKeycapWidth = null, // number | null
    ghostParts = null, // Set<string> | null (hidden-layer BOM ghost preview)
    dimUnselected = false,
    fadeParts = null, // Set<string> | null (parts turned see-through so the work behind them shows)
    stepParts = null, // Set<string> | null (parts handled in the current work step)
    drawing = 0,
    clear = false,
  } = state;
  const { orange, blue, work } = STATE;
  let marked = 0;
  let shadows = false;

  const hasSelection = Boolean(
    (highlightParts && highlightParts.size > 0) || typeof highlightKeycapWidth === 'number',
  );

  for (const rec of materialRecords) {
    const isExterior = !CORE_GROUPS.has(rec.groupCode);
    const isStepPart = Boolean(stepParts && (stepParts.has(rec.partId) || (rec.isSwitch && stepParts.has('switches'))));
    const isGhostPreview = Boolean(ghostParts && ghostParts.has(rec.partId));
    const isSelected = Boolean(
      (highlightParts && (highlightParts.has(rec.partId) || (rec.isSwitch && highlightParts.has('switches')))) ||
      (typeof highlightKeycapWidth === 'number' && rec.partId === 'keycaps' && rec.keycapW === highlightKeycapWidth),
    );
    const isFastenerActive = Boolean(activeFastenerParts && activeFastenerParts.has(rec.partId));
    const isAlert = Boolean(closeupSwitchAlert && rec.switchKeyId && rec.switchKeyId === closeupKeyId);
    const isGroup = Boolean(highlightGroup && rec.groupCode === highlightGroup);
    const mark = (isStepPart && rec.finish !== 'wire') || isSelected || isFastenerActive || isAlert || isGroup;
    const recede = stepParts && !isStepPart ? 1 : 0;

    work.copy(rec.color);
    if (xray > 0.001) work.lerp(rec.xrayColor, xray * 0.82);
    if (recede) work.lerp(RECEDE, rec.dark ? 0.1 : 0.34);
    if (isAlert) work.lerp(closeupSwitchAlert === 'ok' ? blue : orange, closeupSwitchAlert === 'ok' ? 0.1 : 0.12 + 0.12 * closeupBlink);
    rec.surface.color.copy(work);
    const glow = rec.surface.userData.glow;
    if (glow) rec.surface.emissive.copy(work).multiplyScalar(isStepPart ? glow * 1.6 : recede ? glow * 0.5 : glow);
    rec.surface.userData.u.uLift.value = isStepPart && rec.dark ? 1.25 : isStepPart && rec.finish === 'wire' ? 1.7 : 1;

    // Opacity: below 1 the part becomes a glassy ghost with visible edges
    const solidResin = rec.isCover && clear;
    let opacity = rec.isCover && !clear ? 0.2 : 1;
    if (xray > 0.001) {
      const xrayAlpha = rec.isElectronic ? 0.42 : rec.isFastener ? 0.52 : 0.1;
      opacity = opacity * (1 - xray) + xrayAlpha * xray;
    }
    if (coreFocus > 0.001 && isExterior) {
      const extAlpha = rec.isCover ? Math.min(ghostOpacity, 0.03) : ghostOpacity * 0.6;
      opacity = opacity * (1 - coreFocus) + (ghostOpacity < 1 ? extAlpha : opacity) * coreFocus;
    }
    if (rec.keycapKeyId && rec.keycapKeyId === closeupKeyId && closeupCapOpacity < 0.99) {
      opacity = Math.min(opacity, closeupCapOpacity);
    }
    if (hasSelection && dimUnselected && !isSelected) opacity = Math.min(opacity, 0.16);
    if (fadeParts?.has(rec.partId)) opacity = 0.14;
    if (isGhostPreview) opacity = 0.26;

    const transparent = opacity < 0.985;
    if (rec.surface.transparent !== transparent) {
      rec.surface.transparent = transparent;
      rec.surface.needsUpdate = true;
    }
    if (rec.isCover) rec.surface.transmission = solidResin && !transparent ? 1 : 0;
    rec.surface.opacity = opacity;
    rec.surface.depthWrite = !transparent;
    rec.surface.userData.u.uGhost.value = !transparent ? 0 : rec.isCover && coreFocus < 0.5 ? 2 : 1; // 2 = keeps its reflections

    const casts = opacity > 0.6 && !rec.isCover;
    for (const mesh of rec.meshes || []) {
      if (mesh.castShadow !== casts) {
        mesh.castShadow = casts;
        shadows = true;
      }
      mesh.layers.mask = 1 | (mark ? 2 : 0) | (casts ? 4 : 0);
    }
    if (mark) marked++;

    // Drawn edges: none on a photo (the catch light shows the edge), clear on the straight views and on see-through parts
    let line = 0.5 * drawing;
    if (transparent) line = rec.isCover ? 0.2 : 0.16;
    if (xray > 0.001) line = line * (1 - xray) + 0.3 * xray;
    if (rec.keycapKeyId && rec.keycapKeyId === closeupKeyId && closeupCapOpacity < 0.25) line = 0.05;
    if (hasSelection && dimUnselected && !isSelected) line = Math.min(line, 0.12);
    if (rec.isCover && !transparent) line = 0.14 + 0.38 * drawing;
    if (isGhostPreview) {
      rec.edge.color.setHex(PALETTE.orange);
      line = 0.72;
    } else {
      rec.edge.color.setHex(rec.dark && !transparent ? INK_ON_DARK : PALETTE.ink);
    }
    rec.edge.opacity = line;
    rec.edge.visible = line > 0.02;
    if (rec.edge.visible) buildEdges(rec.edge);
  }
  return { marked, markColor: closeupSwitchAlert === 'ok' ? PALETTE.blue : PALETTE.orange, shadows };
}
