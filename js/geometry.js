/* ==========================================================================
   V3NOM LABZ — file reading and geometry analysis
   Plain arrays only (no three.js), so it can run in a background worker and
   never freeze the page. Coordinates: millimetres. After reading, Y is up.
   Positions are flat triangle lists: 9 numbers per triangle.
   ========================================================================== */
import { parse3MF, clusterBoxes, tooMany } from './threemf.js';

export const CAD = ['step', 'stp', 'iges', 'igs'];
const MAX_BODIES = 24;       // most separate pieces offered in "colour by part"
const MAX_TOPOLOGY = 6000000; // triangles

/* ---------- Small helpers ---------- */
const zUpToYUp = (p) => { for (let i = 0; i < p.length; i += 3) { const y = p[i + 1]; p[i + 1] = p[i + 2]; p[i + 2] = -y; } return p; };

export function bounds(p) {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { const v = p[i + k]; if (v < b[k]) b[k] = v; if (v > b[k + 3]) b[k + 3] = v; }
  return b;
}
function centre(p, b = bounds(p)) {
  const x = -(b[0] + b[3]) / 2, y = -b[1], z = -(b[2] + b[5]) / 2;
  for (let i = 0; i < p.length; i += 3) { p[i] += x; p[i + 1] += y; p[i + 2] += z; }
}
function flip(p) {
  for (let i = 0; i < p.length; i += 9) for (let k = 0; k < 3; k++) { const t = p[i + 3 + k]; p[i + 3 + k] = p[i + 6 + k]; p[i + 6 + k] = t; }
}
export function flatNormals(p) {
  const n = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 9) {
    const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
    const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.sqrt(x * x + y * y + z * z) || 1;
    for (let k = 0; k < 9; k += 3) { n[i + k] = x / l; n[i + k + 1] = y / l; n[i + k + 2] = z / l; }
  }
  return n;
}

/* ---------- STL ---------- */
function parseSTL(buf) {
  const view = new DataView(buf), n = buf.byteLength >= 84 ? view.getUint32(80, true) : 0;
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(1024, buf.byteLength)));
  if (84 + n * 50 !== buf.byteLength && /^\s*solid\b/i.test(head) && /facet|endsolid/i.test(head)) {
    const text = new TextDecoder().decode(buf), out = [];
    const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi;
    let m;
    while ((m = re.exec(text))) out.push(+m[1], +m[2], +m[3]);
    return Float32Array.from(out.slice(0, Math.floor(out.length / 9) * 9));
  }
  const tris = Math.min(n, Math.floor((buf.byteLength - 84) / 50));
  const p = new Float32Array(Math.max(0, tris) * 9);
  for (let t = 0, o = 96; t < tris; t++, o += 50) for (let k = 0; k < 9; k++) p[t * 9 + k] = view.getFloat32(o + k * 4, true);
  return p;
}

/* ---------- OBJ ---------- */
function parseOBJ(text) {
  const v = [], out = [], bodies = [];
  let body = 0, used = false;
  const re = /[^\r\n]+/g;
  let m;
  while ((m = re.exec(text))) {
    let line = m[0].trim();
    while (line.endsWith('\\') && (m = re.exec(text))) line = line.slice(0, -1) + ' ' + m[0].trim();
    const c = line[0];
    if (c === 'v' && (line[1] === ' ' || line[1] === '\t')) { const a = line.split(/\s+/); v.push(+a[1], +a[2], +a[3]); }
    else if (c === 'f' && /\s/.test(line[1])) {
      const ids = line.split(/\s+/).slice(1).map((s) => { const i = parseInt(s, 10); return i < 0 ? v.length / 3 + i : i - 1; });
      for (let k = 1; k + 1 < ids.length; k++) {
        for (const id of [ids[0], ids[k], ids[k + 1]]) out.push(v[id * 3], v[id * 3 + 1], v[id * 3 + 2]);
        bodies.push(body);
      }
      used = true;
    } else if ((c === 'o' || c === 'g') && /\s|$/.test(line[1] || ' ') && used) { body++; used = false; }
    if (!m) break;
  }
  return { positions: Float32Array.from(out), bodies: body ? Uint32Array.from(bodies) : null };
}

/* ---------- STEP / IGES (through OpenCascade) ---------- */
// OpenCascade gives linear colour values
const toHex = (c) => (c ? '#' + c.slice(0, 3).map((x) => Math.round(Math.max(0, Math.min(1, x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase() : null);
function parseCAD(occt, ext, bytes, bed) {
  const opts = { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0008, angularDeflection: 0.35 };
  const r = ext === 'step' || ext === 'stp' ? occt.ReadStepFile(bytes, opts) : occt.ReadIgesFile(bytes, opts);
  const meshes = r.success ? r.meshes.filter((m) => m.index && m.index.array.length >= 3) : [];
  if (!meshes.length) throw new Error('No solid or surface found in this CAD file');
  const parts = meshes.map((m) => {
    const src = m.attributes.position.array, ix = m.index.array;
    const p = new Float32Array(ix.length * 3), face = new Array(ix.length / 3).fill(toHex(m.color));
    for (let i = 0; i < ix.length; i++) { p[i * 3] = src[ix[i] * 3]; p[i * 3 + 1] = src[ix[i] * 3 + 1]; p[i * 3 + 2] = src[ix[i] * 3 + 2]; }
    (m.brep_faces || []).forEach((f) => { const h = toHex(f.color); if (h) face.fill(h, f.first, f.last + 1); });
    return { name: m.name || '', p, face, box: bounds(p) };
  });
  const groups = groupsForBed(parts.map((x) => x.box), bed);
  return groups.map((ids) => {
    const list = ids.map((i) => parts[i]), tris = list.reduce((n, x) => n + x.p.length / 9, 0);
    const positions = new Float32Array(tris * 9), bodies = new Uint32Array(tris), hexes = [], slots = new Uint16Array(tris);
    let at = 0;
    list.forEach((x, b) => {
      positions.set(x.p, at * 9);
      x.face.forEach((h, i) => { const hex = h || '#B5B9BB'; let s = hexes.indexOf(hex); if (s < 0) { s = hexes.length; hexes.push(hex); } slots[at + i] = s; bodies[at + i] = b; });
      at += x.p.length / 9;
    });
    return { name: groups.length > 1 ? list[0].name : '', positions, bodies: list.length > 1 ? bodies : null, colours: hexes.length > 1 ? { hexes, slots, positions: null, auto: false } : null };
  });
}
// everything together when it fits on the bed, otherwise one group per separate object
function groupsForBed(boxes, bed) {
  const all = boxes.reduce((a, b) => a.map((v, k) => (k < 3 ? Math.min(v, b[k]) : Math.max(v, b[k]))));
  const fits = [0, 1, 2].every((k) => all[k + 3] - all[k] <= bed[k] + 0.01);
  return fits || boxes.length < 2 ? [boxes.map((_, i) => i)] : clusterBoxes(boxes);
}

/* ---------- Analysis ---------- */
// Volume and surface area. Inside-out meshes are turned the right way round.
function analyseInvariant(p) {
  let vol = 0, area = 0;
  for (let i = 0; i < p.length; i += 9) {
    const ax = p[i], ay = p[i + 1], az = p[i + 2], bx = p[i + 3], by = p[i + 4], bz = p[i + 5], cx = p[i + 6], cy = p[i + 7], cz = p[i + 8];
    vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
  }
  const flipped = vol < 0;
  if (flipped) { flip(p); vol = -vol; }
  return { vol, area, tris: p.length / 9, flipped };
}

// Watertightness: join matching corners, then count how many faces share each edge.
// Uses flat hash tables, which stay fast on models with millions of triangles.
function analyseTopology(p) {
  const nv = p.length / 3, nt = nv / 3;
  if (nt > MAX_TOPOLOGY) return { skipped: true, shells: null };
  let size = 1024; while (size < nv * 1.4) size *= 2;
  let mask = size - 1;
  const table = new Int32Array(size).fill(-1), ids = new Uint32Array(nv);
  const kx = new Int32Array(nv), ky = new Int32Array(nv), kz = new Int32Array(nv);
  let N = 0;
  for (let i = 0; i < nv; i++) {
    const x = Math.round(p[i * 3] * 1000) | 0, y = Math.round(p[i * 3 + 1] * 1000) | 0, z = Math.round(p[i * 3 + 2] * 1000) | 0;
    let h = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = (h ^ (h >>> 13)) & mask;
    let id;
    while ((id = table[h]) >= 0 && (kx[id] !== x || ky[id] !== y || kz[id] !== z)) h = (h + 1) & mask;
    if (id < 0) { id = N++; table[h] = id; kx[id] = x; ky[id] = y; kz[id] = z; }
    ids[i] = id;
  }
  size = 1024; while (size < nt * 3 * 1.1) size *= 2;
  mask = size - 1;
  const eu = new Uint32Array(size), ev = new Uint32Array(size), ec = new Uint8Array(size);
  const add = (a, b) => {
    const u = a < b ? a : b, v = a < b ? b : a;
    let h = Math.imul(u, 0x9e3779b1) ^ Math.imul(v, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = (h ^ (h >>> 13)) & mask;
    while (ec[h] && (eu[h] !== u || ev[h] !== v)) h = (h + 1) & mask;
    eu[h] = u; ev[h] = v;
    if (ec[h] < 255) ec[h]++;
  };
  const parent = new Uint32Array(N);
  for (let i = 0; i < N; i++) parent[i] = i;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  let degenerate = 0;
  for (let t = 0; t < nt; t++) {
    const a = ids[t * 3], b = ids[t * 3 + 1], c = ids[t * 3 + 2];
    const r = find(a); parent[find(b)] = r; parent[find(c)] = r;
    if (a === b || b === c || a === c) { degenerate++; continue; }
    add(a, b); add(b, c); add(c, a);
  }
  let open = 0, nonManifold = 0;
  for (let i = 0; i < size; i++) { if (ec[i] === 1) open++; else if (ec[i] > 2) nonManifold++; }
  const shells = new Uint32Array(nt);
  for (let t = 0; t < nt; t++) shells[t] = find(ids[t * 3]);
  return { verts: N, open, nonManifold, degenerate, watertight: open === 0 && nonManifold === 0, shells };
}

// Turn body or shell numbers into 0..n-1, biggest first. Inner cavities belong to the
// part around them, so shells facing inwards are merged into the biggest part.
function findBodies(p, labels) {
  if (!labels) return null;
  const vols = new Map();
  for (let t = 0, i = 0; t < labels.length; t++, i += 9) {
    const v = (p[i] * (p[i + 4] * p[i + 8] - p[i + 5] * p[i + 7]) - p[i + 1] * (p[i + 3] * p[i + 8] - p[i + 5] * p[i + 6]) + p[i + 2] * (p[i + 3] * p[i + 7] - p[i + 4] * p[i + 6])) / 6;
    vols.set(labels[t], (vols.get(labels[t]) || 0) + v);
    if (vols.size > 5000) return null;
  }
  const order = [...vols].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  if (order.length < 2 || order.length > MAX_BODIES) return null;
  const rank = new Map(order.map((k, i) => [k, i])), slots = new Uint16Array(labels.length);
  for (let t = 0; t < labels.length; t++) slots[t] = rank.get(labels[t]) || 0;
  return { count: order.length, slots };
}

// Wall thickness: from random points on the surface, shoot a ray into the part and
// measure the distance to the opposite wall. A sample, not an exhaustive check.
function analyseWalls(p) {
  const nt = p.length / 9;
  if (nt > 1500000) return null;
  const samples = Math.round(Math.max(40, Math.min(400, 5e7 / nt)));
  const cum = new Float64Array(nt);
  let sum = 0;
  for (let t = 0, i = 0; t < nt; t++, i += 9) {
    const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2];
    const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
    sum += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    cum[t] = sum;
  }
  if (!sum) return null;
  let seed = 1234567;                                    // fixed seed: same file, same result
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const out = [];
  for (let k = 0; k < samples; k++) {
    const target = ((k + rnd()) / samples) * sum;
    let lo = 0, hi = nt - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < target) lo = mid + 1; else hi = mid; }
    const s = lo * 9;
    let r1 = rnd(), r2 = rnd();
    if (r1 + r2 > 1) { r1 = 1 - r1; r2 = 1 - r2; }
    const ux = p[s + 3] - p[s], uy = p[s + 4] - p[s + 1], uz = p[s + 5] - p[s + 2];
    const vx = p[s + 6] - p[s], vy = p[s + 7] - p[s + 1], vz = p[s + 8] - p[s + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz);
    if (!nl) continue;
    const dx = -nx / nl, dy = -ny / nl, dz = -nz / nl;   // into the material
    const ox = p[s] + ux * r1 + vx * r2, oy = p[s + 1] + uy * r1 + vy * r2, oz = p[s + 2] + uz * r1 + vz * r2;
    let best = Infinity, bestDot = 0;
    for (let t = 0, i = 0; t < nt; t++, i += 9) {
      if (t === lo) continue;
      const ax = p[i + 3] - p[i], ay = p[i + 4] - p[i + 1], az = p[i + 5] - p[i + 2];
      const bx = p[i + 6] - p[i], by = p[i + 7] - p[i + 1], bz = p[i + 8] - p[i + 2];
      const hx = dy * bz - dz * by, hy = dz * bx - dx * bz, hz = dx * by - dy * bx;
      const det = ax * hx + ay * hy + az * hz;
      if (det >= 0) continue;                        // only faces the ray leaves through
      const f = 1 / det;
      const sx = ox - p[i], sy = oy - p[i + 1], sz = oz - p[i + 2];
      const u = f * (sx * hx + sy * hy + sz * hz);
      if (u < 0 || u > 1) continue;
      const qx = sy * az - sz * ay, qy = sz * ax - sx * az, qz = sx * ay - sy * ax;
      const v = f * (dx * qx + dy * qy + dz * qz);
      if (v < 0 || u + v > 1) continue;
      const d = f * (bx * qx + by * qy + bz * qz);
      if (d > 1e-5 && d < best) {
        best = d;
        const mx = ay * bz - az * by, my = az * bx - ax * bz, mz = ax * by - ay * bx;
        bestDot = (dx * mx + dy * my + dz * mz) / (Math.hypot(mx, my, mz) || 1);
      }
    }
    // skip hits on slanted faces: those are edges and corners, not walls
    if (best < Infinity) out.push(bestDot > 0.7 ? best : Infinity);
  }
  return out.length ? Float64Array.from(out).sort() : null;
}

// Orientation dependent: size, overhangs (>45°), bed contact.
export function analyseOrient(p) {
  const b = bounds(p), minY = b[1], nt = p.length / 9;
  const flags = new Uint8Array(nt);
  let overArea = 0, overVol = 0, bedArea = 0;
  const c45 = Math.SQRT1_2;
  for (let t = 0, i = 0; t < nt; t++, i += 9) {
    const ay = p[i + 1], by = p[i + 4], cy = p[i + 7];
    const ux = p[i + 3] - p[i], uy = by - ay, uz = p[i + 5] - p[i + 2];
    const vx = p[i + 6] - p[i], vy = cy - ay, vz = p[i + 8] - p[i + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (!len) continue;
    const area = len / 2, dirY = ny / len;
    const low = Math.min(ay, by, cy) - minY, high = Math.max(ay, by, cy) - minY;
    if (dirY < -0.985 && high < 0.05) bedArea += area;
    else if (dirY < -c45 && low > 0.25) { flags[t] = 1; overArea += area; overVol += area * -dirY * ((ay + by + cy) / 3 - minY); }
  }
  return { size: { x: b[3] - b[0], y: b[4] - b[1], z: b[5] - b[2] }, overArea, overVol, bedArea, flags };
}

// One printable item: centre it, then run every check
function analyseItem(item, stage) {
  const p = item.positions, colours = item.colours;
  if (p.length < 9) throw new Error('No mesh data found');
  const b = bounds(p);
  centre(p, b);
  if (colours && colours.positions) centre(colours.positions, b);
  const inv = analyseInvariant(p);
  if (inv.flipped && colours && colours.positions) flip(colours.positions);
  stage('CHECKING MESH INTEGRITY…');
  const topo = analyseTopology(p);
  const bodies = findBodies(p, item.bodies) || findBodies(p, topo.shells);
  topo.shells = null;
  const orient = analyseOrient(p);
  stage('CHECKING WALL THICKNESS…');
  const walls = analyseWalls(p);
  return {
    name: item.name || '', count: item.count || 1, positions: p, normals: flatNormals(p), inv, topo, orient, walls, bodies,
    colours: colours && { hexes: colours.hexes, slots: colours.slots, auto: colours.auto !== false, positions: colours.positions, normals: colours.positions && flatNormals(colours.positions) },
  };
}

/**
 * Read a file and analyse everything in it.
 * job:  { positions } for a ready-made shape, or { ext, buffer, bed: [x, y, z] }
 * env:  { stage(text), unzip(): Promise<unzipSync>, cad(): Promise<occt> }
 */
export async function processJob(job, env) {
  if (job.positions) return [analyseItem({ positions: job.positions }, env.stage)];
  const { ext, buffer, bed } = job;
  let items;
  if (ext === 'stl') items = [{ positions: zUpToYUp(parseSTL(buffer)) }];
  else if (ext === 'obj') items = [parseOBJ(new TextDecoder().decode(buffer))];
  else {
    if (CAD.includes(ext)) {
      env.stage('LOADING CAD READER…');
      const occt = await env.cad();
      env.stage('CONVERTING CAD MODEL…');
      items = parseCAD(occt, ext, new Uint8Array(buffer), bed);
    } else items = parse3MF(buffer, await env.unzip(), bed);
    items.forEach((x) => { zUpToYUp(x.positions); if (x.colours && x.colours.positions) zUpToYUp(x.colours.positions); });
  }
  if (items.length > tooMany) throw Object.assign(new Error('too many parts'), { parts: items.length });
  const done = [];
  items.forEach((item, i) => {
    const prefix = items.length > 1 ? `PART ${i + 1} OF ${items.length} · ` : '';
    env.stage(prefix + 'ANALYSING GEOMETRY…');
    const a = analyseItem(item, (s) => env.stage(prefix + s));
    // identical parts become one line with a higher quantity
    const near = (x, y) => Math.abs(x - y) <= Math.max(1e-3, Math.abs(x) * 1e-4);
    const same = items.length > 1 && done.find((d) => d.inv.tris === a.inv.tris && near(d.inv.vol, a.inv.vol) && near(d.inv.area, a.inv.area) && near(d.orient.size.y, a.orient.size.y)
      && String(d.colours && d.colours.hexes) === String(a.colours && a.colours.hexes));
    if (same) same.count += a.count; else done.push(a);
  });
  done.plates = items.plates || 0;
  done.loose = items.loose || 0;
  return done;
}

// typed arrays that can be handed over without copying
export function transferables(items) {
  const out = new Set();
  items.forEach((x) => [x.positions, x.normals, x.orient.flags, x.walls, x.bodies && x.bodies.slots, x.colours && x.colours.slots, x.colours && x.colours.positions, x.colours && x.colours.normals]
    .forEach((a) => { if (a) out.add(a.buffer); }));
  return [...out];
}
