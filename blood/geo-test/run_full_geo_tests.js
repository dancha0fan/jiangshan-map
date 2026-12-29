// F2 full geospatial test harness: compares real Blood/WASM geo/spatial/layout
// against the original JS algorithms and all 167 original atlas snapshots.
// Run: node blood/geo-test/run_full_geo_tests.js [path/to/geo_test.wasm]
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '../..');
const WASM_PATH = path.resolve(process.argv[2] || path.join(__dirname, 'geo_test.wasm'));

// ---- original algorithms (verbatim semantics) ------------------------------
const VLQ_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-';
const VLQ_LOOKUP = new Uint8Array(128);
for (let i = 0; i < 64; i++) VLQ_LOOKUP[VLQ_ALPHABET.charCodeAt(i)] = i;
function originalDecodeRing(s) {
  const r = []; let i = 0; const n = s.length; let x = 0, y = 0;
  while (i < n) {
    let b, sh = 0, v = 0;
    do { b = VLQ_LOOKUP[s.charCodeAt(i++)]; v |= (b & 31) << sh; sh += 5; } while (b >= 32);
    x += (v & 1) ? ~(v >>> 1) : (v >>> 1);
    sh = 0; v = 0;
    do { b = VLQ_LOOKUP[s.charCodeAt(i++)]; v |= (b & 31) << sh; sh += 5; } while (b >= 32);
    y += (v & 1) ? ~(v >>> 1) : (v >>> 1);
    r.push([x / 100, y / 100]);
  }
  return r;
}
const RAD_TO_DEG = 180 / Math.PI, DEG_TO_RAD = Math.PI / 180;
class OriginalMercator {
  constructor(width, height, bounds) {
    this.width = width; this.height = height; this.bounds = bounds;
    const spanLng = bounds.east - bounds.west;
    const spanLat = (this._latToMerc(bounds.north) - this._latToMerc(bounds.south)) * RAD_TO_DEG;
    this.scale = Math.min(width / spanLng, height / spanLat);
    this.padX = (width - spanLng * this.scale) * 0.5;
    this.padY = (height - spanLat * this.scale) * 0.5;
    this.northMerc = this._latToMerc(bounds.north);
  }
  _latToMerc(lat) { return Math.log(Math.tan(Math.PI * 0.25 + (lat * DEG_TO_RAD) * 0.5)); }
  toScreen(lng, lat) {
    return [(lng - this.bounds.west) * this.scale + this.padX,
      (this.northMerc - this._latToMerc(lat)) * RAD_TO_DEG * this.scale + this.padY];
  }
  toGeo(x, y) {
    const lng = (x - this.padX) / this.scale + this.bounds.west;
    const merc = this.northMerc - (y - this.padY) / (this.scale * RAD_TO_DEG);
    return [lng, (2 * Math.atan(Math.exp(merc)) - Math.PI * 0.5) * RAD_TO_DEG];
  }
  greatCircleKm(a, b) {
    const dLat = (b[1] - a[1]) * DEG_TO_RAD, dLng = (b[0] - a[0]) * DEG_TO_RAD;
    const a2 = Math.sin(dLat * 0.5) ** 2 + Math.cos(a[1] * DEG_TO_RAD) * Math.cos(b[1] * DEG_TO_RAD) * Math.sin(dLng * 0.5) ** 2;
    return 12742 * Math.asin(Math.sqrt(a2));
  }
  static pointInRing(lng, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi) inside = !inside;
    }
    return inside;
  }
  static pointInPolygonRings(lng, lat, rings) {
    if (!rings || !rings.length || !OriginalMercator.pointInRing(lng, lat, rings[0])) return false;
    for (let k = 1; k < rings.length; k++) if (OriginalMercator.pointInRing(lng, lat, rings[k])) return false;
    return true;
  }
  static pointInShape(lng, lat, shapeObj) {
    if (!shapeObj) return false;
    if (shapeObj.type === 'Polygon') return OriginalMercator.pointInPolygonRings(lng, lat, shapeObj.coordinates);
    if (shapeObj.type === 'MultiPolygon') return shapeObj.coordinates.some((p) => OriginalMercator.pointInPolygonRings(lng, lat, p));
    return false;
  }
  static orientRing(ring, isHole) {
    if (!ring || ring.length < 3) return ring;
    let area2 = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) area2 += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    if (area2 === 0) return ring;
    const wantPositive = !isHole;
    if ((area2 > 0) !== wantPositive) return ring.slice().reverse();
    return ring;
  }
}
const PROJECTOR = new OriginalMercator(1000, 700, { west: 66, east: 142, south: 14, north: 55 });

function smoothControls(ring) {
  if (!ring || ring.length < 3) return { n: 0, rows: [] };
  let n = ring.length;
  if (n > 3 && Math.abs(ring[0][0] - ring[n - 1][0]) < 1e-6 && Math.abs(ring[0][1] - ring[n - 1][1]) < 1e-6) n--;
  if (n < 3) return { n: 0, rows: [] };
  const pts = [];
  for (let i = 0; i < n; i++) pts.push(PROJECTOR.toScreen(ring[i][0], ring[i][1]));
  const rows = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[i], p1 = pts[(i + 1) % n];
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
    const len = Math.hypot(dx, dy);
    if (len >= 1.6) {
      const t = Math.min(0.28, 4.2 / len);
      rows.push([p0[0] + dx * t, p0[1] + dy * t, p1[0] - dx * t, p1[1] - dy * t, p0[0], p0[1], 1]);
    } else {
      rows.push([p0[0], p0[1], p1[0], p1[1], p0[0], p0[1], 0]);
    }
  }
  return { n, rows };
}

// ---- original data ---------------------------------------------------------
const snapSrc = fs.readFileSync(path.join(ROOT, 'js/atlas_snapshots.js'), 'utf8');
const dStart = snapSrc.indexOf('const D = ') + 'const D = '.length;
const rcIdx = snapSrc.indexOf('const rc', dStart);
const dEnd = snapSrc.lastIndexOf(';', rcIdx);
const D = JSON.parse(snapSrc.slice(dStart, dEnd));
const sandbox = { window: {} }; sandbox.window.window = sandbox.window; vm.createContext(sandbox); vm.runInContext(snapSrc, sandbox);
const ORIGINAL_SNAPSHOTS = sandbox.window.ATLAS_SNAPSHOTS;
const decodedRings = D.r.map(originalDecodeRing);
const totalPoints = decodedRings.reduce((a, r) => a + r.length, 0);

// Feature shapes from raw references; expected coordinates use original decoded rings.
const featureShapes = new Map();
for (let fid = 0; fid < D.f.length; fid++) {
  const sh = D.f[fid].shape;
  if (!sh) continue;
  if (sh._p) featureShapes.set(fid, { type: 'Polygon', coordinates: sh._p.map((rid) => decodedRings[rid]) });
  else if (sh._m) featureShapes.set(fid, { type: 'MultiPolygon', coordinates: sh._m.map((poly) => poly.map((rid) => decodedRings[rid])) });
}

// ---- load WASM -------------------------------------------------------------
const wasmBytes = fs.readFileSync(WASM_PATH);
const wasmSha = crypto.createHash('sha256').update(wasmBytes).digest('hex');
const wasmModule = new WebAssembly.Module(wasmBytes);
const wasmImports = WebAssembly.Module.imports(wasmModule);
const wasmExports = WebAssembly.Module.exports(wasmModule);
const instance = new WebAssembly.Instance(wasmModule, {});
const E = instance.exports;
if (typeof E.__wasm_call_ctors === 'function') E.__wasm_call_ctors();
const memory = E.memory;
const REQUIRED_EXPORTS = [
  'geo_api_version', 'geo_project', 'geo_unproject', 'geo_great_circle_km',
  'geo_decode_ring', 'geo_point_in_ring', 'geo_point_in_polygon',
  'geo_project_ring_from_pool', 'geo_project_points_batch', 'geo_nearest_points_batch',
  'geo_layout_labels_batch', 'pool_init', 'pool_load_vlq_ring', 'pool_load_raw_ring',
  'pool_get_ring_info', 'pool_register_shapes', 'pool_point_in_shape',
  'pool_hit_test_shapes', 'pool_hit_test_batch', 'pool_stats', 'pool_reset',
];
for (const name of REQUIRED_EXPORTS) if (typeof E[name] !== 'function') throw new Error(`missing WASM export: ${name}`);

function alloc(bytes) { const p = E.blood_alloc(Math.max(1, bytes), 16) >>> 0; if (!p) throw new Error(`blood_alloc(${bytes}) failed`); return p; }
function free(p, bytes) { E.blood_free(p, Math.max(1, bytes)); }
function viewU8(p, n) { return new Uint8Array(memory.buffer, p, n); }
function viewF64(p, n) { return new Float64Array(memory.buffer, p, n); }
function viewU32(p, n) { return new Uint32Array(memory.buffer, p, n); }
function viewI32(p, n) { return new Int32Array(memory.buffer, p, n); }
function writeBytes(bytes) { const p = alloc(bytes.length || 1); viewU8(p, bytes.length).set(bytes); return { ptr: p, bytes: Math.max(1, bytes.length) }; }
function writeF64(values) { const bytes = Math.max(8, values.length * 8); const p = alloc(bytes); viewF64(p, values.length).set(values); return { ptr: p, bytes }; }
function writeU32(values) { const bytes = Math.max(4, values.length * 4); const p = alloc(bytes); viewU32(p, values.length).set(values); return { ptr: p, bytes }; }
function writeI32(values) { const bytes = Math.max(4, values.length * 4); const p = alloc(bytes); viewI32(p, values.length).set(values); return { ptr: p, bytes }; }

let passed = 0, failed = 0;
const failures = [];
function check(cond, label) { if (cond) passed++; else { failed++; failures.push(label); if (failures.length <= 40) console.error('FAIL:', label); } }
function checkEq(got, want, label) { check(Object.is(got, want) || got === want, `${label} (got ${got}, want ${want})`); }
function checkClose(got, want, eps, label) { const d = Math.abs(got - want); if (d <= eps) passed++; else { failed++; failures.push(`${label} (got ${got} want ${want} diff ${d})`); if (failures.length <= 40) console.error('FAIL:', failures[failures.length - 1]); } return d; }

const stats = {
  wasmBytes: wasmBytes.length, wasmSha256: wasmSha, wasmImports: wasmImports.length,
  wasmExports: wasmExports.map((e) => e.name), rings: D.r.length, ringPoints: totalPoints,
  snapshots: Object.keys(D.d).length, features: D.f.length, shapedFeatures: featureShapes.size,
  projections: 0, maxProjectErr: 0, pipCalls: 0, batchCalls: 0, layoutCalls: 0,
};

// ---- 1. ABI surface --------------------------------------------------------
checkEq(E.geo_api_version(), 2, 'api_version == 2');
check(wasmImports.length === 0, `WASM has no imports (got ${wasmImports.length})`);

// ---- 2. base decode/projection parity --------------------------------------
const maxRingLen = D.r.reduce((a, s) => Math.max(a, s.length), 0);
const maxRingPoints = decodedRings.reduce((a, r) => Math.max(a, r.length), 0);
const decIn = writeBytes(Buffer.alloc(Math.max(1, maxRingLen)));
const decOutBytes = Math.max(8, maxRingPoints * 2 * 8);
const decOut = alloc(decOutBytes);
for (let rid = 0; rid < D.r.length; rid++) {
  const bytes = Buffer.from(D.r[rid], 'ascii');
  viewU8(decIn.ptr, bytes.length).set(bytes);
  const got = E.geo_decode_ring(decIn.ptr, bytes.length, decOut, maxRingPoints * 2);
  const orig = decodedRings[rid];
  checkEq(got, orig.length, `geo_decode_ring ring ${rid} count`);
  if (got !== orig.length) continue;
  const v = viewF64(decOut, got * 2);
  let exact = true;
  for (let i = 0; i < orig.length; i++) if (v[i * 2] !== orig[i][0] || v[i * 2 + 1] !== orig[i][1]) { exact = false; break; }
  check(exact, `geo_decode_ring ring ${rid} bit-exact`);
}
free(decIn.ptr, decIn.bytes); free(decOut, decOutBytes);

const out2 = alloc(16);
for (const [lng, lat] of [[66, 14], [66, 55], [142, 14], [142, 55], [104, 34.5], [116.4, 39.9], [121.47, 31.23], [0, 0], [180, 70]]) {
  const want = PROJECTOR.toScreen(lng, lat);
  checkEq(E.geo_project(lng, lat, out2, 2), 0, `geo_project ok ${lng},${lat}`);
  const v = viewF64(out2, 2);
  stats.maxProjectErr = Math.max(stats.maxProjectErr, checkClose(v[0], want[0], 1e-9, `project x ${lng},${lat}`), checkClose(v[1], want[1], 1e-9, `project y ${lng},${lat}`));
  stats.projections++;
  const geo = PROJECTOR.toGeo(want[0], want[1]);
  checkEq(E.geo_unproject(want[0], want[1], out2, 2), 0, `geo_unproject ok`);
  const g = viewF64(out2, 2);
  checkClose(g[0], geo[0], 1e-9, `unproject lng`); checkClose(g[1], geo[1], 1e-9, `unproject lat`);
}
checkEq(E.geo_project(1, 2, out2, 1), -1, 'geo_project out<2 -> -1');
{
  const pairs = [[[116.4, 39.9], [121.47, 31.23]], [[108.9, 34.3], [113.6, 34.75]], [[87.6, 43.8], [126.6, 45.75]]];
  for (const [a, b] of pairs) {
    const got = E.geo_great_circle_km(a[0], a[1], b[0], b[1]);
    checkClose(got, PROJECTOR.greatCircleKm(a, b), 1e-12, `great_circle ${a}->${b}`);
  }
}

// ---- 3. resident pool: load all 3895 rings --------------------------------
const initRc = E.pool_init(D.r.length, totalPoints);
checkEq(initRc, 0, 'pool_init all rings');
const statsBuf = alloc(16);
let stRc = E.pool_stats(statsBuf, 4);
checkEq(stRc, 0, 'pool_stats after init');
let st = viewU32(statsBuf, 4);
check(st[0] === 0 && st[1] === 0 && st[2] === 0 && st[3] > 0, `pool_stats initial [${Array.from(st)}]`);

const encBuf = writeBytes(Buffer.alloc(Math.max(1, maxRingLen)));
const metaBuf = alloc(7 * 8);
let expectedOffset = 0;
for (let rid = 0; rid < D.r.length; rid++) {
  const bytes = Buffer.from(D.r[rid], 'ascii');
  viewU8(encBuf.ptr, bytes.length).set(bytes);
  const got = E.pool_load_vlq_ring(rid, encBuf.ptr, bytes.length);
  const orig = decodedRings[rid];
  checkEq(got, orig.length, `pool_load_vlq_ring ring ${rid} count`);
  if (got !== orig.length) continue;
  const rc = E.pool_get_ring_info(rid, metaBuf, 7);
  checkEq(rc, 0, `pool_get_ring_info ring ${rid}`);
  const m = viewF64(metaBuf, 7);
  checkEq(m[0], expectedOffset, `ring ${rid} pt_offset`);
  checkEq(m[1], orig.length, `ring ${rid} pt_count`);
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity, area2 = 0;
  for (let i = 0, j = orig.length - 1; i < orig.length; j = i++) {
    const [xi, yi] = orig[i], [xj, yj] = orig[j];
    if (xi < minx) minx = xi; if (xi > maxx) maxx = xi; if (yi < miny) miny = yi; if (yi > maxy) maxy = yi;
    area2 += xj * yi - xi * yj;
  }
  check(m[2] === minx && m[3] === miny && m[4] === maxx && m[5] === maxy, `ring ${rid} AABB exact`);
  checkClose(m[6], area2, 1e-9 * Math.max(1, Math.abs(area2)), `ring ${rid} area2`);
  expectedOffset += orig.length;
}
stRc = E.pool_stats(statsBuf, 4);
checkEq(stRc, 0, 'pool_stats after rings');
st = viewU32(statsBuf, 4);
checkEq(st[0], D.r.length, 'stats rings_loaded');
checkEq(st[1], totalPoints, 'stats points_loaded');
checkEq(st[2], 0, 'stats shapes_loaded before register');
stats.heapAfterRings = st[3];
free(encBuf.ptr, encBuf.bytes); free(metaBuf, 7 * 8);

// ---- 4. pool projection + smoothing parity --------------------------------
const projOutBytes = Math.max(8, maxRingPoints * 7 * 8);
const projOut = alloc(projOutBytes);
let smoothChecked = 0, smoothRowsChecked = 0;
for (let rid = 0; rid < D.r.length; rid++) {
  const orig = decodedRings[rid];
  for (const orient of [1, 2]) {
    const expected = OriginalMercator.orientRing(orig, orient === 2);
    // smooth = 0
    let rc = E.geo_project_ring_from_pool(rid, orient, 0, projOut, maxRingPoints * 2);
    checkEq(rc, expected.length, `project ring ${rid} orient ${orient} smooth0 count`);
    if (rc === expected.length) {
      const v = viewF64(projOut, rc * 2);
      let ok = true;
      for (let i = 0; i < rc; i++) {
        const w = PROJECTOR.toScreen(expected[i][0], expected[i][1]);
        if (Math.abs(v[i * 2] - w[0]) > 1e-9 || Math.abs(v[i * 2 + 1] - w[1]) > 1e-9) { ok = false; break; }
      }
      check(ok, `project ring ${rid} orient ${orient} smooth0 values`);
      stats.projections += rc;
    }
    // smooth = 1
    const sm = smoothControls(expected);
    rc = E.geo_project_ring_from_pool(rid, orient, 1, projOut, maxRingPoints * 7);
    checkEq(rc, sm.n, `project ring ${rid} orient ${orient} smooth1 count`);
    if (rc === sm.n && rc >= 0) {
      const v = viewF64(projOut, rc * 7);
      let ok = true;
      for (let i = 0; i < rc && ok; i++) {
        for (let k = 0; k < 7; k++) {
          const want = sm.rows[i][k];
          if (k === 6 ? v[i * 7 + k] !== want : Math.abs(v[i * 7 + k] - want) > 1e-9) { ok = false; break; }
        }
      }
      check(ok, `project ring ${rid} orient ${orient} smooth1 control points`);
      smoothChecked++; smoothRowsChecked += rc;
    }
  }
}
stats.smoothRings = smoothChecked; stats.smoothRows = smoothRowsChecked;
free(projOut, projOutBytes);

// project_points_batch: all decoded ring points in chunks of 20000 points.
{
  const flat = [];
  for (const r of decodedRings) for (const p of r) flat.push(p[0], p[1]);
  const chunkPts = 20000;
  let maxErr = 0, calls = 0;
  for (let off = 0; off < flat.length; off += chunkPts * 2) {
    const slice = flat.slice(off, Math.min(flat.length, off + chunkPts * 2));
    const n = slice.length / 2;
    const inp = writeF64(slice);
    const outBytes = Math.max(8, slice.length * 8);
    const outp = alloc(outBytes);
    const rc = E.geo_project_points_batch(inp.ptr, slice.length, outp, slice.length);
    checkEq(rc, n, `project_points_batch chunk ${calls} count`);
    if (rc === n) {
      const v = viewF64(outp, rc * 2);
      for (let i = 0; i < rc; i++) {
        const w = PROJECTOR.toScreen(slice[i * 2], slice[i * 2 + 1]);
        maxErr = Math.max(maxErr, Math.abs(v[i * 2] - w[0]), Math.abs(v[i * 2 + 1] - w[1]));
      }
      stats.projections += rc;
    }
    free(inp.ptr, inp.bytes); free(outp, outBytes); calls++;
  }
  check(maxErr <= 1e-9, `project_points_batch max err ${maxErr} <= 1e-9`);
  stats.batchMaxErr = maxErr;
  const oddIn = writeF64([1, 2, 3]);
  checkEq(E.geo_project_points_batch(oddIn.ptr, 3, out2, 3), -1, 'project_points_batch odd -> -1');
  free(oddIn.ptr, oddIn.bytes);
}

// ---- 5. register all shaped features + PIP parity --------------------------
const ringIds = [], polyOffsets = [0], shapeOffsets = [0];
const fidToShape = new Map();
let nextShape = 0;
for (let fid = 0; fid < D.f.length; fid++) {
  const sh = D.f[fid].shape;
  if (!sh) continue;
  let polys;
  if (sh._p) polys = [sh._p];
  else if (sh._m) polys = sh._m;
  else continue;
  for (const poly of polys) {
    for (const rid of poly) ringIds.push(rid);
    polyOffsets.push(ringIds.length);
  }
  shapeOffsets.push(polyOffsets.length - 1);
  fidToShape.set(fid, nextShape++);
}
const rp = writeU32(ringIds), po = writeU32(polyOffsets), so = writeU32(shapeOffsets);
const regRc = E.pool_register_shapes(rp.ptr, ringIds.length, po.ptr, polyOffsets.length, so.ptr, shapeOffsets.length);
checkEq(regRc, nextShape, 'pool_register_shapes all features count');
stRc = E.pool_stats(statsBuf, 4); st = viewU32(statsBuf, 4);
checkEq(st[2], nextShape, 'stats shapes_loaded');
stats.heapAfterShapes = st[3];
free(rp.ptr, rp.bytes); free(po.ptr, po.bytes); free(so.ptr, so.bytes);

function aabbOfShape(shapeObj) {
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  const polys = shapeObj.type === 'Polygon' ? [shapeObj.coordinates] : shapeObj.coordinates;
  for (const poly of polys) for (const ring of poly) for (const [x, y] of ring) {
    if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
  }
  return [minx, miny, maxx, maxy];
}
let featureQueries = 0, pipMismatch = 0;
for (const [fid, shapeObj] of featureShapes) {
  const sid = fidToShape.get(fid);
  const [minx, miny, maxx, maxy] = aabbOfShape(shapeObj);
  const cx = (minx + maxx) / 2, cy = (miny + maxy) / 2;
  const polys = shapeObj.type === 'Polygon' ? [shapeObj.coordinates] : shapeObj.coordinates;
  const outer = polys[0][0];
  const qs = [[cx, cy], outer[0], [(outer[0][0] + outer[1][0]) / 2, (outer[0][1] + outer[1][1]) / 2], [minx - 1, miny - 1], [maxx + 1, maxy + 1]];
  if (D.f[fid].anchor) qs.push(D.f[fid].anchor);
  if (polys[0].length > 1) { // hole vertex/centroid probe
    const hole = polys[0][1];
    let hx = 0, hy = 0; for (const p of hole) { hx += p[0]; hy += p[1]; }
    qs.push([hx / hole.length, hy / hole.length]);
  }
  for (const [lng, lat] of qs) {
    const want = OriginalMercator.pointInShape(lng, lat, shapeObj) ? 1 : 0;
    const got = E.pool_point_in_shape(sid, lng, lat);
    stats.pipCalls++; featureQueries++;
    if (got !== want) { pipMismatch++; check(false, `PIP feature ${fid} (${lng},${lat}) got ${got} want ${want}`); } else passed++;
  }
}
stats.featureQueries = featureQueries;
checkEq(pipMismatch, 0, 'feature PIP mismatches');

// ---- 6. all 167 snapshots: hit-test + batch parity -------------------------
let snapQueries = 0, snapMismatch = 0;
const maxSnapFeatures = Math.max(...Object.values(D.d).map((s) => (s.polities || []).length + (s.prefectures || []).length + (s.regions || []).length));
const hitOut = alloc(Math.max(4, maxSnapFeatures * 4));
const snapShapeBuf = writeU32(new Array(maxSnapFeatures).fill(0));
const snapQueryBuf = alloc(2 * 20 * 8);
const batchCounts = alloc(4 * 20), batchFirst = alloc(4 * 20);
for (const snapKey of Object.keys(D.d)) {
  if (snapKey === 'neighbors') continue;
  const snap = D.d[snapKey];
  const fids = [];
  for (const arr of [snap.polities, snap.prefectures, snap.regions]) if (arr) for (const fid of arr) if (featureShapes.has(fid)) fids.push(fid);
  if (!fids.length) continue;
  const shapeIds = fids.map((fid) => fidToShape.get(fid));
  viewU32(snapShapeBuf.ptr, shapeIds.length).set(shapeIds);
  // Queries: anchors of first few features + fixed China grid points.
  const queries = [[104, 35], [116.4, 39.9], [121.47, 31.23], [108.9, 34.3], [87.6, 43.8], [113.6, 23.1]];
  for (const fid of fids.slice(0, 4)) { const a = D.f[fid].anchor; if (a) queries.push(a); }
  viewF64(snapQueryBuf, queries.length * 2).set(queries.flat());
  const wantHits = queries.map(([lng, lat]) => {
    const hits = [];
    for (let k = 0; k < fids.length; k++) if (OriginalMercator.pointInShape(lng, lat, featureShapes.get(fids[k]))) hits.push(shapeIds[k]);
    return hits;
  });
  // batch call
  let rc = E.pool_hit_test_batch(snapShapeBuf.ptr, shapeIds.length, snapQueryBuf, queries.length * 2, batchCounts, queries.length, batchFirst, queries.length);
  checkEq(rc, queries.length, `snapshot ${snapKey} hit_test_batch count`);
  const countsV = viewU32(batchCounts, queries.length), firstV = viewI32(batchFirst, queries.length);
  for (let qi = 0; qi < queries.length; qi++) {
    const want = wantHits[qi];
    stats.batchCalls++; snapQueries++;
    if (countsV[qi] !== want.length || (want.length ? firstV[qi] !== want[0] : firstV[qi] !== -1)) {
      snapMismatch++; check(false, `snapshot ${snapKey} batch q${qi} got ${countsV[qi]}/${firstV[qi]} want ${want.length}/${want.length ? want[0] : -1}`);
    } else passed++;
  }
  // hit_test_shapes per query (and truncated buffer check on first query)
  for (let qi = 0; qi < queries.length; qi++) {
    const want = wantHits[qi];
    const rc2 = E.pool_hit_test_shapes(snapShapeBuf.ptr, shapeIds.length, queries[qi][0], queries[qi][1], hitOut, maxSnapFeatures);
    if (rc2 !== want.length) { snapMismatch++; check(false, `snapshot ${snapKey} hit_test_shapes q${qi} total got ${rc2} want ${want.length}`); continue; }
    const got = Array.from(viewU32(hitOut, Math.min(rc2, maxSnapFeatures)));
    const wantTrunc = want.slice(0, maxSnapFeatures);
    if (got.length !== wantTrunc.length || got.some((v, k) => v !== wantTrunc[k])) { snapMismatch++; check(false, `snapshot ${snapKey} hit_test_shapes q${qi} ids`); } else passed++;
  }
}
stats.snapQueries = snapQueries; stats.snapMismatch = snapMismatch;
checkEq(snapMismatch, 0, 'snapshot hit-test mismatches');
free(hitOut, Math.max(4, maxSnapFeatures * 4)); free(snapShapeBuf.ptr, snapShapeBuf.bytes);
free(snapQueryBuf, 2 * 20 * 8); free(batchCounts, 4 * 20); free(batchFirst, 4 * 20);

// ---- 7. nearest points parity ---------------------------------------------
{
  const anchors = [];
  for (let fid = 0; fid < D.f.length; fid++) if (D.f[fid].anchor) anchors.push(D.f[fid].anchor);
  const flat = anchors.flat();
  const inp = writeF64(flat);
  const maxK = 10;
  const idxBuf = alloc(maxK * 4), kmBuf = alloc(maxK * 8);
  for (const target of [[116.4, 39.9], [108.9, 34.3], [87.6, 43.8]]) {
    for (const k of [1, 5, 10]) {
      const rc = E.geo_nearest_points_batch(target[0], target[1], inp.ptr, flat.length, k, idxBuf, k, kmBuf, k);
      checkEq(rc, k, `nearest count k=${k}`);
      const gotIdx = Array.from(viewU32(idxBuf, k)), gotKm = Array.from(viewF64(kmBuf, k));
      const ref = anchors.map((a, i) => ({ i, km: PROJECTOR.greatCircleKm(target, a) })).sort((a, b) => a.km - b.km || a.i - b.i).slice(0, k);
      for (let j = 0; j < k; j++) {
        checkEq(gotIdx[j], ref[j].i, `nearest ${target} k${k} idx${j}`);
        checkClose(gotKm[j], ref[j].km, 1e-12, `nearest ${target} k${k} km${j}`);
      }
    }
  }
  // ties: duplicate and symmetric points
  const tiePts = [0, 0, 0, 0, 1, 0, -1, 0, 0, 1, 0, -1];
  const tieIn = writeF64(tiePts);
  const rc = E.geo_nearest_points_batch(0, 0, tieIn.ptr, tiePts.length, 4, idxBuf, 4, kmBuf, 4);
  checkEq(rc, 4, 'nearest ties count');
  const tieIdx = Array.from(viewU32(idxBuf, 4));
  check(tieIdx[0] === 0 && tieIdx[1] === 1, `nearest ties duplicates first [${tieIdx}]`);
  const tieKm = Array.from(viewF64(kmBuf, 4));
  check(tieKm.every((v, j) => j === 0 || tieKm[j - 1] <= v), 'nearest ties sorted asc');
  checkEq(E.geo_nearest_points_batch(0, 0, tieIn.ptr, tiePts.length, 2, idxBuf, 1, kmBuf, 2), -2, 'nearest out too small -> -2');
  checkEq(E.geo_nearest_points_batch(0, 0, tieIn.ptr, 3, 0, idxBuf, 0, kmBuf, 0), -1, 'nearest odd pts -> -1');
  free(inp.ptr, inp.bytes); free(tieIn.ptr, tieIn.bytes); free(idxBuf, maxK * 4); free(kmBuf, maxK * 8);
}

// ---- 8. label layout parity ------------------------------------------------
function refLayout(boxes, priorities) {
  const n = priorities.length;
  const order = [...Array(n).keys()].sort((a, b) => priorities[b] - priorities[a] || a - b);
  const vis = new Array(n).fill(0), placed = [];
  for (const i of order) {
    const x0 = boxes[i * 4], y0 = boxes[i * 4 + 1], x1 = boxes[i * 4 + 2], y1 = boxes[i * 4 + 3];
    let blocked = false;
    for (const j of placed) {
      const vx0 = boxes[j * 4], vy0 = boxes[j * 4 + 1], vx1 = boxes[j * 4 + 2], vy1 = boxes[j * 4 + 3];
      if (x0 < vx1 && x1 > vx0 && y0 < vy1 && y1 > vy0) { blocked = true; break; }
    }
    if (!blocked) { vis[i] = 1; placed.push(i); }
  }
  return vis;
}
function runLayout(boxes, priorities) {
  const b = writeF64(boxes), p = writeI32(priorities);
  const outBytes = Math.max(1, priorities.length);
  const out = alloc(outBytes);
  const rc = E.geo_layout_labels_batch(b.ptr, boxes.length, p.ptr, priorities.length, out, priorities.length);
  const vis = Array.from(viewU8(out, Math.max(0, rc)));
  free(b.ptr, b.bytes); free(p.ptr, p.bytes); free(out, outBytes);
  return { rc, vis };
}
function viewU8(p, n) { return new Uint8Array(memory.buffer, p, n); }
{
  const cases = [
    { boxes: [0, 0, 10, 10, 5, 5, 15, 15, 20, 20, 30, 30], priorities: [1, 5, 2] },
    { boxes: [0, 0, 10, 10, 10, 0, 20, 10, 10, 0, 20, 10], priorities: [1, 2, 3] }, // touching edges
    { boxes: [0, 0, 10, 10, 0, 0, 10, 10, 0, 0, 10, 10], priorities: [5, 5, 5] }, // exact ties
    { boxes: [0, 0, 10, 10, 1, 1, 9, 9, 2, 2, 8, 8], priorities: [-1, -2, -3] },
    { boxes: [0, 0, 1, 1], priorities: [0] },
    { boxes: [], priorities: [] },
  ];
  for (let ci = 0; ci < cases.length; ci++) {
    const { boxes, priorities } = cases[ci];
    const got = runLayout(boxes, priorities);
    const want = refLayout(boxes, priorities);
    checkEq(got.rc, priorities.length, `layout case ${ci} rc`);
    check(got.vis.length === want.length && got.vis.every((v, i) => v === want[i]), `layout case ${ci} visible`);
    stats.layoutCalls++;
  }
  // deterministic random boxes/priorities
  let seed = 123456789;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  for (let round = 0; round < 5; round++) {
    const n = 200 + round * 100;
    const boxes = [], priorities = [];
    for (let i = 0; i < n; i++) {
      const x = Math.floor(rnd() * 800), y = Math.floor(rnd() * 600), w = 20 + Math.floor(rnd() * 80), h = 10 + Math.floor(rnd() * 40);
      boxes.push(x, y, x + w, y + h);
      priorities.push(Math.floor(rnd() * 11) - 5);
    }
    const got = runLayout(boxes, priorities), want = refLayout(boxes, priorities);
    checkEq(got.rc, n, `layout random ${round} rc`);
    check(got.vis.every((v, i) => v === want[i]), `layout random ${round} visible`);
    stats.layoutCalls++;
  }
  // error paths
  const b1 = writeF64([0, 0, 1, 1]), p1 = writeI32([1]), o1 = alloc(4);
  checkEq(E.geo_layout_labels_batch(b1.ptr, 3, p1.ptr, 1, o1, 1), -1, 'layout boxes%4 -> -1');
  checkEq(E.geo_layout_labels_batch(b1.ptr, 4, p1.ptr, 1, o1, 0), -2, 'layout out too small -> -2');
  free(b1.ptr, b1.bytes); free(p1.ptr, p1.bytes); free(o1, 4);
}

// ---- 9. error paths / lifecycle -------------------------------------------
{
  // invalid init
  checkEq(E.pool_init(0, 10), -1, 'pool_init max_rings=0 -> -1');
  checkEq(E.pool_init(10, 0), -1, 'pool_init max_points=0 -> -1');
  // fresh small pool
  checkEq(E.pool_init(2, 8), 0, 'pool_init small');
  const encAA = Buffer.from('AA', 'ascii');
  const pAA = writeBytes(encAA);
  checkEq(E.pool_load_vlq_ring(0, pAA.ptr, 2), -1, 'pool_load_vlq_ring <3 points -> -1');
  // malformed rolls back and does not consume capacity
  const bad = Buffer.from('A!', 'ascii'); const pBad = writeBytes(bad);
  checkEq(E.pool_load_vlq_ring(0, pBad.ptr, 2), -1, 'pool_load_vlq_ring malformed -> -1');
  const square = writeF64([0, 0, 10, 0, 10, 10, 0, 10]);
  checkEq(E.pool_load_raw_ring(0, square.ptr, 8), 4, 'pool_load_raw_ring square');
  checkEq(E.pool_load_raw_ring(0, square.ptr, 8), -3, 'pool_load_raw_ring duplicate -> -3');
  checkEq(E.pool_load_raw_ring(1, square.ptr, 4), -1, 'pool_load_raw_ring <3 -> -1');
  checkEq(E.pool_load_raw_ring(1, square.ptr, 7), -1, 'pool_load_raw_ring odd -> -1');
  const big = writeF64(new Array(6 * 2).fill(0));
  checkEq(E.pool_load_raw_ring(1, big.ptr, 12), -1, 'pool_load_raw_ring capacity overflow -> -1');
  checkEq(E.pool_get_ring_info(1, metaBuf, 7), -1, 'pool_get_ring_info unloaded meta');
  // register: ring 0 square; polygon 0 [ring0]; shape 0 [poly0]
  const rid1 = writeU32([0]), po1 = writeU32([0, 1]), so1 = writeU32([0, 1]);
  checkEq(E.pool_register_shapes(rid1.ptr, 1, po1.ptr, 2, so1.ptr, 2), 1, 'register square shape');
  checkEq(E.pool_register_shapes(rid1.ptr, 1, po1.ptr, 2, so1.ptr, 2), 1, 'register append second shape');
  const ridBad = writeU32([1]), soBad = writeU32([0, 1]);
  checkEq(E.pool_register_shapes(ridBad.ptr, 1, po1.ptr, 2, soBad.ptr, 2), -1, 'register unknown ring -> -1');
  checkEq(E.pool_register_shapes(rid1.ptr, 1, po1.ptr, 2, so1.ptr, 1), -1, 'register bad shape offsets -> -1');
  // shape ids 0 and 1 both square
  checkEq(E.pool_point_in_shape(0, 5, 5), 1, 'shape0 inside');
  checkEq(E.pool_point_in_shape(1, 5, 5), 1, 'shape1 inside');
  checkEq(E.pool_point_in_shape(2, 5, 5), -1, 'shape invalid -> -1');
  const ids2 = writeU32([0, 1]), hits1 = alloc(4);
  checkEq(E.pool_hit_test_shapes(ids2.ptr, 2, 5, 5, hits1, 1), 2, 'hit_test_shapes trunc buffer returns total');
  checkEq(viewU32(hits1, 1)[0], 0, 'hit_test_shapes first hit written');
  const q2 = writeF64([5, 5, 20, 20]);
  const bc = alloc(8), bf = alloc(8);
  checkEq(E.pool_hit_test_batch(ids2.ptr, 2, q2.ptr, 4, bc, 2, bf, 1), -2, 'hit_test_batch out too small -> -2');
  checkEq(E.pool_hit_test_batch(ids2.ptr, 2, q2.ptr, 4, bc, 2, bf, 2), 2, 'hit_test_batch ok');
  checkEq(viewU32(bc, 2)[0], 2, 'hit_test_batch count 2');
  checkEq(viewI32(bf, 2)[0], 0, 'hit_test_batch first 0');
  checkEq(viewU32(bc, 2)[1], 0, 'hit_test_batch count 0');
  checkEq(viewI32(bf, 2)[1], -1, 'hit_test_batch first -1');
  // projection edge cases
  const ob2 = alloc(8 * 8);
  checkEq(E.geo_project_ring_from_pool(0, 1, 0, ob2, 4), -2, 'project ring out too small -> -2');
  checkEq(E.geo_project_ring_from_pool(0, 9, 0, ob2, 8), -1, 'project ring bad orient -> -1');
  checkEq(E.geo_project_ring_from_pool(1, 1, 0, ob2, 8), -1, 'project unloaded ring -> -1');
  checkEq(E.pool_stats(statsBuf, 3), -1, 'pool_stats len<4 -> -1');
  checkEq(E.pool_reset(), 0, 'pool_reset');
  checkEq(E.pool_stats(statsBuf, 4), 0, 'pool_stats after reset');
  st = viewU32(statsBuf, 4);
  check(st[0] === 0 && st[1] === 0 && st[2] === 0 && st[3] === 0, 'pool_stats reset zeros');
  checkEq(E.pool_load_raw_ring(0, square.ptr, 8), -1, 'load after reset requires init -> -1');
  free(pAA.ptr, pAA.bytes); free(pBad.ptr, pBad.bytes); free(square.ptr, square.bytes);
  free(big.ptr, big.bytes); free(rid1.ptr, rid1.bytes); free(po1.ptr, po1.bytes);
  free(so1.ptr, so1.bytes); free(ridBad.ptr, ridBad.bytes); free(soBad.ptr, soBad.bytes);
  free(hits1, 4); free(q2.ptr, q2.bytes); free(bc, 8); free(bf, 8); free(ob2, 64);
}

// ---- report ----------------------------------------------------------------
stats.passed = passed; stats.failed = failed;
stats.failures = failures.slice(0, 40);
console.log(JSON.stringify(stats, null, 2));
if (failed > 0) process.exit(1);
