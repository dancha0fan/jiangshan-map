/* F3 full data store: loads original scripts read-only, builds WASM resident pool,
 * and exposes window.AtlasFullData per full/CONTRACTS.md §3. */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.AtlasFullDataFactory = api;
    if (root.document && !root.AtlasFullData) {
      root.AtlasFullData = api.createBrowserAtlasFullData(root);
    }
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var ORIGINAL_SCRIPTS = [
    'china_geo_data.js',
    'atlas_boot.js',
    'map_data.js',
    'lore_data.js',
    'i18n_dict.js',
    'atlas_snapshots.js'
  ];
  var SOURCE_BASE = {
    license: 'GPL-3.0 (original project, Copyright (c) 2026 DeanChensj)',
    dataTerms: 'CHGIS V6 and Hartwell China Historical GIS derived boundaries/territories: academic, non-commercial use only; not relicensed under GPL-3.0. See README.md Credits & License.',
    scripts: ORIGINAL_SCRIPTS.map(function (f) { return '../js/' + f; })
  };

  function extractRawSnapshotData(source) {
    var str = String(source || '');
    var start = str.indexOf('const D =');
    if (start < 0) start = str.search(/const\s+D\s*=/);
    if (start < 0) throw new Error('extractRawSnapshotData: const D not found');
    var j = str.indexOf('{', start);
    if (j < 0) throw new Error('extractRawSnapshotData: D literal not found');
    var depth = 0;
    var inStr = false;
    var esc = false;
    var end = -1;
    for (var k = j; k < str.length; k++) {
      var c = str[k];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') {
        inStr = true;
      } else if (c === '{') {
        depth++;
      } else if (c === '}') {
        depth--;
        if (depth === 0) { end = k; break; }
      }
    }
    if (end < 0) throw new Error('extractRawSnapshotData: unterminated D literal');
    return JSON.parse(str.slice(j, end + 1));
  }

  var VLQ_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-';
  var VLQ_LOOKUP = (function () {
    var table = new Uint8Array(128);
    for (var i = 0; i < 64; i++) table[VLQ_ALPHABET.charCodeAt(i)] = i;
    return table;
  })();

  function decodeVlqRingString(s) {
    var ring = [];
    var i = 0;
    var n = s.length;
    var x = 0;
    var y = 0;
    while (i < n) {
      var b, sh = 0, v = 0;
      do { b = VLQ_LOOKUP[s.charCodeAt(i++)]; v |= (b & 31) << sh; sh += 5; } while (b >= 32);
      x += (v & 1) ? ~(v >>> 1) : (v >>> 1);
      sh = 0; v = 0;
      do { b = VLQ_LOOKUP[s.charCodeAt(i++)]; v |= (b & 31) << sh; sh += 5; } while (b >= 32);
      y += (v & 1) ? ~(v >>> 1) : (v >>> 1);
      ring.push([x / 100, y / 100]);
    }
    return ring;
  }

  // Initialize window.ATLAS_SNAPSHOTS from the same raw D parsed out of the
  // fetched atlas_snapshots.js source. Keeps lazy shape coordinates and never
  // evaluates fetched source as code; rawData.f stays pristine for WASM decode.
  function buildSnapshotsFromRawData(rawData, targetWin) {
    if (!rawData || !rawData.d || !rawData.f || !rawData.r) {
      throw new Error('buildSnapshotsFromRawData: D={r,f,d} missing');
    }
    var ringCache = new Array(rawData.r.length);
    var featureCache = new Array(rawData.f.length);
    function ring(idx) {
      var cached = ringCache[idx];
      if (cached) return cached;
      cached = decodeVlqRingString(rawData.r[idx]);
      ringCache[idx] = cached;
      return cached;
    }
    function feature(idx) {
      var cached = featureCache[idx];
      if (cached) return cached;
      var raw = rawData.f[idx];
      if (!raw) return raw;
      var copy = {};
      var keys = Object.keys(raw);
      for (var k = 0; k < keys.length; k++) {
        if (keys[k] !== 'shape') copy[keys[k]] = raw[keys[k]];
      }
      var sh = raw.shape;
      if (sh && (sh._p || sh._m)) {
        if (sh._p) {
          var polyIds = sh._p;
          var polyShape = { type: 'Polygon' };
          Object.defineProperty(polyShape, 'coordinates', {
            enumerable: true,
            configurable: true,
            get: function () {
              var v = polyIds.map(function (id) { return ring(id); });
              Object.defineProperty(this, 'coordinates', {
                value: v, writable: true, enumerable: true, configurable: true
              });
              return v;
            }
          });
          copy.shape = polyShape;
        } else {
          var multiIds = sh._m;
          var multiShape = { type: 'MultiPolygon' };
          Object.defineProperty(multiShape, 'coordinates', {
            enumerable: true,
            configurable: true,
            get: function () {
              var v = multiIds.map(function (ids) {
                return ids.map(function (id) { return ring(id); });
              });
              Object.defineProperty(this, 'coordinates', {
                value: v, writable: true, enumerable: true, configurable: true
              });
              return v;
            }
          });
          copy.shape = multiShape;
        }
      } else if (sh) {
        copy.shape = sh;
      }
      featureCache[idx] = copy;
      return copy;
    }
    var out = {};
    Object.keys(rawData.d).forEach(function (key) {
      var s = rawData.d[key];
      if (Array.isArray(s)) {
        out[key] = s.map(function (idx) { return feature(idx); });
      } else if (s && typeof s === 'object') {
        var sc = {};
        Object.keys(s).forEach(function (sk) {
          var sv = s[sk];
          if ((sk === 'polities' || sk === 'prefectures' || sk === 'regions') && Array.isArray(sv)) {
            sc[sk] = sv.map(function (idx) { return feature(idx); });
          } else {
            sc[sk] = sv;
          }
        });
        out[key] = sc;
      }
    });
    if (targetWin) {
      targetWin.ATLAS_SNAPSHOTS = out;
      targetWin.ATLAS_FULL_SNAPSHOTS_LOADED = true;
    }
    return out;
  }

  function pointInRingJS(lng, lat, ring) {
    if (!ring || !ring.length) return false;
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1];
      var xj = ring[j][0], yj = ring[j][1];
      if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }
  function pointInPolygonRingsJS(lng, lat, rings) {
    if (!rings || !rings.length || !pointInRingJS(lng, lat, rings[0])) return false;
    for (var k = 1; k < rings.length; k++) {
      if (pointInRingJS(lng, lat, rings[k])) return false;
    }
    return true;
  }
  function pointInShapeJS(lng, lat, shapeObj) {
    if (!shapeObj) return false;
    var coords = shapeObj.coordinates;
    if (!coords) return false;
    if (shapeObj.type === 'Polygon') return pointInPolygonRingsJS(lng, lat, coords);
    if (shapeObj.type === 'MultiPolygon') {
      for (var i = 0; i < coords.length; i++) {
        if (pointInPolygonRingsJS(lng, lat, coords[i])) return true;
      }
    }
    return false;
  }
  function greatCircleKmJS(a, b) {
    var dLat = (b[1] - a[1]) * Math.PI / 180;
    var dLng = (b[0] - a[0]) * Math.PI / 180;
    var s = Math.pow(Math.sin(dLat * 0.5), 2) +
      Math.cos(a[1] * Math.PI / 180) * Math.cos(b[1] * Math.PI / 180) * Math.pow(Math.sin(dLng * 0.5), 2);
    return 12742 * Math.asin(Math.sqrt(s));
  }

  function nodeParts() {
    if (typeof require !== 'function') return null;
    try {
      return {
        i18n: require('./i18n.js'),
        timeline: require('./timeline.js'),
        genealogy: require('./genealogy.js'),
        search: require('./search.js')
      };
    } catch (e) {
      return null;
    }
  }

  function createAtlasFullData(env, options) {
    env = env || {};
    options = options || {};
    var parts = options.parts || (env && env.AtlasFullDataParts) || nodeParts();
    if (!parts || !parts.i18n || !parts.timeline || !parts.genealogy || !parts.search) {
      throw new Error('AtlasFullData: data modules missing (i18n/timeline/genealogy/search)');
    }
    var dynasties = env.DYNASTY_DATA || [];
    var rawSnapshots = env.ATLAS_SNAPSHOTS || {};
    var provinces = env.PROVINCE_OUTLINES || [];
    var corridors = env.CORRIDOR_DATA || [];
    var hydro = env.HYDRO_DATA || { rivers: [], lakes: [], labels: [] };
    var lore = env.ATLAS_LORE_DATA || {};
    var enLocale = env.EN_LOCALE || { strings: {}, dynasties: {}, milestones: {}, corridors: {}, dict: {} };
    if (!dynasties.length) throw new Error('AtlasFullData: DYNASTY_DATA missing');
    if (!Object.keys(rawSnapshots).length) throw new Error('AtlasFullData: ATLAS_SNAPSHOTS missing');
    if (!Object.keys(lore).length) throw new Error('AtlasFullData: ATLAS_LORE_DATA missing');

    var lang = options.lang === 'en' ? 'en' : 'zh';
    var i18n = parts.i18n.createI18n({ dynasties: dynasties, enLocale: enLocale, lang: lang });
    var timeline = parts.timeline.createTimeline({
      dynasties: dynasties, snapshots: rawSnapshots, provinces: provinces,
      corridors: corridors, hydro: hydro, lore: lore, i18n: i18n, lang: lang
    });
    var snapshots = timeline.snapshots;

    // Raw VLQ source / D extraction.
    var rawData = options.rawSnapshotData || null;
    var rawSource = options.rawSnapshotSource || null;
    var rawExtractError = '';
    var nodeRawPath = options.rawSourcePath;
    if (!nodeRawPath && typeof __dirname === 'string' && typeof require === 'function') {
      try {
        var pathMod = require('path');
        nodeRawPath = pathMod.join(__dirname, '..', 'js', 'atlas_snapshots.js');
      } catch (_) {}
    }
    if (!rawSource && !rawData && nodeRawPath && typeof require === 'function') {
      try { rawSource = require('fs').readFileSync(nodeRawPath, 'utf8'); }
      catch (e) { rawExtractError = e && e.message ? e.message : String(e); }
    }
    if (!rawData && rawSource) {
      try { rawData = extractRawSnapshotData(rawSource); }
      catch (e) { rawExtractError = e && e.message ? e.message : String(e); }
    }

    var wasm = options.wasm || env.AtlasFullWasm || null;
    var wasmUsable = Boolean(
      wasm && typeof wasm.decodeRing === 'function' && wasm.backend !== 'uninitialized'
    );
    var decodeError = options.decodeError || rawExtractError || '';
    if (!wasmUsable) {
      decodeError = decodeError || options.wasmError || (wasm ? 'AtlasFullWasm not initialized' : 'AtlasFullWasm not loaded');
    }
    var decodeBackend = rawData && wasmUsable ? 'blood-wasm' : 'original-js';
    var pipBackend = 'original-js';
    var pipError = '';
    var rawFeatureIdx = new WeakMap();
    var featureShapeId = new WeakMap();
    var shapeIdByRawIdx = [];
    var provinceShapeIds = [];
    var provinceRingIds = [];
    var provinceIndexByCode = Object.create(null);
    var poolReady = false;
    var poolStatsCache = null;

    provinces.forEach(function (p, i) {
      if (p && p.code !== undefined) provinceIndexByCode[String(p.code)] = i;
    });

    function rawIndicesFor(key, bucket) {
      if (!rawData || !rawData.d) return null;
      var entry = rawData.d[key];
      if (!entry || Array.isArray(entry)) return null;
      var arr = entry[bucket];
      if ((!arr || !arr.length) && bucket === 'prefectures' && entry.prefRef && rawData.d[entry.prefRef]) {
        arr = rawData.d[entry.prefRef].prefectures;
      }
      if ((!arr || !arr.length) && bucket === 'regions' && entry.regionRef && rawData.d[entry.regionRef]) {
        arr = rawData.d[entry.regionRef].regions;
      }
      return Array.isArray(arr) && arr.length ? arr : null;
    }

    // Map hydrated feature objects -> raw D.f indices (for shapeId / ringIds).
    if (rawData) {
      Object.keys(snapshots).forEach(function (key) {
        if (key === 'neighbors') return;
        var snap = snapshots[key];
        if (!snap || Array.isArray(snap)) return;
        ['polities', 'prefectures', 'regions'].forEach(function (bucket) {
          var rawArr = rawIndicesFor(key, bucket);
          if (!rawArr) return;
          var arr = snap[bucket] || [];
          for (var i = 0; i < arr.length && i < rawArr.length; i++) {
            if (arr[i] && rawArr[i] !== undefined && rawArr[i] !== null) rawFeatureIdx.set(arr[i], rawArr[i]);
          }
        });
      });
      var neigh = rawSnapshots.neighbors || [];
      var neighRaw = rawData.d && rawData.d.neighbors;
      if (Array.isArray(neighRaw)) {
        for (var ni = 0; ni < neigh.length && ni < neighRaw.length; ni++) {
          if (neigh[ni]) rawFeatureIdx.set(neigh[ni], neighRaw[ni]);
        }
      }
    }

    // Build WASM resident ring pool + shape table (best effort; explicit fallback).
    function countVlqPoints(s) {
      var terminators = 0;
      for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        // Alphabet index < 32 is 'A'-'Z' (65-90) or 'a'-'f' (97-102).
        if ((c >= 65 && c <= 90) || (c >= 97 && c <= 102)) terminators++;
      }
      return terminators >> 1;
    }
    if (rawData && wasmUsable) {
      try {
        if (typeof wasm.initPool !== 'function' || typeof wasm.loadVlqRing !== 'function' ||
          typeof wasm.loadRawRing !== 'function' || typeof wasm.registerShapes !== 'function') {
          throw new Error('AtlasFullWasm resident pool ABI missing');
        }
        var R = rawData.r.length;
        var totalPoints = 0;
        for (var ri = 0; ri < R; ri++) totalPoints += countVlqPoints(rawData.r[ri]);
        var provRingDefs = [];
        var provRingCount = 0;
        var provPoints = 0;
        provinces.forEach(function (prov) {
          var polys = [];
          (prov.rings || []).forEach(function (poly) {
            var polyIds = [];
            (poly || []).forEach(function (ring) {
              var id = R + provRingCount++;
              polyIds.push(id);
              provPoints += (ring || []).length;
              provRingDefs.push({ id: id, ring: ring });
            });
            polys.push(polyIds);
          });
          provinceRingIds.push(polys);
        });
        var maxRings = R + provRingCount;
        var maxPoints = totalPoints + provPoints + 16;
        var initRes = wasm.initPool(maxRings, maxPoints);
        if (typeof initRes === 'number' && initRes < 0) throw new Error('initPool failed: ' + initRes);
        for (ri = 0; ri < R; ri++) {
          var lr = wasm.loadVlqRing(ri, rawData.r[ri]);
          if (typeof lr === 'number' && lr < 0) throw new Error('loadVlqRing failed at ' + ri + ': ' + lr);
        }
        provRingDefs.forEach(function (d) {
          var flat = new Float64Array(d.ring.length * 2);
          for (var k = 0; k < d.ring.length; k++) {
            flat[k * 2] = d.ring[k][0];
            flat[k * 2 + 1] = d.ring[k][1];
          }
          var rr = wasm.loadRawRing(d.id, flat);
          if (typeof rr === 'number' && rr < 0) throw new Error('loadRawRing failed at ' + d.id + ': ' + rr);
        });
        var shapeDefs = [];
        rawData.f.forEach(function (f) {
          var sh = f.shape || {};
          if (sh._p) shapeDefs.push([sh._p.slice()]);
          else if (sh._m) shapeDefs.push(sh._m.map(function (p) { return p.slice(); }));
          else shapeDefs.push([]);
        });
        var rawFeatureCount = rawData.f.length;
        provinces.forEach(function (prov, pi) { shapeDefs.push(provinceRingIds[pi]); });
        var base = wasm.registerShapes(shapeDefs);
        if (typeof base === 'number' && base < 0) throw new Error('registerShapes failed: ' + base);
        if (base === undefined || base === null) base = 0;
        for (var si = 0; si < rawFeatureCount; si++) shapeIdByRawIdx[si] = base + si;
        for (var pi2 = 0; pi2 < provinces.length; pi2++) provinceShapeIds[pi2] = base + rawFeatureCount + pi2;
        // Populate WeakMap for raw feature objects (hydrated snapshots + neighbors).
        Object.keys(snapshots).forEach(function (key) {
          if (key === 'neighbors') return;
          var snap = snapshots[key];
          if (!snap || Array.isArray(snap)) return;
          ['polities', 'prefectures', 'regions'].forEach(function (bucket) {
            (snap[bucket] || []).forEach(function (f) {
              var ridx = rawFeatureIdx.get(f);
              if (ridx !== undefined && shapeIdByRawIdx[ridx] !== undefined) featureShapeId.set(f, shapeIdByRawIdx[ridx]);
            });
          });
        });
        (rawSnapshots.neighbors || []).forEach(function (f) {
          var ridx = rawFeatureIdx.get(f);
          if (ridx !== undefined && shapeIdByRawIdx[ridx] !== undefined) featureShapeId.set(f, shapeIdByRawIdx[ridx]);
        });
        poolReady = true;
        pipBackend = 'blood-wasm-resident';
        poolStatsCache = typeof wasm.poolStats === 'function' ? wasm.poolStats() : null;
      } catch (e) {
        pipError = e && e.message ? e.message : String(e);
        poolReady = false;
        pipBackend = 'original-js';
        try { if (typeof wasm.resetPool === 'function') wasm.resetPool(); } catch (_) {}
      }
    }

    function shapeIdOf(feature) {
      if (!feature) return null;
      if (feature.shapeId !== undefined && feature.shapeId !== null) return feature.shapeId;
      if (feature.shape && feature.shape.shapeId !== undefined && feature.shape.shapeId !== null) return feature.shape.shapeId;
      var hit = featureShapeId.get(feature);
      return hit === undefined ? null : hit;
    }
    function provinceIdxOf(feature) {
      if (!feature) return null;
      if (feature.provinceCode !== undefined && provinceIndexByCode[String(feature.provinceCode)] !== undefined) {
        return provinceIndexByCode[String(feature.provinceCode)];
      }
      if (feature.fullTitle) {
        for (var i = 0; i < provinces.length; i++) {
          if (provinces[i].title === feature.fullTitle) return i;
        }
      }
      return null;
    }

    var shapeWrapperCache = Object.create(null);
    function makeShape(feature, rawIdx, provIdx) {
      var cacheKey = rawIdx !== null && rawIdx !== undefined ? 'r:' + rawIdx
        : provIdx !== null && provIdx !== undefined ? 'p:' + provIdx : null;
      if (cacheKey && shapeWrapperCache[cacheKey]) return shapeWrapperCache[cacheKey];
      var originalShape = feature && feature.shape ? feature.shape : null;
      var rawShape = rawIdx !== null && rawIdx !== undefined && rawData && rawData.f[rawIdx] ? rawData.f[rawIdx].shape : null;
      var type = rawShape
        ? (rawShape._p ? 'Polygon' : rawShape._m ? 'MultiPolygon' : (rawShape.type || 'Polygon'))
        : provIdx !== null && provIdx !== undefined
          ? 'MultiPolygon'
          : (originalShape && originalShape.type) || 'Polygon';
      var ringIds = null;
      if (rawShape) {
        if (rawShape._p) ringIds = [rawShape._p.slice()];
        else if (rawShape._m) ringIds = rawShape._m.map(function (poly) { return poly.slice(); });
      } else if (provIdx !== null && provIdx !== undefined && provinceRingIds[provIdx]) {
        ringIds = provinceRingIds[provIdx];
      }
      var shapeId = rawIdx !== null && rawIdx !== undefined && shapeIdByRawIdx[rawIdx] !== undefined
        ? shapeIdByRawIdx[rawIdx]
        : provIdx !== null && provIdx !== undefined && provinceShapeIds[provIdx] !== undefined
          ? provinceShapeIds[provIdx]
          : shapeIdOf(feature);
      var coordsCache = null;
      var shapeObj = {
        type: type,
        shapeId: shapeId === undefined ? null : shapeId,
        ringIds: ringIds
      };
      Object.defineProperty(shapeObj, 'coordinates', {
        enumerable: true,
        configurable: true,
        get: function () {
          if (coordsCache) return coordsCache;
          if (provIdx !== null && provIdx !== undefined && provinces[provIdx]) {
            coordsCache = provinces[provIdx].rings;
            return coordsCache;
          }
          if (rawShape && rawData && wasmUsable) {
            try {
              if (rawShape._p) {
                coordsCache = rawShape._p.map(function (id) { return wasm.decodeRing(rawData.r[id]); });
              } else if (rawShape._m) {
                coordsCache = rawShape._m.map(function (poly) {
                  return poly.map(function (id) { return wasm.decodeRing(rawData.r[id]); });
                });
              }
              if (coordsCache) return coordsCache;
            } catch (e) {
              decodeError = decodeError || (e && e.message ? e.message : String(e));
            }
          }
          coordsCache = originalShape ? originalShape.coordinates : [];
          return coordsCache;
        }
      });
      if (cacheKey) shapeWrapperCache[cacheKey] = shapeObj;
      return shapeObj;
    }

    function wrapFeature(feature, snapKey, bucket, idx) {
      var rawIdx = rawFeatureIdx.get(feature);
      if (rawIdx === undefined) rawIdx = null;
      var provIdx = rawIdx === null ? provinceIdxOf(feature) : null;
      var shape = makeShape(feature, rawIdx, provIdx);
      var out = {};
      var keys = Object.keys(feature || {});
      for (var i = 0; i < keys.length; i++) {
        if (keys[i] !== 'shape') out[keys[i]] = feature[keys[i]];
      }
      out.id = snapKey + ':' + bucket + ':' + idx;
      out.shapeId = shape.shapeId;
      out.shape = shape;
      return out;
    }
    function wrapFeatures(arr, snapKey, bucket) {
      if (!Array.isArray(arr)) return [];
      var out = new Array(arr.length);
      for (var i = 0; i < arr.length; i++) out[i] = wrapFeature(arr[i], snapKey, bucket, i);
      return out;
    }

    var snapshotViewCache = Object.create(null);
    function buildSnapshotView(snapKey) {
      if (snapshotViewCache[snapKey]) return snapshotViewCache[snapKey];
      var raw = snapshots[snapKey];
      if (!raw || Array.isArray(raw)) return null;
      var polities = wrapFeatures(raw.polities, snapKey, 'polities');
      var prefectures = wrapFeatures(raw.prefectures, snapKey, 'prefectures');
      var regions = wrapFeatures(raw.regions, snapKey, 'regions');
      var view = {
        snapKey: snapKey,
        caption: raw.caption || '',
        note: raw.note || '',
        polities: polities,
        prefectures: prefectures,
        regions: regions,
        counts: { polities: polities.length, prefectures: prefectures.length, regions: regions.length }
      };
      snapshotViewCache[snapKey] = view;
      return view;
    }

    function getSnapshot(yearOrKey) {
      if (typeof yearOrKey === 'string') {
        if (yearOrKey === 'neighbors' || Array.isArray(snapshots[yearOrKey])) return null;
        var keyBase = timeline.getSnapshot(yearOrKey);
        if (!keyBase) return null;
        var view = buildSnapshotView(yearOrKey);
        if (!view) return null;
        var yKey = keyBase.year;
        var dKey = yKey !== null && yKey !== undefined ? timeline.dynastyAt(yKey) : null;
        var phKey = dKey && yKey !== null && yKey !== undefined ? timeline.resolvePhase(dKey, yKey) : null;
        return Object.assign({}, view, { year: yKey, dynasty: dKey, phase: phKey });
      }
      var y = timeline.clampYear(yearOrKey);
      var d = timeline.dynastyAt(y);
      var ph = timeline.resolvePhase(d, y);
      var snapKey = timeline.resolveSnapKey(d, y);
      var raw = snapshots[snapKey];
      if (!raw) return null;
      var snapView = buildSnapshotView(snapKey);
      return Object.assign({}, snapView, {
        year: y, snapKey: snapKey, dynasty: d, phase: ph,
        caption: raw.caption || '', note: raw.note || ''
      });
    }

    var neighborsCache = null;
    function getNeighbors() {
      if (neighborsCache) return neighborsCache;
      neighborsCache = wrapFeatures(rawSnapshots.neighbors || [], 'neighbors', 'neighbors');
      return neighborsCache;
    }
    var modernProvincesCache = null;
    function getModernProvinces() {
      if (modernProvincesCache) return modernProvincesCache;
      modernProvincesCache = provinces.map(function (prov, idx) {
        var shape = makeShape({ shape: { type: 'MultiPolygon', coordinates: prov.rings } }, null, idx);
        return Object.assign({}, prov, { shapeId: shape.shapeId, shape: shape });
      });
      return modernProvincesCache;
    }

    // ---------------- Geometry helpers (WASM resident pool; explicit JS fallback) ----------------
    function greatCircleKm(a, b) {
      if (wasmUsable && typeof wasm.greatCircleKm === 'function') {
        try { return wasm.greatCircleKm(a, b); } catch (_) {}
      }
      return greatCircleKmJS(a, b);
    }
    function pointInFeature(lng, lat, feature) {
      if (!feature) return false;
      var sid = shapeIdOf(feature);
      if (wasmUsable && sid !== null && typeof wasm.pointInShapeId === 'function') {
        try { return Boolean(wasm.pointInShapeId(sid, lng, lat)); }
        catch (e) { pipError = pipError || (e && e.message ? e.message : String(e)); }
      }
      var shape = feature.shape || feature;
      return pointInShapeJS(lng, lat, shape);
    }
    function pointInShape(lng, lat, shapeOrFeature) {
      return pointInFeature(lng, lat, shapeOrFeature);
    }
    function polityAt(lng, lat, snap) {
      if (!snap) return null;
      var polities = snap.polities || [];
      if (!polities.length) return null;
      if (wasmUsable && typeof wasm.hitTestShapes === 'function') {
        var ids = [];
        polities.forEach(function (p) {
          var sid = shapeIdOf(p);
          if (sid !== null) ids.push(sid);
        });
        if (ids.length) {
          try {
            var hits = wasm.hitTestShapes(ids, lng, lat) || [];
            var set = new Set(hits);
            var firstNon = null;
            var firstNeigh = null;
            polities.forEach(function (p) {
              var sid = shapeIdOf(p);
              if (sid === null || !set.has(sid)) return;
              if (p.role !== 'neighbor') { if (!firstNon) firstNon = p; }
              else if (!firstNeigh) firstNeigh = p;
            });
            return firstNon || firstNeigh || null;
          } catch (e) { pipError = pipError || (e && e.message ? e.message : String(e)); }
        }
      }
      var fallbackNon = null;
      var fallbackNeigh = null;
      polities.forEach(function (p) {
        if (!pointInFeature(lng, lat, p)) return;
        if (p.role !== 'neighbor') { if (!fallbackNon) fallbackNon = p; }
        else if (!fallbackNeigh) fallbackNeigh = p;
      });
      return fallbackNon || fallbackNeigh || null;
    }
    function hitTestAt(lng, lat, snapOrYear) {
      var snap = snapOrYear;
      if (!snap || typeof snap !== 'object' || Array.isArray(snap)) {
        snap = getSnapshot(snapOrYear);
      }
      if (!snap) return { polity: null, regions: [], prefectures: [] };
      if (snap.snapKey === 's_prc' || (snap.dynasty && snap.dynasty.key === 'prc')) {
        var modernLoc = resolveModernLocationAt(lng, lat);
        var prcPolity = modernLoc.inModernChina
          ? { title: '中华人民共和国', synthetic: true }
          : (modernLoc.modernTitle ? { title: modernLoc.modernTitle, synthetic: true } : null);
        var prcRegions = modernLoc.inModernChina && modernLoc.modernTitle
          ? [{ title: modernLoc.modernTitle, synthetic: true }]
          : [];
        var prcPrefs = [];
        if (modernLoc.inModernChina && modernLoc.modernTitle && genealogy) {
          var prcDyn = snap.dynasty || timeline.dynastyAt(2026);
          var prcNear = genealogy.findNearestSettlement(prcDyn.settlements, lng, lat, 175);
          if (prcNear && prcNear.km <= 25 && prcNear.s && prcNear.s.ancient &&
            modernLoc.modernTitle.indexOf(prcNear.s.ancient) !== 0) {
            prcPrefs = [{ title: prcNear.s.ancient, synthetic: true }];
          }
        }
        return { polity: prcPolity, regions: prcRegions, prefectures: prcPrefs };
      }
      var polities = snap.polities || [];
      var regions = snap.regions || [];
      var prefectures = snap.prefectures || [];
      if (wasmUsable && typeof wasm.hitTestShapes === 'function') {
        var ids = [];
        polities.concat(regions, prefectures).forEach(function (f) {
          var sid = shapeIdOf(f);
          if (sid !== null) ids.push(sid);
        });
        if (ids.length) {
          try {
            var hits = wasm.hitTestShapes(ids, lng, lat) || [];
            var set = new Set(hits);
            var polity = null;
            var neigh = null;
            polities.forEach(function (p) {
              var sid = shapeIdOf(p);
              if (sid === null || !set.has(sid)) return;
              if (p.role !== 'neighbor') { if (!polity) polity = p; }
              else if (!neigh) neigh = p;
            });
            return {
              polity: polity || neigh || null,
              regions: regions.filter(function (r) { var sid = shapeIdOf(r); return sid !== null && set.has(sid); }),
              prefectures: prefectures.filter(function (p) { var sid = shapeIdOf(p); return sid !== null && set.has(sid); })
            };
          } catch (e) { pipError = pipError || (e && e.message ? e.message : String(e)); }
        }
      }
      var polityFb = null;
      var neighFb = null;
      polities.forEach(function (p) {
        if (!pointInFeature(lng, lat, p)) return;
        if (p.role !== 'neighbor') { if (!polityFb) polityFb = p; }
        else if (!neighFb) neighFb = p;
      });
      return {
        polity: polityFb || neighFb || null,
        regions: regions.filter(function (r) { return pointInFeature(lng, lat, r); }),
        prefectures: prefectures.filter(function (p) { return pointInFeature(lng, lat, p); })
      };
    }
    function hitTestMany(lng, lat, entries) {
      if (!Array.isArray(entries)) return [];
      if (!(wasmUsable && typeof wasm.hitTestShapes === 'function')) {
        return entries.map(function (e) { return hitTestAt(lng, lat, e.snap); });
      }
      var ids = [];
      entries.forEach(function (e) {
        var snap = e.snap || {};
        (snap.polities || []).concat(snap.regions || [], snap.prefectures || []).forEach(function (f) {
          var sid = shapeIdOf(f);
          if (sid !== null) ids.push(sid);
        });
      });
      if (!ids.length) return entries.map(function (e) { return hitTestAt(lng, lat, e.snap); });
      var set;
      try {
        var hits = wasm.hitTestShapes(ids, lng, lat) || [];
        set = new Set(hits);
      } catch (e) {
        pipError = pipError || (e && e.message ? e.message : String(e));
        return entries.map(function (e) { return hitTestAt(lng, lat, e.snap); });
      }
      return entries.map(function (e) {
        var snap = e.snap || {};
        var polities = snap.polities || [];
        var regions = snap.regions || [];
        var prefs = snap.prefectures || [];
        var polity = null;
        var neigh = null;
        polities.forEach(function (p) {
          var sid = shapeIdOf(p);
          if (sid === null || !set.has(sid)) return;
          if (p.role !== 'neighbor') { if (!polity) polity = p; }
          else if (!neigh) neigh = p;
        });
        return {
          polity: polity || neigh || null,
          regions: regions.filter(function (r) { var sid = shapeIdOf(r); return sid !== null && set.has(sid); }),
          prefectures: prefs.filter(function (p) { var sid = shapeIdOf(p); return sid !== null && set.has(sid); })
        };
      });
    }
    function resolveModernLocationAt(lng, lat) {
      if (wasmUsable && typeof wasm.hitTestShapes === 'function') {
        var ids = [];
        var map = [];
        provinces.forEach(function (prov, i) {
          if (String(prov.code).indexOf('_JD') !== -1) return;
          if (provinceShapeIds[i] !== undefined) { ids.push(provinceShapeIds[i]); map.push({ kind: 'prov', prov: prov }); }
        });
        var neigh = rawSnapshots.neighbors || [];
        neigh.forEach(function (nb) {
          var sid = shapeIdOf(nb);
          if (sid !== null) { ids.push(sid); map.push({ kind: 'neigh', nb: nb }); }
        });
        if (ids.length) {
          try {
            var hits = wasm.hitTestShapes(ids, lng, lat) || [];
            var set = new Set(hits);
            for (var mi = 0; mi < map.length; mi++) {
              var entry = map[mi];
              var eid = entry.kind === 'prov' ? provinceShapeIds[provinces.indexOf(entry.prov)] : shapeIdOf(entry.nb);
              if (eid !== undefined && set.has(eid)) {
                return entry.kind === 'prov'
                  ? { modernTitle: entry.prov.title, inModernChina: true }
                  : { modernTitle: entry.nb.title, inModernChina: false };
              }
            }
            return { modernTitle: '', inModernChina: false };
          } catch (e) { pipError = pipError || (e && e.message ? e.message : String(e)); }
        }
      }
      for (var pi = 0; pi < provinces.length; pi++) {
        var prov = provinces[pi];
        if (String(prov.code).indexOf('_JD') !== -1) continue;
        var polys = prov.rings || [];
        for (var r = 0; r < polys.length; r++) {
          if (pointInPolygonRingsJS(lng, lat, polys[r])) {
            return { modernTitle: prov.title, inModernChina: true };
          }
        }
      }
      var neighFb = rawSnapshots.neighbors || [];
      for (var n = 0; n < neighFb.length; n++) {
        if (pointInShapeJS(lng, lat, neighFb[n].shape)) {
          return { modernTitle: neighFb[n].title, inModernChina: false };
        }
      }
      return { modernTitle: '', inModernChina: false };
    }
    function nearestIndex(items, lng, lat, maxKm) {
      if (!Array.isArray(items) || !items.length) return null;
      if (wasmUsable && typeof wasm.nearestPoints === 'function') {
        var flat = [];
        var map = [];
        items.forEach(function (s, i) {
          if (!s || !Array.isArray(s.coord)) return;
          flat.push(s.coord[0], s.coord[1]);
          map.push(i);
        });
        if (map.length) {
          try {
            var k = Math.min(map.length, 8);
            var res = wasm.nearestPoints(lng, lat, new Float64Array(flat), k);
            if (res && res.idx && res.idx.length) {
              var best = null;
              for (var j = 0; j < res.idx.length; j++) {
                var item = items[map[res.idx[j]]];
                var km = res.km[j];
                if (!item || km === undefined || km === null) continue;
                if (maxKm !== undefined && km > maxKm) continue;
                if (!best || km < best.km) best = { item: item, km: km };
              }
              return best;
            }
          } catch (e) { pipError = pipError || (e && e.message ? e.message : String(e)); }
        }
      }
      var fb = null;
      var fbKm = maxKm === undefined ? Infinity : maxKm;
      for (var i = 0; i < items.length; i++) {
        var s = items[i];
        if (!s || !Array.isArray(s.coord)) continue;
        var kmFb = greatCircleKm([lng, lat], s.coord);
        if (kmFb < fbKm) { fbKm = kmFb; fb = { item: s, km: kmFb }; }
      }
      return fb;
    }

    timeline.setPolityAt(polityAt);

    var genealogy = parts.genealogy.createGenealogy({
      dynasties: dynasties,
      timeline: timeline,
      i18n: i18n,
      lore: lore,
      provinces: provinces,
      snapshots: snapshots,
      enLocale: enLocale,
      lang: lang,
      pointInFeature: pointInFeature,
      hitTestAt: hitTestAt,
      hitTestMany: hitTestMany,
      resolveModernLocationAt: resolveModernLocationAt,
      greatCircleKm: greatCircleKm,
      nearestIndex: nearestIndex
    });

    var searchModule = parts.search.createSearch({
      dynasties: dynasties,
      timeline: timeline,
      i18n: i18n,
      lore: lore,
      snapshots: snapshots,
      enLocale: enLocale,
      lang: lang,
      collectPersonEvents: genealogy.collectPersonEvents,
      resolvePerson: genealogy.resolvePerson,
      personSearchAliases: genealogy.personSearchAliases
    });

    var source = {
      license: SOURCE_BASE.license,
      dataTerms: SOURCE_BASE.dataTerms,
      scripts: SOURCE_BASE.scripts.slice(),
      decodeBackend: decodeBackend,
      pipBackend: pipBackend,
      decodeError: decodeError,
      pipError: pipError,
      poolReady: poolReady,
      poolStats: poolStatsCache
    };

    function flattenNear(hit) {
      if (!hit || !hit.s) return null;
      var out = Object.assign({}, hit.s, { item: hit.s, s: hit.s, km: hit.km, distanceKm: hit.km });
      return out;
    }
    function nearestSettlement(items, lng, lat, maxKm) {
      return flattenNear(genealogy.findNearestSettlement(items, lng, lat, maxKm));
    }
    function nearestCity(lng, lat, maxKm) {
      return flattenNear(genealogy.findNearestSettlement(
        genealogy.getCanonicalPlaces(), lng, lat, maxKm === undefined ? 170 : maxKm
      ));
    }
    function findCoLocatedSettlement(dynastyOrYear, lng, lat, maxKm) {
      var hit = genealogy.findCoLocatedSettlement(dynastyOrYear, lng, lat, maxKm);
      if (hit && hit.distanceKm === undefined) hit.distanceKm = hit.km;
      return hit;
    }
    function findPrefectureAt(lng, lat, snapOrYear) {
      var hit = hitTestAt(lng, lat, snapOrYear);
      return hit.prefectures && hit.prefectures.length ? hit.prefectures[0] : null;
    }
    function inspectAt(lng, lat, yearOrDynasty, lang) {
      var l = lang === 'en' ? 'en' : 'zh';
      var y = typeof yearOrDynasty === 'number'
        ? timeline.clampYear(yearOrDynasty)
        : yearOrDynasty && typeof yearOrDynasty === 'object' && yearOrDynasty.year !== undefined
          ? timeline.clampYear(yearOrDynasty.year)
          : timeline.dynasties[0].focusYear;
      var d = yearOrDynasty && typeof yearOrDynasty === 'object'
        ? yearOrDynasty
        : timeline.dynastyAt(y);
      var snap = getSnapshot(y);
      var eraHit = genealogy.resolveEraPlaceAt(Number(lng), Number(lat), d, snap, null, null);
      var modernProvince = eraHit.modernLoc.inModernChina
        ? i18n.trTerm(eraHit.modernLoc.modernTitle, l)
        : null;
      var nearestCity = null;
      if (eraHit.near && eraHit.near.s) {
        var ns = eraHit.near.s;
        nearestCity = {
          ancient: l === 'en' ? i18n.trTerm(ns.ancient, 'en') : ns.ancient,
          modern: l === 'en' ? i18n.trModernCity(ns.modern || '', 'en') : (ns.modern || ''),
          distanceKm: Math.round(eraHit.near.km)
        };
        if (ns.isCapital) nearestCity.isCapital = true;
        if (ns.remark) nearestCity.remark = l === 'en' ? i18n.trTerm(ns.remark, 'en') : ns.remark;
      }
      function fmtAdmin(item) {
        var isEmigre = item.category === '侨州' || item.category === '侨郡';
        if (l === 'en') return i18n.trTerm(item.title, 'en') + (isEmigre ? ' (Emigre)' : '');
        return item.title + (item.category && !item.title.endsWith(item.category) ? '(' + item.category + ')' : '');
      }
      var regions = d.key === 'prc'
        ? (modernProvince ? [modernProvince] : [])
        : Array.from(new Set((eraHit.regionObjs || []).map(fmtAdmin)));
      var rawProvTitle = eraHit.modernLoc.inModernChina ? eraHit.modernLoc.modernTitle : null;
      var rawNearAncient = eraHit.near && eraHit.near.s ? eraHit.near.s.ancient : '';
      var prefectures = d.key === 'prc'
        ? (rawProvTitle && nearestCity && nearestCity.distanceKm <= 25 && rawNearAncient &&
            rawProvTitle.indexOf(rawNearAncient) !== 0 ? [nearestCity.ancient] : [])
        : Array.from(new Set((eraHit.prefObjs || []).map(fmtAdmin)));
      var closestOverall = genealogy.findNearestSettlement(genealogy.getCanonicalPlaces(), Number(lng), Number(lat), 160);
      var passHit = genealogy.findNearbyPass(Number(lng), Number(lat), 30);
      var matchedPass = passHit && !(closestOverall && closestOverall.km < passHit.km) ? passHit.pass : null;
      var identityModern = genealogy.resolveModernIdentity(Number(lng), Number(lat), '', eraHit.modernLoc.modernTitle, closestOverall);
      var lore = genealogy.resolvePlaceLoreBanner(Number(lng), Number(lat), matchedPass, identityModern, null, l);
      return {
        polity: eraHit.polity ? i18n.trTerm(eraHit.polity, l) : null,
        regions: regions,
        prefectures: prefectures,
        modernProvince: modernProvince,
        nearestCity: nearestCity,
        lore: lore || null
      };
    }

    var api = {
      source: source,
      getDynasties: function () { return timeline.dynasties; },
      clampYear: timeline.clampYear,
      findDynastyIndex: timeline.findDynastyIndex,
      dynastyAt: timeline.dynastyAt,
      resolvePhase: timeline.resolvePhase,
      resolveSnapKey: timeline.resolveSnapKey,
      getSnapshot: getSnapshot,
      getNeighbors: getNeighbors,
      getModernProvinces: getModernProvinces,
      getActiveHydro: timeline.getActiveHydro,
      getActiveCorridors: timeline.getActiveCorridors,
      getSettlements: timeline.getSettlements,
      getPasses: timeline.getPasses,
      getMilestones: timeline.getMilestones,
      getActiveMilestoneIndex: timeline.getActiveMilestoneIndex,
      formatYear: timeline.formatYear,
      formatSpan: i18n.formatSpan,
      formatEraLabel: timeline.formatEraLabel,
      eventEraLabel: timeline.eventEraLabel,
      resolveEraSpan: timeline.resolveEraSpan,
      resolveRegionalEraSpan: timeline.resolveRegionalEraSpan,
      getEraSpans: function () { return timeline.CHINESE_ERA_SPANS; },
      getRegionalEraTracks: function () { return timeline.REGIONAL_ERA_TRACKS; },
      buildGenealogy: genealogy.buildGenealogy,
      resolvePlace: genealogy.resolvePlace,
      parseRouteParams: genealogy.parseRouteParams,
      parsePlaceTokens: genealogy.parsePlaceTokens,
      parseYearList: genealogy.parseYearList,
      parsePlaceList: genealogy.parsePlaceList,
      search: searchModule.search,
      getSearchIndex: searchModule.getIndex,
      getSearchIndexStats: searchModule.indexStats,
      getJourneys: genealogy.getJourneys,
      getPersonProfiles: genealogy.getPersonProfiles,
      resolvePerson: genealogy.resolvePerson,
      collectPersonEvents: genealogy.collectPersonEvents,
      buildChallengeDeck: genealogy.buildChallengeDeck,
      evaluateChallengeGuess: genealogy.evaluateChallengeGuess,
      challengePointsForKm: genealogy.challengePointsForKm,
      stripPromptParenthetical: genealogy.stripPromptParenthetical,
      sanitizeChallengeClue: genealogy.sanitizeChallengeClue,
      resolveModernIdentity: genealogy.resolveModernIdentity,
      resolveEraPlaceAt: genealogy.resolveEraPlaceAt,
      formatPersonSpan: genealogy.formatPersonSpan,
      personSearchAliases: genealogy.personSearchAliases,
      getCityLore: genealogy.getCityLore,
      t: i18n.t,
      trTerm: i18n.trTerm,
      trModernCity: i18n.trModernCity,
      trDynasty: i18n.trDynasty,
      trMilestone: i18n.trMilestone,
      trCorridor: i18n.trCorridor,
      dynastyName: i18n.dynastyName,
      dynastyBadge: i18n.dynastyBadge,
      dynastySeat: i18n.dynastySeat,
      dynastySummary: i18n.dynastySummary,
      localizeDynasty: i18n.localizeDynasty,
      milestoneHeadline: i18n.milestoneHeadline,
      milestoneSite: i18n.milestoneSite,
      corridorTitle: i18n.corridorTitle,
      corridorSummary: i18n.corridorSummary,
      hitTestAt: hitTestAt,
      inspectAt: inspectAt,
      polityAt: polityAt,
      pointInFeature: pointInFeature,
      pointInShape: pointInShape,
      findPrefectureAt: findPrefectureAt,
      findCoLocatedSettlement: findCoLocatedSettlement,
      nearestSettlement: nearestSettlement,
      nearestCity: nearestCity,
      findNearbyPass: genealogy.findNearbyPass,
      getCanonicalPlaces: genealogy.getCanonicalPlaces,
      resolveModernLocationAt: resolveModernLocationAt,
      greatCircleKm: greatCircleKm,
      resolvePlaceLoreBanner: genealogy.resolvePlaceLoreBanner,
      collectPlaceEventsForDynasty: genealogy.collectPlaceEventsForDynasty,
      getWasm: function () { return wasm; },
      getTimeline: function () { return timeline; },
      getI18n: function () { return i18n; },
      getRawSnapshotData: function () { return rawData; }
    };
    api.ready = Promise.resolve(api);
    api.init = function () { return Promise.resolve(api); };
    return api;
  }

  // Browser wrapper: loads sibling data modules + original ../js/*.js read-only.
  function createBrowserAtlasFullData(win) {
    var scriptUrl = '';
    try {
      var cs = win.document && win.document.currentScript;
      if (cs && cs.src) scriptUrl = cs.src;
    } catch (_) {}
    var version = scriptUrl ? new URL(scriptUrl).search : '';
    var dataDir = scriptUrl ? new URL('./', scriptUrl).href : './';
    var jsDir = scriptUrl ? new URL(/\/full\/data\//.test(scriptUrl) ? '../../js/' : '../js/', scriptUrl).href : '../js/';
    var core = null;
    var initPromise = null;

    function loadScript(src) {
      return new Promise(function (resolve, reject) {
        var s = win.document.createElement('script');
        s.src = src + version;
        s.async = false;
        s.onload = function () { resolve(); };
        s.onerror = function () { reject(new Error('AtlasFullData: failed to load ' + src)); };
        win.document.head.appendChild(s);
      });
    }
    function ensureParts() {
      win.AtlasFullDataParts = win.AtlasFullDataParts || {};
      var need = [
        ['i18n', 'i18n.js'],
        ['timeline', 'timeline.js'],
        ['genealogy', 'genealogy.js'],
        ['search', 'search.js']
      ];
      var chain = Promise.resolve();
      need.forEach(function (entry) {
        chain = chain.then(function () {
          if (win.AtlasFullDataParts[entry[0]]) return null;
          return loadScript(dataDir + entry[1]);
        });
      });
      return chain;
    }
    function resolveAgainst(raw, baseHref) {
      try {
        var resolved = new URL(String(raw), baseHref).href;
        if (!/\/$/.test(resolved)) resolved += '/';
        return resolved;
      } catch (_) {
        var text = String(raw);
        return text.charAt(text.length - 1) === '/' ? text : text + '/';
      }
    }
    function candidateJsBases(opts) {
      var out = [];
      function add(url) {
        if (url && out.indexOf(url) === -1) out.push(url);
      }
      var pageHref = '';
      var pagePath = '';
      try {
        pageHref = (win.location && win.location.href) || dataDir;
        pagePath = new URL(pageHref).pathname || '';
      } catch (_) {
        pageHref = dataDir;
      }
      if (opts && opts.dataBase) {
        add(resolveAgainst(opts.dataBase, pageHref));
      }
      // Script-relative first: /full/data/store.js and root /data/store.js both
      // resolve data relative to the deployment base without copying original data files.
      if (scriptUrl) {
        try { add(new URL(/\/full\/data\//.test(scriptUrl) ? '../../js/' : '../js/', scriptUrl).href); } catch (_) {}
      }
      // Page-relative fallback for full/index.html (../js/) and future root
      // index.html (js/); URL normalization maps both to /js/.
      if (/\/full(\/|$)/.test(pagePath)) {
        add(resolveAgainst('../js/', pageHref));
        add(resolveAgainst('js/', pageHref));
      } else {
        add(resolveAgainst('js/', pageHref));
        add(resolveAgainst('../js/', pageHref));
      }
      add(jsDir);
      return out;
    }
    function ensureOriginal(base) {
      var checks = [
        ['china_geo_data.js', function () { return win.PROVINCE_OUTLINES && win.HYDRO_DATA; }],
        ['atlas_boot.js', function () { return win.ATLAS_SNAPSHOTS; }],
        ['map_data.js', function () { return win.DYNASTY_DATA && win.CORRIDOR_DATA; }],
        ['lore_data.js', function () { return win.ATLAS_LORE_DATA; }],
        ['i18n_dict.js', function () { return win.EN_LOCALE && win.EN_LOCALE.dict && Object.keys(win.EN_LOCALE.dict).length; }]
      ];
      var chain = Promise.resolve();
      checks.forEach(function (entry) {
        chain = chain.then(function () {
          if (entry[1]()) return null;
          return loadScript(base + entry[0]);
        });
      });
      return chain.then(function () {
        for (var i = 0; i < checks.length; i++) {
          if (!checks[i][1]()) {
            throw new Error('AtlasFullData: failed to initialize ' + checks[i][0] + ' from ' + base);
          }
        }
        return base;
      });
    }
    function ensureOriginalCandidates(candidates) {
      var index = 0;
      function next(lastError) {
        if (index >= candidates.length) {
          return Promise.reject(lastError || new Error('AtlasFullData: original data scripts unavailable'));
        }
        var base = candidates[index++];
        return ensureOriginal(base).then(function () { return base; }, function (err) { return next(err); });
      }
      return next(null);
    }
    function fetchRawSource(base) {
      var fetchFn = typeof win.fetch === 'function' ? win.fetch.bind(win) : (typeof fetch === 'function' ? fetch : null);
      if (!fetchFn) return Promise.resolve({ error: 'fetch unavailable for raw VLQ source' });
      return Promise.resolve(fetchFn(base + 'atlas_snapshots.js' + version)).then(function (resp) {
        if (!resp || !resp.ok) throw new Error('HTTP ' + (resp && resp.status));
        return resp.text();
      }).then(function (text) {
        var rawData = null;
        var extractError = '';
        try { rawData = extractRawSnapshotData(text); }
        catch (e) { extractError = e && e.message ? e.message : String(e); }
        var snapshotInit = { initialized: false, reused: false, error: '' };
        if (rawData) {
          var alreadyFull = Boolean(win.ATLAS_FULL_SNAPSHOTS_LOADED && win.ATLAS_SNAPSHOTS && win.ATLAS_SNAPSHOTS.s_prc);
          if (alreadyFull) {
            snapshotInit.reused = true;
          } else {
            try {
              buildSnapshotsFromRawData(rawData, win);
              snapshotInit.initialized = true;
            } catch (e) {
              snapshotInit.error = e && e.message ? e.message : String(e);
            }
          }
        } else if (win.ATLAS_FULL_SNAPSHOTS_LOADED && win.ATLAS_SNAPSHOTS && win.ATLAS_SNAPSHOTS.s_prc) {
          snapshotInit.reused = true;
        }
        var error = extractError || snapshotInit.error || '';
        return { source: text, rawData: rawData, snapshotInit: snapshotInit, error: error };
      }, function (e) {
        return { error: e && e.message ? e.message : String(e) };
      });
    }
    function ensureWasm(provided) {
      var wasm = provided || win.AtlasFullWasm;
      if (!wasm) return Promise.resolve({ error: 'AtlasFullWasm not loaded' });
      if (wasm.backend === 'blood-wasm' || wasm.apiVersion === 2) return Promise.resolve({ wasm: wasm });
      if (typeof wasm.init !== 'function') return Promise.resolve({ error: 'AtlasFullWasm.init missing' });
      try {
        return Promise.resolve(wasm.init()).then(function () { return { wasm: wasm }; }, function (e) {
          return { error: e && e.message ? e.message : String(e) };
        });
      } catch (e) {
        return Promise.resolve({ error: e && e.message ? e.message : String(e) });
      }
    }
    function requireCore() {
      if (!core) throw new Error('AtlasFullData not ready: await AtlasFullData.ready (or init())');
      return core;
    }

    var api = {
      ready: null,
      source: {
        license: SOURCE_BASE.license,
        dataTerms: SOURCE_BASE.dataTerms,
        scripts: SOURCE_BASE.scripts.slice(),
        decodeBackend: 'original-js',
        pipBackend: 'original-js'
      },
      init: function (opts) {
        opts = opts || {};
        if (core) return Promise.resolve(api);
        if (!initPromise) {
          var candidates = candidateJsBases(opts);
          initPromise = ensureParts().then(function () {
            return ensureOriginalCandidates(candidates);
          }).then(function (base) {
            return Promise.all([ensureWasm(opts.wasm), fetchRawSource(base)]).then(function (res) {
              var wasmInfo = res[0] || {};
              var rawInfo = res[1] || {};
              var fullSnapshotsReady = Boolean(
                win.ATLAS_FULL_SNAPSHOTS_LOADED && win.ATLAS_SNAPSHOTS && win.ATLAS_SNAPSHOTS.s_prc
              );
              if (rawInfo.error && !fullSnapshotsReady) {
                throw new Error('AtlasFullData: failed to initialize snapshots from fetched source: ' + rawInfo.error);
              }
              var coreOpts = {};
              Object.keys(opts).forEach(function (k) { coreOpts[k] = opts[k]; });
              if (!coreOpts.wasm) coreOpts.wasm = wasmInfo.wasm || null;
              if (wasmInfo.error) coreOpts.wasmError = wasmInfo.error;
              if (!coreOpts.rawSnapshotData && rawInfo.rawData) coreOpts.rawSnapshotData = rawInfo.rawData;
              if (!coreOpts.rawSnapshotData && !coreOpts.rawSnapshotSource && rawInfo.source) {
                coreOpts.rawSnapshotSource = rawInfo.source;
              }
              if (rawInfo.error) coreOpts.decodeError = rawInfo.error;
              core = createAtlasFullData(win, coreOpts);
              core.source.dataBase = base;
              core.source.snapshotInit = rawInfo.snapshotInit || null;
              api.source = core.source;
              return api;
            });
          }).catch(function (err) {
            initPromise = null;
            throw err;
          });
        }
        return initPromise;
      }
    };
    function delegate(name) {
      return function () {
        var c = requireCore();
        return c[name].apply(c, arguments);
      };
    }
    [
      'getDynasties', 'clampYear', 'findDynastyIndex', 'dynastyAt', 'resolvePhase', 'resolveSnapKey',
      'getSnapshot', 'getNeighbors', 'getModernProvinces', 'getActiveHydro', 'getActiveCorridors',
      'getSettlements', 'getPasses', 'getMilestones', 'getActiveMilestoneIndex', 'formatYear',
      'formatSpan', 'formatEraLabel', 'eventEraLabel', 'resolveEraSpan', 'resolveRegionalEraSpan',
      'getEraSpans', 'getRegionalEraTracks', 'buildGenealogy', 'resolvePlace', 'parseRouteParams',
      'parsePlaceTokens', 'parseYearList', 'parsePlaceList', 'search', 'getSearchIndex',
      'getSearchIndexStats', 'getJourneys', 'getPersonProfiles', 'resolvePerson', 'collectPersonEvents',
      'buildChallengeDeck', 'evaluateChallengeGuess', 'challengePointsForKm',
      'stripPromptParenthetical', 'sanitizeChallengeClue', 'resolveModernIdentity', 'resolveEraPlaceAt',
      'formatPersonSpan', 'personSearchAliases', 'getCityLore', 't', 'trTerm',
      'trModernCity', 'trDynasty', 'trMilestone', 'trCorridor', 'dynastyName', 'dynastyBadge',
      'dynastySeat', 'dynastySummary', 'localizeDynasty', 'milestoneHeadline', 'milestoneSite',
      'corridorTitle', 'corridorSummary', 'hitTestAt', 'inspectAt', 'polityAt', 'pointInFeature', 'pointInShape',
      'findPrefectureAt', 'findCoLocatedSettlement', 'nearestSettlement', 'nearestCity', 'findNearbyPass',
      'getCanonicalPlaces', 'resolveModernLocationAt', 'greatCircleKm', 'resolvePlaceLoreBanner',
      'collectPlaceEventsForDynasty', 'getWasm', 'getTimeline', 'getI18n', 'getRawSnapshotData'
    ].forEach(function (name) { api[name] = delegate(name); });
    api.ready = Promise.resolve().then(function () { return api.init(); });
    return api;
  }

  return {
    createAtlasFullData: createAtlasFullData,
    createBrowserAtlasFullData: createBrowserAtlasFullData,
    extractRawSnapshotData: extractRawSnapshotData,
    buildSnapshotsFromRawData: buildSnapshotsFromRawData,
    decodeVlqRingString: decodeVlqRingString,
    ORIGINAL_SCRIPTS: ORIGINAL_SCRIPTS
  };
});
