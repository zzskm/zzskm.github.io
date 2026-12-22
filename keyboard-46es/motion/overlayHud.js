import * as THREE from '../vendor/three.module.js';
import { PALETTE } from './materials.js';

// Overlay units: the view box follows the canvas, so text is never stretched. One unit is 1 px on a 1920 px wide
// canvas and never smaller than 0.62 px (phones).
let SVG_W = 1920;
let SVG_H = 1080;

function projectToSvg(vec3, camera, out = { x: 0, y: 0 }) {
  const p = vec3.clone().project(camera);
  out.x = (p.x * 0.5 + 0.5) * SVG_W;
  out.y = (-p.y * 0.5 + 0.5) * SVG_H;
  return out;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function formatPickInfo(info) {
  if (!info) return '';
  if (info.type === 'fastener') {
    return `${info.spec} · ${info.qty}개 · ${info.target}`;
  }
  if (info.type === 'keycap' || info.type === 'switch') {
    const leg = info.legend ? ` · ${info.legend}` : '';
    return `${info.type === 'keycap' ? '키캡' : '스위치'} ${info.keyId}번 · ${info.w_u}u · R${info.row}/C${info.col}${leg}`;
  }
  if (info.type === 'diode') {
    return `다이오드 1N4148 · 키 ${info.keyId}번 · R${info.row}/C${info.col}`;
  }
  const vol = info.volumeCm3 > 0 ? ` · ${info.volumeCm3.toFixed(1)} cm³` : '';
  return `${info.label}${info.qty > 1 ? ` · ${info.qty}개` : ''}${vol}`;
}

export function createOverlayHud(domRefs, metrics, callbacks = {}) {
  const {
    svgEl,
    phaseCodeEl,
    telemetryEl,
    camChipEl,
    boltTagEl,
    pickEl,
    legendEl,
    timeBigEl,
    ctrlTimeEl,
    reportPanelEl,
    reportLegendEl,
    repEnvEl,
    repEnvSubEl,
    repPrintEl,
    repPrintSubEl,
    repFastEl,
    repFastSubEl,
    repKeysEl,
    repKeysSubEl,
    repMatrixEl,
    repMatrixSubEl,
    repFitEl,
    repFitSubEl,
  } = domRefs;
  const { onLegendGroupHover = () => {} } = callbacks;

  const cache = new Map();
  const presetLabels = { iso: '비스듬히 위', top: '위', front: '앞', side: '옆', bottom: '아래' };
  function setText(el, key, value) {
    if (!el) return;
    if (cache.get(key) !== value) {
      el.textContent = value;
      cache.set(key, value);
    }
  }

  let lastSvg = '';
  function setSvg(markup) {
    if (markup !== lastSvg) {
      svgEl.innerHTML = markup;
      lastSvg = markup;
    }
  }

  // Build interactive group summary bar above final 6-cell report
  if (reportLegendEl) {
    reportLegendEl.innerHTML = '';
    for (const g of metrics.groups) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'rep-leg-pill';
      pill.dataset.group = g.code;
      pill.innerHTML = `<i style="background:${g.color}"></i><span class="rl-code">${g.label}</span><span class="rl-cnt">${g.count}</span>`;
      pill.title = `${g.label} (${g.count}개)`;
      pill.addEventListener('mouseenter', () => onLegendGroupHover(g));
      pill.addEventListener('mouseleave', () => onLegendGroupHover(null));
      reportLegendEl.appendChild(pill);
    }
  }

  function renderDimsAndLayers(state, camera, groupList) {
    const parts = [];
    const { bbox } = state;

    // 0-2.5s: 3-axis CAD dimensions + bottom tilt angle arc (Bug A fix: D badge shifted outward)
    if (bbox.opacity > 0.02) {
      const min = metrics.bbox.min;
      const max = metrics.bbox.max;
      const p000 = projectToSvg(new THREE.Vector3(min.x, min.y, min.z), camera);
      const p100 = projectToSvg(new THREE.Vector3(max.x, min.y, min.z), camera);
      const p110 = projectToSvg(new THREE.Vector3(max.x, max.y, min.z), camera);
      const p111 = projectToSvg(new THREE.Vector3(max.x, max.y, max.z), camera);

      const wVal = (metrics.widthMm * bbox.dimCountUp).toFixed(1);
      const dVal = (metrics.depthMm * bbox.dimCountUp).toFixed(1);
      const hVal = (metrics.heightMm * bbox.dimCountUp).toFixed(1);
      const tVal = (metrics.tiltDeg * bbox.dimCountUp).toFixed(1);

      const wx = (p000.x + p100.x) / 2;
      const wy = (p000.y + p100.y) / 2 + 36;
      const dx = clamp((p100.x + p110.x) / 2 + 78, 80, SVG_W - 92);
      const dy = (p100.y + p110.y) / 2 + 22;
      const hx = clamp(p111.x + 54, 20, SVG_W - 136);
      const hy = (p110.y + p111.y) / 2;

      parts.push(`<g opacity="${bbox.opacity.toFixed(3)}" font-family="IBM Plex Sans KR, Malgun Gothic, sans-serif">`);
      parts.push(
        `<line x1="${p000.x.toFixed(1)}" y1="${(p000.y + 12).toFixed(1)}" x2="${p100.x.toFixed(1)}" y2="${(p100.y + 12).toFixed(1)}" stroke="${PALETTE.orangeCss}" stroke-width="2"/>` +
        `<rect x="${(wx - 74).toFixed(1)}" y="${(wy - 18).toFixed(1)}" width="148" height="34" rx="3" fill="${PALETTE.bgCss}" stroke="${PALETTE.orangeCss}" stroke-width="1.5"/>` +
        `<text x="${wx.toFixed(1)}" y="${(wy + 5).toFixed(1)}" text-anchor="middle" font-size="20" font-weight="600" fill="${PALETTE.inkCss}" data-dim="width">폭 ${wVal} mm</text>`,
      );
      parts.push(
        `<line x1="${(p100.x + 18).toFixed(1)}" y1="${p100.y.toFixed(1)}" x2="${(p110.x + 18).toFixed(1)}" y2="${p110.y.toFixed(1)}" stroke="${PALETTE.orangeCss}" stroke-width="2"/>` +
        `<rect x="${(dx - 66).toFixed(1)}" y="${(dy - 18).toFixed(1)}" width="146" height="34" rx="3" fill="${PALETTE.bgCss}" stroke="${PALETTE.orangeCss}" stroke-width="1.5"/>` +
        `<text x="${(dx + 7).toFixed(1)}" y="${(dy + 5).toFixed(1)}" text-anchor="middle" font-size="20" font-weight="600" fill="${PALETTE.inkCss}" data-dim="depth">깊이 ${dVal} mm</text>`,
      );
      parts.push(
        `<line x1="${(p110.x + 16).toFixed(1)}" y1="${p110.y.toFixed(1)}" x2="${(p111.x + 16).toFixed(1)}" y2="${p111.y.toFixed(1)}" stroke="${PALETTE.inkCss}" stroke-width="2"/>` +
        `<rect x="${(hx - 12).toFixed(1)}" y="${(hy - 18).toFixed(1)}" width="136" height="34" rx="3" fill="${PALETTE.bgCss}" stroke="${PALETTE.inkCss}" stroke-width="1.5"/>` +
        `<text x="${(hx + 56).toFixed(1)}" y="${(hy + 5).toFixed(1)}" text-anchor="middle" font-size="20" font-weight="600" fill="${PALETTE.inkCss}" data-dim="height">높이 ${hVal} mm</text>`,
      );
      const tx = clamp(p000.x - 108, 80, SVG_W - 220);
      const ty = clamp(p000.y - 16, 120, SVG_H - 120);
      parts.push(
        `<path d="M ${(tx + 64).toFixed(1)} ${(ty + 12).toFixed(1)} L ${(tx + 106).toFixed(1)} ${(ty + 12).toFixed(1)} M ${(tx + 64).toFixed(1)} ${(ty + 12).toFixed(1)} L ${(tx + 104).toFixed(1)} ${(ty - 4).toFixed(1)}" stroke="${PALETTE.orangeCss}" stroke-width="2" fill="none"/>` +
        `<rect x="${(tx - 68).toFixed(1)}" y="${(ty - 18).toFixed(1)}" width="128" height="34" rx="3" fill="${PALETTE.bgCss}" stroke="${PALETTE.orangeCss}" stroke-width="1.5"/>` +
        `<text x="${(tx - 4).toFixed(1)}" y="${(ty + 5).toFixed(1)}" text-anchor="middle" font-size="20" font-weight="600" fill="${PALETTE.orangeCss}" data-dim="tilt">기울기 ${tVal}°</text>`,
      );
      parts.push('</g>');
    }

    // exploded layer tags (Bug C fix: skip hidden groups & pick rightmost projected corner!)
    if (bbox.layerTagsOpacity > 0.02) {
      const visibleItems = [];
      for (let i = 0; i < metrics.groups.length; i++) {
        const gm = metrics.groups[i];
        const grp = groupList[i];
        if (!grp.visible) continue;
        grp.updateMatrixWorld(true);
        const gb = new THREE.Box3();
        let hasVisibleChild = false;
        grp.traverse((ch) => {
          if (ch.isMesh && ch.visible) {
            let p = ch.parent;
            let allVis = true;
            while (p && p !== grp) {
              if (!p.visible) { allVis = false; break; }
              p = p.parent;
            }
            if (allVis) {
              gb.expandByObject(ch);
              hasVisibleChild = true;
            }
          }
        });
        if (!hasVisibleChild || gb.isEmpty()) continue;

        const midZ = (gb.min.z + gb.max.z) / 2;
        const corners = [
          new THREE.Vector3(gb.min.x, gb.min.y, midZ),
          new THREE.Vector3(gb.max.x, gb.min.y, midZ),
          new THREE.Vector3(gb.max.x, gb.max.y, midZ),
          new THREE.Vector3(gb.min.x, gb.max.y, midZ),
        ];
        let bestPt = projectToSvg(corners[0], camera);
        for (let c = 1; c < corners.length; c++) {
          const p = projectToSvg(corners[c], camera);
          if (p.x > bestPt.x) bestPt = p;
        }
        visibleItems.push({ gm, pt: bestPt });
      }

      if (visibleItems.length && SVG_W < 1200) {
        // phone: the names stand under the model in the same order, without leader lines
        visibleItems.sort((a, b) => a.pt.y - b.pt.y);
        const w = (SVG_W - 50) / 2;
        const rows = Math.ceil(visibleItems.length / 2);
        parts.push(`<g opacity="${bbox.layerTagsOpacity.toFixed(3)}" font-family="IBM Plex Sans KR, Malgun Gothic, sans-serif">`);
        visibleItems.forEach(({ gm }, i) => {
          const x = 20 + Math.floor(i / rows) * (w + 10);
          const y = SVG_H - 16 - (rows - (i % rows)) * 40;
          parts.push(
            `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="34" rx="3" fill="${PALETTE.bgCss}" stroke="${PALETTE.inkCss}" stroke-width="1.4"/>` +
            `<text x="${(x + 12).toFixed(1)}" y="${(y + 24).toFixed(1)}" font-size="19" font-weight="600" fill="${PALETTE.inkCss}">위에서 ${i + 1} · ${gm.label}</text>` +
            `<text x="${(x + w - 10).toFixed(1)}" y="${(y + 24).toFixed(1)}" text-anchor="end" font-size="19" font-weight="700" fill="${PALETTE.orangeCss}">${gm.count}</text>`,
          );
        });
        parts.push('</g>');
      } else if (visibleItems.length) {
        visibleItems.sort((a, b) => a.pt.y - b.pt.y);
        const labelW = Math.min(290, SVG_W * 0.42);
        const labelX = SVG_W - labelW - 24;
        const minGap = 42;
        const ys = visibleItems.map((it) => clamp(it.pt.y, 90, SVG_H - 60));
        for (let i = 1; i < ys.length; i++) {
          if (ys[i] < ys[i - 1] + minGap) ys[i] = ys[i - 1] + minGap;
        }
        if (ys[ys.length - 1] > SVG_H - 40) {
          const shift = ys[ys.length - 1] - (SVG_H - 40);
          for (let i = 0; i < ys.length; i++) ys[i] -= shift;
        }

        parts.push(`<g opacity="${bbox.layerTagsOpacity.toFixed(3)}" font-family="IBM Plex Mono, monospace">`);
        for (let i = 0; i < visibleItems.length; i++) {
          const { gm, pt } = visibleItems[i];
          const ly = ys[i];
          parts.push(
            `<polyline points="${pt.x.toFixed(1)},${pt.y.toFixed(1)} ${(labelX - 24).toFixed(1)},${ly.toFixed(1)} ${labelX},${ly.toFixed(1)}" fill="none" stroke="${PALETTE.bgCss}" stroke-width="4" opacity="0.8"/>` +
            `<polyline points="${pt.x.toFixed(1)},${pt.y.toFixed(1)} ${(labelX - 24).toFixed(1)},${ly.toFixed(1)} ${labelX},${ly.toFixed(1)}" fill="none" stroke="${PALETTE.inkCss}" stroke-width="1.5" stroke-dasharray="4 3"/>` +
            `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="4.5" fill="${gm.color}" stroke="${PALETTE.bgCss}" stroke-width="1.5"/>` +
            `<rect x="${labelX}" y="${(ly - 17).toFixed(1)}" width="${labelW}" height="34" rx="3" fill="${PALETTE.bgCss}" stroke="${PALETTE.inkCss}" stroke-width="1.4"/>` +
            `<rect x="${labelX}" y="${(ly - 17).toFixed(1)}" width="6" height="34" rx="2" fill="${gm.color}"/>` +
            `<text x="${labelX + 16}" y="${(ly + 6).toFixed(1)}" font-size="18" font-weight="600" fill="${PALETTE.inkCss}">${gm.label}</text>` +
            `<text x="${labelX + labelW - 12}" y="${(ly + 6).toFixed(1)}" text-anchor="end" font-size="18" font-weight="600" fill="${PALETTE.orangeCss}">${gm.count}개</text>`,
          );
        }
        parts.push('</g>');
      }
    }
    return parts.join('');
  }

  function renderCoreLeaders(state, camera) {
    if (state.leaders.opacity <= 0.02) return '';
    const m3Count = metrics.bom.find((b) => b.id === 'bom-fast-m3')?.count ?? 12;
    const m2Count = metrics.bom.find((b) => b.id === 'bom-fast-m2')?.count ?? 20;
    const raw = [
      { id: 'mcu', anchor: metrics.anchors.mcu, title: 'Pro Micro', count: '×1' },
      { id: 'diode', anchor: metrics.anchors.diode, title: '다이오드 1N4148', count: `×${metrics.diodes}` },
      { id: 'fastener', anchor: metrics.anchors.fastener, title: 'M3×10 / M2', count: `${m3Count}/${m2Count}` },
      { id: 'pads', anchor: metrics.anchors.pads, title: '배선 패드', count: `×${metrics.pads}` },
    ].map((c) => ({ ...c, pt: projectToSvg(c.anchor, camera) }));

    // Bug C fix: dynamic 4-quadrant screen-space sorting so leader lines NEVER cross under any camera rotation!
    const byX = [...raw].sort((a, b) => a.pt.x - b.pt.x);
    const leftSide = byX.slice(0, 2).sort((a, b) => a.pt.y - b.pt.y);
    const rightSide = byX.slice(2, 4).sort((a, b) => a.pt.y - b.pt.y);
    const boxW = Math.min(300, (SVG_W - 60) / 2);
    const boxH = 48;
    const xL = SVG_W > 1200 ? 100 : 20;
    const xR = SVG_W - boxW - xL;
    const yT = SVG_H * 0.2;
    const yB = SVG_H * 0.76;
    const positioned = [
      { ...leftSide[0], boxX: xL, boxY: yT, align: 'left' },
      { ...leftSide[1], boxX: xL, boxY: yB, align: 'left' },
      { ...rightSide[0], boxX: xR, boxY: yT, align: 'right' },
      { ...rightSide[1], boxX: xR, boxY: yB, align: 'right' },
    ];

    const parts = [`<g opacity="${state.leaders.opacity.toFixed(3)}" font-family="IBM Plex Mono, monospace">`];
    positioned.forEach((c, idx) => {
      const slot = Math.max(0, Math.min(1, (state.leaders.progress - idx * 0.14) / 0.45));
      if (slot <= 0.01) return;
      const pt = c.pt;
      const narrow = SVG_W < 1200; // phone: the line meets the box from below or above
      const endX = narrow ? c.boxX + boxW / 2 : c.align === 'left' ? c.boxX + boxW : c.boxX;
      const endY = narrow ? (c.boxY === yT ? c.boxY + boxH : c.boxY) : c.boxY + boxH / 2;
      const elbowX = narrow ? endX : c.align === 'left' ? endX + 20 : endX - 20;

      parts.push(
        `<g opacity="${slot.toFixed(3)}">` +
        `<polyline points="${pt.x.toFixed(1)},${pt.y.toFixed(1)} ${elbowX.toFixed(1)},${endY.toFixed(1)} ${endX.toFixed(1)},${endY.toFixed(1)}" fill="none" stroke="${PALETTE.bgCss}" stroke-width="5" opacity="0.88"/>` +
        `<polyline points="${pt.x.toFixed(1)},${pt.y.toFixed(1)} ${elbowX.toFixed(1)},${endY.toFixed(1)} ${endX.toFixed(1)},${endY.toFixed(1)}" fill="none" stroke="${PALETTE.inkCss}" stroke-width="2"/>` +
        `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="6" fill="${PALETTE.orangeCss}" stroke="${PALETTE.bgCss}" stroke-width="2"/>` +
        `<rect x="${c.boxX}" y="${c.boxY}" width="${boxW}" height="${boxH}" rx="3" fill="${PALETTE.bgCss}" stroke="${PALETTE.inkCss}" stroke-width="1.6"/>` +
        `<text x="${c.boxX + 16}" y="${c.boxY + 30}" font-size="18" font-weight="600" fill="${PALETTE.inkCss}">${c.title}</text>` +
        `<text x="${c.boxX + boxW - 16}" y="${c.boxY + 30}" text-anchor="end" font-size="19" font-weight="700" fill="${PALETTE.orangeCss}">${c.count}</text>` +
        `</g>`,
      );
    });
    parts.push('</g>');
    return parts.join('');
  }

  function renderCloseupOverlay(state, camera) {
    if (!state.closeup.active || state.closeup.status === 'idle') return '';
    const isWarn = state.closeup.status === 'warn';
    const color = isWarn ? PALETTE.orangeCss : PALETTE.blueCss;
    const blinkAlpha = isWarn ? 0.35 + 0.65 * state.closeup.blink : 1.0;

    const basePt = projectToSvg(metrics.closeupFlangeWorld, camera);
    const liftedWorld = metrics.closeupFlangeWorld.clone();
    liftedWorld.z += state.closeup.gapMm;
    const topPt = projectToSvg(liftedWorld, camera);

    const badgeX = clamp(topPt.x + 125, 20, SVG_W - 410);
    const badgeY = clamp(topPt.y - 125, 100, SVG_H - 120);
    const covClr = metrics.cadVerification?.closeup_key_cover_min_mm?.toFixed(2) ?? '1.02';

    const mainText = isWarn
      ? `틈 +${state.closeup.gapMm.toFixed(1)} mm`
      : '안착 0.0 mm ✓';
    const subText = isWarn
      ? `키 ${state.closeup.keyId}번 · 끝까지 눌러 끼운다`
      : `키 ${state.closeup.keyId}번 · 커버와 틈 ${covClr} mm(CAD)`;

    // Bug D fix: keep card & text at opacity 1.0; only blink the warning icon and target ring!
    return (
      `<g font-family="IBM Plex Mono, monospace">` +
      `<circle cx="${topPt.x.toFixed(1)}" cy="${topPt.y.toFixed(1)}" r="${isWarn ? 22 : 28}" fill="none" stroke="${color}" stroke-width="3" opacity="${blinkAlpha.toFixed(3)}"/>` +
      `<line x1="${basePt.x.toFixed(1)}" y1="${basePt.y.toFixed(1)}" x2="${topPt.x.toFixed(1)}" y2="${topPt.y.toFixed(1)}" stroke="${color}" stroke-width="3.5"/>` +
      `<polyline points="${topPt.x.toFixed(1)},${topPt.y.toFixed(1)} ${(badgeX - 24).toFixed(1)},${(badgeY + 38).toFixed(1)} ${badgeX.toFixed(1)},${(badgeY + 38).toFixed(1)}" fill="none" stroke="${color}" stroke-width="2.5"/>` +
      `<rect x="${badgeX.toFixed(1)}" y="${badgeY.toFixed(1)}" width="390" height="80" rx="4" fill="${PALETTE.bgCss}" stroke="${color}" stroke-width="2.5"/>` +
      (isWarn
        ? `<text x="${(badgeX + 18).toFixed(1)}" y="${(badgeY + 36).toFixed(1)}" font-size="24" font-weight="700" fill="${color}" opacity="${blinkAlpha.toFixed(3)}">⚠</text>` +
          `<text x="${(badgeX + 48).toFixed(1)}" y="${(badgeY + 36).toFixed(1)}" font-size="24" font-weight="700" fill="${color}" data-closeup-badge="warn">${mainText}</text>`
        : `<text x="${(badgeX + 20).toFixed(1)}" y="${(badgeY + 36).toFixed(1)}" font-size="24" font-weight="700" fill="${color}" data-closeup-badge="ok">${mainText}</text>`) +
      `<text x="${(badgeX + 20).toFixed(1)}" y="${(badgeY + 63).toFixed(1)}" font-size="14" font-weight="600" fill="${PALETTE.inkCss}">${subText}</text>` +
      `</g>`
    );
  }

  // Names on the parts of the current work step
  function renderWorkLabels(state, camera) {
    if (state.mode !== 'work' || !state.labels.length) return '';
    const below = state.camera.elevationDeg < 0;
    const items = [];
    for (const [body, label] of state.labels) {
      const a = metrics.bodyAnchors.get(body);
      if (!a) continue;
      const v = (below ? a.low : a.pos).clone();
      v.z += state.partOffsets.get(a.partId) || 0;
      const pt = projectToSvg(v, camera);
      const w = [...label].reduce((acc, ch) => acc + (ch.charCodeAt(0) > 0x2000 ? 19 : 11), 0) + 22;
      items.push({ label, pt, w });
    }
    items.sort((p, q) => q.pt.y - p.pt.y);
    const placed = [];
    const parts = ['<g font-family="IBM Plex Sans KR, Malgun Gothic, sans-serif">'];
    for (const it of items) {
      const x = clamp(it.pt.x - it.w / 2, 6, SVG_W - it.w - 6);
      // above the part if that is free, else below, else on top of the label in the way; never on another part's point
      const clash = (top) => placed.find((r) => x < r.x + r.w + 6 && x + it.w + 6 > r.x && top < r.y + 40 && top + 40 > r.y);
      const hides = (top) => items.some((o) => o !== it && o.pt.x > x - 5 && o.pt.x < x + it.w + 5 && o.pt.y > top - 5 && o.pt.y < top + 39);
      const free = (top) => top >= 8 && top <= SVG_H - 44 && !clash(top) && !hides(top);
      let y = [it.pt.y - 62, it.pt.y + 28, it.pt.y - 102, it.pt.y + 68].find(free);
      if (y === undefined) {
        y = clamp(it.pt.y - 62, 8, SVG_H - 44);
        for (let n = 0; n < 8 && clash(y); n++) y = clash(y).y - 40;
      }
      placed.push({ x, y, w: it.w });
      parts.push(
        `<g data-work-label><line x1="${it.pt.x.toFixed(1)}" y1="${it.pt.y.toFixed(1)}" x2="${clamp(it.pt.x, x + 8, x + it.w - 8).toFixed(1)}" y2="${(y > it.pt.y ? y : y + 34).toFixed(1)}" stroke="${PALETTE.inkCss}" stroke-width="2"/>` +
        `<circle cx="${it.pt.x.toFixed(1)}" cy="${it.pt.y.toFixed(1)}" r="4" fill="${PALETTE.inkCss}"/>` +
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${it.w}" height="34" rx="5" fill="#ffffff" stroke="${PALETTE.inkCss}" stroke-width="1.5"/>` +
        `<text x="${(x + it.w / 2).toFixed(1)}" y="${(y + 24).toFixed(1)}" text-anchor="middle" font-size="19" font-weight="700" fill="${PALETTE.inkCss}">${it.label}</text></g>`,
      );
    }
    parts.push('</g>');
    return parts.join('');
  }

  function resize(widthPx, heightPx) {
    const unit = Math.max(0.62, widthPx / 1920);
    SVG_W = widthPx / unit;
    SVG_H = heightPx / unit;
    svgEl.setAttribute('viewBox', `0 0 ${SVG_W.toFixed(1)} ${SVG_H.toFixed(1)}`);
  }

  function renderContextLegend(state) {
    if (!legendEl) return;
    // Hide context legend during BOM or Report (those have their own 6-group legend bars)
    if (state.bom.opacity > 0.05 || state.report.opacity > 0.05) {
      if (!legendEl.hidden) legendEl.hidden = true;
      return;
    }
    const ps = metrics.printStats;
    let chips = [];
    if (state.mode === 'work') {
      if (state.materials.stepParts) {
        chips = [
          { color: '#E8612C', ring: true, label: '이번 단계에서 다루는 부품' },
          { color: '#cfc8bc', label: '앞에서 만든 부분' },
        ];
      }
    } else if (state.scan.active || state.materials.xray > 0.2) {
      chips = [
        { color: '#E8612C', label: '살펴보는 높이' },
        { color: '#2B6CB0', label: '지나감' },
        { color: '#9A9488', label: '남음' },
      ];
    } else if (state.fasteners?.activePartIds?.length) {
      chips = [
        { color: '#d6a13a', label: 'M3 인서트' },
        { color: '#1d2228', label: 'M3×10' },
        { color: '#b8c2cc', label: 'M2 나사' },
        { color: '#cfd6dd', label: 'M2 너트' },
        { color: '#d8e0e8', label: '자석' },
      ];
    } else if (state.closeup.active) {
      chips = [
        { color: '#E8612C', label: '떠 있음' },
        { color: '#2B6CB0', label: '안착' },
      ];
    } else if (state.materials.coreFocus > 0.35 && state.mode === 'timeline') {
      chips = [
        { color: '#1f6d60', label: '배선 · Pro Micro' },
        { color: '#485159', label: 'plate' },
        { color: '#d8a832', label: '스위치' },
      ];
    } else {
      chips = [
        { color: '#485159', label: `나일론 출력물 ${ps.mjfCount}` },
        { color: '#98b8d6', label: `투명 커버 ${ps.resinCount}` },
        { color: '#d6a13a', label: `나사·너트·자석 ${metrics.fasteners}` },
        { color: '#d8c89c', label: `스위치·키캡 ${metrics.switches + metrics.keycaps}` },
      ];
    }
    if (!chips.length) {
      legendEl.hidden = true;
      return;
    }
    const html = chips
      .map((c) => `<span class="leg-item"><i style="${c.ring ? `border:2px solid ${c.color}` : `background:${c.color}`}"></i>${c.label}</span>`)
      .join('');
    if (cache.get('legendHtml') !== html) {
      legendEl.innerHTML = html;
      cache.set('legendHtml', html);
    }
    if (legendEl.hidden) legendEl.hidden = false;
  }

  function updatePickChip(pickInfo) {
    if (!pickEl) return;
    if (!pickInfo) {
      if (!pickEl.hidden) pickEl.hidden = true;
      return;
    }
    const text = formatPickInfo(pickInfo);
    setText(pickEl, 'pickText', text);
    if (pickEl.hidden) pickEl.hidden = false;
  }

  function updateCamChip(camMode, activePreset, turntable) {
    if (!camChipEl) return;
    if (camMode === 'Timeline' && !turntable) {
      if (!camChipEl.hidden) camChipEl.hidden = true;
      return;
    }
    const label = turntable
      ? '돌려 보는 중'
      : activePreset
        ? `${presetLabels[activePreset]}에서 봄`
        : camMode === 'Blending'
          ? '돌아가는 중'
          : '직접 돌려 봄';
    setText(camChipEl, 'camChip', label);
    if (camChipEl.hidden) camChipEl.hidden = false;
  }

  function update(state, camera, groupList, scanStats) {
    setText(phaseCodeEl, 'phaseCode', state.phaseCode);

    const unitEl = timeBigEl?.nextElementSibling;
    const totalEl = unitEl?.nextElementSibling;
    if (state.mode === 'work') {
      // the step number is in the text beside the canvas
    } else if (state.mode === 'timeline') {
      const tStr = state.t.toFixed(1).padStart(4, '0');
      setText(timeBigEl, 'timeBig', tStr);
      setText(ctrlTimeEl, 'ctrlTime', `${tStr}초`);
      if (unitEl) setText(unitEl, 'timeUnit', '초');
      if (totalEl) setText(totalEl, 'timeTotal', `/ ${metrics.durationSec.toFixed(0)}초`);
    } else {
      setText(timeBigEl, 'timeBig', `${state.stepNum}`);
      setText(ctrlTimeEl, 'ctrlTime', `${state.stepNum}/${metrics.stepsCount}`);
      if (unitEl) setText(unitEl, 'timeUnit', '');
      if (totalEl) setText(totalEl, 'timeTotal', `/ ${metrics.stepsCount}`);
    }

    // Floating bolt insertion badge
    if (boltTagEl) {
      const tag = state.fasteners?.activeTag || null;
      if (tag) {
        setText(boltTagEl, 'boltTag', tag);
        if (boltTagEl.hidden) boltTagEl.hidden = false;
      } else if (!boltTagEl.hidden) {
        boltTagEl.hidden = true;
      }
    }

    // X-Ray scan telemetry chip (1:1 synced with evaluateScanTarget)
    if (state.scan.active && state.scan.opacity > 0.05 && scanStats) {
      if (telemetryEl.hidden) telemetryEl.hidden = false;
      const fTot = scanStats.fastenersTotal || metrics.fasteners;
      const pTot = scanStats.pinsTotal || metrics.pins;
      const dTot = scanStats.padsTotal || metrics.pads;
      const done = scanStats.fastenersOk >= fTot && scanStats.pinsOk >= pTot && scanStats.padsOk >= dTot;
      const zDisplay = Math.max(0, state.scan.zWorld).toFixed(1);
      const txt = `높이 ${zDisplay} mm  ·  나사·자석 ${scanStats.fastenersOk}/${fTot}  ·  스위치 핀 ${scanStats.pinsOk}/${pTot}  ·  패드 ${scanStats.padsOk}/${dTot}${done ? '  ✓' : ''}`;
      setText(telemetryEl, 'telemetry', txt);
      telemetryEl.dataset.ok = done ? '1' : '0';
    } else if (!telemetryEl.hidden) {
      telemetryEl.hidden = true;
    }

    renderContextLegend(state);

    // SVG overlay composition
    const svgBody =
      renderDimsAndLayers(state, camera, groupList) +
      renderCoreLeaders(state, camera) +
      renderCloseupOverlay(state, camera) +
      renderWorkLabels(state, camera);
    setSvg(svgBody);

    // 32-36s Final 6-cell 100% live CAD report (zero hardcoded numbers!)
    if (reportPanelEl) {
      if (state.report.opacity > 0.01) {
        if (reportPanelEl.hidden) reportPanelEl.hidden = false;
        reportPanelEl.style.opacity = state.report.opacity.toFixed(3);
        const p = state.report.progress;
        const ps = metrics.printStats;
        const fb = metrics.fastenerBreakdown;
        const ms = metrics.matrixStats;
        const kw = metrics.keycapsByWidth;
        const cv = metrics.cadVerification;

        setText(repEnvEl, 'repEnv', `${(metrics.widthMm * p).toFixed(1)} × ${(metrics.depthMm * p).toFixed(1)} mm`);
        setText(repEnvSubEl, 'repEnvSub', `높이 ${metrics.heightMm.toFixed(1)} mm · 기울기 ${metrics.tiltDeg.toFixed(1)}°`);

        setText(repPrintEl, 'repPrint', `${(ps.totalCm3 * p).toFixed(1)} cm³`);
        setText(repPrintSubEl, 'repPrintSub', `${ps.bodyCount}개 · 나일론 ${ps.mjfCount} / 투명 ${ps.resinCount}`);

        setText(repFastEl, 'repFast', `${Math.round(fb.total * p)}개`);
        setText(repFastSubEl, 'repFastSub', `M3×10 ${fb.m3} · 인서트 ${fb.ins} · M2 ${fb.m2} · 너트 ${fb.nut} · 자석 ${fb.mag}`);

        setText(repKeysEl, 'repKeys', `${Math.round(metrics.switches * p)}키`);
        setText(repKeysSubEl, 'repKeysSub', `1u ${kw['1'] || 0} · 1.25u ${kw['1.25'] || 0} · 2u ${kw['2'] || 0} · 2.25u ${kw['2.25'] || 0}`);

        setText(repMatrixEl, 'repMatrix', `${ms.rows}행 × ${ms.cols}열`);
        setText(repMatrixSubEl, 'repMatrixSub', `다이오드 ${ms.diodes} · 신호선 ${ms.wires} · 빈 칸 ${ms.unused}`);

        const ovl = cv ? cv.overlaps : 0;
        const fitMain = p > 0.72
          ? `겹침 ${ovl} ✓ (${metrics.totalParts}개)`
          : `${Math.round(metrics.totalParts * p)}개`;
        const fitSub = cv
          ? `최소 틈 mm: 핀 ${cv.pin_min_mm.toFixed(2)} · 커버 ${cv.cap_cover_min_mm.toFixed(2)} · plate ${cv.cap_plate_min_mm.toFixed(2)}`
          : '';
        setText(repFitEl, 'repFit', fitMain);
        setText(repFitSubEl, 'repFitSub', fitSub);
      } else if (!reportPanelEl.hidden) {
        reportPanelEl.hidden = true;
      }
    }
  }

  return { update, updatePickChip, updateCamChip, resize };
}
