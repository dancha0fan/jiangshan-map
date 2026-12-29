/**
 * Jiangshan FULL Blood/WASM bridge (F1, ABI v2).
 *
 * Loads full/blood/build/atlas_full.wasm (Blood 0.0.23, wasm32-unknown-unknown)
 * and exposes `AtlasFullWasm` (globalThis + CommonJS). All numeric geo, resident
 * ring-pool / shape-index work, batch projection and label layout execute in
 * WASM; this file only marshals buffers. There is no silent JS fallback.
 *
 * Memory convention:
 *   - WASM exports `memory`, `blood_alloc(bytes, align)`, `blood_free(ptr, bytes)`.
 *   - Pointers are unsigned 32-bit; Blood slices are (ptr, len) where len is the
 *     element count (not bytes).
 *   - Typed-array views are recreated after calls because memory may grow.
 */
(function (root, factory) {
  'use strict';
  var AtlasFullWasm = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = AtlasFullWasm;
  if (root) root.AtlasFullWasm = AtlasFullWasm;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var API_VERSION = 2;
  var REQUIRED_EXPORTS = [
    'memory',
    'blood_alloc',
    'blood_free',
    'geo_api_version',
    'geo_project',
    'geo_unproject',
    'geo_great_circle_km',
    'geo_decode_ring',
    'geo_point_in_ring',
    'geo_point_in_polygon',
    'pool_init',
    'pool_load_vlq_ring',
    'pool_load_raw_ring',
    'pool_get_ring_info',
    'pool_register_shapes',
    'pool_point_in_shape',
    'pool_hit_test_shapes',
    'pool_hit_test_batch',
    'pool_stats',
    'pool_reset',
    'geo_project_ring_from_pool',
    'geo_project_points_batch',
    'geo_nearest_points_batch',
    'geo_layout_labels_batch',
  ];

  var state = {
    ready: false,
    exports: null,
    memory: null,
    scratchOut: 0,
    wasmUrl: null,
    wasmBytes: 0,
    shapesRegistered: 0,
    ringCounts: new Map(),
    counters: {
      decodeRing: 0,
      project: 0,
      projectBatch: 0,
      unproject: 0,
      greatCircle: 0,
      pointInShape: 0,
      hitTestBatch: 0,
      labelLayout: 0,
      pointInRing: 0,
      pointInPolygon: 0,
      hitTestShapes: 0,
      poolLoad: 0,
      poolRegister: 0,
      nearestPoints: 0,
    },
  };
  var initPromise = null;
  var defaultWasmUrl = null;

  if (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) {
    try {
      var bridgeUrl = new URL(document.currentScript.src);
      defaultWasmUrl = new URL('./blood/build/atlas_full.wasm' + bridgeUrl.search, bridgeUrl).href;
    } catch (_) {
      defaultWasmUrl = null;
    }
  }
  if (!defaultWasmUrl && typeof __dirname === 'string') {
    try {
      defaultWasmUrl = require('path').join(__dirname, 'blood', 'build', 'atlas_full.wasm');
    } catch (_) {
      defaultWasmUrl = null;
    }
  }

  function isNode() {
    return typeof process !== 'undefined' && process.versions && process.versions.node;
  }

  function alloc(bytes, align) {
    var p = state.exports.blood_alloc(bytes >>> 0, align || 8) >>> 0;
    if (p === 0) throw new Error('AtlasFullWasm: blood_alloc(' + bytes + ') failed');
    return p;
  }

  function free(ptr, bytes) {
    if (ptr) state.exports.blood_free(ptr >>> 0, bytes >>> 0);
  }

  function allocSlice(bytes, align) {
    var size = bytes > 0 ? bytes : 4;
    return { ptr: alloc(size, align), size: size };
  }

  function memoryBuffer() {
    return state.exports.memory.buffer;
  }

  function ensureReady() {
    if (!state.ready) {
      throw new Error('AtlasFullWasm not initialized: await AtlasFullWasm.init(...) first');
    }
  }

  function bytesFrom(input) {
    if (input instanceof Uint8Array) return input;
    if (typeof ArrayBuffer !== 'undefined' && input instanceof ArrayBuffer) return new Uint8Array(input);
    if (Array.isArray(input)) return Uint8Array.from(input);
    if (typeof input === 'string') {
      if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(input);
      var out = new Uint8Array(input.length);
      for (var i = 0; i < input.length; i++) out[i] = input.charCodeAt(i) & 0xff;
      return out;
    }
    throw new TypeError('AtlasFullWasm: expected string, Uint8Array, ArrayBuffer or byte array');
  }

  function loadBytes(source) {
    if (source.wasmBytes) {
      var b = source.wasmBytes;
      if (b instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(b));
      if (ArrayBuffer.isView(b)) return Promise.resolve(new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
      return Promise.reject(new TypeError('AtlasFullWasm: wasmBytes must be ArrayBuffer or typed array'));
    }
    var url = source.wasmUrl;
    if (!url) return Promise.reject(new Error('AtlasFullWasm: no wasmUrl or wasmBytes provided'));
    if (isNode()) {
      return new Promise(function (resolve, reject) {
        try {
          var fs = require('fs');
          var pathMod = require('path');
          var file = url;
          if (typeof file === 'string' && file.indexOf('file://') === 0) {
            try {
              file = require('url').fileURLToPath(file);
            } catch (_) {
              file = file.slice(7);
            }
          } else if (typeof file === 'string' && !pathMod.isAbsolute(file)) {
            file = pathMod.resolve(process.cwd(), file);
          }
          resolve(new Uint8Array(fs.readFileSync(file)));
        } catch (err) {
          reject(err);
        }
      });
    }
    return fetch(url).then(function (resp) {
      if (!resp.ok) throw new Error('AtlasFullWasm: failed to fetch ' + url + ' (' + resp.status + ')');
      return resp.arrayBuffer();
    }).then(function (buf) {
      return new Uint8Array(buf);
    });
  }

  function init(options) {
    if (initPromise) return initPromise;
    var source;
    if (typeof options === 'string') source = { wasmUrl: options };
    else if (options && typeof options === 'object') source = options;
    else source = {};

    if (!source.wasmUrl && !source.wasmBytes) source.wasmUrl = defaultWasmUrl;
    state.wasmUrl = source.wasmUrl || null;

    initPromise = loadBytes(source).then(function (bytes) {
      state.wasmBytes = bytes.length;
      return WebAssembly.instantiate(bytes, {});
    }).then(function (result) {
      var instance = result.instance || result;
      var exports = instance.exports;
      var missing = REQUIRED_EXPORTS.filter(function (name) {
        return !(name in exports);
      });
      if (missing.length) {
        throw new Error('AtlasFullWasm: missing WASM exports: ' + missing.join(', '));
      }
      if (typeof exports.__wasm_call_ctors === 'function') exports.__wasm_call_ctors();
      var version = exports.geo_api_version();
      if (version !== API_VERSION) {
        throw new Error('AtlasFullWasm: ABI version mismatch (wasm ' + version + ', bridge ' + API_VERSION + ')');
      }
      state.exports = exports;
      state.memory = exports.memory;
      state.scratchOut = alloc(16, 8);
      state.shapesRegistered = 0;
      state.ringCounts = new Map();
      state.ready = true;
      AtlasFullWasm.raw = exports;
      AtlasFullWasm.apiVersion = version;
      return AtlasFullWasm;
    }).catch(function (err) {
      initPromise = null;
      state.ready = false;
      state.exports = null;
      state.memory = null;
      throw err;
    });
    return initPromise;
  }

  // ---- base geo (v1 compatible) -------------------------------------------

  function project(lng, lat) {
    ensureReady();
    var out = state.scratchOut;
    state.counters.project += 1;
    var ret = state.exports.geo_project(lng, lat, out, 2);
    if (ret !== 0) throw new Error('AtlasFullWasm: geo_project failed (' + ret + ')');
    var view = new Float64Array(memoryBuffer(), out, 2);
    return [view[0], view[1]];
  }

  function unproject(x, y) {
    ensureReady();
    var out = state.scratchOut;
    state.counters.unproject += 1;
    var ret = state.exports.geo_unproject(x, y, out, 2);
    if (ret !== 0) throw new Error('AtlasFullWasm: geo_unproject failed (' + ret + ')');
    var view = new Float64Array(memoryBuffer(), out, 2);
    return [view[0], view[1]];
  }

  function greatCircleKm(a, b) {
    ensureReady();
    var lng1, lat1, lng2, lat2;
    if (arguments.length === 4) {
      lng1 = a; lat1 = b; lng2 = arguments[2]; lat2 = arguments[3];
    } else {
      lng1 = a[0]; lat1 = a[1]; lng2 = b[0]; lat2 = b[1];
    }
    state.counters.greatCircle += 1;
    return state.exports.geo_great_circle_km(lng1, lat1, lng2, lat2);
  }

  function decodeRingFlat(encoded) {
    ensureReady();
    var bytes = bytesFrom(encoded);
    var encLen = bytes.length;
    var maxPoints = Math.floor(encLen / 2);
    var maxF64 = maxPoints * 2;
    var inPtr = alloc(encLen, 1);
    var outPtr = alloc(maxF64 * 8, 8);
    try {
      new Uint8Array(memoryBuffer(), inPtr, encLen).set(bytes);
      state.counters.decodeRing += 1;
      var ret = state.exports.geo_decode_ring(inPtr, encLen, outPtr, maxF64);
      if (ret < 0) throw new Error('AtlasFullWasm: geo_decode_ring failed (' + ret + ')');
      if (ret === 0) return new Float64Array(0);
      var view = new Float64Array(memoryBuffer(), outPtr, ret * 2);
      return new Float64Array(view);
    } finally {
      free(inPtr, encLen);
      free(outPtr, maxF64 * 8);
    }
  }

  function decodeRing(encoded) {
    var flat = decodeRingFlat(encoded);
    var n = flat.length >> 1;
    var out = new Array(n);
    for (var i = 0; i < n; i++) out[i] = [flat[i * 2], flat[i * 2 + 1]];
    return out;
  }

  function ringToFlat(ring) {
    if (!ring) return new Float64Array(0);
    if (ring instanceof Float64Array) return ring;
    if (ArrayBuffer.isView(ring)) return Float64Array.from(ring);
    var len = ring.length;
    if (!len) return new Float64Array(0);
    var first = ring[0];
    if (Array.isArray(first) || (ArrayBuffer.isView(first) && first.length === 2)) {
      var flat = new Float64Array(len * 2);
      for (var i = 0; i < len; i++) {
        var p = ring[i];
        flat[i * 2] = p[0];
        flat[i * 2 + 1] = p[1];
      }
      return flat;
    }
    return Float64Array.from(ring);
  }

  function pointsToFlat(points) {
    if (!points) return new Float64Array(0);
    if (points instanceof Float64Array) return points;
    if (ArrayBuffer.isView(points)) return Float64Array.from(points);
    var len = points.length;
    if (!len) return new Float64Array(0);
    var first = points[0];
    if (Array.isArray(first) || (ArrayBuffer.isView(first) && first.length === 2)) {
      var flat = new Float64Array(len * 2);
      for (var i = 0; i < len; i++) {
        var p = points[i];
        flat[i * 2] = p[0];
        flat[i * 2 + 1] = p[1];
      }
      return flat;
    }
    return Float64Array.from(points);
  }

  function pointInRing(lng, lat, ring) {
    ensureReady();
    var flat = ringToFlat(ring);
    if (flat.length < 6) {
      if (flat.length === 0) return false;
      throw new Error('AtlasFullWasm: geo_point_in_ring invalid ring length ' + flat.length);
    }
    if (flat.length % 2 !== 0) {
      throw new Error('AtlasFullWasm: geo_point_in_ring odd coordinate count ' + flat.length);
    }
    var bytes = flat.length * 8;
    var ptr = alloc(bytes, 8);
    try {
      new Float64Array(memoryBuffer(), ptr, flat.length).set(flat);
      state.counters.pointInRing += 1;
      var ret = state.exports.geo_point_in_ring(lng, lat, ptr, flat.length);
      if (ret < 0) throw new Error('AtlasFullWasm: geo_point_in_ring failed (' + ret + ')');
      return ret === 1;
    } finally {
      free(ptr, bytes);
    }
  }

  function pointInPolygon(lng, lat, rings) {
    ensureReady();
    if (!rings || !rings.length) return false;
    var flats = new Array(rings.length);
    var totalF64 = 0;
    for (var i = 0; i < rings.length; i++) {
      var flat = ringToFlat(rings[i]);
      if (flat.length % 2 !== 0) {
        throw new Error('AtlasFullWasm: geo_point_in_polygon odd coordinate count in ring ' + i);
      }
      flats[i] = flat;
      totalF64 += flat.length;
    }
    if (totalF64 === 0) return false;
    var ringCount = rings.length;
    var offsets = new Uint32Array(ringCount + 1);
    var pointCursor = 0;
    for (var r = 0; r < ringCount; r++) {
      offsets[r] = pointCursor;
      pointCursor += flats[r].length >> 1;
    }
    offsets[ringCount] = pointCursor;
    var ptsBytes = totalF64 * 8;
    var offBytes = offsets.length * 4;
    var ptsPtr = alloc(ptsBytes, 8);
    var offPtr = alloc(offBytes, 4);
    try {
      var ptsView = new Float64Array(memoryBuffer(), ptsPtr, totalF64);
      var f64Cursor = 0;
      for (var k = 0; k < ringCount; k++) {
        ptsView.set(flats[k], f64Cursor);
        f64Cursor += flats[k].length;
      }
      new Uint32Array(memoryBuffer(), offPtr, offsets.length).set(offsets);
      state.counters.pointInPolygon += 1;
      var ret = state.exports.geo_point_in_polygon(lng, lat, ptsPtr, totalF64, offPtr, offsets.length);
      if (ret < 0) throw new Error('AtlasFullWasm: geo_point_in_polygon failed (' + ret + ')');
      return ret === 1;
    } finally {
      free(ptsPtr, ptsBytes);
      free(offPtr, offBytes);
    }
  }

  function pointInShape(lng, lat, shape) {
    ensureReady();
    if (!shape) return false;
    if (shape.type === 'Polygon') return pointInPolygon(lng, lat, shape.coordinates);
    if (shape.type === 'MultiPolygon') {
      var polys = shape.coordinates || [];
      for (var i = 0; i < polys.length; i++) {
        if (pointInPolygon(lng, lat, polys[i])) return true;
      }
      return false;
    }
    return false;
  }

  // ---- resident ring pool + shape index -----------------------------------

  function initPool(maxRings, maxPoints) {
    ensureReady();
    var ret = state.exports.pool_init(maxRings >>> 0, maxPoints >>> 0);
    if (ret !== 0) throw new Error('AtlasFullWasm: pool_init failed (' + ret + ')');
    state.shapesRegistered = 0;
    state.ringCounts = new Map();
    return ret;
  }

  function loadVlqRing(ringId, encoded) {
    ensureReady();
    var bytes = bytesFrom(encoded);
    var encLen = bytes.length;
    var id = ringId >>> 0;
    var buf = allocSlice(encLen, 1);
    try {
      if (encLen > 0) new Uint8Array(memoryBuffer(), buf.ptr, encLen).set(bytes);
      state.counters.poolLoad += 1;
      var ret = state.exports.pool_load_vlq_ring(id, buf.ptr, encLen);
      if (ret < 0) throw new Error('AtlasFullWasm: pool_load_vlq_ring(' + id + ') failed (' + ret + ')');
      state.ringCounts.set(id, ret);
      return ret;
    } finally {
      free(buf.ptr, buf.size);
    }
  }

  function loadRawRing(ringId, coords) {
    ensureReady();
    var flat = pointsToFlat(coords);
    if (flat.length % 2 !== 0) {
      throw new Error('AtlasFullWasm: pool_load_raw_ring odd coordinate count ' + flat.length);
    }
    var id = ringId >>> 0;
    var bytes = flat.length * 8;
    var buf = allocSlice(bytes, 8);
    try {
      if (flat.length > 0) new Float64Array(memoryBuffer(), buf.ptr, flat.length).set(flat);
      state.counters.poolLoad += 1;
      var ret = state.exports.pool_load_raw_ring(id, buf.ptr, flat.length);
      if (ret < 0) throw new Error('AtlasFullWasm: pool_load_raw_ring(' + id + ') failed (' + ret + ')');
      state.ringCounts.set(id, ret);
      return ret;
    } finally {
      free(buf.ptr, buf.size);
    }
  }

  function getRingInfo(ringId) {
    ensureReady();
    var ptr = alloc(7 * 8, 8);
    try {
      var ret = state.exports.pool_get_ring_info(ringId >>> 0, ptr, 7);
      if (ret !== 0) throw new Error('AtlasFullWasm: pool_get_ring_info(' + ringId + ') failed (' + ret + ')');
      var v = new Float64Array(memoryBuffer(), ptr, 7);
      var info = {
        ptOffset: v[0],
        ptCount: v[1],
        minLng: v[2],
        minLat: v[3],
        maxLng: v[4],
        maxLat: v[5],
        signedArea2: v[6],
      };
      if (info.ptCount > 0) state.ringCounts.set(ringId >>> 0, info.ptCount);
      return info;
    } finally {
      free(ptr, 7 * 8);
    }
  }

  function registerShapes(shapeDefs) {
    ensureReady();
    var defs = shapeDefs || [];
    var base = state.shapesRegistered;
    if (!defs.length) return base;
    var ringIds = [];
    var polyRingOffsets = [];
    var shapePolyOffsets = [0];
    var ringCursor = 0;
    var polyCursor = 0;
    for (var s = 0; s < defs.length; s++) {
      var shape = defs[s] || [];
      for (var p = 0; p < shape.length; p++) {
        var poly = shape[p] || [];
        polyRingOffsets.push(ringCursor);
        for (var r = 0; r < poly.length; r++) {
          ringIds.push(poly[r] >>> 0);
          ringCursor += 1;
        }
        polyCursor += 1;
      }
      shapePolyOffsets.push(polyCursor);
    }
    polyRingOffsets.push(ringCursor);

    var ringArr = Uint32Array.from(ringIds);
    var polyOffArr = Uint32Array.from(polyRingOffsets);
    var shapeOffArr = Uint32Array.from(shapePolyOffsets);
    var ringBuf = allocSlice(ringArr.length * 4, 4);
    var polyBuf = allocSlice(polyOffArr.length * 4, 4);
    var shapeBuf = allocSlice(shapeOffArr.length * 4, 4);
    try {
      if (ringArr.length > 0) new Uint32Array(memoryBuffer(), ringBuf.ptr, ringArr.length).set(ringArr);
      new Uint32Array(memoryBuffer(), polyBuf.ptr, polyOffArr.length).set(polyOffArr);
      new Uint32Array(memoryBuffer(), shapeBuf.ptr, shapeOffArr.length).set(shapeOffArr);
      state.counters.poolRegister += 1;
      var ret = state.exports.pool_register_shapes(
        ringBuf.ptr, ringArr.length,
        polyBuf.ptr, polyOffArr.length,
        shapeBuf.ptr, shapeOffArr.length
      );
      if (ret < 0) throw new Error('AtlasFullWasm: pool_register_shapes failed (' + ret + ')');
      state.shapesRegistered += ret;
      return base;
    } finally {
      free(ringBuf.ptr, ringBuf.size);
      free(polyBuf.ptr, polyBuf.size);
      free(shapeBuf.ptr, shapeBuf.size);
    }
  }

  function pointInShapeId(shapeId, lng, lat) {
    ensureReady();
    state.counters.pointInShape += 1;
    var ret = state.exports.pool_point_in_shape(shapeId >>> 0, lng, lat);
    if (ret < 0) throw new Error('AtlasFullWasm: pool_point_in_shape(' + shapeId + ') failed (' + ret + ')');
    return ret === 1;
  }

  function hitTestShapes(shapeIds, lng, lat) {
    ensureReady();
    var ids = shapeIds instanceof Uint32Array ? shapeIds : Uint32Array.from(shapeIds || []);
    if (!ids.length) return [];
    var idsBytes = ids.length * 4;
    var outBytes = ids.length * 4;
    var idsPtr = alloc(idsBytes, 4);
    var outPtr = alloc(outBytes, 4);
    try {
      new Uint32Array(memoryBuffer(), idsPtr, ids.length).set(ids);
      state.counters.hitTestShapes += 1;
      var ret = state.exports.pool_hit_test_shapes(idsPtr, ids.length, lng, lat, outPtr, ids.length);
      if (ret < 0) throw new Error('AtlasFullWasm: pool_hit_test_shapes failed (' + ret + ')');
      var n = Math.min(ret, ids.length);
      if (n === 0) return [];
      return Array.from(new Uint32Array(memoryBuffer(), outPtr, n));
    } finally {
      free(idsPtr, idsBytes);
      free(outPtr, outBytes);
    }
  }

  function hitTestBatch(shapeIds, queryPts) {
    ensureReady();
    var ids = shapeIds instanceof Uint32Array ? shapeIds : Uint32Array.from(shapeIds || []);
    var flat = pointsToFlat(queryPts);
    if (flat.length % 2 !== 0) {
      throw new Error('AtlasFullWasm: hitTestBatch odd query coordinate count ' + flat.length);
    }
    var qCount = flat.length >> 1;
    if (qCount === 0) {
      return { counts: new Uint32Array(0), firstHit: new Int32Array(0), processed: 0 };
    }
    var idsBuf = allocSlice(ids.length * 4, 4);
    var qBytes = flat.length * 8;
    var qPtr = alloc(qBytes, 8);
    var countsPtr = alloc(qCount * 4, 4);
    var firstPtr = alloc(qCount * 4, 4);
    try {
      if (ids.length > 0) new Uint32Array(memoryBuffer(), idsBuf.ptr, ids.length).set(ids);
      new Float64Array(memoryBuffer(), qPtr, flat.length).set(flat);
      state.counters.hitTestBatch += 1;
      var ret = state.exports.pool_hit_test_batch(
        idsBuf.ptr, ids.length,
        qPtr, flat.length,
        countsPtr, qCount,
        firstPtr, qCount
      );
      if (ret < 0) throw new Error('AtlasFullWasm: pool_hit_test_batch failed (' + ret + ')');
      var n = Math.min(ret, qCount);
      var counts = new Uint32Array(new Uint32Array(memoryBuffer(), countsPtr, n));
      var firstHit = new Int32Array(new Int32Array(memoryBuffer(), firstPtr, n));
      return { counts: counts, firstHit: firstHit, processed: n };
    } finally {
      free(idsBuf.ptr, idsBuf.size);
      free(qPtr, qBytes);
      free(countsPtr, qCount * 4);
      free(firstPtr, qCount * 4);
    }
  }

  function poolStats() {
    ensureReady();
    var ptr = alloc(4 * 4, 4);
    try {
      var ret = state.exports.pool_stats(ptr, 4);
      if (ret !== 0) throw new Error('AtlasFullWasm: pool_stats failed (' + ret + ')');
      var v = new Uint32Array(memoryBuffer(), ptr, 4);
      var stats = {
        ringsLoaded: v[0],
        pointsLoaded: v[1],
        shapesLoaded: v[2],
        heapBytesEst: v[3],
      };
      state.shapesRegistered = stats.shapesLoaded;
      return stats;
    } finally {
      free(ptr, 4 * 4);
    }
  }

  function resetPool() {
    ensureReady();
    var ret = state.exports.pool_reset();
    if (ret !== 0) throw new Error('AtlasFullWasm: pool_reset failed (' + ret + ')');
    state.shapesRegistered = 0;
    state.ringCounts = new Map();
    return ret;
  }

  function memoryBytes() {
    ensureReady();
    return state.exports.memory.buffer.byteLength;
  }

  // ---- batch projection / nearest / layout --------------------------------

  function projectRingFromPool(ringId, opts) {
    ensureReady();
    var id = ringId >>> 0;
    var o = opts || {};
    var orientHole = (o.orientHole === undefined ? 0 : o.orientHole) | 0;
    var smooth = (o.smooth === undefined ? 0 : o.smooth) | 0;
    var ptCount = state.ringCounts.get(id);
    if (!ptCount) {
      var info = getRingInfo(id);
      ptCount = info.ptCount;
    }
    if (!ptCount || ptCount <= 0) throw new Error('AtlasFullWasm: projectRingFromPool invalid ring ' + id);

    function run(mode) {
      var perVertex = mode === 1 ? 7 : 2;
      var outLen = ptCount * perVertex;
      var outBytes = outLen * 8;
      var outPtr = alloc(outBytes, 8);
      try {
        state.counters.projectBatch += 1;
        var ret = state.exports.geo_project_ring_from_pool(id, orientHole, mode, outPtr, outLen);
        if (ret === -3 && mode === 1) return { fallback: true };
        if (ret < 0) throw new Error('AtlasFullWasm: geo_project_ring_from_pool(' + id + ', smooth=' + mode + ') failed (' + ret + ')');
        if (ret === 0) return mode === 1
          ? { count: 0, controls: new Float64Array(0) }
          : { count: 0, points: new Float64Array(0) };
        var view = new Float64Array(memoryBuffer(), outPtr, ret * perVertex);
        var copy = new Float64Array(view);
        if (mode === 1) return { count: ret, controls: copy };
        return { count: ret, points: copy };
      } finally {
        free(outPtr, outBytes);
      }
    }

    var result = run(smooth);
    if (result && result.fallback) {
      result = run(0);
      if (result && !result.fallback) result.fallbackFromSmooth = true;
      return result;
    }
    return result;
  }

  function projectPointsBatch(flatLngLat) {
    ensureReady();
    var flat = pointsToFlat(flatLngLat);
    if (flat.length % 2 !== 0) {
      throw new Error('AtlasFullWasm: projectPointsBatch odd coordinate count ' + flat.length);
    }
    if (flat.length === 0) return new Float64Array(0);
    var bytes = flat.length * 8;
    var inPtr = alloc(bytes, 8);
    var outPtr = alloc(bytes, 8);
    try {
      new Float64Array(memoryBuffer(), inPtr, flat.length).set(flat);
      state.counters.projectBatch += 1;
      var ret = state.exports.geo_project_points_batch(inPtr, flat.length, outPtr, flat.length);
      if (ret < 0) throw new Error('AtlasFullWasm: geo_project_points_batch failed (' + ret + ')');
      if (ret === 0) return new Float64Array(0);
      var view = new Float64Array(memoryBuffer(), outPtr, ret * 2);
      return new Float64Array(view);
    } finally {
      free(inPtr, bytes);
      free(outPtr, bytes);
    }
  }

  function nearestPoints(lng, lat, flatPts, k) {
    ensureReady();
    var flat = pointsToFlat(flatPts);
    if (flat.length % 2 !== 0) {
      throw new Error('AtlasFullWasm: nearestPoints odd coordinate count ' + flat.length);
    }
    var n = flat.length >> 1;
    var kk = Math.min(k >>> 0, n);
    if (kk === 0) return { idx: new Uint32Array(0), km: new Float64Array(0) };
    var ptsBytes = flat.length * 8;
    var ptsPtr = allocSlice(ptsBytes, 8).ptr;
    var idxBytes = kk * 4;
    var kmBytes = kk * 8;
    var idxPtr = alloc(idxBytes, 4);
    var kmPtr = alloc(kmBytes, 8);
    try {
      if (flat.length > 0) new Float64Array(memoryBuffer(), ptsPtr, flat.length).set(flat);
      state.counters.nearestPoints += 1;
      var ret = state.exports.geo_nearest_points_batch(lng, lat, ptsPtr, flat.length, kk, idxPtr, kk, kmPtr, kk);
      if (ret < 0) throw new Error('AtlasFullWasm: geo_nearest_points_batch failed (' + ret + ')');
      var nOut = Math.min(ret, kk);
      var idx = new Uint32Array(new Uint32Array(memoryBuffer(), idxPtr, nOut));
      var km = new Float64Array(new Float64Array(memoryBuffer(), kmPtr, nOut));
      return { idx: idx, km: km };
    } finally {
      free(ptsPtr, ptsBytes > 0 ? ptsBytes : 4);
      free(idxPtr, idxBytes);
      free(kmPtr, kmBytes);
    }
  }

  function boxesToFlat(boxes) {
    if (!boxes) return new Float64Array(0);
    if (boxes instanceof Float64Array) return boxes;
    if (ArrayBuffer.isView(boxes)) return Float64Array.from(boxes);
    var len = boxes.length;
    if (!len) return new Float64Array(0);
    var first = boxes[0];
    if (Array.isArray(first) || ArrayBuffer.isView(first)) {
      var flat = new Float64Array(len * 4);
      for (var i = 0; i < len; i++) {
        var b = boxes[i];
        flat[i * 4] = b[0];
        flat[i * 4 + 1] = b[1];
        flat[i * 4 + 2] = b[2];
        flat[i * 4 + 3] = b[3];
      }
      return flat;
    }
    return Float64Array.from(boxes);
  }

  function layoutLabels(boxes, priorities) {
    ensureReady();
    var flat = boxesToFlat(boxes);
    if (flat.length % 4 !== 0) {
      throw new Error('AtlasFullWasm: layoutLabels boxes length must be 4*n, got ' + flat.length);
    }
    var n = flat.length >> 2;
    var pri = priorities instanceof Int32Array ? priorities : Int32Array.from(priorities || []);
    if (pri.length !== n) {
      throw new Error('AtlasFullWasm: layoutLabels priorities length ' + pri.length + ' != label count ' + n);
    }
    if (n === 0) return new Uint8Array(0);
    var boxBytes = flat.length * 8;
    var priBytes = n * 4;
    var outBytes = n;
    var boxPtr = alloc(boxBytes, 8);
    var priPtr = alloc(priBytes, 4);
    var outPtr = alloc(outBytes, 1);
    try {
      new Float64Array(memoryBuffer(), boxPtr, flat.length).set(flat);
      new Int32Array(memoryBuffer(), priPtr, n).set(pri);
      state.counters.labelLayout += 1;
      var ret = state.exports.geo_layout_labels_batch(boxPtr, flat.length, priPtr, n, outPtr, n);
      if (ret < 0) throw new Error('AtlasFullWasm: geo_layout_labels_batch failed (' + ret + ')');
      return new Uint8Array(new Uint8Array(memoryBuffer(), outPtr, n));
    } finally {
      free(boxPtr, boxBytes);
      free(priPtr, priBytes);
      free(outPtr, outBytes);
    }
  }

  function resetCounters() {
    var c = state.counters;
    for (var k in c) if (Object.prototype.hasOwnProperty.call(c, k)) c[k] = 0;
    return c;
  }

  function isReady() {
    return state.ready;
  }

  var AtlasFullWasm = {
    API_VERSION: API_VERSION,
    init: init,
    initWasm: init,
    isReady: isReady,
    project: project,
    projectPoint: project,
    unproject: unproject,
    unprojectPoint: unproject,
    greatCircleKm: greatCircleKm,
    decodeRing: decodeRing,
    decodeVlqRing: decodeRing,
    decodeRingFlat: decodeRingFlat,
    pointInRing: pointInRing,
    pointInPolygon: pointInPolygon,
    pointInShape: pointInShape,
    initPool: initPool,
    loadVlqRing: loadVlqRing,
    loadRawRing: loadRawRing,
    getRingInfo: getRingInfo,
    registerShapes: registerShapes,
    pointInShapeId: pointInShapeId,
    hitTestShapes: hitTestShapes,
    hitTestBatch: hitTestBatch,
    poolStats: poolStats,
    resetPool: resetPool,
    memoryBytes: memoryBytes,
    projectRingFromPool: projectRingFromPool,
    projectPointsBatch: projectPointsBatch,
    nearestPoints: nearestPoints,
    layoutLabels: layoutLabels,
    resetCounters: resetCounters,
    alloc: alloc,
    free: free,
    raw: null,
    apiVersion: 0,
    get backend() { return state.ready ? 'blood-wasm' : 'uninitialized'; },
    get ready() { return initPromise; },
    get counters() { return state.counters; },
    get wasmExports() { return state.exports ? Object.keys(state.exports) : []; },
    get wasmUrl() { return state.wasmUrl; },
    get wasmBytes() { return state.wasmBytes; },
  };

  return AtlasFullWasm;
});
