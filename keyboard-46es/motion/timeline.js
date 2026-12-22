const clamp01 = (v) => Math.max(0, Math.min(1, v));
const seg = (t, t0, t1) => (t1 <= t0 ? (t >= t1 ? 1 : 0) : clamp01((t - t0) / (t1 - t0)));
const lerp = (a, b, u) => a + (b - a) * u;

export const easeInOutCubic = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
export const easeInOutQuint = (u) => (u < 0.5 ? 16 * u * u * u * u * u : 1 - Math.pow(-2 * u + 2, 5) / 2);
export const easeOutCubic = (u) => 1 - Math.pow(1 - u, 3);
/** Height left (1 to 0) of a part being put down: it comes in, slows just above its seat, then is pressed home. */
export const seatDown = (u) => (u < 0.74 ? 1 - 0.93 * easeInOutCubic(u / 0.74) : 0.07 * (1 - Math.pow((u - 0.74) / 0.26, 3)));

const PHASES = [
  { start: 0, end: 11.0, index: 1, code: '조립 순서' },
  { start: 11.0, end: 16.0, index: 2, code: '안쪽 살펴보기' },
  { start: 16.0, end: 20.0, index: 3, code: '배선과 고정 나사' },
  { start: 20.0, end: 26.0, index: 4, code: '스위치 끼우기' },
  { start: 26.0, end: 32.0, index: 5, code: '부품 목록' },
  { start: 32.0, end: 36.0, index: 6, code: '완성 치수' },
];

// Overview build, in the real order (guide/work_steps.py checks the group order): the plate module is put together
// above the case (hover height), lowered into it as one piece and then screwed down.
const HOVER_Z = 30;
const EXPLODED = null; // stands for the group's own explode height
const GROUP_MOVES = [
  [{ t0: 4.05, t1: 4.45, from: EXPLODED, to: 0 }],
  [{ t0: 4.05, t1: 4.45, from: EXPLODED, to: HOVER_Z }, { t0: 6.95, t1: 7.4, from: HOVER_Z, to: 0 }],
  [{ t0: 5.75, t1: 6.15, from: EXPLODED, to: HOVER_Z }, { t0: 6.95, t1: 7.4, from: HOVER_Z, to: 0 }],
  [{ t0: 6.15, t1: 6.55, from: EXPLODED, to: HOVER_Z }, { t0: 6.95, t1: 7.4, from: HOVER_Z, to: 0 }],
  [{ t0: 6.15, t1: 6.55, from: EXPLODED, to: HOVER_Z }, { t0: 6.95, t1: 7.4, from: HOVER_Z, to: 0 }],
  [{ t0: 8.8, t1: 9.35, from: EXPLODED, to: 0 }],
  [{ t0: 9.5, t1: 10.4, from: EXPLODED, to: 0 }],
];
const FASTENER_WINDOWS = [
  { pids: ['inserts'], t0: 4.45, t1: 4.8 },
  { pids: ['case-screws'], t0: 4.8, t1: 5.15 },
  { pids: ['magnets-plate', 'm2-nut-seam', 'm2-5'], t0: 5.15, t1: 5.45 },
  { pids: ['m2-nuts-spine', 'm2-plate'], t0: 5.45, t1: 5.75 },
  { pids: ['m2-nuts-bracket', 'm2-bracket'], t0: 6.55, t1: 6.95 },
  { pids: ['m3-upper'], t0: 7.4, t1: 8.4 },
  { pids: ['magnets-cover'], t0: 8.45, t1: 8.8 },
];
const BUILD_CODES = [
  [5.15, 0], [5.75, 1], [6.15, 2], [6.95, 3], [8.4, 4], [9.45, 5], [Infinity, 6],
];

function makeFastenerState(metrics, defaultProg = 1) {
  const progressByPart = {};
  const guideOpacityByPart = {};
  for (const pid of metrics.fastenerPartIds) {
    progressByPart[pid] = defaultProg;
    guideOpacityByPart[pid] = 0;
  }
  return {
    progressByPart,
    guideOpacityByPart,
    activePartIds: [],
    activeTag: null,
  };
}

/** Text for the fasteners being inserted; the screw is named rather than its nut. */
function fastenerTag(metrics, pids) {
  return pids.map((pid) => metrics.fastenerTags[pid]).filter(Boolean).slice(-1)[0] || null;
}

function runFastenerStages(fasteners, metrics, stages, k, idleGuide = 0.35) {
  for (const st of stages) {
    for (const pid of st.pids) {
      if (k < st.k0) {
        fasteners.progressByPart[pid] = 0;
        fasteners.guideOpacityByPart[pid] = idleGuide;
      } else if (k < st.k1) {
        fasteners.progressByPart[pid] = easeInOutCubic(seg(k, st.k0, st.k1));
        fasteners.guideOpacityByPart[pid] = 1.0;
        fasteners.activePartIds.push(pid);
        fasteners.activeTag = fastenerTag(metrics, st.pids);
      } else {
        fasteners.progressByPart[pid] = 1;
        fasteners.guideOpacityByPart[pid] = k < 0.99 ? 0.85 : idleGuide;
      }
    }
  }
}

export const STEP_DURATION_MS = 1200;

export function evaluateTimeline(tRaw, metrics, isCompact = false) {
  const dur = metrics.durationSec || 36.0;
  const t = Math.max(0, Math.min(dur, tRaw));
  const phase = PHASES.find((p) => t < p.end) || PHASES[PHASES.length - 1];

  const baseExplode = metrics.groups.map((g) => g.explodeZ);
  const nGroups = baseExplode.length;
  const groupExplodeZ = new Array(nGroups).fill(0);
  const groupVisibility = new Array(nGroups).fill(true);
  const fasteners = makeFastenerState(metrics, 1);

  // Camera defaults (continuous across all 36.0s, zero hard cuts)
  let azimuthDeg = -34;
  let elevationDeg = 35.264;
  let zoom = 1.0;
  let targetOffset = [0, 0, 0];
  let screenShiftX = 0;
  let screenShiftY = 0;

  // Visual material weights
  let mono = 1;
  let xray = 0;
  let coreFocus = 0;
  let ghostOpacity = 1;
  let phaseCode = phase.code;

  // Segment feature states
  let bboxDraw = 0;
  let bboxOpacity = 0;
  let dimCountUp = 0;
  let layerTagsOpacity = 0;

  let scanActive = false;
  let scanProgress = 0;
  let scanOpacity = 0;
  let scanZ = metrics.bbox.min.z - 2;

  let leadersProgress = 0;
  let leadersOpacity = 0;

  let closeupActive = false;
  let closeupGapMm = 0;
  let closeupStatus = 'idle'; // 'idle' | 'warn' | 'ok'
  let closeupBlink = 0;
  let closeupCapOpacity = 1;

  let bomProgress = 0;
  let bomOpacity = 0;
  let reportProgress = 0;
  let reportOpacity = 0;

  // ----------------------------------------------------------------- 0.00–11.00s: Dims + build in the assembly order + 0.60s Hold
  if (t <= 11.0) {
    // 0.00–1.75s BBox + exact count-up (Bug A fix: reaches 1.00 at 1.75s so 1.8s = exact 320.0 mm)
    bboxDraw = easeOutCubic(seg(t, 0.05, 1.70));
    const bboxIn = easeOutCubic(seg(t, 0.02, 0.25));
    const bboxOut = 1 - easeInOutCubic(seg(t, 2.00, 2.50));
    bboxOpacity = bboxIn * bboxOut;
    dimCountUp = easeOutCubic(seg(t, 0.08, 1.75));

    if (t < 2.0) {
      phaseCode = '완성 크기';
    } else if (t < 4.05) {
      // 2.00–3.80s 7-group explode + 3.80–4.05s hold
      phaseCode = '펼친 모습';
      const explodeUp = easeInOutCubic(seg(t, 2.00, 3.80));
      for (let i = 0; i < nGroups; i++) {
        groupExplodeZ[i] = baseExplode[i] * explodeUp;
      }
      for (const pid of metrics.fastenerPartIds) {
        fasteners.progressByPart[pid] = 1 - explodeUp;
      }
      layerTagsOpacity = easeOutCubic(seg(t, 2.35, 3.05));
    } else if (t < 10.40) {
      for (let i = 0; i < nGroups; i++) {
        let z = baseExplode[i];
        for (const mv of GROUP_MOVES[i]) {
          if (t < mv.t0) break;
          const from = mv.from === EXPLODED ? baseExplode[i] : mv.from;
          z = lerp(from, mv.to, easeInOutCubic(seg(t, mv.t0, mv.t1)));
        }
        groupExplodeZ[i] = z;
      }
      for (const fw of FASTENER_WINDOWS) {
        for (const pid of fw.pids) {
          if (t < fw.t0) {
            fasteners.progressByPart[pid] = 0;
          } else if (t <= fw.t1) {
            fasteners.progressByPart[pid] = easeInOutCubic(seg(t, fw.t0, fw.t1));
            fasteners.guideOpacityByPart[pid] = 1.0;
            fasteners.activePartIds.push(pid);
            fasteners.activeTag = fastenerTag(metrics, fw.pids);
          } else {
            // Brief 0.25s blue lock ring fade-out after seating
            fasteners.guideOpacityByPart[pid] = 1 - seg(t, fw.t1, fw.t1 + 0.25);
          }
        }
      }
      const at = BUILD_CODES.find(([end]) => t < end)[1];
      phaseCode = `${at + 1} · ${metrics.groups[at].label}`;

      layerTagsOpacity = 1 - easeOutCubic(seg(t, 4.10, 4.75));
    } else {
      // 10.40–11.00s: 0.60s clean full-assembly hold
      phaseCode = '완성';
    }

    // Camera choreography across 0–11s:
    // Pull back during explode, subtly zoom in while the module is screwed down (6.2–8.3s), then return cleanly by 10.6s
    const camExplode = easeInOutCubic(seg(t, 2.00, 3.80)) * (1 - easeInOutCubic(seg(t, 8.95, 10.60)));
    const heroBoltK = easeInOutCubic(seg(t, 6.20, 7.10)) * (1 - easeInOutCubic(seg(t, 8.05, 8.85)));
    zoom = lerp(1.0, 0.68, camExplode) + 0.28 * heroBoltK;
    elevationDeg = lerp(35.264, 38.5, heroBoltK);
    azimuthDeg = lerp(-34, -30, heroBoltK);
    targetOffset = [0, 0, lerp(0, 16, camExplode * (1 - heroBoltK * 0.7))];
    if (isCompact) screenShiftY = 0.1 * camExplode; // room for the group names under the model
  }

  // ----------------------------------------------------------------- 11.00–16.00s: X-Ray wireframe & vertical scan
  if (t > 11.0 && t <= 16.0) {
    const enter = easeInOutCubic(seg(t, 11.0, 11.85));
    const exit = easeInOutCubic(seg(t, 15.25, 16.0));
    xray = enter * (1 - exit);
    mono = 1 - enter;
    coreFocus = exit;
    ghostOpacity = lerp(1.0, 0.2, exit);

    azimuthDeg = lerp(-34, -26, enter);
    zoom = 1.0;

    if (t >= 11.65) {
      scanActive = true;
      scanProgress = easeInOutCubic(seg(t, 11.85, 15.25));
      scanOpacity = easeOutCubic(seg(t, 11.65, 12.0)) * (1 - exit);
      const scanTop = Math.min(metrics.bbox.max.z + 1.5, metrics.bbox.min.z + 33.0);
      scanZ = lerp(metrics.bbox.min.z + 6.5, scanTop, scanProgress);
    }
  }

  // ----------------------------------------------------------------- 16.00–20.00s: Core focus + 20% exterior ghost + leaders
  if (t > 16.0 && t <= 20.0) {
    mono = 0;
    xray = 0;
    coreFocus = 1;
    ghostOpacity = 0.2;

    const move = easeInOutCubic(seg(t, 16.0, 17.3));
    azimuthDeg = lerp(-26, -38, move);
    elevationDeg = lerp(35.264, 40.0, move);
    zoom = lerp(1.0, 0.96, move);

    leadersProgress = easeOutCubic(seg(t, 16.6, 18.6));
    leadersOpacity = easeOutCubic(seg(t, 16.5, 17.0)) * (1 - easeOutCubic(seg(t, 19.4, 20.0)));
  }

  // ----------------------------------------------------------------- 20.00–26.00s: Single-switch seat simulation (Key #40)
  if (t > 20.0 && t <= 26.0) {
    const zoomIn = easeInOutQuint(seg(t, 20.0, 21.5));
    const zoomOut = easeInOutQuint(seg(t, 24.3, 26.0));
    const focusK = zoomIn * (1 - zoomOut);

    const keyOffset = [
      metrics.closeupWorldCenter.x - metrics.center.x,
      metrics.closeupWorldCenter.y - metrics.center.y,
      metrics.closeupWorldCenter.z - metrics.center.z,
    ];

    targetOffset = [
      keyOffset[0] * focusK,
      keyOffset[1] * focusK,
      keyOffset[2] * focusK,
    ];

    if (t < 24.3) {
      azimuthDeg = lerp(-38, -26, zoomIn);
      elevationDeg = lerp(40.0, 25.0, zoomIn);
      zoom = lerp(0.96, isCompact ? 3.5 : 4.6, zoomIn);
      mono = 0;
      coreFocus = 1;
      ghostOpacity = 0.2;
    } else {
      azimuthDeg = lerp(-26, -34, zoomOut);
      elevationDeg = lerp(25.0, 35.264, zoomOut);
      zoom = lerp(isCompact ? 3.5 : 4.6, 1.0, zoomOut);
      mono = zoomOut;
      coreFocus = 1 - zoomOut;
      ghostOpacity = lerp(0.2, 1.0, zoomOut);
    }

    closeupActive = t >= 20.5 && t <= 25.0;
    closeupCapOpacity = lerp(0.2, 0.05, easeOutCubic(seg(t, 20.2, 21.0))) * (1 - zoomOut) + zoomOut;

    const liftIn = easeOutCubic(seg(t, 20.0, 20.75));
    const pressDown = easeOutCubic(seg(t, 22.8, 23.75));
    closeupGapMm = 1.8 * liftIn * (1 - pressDown);

    if (t >= 20.75 && t < 23.55) {
      closeupStatus = 'warn';
      closeupBlink = 0.5 + 0.5 * Math.sin((t - 20.75) * Math.PI * 6.5);
    } else if (t >= 23.55 && t <= 25.1) {
      closeupStatus = 'ok';
      closeupBlink = 1;
    }
  }

  // ----------------------------------------------------------------- 26.00–32.00s: BOM 16-card interactive grid
  if (t > 26.0 && t <= 32.0) {
    const enter = easeInOutCubic(seg(t, 26.0, 27.4));
    const exit = easeInOutCubic(seg(t, 31.2, 32.0));
    const k = enter * (1 - exit);

    if (isCompact) {
      screenShiftX = 0;
      screenShiftY = lerp(0, 0.19, k);
      zoom = lerp(1.0, 0.72, k);
    } else {
      screenShiftX = lerp(0, 0.23, k);
      screenShiftY = lerp(0, -0.02, k);
      zoom = lerp(1.0, 0.72, k);
    }
    azimuthDeg = lerp(-34, -30, k);
    elevationDeg = 35.264;

    bomProgress = seg(t, 26.4, 30.0);
    bomOpacity = easeOutCubic(seg(t, 26.3, 26.9)) * (1 - exit);
  }

  // ----------------------------------------------------------------- 32.00–36.00s: Final CAD Report + 6-group legend
  if (t > 32.0) {
    const enter = easeInOutCubic(seg(t, 32.0, 33.1));
    zoom = lerp(1.0, 0.90, enter);
    screenShiftY = lerp(0, isCompact ? 0.16 : 0.10, enter);
    azimuthDeg = -34;
    elevationDeg = 35.264;

    reportOpacity = easeOutCubic(seg(t, 32.15, 32.85));
    reportProgress = easeOutCubic(seg(t, 32.25, 34.8));
  }

  return {
    t,
    mode: 'timeline',
    phaseIndex: phase.index,
    phaseCode,
    camera: { azimuthDeg, elevationDeg, zoom, targetOffset, screenShiftX, screenShiftY },
    groupExplodeZ,
    groupVisibility,
    fasteners,
    materials: {
      mono,
      xray,
      coreFocus,
      ghostOpacity,
      activeFastenerParts: fasteners.activePartIds.length ? new Set(fasteners.activePartIds) : null,
      closeupKeyId: metrics.closeupKeyId,
      closeupCapOpacity,
      closeupSwitchAlert: closeupActive ? (closeupStatus === 'idle' ? null : closeupStatus) : null,
      closeupBlink,
    },
    bbox: { draw: bboxDraw, opacity: bboxOpacity, dimCountUp, layerTagsOpacity },
    scan: { active: scanActive, progress: scanProgress, opacity: scanOpacity, zWorld: scanZ },
    leaders: { progress: leadersProgress, opacity: leadersOpacity },
    closeup: {
      active: closeupActive,
      gapMm: closeupGapMm,
      status: closeupStatus,
      blink: closeupBlink,
      keyId: metrics.closeupKeyId,
    },
    bom: { progress: bomProgress, opacity: bomOpacity },
    report: { progress: reportProgress, opacity: reportOpacity },
  };
}

// Fasteners inserted while one overview group is shown on its own
const GROUP_STAGES = [
  [['inserts'], ['case-screws']],
  [['magnets-plate', 'm2-nut-seam', 'm2-5'], ['m2-nuts-spine', 'm2-plate']],
  [],
  [['m2-nuts-bracket', 'm2-bracket']],
  [['m3-upper']],
  [['magnets-cover']],
  [],
];

/** Split the time after the bodies have landed evenly over the fastener stages. */
function spreadStages(list, bodyEnd) {
  const w = (1 - bodyEnd) / Math.max(1, list.length);
  return list.map((pids, i) => ({ pids, k0: bodyEnd + i * w, k1: bodyEnd + (i + 1) * w }));
}

export function evaluateManualStep(stepNum, elapsedMs, metrics, manualExplodeWeight = 0) {
  const idx = Math.max(0, Math.min(metrics.groups.length - 1, stepNum - 1));
  const totalMs = STEP_DURATION_MS;
  const k = clamp01(elapsedMs / totalMs);
  const step = metrics.groups[idx] || metrics.groups[0];
  const nGroups = metrics.groups.length;
  const groupVisibility = Array.from({ length: nGroups }, (_, i) => i < stepNum);
  const fasteners = makeFastenerState(metrics, 1);

  const list = GROUP_STAGES[idx] || [];
  const bodyEnd = list.length ? 0.4 : 1;
  const bodyK = clamp01(k / bodyEnd);
  runFastenerStages(fasteners, metrics, spreadStages(list, bodyEnd), k);
  if (k >= 0.99 && list.length) fasteners.activeTag = fastenerTag(metrics, list[list.length - 1]);

  const drop = seatDown(bodyK) * 22.0;
  const pulse = Math.sin(bodyK * Math.PI);
  const groupExplodeZ = metrics.groups.map((g, i) => {
    const baseExp = i < stepNum ? g.explodeZ * manualExplodeWeight : 0;
    return baseExp + (i === idx ? drop : 0);
  });

  return {
    t: null,
    mode: 'manual',
    stepNum,
    stepDurationMs: totalMs,
    phaseIndex: stepNum,
    phaseCode: `${stepNum} · ${step.label} (${step.count}개)`,
    camera: {
      azimuthDeg: -34,
      elevationDeg: 35.264,
      zoom: 0.96,
      targetOffset: [0, 0, 0],
      screenShiftX: 0,
      screenShiftY: 0,
    },
    groupExplodeZ,
    groupVisibility,
    fasteners,
    materials: {
      mono: 0.32,
      xray: 0,
      coreFocus: 0.68,
      ghostOpacity: 1.0,
      highlightGroup: step.code,
      highlightPulse: pulse,
      activeFastenerParts: fasteners.activePartIds.length ? new Set(fasteners.activePartIds) : null,
      closeupKeyId: null,
      closeupCapOpacity: 1,
      closeupSwitchAlert: null,
      closeupBlink: 0,
    },
    bbox: { draw: 0, opacity: 0, dimCountUp: 0, layerTagsOpacity: manualExplodeWeight > 0.25 ? manualExplodeWeight : 0 },
    scan: { active: false, progress: 0, opacity: 0, zWorld: 0 },
    leaders: { progress: 0, opacity: 0 },
    closeup: { active: false, gapMm: 0, status: 'idle', blink: 0, keyId: metrics.closeupKeyId },
    bom: { progress: 0, opacity: 0 },
    report: { progress: 0, opacity: 0 },
  };
}

/**
 * One work step of the guide (guide_v5.json): only the parts on the bench or in the case at that point are shown, the
 * parts handled in the step move into place and are tinted. `view` is resolved by the controller (fit to the parts).
 */
export function evaluateWorkStep(step, elapsedMs, metrics, camera, explodeWeight = 0) {
  const k = clamp01(elapsedMs / STEP_DURATION_MS);
  const highlight = new Set(step.highlight);
  const staged = step.stages;
  const travel = new Set(step.travel);
  const bodyEnd = staged.length ? (travel.size ? 0.45 : 0.05) : 1;
  const drop = seatDown(clamp01(k / bodyEnd)) * (step.from_below ? -26 : 26);
  const fasteners = makeFastenerState(metrics, 1);
  runFastenerStages(fasteners, metrics, spreadStages(staged, bodyEnd), k, 0);

  const partOffsets = new Map();
  for (const pid of step.visible) {
    const z = (step.lift[pid] || 0) + (travel.has(pid) ? drop : 0);
    if (z) partOffsets.set(pid, z);
  }
  // labels may sit on hardware that is not shown, such as the insert hole of a bare mount
  for (const [pid, z] of Object.entries(step.lift)) if (!partOffsets.has(pid)) partOffsets.set(pid, z);
  return {
    t: null,
    mode: 'work',
    phaseIndex: 0,
    phaseCode: '',
    camera,
    groupExplodeZ: metrics.groups.map((g) => g.explodeZ * explodeWeight),
    groupVisibility: metrics.groups.map(() => true),
    partVisible: new Set(step.visible),
    partOffsets,
    labels: step.labels,
    fasteners,
    materials: {
      mono: 0.5,
      xray: 0,
      coreFocus: 0.5,
      ghostOpacity: 1.0,
      stepParts: highlight.size ? highlight : null,
      fadeParts: step.fade?.length ? new Set(step.fade) : null,
      activeFastenerParts: null,
      closeupKeyId: null,
      closeupCapOpacity: 1,
      closeupSwitchAlert: null,
      closeupBlink: 0,
    },
    bbox: { draw: 0, opacity: 0, dimCountUp: 0, layerTagsOpacity: 0 },
    scan: { active: false, progress: 0, opacity: 0, zWorld: 0 },
    leaders: { progress: 0, opacity: 0 },
    closeup: { active: false, gapMm: 0, status: 'idle', blink: 0, keyId: metrics.closeupKeyId },
    bom: { progress: 0, opacity: 0 },
    report: { progress: 0, opacity: 0 },
  };
}
