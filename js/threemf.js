/* ==========================================================================
   V3NOM LABZ — 3MF reader with colours
   Reads geometry plus colour from:
   - standard 3MF colour groups and base materials
   - Bambu Studio / OrcaSlicer: colour per part and painted triangles
   - PrusaSlicer: colour per volume and painted triangles
   Everything runs in the browser. Output is in millimetres, Z up.
   A layout too big for the bed (several plates, for example) is returned as separate items.
   ========================================================================== */
const UNIT_MM = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
const FALLBACK = ['#F2F2F2', '#D62828', '#1D5FE0', '#FFC400', '#0D0D0D', '#2FA84F', '#FF7A00', '#8E44AD'];
export const tooMany = 60;     // more different parts than this go to a manual quote
const MAX_MERGED = 3000000;    // heavier files are always handled one object at a time
const MAX_PAINTED = 3000000;   // stop subdividing painted triangles beyond this many

const hex6 = (s) => { const m = /^#?([0-9a-f]{6})/i.exec((s || '').trim()); return m ? '#' + m[1].toUpperCase() : null; };
const norm = (p) => p.replace(/^\/+/, '').toLowerCase();

function attrs(src) {
  const out = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(src))) out[m[1]] = m[2] !== undefined ? m[2] : m[3];
  return out;
}
const bare = (a, name) => { // attribute by local name, whatever its namespace prefix
  if (a[name] !== undefined) return a[name];
  for (const k in a) if (k.endsWith(':' + name)) return a[k];
  return undefined;
};

/* 3MF matrices are 12 numbers, row vectors: v' = v · M */
const IDENT = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const matrix = (s) => { const v = (s || '').trim().split(/\s+/).map(Number); return v.length === 12 && v.every(Number.isFinite) ? v : IDENT; };
function mul(a, b) { // apply a first, then b
  const r = new Array(12);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) {
    r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j] + (i === 3 ? b[9 + j] : 0);
  }
  return r;
}

/* ---------- One .model file ---------- */
function readModel(text) {
  const model = { unit: 1, objects: new Map(), items: [], groups: new Map() };
  const re = /<(\/?)([\w.-]+:)?([\w.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  // quick path for the two tags that make up nearly the whole file
  const vertex = /\s*<vertex\s+x\s*=\s*"([^"]*)"\s+y\s*=\s*"([^"]*)"\s+z\s*=\s*"([^"]*)"\s*\/>/y;
  const triangle = /\s*<triangle\s+v1\s*=\s*"(\d+)"\s+v2\s*=\s*"(\d+)"\s+v3\s*=\s*"(\d+)"\s*\/>/y;
  let obj = null, group = null, inBuild = false, m;
  for (;;) {
    if (obj) {
      vertex.lastIndex = triangle.lastIndex = re.lastIndex;
      if ((m = vertex.exec(text))) { obj.v.push(+m[1], +m[2], +m[3]); re.lastIndex = vertex.lastIndex; continue; }
      if ((m = triangle.exec(text))) { obj.t.push(+m[1], +m[2], +m[3]); re.lastIndex = triangle.lastIndex; continue; }
    }
    if (!(m = re.exec(text))) break;
    const closing = m[1] === '/', tag = m[3], raw = m[4];
    if (closing) {
      if (tag === 'object') obj = null;
      else if (tag === 'colorgroup' || tag === 'basematerials') group = null;
      else if (tag === 'build') inBuild = false;
      continue;
    }
    switch (tag) {
      case 'vertex': {
        if (!obj) break;
        const a = attrs(raw);
        obj.v.push(+a.x, +a.y, +a.z);
        break;
      }
      case 'triangle': {
        if (!obj) break;
        const a = attrs(raw);
        obj.t.push(+a.v1, +a.v2, +a.v3);
        const i = obj.t.length / 3 - 1;
        const paint = a.paint_color || bare(a, 'mmu_segmentation');
        if (paint) obj.paint.set(i, paint);
        if (a.pid !== undefined || a.p1 !== undefined) obj.prop.set(i, [a.pid !== undefined ? a.pid : obj.pid, +(a.p1 !== undefined ? a.p1 : obj.pindex || 0)]);
        break;
      }
      case 'object': {
        const a = attrs(raw);
        obj = { id: a.id, name: a.name || '', type: a.type || 'model', pid: a.pid, pindex: a.pindex, v: [], t: [], paint: new Map(), prop: new Map(), comps: [] };
        model.objects.set(a.id, obj);
        if (m[5] === '/') obj = null;
        break;
      }
      case 'component': {
        if (!obj) break;
        const a = attrs(raw);
        obj.comps.push({ id: a.objectid, path: bare(a, 'path'), m: matrix(a.transform) });
        break;
      }
      case 'colorgroup': case 'basematerials': group = []; model.groups.set(attrs(raw).id, group); break;
      case 'color': if (group) group.push(hex6(attrs(raw).color)); break;
      case 'base': if (group) group.push(hex6(attrs(raw).displaycolor)); break;
      case 'build': inBuild = m[5] !== '/'; break;
      case 'item': {
        if (!inBuild) break;
        const a = attrs(raw);
        if (a.printable !== '0') model.items.push({ id: a.objectid, path: bare(a, 'path'), m: matrix(a.transform) });
        break;
      }
      case 'model': model.unit = UNIT_MM[(attrs(raw).unit || 'millimeter').toLowerCase()] || 1; break;
      default:
    }
  }
  return model;
}

/* ---------- Slicer settings: which filament each part uses ---------- */
function readSlicer(file) {
  const out = { filaments: null, objects: new Map(), plates: new Map() }; // plates: 'object|copy' → { id, name }
  const project = file('metadata/project_settings.config');
  if (project) {
    try { out.filaments = JSON.parse(project).filament_colour.map(hex6); } catch (_) { /* not JSON, or no colours */ }
  }
  const prusa = file('metadata/slic3r_pe.config');
  if (!out.filaments && prusa) {
    const list = (key) => { const m = new RegExp('^;?\\s*' + key + '\\s*=\\s*(.+)$', 'm').exec(prusa); return m ? m[1].split(';').map((s) => hex6(s.replace(/"/g, ''))) : []; };
    const ext = list('extruder_colour'), fil = list('filament_colour');
    const n = Math.max(ext.length, fil.length);
    if (n) out.filaments = Array.from({ length: n }, (_, i) => ext[i] || fil[i] || null);
  }
  const cfg = file('metadata/model_settings.config') || file('metadata/slic3r_pe_model.config');
  if (cfg) {
    const re = /<(\/?)(object|part|volume|plate|model_instance|metadata)\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
    let o = null, part = null, plate = null, inst = null, m;
    while ((m = re.exec(cfg))) {
      if (m[1]) {
        if (m[2] === 'model_instance' && inst) { if (inst.object_id !== undefined && plate) out.plates.set(inst.object_id + '|' + (inst.instance_id || 0), plate); inst = null; }
        else if (m[2] === 'plate') plate = null;
        else if (m[2] === 'object') o = null; else if (m[2] !== 'metadata') part = null;
        continue;
      }
      const a = attrs(m[3]);
      if (m[2] === 'plate') plate = { id: '', name: '' };
      else if (m[2] === 'model_instance') inst = {};
      else if (inst) inst[a.key] = a.value;
      else if (plate) { if (a.key === 'plater_id') plate.id = a.value; else if (a.key === 'plater_name') plate.name = a.value; }
      else if (m[2] === 'object') { o = { name: '', extruder: 0, parts: new Map(), volumes: [] }; part = null; out.objects.set(a.id, o); }
      else if (!o) continue;
      else if (m[2] === 'part') { part = { extruder: 0, skip: !!a.subtype && a.subtype !== 'normal_part' }; o.parts.set(a.id, part); }
      else if (m[2] === 'volume') { part = { extruder: 0, first: +a.firstid, last: +a.lastid, skip: false }; o.volumes.push(part); }
      else if (a.key === 'name' && !part) o.name = (a.value || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
      else if (a.key === 'extruder') (part || o).extruder = parseInt(a.value, 10) || 0;
      else if (part && a.key === 'volume_type' && a.value !== 'ModelPart') part.skip = true;
      else if (part && a.key === 'modifier' && a.value === '1') part.skip = true;
    }
  }
  return out;
}

/* ---------- Painted triangles ----------
   Each triangle holds a tree of hex digits, last digit first. Low 2 bits: number of split
   sides (0 = solid colour). High 2 bits: the special side, or the filament number. */
function paintTree(code) {
  let i = code.length - 1;
  const next = () => { if (i < 0) throw new Error('paint data ended early'); return parseInt(code[i--], 16); };
  const node = () => {
    const c = next(), sides = c & 3;
    if (!sides) {
      if (c >> 2 !== 3) return c >> 2;
      const n = next();
      return n === 15 ? next() + 18 : n + 3;
    }
    const kids = new Array(sides + 1);
    for (let k = sides; k >= 0; k--) kids[k] = node();
    return { sides, side: sides === 3 ? 0 : c >> 2, kids };
  };
  return node();
}
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
function paintLeaves(node, a, b, c, emit) {
  if (typeof node === 'number') { emit(a, b, c, node); return; }
  const src = [a, b, c], k = node.kids, s = node.side % 3;
  const p0 = src[s], p1 = src[(s + 1) % 3], p2 = src[(s + 2) % 3];
  if (node.sides === 1) {
    const q = mid(p1, p2);
    paintLeaves(k[0], p0, p1, q, emit); paintLeaves(k[1], q, p2, p0, emit);
  } else if (node.sides === 2) {
    const q = mid(p0, p1), r = mid(p0, p2);
    paintLeaves(k[0], p0, q, r, emit); paintLeaves(k[1], q, p1, r, emit); paintLeaves(k[2], p1, p2, r, emit);
  } else {
    const q = mid(p0, p1), r = mid(p1, p2), t = mid(p2, p0);
    paintLeaves(k[0], p0, q, t, emit); paintLeaves(k[1], q, p1, r, emit);
    paintLeaves(k[2], r, p2, t, emit); paintLeaves(k[3], q, r, t, emit);
  }
}

/* Growable typed buffers: plain arrays run out of memory on big models */
function buffer(Type) {
  let a = new Type(4096), n = 0;
  return {
    push(...v) { if (n + v.length > a.length) { const b = new Type(a.length * 2); b.set(a); a = b; } for (const x of v) a[n++] = x; },
    get length() { return n; },
    done: () => a.slice(0, n),
  };
}

// Group boxes that touch or overlap: each group is one object on the bed
export function clusterBoxes(boxes) {
  const parent = boxes.map((_, i) => i), gap = 0.05;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a[0] <= b[3] + gap && b[0] <= a[3] + gap && a[1] <= b[4] + gap && b[1] <= a[4] + gap && a[2] <= b[5] + gap && b[2] <= a[5] + gap) parent[find(i)] = find(j);
  }
  const groups = new Map();
  boxes.forEach((_, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); });
  return [...groups.values()];
}

/**
 * @returns {Array<{ name: string, count: number, positions: Float32Array, bodies: Uint16Array|null,
 *   colours: null | { hexes: string[], slots: Uint16Array, positions: Float32Array|null } }>}
 */
export function parse3MF(arrayBuffer, unzipSync, bed) {
  const zip = unzipSync(new Uint8Array(arrayBuffer), { filter: (f) => /\.(model|config|rels)$/i.test(f.name) });
  const files = new Map(Object.keys(zip).map((k) => [norm(k), zip[k]]));
  const dec = new TextDecoder();
  const file = (p) => (files.has(p) ? dec.decode(files.get(p)) : null);

  const paths = [...files.keys()].filter((p) => p.endsWith('.model'));
  const rels = file('_rels/.rels') || '';
  const relTag = (rels.match(/<Relationship\b[^>]*>/g) || []).map((t) => attrs(t.slice(1))).find((a) => /3dmodel$/i.test(a.Type || ''));
  let rootPath = relTag && norm(relTag.Target || '');
  if (!files.has(rootPath)) rootPath = paths.find((p) => /^3d\/[^/]*\.model$/.test(p)) || paths[0];
  if (!rootPath) throw new Error('No model in this 3MF file');

  const cache = new Map();
  const load = (p) => { if (!cache.has(p)) cache.set(p, files.has(p) ? readModel(dec.decode(files.get(p))) : null); return cache.get(p); };
  const root = load(rootPath);
  const slicer = readSlicer(file);

  const filament = (n) => { const i = Math.max(1, n) - 1; return (slicer.filaments && slicer.filaments[i]) || FALLBACK[i % FALLBACK.length]; };

  // Turn a list of placed meshes into one item
  function build(list) {
  const pos = buffer(Float32Array), bodies = buffer(Uint16Array);
  const cPos = buffer(Float32Array), cSlots = buffer(Uint16Array);
  const hexes = [], slotOf = new Map();
  let body = -1, split = false, known = false;
  const slot = (hex) => { let s = slotOf.get(hex); if (s === undefined) { s = hexes.length; hexes.push(hex); slotOf.set(hex, s); } return s; };
  list.forEach(({ model, obj, m, conf }) => {
    body++;
    const v = obj.v, t = obj.t, u = root.unit;
    const flip = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]) < 0;
    const point = (i) => {
      const x = v[i * 3], y = v[i * 3 + 1], z = v[i * 3 + 2];
      return [(x * m[0] + y * m[3] + z * m[6] + m[9]) * u, (x * m[1] + y * m[4] + z * m[7] + m[10]) * u, (x * m[2] + y * m[5] + z * m[8] + m[11]) * u];
    };
    const groupHex = (pid, p) => { const g = model.groups.get(pid); return g ? g[p] || null : null; };
    const objHex = obj.pid !== undefined ? groupHex(obj.pid, +(obj.pindex || 0)) : null;
    for (let i = 0; i < t.length / 3; i++) {
      const vol = conf.volumes.find((x) => i >= x.first && i <= x.last);
      if (vol && vol.skip) continue;
      const a = point(t[i * 3]), b = point(t[i * 3 + 1]), c = point(t[i * 3 + 2]);
      if (!(Number.isFinite(a[0]) && Number.isFinite(b[0]) && Number.isFinite(c[0]))) continue;
      pos.push(...a, ...(flip ? c : b), ...(flip ? b : c));
      bodies.push(Math.min(body, 65535));

      const own = (vol && vol.extruder) || conf.extruder;
      let hex = null;
      const prop = obj.prop.get(i);
      if (prop) hex = groupHex(prop[0], prop[1]);
      if (!hex) hex = objHex;
      if (hex) known = true;
      else { hex = filament(own); if (own) known = true; }

      const emit = (p, q, r, n) => {
        cPos.push(...p, ...(flip ? r : q), ...(flip ? q : r));
        cSlots.push(slot(n ? filament(n) : hex));
      };
      const code = obj.paint.get(i);
      let tree = 0;
      if (code) { try { tree = paintTree(code); known = true; } catch (_) { tree = 0; } }
      if (typeof tree === 'number') emit(a, b, c, tree);
      else if (cSlots.length > MAX_PAINTED) emit(a, b, c, 0);
      else { split = true; paintLeaves(tree, a, b, c, emit); }
    }
  });
  if (!pos.length) return null;
  return {
    name: list[0].name, count: 1, positions: pos.done(), bodies: body > 0 ? bodies.done() : null,
    colours: known && hexes.length > 1 ? { hexes, slots: cSlots.done(), positions: split ? cPos.done() : null } : null,
  };
  }

  const placed = [];
  let plateOf = null; // plate of the build item being read
  function walk(path, id, m, top, depth, partId) {
    const model = load(path);
    const obj = model && model.objects.get(id);
    if (!obj || depth > 12 || ['support', 'solidsupport', 'surface'].includes(obj.type)) return;
    const o = slicer.objects.get(top);
    const part = o && o.parts.get(partId);
    if (part && part.skip) return;
    if (obj.t.length) placed.push({ plate: plateOf, top, key: path + '|' + id, name: (o && o.name) || obj.name, model, obj, m, conf: { extruder: (part && part.extruder) || (o && o.extruder) || 0, volumes: (o && o.volumes) || [] } });
    for (const c of obj.comps) walk(c.path ? norm(c.path) : path, c.id, mul(c.m, m), top, depth + 1, c.id);
  }
  const items = root.items.length ? root.items : [...root.objects.keys()].map((id) => ({ id, m: IDENT }));
  const copies = new Map();
  for (const it of items) {
    const n = copies.get(it.id) || 0;
    copies.set(it.id, n + 1);
    plateOf = slicer.plates.get(it.id + '|' + n) || null;
    walk(it.path ? norm(it.path) : rootPath, it.id, it.m, it.id, 0, it.id);
  }

  if (!placed.length) throw new Error('No mesh data found');

  const u = root.unit;
  placed.forEach((x) => {
    const { v } = x.obj, { m } = x;
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < v.length; i += 3) for (let k = 0; k < 3; k++) {
      const c = (v[i] * m[k] + v[i + 1] * m[3 + k] + v[i + 2] * m[6 + k] + m[9 + k]) * u;
      if (c < box[k]) box[k] = c;
      if (c > box[k + 3]) box[k + 3] = c;
    }
    x.box = box;
  });

  // One item if the list fits on the bed together, otherwise one per separate object
  function arrange(list, prefix) {
    const lo = [0, 1, 2].map((k) => Math.min(...list.map((x) => x.box[k])));
    const fits = [0, 1, 2].every((k) => Math.max(...list.map((x) => x.box[k + 3])) - lo[k] <= bed[k] + 0.01);
    const heavy = list.reduce((n, x) => n + x.obj.t.length / 3, 0) > MAX_MERGED;
    if ((fits && !heavy) || list.length === 1) return [{ list, count: 1, name: prefix || list[0].name }];
    // copies of the same object (same shape, colours and rotation) are read once and counted
    const unique = new Map();
    clusterBoxes(list.map((x) => x.box)).forEach((ids) => {
      const group = ids.map((i) => list[i]), min = [0, 1, 2].map((k) => Math.min(...group.map((x) => x.box[k])));
      const key = group.map((x) => [x.key, x.conf.extruder, ...x.m.slice(0, 9).map((n) => n.toFixed(4)), ...min.map((v, k) => (x.box[k] - v).toFixed(1))].join(',')).sort().join(';');
      if (unique.has(key)) unique.get(key).count++;
      else unique.set(key, { list: group, count: 1, name: [prefix, group[0].name].filter(Boolean).join(' · ') });
    });
    return [...unique.values()];
  }

  // Bambu Studio / OrcaSlicer: one item per plate. Objects parked off the plates are not printed.
  const plates = new Map();
  placed.forEach((x) => { if (x.plate) { if (!plates.has(x.plate)) plates.set(x.plate, []); plates.get(x.plate).push(x); } });
  const loose = placed.filter((x) => !x.plate);
  const plans = plates.size
    ? [...plates].sort((a, b) => a[0].id - b[0].id).flatMap(([p, list]) => arrange(list, plates.size > 1 ? `Plate ${p.id}${p.name ? ` ${p.name}` : ''}` : ''))
    : arrange(placed, '');
  if (plans.length > tooMany) throw Object.assign(new Error('too many parts'), { parts: plans.length });
  const out = plans.map((x) => { const it = build(x.list); if (it) { it.count = x.count; it.name = x.name; } return it; }).filter(Boolean);
  if (!out.length) throw new Error('No mesh data found');
  out.plates = plates.size;
  out.loose = plates.size ? new Set(loose.map((x) => x.top)).size : 0;
  return out;
}
