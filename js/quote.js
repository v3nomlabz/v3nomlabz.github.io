/* ==========================================================================
   V3NOM LABZ — Instant Quote Lab
   Parses STL / OBJ / 3MF locally, analyses printability and prices the job.
   ========================================================================== */
(async function () {
  'use strict';

  const CFG = window.V3NOM;
  const UI = window.V3UI;
  const $ = (s, c = document) => c.querySelector(s);
  const $$ = (s, c = document) => Array.from(c.querySelectorAll(s));

  const el = {
    viewer: $('#q-viewer'), canvasWrap: $('#q-canvas'), drop: $('#q-drop'), file: $('#q-file'), sample: $('#q-sample'),
    loading: $('#q-loading'), loadingText: $('#q-loading-text'), dims: $('#q-dims'), toolbar: $('#q-toolbar'),
    layerWrap: $('#q-layer-wrap'), layer: $('#q-layer'), layerVal: $('#q-layer-val'), legend: $('#q-legend'),
    partsWrap: $('#q-parts-wrap'), parts: $('#q-parts'), analysis: $('#q-analysis'),
    score: $('#q-score'), scoreRing: $('#q-score-ring'), checks: $('#q-checks'),
    sDims: $('#s-dims'), sVol: $('#s-vol'), sArea: $('#s-area'), sTris: $('#s-tris'), sWeight: $('#s-weight'), sTime: $('#s-time'),
    config: $('#q-config'), partName: $('#c-partname'), material: $('#c-material'), materialHint: $('#c-material-hint'),
    colors: $('#c-colors'), mode: $('#c-mode'), multi: $('#c-multi'), modeHint: $('#c-mode-hint'), sumMultiRow: $('#sum-multi-row'), sumMulti: $('#sum-multi'), colorName: $('#c-color-name'), quality: $('#c-quality'), infillWrap: $('#c-infill-wrap'),
    infill: $('#c-infill'), infillVal: $('#c-infill-val'), finish: $('#c-finish'), scale: $('#c-scale'), unit: $('#c-unit'), qty: $('#c-qty'),
    sumLines: $('#sum-lines'), sumPrint: $('#sum-print'), sumFinish: $('#sum-finish'),
    sumDiscount: $('#sum-discount'), sumSetup: $('#sum-setup'), sumMinRow: $('#sum-min-row'), sumMin: $('#sum-min'), expressHint: $('#sum-express-hint'), browse: $('#q-browse'), add: $('#q-add'), sumExpressRow: $('#sum-express-row'), sumExpressVal: $('#sum-express-val'),
    express: $('#sum-express'), total: $('#sum-total'), lead: $('#sum-lead'), note: $('#sum-note'), ref: $('#sum-ref'),
    btnWa: $('#btn-wa'), btnMail: $('#btn-mail'), btnCopy: $('#btn-copy'),
  };

  const ACCEPT = ['stl', 'obj', '3mf'];
  const MAX_BYTES = 200 * 1024 * 1024;
  const REF = 'V3-' + Date.now().toString(36).toUpperCase().slice(-6);
  el.ref.textContent = 'REF ' + REF;
  el.canvasWrap.setAttribute('data-lenis-prevent', '');
  el.sumLines.setAttribute('data-lenis-prevent', '');

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtInt = (n) => Math.round(n).toLocaleString(CFG.currency.locale);
  const fmt1 = (n) => (n >= 100 ? n.toFixed(0) : n.toFixed(1));
  const fmtTime = (h) => { const m = Math.max(1, Math.round(h * 60)); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 16)));
  const matById = (id) => CFG.materials.find((m) => m.id === id) || CFG.materials[0];
  const finishById = (id) => CFG.finishes.find((f) => f.id === id) || CFG.finishes[0];
  const colorOf = (part) => { const m = matById(part.s.material); return m.colors.find((c) => c.name === part.s.color) || m.colors[0]; };
  const filament = (c) => (c.multi ? c.m.name : c.color.grade || c.m.name);     // e.g. "PLA+ HS" for a colour stocked in another grade
  const colorLabel = (c) => (c.grade ? `${c.name} (${c.grade})` : c.name);

  // Remember clicks made while the 3D engine is still downloading
  let ready = false;
  const pending = [];
  const whenReady = (fn) => (...a) => { if (ready) fn(...a); else { pending.push(() => fn(...a)); UI.toast('Loading the 3D engine…'); } };
  const pickFiles = () => el.file.click();
  el.browse.addEventListener('click', pickFiles);
  el.add.addEventListener('click', pickFiles);
  el.file.addEventListener('change', whenReady(() => handleFiles(el.file.files)));
  el.sample.addEventListener('click', whenReady(() => addSample()));
  document.addEventListener('v3:sample', whenReady((e) => addSample(e.detail)));

  /* ---------- Load 3D engine ---------- */
  let THREE, OrbitControls, STLLoader, OBJLoader, parse3MF, mergeGeometries, RoomEnvironment, unzipSync;
  try {
    [THREE, { OrbitControls }, { STLLoader }, { OBJLoader }, { parse3MF }, { mergeGeometries }, { RoomEnvironment }, { unzipSync }] = await Promise.all([
      import('three'),
      import('three/addons/controls/OrbitControls.js'),
      import('three/addons/loaders/STLLoader.js'),
      import('three/addons/loaders/OBJLoader.js'),
      import('./threemf.js'),
      import('three/addons/utils/BufferGeometryUtils.js'),
      import('three/addons/environments/RoomEnvironment.js'),
      import('three/addons/libs/fflate.module.js'),
    ]);
  } catch (err) {
    console.error('[V3nom] Quote engine failed to load', err);
    $('h3', el.drop).textContent = 'The 3D engine could not load';
    $('p', el.drop).textContent = 'Please check your internet connection and refresh. You can still send us your files on WhatsApp or email.';
    el.browse.disabled = el.sample.disabled = true;
    pending.length = 0;
    return;
  }
  const shapes = window.V3Shapes(THREE, mergeGeometries);

  /* ==========================================================================
     VIEWER
     ========================================================================== */
  // Pricing and checks still work without WebGL; only the 3D preview is lost.
  let renderer = null;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); }
  catch (err) { console.warn('[V3nom] WebGL unavailable, 3D preview disabled'); }
  if (renderer) {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.localClippingEnabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  el.canvasWrap.appendChild(renderer.domElement);
  } else {
    el.canvasWrap.innerHTML = '<p class="viewer__nogl">3D preview is not available in this browser. Your price and checks below still work.</p>';
  }

  const scene = new THREE.Scene();
  if (renderer) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  }
  scene.add(new THREE.HemisphereLight(0xe6fff0, 0x0a0f0c, 0.55));
  const key = new THREE.DirectionalLight(0xffffff, 1.7); key.position.set(200, 400, 260); scene.add(key);
  const rim = new THREE.DirectionalLight(0xa3ff12, 0.9); rim.position.set(-300, 160, -220); scene.add(rim);

  const camera = new THREE.PerspectiveCamera(38, 1, 0.5, 20000);
  camera.position.set(260, 200, 300);
  const controls = new OrbitControls(camera, renderer ? renderer.domElement : el.canvasWrap);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 1.1;
  controls.maxPolarAngle = Math.PI * 0.94;

  // build plate
  const plateGroup = new THREE.Group();
  scene.add(plateGroup);
  let volBox = null;
  function buildPlate() {
    if (volBox) return;
    plateGroup.children.slice().forEach((c) => { plateGroup.remove(c); c.geometry?.dispose(); c.material?.dispose(); });
    const bv = CFG.buildVolume;
    const W = bv.x, D = bv.y, H = bv.z;
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(W + 14, 3, D + 14),
      new THREE.MeshStandardMaterial({ color: 0x0c110f, metalness: 0.6, roughness: 0.45 }),
    );
    base.position.y = -1.55;
    const pts = [];
    for (let x = -W / 2; x <= W / 2 + 0.01; x += 10) pts.push(x, 0.03, -D / 2, x, 0.03, D / 2);
    for (let z = -D / 2; z <= D / 2 + 0.01; z += 10) pts.push(-W / 2, 0.03, z, W / 2, 0.03, z);
    const gridGeo = new THREE.BufferGeometry();
    gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const grid = new THREE.LineSegments(gridGeo, new THREE.LineBasicMaterial({ color: 0xa3ff12, transparent: true, opacity: 0.1 }));
    const borderGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(W, D).rotateX(-Math.PI / 2));
    const border = new THREE.LineSegments(borderGeo, new THREE.LineBasicMaterial({ color: 0xa3ff12, transparent: true, opacity: 0.55 }));
    border.position.y = 0.04;
    volBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(W, H, D).translate(0, H / 2, 0)),
      new THREE.LineBasicMaterial({ color: 0xa3ff12, transparent: true, opacity: 0.07 }),
    );
    plateGroup.add(base, grid, border, volBox);
  }
  buildPlate('FDM');

  // model meshes
  const clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6);
  const modelMat = new THREE.MeshPhysicalMaterial({
    color: 0xa3ff12, metalness: 0.12, roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.35, clippingPlanes: [clip],
  });
  const innerMat = new THREE.MeshBasicMaterial({ color: 0xa3ff12, side: THREE.BackSide, clippingPlanes: [clip] });
  const modelGroup = new THREE.Group();
  scene.add(modelGroup);
  let outerMesh = null, innerMesh = null;
  const bbox = new THREE.Box3();
  const bboxHelper = new THREE.Box3Helper(bbox, 0xa3ff12);
  bboxHelper.material.transparent = true;
  bboxHelper.material.opacity = 0.35;
  bboxHelper.visible = false;
  scene.add(bboxHelper);

  const view = { overhang: false, wire: false, reveal: 1, layer: 1 };

  function resize() {
    const r = el.viewer.getBoundingClientRect();
    if (!renderer || !r.width || !r.height) return;
    renderer.setSize(r.width, r.height, false);
    camera.aspect = r.width / r.height;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(el.viewer);
  resize();

  let visible = false, looping = false;
  new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) startLoop(); }).observe(el.viewer);
  function startLoop() {
    if (looping || !renderer) return;
    looping = true;
    const tick = () => {
      if (!visible) { looping = false; return; }
      controls.update();
      renderer.render(scene, camera);
      requestAnimationFrame(tick);
    };
    tick();
  }

  function fitCamera(animate) {
    if (!outerMesh) return;
    const size = bbox.getSize(new THREE.Vector3());
    const center = bbox.getCenter(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, 5);
    // use whichever field of view is narrower, so models also fit portrait (phone) viewers
    const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
    const half = Math.min(vHalf, Math.atan(Math.tan(vHalf) * camera.aspect));
    const dist = (radius / Math.sin(half)) * 1.05;
    const dir = new THREE.Vector3(1, 0.72, 1.2).normalize();
    const pos = center.clone().add(dir.multiplyScalar(dist));
    camera.near = Math.max(dist / 200, 0.1);
    camera.far = dist * 60;
    camera.updateProjectionMatrix();
    controls.minDistance = radius * 0.6;
    controls.maxDistance = dist * 5;
    if (animate && window.gsap && !UI.reduced) {
      gsap.to(camera.position, { x: pos.x, y: pos.y, z: pos.z, duration: 1.1, ease: 'expo.out' });
      gsap.to(controls.target, { x: center.x, y: center.y, z: center.z, duration: 1.1, ease: 'expo.out' });
    } else {
      camera.position.copy(pos);
      controls.target.copy(center);
    }
  }

  function updateClip() {
    if (!outerMesh) return;
    const h = bbox.max.y;
    const v = Math.min(view.reveal, view.layer);
    clip.constant = v >= 0.999 ? 1e6 : h * v + 0.001;
  }

  /* ==========================================================================
     GEOMETRY: parse + analyse
     ========================================================================== */
  function positionsOnly(geo) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const a = g.getAttribute('position');
    const arr = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) { arr[i * 3] = a.getX(i); arr[i * 3 + 1] = a.getY(i); arr[i * 3 + 2] = a.getZ(i); }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    return out;
  }
  function collectMeshes(root) {
    root.updateMatrixWorld(true);
    const list = [];
    root.traverse((o) => {
      if (o.isMesh && o.geometry && o.geometry.getAttribute('position')) {
        const g = positionsOnly(o.geometry);
        g.applyMatrix4(o.matrixWorld);
        list.push(g);
      }
    });
    return list;
  }

  function geoFrom(positions) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return g;
  }

  // → { geo, bodies: body number per triangle (or null), colours: colours stored in the file (or null) }
  async function parseFile(file) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (ext === '3mf') {
      const r = parse3MF(await file.arrayBuffer(), unzipSync);
      const geo = geoFrom(r.positions).rotateX(-Math.PI / 2);
      let colours = null;
      if (r.colours) {
        const own = r.colours.split ? geoFrom(r.colours.positions).rotateX(-Math.PI / 2) : null; // painted triangles are subdivided
        colours = { hexes: r.colours.hexes, slots: r.colours.slots, geo: own };
      }
      return { geo, bodies: r.bodyCount > 1 ? r.bodies : null, colours };
    }
    let list = [];
    if (ext === 'stl') {
      const g = new STLLoader().parse(await file.arrayBuffer());
      g.rotateX(-Math.PI / 2);
      list = [positionsOnly(g)];
    } else if (ext === 'obj') {
      list = collectMeshes(new OBJLoader().parse(await file.text()));
    }
    list = list.filter((g) => g.getAttribute('position').count >= 3);
    if (!list.length) throw new Error('No mesh data found');
    if (list.length === 1) return { geo: list[0], bodies: null, colours: null };
    const bodies = new Uint16Array(list.reduce((n, g) => n + g.getAttribute('position').count / 3, 0));
    let at = 0;
    list.forEach((g, i) => { const n = g.getAttribute('position').count / 3; bodies.fill(i, at, at + n); at += n; });
    return { geo: mergeGeometries(list), bodies, colours: null };
  }

  function centerOnPlate(geo) {
    geo.computeBoundingBox();
    const b = geo.boundingBox;
    geo.translate(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  }

  // Volume + surface area (orientation independent). Fixes inside-out meshes.
  function analyseInvariant(geo) {
    const p = geo.attributes.position.array;
    let vol = 0, area = 0;
    for (let i = 0; i < p.length; i += 9) {
      const ax = p[i], ay = p[i + 1], az = p[i + 2];
      const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
      const cx = p[i + 6], cy = p[i + 7], cz = p[i + 8];
      vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
      const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      area += Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
    }
    const flipped = vol < 0;
    if (flipped) { flipFaces(geo); vol = -vol; }
    return { vol, area, tris: p.length / 9, flipped };
  }
  function flipFaces(geo) {
    const p = geo.attributes.position.array;
    for (let i = 0; i < p.length; i += 9) {
      for (let k = 0; k < 3; k++) { const t = p[i + 3 + k]; p[i + 3 + k] = p[i + 6 + k]; p[i + 6 + k] = t; }
    }
    geo.attributes.position.needsUpdate = true;
  }

  // Watertightness: weld vertices, count how many faces share each edge.
  function analyseTopology(geo) {
    const p = geo.attributes.position.array;
    const nv = p.length / 3, nt = nv / 3;
    if (nt > 2000000) return { skipped: true };
    const ids = new Uint32Array(nv);
    const map = new Map();
    let next = 0;
    for (let i = 0; i < nv; i++) {
      const k = Math.round(p[i * 3] * 1000) + ',' + Math.round(p[i * 3 + 1] * 1000) + ',' + Math.round(p[i * 3 + 2] * 1000);
      let id = map.get(k);
      if (id === undefined) { id = next++; map.set(k, id); }
      ids[i] = id;
    }
    const N = next, edges = new Map();
    const add = (u, v) => { const k = u < v ? u * N + v : v * N + u; edges.set(k, (edges.get(k) || 0) + 1); };
    let degenerate = 0;
    for (let t = 0; t < nt; t++) {
      const a = ids[t * 3], b = ids[t * 3 + 1], c = ids[t * 3 + 2];
      if (a === b || b === c || a === c) { degenerate++; continue; }
      add(a, b); add(b, c); add(c, a);
    }
    // separate shells: triangles connected through shared vertices
    const parent = new Uint32Array(N).map((_, i) => i);
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    for (let t = 0; t < nt; t++) {
      const a = find(ids[t * 3]);
      parent[find(ids[t * 3 + 1])] = a;
      parent[find(ids[t * 3 + 2])] = a;
    }
    const shells = new Uint32Array(nt);
    for (let t = 0; t < nt; t++) shells[t] = find(ids[t * 3]);

    let open = 0, nonManifold = 0;
    edges.forEach((c) => { if (c === 1) open++; else if (c > 2) nonManifold++; });
    return { verts: N, open, nonManifold, degenerate, watertight: open === 0 && nonManifold === 0, shells };
  }

  // Turn body or shell numbers into 0..n-1, biggest first. Inner cavities belong to the
  // part around them, so shells facing inwards are merged into the biggest part.
  const MAX_BODIES = 24;
  function findBodies(geo, labels) {
    if (!labels) return null;
    const p = geo.attributes.position.array, vols = new Map();
    for (let t = 0, i = 0; t < labels.length; t++, i += 9) {
      const v = (p[i] * (p[i + 4] * p[i + 8] - p[i + 5] * p[i + 7]) - p[i + 1] * (p[i + 3] * p[i + 8] - p[i + 5] * p[i + 6]) + p[i + 2] * (p[i + 3] * p[i + 7] - p[i + 4] * p[i + 6])) / 6;
      vols.set(labels[t], (vols.get(labels[t]) || 0) + v);
      if (vols.size > 5000) return null;
    }
    const order = [...vols].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k]) => k);
    if (order.length < 2 || order.length > MAX_BODIES) return null;
    const rank = new Map(order.map((k, i) => [k, i]));
    const slots = new Uint16Array(labels.length);
    for (let t = 0; t < labels.length; t++) slots[t] = rank.get(labels[t]) || 0;
    return { count: order.length, slots };
  }

  // Wall thickness: from random points on the surface, shoot a ray into the part and
  // measure the distance to the opposite wall. A sample, not an exhaustive check.
  function analyseWalls(geo) {
    const p = geo.attributes.position.array;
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
  function analyseOrient(geo) {
    geo.computeBoundingBox();
    const b = geo.boundingBox, minY = b.min.y;
    const p = geo.attributes.position.array;
    const nt = p.length / 9;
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
      else if (dirY < -c45 && low > 0.25) {
        flags[t] = 1;
        overArea += area;
        overVol += area * -dirY * ((ay + by + cy) / 3 - minY);
      }
    }
    return { size: b.getSize(new THREE.Vector3()), overArea, overVol, bedArea, flags };
  }

  function overhangColors(part) {
    if (part.colorsFor === part.orient) return;
    const nt = part.orient.flags.length;
    const col = new Float32Array(nt * 9);
    const base = [0.62, 0.68, 0.65], hot = [1, 0.23, 0.42];
    for (let t = 0; t < nt; t++) {
      const c = part.orient.flags[t] ? hot : base;
      for (let v = 0; v < 3; v++) col.set(c, t * 9 + v * 3);
    }
    part.geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    part.colorsFor = part.orient;
  }

  /* ==========================================================================
     PRICING
     ========================================================================== */
  const scaleOf = (part) => (part.s.scale / 100) * part.s.unit;

  /* ---------- Multicolour ----------
     part.s.multi   null (single colour), 'file', 'parts' or 'height'
     part.s.fileMap / partMap   stock colour chosen for each file colour / body
     part.s.bands   colour changes above the base colour: [{ h: mm, color }]
     OTHER means "a colour you do not stock": that part is quoted by hand. */
  const OTHER = 'other';
  const MC = CFG.pricing.multicolor;
  const MAX_COLOURS = MC.tiers[MC.tiers.length - 1].max;
  const canMulti = (m) => m.multicolor > 0 && m.colors.length > 1;
  const stockColour = (m, name) => m.colors.find((c) => c.name === name) || null;
  const colourText = (m, name) => { const c = stockColour(m, name); return c ? colorLabel(c) : 'Not in stock'; };

  const labCache = new Map();
  function lab(hex) {
    if (!labCache.has(hex)) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.substr(i, 2), 16) / 255).map((v) => (v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92));
      const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
      const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
      labCache.set(hex, [116 * y - 16, 500 * (x - y), 200 * (y - z)]);
    }
    return labCache.get(hex);
  }
  function nearest(m, hex) {
    const a = lab(hex);
    return m.colors.map((c) => { const b = lab(c.hex); return { name: c.name, d: Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) }; }).sort((x, y) => x.d - y.d)[0];
  }
  const CLOSE = 18; // colour difference small enough to accept without asking

  function mapFileColours(part) {
    const m = matById(part.s.material);
    const picks = part.colours.hexes.map((h) => nearest(m, h));
    part.s.fileMap = picks.map((x) => x.name);
    // the customer confirms whenever a colour is not a close match, or two file colours became one
    part.s.confirmed = picks.every((x) => x.d <= CLOSE) && new Set(part.s.fileMap).size === picks.length;
  }
  const colourSources = (part) => [
    part.colours && part.colours.hexes.length <= MAX_COLOURS && { id: 'file', label: 'From file' },
    part.bodies && { id: 'parts', label: 'By part' },
    { id: 'height', label: 'By height' },
  ].filter(Boolean);
  function setMulti(part, mode) {
    const m = matById(part.s.material), s = part.s;
    s.multi = mode && canMulti(m) ? mode : null;
    const second = m.colors.find((c) => c.name !== s.color) || m.colors[0];
    if (s.multi === 'file' && !s.fileMap) mapFileColours(part);
    if (s.multi === 'parts' && !s.partMap) s.partMap = Array.from({ length: part.bodies.count }, (_, i) => (i ? second.name : s.color));
    if (s.multi === 'height' && !s.bands) s.bands = [{ h: part.orient.size.y * scaleOf(part) / 2, color: second.name }];
    ensureTwoColours(part);
  }
  // never open multicolour with everything in one colour
  function ensureTwoColours(part) {
    const s = part.s;
    if (s.multi === 'file' || !s.multi || new Set(slotNames(part)).size > 1) return;
    const other = matById(s.material).colors.find((c) => c.name !== slotNames(part)[0]).name;
    if (s.multi === 'height') s.bands[0].color = other; else s.partMap[1] = other;
  }
  function remapMaterial(part, before, previousColour) {
    const m = matById(part.s.material), s = part.s;
    // keep different colours different where the new material has enough of them
    const names = [...new Set([...(s.multi === 'parts' ? s.partMap : [previousColour]), ...(s.bands || []).map((x) => x.color), ...(s.partMap || [])])];
    const to = new Map(names.filter((n) => n === OTHER || stockColour(m, n)).map((n) => [n, n]));
    names.filter((n) => !to.has(n)).forEach((n) => {
      const used = new Set(to.values()), old = stockColour(before, n);
      const free = m.colors.filter((c) => !used.has(c.name));
      to.set(n, nearest({ colors: free.length ? free : m.colors }, old ? old.hex : m.colors[0].hex).name);
    });
    const swap = (name) => to.get(name);
    if (!stockColour(m, s.color) || s.multi === 'height') s.color = s.bands || s.partMap ? to.get(previousColour) || m.colors[0].name : m.colors[0].name;
    if (s.partMap) s.partMap = s.partMap.map(swap);
    if (s.bands) s.bands.forEach((b) => { b.color = swap(b.color); });
    if (s.fileMap) mapFileColours(part);
    if (!canMulti(m)) s.multi = null;
  }
  const sortedBands = (part) => part.s.bands.slice().sort((a, b) => a.h - b.h);
  const slotNames = (part) => (part.s.multi === 'file' ? part.s.fileMap : part.s.multi === 'parts' ? part.s.partMap : [part.s.color, ...sortedBands(part).map((b) => b.color)]);

  function multiInfo(part, m) {
    // a file with more colours than we price automatically always goes to a manual quote
    if (!part.s.multi) return null;
    const names = [...new Set(slotNames(part))];
    const tier = MC.tiers.find((t) => names.length <= t.max);
    const manual = names.includes(OTHER) || !tier;
    return { names, count: names.length, manual, fee: manual || names.length < 2 ? 0 : tier.fee * m.multicolor };
  }

  // Rough number of filament swaps, for the studio: how many colours appear in each layer.
  function countSwaps(part, layer) {
    if (part.s.multi === 'height') { const n = slotNames(part); return n.slice(1).filter((x, i) => x !== n[i]).length; }
    const { geo, slots } = colouredGeo(part);
    const names = slotNames(part), ids = names.map((n) => names.indexOf(n));
    const p = geo.attributes.position.array, s = scaleOf(part);
    const layers = Math.min(20000, Math.ceil((part.orient.size.y * s) / layer));
    const seen = new Uint32Array(layers);
    for (let t = 0, i = 0; t < slots.length; t++, i += 9) {
      const lo = Math.min(p[i + 1], p[i + 4], p[i + 7]) * s / layer, hi = Math.max(p[i + 1], p[i + 4], p[i + 7]) * s / layer;
      const bit = 1 << ids[slots[t]];
      for (let l = Math.max(0, Math.floor(lo + 0.01)); l < Math.min(layers, Math.max(Math.ceil(hi - 0.01), Math.floor(lo + 0.01) + 1)); l++) seen[l] |= bit;
    }
    let swaps = 0, prev = 0;
    seen.forEach((v) => { let n = 0; for (let x = v; x; x &= x - 1) n++; if (n) { swaps += n - 1 + (prev && !(prev & v) ? 1 : 0); prev = v; } });
    return swaps;
  }

  function calcPart(part) {
    const m = matById(part.s.material);
    const q = CFG.qualities.find((x) => x.id === part.s.quality) || CFG.qualities.find((x) => x.id === 'standard');
    const s = scaleOf(part);
    const vol = (part.inv.vol * s ** 3) / 1000;            // cm³
    const area = (part.inv.area * s ** 2) / 100;           // cm²
    const size = part.orient.size.clone().multiplyScalar(s); // mm
    const layers = Math.max(1, Math.ceil(size.y / q.layer));
    const supportCm3 = ((part.orient.overVol * s ** 3) / 1000) * 0.12;
    const shell = Math.min(vol, area * 0.16);              // ~1.6 mm walls / top / bottom
    const infill = Math.max(0, vol - shell) * (part.s.infill / 100);
    const matCm3 = shell + infill + supportCm3;
    const flow = 14 * (q.layer / 0.2);                     // cm³ per hour
    const baseHours = matCm3 / flow + (layers * 3) / 3600 + 0.05;
    const grams = matCm3 * m.density * 1.03;
    const qty = part.s.qty;
    const material = grams * m.pricePerGram * qty;
    const multi = multiInfo(part, m);
    const isMulti = !!multi && (multi.count > 1 || multi.manual);
    const hours = baseHours * (isMulti ? MC.timeFactor : 1);   // the fee already covers the extra time
    const machine = baseHours * CFG.pricing.machineRate * qty;
    const fin = finishById(part.s.finish);
    const finish = (material + machine) * (fin.mult - 1);
    const gross = material + machine + finish;
    const tier = CFG.pricing.bulkDiscounts.slice().sort((a, b) => b.min - a.min).find((d) => qty >= d.min);
    const discount = tier ? gross * tier.off : 0;
    const fee = multi ? multi.fee * qty : 0;
    const manual = !!multi && multi.manual;
    const total = gross - discount + fee;
    return {
      multi: isMulti ? multi : null, fee, manual, m, color: colorOf(part), q, s, vol, area, size, layers, grams, hours, material, machine, finish, discount, total,
      discountPct: tier ? tier.off : 0, machineHours: hours * qty,
    };
  }

  function checksFor(part, c) {
    const list = [];
    let score = 100;
    const ok = (t, d) => list.push({ lvl: 'ok', t, d });
    const warn = (t, d) => list.push({ lvl: 'warn', t, d });
    const bad = (t, d) => list.push({ lvl: 'bad', t, d });

    const bv = CFG.buildVolume;
    const dims = [c.size.x, c.size.z, c.size.y];
    const direct = c.size.x <= bv.x && c.size.z <= bv.y && c.size.y <= bv.z;
    const sd = dims.slice().sort((a, b) => a - b), sb = [bv.x, bv.y, bv.z].sort((a, b) => a - b);
    const anyFit = sd.every((d, i) => d <= sb[i]);
    part.fits = direct ? 'yes' : anyFit ? 'rotate' : 'no';
    if (direct) ok('Fits the build volume', `${bv.x} × ${bv.y} × ${bv.z} mm printer`);
    else if (anyFit) { score -= 8; warn('Fits when re-oriented', 'Use the rotate tools, or we will orient it for you.'); }
    else { score -= 35; bad('Larger than the build volume', 'We can split it into sections and bond them. Price confirmed after review.'); }

    const t = part.topo;
    if (t.skipped) warn('Mesh check skipped', 'Very large file. We will inspect it manually.');
    else if (t.watertight) ok('Watertight mesh', `${fmtInt(t.verts)} vertices, no holes or open edges`);
    else {
      if (t.open > 0) {
        score -= t.open > 60 ? 25 : 10;
        (t.open > 60 ? bad : warn)('Holes / open edges found', `${fmtInt(t.open)} open edges. We will repair it before printing.`);
      }
      if (t.nonManifold > 0) { score -= 8; warn('Non-manifold edges', `${fmtInt(t.nonManifold)} edges shared by 3+ faces.`); }
    }

    const ratio = part.inv.area ? part.orient.overArea / part.inv.area : 0;
    const pct = (ratio * 100).toFixed(ratio < 0.1 ? 1 : 0);
    if (ratio > 0.2) { score -= 15; warn('Heavy overhangs', `${pct}% of the surface needs support. Try rotating the model.`); }
    else if (ratio > 0.03) { score -= 4; warn('Supports required', `${pct}% overhang area. Support material is included in the price.`); }
    else ok('Minimal overhangs', 'Prints with little or no support material');

    const limit = CFG.minWall;
    if (part.walls) {
      const lim = (limit * 0.98) / c.s;
      const thin = part.walls.filter((w) => w < lim).length / part.walls.length;
      if (thin >= 0.03) {
        const thinnest = part.walls[Math.floor(part.walls.length * 0.01)] * c.s;
        const text = `About ${Math.max(1, Math.round(thin * 100))}% of the surface is thinner than ${limit} mm (down to ~${thinnest.toFixed(2)} mm). Thicken it or scale the model up.`;
        if (thin > 0.25) { score -= 40; bad('Walls too thin to print', text); }
        else { score -= 15; warn('Some thin walls', text); }
      } else ok('Wall thickness looks good', `Sampled walls are ${limit} mm or thicker`);
    } else warn('Wall check skipped', 'Very dense mesh. We will check the walls manually.');

    const minDim = Math.min(...dims), maxDim = Math.max(...dims);
    if (maxDim < 4) { score -= 22; bad('Model is extremely small', `Only ${maxDim.toFixed(2)} mm across. Are your file units cm or inches? Change "File units".`); }
    else if (minDim < limit && !part.walls) { score -= 15; warn('Very thin features', `Thinnest dimension is ${minDim.toFixed(2)} mm and may be fragile.`); }
    else if (maxDim > 1500) { score -= 5; warn('Unusually large model', 'Is your file in mm? If it was exported in inches, check "File units".'); }

    if (part.orient.bedArea * c.s ** 2 < 40) {
      score -= 6;
      warn('Small contact with the bed', 'A brim or supports will be added for a stable print.');
    }
    if (part.inv.tris > 1500000) warn('Very dense mesh', `${fmtInt(part.inv.tris)} triangles. Detail beyond 0.05 mm won't be visible.`);

    score = Math.max(5, Math.min(100, Math.round(score)));
    const lvl = list.some((x) => x.lvl === 'bad') ? 'bad' : list.some((x) => x.lvl === 'warn') ? 'warn' : 'ok';
    return { list, score, lvl };
  }

  /* ==========================================================================
     STATE
     ========================================================================== */
  const state = { parts: [], activeId: null, express: false, defaultMaterial: CFG.materials[0].id };
  let uid = 0;
  const active = () => state.parts.find((p) => p.id === state.activeId) || null;

  function defaultSettings(materialId) {
    const m = matById(materialId || state.defaultMaterial);
    const qs = CFG.qualities;
    return {
      material: m.id, color: m.colors[0].name, quality: (qs.find((q) => q.id === 'standard') || qs[0]).id,
      infill: 20, finish: CFG.finishes[0].id, scale: 100, unit: 1, qty: 1,
      multi: null, fileMap: null, partMap: null, bands: null, confirmed: true,
    };
  }

  function showLoading(text) { el.loading.hidden = false; el.loadingText.textContent = text; }
  function hideLoading() { el.loading.hidden = true; }

  async function ingest(name, geo, opts = {}) {
    const colours = opts.colours || null;
    centerOnPlate(geo);
    const inv = analyseInvariant(geo);
    geo.computeVertexNormals();
    if (colours && colours.geo) {
      centerOnPlate(colours.geo);
      if (inv.flipped) flipFaces(colours.geo);
      colours.geo.computeVertexNormals();
    }
    showLoading('CHECKING MESH INTEGRITY…');
    await nextFrame();
    const topo = analyseTopology(geo);
    const bodies = findBodies(geo, opts.bodies) || findBodies(geo, topo.shells);
    topo.shells = null;
    const orient = analyseOrient(geo);
    showLoading('CHECKING WALL THICKNESS…');
    await nextFrame();
    const walls = analyseWalls(geo);
    const part = { id: ++uid, name, geo, inv, topo, orient, walls, bodies, colours, colorsFor: null, cutGeo: null, s: defaultSettings(opts.material) };
    if (opts.color) part.s.color = opts.color;
    if (colours) {
      if (!canMulti(matById(part.s.material))) part.s.material = CFG.materials.find(canMulti).id;
      if (!stockColour(matById(part.s.material), part.s.color)) part.s.color = matById(part.s.material).colors[0].name;
      if (colours.hexes.length > MAX_COLOURS) UI.toast(`This file has ${colours.hexes.length} colours. Send it to us for a manual quote.`, true);
      else setMulti(part, 'file');
    }
    state.parts.push(part);
    // gentle unit guess for tiny models (common with files exported in cm / inches)
    const maxDim = Math.max(orient.size.x, orient.size.y, orient.size.z);
    if (maxDim < 4 && maxDim > 0) UI.toast(`"${name}" is only ${maxDim.toFixed(2)} mm. Check the file units.`, true);
    selectPart(part.id, true);
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    let added = 0;
    for (const f of files) {
      const ext = f.name.split('.').pop().toLowerCase();
      if (!ACCEPT.includes(ext)) { UI.toast(`${f.name}: please upload STL, OBJ or 3MF`, true); continue; }
      if (f.size > MAX_BYTES) { UI.toast(`${f.name} is over 200 MB. Send it via email instead.`, true); continue; }
      showLoading(`READING ${f.name.toUpperCase()}…`);
      await nextFrame();
      try {
        const { geo, bodies, colours } = await parseFile(f);
        showLoading('ANALYSING GEOMETRY…');
        await nextFrame();
        await ingest(f.name, geo, { bodies, colours });
        added++;
      } catch (err) {
        console.error(err);
        UI.toast(`Couldn't read ${f.name}. Is it a valid ${ext.toUpperCase()} file?`, true);
      }
    }
    hideLoading();
    el.file.value = '';
    if (added) UI.toast(added === 1 ? 'Model analysed. Configure your print →' : `${added} models analysed`);
  }

  const SAMPLES = ['bracket', 'gear', 'vase', 'pawn', 'knot', 'lattice'];
  let sampleIdx = 0;
  async function addSample(keyName) {
    const k = keyName || SAMPLES[sampleIdx++ % SAMPLES.length];
    const meta = shapes.meta[k];
    showLoading('GENERATING SAMPLE…');
    await nextFrame();
    const geo = positionsOnly(shapes[k]());
    await ingest(`${meta.name}.stl`, geo, { material: meta.material, color: meta.color });
    hideLoading();
  }

  function removePart(id) {
    const i = state.parts.findIndex((p) => p.id === id);
    if (i < 0) return;
    const [p] = state.parts.splice(i, 1);
    if (state.activeId === id) {
      const next = state.parts[Math.min(i, state.parts.length - 1)];
      state.activeId = null;
      if (next) selectPart(next.id, true);
      else clearViewer();
    }
    setTimeout(() => { p.geo.dispose(); p.cutGeo?.dispose(); p.colours?.geo?.dispose(); }, 100);
    renderAll();
  }

  function clearViewer() {
    if (outerMesh) { modelGroup.remove(outerMesh, innerMesh); outerMesh = innerMesh = null; }
    bboxHelper.visible = false;
  }

  /* ---------- Viewer sync ---------- */
  function displayColor(hex) {
    const c = new THREE.Color(hex);
    const lum = c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;
    if (lum < 0.02) c.set('#22282a');
    return c;
  }
  // Geometry plus a slot number per triangle for the current multicolour mode
  function colouredGeo(part) {
    if (part.s.multi === 'file') return { geo: part.colours.geo || part.geo, slots: part.colours.slots };
    if (part.s.multi === 'parts') return { geo: part.geo, slots: part.bodies.slots };
    const cut = cutByHeight(part.geo.attributes.position.array, sortedBands(part).map((b) => b.h / scaleOf(part)));
    part.cutGeo?.dispose();
    part.cutGeo = geoFrom(cut.positions);
    part.cutGeo.computeVertexNormals();
    part.cutGeo.computeBoundingBox();
    part.cutGeo.computeBoundingSphere();
    return { geo: part.cutGeo, slots: cut.slots };
  }
  // Split triangles that cross a colour change, so the edge between colours is sharp
  function cutByHeight(src, heights) {
    let tris = src, slots = new Uint16Array(src.length / 9);
    heights.forEach((h, band) => {
      const out = [], tag = [];
      const chunks = [];
      const flush = () => { chunks.push([Float32Array.from(out), Uint16Array.from(tag)]); out.length = tag.length = 0; };
      const tri = (a, b, c, s) => { out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); tag.push(s); };
      const lerp = (a, b) => { const t = (h - a[1]) / (b[1] - a[1]); return [a[0] + (b[0] - a[0]) * t, h, a[2] + (b[2] - a[2]) * t]; };
      for (let t = 0, i = 0; t < slots.length; t++, i += 9) {
        const v = [[tris[i], tris[i + 1], tris[i + 2]], [tris[i + 3], tris[i + 4], tris[i + 5]], [tris[i + 6], tris[i + 7], tris[i + 8]]];
        const up = v.map((q) => q[1] > h), n = up.filter(Boolean).length;
        if (n === 0 || (n < 3 && Math.max(v[0][1], v[1][1], v[2][1]) - h < 1e-6)) tri(...v, slots[t]);
        else if (n === 3) tri(...v, band + 1);
        else {
          const k = up.indexOf(n === 1), a = v[k], b = v[(k + 1) % 3], c = v[(k + 2) % 3]; // a is alone on its side
          const ab = lerp(a, b), ac = lerp(a, c);
          const alone = n === 1 ? band + 1 : slots[t], rest = n === 1 ? slots[t] : band + 1;
          tri(a, ab, ac, alone); tri(ab, b, c, rest); tri(ab, c, ac, rest);
        }
        if (tag.length > 60000) flush();
      }
      flush();
      const total = chunks.reduce((n, c) => n + c[1].length, 0);
      tris = new Float32Array(total * 9); slots = new Uint16Array(total);
      let at = 0;
      chunks.forEach(([p, s]) => { tris.set(p, at * 9); slots.set(s, at); at += s.length; });
    });
    return { positions: tris === src ? src.slice() : tris, slots };
  }
  let shownSlots = null; // slots of the geometry on screen, used when the model is clicked
  function paintSlots(part) {
    const m = matById(part.s.material);
    const { geo, slots } = colouredGeo(part);
    const rgb = slotNames(part).map((n) => { const c = stockColour(m, n); return c ? displayColor(c.hex) : new THREE.Color('#ff3bd0'); });
    const col = new Float32Array(slots.length * 9);
    for (let t = 0, i = 0; t < slots.length; t++) {
      const c = rgb[slots[t]] || rgb[0];
      for (let k = 0; k < 3; k++) { col[i++] = c.r; col[i++] = c.g; col[i++] = c.b; }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    part.colorsFor = null;
    shownSlots = slots;
    return geo;
  }
  function applyAppearance(part) {
    if (!outerMesh) return;
    let shown = part.geo;
    shownSlots = null;
    if (part.s.multi && !view.overhang) {
      shown = paintSlots(part);
      modelMat.vertexColors = true;
      modelMat.color.set(0xffffff);
    } else if (view.overhang) {
      overhangColors(part);
      modelMat.vertexColors = true;
      modelMat.color.set(0xffffff);
    } else {
      modelMat.vertexColors = false;
      modelMat.color.copy(displayColor(colorOf(part).hex));
    }
    outerMesh.geometry = innerMesh.geometry = shown;
    modelMat.roughness = 0.45;
    modelMat.wireframe = view.wire;
    innerMesh.visible = !view.wire;
    modelMat.needsUpdate = true;
    el.legend.hidden = !view.overhang;
  }
  function applyScale(part, refit, animate) {
    const s = scaleOf(part);
    modelGroup.scale.setScalar(s);
    modelGroup.updateMatrixWorld(true);
    bbox.copy(part.geo.boundingBox).applyMatrix4(modelGroup.matrixWorld);
    bboxHelper.visible = true;
    const c = part.calc;
    buildPlate();
    const fitColor = part.fits === 'no' ? 0xff3b6b : part.fits === 'rotate' ? 0xffb020 : 0xa3ff12;
    bboxHelper.material.color.setHex(fitColor);
    if (volBox) { volBox.material.color.setHex(fitColor); volBox.material.opacity = part.fits === 'yes' ? 0.07 : 0.35; }
    el.dims.innerHTML = `<b class="x">X</b> ${fmt1(c.size.x)} · <b class="y">Y</b> ${fmt1(c.size.z)} · <b class="z">Z</b> ${fmt1(c.size.y)} <span>mm</span>`;
    updateClip();
    if (refit) fitCamera(animate);
  }
  function showPart(part) {
    if (!outerMesh) {
      outerMesh = new THREE.Mesh(part.geo, modelMat);
      innerMesh = new THREE.Mesh(part.geo, innerMat);
      modelGroup.add(outerMesh, innerMesh);
    } else {
      outerMesh.geometry = part.geo;
      innerMesh.geometry = part.geo;
    }
    modelGroup.rotation.set(0, 0, 0);
    applyAppearance(part);
    applyScale(part, true, true);
    playReveal();
  }
  function playReveal() {
    if (!window.gsap || UI.reduced) { view.reveal = 1; updateClip(); return; }
    gsap.fromTo(view, { reveal: 0 }, { reveal: 1, duration: 1.6, ease: 'power2.inOut', onUpdate: updateClip, overwrite: true });
  }

  /* ==========================================================================
     RENDER UI
     ========================================================================== */
  function selectPart(id, refit) {
    if (id !== state.activeId) pickedSlot = -1;
    state.activeId = id;
    const part = active();
    if (!part) return;
    part.calc = calcPart(part);
    part.check = checksFor(part, part.calc);
    if (refit) showPart(part);
    renderAll();
  }

  function recalcAll() {
    state.parts.forEach((p) => { p.calc = calcPart(p); p.check = checksFor(p, p.calc); });
  }

  function renderAll() {
    recalcAll();
    const has = state.parts.length > 0;
    el.drop.classList.toggle('is-hidden', has);
    el.toolbar.hidden = el.layerWrap.hidden = el.dims.hidden = el.partsWrap.hidden = el.analysis.hidden = !has;
    el.config.classList.toggle('is-disabled', !has);
    el.config.inert = !has;
    el.drop.inert = has;
    [el.btnWa, el.btnMail, el.btnCopy].forEach((b) => { b.disabled = !has; });
    if (!has) el.legend.hidden = true;
    renderParts();
    renderConfig();
    renderAnalysis();
    renderSummary();
  }

  function thumbFill(p) {
    if (!p.calc.multi) return p.calc.color.hex;
    const n = p.calc.multi.names.map((x) => stockColour(p.calc.m, x)?.hex || '#ff3bd0');
    return `conic-gradient(${n.map((h, i) => `${h} ${(i / n.length) * 100}% ${((i + 1) / n.length) * 100}%`).join(', ')})`;
  }
  function renderParts() {
    el.parts.innerHTML = state.parts.map((p) => `
      <div class="part ${p.id === state.activeId ? 'is-active' : ''}" data-id="${p.id}" role="button" tabindex="0" aria-label="Select ${esc(p.name)}">
        <span class="part__status ${p.check.lvl}"></span>
        <span class="part__thumb" style="color:${p.calc.color.hex}"><i style="background:${thumbFill(p)}"></i></span>
        <span class="part__info">
          <span class="part__name">${esc(p.name)}</span>
          <span class="part__meta">${filament(p.calc)} · ×${p.s.qty} · <b>${p.calc.manual ? 'Manual quote' : UI.money(p.calc.total)}</b></span>
        </span>
        <button class="part__remove" data-remove="${p.id}" type="button" aria-label="Remove ${esc(p.name)}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      </div>`).join('');
  }

  /* --- config controls --- */
  // material chips (built once)
  CFG.materials.forEach((m) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip'; b.dataset.id = m.id; b.setAttribute('role', 'radio');
    b.textContent = m.name;
    b.addEventListener('click', () => setSetting('material', m.id));
    el.material.appendChild(b);
  });

  function buildSegmented(container, items, onPick) {
    container.innerHTML = '<span class="segmented__pill"></span>' + items.map((it) =>
      `<button type="button" role="radio" data-id="${it.id}">${it.label}${it.sub ? `<small>${it.sub}</small>` : ''}</button>`).join('');
    $$('button', container).forEach((b) => b.addEventListener('click', () => onPick(b.dataset.id)));
  }
  function syncSegmented(container, id) {
    const pill = $('.segmented__pill', container);
    $$('button', container).forEach((b) => {
      const on = b.dataset.id === id;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', on);
      if (on && pill) { pill.style.left = b.offsetLeft + 'px'; pill.style.width = b.offsetWidth + 'px'; }
    });
  }
  buildSegmented(el.finish, CFG.finishes.map((f) => ({ id: f.id, label: f.name, sub: f.mult > 1 ? `+${Math.round((f.mult - 1) * 100)}%` : 'incl.' })),
    (id) => setSetting('finish', id));

  buildSegmented(el.quality, CFG.qualities.map((q) => ({ id: q.id, label: q.layer.toFixed(2), sub: q.name })), (id) => setSetting('quality', id));

  buildSegmented(el.mode, [{ id: 'single', label: 'Single colour' }, { id: 'multi', label: 'Multicolour' }], (id) => {
    const p = active();
    if (!p) return;
    if (id === 'multi' && !canMulti(matById(p.s.material))) { UI.toast(multiReason(matById(p.s.material)), true); return; }
    updateMulti(p, () => setMulti(p, id === 'multi' ? p.lastMulti || colourSources(p)[0].id : null));
  });
  const multiReason = (m) => (m.multicolor ? `We stock ${m.name} in one colour only. Try PLA+ or PETG for multicolour.` : `Multicolour is not available in ${m.name}.`);

  // Run a colour change, then refresh price, preview and controls
  function updateMulti(p, change) {
    change();
    if (p.s.multi) p.lastMulti = p.s.multi;
    applyAppearance(p);
    renderAll();
  }

  const swatchRow = (m, chosen, slot) => `<div class="swatches swatches--sm" role="radiogroup" aria-label="Colour">${m.colors.map((c) =>
    `<button type="button" class="swatch${c.look ? ' is-' + c.look : ''}${c.name === chosen ? ' is-on' : ''}" role="radio" aria-checked="${c.name === chosen}" data-slot="${slot}" data-color="${c.name}" style="background-color:${c.hex}" title="${colorLabel(c)}" aria-label="${colorLabel(c)}"></button>`).join('')}<button type="button" class="swatch swatch--other${chosen === OTHER ? ' is-on' : ''}" role="radio" aria-checked="${chosen === OTHER}" data-slot="${slot}" data-color="${OTHER}" title="Another colour (manual quote)" aria-label="Another colour, manual quote">?</button></div>`;
  let pickedSlot = -1;

  function renderMulti(p) {
    const m = matById(p.s.material), s = p.s, info = multiInfo(p, m);
    const sources = colourSources(p);
    const row = (slot, title, sub, chosen, extra = '') => `<li class="multi__row${slot === pickedSlot ? ' is-picked' : ''}" data-row="${slot}"><div class="multi__head"><b>${title}</b><span class="mono">${sub}</span></div>${extra}${swatchRow(m, chosen, slot)}</li>`;
    let rows = '', help = '';
    if (s.multi === 'file') {
      help = 'Colours found in your file. Pick the stock colour for each one.';
      rows = p.colours.hexes.map((h, i) => row(i, `<i class="multi__dot" style="background:${h}"></i>File colour ${i + 1}`, `→ ${colourText(m, s.fileMap[i])}`, s.fileMap[i])).join('');
    } else if (s.multi === 'parts') {
      help = 'Click a part on the model to find it here, then pick its colour.';
      rows = s.partMap.map((n, i) => row(i, `Part ${i + 1}`, colourText(m, n), n)).join('');
    } else {
      const top = p.orient.size.y * scaleOf(p);
      help = 'The colour changes at the height you set, across the whole layer.';
      rows = row('base', 'From the bottom', colourText(m, s.color), s.color) + s.bands.map((b, i) =>
        row(i, `<label for="band-${i}">From height</label>`, colourText(m, b.color), b.color,
          `<div class="multi__height"><input type="range" class="range" data-band="${i}" min="0" max="1000" value="${Math.round((b.h / top) * 1000)}" style="--p:${(b.h / top) * 100}%" aria-label="Height of colour change ${i + 1}"><span class="input-group"><input type="number" id="band-${i}" data-band-mm="${i}" min="0" max="${top.toFixed(1)}" step="0.1" value="${b.h.toFixed(1)}" inputmode="decimal"><span>mm</span></span><button type="button" class="multi__remove" data-del="${i}" aria-label="Remove colour change ${i + 1}">✕</button></div>`)).join('');
    }
    const scroll = $('.multi__rows', el.multi)?.scrollTop || 0;
    el.multi.innerHTML = `
      ${sources.length > 1 ? `<div class="chips" role="radiogroup" aria-label="How to choose colours">${sources.map((x) => `<button type="button" class="chip${x.id === s.multi ? ' is-on' : ''}" role="radio" aria-checked="${x.id === s.multi}" data-source="${x.id}">${x.label}</button>`).join('')}</div>` : ''}
      <p class="field__hint">${help}</p>
      <ul class="multi__rows" data-lenis-prevent>${rows}</ul>
      ${s.multi === 'height' && s.bands.length < MAX_COLOURS - 1 ? '<button type="button" class="multi__add" data-add>+ Add a colour change</button>' : ''}
      ${s.multi === 'file' && !s.confirmed ? '<div class="multi__confirm"><span>Some colours are not an exact match. These are the closest we stock.</span><button type="button" class="chip is-on" data-confirm>Looks right</button></div>' : ''}
      <p class="multi__fee">${info.manual ? 'Uses a colour we do not stock. Send us the file and we will quote it by hand.'
        : info.count < 2 ? 'Pick at least two different colours.' : `${info.count} colours · <b>+${UI.money(info.fee)}</b> per print · takes about ${Math.round((MC.timeFactor - 1) * 100)}% longer`}</p>`;
    const list = $('.multi__rows', el.multi);
    if (list) list.scrollTop = scroll;
  }

  const setSlot = (p, slot, name) => {
    if (p.s.multi === 'file') { p.s.fileMap[+slot] = name; p.s.confirmed = true; }
    else if (p.s.multi === 'parts') p.s.partMap[+slot] = name;
    else if (slot === 'base') p.s.color = name;
    else p.s.bands[+slot].color = name;
  };
  el.multi.addEventListener('click', (e) => {
    const p = active(), b = e.target.closest('button');
    if (!p || !b) return;
    const d = b.dataset;
    if (d.source) updateMulti(p, () => { pickedSlot = -1; setMulti(p, d.source); });
    else if (d.color) {
      const focus = `[data-slot="${d.slot}"][data-color="${d.color}"]`;
      if (d.slot === 'base' && d.color === OTHER) { UI.toast('For another base colour, please send us the file for a manual quote.', true); return; }
      updateMulti(p, () => setSlot(p, d.slot, d.color));
      $(focus, el.multi)?.focus({ preventScroll: true });
    } else if (d.del !== undefined) updateMulti(p, () => { p.s.bands.splice(+d.del, 1); if (!p.s.bands.length) { p.s.bands = null; setMulti(p, null); } });
    else if (d.add !== undefined) {
      const top = p.orient.size.y * scaleOf(p), last = Math.max(...p.s.bands.map((x) => x.h));
      const m = matById(p.s.material), used = slotNames(p);
      updateMulti(p, () => p.s.bands.push({ h: (last + top) / 2, color: (m.colors.find((c) => !used.includes(c.name)) || m.colors[0]).name }));
    } else if (d.confirm !== undefined) updateMulti(p, () => { p.s.confirmed = true; });
  });
  const bandTo = (p, i, mm) => { const top = p.orient.size.y * scaleOf(p); p.s.bands[i].h = Math.max(top * 0.005, Math.min(top * 0.995, mm || 0)); };
  let bandFrame = 0;
  el.multi.addEventListener('input', (e) => {
    const p = active(), i = e.target.dataset.band;
    if (!p || i === undefined) return;
    const top = p.orient.size.y * scaleOf(p);
    bandTo(p, +i, (e.target.value / 1000) * top);
    e.target.style.setProperty('--p', e.target.value / 10 + '%');
    $(`[data-band-mm="${i}"]`, el.multi).value = p.s.bands[+i].h.toFixed(1);
    cancelAnimationFrame(bandFrame);
    bandFrame = requestAnimationFrame(() => applyAppearance(p)); // live preview while dragging
  });
  el.multi.addEventListener('change', (e) => {
    const p = active(), i = e.target.dataset.bandMm;
    if (!p) return;
    if (i !== undefined) updateMulti(p, () => bandTo(p, +i, parseFloat(e.target.value)));
    else if (e.target.dataset.band !== undefined) updateMulti(p, () => {});
  });

  // Click the model to find that part or colour in the list
  if (renderer) {
    const ray = new THREE.Raycaster();
    let down = null;
    renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
    renderer.domElement.addEventListener('pointerup', (e) => {
      const p = active();
      if (!p || !down || !shownSlots || p.s.multi === 'height' || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
      const r = renderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const hit = ray.intersectObject(outerMesh)[0];
      if (!hit) return;
      pickedSlot = shownSlots[hit.faceIndex];
      renderMulti(p);
      const list = $('.multi__rows', el.multi), li = $(`[data-row="${pickedSlot}"]`, el.multi);
      if (li) { list.scrollTop = li.offsetTop - list.offsetTop - 8; }
      const label = p.s.multi === 'file' ? `File colour ${pickedSlot + 1}` : `Part ${pickedSlot + 1}`;
      UI.toast(`${label} selected. Pick its colour under Configure.`);
    });
  }

  let builtColorsFor = null;

  function renderConfig() {
    const p = active();
    if (!p) {
      el.partName.textContent = 'No model loaded';
      $$('.chip', el.material).forEach((b) => b.classList.remove('is-on'));
      return;
    }
    const m = matById(p.s.material);
    el.partName.textContent = p.name;
    el.partName.title = p.name;
    $$('.chip', el.material).forEach((b) => { const on = b.dataset.id === m.id; b.classList.toggle('is-on', on); b.setAttribute('aria-checked', on); });
    el.materialHint.textContent = `${m.tagline}.`;

    if (builtColorsFor !== m.id) {
      builtColorsFor = m.id;
      el.colors.innerHTML = m.colors.map((c) =>
        `<button type="button" class="swatch${c.look ? ' is-' + c.look : ''}" role="radio" data-color="${c.name}" style="background-color:${c.hex}" title="${colorLabel(c)}" aria-label="${colorLabel(c)}"></button>`).join('');
    }
    $$('.swatch', el.colors).forEach((b) => { const on = b.dataset.color === p.s.color; b.classList.toggle('is-on', on); b.setAttribute('aria-checked', on); });
    const multi = !!p.s.multi;
    syncSegmented(el.mode, multi ? 'multi' : 'single');
    el.colorName.textContent = multi ? `${multiInfo(p, m).count} colour${multiInfo(p, m).count > 1 ? 's' : ''}` : colorLabel(p.calc.color);
    el.colors.hidden = multi;
    el.multi.hidden = !multi;
    if (multi) renderMulti(p);
    el.modeHint.textContent = !canMulti(m) ? multiReason(m)
      : p.colours && p.colours.hexes.length > MAX_COLOURS ? `Your file has ${p.colours.hexes.length} colours. Send it to us for a manual quote.`
      : p.colours && !multi ? 'Your file has colours in it. Choose Multicolour to keep them.' : '';

    syncSegmented(el.quality, p.s.quality);
    syncSegmented(el.finish, p.s.finish);

    el.infill.value = p.s.infill;
    el.infillVal.textContent = p.s.infill + '%';
    el.infill.style.setProperty('--p', ((p.s.infill - 10) / 90) * 100 + '%');
    if (document.activeElement !== el.scale) el.scale.value = p.s.scale;
    el.unit.value = String(p.s.unit);
    if (document.activeElement !== el.qty) el.qty.value = p.s.qty;
  }

  function renderAnalysis() {
    const p = active();
    if (!p) return;
    const c = p.calc, ch = p.check;
    const C = 2 * Math.PI * 52;
    el.scoreRing.style.strokeDashoffset = String(C * (1 - ch.score / 100));
    el.scoreRing.style.stroke = ch.score >= 80 ? 'var(--venom)' : ch.score >= 55 ? 'var(--warn)' : 'var(--danger)';
    el.scoreRing.style.color = el.scoreRing.style.stroke;
    tweenNumber(el.score, ch.score, (v) => Math.round(v));
    const icon = { ok: '✓', warn: '!', bad: '✕' };
    el.checks.innerHTML = ch.list.map((x, i) =>
      `<li class="${x.lvl}" style="animation-delay:${i * 60}ms"><span class="ic">${icon[x.lvl]}</span><span>${esc(x.t)}<small>${esc(x.d)}</small></span></li>`).join('');
    el.sDims.textContent = `${fmt1(c.size.x)} × ${fmt1(c.size.z)} × ${fmt1(c.size.y)} mm`;
    el.sVol.textContent = `${fmt1(c.vol)} cm³`;
    el.sArea.textContent = `${fmt1(c.area)} cm²`;
    el.sTris.textContent = fmtInt(p.inv.tris);
    el.sWeight.textContent = `${fmt1(c.grams)} g`;
    el.sTime.textContent = `${fmtTime(c.hours)}${p.s.qty > 1 ? ' each' : ''}`;
  }

  function orderTotals() {
    let material = 0, machine = 0, finish = 0, discount = 0, fee = 0, hours = 0;
    const priced = state.parts.filter((p) => !p.calc.manual), manual = state.parts.length - priced.length;
    state.parts.forEach((p) => { hours += p.calc.machineHours; });
    priced.forEach((p) => {
      fee += p.calc.fee; material += p.calc.material; machine += p.calc.machine; finish += p.calc.finish; discount += p.calc.discount;
    });
    const setup = priced.length ? CFG.pricing.setupFee : 0;
    const subtotal = material + machine + finish - discount + setup;
    // minimum first, then express, so express always costs extra
    const topUp = priced.length ? Math.max(0, CFG.pricing.minimumOrder - subtotal) : 0;
    const minApplied = topUp > 0;
    const base = subtotal + topUp + fee;   // multicolour is always extra, even on minimum orders
    const express = state.express ? base * (CFG.pricing.expressMultiplier - 1) : 0;
    const total = base + express;
    const perDay = CFG.pricing.hoursPerDay;
    const days = 2 + Math.max(1, Math.ceil(hours / perDay.standard));
    const expressDays = 1 + Math.max(1, Math.ceil(hours / perDay.express));
    const expressText = expressDays <= 2 ? '48 h' : `${expressDays} days`;
    const lead = state.express ? `Express · ships in ${expressText}` : `Standard · ships in ${days}–${days + 2} working days`;
    return { priced: priced.length, manual, fee, material, machine, finish, discount, setup, topUp, express, expressText, total, minApplied, hours, lead };
  }

  const expressPct = `+${Math.round((CFG.pricing.expressMultiplier - 1) * 100)}%`;
  function renderSummary() {
    el.expressHint.textContent = `Ships in ${orderTotals().expressText} · ${expressPct}`;
    if (!state.parts.length) {
      el.sumLines.innerHTML = `<li class="summary__empty">Upload a model to see live pricing. Orders start at ${UI.money(CFG.pricing.minimumOrder)}.</li>`;
      [el.sumPrint, el.sumFinish, el.sumDiscount, el.sumSetup].forEach((d) => { d.textContent = '–'; });
      el.sumExpressRow.hidden = el.sumMinRow.hidden = el.sumMultiRow.hidden = true;
      el.total.textContent = '–'; el.total._v = 0;
      el.lead.textContent = 'Lead time: –';
      el.note.textContent = '';
      return;
    }
    el.sumLines.innerHTML = state.parts.map((p) =>
      `<li data-id="${p.id}"><span><b>${esc(p.name)}</b> × ${p.s.qty} · ${p.calc.multi ? `${p.calc.m.name}, ${p.calc.multi.count} colours` : `${filament(p.calc)} ${p.calc.color.name}`}${p.calc.discountPct ? ` · −${Math.round(p.calc.discountPct * 100)}%` : ''}</span><em>${p.calc.manual ? 'To be quoted' : UI.money(p.calc.total)}</em></li>`).join('');
    const o = orderTotals();
    el.sumPrint.textContent = UI.money(o.material + o.machine);
    el.sumMultiRow.hidden = !o.fee;
    el.sumMulti.textContent = UI.money(o.fee);
    el.sumFinish.textContent = o.finish ? UI.money(o.finish) : 'Included';
    el.sumDiscount.textContent = o.discount ? '−' + UI.money(o.discount) : '–';
    el.sumSetup.textContent = UI.money(o.setup);
    el.sumMinRow.hidden = !o.topUp;
    el.sumMin.textContent = UI.money(o.topUp);
    el.sumExpressRow.hidden = !state.express;
    el.sumExpressVal.textContent = UI.money(o.express);
    if (o.priced) tweenNumber(el.total, o.total, (v) => UI.money(v));
    else { if (el.total._tw) el.total._tw.kill(); el.total.textContent = 'Manual quote'; el.total._v = 0; }
    el.total.classList.toggle('is-text', !o.priced);
    el.lead.textContent = o.lead;
    const notes = [];
    if (o.manual) notes.push(o.priced ? `${o.manual} part${o.manual > 1 ? 's are' : ' is'} not in this total. Send us the file and we will quote ${o.manual > 1 ? 'them' : 'it'} by hand.` : 'Send us your file and we will reply with a price.');
    if (o.minApplied) notes.push(`Our minimum order is ${UI.money(CFG.pricing.minimumOrder)}. Adding more parts may not cost extra.`);
    if (state.parts.some((p) => p.fits === 'no')) notes.push('Includes oversize parts. Final price confirmed after review.');
    el.note.textContent = notes.join(' ');
  }

  function tweenNumber(node, to, format) {
    const from = node._v || 0;
    node._v = to;
    if (node._tw) node._tw.kill();
    if (!window.gsap || UI.reduced) { node.textContent = format(to); return; }
    const o = { v: from };
    node._tw = gsap.to(o, { v: to, duration: 0.9, ease: 'power3.out', onUpdate: () => { node.textContent = format(o.v); } });
  }

  /* ==========================================================================
     ACTIONS
     ========================================================================== */
  function setSetting(k, v) {
    const p = active();
    if (!p) return;
    const before = matById(p.s.material), oldScale = scaleOf(p);
    p.s[k] = v;
    if (k === 'material') {
      const m = matById(v);
      remapMaterial(p, before, p.s.color);
      state.defaultMaterial = v;
    }
    p.calc = calcPart(p);
    p.check = checksFor(p, p.calc);
    if (k === 'material' || k === 'color') applyAppearance(p);
    if ((k === 'scale' || k === 'unit') && p.s.bands) { // keep colour changes at the same relative height
      const f = scaleOf(p) / oldScale;
      p.s.bands.forEach((b) => { b.h *= f; });
      if (p.s.multi === 'height') applyAppearance(p);
    }
    if (k === 'scale' || k === 'unit') applyScale(p, true, true);
    renderAll();
  }

  el.colors.addEventListener('click', (e) => { const b = e.target.closest('.swatch'); if (b) setSetting('color', b.dataset.color); });
  el.infill.addEventListener('input', () => setSetting('infill', parseInt(el.infill.value, 10)));
  el.unit.addEventListener('change', () => setSetting('unit', parseFloat(el.unit.value)));
  el.scale.addEventListener('change', () => {
    const v = Math.max(1, Math.min(1000, parseFloat(el.scale.value) || 100));
    el.scale.value = v;
    setSetting('scale', v);
  });
  el.scale.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.scale.blur(); });
  const setQty = (v) => { const q = Math.max(1, Math.min(999, Math.round(v) || 1)); el.qty.value = q; setSetting('qty', q); };
  el.qty.addEventListener('change', () => setQty(parseFloat(el.qty.value)));
  $$('.stepper [data-step]').forEach((b) => b.addEventListener('click', () => {
    const p = active(); if (p) setQty(p.s.qty + parseInt(b.dataset.step, 10));
  }));
  el.express.addEventListener('change', () => { state.express = el.express.checked; renderSummary(); });

  el.parts.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove]');
    if (rm) { e.stopPropagation(); removePart(parseInt(rm.dataset.remove, 10)); return; }
    const card = e.target.closest('.part');
    if (card && parseInt(card.dataset.id, 10) !== state.activeId) selectPart(parseInt(card.dataset.id, 10), true);
  });
  el.parts.addEventListener('keydown', (e) => {
    const card = e.target.closest('.part');
    if (card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectPart(parseInt(card.dataset.id, 10), true); }
  });
  el.sumLines.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-id]');
    if (li) selectPart(parseInt(li.dataset.id, 10), true);
  });

  // toolbar
  el.toolbar.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    const p = active();
    if (!b || !p) return;
    const act = b.dataset.act;
    if (act === 'rx' || act === 'ry' || act === 'rz') {
      // UI axes use printer convention (Z = up); three.js is Y-up.
      const axis = { rx: 'x', ry: 'z', rz: 'y' }[act];
      const g = p.geo;
      const oldTop = p.orient.size.y;
      [g, p.colours && p.colours.geo].filter(Boolean).forEach((x) => {
        if (axis === 'x') x.rotateX(Math.PI / 2); else if (axis === 'y') x.rotateY(Math.PI / 2); else x.rotateZ(Math.PI / 2);
        centerOnPlate(x);
        x.computeVertexNormals();
      });
      p.orient = analyseOrient(g);
      if (p.s.bands) p.s.bands.forEach((b) => { b.h *= p.orient.size.y / oldTop; });
      p.colorsFor = null;
      p.calc = calcPart(p);
      p.check = checksFor(p, p.calc);
      applyAppearance(p);
      applyScale(p, true, true);
      modelGroup.rotation.set(0, 0, 0);
      if (window.gsap && !UI.reduced) gsap.fromTo(modelGroup.rotation, { [axis]: -Math.PI / 2 }, { [axis]: 0, duration: 0.7, ease: 'expo.out', overwrite: true });
      renderAll();
    } else if (act === 'overhang') {
      view.overhang = !view.overhang; b.classList.toggle('is-on', view.overhang); applyAppearance(p);
    } else if (act === 'wire') {
      view.wire = !view.wire; b.classList.toggle('is-on', view.wire); applyAppearance(p);
    } else if (act === 'spin') {
      controls.autoRotate = !controls.autoRotate; b.classList.toggle('is-on', controls.autoRotate);
    } else if (act === 'reset') {
      fitCamera(true);
    }
  });

  el.layer.addEventListener('input', () => {
    view.layer = parseInt(el.layer.value, 10) / 1000;
    el.layerVal.textContent = Math.round(view.layer * 100) + '%';
    if (window.gsap) gsap.killTweensOf(view);
    view.reveal = 1;
    updateClip();
  });

  // file input + drag & drop
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  el.viewer.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); dragDepth++;
    el.drop.classList.remove('is-hidden'); el.drop.classList.add('is-over');
  });
  el.viewer.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  el.viewer.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) { el.drop.classList.remove('is-over'); el.drop.classList.toggle('is-hidden', state.parts.length > 0); }
  });
  el.viewer.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); dragDepth = 0;
    el.drop.classList.remove('is-over'); el.drop.classList.toggle('is-hidden', state.parts.length > 0);
    handleFiles(e.dataTransfer.files);
  });
  // stop the browser from opening files dropped slightly outside the viewer
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });

  // cross-section events
  document.addEventListener('v3:material', (e) => {
    const m = matById(e.detail);
    state.defaultMaterial = m.id;
    if (active()) setSetting('material', m.id);
    UI.toast(`${m.name} selected${active() ? '' : '. Upload a model to see the price'}`);
  });
  const resyncPills = () => { const p = active(); if (p) { syncSegmented(el.mode, p.s.multi ? 'multi' : 'single'); syncSegmented(el.quality, p.s.quality); syncSegmented(el.finish, p.s.finish); } };
  window.addEventListener('resize', resyncPills);
  if (document.fonts) document.fonts.ready.then(resyncPills);

  /* ---------- Sending the quote ---------- */
  function colourLines(p, c) {
    const name = (n) => (n === OTHER ? 'ANOTHER COLOUR (not in stock)' : colourText(c.m, n));
    const s = p.s, out = [];
    if (s.multi === 'file') s.fileMap.forEach((n, i) => out.push(`   - File colour ${p.colours.hexes[i]}: ${name(n)}`));
    else if (s.multi === 'parts') c.multi.names.forEach((n) => out.push(`   - ${name(n)}: part ${s.partMap.map((x, i) => (x === n ? i + 1 : 0)).filter(Boolean).join(', ')}`));
    else [{ h: 0, color: s.color }, ...sortedBands(p)].forEach((b) => out.push(`   - From ${b.h.toFixed(1)} mm: ${name(b.color)}`));
    out.push(`   - About ${fmtInt(countSwaps(p, c.q.layer))} filament swaps`);
    return out;
  }
  // The customer must approve colours that were only the closest match
  function coloursConfirmed() {
    const p = state.parts.find((x) => x.s.multi === 'file' && !x.s.confirmed);
    if (!p) return true;
    if (p.id !== state.activeId) selectPart(p.id, true);
    UI.toast('Please check the colours first, then tap "Looks right".', true);
    el.mode.scrollIntoView({ block: 'center', behavior: UI.reduced ? 'auto' : 'smooth' });
    return false;
  }
  function quoteText() {
    const o = orderTotals();
    const lines = state.parts.map((p, i) => {
      const c = p.calc;
      const fin = finishById(p.s.finish);
      return [
        `${i + 1}) ${p.name} × ${p.s.qty}`,
        `   ${c.multi ? `${c.m.name}, MULTICOLOUR (${c.multi.count} colours)` : `${filament(c)}, ${c.color.name}`} · ${c.q.layer.toFixed(2)} mm layers (${c.q.name}) · ${p.s.infill}% infill · ${fin.name}`,
        `   ${fmt1(c.size.x)} × ${fmt1(c.size.z)} × ${fmt1(c.size.y)} mm${p.s.scale !== 100 ? ` (scaled ${p.s.scale}%)` : ''} · ~${fmt1(c.grams)} g · ~${fmtTime(c.hours)} each`,
        ...(c.multi ? colourLines(p, c) : []),
        c.manual ? '   Line total: please quote (needs a colour not listed)' : `   Line total: ${UI.money(c.total)}${c.fee ? ` (includes ${UI.money(c.fee)} multicolour)` : ''}`,
      ].join('\n');
    });
    return [
      `Hi ${CFG.brand}! I'd like to order these prints.`,
      `Quote ref: ${REF}`,
      '',
      ...lines,
      '',
      o.priced ? `Setup & review: ${UI.money(o.setup)}` : null,
      o.topUp ? `Minimum order top-up: ${UI.money(o.topUp)}` : null,
      o.discount ? `Bulk discount (already in line totals): −${UI.money(o.discount)}` : null,
      state.express ? `Express production: +${UI.money(o.express)}` : null,
      o.priced ? `ESTIMATED TOTAL: ${UI.money(o.total)}${o.manual ? ` + ${o.manual} part${o.manual > 1 ? 's' : ''} to be quoted` : ''}` : 'TOTAL: please quote',
      o.lead,
      'Delivery and taxes to be confirmed.',
      '',
      'I will attach my model file(s).',
    ].filter((x) => x !== null).join('\n');
  }
  el.btnWa.addEventListener('click', () => {
    if (!coloursConfirmed()) return;
    window.open(`https://wa.me/${CFG.contact.whatsapp}?text=${encodeURIComponent(quoteText())}`, '_blank', 'noopener');
  });
  el.btnMail.addEventListener('click', () => {
    if (!coloursConfirmed()) return;
    const o = orderTotals();
    const subject = `Print quote ${REF} (${o.priced ? UI.money(o.total) : 'please quote'})`;
    UI.sendEmail(subject, quoteText());
  });
  el.btnCopy.addEventListener('click', async () => {
    if (!coloursConfirmed()) return;
    const text = quoteText();
    try { await navigator.clipboard.writeText(text); }
    catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    UI.toast('Quote summary copied to clipboard');
  });

  renderAll();
  ready = true;
  for (const run of pending.splice(0)) await run();
})();
