/* F3 timeline, snapshots hydration, hydro/corridors, era formatting (full/data/timeline.js). */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.AtlasFullDataParts = root.AtlasFullDataParts || {};
    root.AtlasFullDataParts.timeline = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var DEG_TO_RAD = Math.PI / 180;
  var RAD_TO_DEG = 180 / Math.PI;
  var ERA_DYNASTY_PREFIXES = [
    '南朝宋', '南朝齐', '南朝梁', '南朝陈', '西汉', '东汉', '新莽', '西晋', '东晋',
    '北魏', '东魏', '西魏', '北齐', '北周', '西梁', '武周', '后梁', '后唐', '后晋', '后汉', '后周',
    '北宋', '南宋', '蜀汉', '西夏', '汉', '魏', '吴', '隋', '唐', '辽', '金', '元', '明', '清'
  ];

  var CITY_PROV_SET = {
    '北京市': 1, '天津市': 1, '上海市': 1, '重庆市': 1, '香港特别行政区': 1, '澳门特别行政区': 1
  };
  var PROV_ANCHORS = {
    河北省: [115.55, 38.65], 山西省: [112.15, 36.65], 内蒙古自治区: [114.08, 44.33],
    辽宁省: [122.45, 41.15], 吉林省: [126.55, 43.45], 黑龙江省: [128.1, 47.65],
    江苏省: [119.55, 33.15], 浙江省: [120.05, 29.05], 安徽省: [117.15, 32.95],
    福建省: [117.95, 26.05], 江西省: [115.65, 27.35], 山东省: [118.45, 36.25],
    河南省: [113.55, 33.65], 湖北省: [112.15, 31.15], 湖南省: [111.55, 27.45],
    广东省: [114.55, 23.95], 广西壮族自治区: [108.85, 24.05], 海南省: [109.7, 19.15],
    四川省: [102.35, 30.75], 贵州省: [107.55, 27.25], 云南省: [101.25, 24.75],
    西藏自治区: [88.39, 31.56], 陕西省: [108.95, 35.65], 甘肃省: [100.45, 38.95],
    青海省: [96.15, 35.55], 宁夏回族自治区: [106.05, 37.25], 新疆维吾尔自治区: [85.15, 41.35],
    台湾省: [120.95, 23.65]
  };

  function createTimeline(opts) {
    opts = opts || {};
    var dynasties = opts.dynasties || [];
    var rawSnapshots = opts.snapshots || {};
    var provinces = opts.provinces || [];
    var corridors = opts.corridors || [];
    var hydro = opts.hydro || { rivers: [], lakes: [], labels: [] };
    var lore = opts.lore || {};
    var i18n = opts.i18n;
    var defaultLang = opts.lang === 'en' ? 'en' : 'zh';
    var polityAtFn = opts.polityAt || null;

    if (!dynasties.length) throw new Error('AtlasFullData timeline: DYNASTY_DATA missing');
    var minYear = dynasties[0].fromYear;
    var maxYear = dynasties[dynasties.length - 1].toYear;
    var CHINESE_ERA_SPANS = lore.CHINESE_ERA_SPANS || [[-403, '周威烈王', 23, '周威烈王', 'King Weilie']];
    var REGIONAL_ERA_TRACKS = lore.REGIONAL_ERA_TRACKS || [];

    function langOf(lang) {
      return lang === 'en' ? 'en' : lang === 'zh' ? 'zh' : defaultLang;
    }
    function findDynastyIndex(y) {
      for (var i = dynasties.length - 1; i >= 0; i--) {
        if (y >= dynasties[i].fromYear) return i;
      }
      return 0;
    }
    function dynastyAt(y) {
      return dynasties[findDynastyIndex(y)] || dynasties[0];
    }
    function getDynastyByKey(key) {
      if (!key) return null;
      if (typeof key === 'object') return key;
      return dynasties.find(function (d) { return d.key === key || d.title === key; }) || null;
    }
    function clampYear(y) {
      var n = Math.round(Number(y));
      if (!Number.isFinite(n)) n = minYear;
      n = Math.max(minYear, Math.min(maxYear, n));
      return n === 0 ? 1 : n;
    }
    function clampYearToDynasty(dynasty, y) {
      if (!dynasty) return y;
      var idx = dynasties.indexOf(dynasty);
      var nextFrom = idx >= 0 && idx + 1 < dynasties.length ? dynasties[idx + 1].fromYear : dynasty.toYear + 1;
      var maxY = Math.min(dynasty.toYear, nextFrom - 1);
      return Math.max(dynasty.fromYear, Math.min(maxY, y));
    }
    function resolvePhase(dynastyOrYear, maybeYear) {
      var d = dynastyOrYear && typeof dynastyOrYear === 'object' ? dynastyOrYear : dynastyAt(maybeYear === undefined ? dynastyOrYear : maybeYear);
      var y = dynastyOrYear && typeof dynastyOrYear === 'object' ? maybeYear : dynastyOrYear;
      if (!d || !d.phases || !d.phases.length) return null;
      for (var i = 0; i < d.phases.length; i++) {
        if (y < d.phases[i].until) return d.phases[i];
      }
      return d.phases[d.phases.length - 1];
    }
    function resolveSnapKey(dynastyOrYear, maybeYear) {
      var d = dynastyOrYear && typeof dynastyOrYear === 'object' ? dynastyOrYear : dynastyAt(maybeYear === undefined ? dynastyOrYear : maybeYear);
      var y = dynastyOrYear && typeof dynastyOrYear === 'object' ? maybeYear : dynastyOrYear;
      var ph = resolvePhase(d, y);
      return ph ? ph.snap : 's_' + d.key;
    }

    // Hydrated snapshot views (never mutate original window.ATLAS_SNAPSHOTS).
    var hydrated = Object.create(null);
    var hydratedDone = false;
    var modernProvinceRegionsCache = null;
    function buildModernProvinceRegions() {
      if (modernProvinceRegionsCache) return modernProvinceRegionsCache;
      modernProvinceRegionsCache = provinces.filter(function (prov) {
        return !String(prov.code).includes('_JD');
      }).map(function (prov) {
        var shortTitle = prov.title.replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/, '');
        return {
          title: shortTitle,
          fullTitle: prov.title,
          category: '',
          anchor: CITY_PROV_SET[prov.title] ? null : PROV_ANCHORS[prov.title] || prov.hub,
          shape: { type: 'MultiPolygon', coordinates: prov.rings },
          provinceCode: prov.code
        };
      });
      return modernProvinceRegionsCache;
    }
    function hydrateSnapshots() {
      if (hydratedDone) return hydrated;
      hydratedDone = true;
      var keys = Object.keys(rawSnapshots || {});
      keys.forEach(function (k) { hydrated[k] = rawSnapshots[k]; });
      // Resolve prefRef/regionRef recursively.
      function resolveKey(k, stack) {
        var raw = rawSnapshots[k];
        if (!raw) return null;
        if (hydrated[k] && hydrated[k] !== raw) return hydrated[k];
        if (!stack[k]) stack[k] = true;
        var needsPref = raw.prefRef && (!raw.prefectures || !raw.prefectures.length) && rawSnapshots[raw.prefRef];
        var needsRegion = raw.regionRef && (!raw.regions || !raw.regions.length) && rawSnapshots[raw.regionRef];
        if (needsPref || needsRegion) {
          var copy = Object.assign({}, raw);
          if (needsPref) {
            var prefBase = resolveKey(raw.prefRef, stack) || rawSnapshots[raw.prefRef];
            copy.prefectures = (prefBase && prefBase.prefectures) || [];
          }
          if (needsRegion) {
            var regBase = resolveKey(raw.regionRef, stack) || rawSnapshots[raw.regionRef];
            copy.regions = (regBase && regBase.regions) || [];
          }
          hydrated[k] = copy;
        }
        return hydrated[k];
      }
      keys.forEach(function (k) { if (k !== 'neighbors') resolveKey(k, {}); });
      // s_prc regions synthesized from modern provinces (original _hydrateSnapshots semantics).
      if (rawSnapshots.s_prc && provinces.length) {
        var sp = hydrated.s_prc && hydrated.s_prc !== rawSnapshots.s_prc
          ? hydrated.s_prc
          : Object.assign({}, rawSnapshots.s_prc);
        if (!sp.regions || !sp.regions.length) {
          sp.regions = buildModernProvinceRegions();
          Object.defineProperty(sp, '_skipRegionBoundaryStroke', {
            value: true, writable: true, enumerable: false, configurable: true
          });
        }
        hydrated.s_prc = sp;
      }
      return hydrated;
    }
    hydrateSnapshots();

    function keyYearMap() {
      var map = Object.create(null);
      dynasties.forEach(function (d) {
        var phases = d.phases && d.phases.length ? d.phases : [{ until: d.toYear, snap: 's_' + d.key }];
        phases.forEach(function (ph, idx) {
          var sy = idx === 0 ? d.fromYear : phases[idx - 1].until;
          var ey = Math.max(sy, ph.until - 1);
          var y = clampYearToDynasty(d, Math.min(Math.max(d.focusYear, sy), ey));
          if (!(ph.snap in map)) map[ph.snap] = y;
        });
      });
      if (!('s_prc' in map)) map.s_prc = maxYear;
      return map;
    }
    var snapKeyYears = keyYearMap();

    function getSnapshot(yearOrKey) {
      if (typeof yearOrKey === 'string') {
        var view = hydrated[yearOrKey];
        if (!view) return null;
        return Object.assign({}, view, {
          snapKey: yearOrKey,
          year: snapKeyYears[yearOrKey] !== undefined ? snapKeyYears[yearOrKey] : null,
          dynasty: null,
          phase: null
        });
      }
      var y = clampYear(yearOrKey);
      var d = dynastyAt(y);
      var ph = resolvePhase(d, y);
      var snapKey = resolveSnapKey(d, y);
      var snap = hydrated[snapKey];
      if (!snap) return null;
      return Object.assign({}, snap, {
        year: y,
        snapKey: snapKey,
        dynasty: d,
        phase: ph || null,
        caption: snap.caption || '',
        note: snap.note || '',
        polities: snap.polities || [],
        prefectures: snap.prefectures || [],
        regions: snap.regions || []
      });
    }
    function getNeighbors() {
      return rawSnapshots.neighbors || [];
    }
    function getModernProvinces() {
      return provinces;
    }
    function getDynasties() {
      return dynasties;
    }

    function isHydroVisible(item, y) {
      if (!item) return false;
      if (item.appear !== undefined && y < item.appear) return false;
      if (item.vanish !== undefined && y >= item.vanish) return false;
      return true;
    }
    var activeHydroCache = Object.create(null);
    function getActiveHydro(year) {
      var y = year === undefined || year === null ? defaultYear() : clampYear(year);
      if (activeHydroCache[y]) return activeHydroCache[y];
      var rivers = (hydro.rivers || []).filter(function (r) { return isHydroVisible(r, y); });
      var lakes = (hydro.lakes || []).filter(function (l) { return isHydroVisible(l, y); });
      var labels = (hydro.labels || []).filter(function (t) { return isHydroVisible(t, y); });
      var rMask = (hydro.rivers || []).filter(function (r) { return r.appear !== undefined || r.vanish !== undefined; })
        .map(function (r) { return isHydroVisible(r, y) ? '1' : '0'; }).join('');
      var lMask = (hydro.lakes || []).filter(function (l) { return l.appear !== undefined || l.vanish !== undefined; })
        .map(function (l) { return isHydroVisible(l, y) ? '1' : '0'; }).join('');
      var tMask = (hydro.labels || []).filter(function (t) { return t.appear !== undefined || t.vanish !== undefined; })
        .map(function (t) { return isHydroVisible(t, y) ? '1' : '0'; }).join('');
      activeHydroCache[y] = {
        year: y,
        rivers: rivers,
        lakes: lakes,
        labels: labels,
        mask: { rivers: rMask, lakes: lMask, labels: tMask }
      };
      return activeHydroCache[y];
    }
    var activeCorridorsCache = Object.create(null);
    function getActiveCorridors(year) {
      var y = year === undefined || year === null ? defaultYear() : clampYear(year);
      if (activeCorridorsCache[y]) return activeCorridorsCache[y];
      activeCorridorsCache[y] = corridors.filter(function (c) {
        return !c.span || (y >= c.span[0] && y <= c.span[1]);
      }).map(function (c) {
        return Object.assign({}, c, {
          titleEn: i18n.corridorTitle(c, 'en'),
          summaryEn: i18n.corridorSummary(c, 'en')
        });
      });
      return activeCorridorsCache[y];
    }

    function defaultYear() {
      return dynasties[0].focusYear;
    }
    var settlementsCache = Object.create(null);
    function getSettlements(year) {
      var y = clampYear(year);
      if (settlementsCache[y]) return settlementsCache[y];
      var d = dynastyAt(y);
      var isModern = d.key === 'roc' || d.key === 'prc';
      var list = (d.settlements || []).filter(function (s) {
        return (s.appear === undefined || y >= s.appear) && (s.vanish === undefined || y < s.vanish);
      }).slice().sort(function (a, b) {
        var rank = function (s) { return s.isCapital ? 2 : s.tier === 2 ? 0 : 1; };
        return rank(a) - rank(b);
      });
      settlementsCache[y] = list.map(function (s) {
        return Object.assign({}, s, {
          ancientEn: isModern ? i18n.enModernCity(s.ancient) : i18n.enDict(s.ancient),
          modernEn: i18n.enModernCity(s.modern || ''),
          remarkEn: i18n.enDict(s.remark || ''),
          lng: s.coord[0],
          lat: s.coord[1],
          year: y,
          dynastyKey: d.key
        });
      });
      return settlementsCache[y];
    }
    var passesCache = Object.create(null);
    function getPasses(year) {
      var y = clampYear(year);
      if (passesCache[y]) return passesCache[y];
      passesCache[y] = (lore.STRATEGIC_PASSES || []).filter(function (p) {
        return (p.appear === undefined || y >= p.appear) && (p.vanish === undefined || y < p.vanish);
      }).map(function (p) {
        return Object.assign({}, p, {
          ancientEn: p.ancientEn || i18n.enDict(p.ancientZh),
          modernEn: p.modernEn || i18n.enModernCity(p.modernZh || ''),
          rangeEn: p.rangeEn || i18n.enDict(p.rangeZh || ''),
          chokepointEn: p.chokepointEn || i18n.enDict(p.chokepointZh || ''),
          lng: p.coord[0],
          lat: p.coord[1],
          isPass: true,
          year: y
        });
      });
      return passesCache[y];
    }
    function getMilestones(dynastyKey) {
      var d = getDynastyByKey(dynastyKey);
      return d ? (d.milestones || []) : [];
    }
    function getActiveMilestoneIndex(dynastyKey, year) {
      var d = getDynastyByKey(dynastyKey);
      if (!d) return -1;
      var y = year === undefined || year === null ? d.focusYear : clampYear(year);
      var activeIdx = -1;
      (d.milestones || []).forEach(function (m, idx) {
        if (clampYearToDynasty(d, m.year) <= y) activeIdx = idx;
      });
      return activeIdx;
    }

    // ---------------- Era formatting ----------------
    function toChineseEraNum(n) {
      if (i18n && i18n.toChineseEraNum) return i18n.toChineseEraNum(n);
      return String(n);
    }
    function resolveEraSpan(y, dynasty) {
      var yr = Math.round(y);
      if (dynasty && dynasty.key === 'yuan' && yr >= 1264 && yr < 1279) {
        return [1264, '元至元', 1, '元世祖', 'Kublai Khan (Shizu)'];
      }
      var spans = CHINESE_ERA_SPANS;
      var match = spans[0];
      for (var i = spans.length - 1; i >= 0; i--) {
        if (yr >= spans[i][0]) {
          if (
            dynasty &&
            yr === dynasty.toYear &&
            spans[i][0] === yr &&
            i > 0 &&
            dynasty.key !== 'sanguo' &&
            dynasty.key !== 'wudai'
          ) {
            match = spans[i - 1];
          } else {
            match = spans[i];
          }
          break;
        }
      }
      return match;
    }
    function resolveRegionalEraSpan(y, dynasty, coord, regime) {
      var yr = Math.round(y);
      var tracks = REGIONAL_ERA_TRACKS;
      var track = null;
      if (regime) {
        track = tracks.find(function (t) { return t.regime === regime; }) || null;
      } else {
        if (!dynasty || !Array.isArray(coord) || !polityAtFn) return null;
        var snap = hydrated[resolveSnapKey(dynasty, yr)];
        if (!snap) return null;
        var polity = polityAtFn(coord[0], coord[1], snap);
        if (!polity || polity.role === 'neighbor') {
          polity = nearestMainPolity(coord, snap) || polity;
        }
        track = polity && tracks.find(function (t) {
          return t.polities.indexOf(polity.title) !== -1 && yr >= t.spans[0][0] && yr <= t.until;
        });
      }
      if (!track || yr < track.spans[0][0] || yr > track.until) return null;
      var match = null;
      for (var i = 0; i < track.spans.length; i++) {
        if (track.spans[i][0] <= yr) match = track.spans[i];
      }
      return match;
    }
    function nearestMainPolity(coord, snap) {
      if (!polityAtFn || !snap) return null;
      var lng = coord[0];
      var lat = coord[1];
      var kmPerDegLng = 111.32 * Math.cos(lat * DEG_TO_RAD);
      var rings = [25, 50, 75, 100];
      for (var r = 0; r < rings.length; r++) {
        var km = rings[r];
        for (var i = 0; i < 12; i++) {
          var a = (i / 12) * 2 * Math.PI;
          var p = polityAtFn(lng + (km * Math.cos(a)) / kmPerDegLng, lat + (km * Math.sin(a)) / 110.57, snap);
          if (p && p.role === 'main') return p;
        }
      }
      return null;
    }
    function formatSpanEraZh(sp, targetNum) {
      var startY = sp[0];
      var prefix = sp[1];
      var monarchZh = sp[3] || '';
      var numStr = toChineseEraNum(targetNum);
      if (startY >= -140 && startY < 1368 && monarchZh) {
        var dynPfx = ERA_DYNASTY_PREFIXES.find(function (dp) { return prefix.indexOf(dp) === 0; }) || '';
        var eraName = dynPfx ? prefix.slice(dynPfx.length) : prefix;
        return monarchZh + '·' + eraName + numStr + '年';
      }
      return prefix + numStr + '年';
    }
    function eventEraLabel(dynasty, ev, lang) {
      if (!ev) return '';
      if (ev.eraRegime === 'reference') return formatEraLabel(ev.year, lang, { dynasty: dynasty });
      if (ev.eraRegime) return formatEraLabel(ev.year, lang, { dynasty: dynasty, regime: ev.eraRegime });
      return formatEraLabel(ev.year, lang, { dynasty: dynasty, coord: ev.coord });
    }
    function formatEraLabel(year, arg2, arg3, arg4, arg5) {
      var yr = Math.round(year);
      var lang = defaultLang;
      var dynasty = null;
      var coord = null;
      var regime = null;
      function applyThird(third) {
        if (Array.isArray(third)) {
          coord = third;
        } else if (typeof third === 'string') {
          if (third === 'zh' || third === 'en') lang = third;
          else regime = third;
        } else if (third && typeof third === 'object') {
          if (third.key && (third.fromYear !== undefined || third.toYear !== undefined || third.milestones || third.phases)) {
            dynasty = third;
          } else {
            if (Array.isArray(third.coord)) coord = third.coord;
            if (third.regime) regime = third.regime;
            if (third.polity) regime = typeof third.polity === 'string' ? third.polity : (third.polity.title || regime);
            if (third.title && !third.coord && !third.shape) regime = third.title;
            if (third.dynasty) dynasty = third.dynasty;
            if (third.lang === 'zh' || third.lang === 'en') lang = third.lang;
          }
        }
      }
      if (typeof arg2 === 'string') {
        if (arg2 === 'zh' || arg2 === 'en') lang = arg2;
        else regime = arg2;
        applyThird(arg3);
        if (arg4 !== undefined && arg4 !== null) {
          if (typeof arg4 === 'string') {
            if (arg4 === 'zh' || arg4 === 'en') lang = arg4;
            else regime = arg4;
          } else if (typeof arg4 === 'object') applyThird(arg4);
        }
        if (arg5 === 'zh' || arg5 === 'en') lang = arg5;
      } else if (arg2 && typeof arg2 === 'object') {
        dynasty = arg2;
        if (Array.isArray(arg3)) coord = arg3;
        else if (typeof arg3 === 'string') {
          if (arg3 === 'zh' || arg3 === 'en') lang = arg3;
          else regime = arg3;
        } else if (arg3 && typeof arg3 === 'object') {
          if (Array.isArray(arg3.coord)) coord = arg3.coord;
          if (arg3.regime) regime = arg3.regime;
          if (arg3.lang === 'zh' || arg3.lang === 'en') lang = arg3.lang;
          if (arg3.dynasty) dynasty = arg3.dynasty;
        }
        if (arg4 !== undefined && arg4 !== null) {
          if (typeof arg4 === 'string') {
            if (arg4 === 'zh' || arg4 === 'en') lang = arg4;
            else regime = arg4;
          } else if (typeof arg4 === 'object') {
            if (arg4.regime) regime = arg4.regime;
            if (arg4.lang === 'zh' || arg4.lang === 'en') lang = arg4.lang;
          }
        }
        if (arg5 === 'zh' || arg5 === 'en') lang = arg5;
      } else {
        applyThird(arg3);
        if (arg4 !== undefined && arg4 !== null) {
          if (typeof arg4 === 'string') {
            if (arg4 === 'zh' || arg4 === 'en') lang = arg4;
            else regime = arg4;
          } else if (typeof arg4 === 'object') applyThird(arg4);
        }
        if (arg5 === 'zh' || arg5 === 'en') lang = arg5;
      }
      if (!dynasty) dynasty = dynastyAt(clampYear(yr));
      var regional = coord || regime ? resolveRegionalEraSpan(yr, dynasty, coord, regime) : null;
      if (langOf(lang) === 'en') {
        var dynName = i18n.dynastyName(dynasty, 'en');
        if (yr >= 1912) return dynName;
        var match = regional || resolveEraSpan(yr, dynasty);
        var monarchEn = match && match[4];
        return monarchEn ? dynName + ' · ' + monarchEn : dynName;
      }
      if (yr >= 1949) {
        if (dynasty && dynasty.key === 'roc' && yr === 1949) return '民国三十八年';
        return dynasty ? i18n.dynastyName(dynasty, 'zh') : '现代';
      }
      var matchZh = regional || resolveEraSpan(yr, dynasty);
      var startY = matchZh[0];
      var baseNum = matchZh[2] === undefined ? 1 : matchZh[2];
      var num = yr - startY + baseNum;
      return formatSpanEraZh(matchZh, num);
    }
    function formatYear(y, lang, compact) {
      return i18n.formatYear(y, lang === undefined ? defaultLang : lang, compact);
    }

    var timeline = {
      minYear: minYear,
      maxYear: maxYear,
      dynasties: dynasties,
      snapshots: hydrated,
      rawSnapshots: rawSnapshots,
      provinces: provinces,
      corridors: corridors,
      hydro: hydro,
      CHINESE_ERA_SPANS: CHINESE_ERA_SPANS,
      REGIONAL_ERA_TRACKS: REGIONAL_ERA_TRACKS,
      findDynastyIndex: findDynastyIndex,
      dynastyAt: dynastyAt,
      getDynastyByKey: getDynastyByKey,
      clampYear: clampYear,
      clampYearToDynasty: clampYearToDynasty,
      resolvePhase: resolvePhase,
      resolveSnapKey: resolveSnapKey,
      hydrateSnapshots: hydrateSnapshots,
      getSnapshot: getSnapshot,
      getSnapshotKeys: function () { return Object.keys(hydrated); },
      getNeighbors: getNeighbors,
      getModernProvinces: getModernProvinces,
      getDynasties: getDynasties,
      isHydroVisible: isHydroVisible,
      getActiveHydro: getActiveHydro,
      getActiveCorridors: getActiveCorridors,
      getSettlements: getSettlements,
      getPasses: getPasses,
      getMilestones: getMilestones,
      getActiveMilestoneIndex: getActiveMilestoneIndex,
      resolveEraSpan: resolveEraSpan,
      resolveRegionalEraSpan: resolveRegionalEraSpan,
      nearestMainPolity: nearestMainPolity,
      formatSpanEraZh: formatSpanEraZh,
      eventEraLabel: eventEraLabel,
      formatEraLabel: formatEraLabel,
      formatYear: formatYear,
      toChineseEraNum: toChineseEraNum,
      setPolityAt: function (fn) { polityAtFn = fn; }
    };
    return timeline;
  }

  return { createTimeline: createTimeline, ERA_DYNASTY_PREFIXES: ERA_DYNASTY_PREFIXES };
});
