import * as THREE from '../vendor/three.module.js';
import { buildEdges, createEdgesOverlay, PALETTE } from './materials.js';
import { sceneColorFor } from './studio.js';
import { splitTriangles } from './surface.js';

function clipGeometryToBox(geometry, boxMin, boxMax, pad = 0.6) {
  const inside = (v, i) => v >= boxMin[i] - pad && v <= boxMax[i] + pad;
  const [kept] = splitTriangles(geometry, 1, (x, y, z) => (inside(x, 0) && inside(y, 1) && inside(z, 2) ? 0 : -1));
  return kept.attributes.position.count ? kept : geometry.clone();
}

function cloneSampleForThumbnail(item, sampleObjects, partsById, finishes, clear) {
  const sampleKey = item.sample;
  const src = sampleObjects.get(sampleKey);
  if (!src) return new THREE.Group();

  const partMeta = partsById.get(sampleKey);
  // Deterministic body_meta clipping when thumbnailBody is declared (never relies on unstable instances[0])
  let clipBox = null;
  if (item.thumbnailBody && partMeta?.body_meta?.[item.thumbnailBody]) {
    clipBox = partMeta.body_meta[item.thumbnailBody].bbox;
  } else if (
    partMeta &&
    partMeta.pieces &&
    partMeta.pieces[0] &&
    partMeta.pieces[0].instances &&
    partMeta.pieces[0].instances.length > 1
  ) {
    clipBox = [partMeta.pieces[0].instances[0][0], partMeta.pieces[0].instances[0][1]];
  }

  const root = new THREE.Group();
  src.updateMatrixWorld(true);

  let foundSingleFastener = false;
  if (item.thumbnailBody) {
    src.traverse((obj) => {
      if (obj.isMesh && obj.userData?.pickInfo?.bodyName === item.thumbnailBody) {
        foundSingleFastener = true;
      }
    });
  }

  src.traverse((obj) => {
    if (!obj.isMesh) return;
    if (foundSingleFastener && obj.userData?.pickInfo?.bodyName !== item.thumbnailBody) {
      return;
    }
    let geo = obj.geometry;
    if (!foundSingleFastener && clipBox) {
      geo = clipGeometryToBox(geo, clipBox[0], clipBox[1], 0.8);
    } else {
      geo = geo.clone();
    }
    const mat = finishes.get(obj.material)();
    if (/resin/i.test(partMeta?.material)) {
      mat.transmission = clear ? 1 : 0;
      if (!clear) {
        Object.assign(mat, { transparent: true, opacity: 0.25, depthWrite: false });
        mat.userData.u.uGhost.value = 2;
      }
    }
    if (mat.userData.glow) mat.emissive.copy(mat.color).multiplyScalar(mat.userData.glow);
    const m = new THREE.Mesh(geo, mat);
    m.position.copy(obj.position);
    m.quaternion.copy(obj.quaternion);
    m.scale.copy(obj.scale);
    m.castShadow = m.receiveShadow = true;
    root.add(m);
    if (/resin/i.test(partMeta?.material)) {
      const ink = new THREE.LineBasicMaterial({ color: PALETTE.ink, transparent: true, opacity: 0.4, depthWrite: false });
      root.add(createEdgesOverlay(geo, ink));
      buildEdges(ink);
    }
  });

  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const center = box.getCenter(new THREE.Vector3());
  const wrapper = new THREE.Group();
  root.position.sub(center);
  wrapper.add(root);
  return wrapper;
}

export function buildBomGrid(studio, data, sceneAssets, domRefs, callbacks = {}) {
  const { sampleObjects, metrics, materialRecords } = sceneAssets;
  const finishes = new Map(materialRecords.map((rec) => [rec.surface, rec.remake]));
  const { container, gridEl, totalBadgeEl, legendEl } = domRefs;
  const { onHover = () => {}, onSelect = () => {}, onGroupHover = () => {} } = callbacks;
  const partsById = new Map(data.parts.map((p) => [p.id, p]));

  const W = 256;
  const H = 180;
  const thumbScene = new THREE.Scene();
  thumbScene.background = sceneColorFor(0xf7f3eb);
  studio.lightLike(thumbScene);

  const cam = new THREE.PerspectiveCamera();
  cam.aspect = W / H;
  cam.up.set(0, 0, 1);

  const az = THREE.MathUtils.degToRad(-36);
  const el = THREE.MathUtils.degToRad(34);
  const camDir = new THREE.Vector3(
    Math.sin(az) * Math.cos(el),
    -Math.cos(az) * Math.cos(el),
    Math.sin(el),
  ).normalize();

  const canvas2d = document.createElement('canvas');
  canvas2d.width = W;
  canvas2d.height = H;
  const ctx2d = canvas2d.getContext('2d');
  // Build 7-group legend inside .bom-head
  if (legendEl) {
    legendEl.innerHTML = '';
    for (const g of metrics.groups) {
      const chip = document.createElement('span');
      chip.className = 'bom-leg-chip';
      chip.dataset.group = g.code;
      chip.innerHTML = `<i style="background:${g.color}"></i>${g.label}`;
      chip.title = `${g.label} (${g.count}개)`;
      chip.addEventListener('mouseenter', () => onGroupHover(g));
      chip.addEventListener('mouseleave', () => onGroupHover(null));
      legendEl.appendChild(chip);
    }
  }

  const cards = [];
  const cardById = new Map();
  let selectedId = null;
  gridEl.innerHTML = '';

  for (const item of metrics.bom) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'bom-card';
    card.dataset.bomId = item.id;
    card.dataset.group = item.group;
    card.dataset.count = String(item.count);
    card.setAttribute('aria-pressed', 'false');
    card.title = `${item.code} · ${item.spec} (×${item.count})`;
    card.innerHTML =
      `<div class="bom-thumb"><img width="${W}" height="${H}" alt="${item.code}">` +
      `<span class="bom-hidden-tag" hidden>숨김</span></div>` +
      `<div class="bom-meta"><span class="bom-pip" style="background:${item.groupColor}"></span>` +
      `<span class="bom-code">${item.code}</span><span class="bom-spec">${item.spec}</span>` +
      `<span class="bom-qty">×${item.count}</span></div>`;

    card.addEventListener('mouseenter', () => onHover(item));
    card.addEventListener('mouseleave', () => onHover(null));
    card.addEventListener('click', () => {
      selectedId = selectedId === item.id ? null : item.id;
      syncSelection();
      onSelect(selectedId ? item : null);
    });

    gridEl.appendChild(card);
    cards.push({ card, item });
    cardById.set(item.id, { card, item });
  }


  // The pictures are taken when the list is about to be seen, or one by one while the page is idle
  const waiting = [...cards];
  function takePicture({ card, item }) {
    const img = card.querySelector('.bom-thumb img');
    const camera = studio.snapshot(thumbScene, cam, W, H);
    const obj = cloneSampleForThumbnail(item, sampleObjects, partsById, finishes, studio.clear);
    thumbScene.add(obj);
    obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj);
    const size = box.getSize(new THREE.Vector3());
    const diag = Math.max(size.length(), 4);
    const aspect = W / H;
    const halfH = diag * 0.56;
    const halfW = halfH * aspect;

    cam.left = -halfW;
    cam.right = halfW;
    cam.top = halfH;
    cam.bottom = -halfH;
    cam.position.copy(camDir).multiplyScalar(diag * 3 + 40);
    cam.lookAt(0, 0, 0);
    const far = diag * 3 + 40;
    cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(halfH / far));
    cam.near = far - diag;
    cam.far = far + diag;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);

    ctx2d.putImageData(camera.take(), 0, 0);
    img.src = canvas2d.toDataURL('image/png');

    thumbScene.remove(obj);
    obj.traverse((child) => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) child.material.dispose();
    });
    camera.done();
  }
  function takeAll() {
    while (waiting.length) takePicture(waiting.shift());
  }
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 60));
  /** One job at a time while nothing moves: the pictures, then the `others` (each returns false when it had nothing to do). */
  function workWhenIdle(others) {
    if (!waiting.length && !others.length) return;
    if (!studio.busy()) {
      if (waiting.length) takePicture(waiting.shift());
      else while (others.length && !others.shift()());
    }
    idle(() => workWhenIdle(others), { timeout: 4000 });
  }

  totalBadgeEl.textContent = `${metrics.totalParts}개`;
  container.dataset.bomCount = String(cards.length);
  container.dataset.bomSum = String(metrics.totalParts);

  function syncSelection() {
    for (const { card, item } of cards) {
      const active = selectedId === item.id;
      card.classList.toggle('is-active', active);
      card.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function syncHiddenLayers(hiddenLayers) {
    for (const { card, item } of cards) {
      const allHidden = item.layerIds.length > 0 && item.layerIds.every((lid) => hiddenLayers.has(lid));
      card.classList.toggle('is-hidden-layer', allHidden);
      const badge = card.querySelector('.bom-hidden-tag');
      if (badge) badge.hidden = !allHidden;
    }
  }

  function setSelectedId(id) {
    selectedId = id && cardById.has(id) ? id : null;
    syncSelection();
  }

  function update(progress, opacity) {
    if (opacity <= 0.01) {
      if (!container.hidden) container.hidden = true;
      return;
    }
    takeAll();
    if (container.hidden) container.hidden = false;
    container.style.opacity = opacity.toFixed(3);

    const n = cards.length;
    for (let i = 0; i < n; i++) {
      const start = (i / n) * 0.68;
      const local = Math.max(0, Math.min(1, (progress - start) / 0.24));
      const eased = 1 - Math.pow(1 - local, 3);
      cards[i].card.style.opacity = eased.toFixed(3);
      cards[i].card.style.transform = `translateY(${((1 - eased) * 14).toFixed(1)}px)`;
    }
  }

  return { workWhenIdle, cards, cardById, update, syncHiddenLayers, setSelectedId };
}
