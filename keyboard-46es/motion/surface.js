import * as THREE from '../vendor/three.module.js';

// Shading data for the CAD meshes. Positions are never changed: this only adds normals and, per triangle, how far a
// point is from the sharp convex edges around it, so the shader can put a thin catch light on them (finish.js).

const CREASE_DEG = 40; // facets of a round surface are smoothed below this angle, real corners stay sharp
const FLAT_MM = 0.8; // two flats at least this wide that meet at more than FLAT_DEG are a corner too, never a curve
const FLAT_DEG = 10;
const FAR = 1000; // edge distance of a side that is not a sharp convex edge

function find(parent, i) {
  while (parent[i] !== i) {
    parent[i] = parent[parent[i]];
    i = parent[i];
  }
  return i;
}

/** World-space triangles of an indexed CAD mesh with position, normal, aEdge (mm) and aBend (half turn of the edge). */
export function bakeSurface(mesh) {
  mesh.updateMatrixWorld(true);
  const src = mesh.geometry.attributes.position;
  const index = mesh.geometry.index;
  const nV = src.count;
  const count = index ? index.count : nV;
  const nT = Math.floor(count / 3);
  const ids = new Uint32Array(nT * 3);
  for (let i = 0; i < nT * 3; i++) ids[i] = index ? index.getX(i) : i;

  const pts = new Float64Array(nV * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < nV; i++) {
    v.fromBufferAttribute(src, i).applyMatrix4(mesh.matrixWorld);
    pts[i * 3] = v.x; pts[i * 3 + 1] = v.y; pts[i * 3 + 2] = v.z;
  }

  // Face normals, areas and the angle at each corner
  const fn = new Float64Array(nT * 3);
  const area = new Float64Array(nT);
  const len = new Float64Array(nT * 3); // side opposite corner k
  const angle = new Float64Array(nT * 3);
  for (let t = 0; t < nT; t++) {
    const a = ids[t * 3] * 3, b = ids[t * 3 + 1] * 3, c = ids[t * 3 + 2] * 3;
    const ux = pts[b] - pts[a], uy = pts[b + 1] - pts[a + 1], uz = pts[b + 2] - pts[a + 2];
    const wx = pts[c] - pts[a], wy = pts[c + 1] - pts[a + 1], wz = pts[c + 2] - pts[a + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const l = Math.hypot(nx, ny, nz);
    area[t] = l / 2;
    if (l > 1e-12) { fn[t * 3] = nx / l; fn[t * 3 + 1] = ny / l; fn[t * 3 + 2] = nz / l; }
    const lc = Math.hypot(ux, uy, uz), lb = Math.hypot(wx, wy, wz);
    const la = Math.hypot(pts[c] - pts[b], pts[c + 1] - pts[b + 1], pts[c + 2] - pts[b + 2]);
    len[t * 3] = la; len[t * 3 + 1] = lb; len[t * 3 + 2] = lc;
    const turn = (p, q, r) => Math.acos(Math.max(-1, Math.min(1, (p * p + q * q - r * r) / Math.max(1e-12, 2 * p * q))));
    angle[t * 3] = turn(lb, lc, la); angle[t * 3 + 1] = turn(la, lc, lb); angle[t * 3 + 2] = turn(la, lb, lc);
  }
  const dot = (s, t) => fn[s * 3] * fn[t * 3] + fn[s * 3 + 1] * fn[t * 3 + 1] + fn[s * 3 + 2] * fn[t * 3 + 2];

  // Neighbour across each side; flat regions are joined so that a big face keeps its normal beside a fillet
  const across = new Int32Array(nT * 3).fill(-1);
  const seen = new Map();
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const p = ids[t * 3 + ((k + 1) % 3)], q = ids[t * 3 + ((k + 2) % 3)];
      const key = p < q ? p * nV + q : q * nV + p;
      const other = seen.get(key);
      if (other === undefined) seen.set(key, t * 3 + k);
      else { across[t * 3 + k] = other; across[other] = t * 3 + k; }
    }
  }
  const parent = new Uint32Array(nT).map((_, i) => i);
  for (let s = 0; s < nT * 3; s++) {
    const o = across[s];
    if (o > s && dot(Math.floor(s / 3), Math.floor(o / 3)) > 0.99985) {
      parent[find(parent, Math.floor(o / 3))] = find(parent, Math.floor(s / 3));
    }
  }
  const region = new Float64Array(nT);
  const rim = new Float64Array(nT);
  for (let t = 0; t < nT; t++) {
    const r = find(parent, t);
    region[r] += area[t];
    for (let k = 0; k < 3; k++) {
      const o = across[t * 3 + k];
      if (o < 0 || find(parent, Math.floor(o / 3)) !== r) rim[r] += len[t * 3 + k];
    }
  }
  const wide = (t) => (2 * region[find(parent, t)]) / Math.max(1e-9, rim[find(parent, t)]) > FLAT_MM;

  // Corners around each vertex
  const start = new Uint32Array(nV + 1);
  for (let i = 0; i < nT * 3; i++) start[ids[i] + 1]++;
  for (let i = 0; i < nV; i++) start[i + 1] += start[i];
  const fill = start.slice();
  const around = new Uint32Array(nT * 3);
  for (let i = 0; i < nT * 3; i++) around[fill[ids[i]]++] = i;

  const cosCrease = Math.cos(THREE.MathUtils.degToRad(CREASE_DEG));
  const cosFlat = Math.cos(THREE.MathUtils.degToRad(FLAT_DEG));
  const isCorner = (s, t, d) => d < cosCrease || (d < cosFlat && wide(s) && wide(t));
  const position = new Float32Array(nT * 9);
  const normal = new Int16Array(nT * 9);
  const edge = new Float32Array(nT * 9);
  const bend = new Uint8Array(nT * 9);
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const vi = ids[t * 3 + k];
      const at = (t * 3 + k) * 3;
      position[at] = pts[vi * 3]; position[at + 1] = pts[vi * 3 + 1]; position[at + 2] = pts[vi * 3 + 2];
      let x = 0, y = 0, z = 0;
      for (let j = start[vi]; j < start[vi + 1]; j++) {
        const g = Math.floor(around[j] / 3);
        if (g !== t && isCorner(t, g, dot(t, g))) continue;
        const w = region[find(parent, g)] * angle[around[j]];
        x += fn[g * 3] * w; y += fn[g * 3 + 1] * w; z += fn[g * 3 + 2] * w;
      }
      const l = Math.hypot(x, y, z);
      const s = l > 1e-12 ? 32767 / l : 0;
      normal[at] = s ? x * s : fn[t * 3] * 32767;
      normal[at + 1] = s ? y * s : fn[t * 3 + 1] * 32767;
      normal[at + 2] = s ? z * s : fn[t * 3 + 2] * 32767;
    }
    for (let k = 0; k < 3; k++) {
      const o = across[t * 3 + k];
      let sharp = 0;
      if (o >= 0 && area[t] > 1e-9) {
        const g = Math.floor(o / 3);
        const d = dot(t, g);
        if (isCorner(t, g, d)) {
          const e = ids[t * 3 + ((k + 1) % 3)] * 3, far = ids[o] * 3;
          const side = fn[t * 3] * (pts[far] - pts[e]) + fn[t * 3 + 1] * (pts[far + 1] - pts[e + 1]) + fn[t * 3 + 2] * (pts[far + 2] - pts[e + 2]);
          if (side < 0) sharp = Math.acos(Math.max(-1, d)) / Math.PI; // convex: half the turn over 90 degrees
        }
      }
      const height = (2 * area[t]) / Math.max(1e-9, len[t * 3 + k]);
      for (let c = 0; c < 3; c++) {
        edge[(t * 3 + c) * 3 + k] = !sharp ? FAR : c === k ? height : 0;
        bend[(t * 3 + c) * 3 + k] = Math.round(sharp * 255);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3, true));
  geo.setAttribute('aEdge', new THREE.BufferAttribute(edge, 3));
  geo.setAttribute('aBend', new THREE.BufferAttribute(bend, 3, true));
  return geo;
}

/** Sort the triangles of a baked geometry into `n` geometries; `pick(cx, cy, cz)` names the target or -1. */
export function splitTriangles(geometry, n, pick) {
  const pos = geometry.attributes.position.array;
  const nT = Math.floor(pos.length / 9);
  const target = new Int32Array(nT);
  const counts = new Uint32Array(n);
  for (let t = 0; t < nT; t++) {
    const o = t * 9;
    const at = pick((pos[o] + pos[o + 3] + pos[o + 6]) / 3, (pos[o + 1] + pos[o + 4] + pos[o + 7]) / 3, (pos[o + 2] + pos[o + 5] + pos[o + 8]) / 3);
    target[t] = at;
    if (at >= 0) counts[at]++;
  }
  const parts = Array.from({ length: n }, () => new THREE.BufferGeometry());
  for (const [name, attr] of Object.entries(geometry.attributes)) {
    const size = attr.itemSize * 3;
    const out = parts.map((_, i) => new attr.array.constructor(counts[i] * size));
    const fill = new Uint32Array(n);
    for (let t = 0; t < nT; t++) {
      if (target[t] < 0) continue;
      out[target[t]].set(attr.array.subarray(t * size, (t + 1) * size), fill[target[t]]);
      fill[target[t]] += size;
    }
    parts.forEach((g, i) => g.setAttribute(name, new THREE.BufferAttribute(out[i], attr.itemSize, attr.normalized)));
  }
  return parts;
}

/** Many small meshes as one, so that they are drawn in one go. Items: { geometry, matrix?, mark }; `mark` tells them apart in the outline. */
export function mergeMeshes(items) {
  const list = items.map(({ geometry, matrix, mark }) => {
    let g = geometry.index ? geometry.toNonIndexed() : geometry;
    if (matrix) g = (g === geometry ? g.clone() : g).applyMatrix4(matrix);
    return { g, mark, n: g.attributes.position.count };
  });
  const total = list.reduce((sum, item) => sum + item.n, 0);
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'aEdge', 'aBend']) {
    const first = list[0].g.attributes[name];
    if (!first) continue;
    const array = new first.array.constructor(total * first.itemSize);
    let at = 0;
    for (const { g } of list) {
      array.set(g.attributes[name].array, at);
      at += g.attributes[name].array.length;
    }
    out.setAttribute(name, new THREE.BufferAttribute(array, first.itemSize, first.normalized));
  }
  const marks = new Uint8Array(total);
  let at = 0;
  for (const { mark, n } of list) marks.fill(mark, at, (at += n));
  out.setAttribute('aMark', new THREE.BufferAttribute(marks, 1));
  return out;
}
