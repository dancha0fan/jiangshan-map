/* F3 place resolution, genealogy, persons/journeys, quiz helpers (full/data/genealogy.js). */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.AtlasFullDataParts = root.AtlasFullDataParts || {};
    root.AtlasFullDataParts.genealogy = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  function foldAscii(s) {
    return String(s || '').toLowerCase().replace(/['\u2019\u2018`\-_.\s]+/g, '');
  }
  function normApos(s) {
    return String(s || '').toLowerCase().replace(/[\u2019\u2018`]/g, "'").replace(/\s+/g, ' ').trim();
  }
  function normSpace(s) {
    return String(s || '').toLowerCase().replace(/['\u2019\u2018`\-_.]+/g, '').replace(/\s+/g, ' ').trim();
  }
  function stripParens(s) {
    return String(s || '').replace(/\uFF08.*?\uFF09|\(.*?\)/g, '').trim();
  }
  function extractParens(s) {
    var out = [];
    var re = /[\uFF08(]([^\uFF09)]+)[\uFF09)]/g;
    var m;
    var str = String(s || '');
    while ((m = re.exec(str)) !== null) {
      if (m[1] && m[1].trim()) out.push(m[1].trim().toLowerCase());
    }
    return out;
  }

  function createGenealogy(ctx) {
    ctx = ctx || {};
    var dynasties = ctx.dynasties || [];
    var timeline = ctx.timeline;
    var i18n = ctx.i18n;
    var lore = ctx.lore || {};
    var provinces = ctx.provinces || [];
    var snapshots = ctx.snapshots || (timeline && timeline.snapshots) || {};
    var defaultLang = ctx.lang === 'en' ? 'en' : 'zh';
    var pointInFeature = ctx.pointInFeature || function () { return false; };
    var hitTestMany = ctx.hitTestMany || null;
    var hitTestAt = ctx.hitTestAt || null;
    var greatCircleKm = ctx.greatCircleKm || function (a, b) {
      var dLat = (b[1] - a[1]) * Math.PI / 180;
      var dLng = (b[0] - a[0]) * Math.PI / 180;
      var s = Math.pow(Math.sin(dLat * 0.5), 2) +
        Math.cos(a[1] * Math.PI / 180) * Math.cos(b[1] * Math.PI / 180) * Math.pow(Math.sin(dLng * 0.5), 2);
      return 12742 * Math.asin(Math.sqrt(s));
    };
    var nearestIndexFn = ctx.nearestIndex || null;

    var passes = lore.STRATEGIC_PASSES || [];
    var gazetteer = lore.PLACE_GAZETTEER || [];
    var journeys = lore.HISTORICAL_JOURNEYS || [];
    var landmarks = lore.PLACE_LANDMARK_EVENTS || [];
    var cityLoreList = lore.CITY_LORE || [];
    var personProfiles = lore.PERSON_PROFILES || [];

    function langOf(lang) {
      return lang === 'en' ? 'en' : lang === 'zh' ? 'zh' : defaultLang;
    }
    function trTerm(text, lang) {
      return i18n ? i18n.trTerm(text, lang) : text;
    }
    function trModernCity(text, lang) {
      return i18n ? i18n.trModernCity(text, lang) : text;
    }
    function enDict(text) {
      return i18n ? i18n.enDict(text) : text;
    }
    function enModernCity(text) {
      return i18n ? i18n.enModernCity(text) : text;
    }

    // ---------------- Basic place helpers ----------------
    function stripModernProvincePrefix(raw, modernTitle) {
      if (!raw) return '';
      var provStem = modernTitle
        ? String(modernTitle).replace(/(省|市|自治区|特别行政区|壮族|回族|维吾尔|藏族)+$/g, '')
        : '';
      var provPrefix = [provStem, provStem.slice(0, 2)].find(function (p) {
        return p && p.length >= 2 && raw.indexOf(p) === 0 && raw.length > p.length + 1;
      });
      return (provPrefix ? raw.slice(provPrefix.length) : raw).replace(/^[·/、\s]+/, '');
    }
    function defaultResolveModernLocationAt(lng, lat) {
      for (var i = 0; i < provinces.length; i++) {
        var prov = provinces[i];
        if (String(prov.code).indexOf('_JD') !== -1) continue;
        var rings = prov.rings || [];
        for (var r = 0; r < rings.length; r++) {
          if (pointInFeature(lng, lat, { shape: { type: 'Polygon', coordinates: rings[r] } })) {
            return { modernTitle: prov.title, inModernChina: true };
          }
        }
      }
      var neighbors = (snapshots && snapshots.neighbors) || [];
      for (var n = 0; n < neighbors.length; n++) {
        if (pointInFeature(lng, lat, neighbors[n])) {
          return { modernTitle: neighbors[n].title, inModernChina: false };
        }
      }
      return { modernTitle: '', inModernChina: false };
    }
    var resolveModernLocationAt = typeof ctx.resolveModernLocationAt === 'function'
      ? ctx.resolveModernLocationAt
      : defaultResolveModernLocationAt;
    var canonicalPlacesCache = null;
    function getCanonicalPlaces() {
      if (canonicalPlacesCache) return canonicalPlacesCache;
      var seen = Object.create(null);
      var list = [];
      dynasties.forEach(function (d) {
        (d.settlements || []).forEach(function (s) {
          if (!s.modern || !Array.isArray(s.coord)) return;
          var key = s.modern + ':' + Math.round(s.coord[0] * 100) + ',' + Math.round(s.coord[1] * 100);
          if (seen[key]) return;
          seen[key] = true;
          list.push({ ancient: s.ancient, modern: s.modern, coord: s.coord, isCapital: false });
        });
      });
      gazetteer.forEach(function (g) {
        if (!g.modern || !Array.isArray(g.coord)) return;
        if (list.some(function (p) { return greatCircleKm(p.coord, g.coord) <= 15; })) return;
        list.push({ ancient: g.name, modern: g.modern, coord: g.coord, isCapital: false });
      });
      canonicalPlacesCache = list;
      return list;
    }
    function findNearestSettlement(items, lng, lat, maxKm) {
      if (maxKm === undefined) maxKm = 170;
      var list = items || [];
      if (!list.length) return null;
      if (nearestIndexFn) {
        var hit = nearestIndexFn(list, lng, lat, maxKm);
        if (hit && hit.item) return { s: hit.item, km: hit.km };
        if (hit === null) return null;
      }
      var best = null;
      var bestKm = maxKm;
      for (var i = 0; i < list.length; i++) {
        var s = list[i];
        if (!s || !Array.isArray(s.coord)) continue;
        var km = greatCircleKm([lng, lat], s.coord);
        if (km < bestKm) {
          bestKm = km;
          best = { s: s, km: km };
        }
      }
      return best;
    }
    function findNearbyPass(lng, lat, maxKm) {
      if (maxKm === undefined) maxKm = 32;
      var best = null;
      var bestKm = maxKm;
      for (var i = 0; i < passes.length; i++) {
        var p = passes[i];
        if (!p || !Array.isArray(p.coord)) continue;
        var km = greatCircleKm([lng, lat], p.coord);
        if (km <= bestKm) {
          bestKm = km;
          best = { pass: p, km: km };
        }
      }
      return best;
    }
    function findCoLocatedSettlement(dynastyOrYear, lng, lat, maxKm) {
      if (maxKm === undefined) maxKm = 28;
      var d = dynastyOrYear && typeof dynastyOrYear === 'object' ? dynastyOrYear : timeline.dynastyAt(dynastyOrYear);
      var y = dynastyOrYear && typeof dynastyOrYear === 'object' ? (dynastyOrYear.__year !== undefined ? dynastyOrYear.__year : d.focusYear) : dynastyOrYear;
      var list = (d.settlements || []).filter(function (s) {
        return (s.appear === undefined || y >= s.appear) && (s.vanish === undefined || y < s.vanish);
      });
      var hit = findNearestSettlement(list, lng, lat, maxKm);
      if (!hit) return null;
      return Object.assign({}, hit.s, { km: hit.km });
    }

    // ---------------- Place lore / events / genealogy ----------------
    function resolvePlaceLoreBanner(lng, lat, matchedPass, identityModern, rowsData, lang) {
      var l = langOf(lang);
      if (matchedPass) {
        return {
          badge: l === 'en' ? 'Strategic Pass' : '雄关形胜',
          tag: l === 'en' ? matchedPass.rangeEn : matchedPass.rangeZh,
          desc: l === 'en' ? matchedPass.chokepointEn : matchedPass.chokepointZh,
          tagEn: matchedPass.rangeEn,
          descEn: matchedPass.chokepointEn
        };
      }
      var bestCity = null;
      var bestKm = 28;
      for (var i = 0; i < cityLoreList.length; i++) {
        var c = cityLoreList[i];
        if (!Array.isArray(c.coord)) continue;
        var km = greatCircleKm([lng, lat], c.coord);
        var modMatch = identityModern && c.modern && (
          c.modern === identityModern ||
          identityModern.indexOf(c.modern) === 0 ||
          c.modern.indexOf(identityModern) === 0
        ) && km <= 42;
        if (km <= bestKm || (modMatch && km < bestKm + 15)) {
          bestKm = Math.min(bestKm, km);
          bestCity = c;
        }
      }
      if (bestCity) {
        return {
          badge: l === 'en' ? 'Historic City' : '名城形胜',
          tag: l === 'en' ? bestCity.tagEn : bestCity.tagZh,
          desc: l === 'en' ? bestCity.descEn : bestCity.descZh,
          tagEn: bestCity.tagEn,
          descEn: bestCity.descEn
        };
      }
      var preModRows = rowsData
        ? rowsData.filter(function (r) { return r.d && r.d.key !== 'roc' && r.d.key !== 'prc' && r.near && r.near.km < 25; })
        : dynasties.filter(function (dyn) { return dyn.key !== 'roc' && dyn.key !== 'prc'; }).map(function (dyn) {
            return { d: dyn, near: findNearestSettlement(dyn.settlements, lng, lat, 25) };
          }).filter(function (r) { return r.near && r.near.km < 25; });
      if (!preModRows.length) return null;
      var gazHit = gazetteer.find(function (g) {
        return Array.isArray(g.coord) && greatCircleKm([lng, lat], g.coord) <= 22;
      }) || null;
      var modCompareEn = identityModern ? String(enModernCity(identityModern) || '').trim() : '';
      var ancNamesZh = [];
      var ancNamesEn = [];
      function addAncName(raw) {
        if (!raw) return;
        var rawTrim = String(raw).trim();
        var cleanZh = rawTrim.replace(/（.*?）|\(.*?\)/g, '').trim();
        if (cleanZh && cleanZh !== identityModern && ancNamesZh.indexOf(cleanZh) === -1) ancNamesZh.push(cleanZh);
        var enRaw = enDict(rawTrim);
        var cleanEn = String(enRaw || '').replace(/（.*?）|\(.*?\)/g, '').trim();
        if (cleanEn && !/[\u4e00-\u9fa5]/.test(cleanEn) && cleanEn !== identityModern && cleanEn !== modCompareEn && ancNamesEn.indexOf(cleanEn) === -1) {
          ancNamesEn.push(cleanEn);
        }
      }
      preModRows.forEach(function (r) { addAncName(r.near.s.ancient); });
      if (gazHit) {
        addAncName(gazHit.name);
        (gazHit.aliases || []).forEach(function (al) {
          if (ancNamesZh.length >= 4 && ancNamesEn.length >= 4) return;
          addAncName(al);
        });
      }
      var roleGroupsZh = [];
      var roleGroupsEn = [];
      preModRows.forEach(function (r) {
        if (!r.near.s.remark) return;
        var remZh = r.near.s.remark;
        var dynZh = r.d.title;
        var exZh = roleGroupsZh.find(function (g) { return g.rem === remZh; });
        if (exZh) {
          if (exZh.dyns.indexOf(dynZh) === -1 && exZh.dyns.length < 2) exZh.dyns.push(dynZh);
        } else if (roleGroupsZh.length < 4) {
          roleGroupsZh.push({ dyns: [dynZh], rem: remZh });
        }
        var remEn = enDict(remZh);
        var enDynObj = (ctx.enLocale && ctx.enLocale.dynasties && ctx.enLocale.dynasties[r.d.key]) || {};
        var dynEn = enDynObj.name || r.d.title;
        if (remEn && !/[\u4e00-\u9fa5]/.test(remEn)) {
          var exEn = roleGroupsEn.find(function (g) { return g.rem === remEn; });
          if (exEn) {
            if (exEn.dyns.indexOf(dynEn) === -1 && exEn.dyns.length < 2) exEn.dyns.push(dynEn);
          } else if (roleGroupsEn.length < 4) {
            roleGroupsEn.push({ dyns: [dynEn], rem: remEn });
          }
        }
      });
      if (!roleGroupsZh.length) return null;
      var tagZh = ancNamesZh.length ? '古称' + ancNamesZh.slice(0, 4).join('、') : '历代建置要览';
      var descZh = roleGroupsZh.map(function (g) { return g.dyns.join('·') + '：' + g.rem; }).join('；') + '。';
      var tagEn = ancNamesEn.length ? 'Historic ' + ancNamesEn.slice(0, 3).join(' / ') : 'Historical Evolution';
      var descEn = roleGroupsEn.length
        ? roleGroupsEn.map(function (g) { return g.dyns.join('/') + ': ' + g.rem; }).join('; ') + '.'
        : descZh;
      return {
        badge: l === 'en' ? 'City Profile' : '城池形胜',
        tag: l === 'en' ? (roleGroupsEn.length ? tagEn : tagZh) : tagZh,
        desc: l === 'en' ? descEn : descZh,
        tagEn: roleGroupsEn.length ? tagEn : tagZh,
        descEn: descEn
      };
    }

    function collectPlaceEventsForDynasty(d, lng, lat, near, lang) {
      var l = langOf(lang);
      var results = [];
      var nearCity = near && near.km <= 42 ? near.s : null;
      function isCloseCoord(c, maxKm) {
        if (!c) return false;
        if (greatCircleKm([lng, lat], c) <= maxKm) return true;
        if (nearCity && greatCircleKm(nearCity.coord, c) <= maxKm * 0.88) return true;
        return false;
      }
      function matchesSiteName(siteStr) {
        if (!nearCity || !siteStr) return false;
        var cleanAnc = nearCity.ancient.replace(/（.*?）|\(.*?\)/g, '').trim();
        if (cleanAnc.length >= 2 && siteStr.indexOf(cleanAnc) !== -1) return true;
        if (nearCity.modern) {
          var parts = nearCity.modern.split(/[·/、]/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length >= 2; });
          if (parts.some(function (p) { return siteStr.indexOf(p) !== -1; })) return true;
        }
        return false;
      }
      (d.milestones || []).forEach(function (m) {
        var veryClose = isCloseCoord(m.coord, 28);
        var siteMatch = matchesSiteName(m.site);
        if (siteMatch || veryClose || (!nearCity && isCloseCoord(m.coord, 48))) {
          results.push({
            year: m.year,
            text: l === 'en' ? i18n.milestoneHeadline(d, m, 'en') : m.headline,
            textZh: m.headline,
            textEn: i18n.milestoneHeadline(d, m, 'en'),
            milestone: m
          });
        }
      });
      journeys.forEach(function (j) {
        j.stops.forEach(function (st) {
          var inDynSpan = st.year >= d.fromYear && st.year <= d.toYear;
          if (!inDynSpan && j.dynastyKey !== d.key) return;
          if ((j.key === 'zhugeliang' || j.key === 'qinshihuang') && !inDynSpan) return;
          if (isCloseCoord(st.coord, 45) && !results.some(function (r) { return r.year === st.year; })) {
            results.push({
              year: st.year,
              text: l === 'en' ? st.ancientEn + ' — ' + st.titleEn : st.ancientZh + ' · ' + st.titleZh,
              textZh: st.ancientZh + ' · ' + st.titleZh,
              textEn: st.ancientEn + ' — ' + st.titleEn,
              milestone: {
                year: st.year,
                headline: st.ancientZh + ' · ' + st.titleZh + '：' + st.descZh.split(/[；。]/)[0],
                headlineEn: st.ancientEn + ' — ' + st.titleEn + ': ' + st.descEn.split('.')[0] + '.',
                site: st.ancientZh + '（今' + st.modernZh + '）',
                siteEn: st.ancientEn + ' (' + st.modernEn + ')',
                coord: st.coord
              }
            });
          }
        });
      });
      landmarks.forEach(function (lm) {
        var dynMatch = lm.dynastyKey
          ? (lm.dynastyKey === d.key || (lm.dynastyKey === 'nanbeichao' && d.key === 'nanbei'))
          : (lm.year >= d.fromYear && lm.year <= d.toYear);
        if (!dynMatch) return;
        if (isCloseCoord(lm.coord, 45)) {
          var dup = results.some(function (r) {
            return r.fromLandmark ? r.year === lm.year : Math.abs(r.year - lm.year) <= 3;
          });
          if (!dup) {
            results.push({
              year: lm.year,
              text: l === 'en' ? lm.en : lm.zh,
              textZh: lm.zh,
              textEn: lm.en || lm.zh,
              milestone: {
                year: lm.year, headline: lm.zh, headlineEn: lm.en,
                site: lm.site, siteEn: lm.siteEn, coord: lm.coord
              },
              fromLandmark: true
            });
          }
        }
      });
      results.sort(function (a, b) { return a.year - b.year; });
      return results;
    }

    function resolveEraPlaceAt(lng, lat, d, snap, modernLoc, closestOverall) {
      var loc = modernLoc || resolveModernLocationAt(lng, lat);
      var closest = closestOverall !== undefined
        ? closestOverall
        : findNearestSettlement(getCanonicalPlaces(), lng, lat, 160);
      var polity = null;
      var regionObjs = [];
      var prefObjs = [];
      if (d && d.key === 'prc') {
        polity = loc.inModernChina ? '中华人民共和国' : loc.modernTitle || null;
      } else if (snap) {
        var hit = hitTestAt ? hitTestAt(lng, lat, snap) : null;
        if (hit) {
          polity = hit.polity ? hit.polity.title : null;
          regionObjs = hit.regions || [];
          prefObjs = hit.prefectures || [];
        }
      }
      var near = findNearestSettlement(d && d.settlements, lng, lat, 175);
      if (d && (d.key === 'roc' || d.key === 'prc') && closest && closest.s && closest.s.modern &&
        (!near || (near.km > 25 && closest.km + 5 < near.km))) {
        var rawMod = String(closest.s.modern).replace(/（.*?）|\(.*?\)/g, '').trim();
        var cleanMod = stripModernProvincePrefix(rawMod, loc.modernTitle) || rawMod;
        near = {
          s: {
            ancient: cleanMod, rawModern: closest.s.modern, modern: closest.s.modern,
            coord: closest.s.coord, isCapital: false
          },
          km: closest.km
        };
      } else if (d && d.key !== 'roc' && d.key !== 'prc' && prefObjs.length > 0 && closest &&
        closest.km < 25 && near && near.km >= 25) {
        near = null;
      }
      return { polity: polity, regionObjs: regionObjs, prefObjs: prefObjs, near: near, modernLoc: loc };
    }

    function resolveModernIdentity(lng, lat, traceLabel, modernTitle, closestOverall) {
      var IDENTITY_KM = 25;
      var labelLower = String(traceLabel || '').toLowerCase();
      var gazHit = gazetteer.find(function (g) {
        if (!Array.isArray(g.coord)) return false;
        var km = greatCircleKm([lng, lat], g.coord);
        return km <= IDENTITY_KM && (km <= 3 || (labelLower && [g.name].concat(g.aliases || []).some(function (n) {
          return String(n).toLowerCase() === labelLower;
        })));
      }) || null;
      var isDirectSettlementHit = closestOverall && closestOverall.km <= 3 && closestOverall.s && closestOverall.s.modern &&
        (!gazHit || !labelLower ||
          String(closestOverall.s.ancient || '').toLowerCase() === labelLower ||
          String(closestOverall.s.modern || '').toLowerCase() === labelLower ||
          (String(gazHit.name || '').toLowerCase() !== labelLower &&
            !(gazHit.aliases || []).some(function (a) { return String(a).toLowerCase() === labelLower; })));
      var raw = isDirectSettlementHit
        ? closestOverall.s.modern
        : gazHit && gazHit.modern
          ? gazHit.modern
          : closestOverall && closestOverall.km <= IDENTITY_KM && closestOverall.s.modern
            ? closestOverall.s.modern
            : '';
      return stripModernProvincePrefix(raw, modernTitle);
    }

    function buildGenealogy(lng, lat, opts) {
      opts = opts || {};
      var lang = langOf(opts.lang);
      var lngN = Number(lng);
      var latN = Number(lat);
      var modernLoc = resolveModernLocationAt(lngN, latN);
      var modernTitle = modernLoc.modernTitle;
      var inModernChina = modernLoc.inModernChina;
      var closestOverall = findNearestSettlement(getCanonicalPlaces(), lngN, latN, 160);
      var identityModern = resolveModernIdentity(lngN, latN, '', modernTitle, closestOverall);
      var passHit = findNearbyPass(lngN, latN, 30);
      var matchedPass = passHit && !(closestOverall && closestOverall.km < passHit.km) ? passHit.pass : null;
      var currentIdx = opts.year !== undefined && opts.year !== null ? timeline.findDynastyIndex(timeline.clampYear(opts.year)) : -1;

      var entries = dynasties.map(function (d, idx) {
        var targetYear = idx === currentIdx ? timeline.clampYear(opts.year) : d.focusYear;
        var snapKey = timeline.resolveSnapKey(d, targetYear);
        return { d: d, idx: idx, targetYear: targetYear, snapKey: snapKey, snap: snapshots[snapKey] || { polities: [], regions: [], prefectures: [] } };
      });
      var hitResults;
      if (hitTestMany) {
        hitResults = hitTestMany(lngN, latN, entries);
      } else {
        hitResults = entries.map(function (e) {
          if (e.d.key === 'prc') return { polity: null, regions: [], prefectures: [] };
          if (hitTestAt) return hitTestAt(lngN, latN, e.snap);
          var polity = null;
          var regions = [];
          var prefs = [];
          (e.snap.polities || []).forEach(function (p) {
            if (!polity && pointInFeature(lngN, latN, p)) polity = p;
          });
          (e.snap.regions || []).forEach(function (r) { if (pointInFeature(lngN, latN, r)) regions.push(r); });
          (e.snap.prefectures || []).forEach(function (p) { if (pointInFeature(lngN, latN, p)) prefs.push(p); });
          return { polity: polity, regions: regions, prefectures: prefs };
        });
      }

      var rowsData = [];
      var totalEvents = 0;
      var capDynasties = 0;
      entries.forEach(function (e, idx) {
        var d = e.d;
        var hit = hitResults[idx] || { polity: null, regions: [], prefectures: [] };
        var polityFeature = hit.polity || null;
        var regionFeatures = hit.regions || [];
        var prefFeatures = hit.prefectures || [];
        var polityName;
        if (d.key === 'prc') {
          polityName = inModernChina ? '中华人民共和国' : modernTitle || null;
        } else {
          polityName = polityFeature ? polityFeature.title : null;
        }
        var near = findNearestSettlement(d.settlements, lngN, latN, 175);
        if (d.key === 'roc' || d.key === 'prc') {
          if (closestOverall && closestOverall.s && closestOverall.s.modern &&
            (!near || (near.km > 25 && closestOverall.km + 5 < near.km))) {
            var rawMod = String(closestOverall.s.modern).replace(/（.*?）|\(.*?\)/g, '').trim();
            var cleanMod = stripModernProvincePrefix(rawMod, modernTitle) || rawMod;
            near = {
              s: { ancient: cleanMod, rawModern: closestOverall.s.modern, modern: closestOverall.s.modern, coord: closestOverall.s.coord, isCapital: false },
              km: closestOverall.km
            };
          }
        } else if (prefFeatures.length > 0 && closestOverall && closestOverall.km < 25 && near && near.km >= 25) {
          near = null;
        }
        function fmtAdmin(item) {
          var isEmigre = item.category === '侨州' || item.category === '侨郡';
          if (lang === 'en') return trTerm(item.title, 'en') + (isEmigre ? ' (Emigre)' : '');
          return item.title + (item.category && item.title.indexOf(item.category) === -1 ? '（' + item.category + '）' : '');
        }
        var adminHits = [];
        if (d.key === 'prc') {
          if (inModernChina) {
            var provLabel = trTerm(modernTitle, lang);
            if (provLabel) adminHits.push(provLabel);
            if (identityModern && modernTitle.indexOf(identityModern) !== 0) {
              var cityLabel = trModernCity(identityModern, lang);
              if (cityLabel && adminHits.indexOf(cityLabel) === -1) adminHits.push(cityLabel);
            }
          }
        } else {
          regionFeatures.concat(prefFeatures).forEach(function (item) {
            var label = fmtAdmin(item);
            if (adminHits.indexOf(label) === -1) adminHits.push(label);
          });
        }
        var isCapHere = Boolean(near && near.km <= 38 && near.s.isCapital);
        if (isCapHere) capDynasties++;
        var placeEvents = collectPlaceEventsForDynasty(d, lngN, latN, near, lang);
        totalEvents += placeEvents.length;
        var nearOut = near ? {
          ancient: near.s.ancient,
          ancientEn: trTerm(near.s.ancient, 'en'),
          modern: near.s.modern || '',
          modernEn: trModernCity(near.s.modern || '', 'en'),
          coord: near.s.coord,
          km: Math.round(near.km * 10) / 10,
          isCapital: Boolean(near.s.isCapital),
          remark: near.s.remark || '',
          remarkEn: enDict(near.s.remark || '')
        } : null;
        var rowRegions = regionFeatures.map(fmtAdmin);
        var rowPrefs = prefFeatures.map(fmtAdmin);
        if (d.key === 'prc') {
          rowRegions = inModernChina && modernTitle ? [trTerm(modernTitle, lang)] : [];
          rowPrefs = [];
          if (
            inModernChina && modernTitle && near && near.km <= 25 &&
            near.s && near.s.ancient && modernTitle.indexOf(near.s.ancient) !== 0
          ) {
            rowPrefs = [lang === 'en' ? trTerm(near.s.ancient, 'en') : near.s.ancient];
          }
        }
        rowsData.push({
          d: d,
          isCurrent: e.idx === currentIdx,
          year: e.targetYear,
          snapKey: e.snapKey,
          polityFeature: polityFeature,
          regionFeatures: regionFeatures,
          prefFeatures: prefFeatures,
          polity: polityName ? trTerm(polityName, lang) : null,
          polityRaw: polityName,
          regions: rowRegions,
          prefectures: rowPrefs,
          adminHits: adminHits,
          near: near,
          nearOut: nearOut,
          isCapHere: isCapHere,
          placeEvents: placeEvents
        });
      });

      var titleMain = matchedPass
        ? (lang === 'en' ? matchedPass.ancientEn : matchedPass.ancientZh)
        : modernTitle
          ? trTerm(modernTitle, lang)
          : i18n.t('outside_modern', lang, '现代省界外 / 海域');
      var titleSuffix = matchedPass
        ? ' · ' + (lang === 'en' ? matchedPass.modernEn : '今' + matchedPass.modernZh)
        : identityModern
          ? ' · ' + trModernCity(identityModern, lang)
          : '';
      var loreBanner = resolvePlaceLoreBanner(lngN, latN, matchedPass, identityModern, rowsData, lang);

      return {
        lng: lngN,
        lat: latN,
        coord: [lngN, latN],
        lang: lang,
        modernProvince: inModernChina ? trTerm(modernTitle, lang) : null,
        modernProvinceRaw: inModernChina ? modernTitle : null,
        inModernChina: inModernChina,
        modernCity: identityModern ? trModernCity(identityModern, lang) : '',
        modernCityRaw: identityModern || '',
        matchedPass: matchedPass,
        titleMain: titleMain,
        titleSuffix: titleSuffix,
        closestOverall: closestOverall ? {
          ancient: closestOverall.s.ancient,
          ancientEn: trTerm(closestOverall.s.ancient, 'en'),
          modern: closestOverall.s.modern || '',
          modernEn: trModernCity(closestOverall.s.modern || '', 'en'),
          coord: closestOverall.s.coord,
          km: Math.round(closestOverall.km * 10) / 10,
          isCapital: Boolean(closestOverall.s.isCapital),
          remark: closestOverall.s.remark || '',
          remarkEn: enDict(closestOverall.s.remark || '')
        } : null,
        lore: loreBanner,
        rows: rowsData.map(function (r) {
          return {
            dynastyKey: r.d.key,
            dynastyTitle: r.d.title,
            dynastyTitleEn: i18n.dynastyName(r.d, 'en'),
            isCurrent: r.isCurrent,
            year: r.year,
            snapKey: r.snapKey,
            polity: r.polity,
            polityRaw: r.polityRaw,
            polityFeature: r.polityFeature,
            regions: r.regions,
            prefectures: r.prefectures,
            regionFeatures: r.regionFeatures,
            prefectureFeatures: r.prefFeatures,
            adminHits: r.adminHits,
            near: r.nearOut,
            isCapital: r.isCapHere,
            events: r.placeEvents.map(function (ev) {
              return {
                year: ev.year,
                text: ev.text,
                textZh: ev.textZh,
                textEn: ev.textEn,
                milestone: ev.milestone || null,
                fromLandmark: Boolean(ev.fromLandmark)
              };
            })
          };
        }),
        totalEvents: totalEvents,
        capDynasties: capDynasties
      };
    }

    // ---------------- Place resolution (original atlasAPI semantics) ----------------
    function parsePlaceList(place) {
      if (!place || typeof place !== 'string') return [];
      return place.split(/\s*(?:,|，|、|→|->)\s*/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    function parseYearList(year) {
      if (year === undefined || year === null || year === '') return [];
      var raw = Array.isArray(year) ? year.join(',') : String(year);
      return raw.split(/[,，、;\s]+/).map(function (s) { return s.trim(); }).filter(Boolean)
        .map(function (s) { return Number(s); }).filter(function (n) { return !Number.isNaN(n); })
        .map(function (n) { return timeline.clampYear(n); });
    }
    function parsePlaceTokens(place, year) {
      var rawTokens = parsePlaceList(place);
      var yearList = parseYearList(year);
      var defaultYear = yearList.length ? yearList[0] : timeline.dynasties[0].focusYear;
      return rawTokens.map(function (tok, idx) {
        var stopYear = yearList.length ? yearList[Math.min(idx, yearList.length - 1)] : defaultYear;
        var stopPlace = tok;
        var m1 = tok.match(/^(-?\d{1,4})\s*[:：]\s*(.+)$/);
        var m2 = !m1 ? tok.match(/^(.+?)\s*[:：]\s*(-?\d{1,4})$/) : null;
        if (m1) {
          stopYear = timeline.clampYear(Number(m1[1]));
          stopPlace = m1[2].trim();
        } else if (m2) {
          stopYear = timeline.clampYear(Number(m2[2]));
          stopPlace = m2[1].trim();
        }
        return { place: stopPlace, year: stopYear };
      });
    }
    function parseRouteParams(yearParam, placeParam) {
      var stops = parsePlaceTokens(placeParam, yearParam);
      var years = stops.map(function (s) { return s.year; });
      var places = stops.map(function (s) { return s.place; });
      return {
        years: years,
        places: places,
        stops: stops,
        isMultiStop: stops.length >= 2,
        isMultiYear: new Set(years).size > 1
      };
    }

    function resolvePlace(place, year) {
      if (!place || typeof place !== 'string') return null;
      var raw = place.trim();
      if (!raw) return null;
      var q = raw.toLowerCase();
      var qApos = normApos(q);
      var hasQueryParens = /[\uFF08(]/.test(raw);
      var isAsciiQuery = /[a-z]/i.test(raw) && !/[\u4e00-\u9fa5]/.test(raw);
      var isPassSuffix = /(?:\u5173|\s+(?:pass|guan))$/i.test(raw);
      var stripped = raw
        .replace(/(?:\u7701|\u5E02|\u5DDE|\u90E1|\u5E9C|\u9053|\u8DEF|\u53BF|\u56FD|\u5173|\u57CE|\u58EE\u65CF\u81EA\u6CBB\u533A|\u56DE\u65CF\u81EA\u6CBB\u533A|\u7EF4\u543E\u5C14\u81EA\u6CBB\u533A|\u81EA\u6CBB\u533A|\u7279\u522B\u884C\u653F\u533A)$/, '')
        .replace(/\s+(?:province|prefecture|commandery|circuit|pass|city|county|region|autonomous\s+region|municipality|sar|fu|zhou|jun|lu|dao|xian|guan)$/i, '')
        .trim();
      var qStripped = stripped.length >= 2 ? stripped.toLowerCase() : q;
      var qNorm = isAsciiQuery ? normSpace(q) : q;
      var qStrippedNorm = isAsciiQuery ? normSpace(qStripped) : qStripped;
      var qFold = isAsciiQuery ? foldAscii(q) : '';
      var qStrippedFold = isAsciiQuery ? foldAscii(qStripped) : '';
      var yr = Number.isFinite(Number(year)) && year !== '' && year !== null && year !== undefined
        ? Number(year) : timeline.dynasties[0].focusYear;
      var targetDynIdx = timeline.findDynastyIndex(yr);
      var targetDyn = timeline.dynasties[targetDynIdx] || timeline.dynasties[0];
      var orderedDynasties = [targetDyn].concat(timeline.dynasties.filter(function (d) { return d !== targetDyn; }));
      var passModes = isAsciiQuery ? ['strict', 'folded', 'substring'] : ['strict', 'substring'];

      for (var mi = 0; mi < passModes.length; mi++) {
        var mode = passModes[mi];
        var isExact = mode !== 'substring';
        var isFolded = mode === 'folded';

        var passAllowStrips = isExact ? [false, true] : [true];
        for (var ap = 0; ap < passAllowStrips.length; ap++) {
          var allowStrip = passAllowStrips[ap];
          for (var pi = 0; pi < passes.length; pi++) {
            var p = passes[pi];
            var cleanZh = stripParens(p.ancientZh || '');
            var cleanEn = stripParens(p.ancientEn || '');
            var bareZh = cleanZh.replace(/\u5173$/, '').trim();
            var bareKey = (p.key || '').replace(/guan$/, '').trim();
            var names = [
              p.ancientZh,
              allowStrip && !hasQueryParens ? cleanZh : '',
              allowStrip && bareZh.length >= 2 ? bareZh : '',
              allowStrip ? extractParens(p.ancientZh).join('\u0001') : '',
              (p.aliases || []).join('\u0001'),
              p.ancientEn,
              allowStrip && !hasQueryParens ? cleanEn : '',
              allowStrip ? extractParens(p.ancientEn).join('\u0001') : '',
              p.key,
              bareKey.length >= 3 ? bareKey + ' pass' : ''
            ].join('\u0001').split('\u0001').filter(Boolean).map(function (s) { return s.toLowerCase(); });
            var matched = false;
            if (mode === 'strict') {
              matched = names.some(function (n) {
                return n === q ||
                  (allowStrip && isPassSuffix && n === qStripped) ||
                  (isAsciiQuery && (normApos(n) === qApos ||
                    (allowStrip && isPassSuffix && normApos(n) === normApos(qStripped))));
              });
            } else if (isFolded) {
              matched = names.some(function (n) {
                return qFold.length >= 3 && (foldAscii(n) === qFold ||
                  (allowStrip && isPassSuffix && qStrippedFold.length >= 3 && foldAscii(n) === qStrippedFold));
              });
            } else {
              matched = names.some(function (n) {
                return n.indexOf(q) !== -1 ||
                  (q.length >= 2 && q.indexOf(n) !== -1) ||
                  (isAsciiQuery && qFold.length >= 4 &&
                    (foldAscii(n).indexOf(qFold) !== -1 ||
                      (foldAscii(n).length >= 4 && qFold.indexOf(foldAscii(n)) !== -1)));
              });
            }
            if (matched) {
              return {
                kind: 'pass', name: p.ancientZh, modern: p.modernZh || '',
                lng: p.coord[0], lat: p.coord[1], coord: p.coord, zoom: 2.6
              };
            }
          }
        }

        var matchSettlement = function (s, allowStripS) {
          var anc = (s.ancient || '').toLowerCase();
          var mod = (s.modern || '').toLowerCase();
          var cleanAnc = stripParens(anc);
          var hit = false;
          if (!isAsciiQuery) {
            hit = !allowStripS
              ? anc === q || mod === q
              : isExact
                ? anc === q || (!hasQueryParens && cleanAnc === q) || mod === q ||
                  (!hasQueryParens && cleanAnc === qStripped) || mod === qStripped
                : anc.indexOf(q) !== -1 || mod.indexOf(q) !== -1 ||
                  (!hasQueryParens && qStripped.length >= 2 &&
                    (anc.indexOf(qStripped) !== -1 || mod.indexOf(qStripped) !== -1));
          } else {
            var ancEnRaw = enDict(s.ancient || '').toLowerCase();
            var cleanAncEn = stripParens(ancEnRaw);
            var ancParens = extractParens(ancEnRaw);
            var modEnRaw = enModernCity(s.modern || '').toLowerCase();
            var cleanModEn = stripParens(modEnRaw);
            var modCityPart = cleanModEn.split(',')[0].trim();
            var candidates = !allowStripS
              ? [ancEnRaw, cleanModEn, !hasQueryParens ? modCityPart : ''].filter(Boolean)
              : mode === 'strict'
                ? [ancEnRaw, !hasQueryParens ? cleanAncEn : '', cleanModEn, !hasQueryParens ? modCityPart : ''].filter(Boolean)
                : [ancEnRaw, !hasQueryParens ? cleanAncEn : '']
                  .concat(!hasQueryParens ? ancParens : [])
                  .concat([cleanModEn, !hasQueryParens ? modCityPart : '']).filter(Boolean);
            if (mode === 'strict') {
              var qStrippedApos = normApos(qStripped);
              hit = candidates.some(function (c) {
                return normApos(c) === qApos ||
                  (allowStripS && !hasQueryParens && qStrippedApos.length >= 2 && normApos(c) === qStrippedApos);
              });
            } else if (isFolded) {
              hit = qFold.length >= 2 && candidates.some(function (c) {
                return normSpace(c) === qNorm ||
                  foldAscii(c) === qFold ||
                  (allowStripS && !hasQueryParens && qStrippedFold.length >= 2 &&
                    (normSpace(c) === qStrippedNorm || foldAscii(c) === qStrippedFold));
              });
            } else {
              hit = candidates.some(function (c) {
                return c.indexOf(q) !== -1 ||
                  (!hasQueryParens && qStripped.length >= 3 && c.indexOf(qStripped) !== -1) ||
                  (qFold.length >= 4 && foldAscii(c).indexOf(qFold) !== -1);
              });
            }
          }
          if (!hit) return null;
          return {
            kind: 'city', name: s.ancient, modern: s.modern || '',
            lng: s.coord[0], lat: s.coord[1], coord: s.coord,
            zoom: s.tier === 2 ? 2.6 : 2.3
          };
        };

        for (var as1 = 0; as1 < 2; as1++) {
          if (isExact ? as1 > 1 : as1 > 0) break;
          var allowStrip1 = isExact ? as1 === 1 : true;
          var targetSettlements = targetDyn.settlements || [];
          for (var ti = 0; ti < targetSettlements.length; ti++) {
            var res = matchSettlement(targetSettlements[ti], allowStrip1);
            if (res) return res;
          }
        }

        var matchGazetteer = function () {
          for (var gi = 0; gi < gazetteer.length; gi++) {
            var g = gazetteer[gi];
            var rawList = [g.name].concat(g.aliases || []).filter(Boolean);
            var zhNames = rawList.map(function (s) { return s.toLowerCase(); });
            var gmatched = false;
            if (!isAsciiQuery) {
              gmatched = isExact
                ? zhNames.some(function (n) {
                    return n === q || (!hasQueryParens && stripParens(n) === q) ||
                      (!hasQueryParens && stripParens(n) === qStripped);
                  })
                : zhNames.some(function (n) {
                    return n.indexOf(q) !== -1 ||
                      (!hasQueryParens && qStripped.length >= 2 && n.indexOf(qStripped) !== -1);
                  });
            } else {
              var enNames = [];
              for (var ri = 0; ri < rawList.length; ri++) {
                var rawItem = rawList[ri];
                var tr = enDict(rawItem).toLowerCase();
                if (tr && !/[\u4e00-\u9fa5]/.test(tr)) {
                  enNames.push(tr);
                  if (!hasQueryParens) enNames.push(stripParens(tr));
                  if (!hasQueryParens && mode !== 'strict') enNames.push.apply(enNames, extractParens(tr));
                }
              }
              var allEn = enNames.concat(g.asciiAliases || []).filter(Boolean);
              if (mode === 'strict') {
                var qStrippedApos2 = normApos(qStripped);
                gmatched = allEn.some(function (n) {
                  return normApos(n) === qApos ||
                    (!hasQueryParens && qStrippedApos2.length >= 3 && normApos(n) === qStrippedApos2);
                });
              } else if (isFolded) {
                gmatched = qFold.length >= 3 && allEn.some(function (n) {
                  return normSpace(n) === qNorm || foldAscii(n) === qFold ||
                    (!hasQueryParens && qStrippedFold.length >= 3 &&
                      (normSpace(n) === qStrippedNorm || foldAscii(n) === qStrippedFold));
                });
              } else {
                gmatched = allEn.some(function (n) {
                  return n.indexOf(q) !== -1 ||
                    (!hasQueryParens && qStripped.length >= 3 && n.indexOf(qStripped) !== -1) ||
                    (qFold.length >= 4 && foldAscii(n).indexOf(qFold) !== -1);
                });
              }
            }
            if (gmatched) {
              return {
                kind: 'gazetteer', name: g.name, modern: g.modern || '',
                lng: g.coord[0], lat: g.coord[1], coord: g.coord, zoom: g.zoom || 2.6
              };
            }
          }
          return null;
        };

        if (isExact) {
          var gazHit = matchGazetteer();
          if (gazHit) return gazHit;
        }

        for (var as2 = 0; as2 < 2; as2++) {
          if (isExact ? as2 > 1 : as2 > 0) break;
          var allowStrip2 = isExact ? as2 === 1 : true;
          for (var di = 1; di < orderedDynasties.length; di++) {
            var settlements = orderedDynasties[di].settlements || [];
            for (var si = 0; si < settlements.length; si++) {
              var res2 = matchSettlement(settlements[si], allowStrip2);
              if (res2) return res2;
            }
          }
        }
        if (!isExact) {
          var gazHit2 = matchGazetteer();
          if (gazHit2) return gazHit2;
        }
      }

      for (var ji = 0; ji < journeys.length; ji++) {
        var stops = journeys[ji].stops || [];
        for (var sti = 0; sti < stops.length; sti++) {
          var st = stops[sti];
          var ancJ = (st.ancientZh || '').toLowerCase();
          var modJ = (st.modernZh || '').toLowerCase();
          var ancEnJ = (st.ancientEn || '').toLowerCase();
          var modEnJ = (st.modernEn || '').toLowerCase();
          var zhHitJ = ancJ === q || modJ === q || ancJ.indexOf(q) !== -1 || modJ.indexOf(q) !== -1;
          var enHitJ = isAsciiQuery && (
            ancEnJ === q || modEnJ === q || foldAscii(ancEnJ) === qFold ||
            foldAscii(stripParens(ancEnJ)) === qFold || ancEnJ.indexOf(q) !== -1 || modEnJ.indexOf(q) !== -1
          );
          if (zhHitJ || enHitJ) {
            return {
              kind: 'journey_stop', name: st.ancientZh, modern: st.modernZh || '',
              lng: st.coord[0], lat: st.coord[1], coord: st.coord, zoom: 2.5
            };
          }
        }
      }

      for (var odi = 0; odi < orderedDynasties.length; odi++) {
        var od = orderedDynasties[odi];
        var milestones = od.milestones || [];
        for (var mi2 = 0; mi2 < milestones.length; mi2++) {
          var m = milestones[mi2];
          if (!m.coord) continue;
          var site = (m.site || '').toLowerCase();
          var head = (m.headline || '').toLowerCase();
          var enPair = ctx.enLocale && ctx.enLocale.milestones && ctx.enLocale.milestones[od.key + ':' + m.year];
          var headEn = (m.headlineEn || (Array.isArray(enPair) ? enPair[0] : enPair) || '').toLowerCase();
          var siteEn = (m.siteEn || (Array.isArray(enPair) ? enPair[1] : '') || (m.site ? enDict(m.site) : '')).toLowerCase();
          var zhHit = (site && (site.indexOf(q) !== -1 || q.indexOf(site) !== -1)) || head.indexOf(q) !== -1;
          var enHit = isAsciiQuery && (
            (siteEn && (siteEn.indexOf(q) !== -1 || (qFold.length >= 4 && foldAscii(siteEn).indexOf(qFold) !== -1))) ||
            (headEn && headEn.indexOf(q) !== -1)
          );
          if (zhHit || enHit) {
            return {
              kind: 'event_site', name: m.site || raw, modern: '',
              lng: m.coord[0], lat: m.coord[1], coord: m.coord, zoom: 2.5
            };
          }
        }
      }
      for (var li = 0; li < landmarks.length; li++) {
        var lm = landmarks[li];
        if (!lm.coord) continue;
        var siteL = (lm.site || '').toLowerCase();
        var zhL = (lm.zh || '').toLowerCase();
        var siteEnL = (lm.siteEn || '').toLowerCase();
        var enL = (lm.en || '').toLowerCase();
        var zhHitL = (siteL && (siteL.indexOf(q) !== -1 || q.indexOf(siteL) !== -1)) || zhL.indexOf(q) !== -1;
        var enHitL = isAsciiQuery && (
          (siteEnL && (siteEnL.indexOf(q) !== -1 || (qFold.length >= 4 && foldAscii(siteEnL).indexOf(qFold) !== -1))) ||
          (enL && enL.indexOf(q) !== -1)
        );
        if (zhHitL || enHitL) {
          return {
            kind: 'event_site', name: lm.site || raw, modern: '',
            lng: lm.coord[0], lat: lm.coord[1], coord: lm.coord, zoom: 2.5
          };
        }
      }

      var targetSnapKey = timeline.resolveSnapKey(targetDyn, yr);
      var allSnapKeys = [targetSnapKey].concat(Object.keys(snapshots).filter(function (k) {
        return k !== 'neighbors' && k !== targetSnapKey;
      }));
      for (var ex = 0; ex < 2; ex++) {
        var exact = ex === 0;
        for (var ski = 0; ski < allSnapKeys.length; ski++) {
          var snap = snapshots[allSnapKeys[ski]];
          if (!snap) continue;
          var prefArr = snap.prefectures || [];
          var regArr = snap.regions || [];
          var combined = prefArr.concat(regArr);
          for (var ci = 0; ci < combined.length; ci++) {
            var item = combined[ci];
            if (!item.title || !item.anchor) continue;
            var t = item.title.toLowerCase();
            var tEn = isAsciiQuery ? enDict(item.title).toLowerCase() : '';
            var tEnStripped = tEn
              .replace(/\s+(?:province|prefecture|commandery|circuit|region|protectorate|fu|zhou|jun|dao|lu)$/i, '')
              .trim();
            var isPref = prefArr.indexOf(item) !== -1;
            var zhMatch = exact ? (t === q || t === qStripped) : (t.indexOf(q) !== -1 || t.indexOf(qStripped) !== -1);
            var enMatch = isAsciiQuery && tEn && (
              exact
                ? tEn === q || tEnStripped === qStripped || foldAscii(tEn) === qFold ||
                  (qStrippedFold.length >= 3 && foldAscii(tEnStripped) === qStrippedFold)
                : tEn.indexOf(q) !== -1 || (qFold.length >= 4 && foldAscii(tEn).indexOf(qFold) !== -1)
            );
            if (zhMatch || enMatch) {
              return {
                kind: isPref ? 'prefecture' : 'region', name: item.title, modern: '',
                lng: item.anchor[0], lat: item.anchor[1], coord: item.anchor,
                zoom: isPref ? 2.4 : 2.0
              };
            }
          }
        }
      }

      for (var pri = 0; pri < provinces.length; pri++) {
        var prov = provinces[pri];
        if (!prov.hub || String(prov.code).indexOf('_JD') !== -1) continue;
        var pt = prov.title.toLowerCase();
        var ptShort = prov.title
          .replace(/(?:\u7701|\u5E02|\u58EE\u65CF\u81EA\u6CBB\u533A|\u56DE\u65CF\u81EA\u6CBB\u533A|\u7EF4\u543E\u5C14\u81EA\u6CBB\u533A|\u81EA\u6CBB\u533A|\u7279\u522B\u884C\u653F\u533A)$/, '')
          .toLowerCase();
        var ptEn = isAsciiQuery ? (enDict(prov.title) || enDict(ptShort) || '').toLowerCase() : '';
        var zhMatchP = pt === q || pt.indexOf(q) !== -1 || pt.indexOf(qStripped) !== -1;
        var enMatchP = isAsciiQuery && ptEn && (
          ptEn === q || ptEn === qStripped || foldAscii(ptEn) === qFold ||
          foldAscii(ptEn) === qStrippedFold || ptEn.indexOf(qStripped) !== -1
        );
        if (zhMatchP || enMatchP) {
          return {
            kind: 'province', name: prov.title, modern: prov.title,
            lng: prov.hub[0], lat: prov.hub[1], coord: prov.hub, zoom: 2.0
          };
        }
      }

      if (/[\uFF08()/]/.test(raw)) {
        var subParts = raw.split(/[\uFF08()/\uFF09]/).map(function (s) { return s.trim(); }).filter(Boolean);
        if (subParts.length > 1) {
          for (var spi = 0; spi < subParts.length; spi++) {
            var hit = resolvePlace(subParts[spi], year);
            if (hit) return hit;
          }
        }
      }
      return null;
    }

    // ---------------- Persons / journeys ----------------
    function personSearchAliases(p) {
      var out = [p.key].concat(p.aliases || []).filter(Boolean);
      if (p.courtesyEn) {
        var roleRe = /\b(general|marshal|minister|chancellor|historian|statesman|poet|master|author|founder|leader|commander|protector|adviser|strategist|admiral|commissioner|architect|governor|reformer|king|prince|lord|marquis|duke|instigator|recoverer|conqueror|empress\s+regnant)\b/i;
        p.courtesyEn.split(/[,·/()]+/).forEach(function (seg) {
          var clean = seg.trim();
          if (clean.length >= 4 && !roleRe.test(clean)) out.push(clean);
        });
      }
      return out.map(function (a) { return String(a).toLowerCase(); });
    }
    function formatPersonSpan(span, isAdhoc, lang) {
      if (!span || isAdhoc || span.length < 2) return '';
      var y0 = span[0];
      var y1 = span[1];
      if (y0 === undefined || y1 === undefined) return '';
      if (langOf(lang) === 'en') {
        if (y0 <= 0 && y1 <= 0) return ' (' + (-y0) + '–' + (-y1) + ' BCE)';
        if (y0 <= 0 && y1 > 0) return ' (' + (-y0) + ' BCE – ' + y1 + ' CE)';
        return ' (' + y0 + '–' + y1 + ')';
      }
      function fZh(y) { return y <= 0 ? '前' + (-y) : String(y); }
      return '（' + fZh(y0) + '—' + fZh(y1) + '）';
    }
    function collectPersonEvents(profile, lang) {
      if (!profile) return [];
      var l = langOf(lang);
      var tokens = Array.from(new Set([profile.zh].concat(profile.tokens || []).filter(Boolean)));
      var span = profile.span || [-403, 2026];
      var minY = span[0];
      var maxY = span[1];
      var raw = [];
      if (profile.journeyKey) {
        var j = journeys.find(function (item) { return item.key === profile.journeyKey; });
        if (j) {
          j.stops.forEach(function (st, sIdx) {
            var dyn = timeline.dynasties[timeline.findDynastyIndex(st.year)] || timeline.dynasties[0];
            raw.push({
              src: 'J', year: st.year, month: st.month || 6 + sIdx * 0.05,
              coord: st.coord, fromCoord: st.fromCoord || null, via: st.via || null,
              prevStopCoord: sIdx > 0 ? j.stops[sIdx - 1].coord : null,
              quoteZh: st.quoteZh || '', quoteEn: st.quoteEn || '',
              dynasty: dyn, siteZh: st.ancientZh,
              siteEn: st.ancientEn || enDict(st.ancientZh),
              modernZh: st.modernZh || '', modernEn: st.modernEn || '',
              textZh: st.titleZh + '：' + st.descZh,
              textEn: st.titleEn + ': ' + st.descEn,
              isMapChange: false, journeyStopIdx: sIdx, prio: 3
            });
          });
        }
      }
      dynasties.forEach(function (d) {
        (d.milestones || []).forEach(function (m) {
          if (!m.coord || m.year < minY - 2 || m.year > maxY + 3) return;
          if (!tokens.some(function (tok) { return m.headline.indexOf(tok) !== -1; })) return;
          var rawSite = m.site || d.seat || '';
          var mKey = d.key + ':' + m.year;
          var mHit = ctx.enLocale && ctx.enLocale.milestones && ctx.enLocale.milestones[mKey];
          var siteEn = m.siteEn || (Array.isArray(mHit) && mHit[1]) ||
            (d.key === 'roc' || d.key === 'prc' ? enModernCity(rawSite) : enDict(rawSite));
          raw.push({
            src: 'M', year: m.year, month: m.month || 6.5, coord: m.coord, dynasty: d,
            siteZh: rawSite, siteEn: siteEn, modernZh: '', modernEn: '',
            textZh: m.headline, textEn: i18n.enMilestoneHeadline(d, m),
            isMapChange: Boolean(m.isMapChange), milestone: m, prio: 2
          });
        });
      });
      landmarks.forEach(function (lm) {
        if (!lm.coord || !lm.zh || lm.year < minY - 2 || lm.year > maxY + 3) return;
        if (!tokens.some(function (tok) { return lm.zh.indexOf(tok) !== -1; })) return;
        var d = dynasties.find(function (dyn) { return dyn.key === lm.dynastyKey; }) ||
          dynasties[timeline.findDynastyIndex(lm.year)] || dynasties[0];
        raw.push({
          src: 'L', year: lm.year, month: lm.month || 6.5, coord: lm.coord, dynasty: d,
          siteZh: lm.site || '', siteEn: lm.siteEn || enDict(lm.site || ''),
          modernZh: '', modernEn: '', textZh: lm.zh, textEn: lm.en || lm.zh,
          isMapChange: false, prio: 1
        });
      });
      raw.sort(function (a, b) {
        return a.year - b.year || (a.month || 6.5) - (b.month || 6.5) || b.prio - a.prio;
      });
      var deduped = [];
      raw.forEach(function (ev) {
        var dup = deduped.find(function (prev) {
          var dy = Math.abs(prev.year - ev.year);
          if (dy > 1) return false;
          var km = greatCircleKm(prev.coord, ev.coord);
          if (prev.src === ev.src) {
            if (ev.src === 'J') return false;
            if (ev.src === 'M') return prev.year === ev.year && km < 45;
            return prev.year === ev.year && km < 35;
          }
          return (prev.year === ev.year && km < 65) || (dy <= 1 && km < 25);
        });
        if (dup) {
          if (ev.isMapChange) dup.isMapChange = true;
          if (ev.milestone && !dup.milestone) dup.milestone = ev.milestone;
          return;
        }
        deduped.push(ev);
      });
      return deduped.map(function (ev) {
        return Object.assign({}, ev, {
          text: l === 'en' ? ev.textEn : ev.textZh,
          site: l === 'en' ? ev.siteEn : ev.siteZh,
          modern: l === 'en' ? ev.modernEn : ev.modernZh
        });
      });
    }
    function resolvePerson(personOrQuery, lang) {
      if (!personOrQuery) return null;
      if (typeof personOrQuery === 'object' && personOrQuery.zh) return personOrQuery;
      var raw = String(personOrQuery).trim();
      if (!raw) return null;
      var qLow = raw.toLowerCase();
      var qFold = foldAscii(qLow);
      var exact = personProfiles.find(function (p) {
        var aliases = personSearchAliases(p);
        return p.key === qLow || p.zh.toLowerCase() === qLow ||
          (p.en && (p.en.toLowerCase() === qLow || (qFold.length >= 3 && foldAscii(p.en) === qFold))) ||
          aliases.some(function (a) { return a === qLow || (qFold.length >= 3 && foldAscii(a) === qFold); });
      });
      if (exact) return exact;
      var partial = personProfiles.find(function (p) {
        var aliases = personSearchAliases(p);
        return p.zh.indexOf(raw) !== -1 ||
          (p.en && p.en.toLowerCase().indexOf(qLow) !== -1) ||
          aliases.some(function (a) { return a.indexOf(qLow) !== -1; });
      });
      if (partial) return partial;
      var spanMin = -403;
      var spanMax = 2026;
      var courtesyZh = '';
      var courtesyEn = '';
      var matchingSpans = timeline.CHINESE_ERA_SPANS.filter(function (sp) {
        return sp[3] && (sp[3] === raw || sp[3].indexOf(raw) !== -1);
      });
      if (matchingSpans.length) {
        spanMin = matchingSpans[0][0] - 40;
        var lastIdx = timeline.CHINESE_ERA_SPANS.indexOf(matchingSpans[matchingSpans.length - 1]);
        spanMax = lastIdx + 1 < timeline.CHINESE_ERA_SPANS.length
          ? timeline.CHINESE_ERA_SPANS[lastIdx + 1][0] + 2 : 1949;
        courtesyZh = matchingSpans[0][3];
        courtesyEn = matchingSpans[0][4] || '';
      }
      var adhoc = {
        key: 'adhoc_' + raw, zh: raw,
        en: courtesyEn || trTerm(raw, 'en'),
        courtesyZh: courtesyZh && courtesyZh !== raw ? courtesyZh : '历史人物纪事',
        courtesyEn: courtesyEn || 'Historical Figure',
        dynastyKey: null, span: [spanMin, spanMax], aliases: [], tokens: [raw]
      };
      return collectPersonEvents(adhoc, lang).length ? adhoc : null;
    }

    // ---------------- Quiz ----------------
    function stripPromptParenthetical(name) {
      return String(name || '').replace(/（[^）]+）|\([^)]+\)/g, '').trim();
    }
    function sanitizeChallengeClue(text, settlement, displayAncient, lang) {
      if (!text) return '';
      var l = langOf(lang);
      var out = String(text).replace(/（今[^）]+）|\(Now [^)]+\)/gi, '');
      if (l === 'en') {
        var modEn = settlement.modernEn || trModernCity(settlement.modern || '', 'en');
        var cleanAncEn = String(displayAncient || '').toLowerCase();
        String(modEn).split(/[,/·]/).forEach(function (rawPart) {
          var part = rawPart.replace(/\b(NW|NE|SW|SE|N|S|E|W)\b/g, '').trim();
          if (part.length >= 3 && cleanAncEn.indexOf(part.toLowerCase()) === -1) {
            var escaped = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            out = out.replace(new RegExp('\\b' + escaped + '\\b', 'gi'), 'this site');
          }
        });
        return out;
      }
      var ancCore = String(displayAncient || '').trim();
      var tokens = new Set();
      var provRe = /^(?:黑龙江|内蒙古|新疆|广西|宁夏|西藏|北京|天津|上海|重庆|河北|山西|辽宁|吉林|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|台湾)/;
      var dirRe = /(?:东北|西北|东南|西南|东|西|南|北|境内|一带|附近)$/;
      String(settlement.modern || '').split(/[·/、，,\s（）()]+/).forEach(function (rawPart) {
        var p0 = rawPart.replace(/^今/, '').trim();
        if (!p0) return;
        tokens.add(p0);
        var pNoDir = p0.replace(dirRe, '').trim();
        if (pNoDir.length >= 2) tokens.add(pNoDir);
        var pNoProv = pNoDir.replace(provRe, '').trim();
        if (pNoProv.length >= 2) {
          tokens.add(pNoProv);
          if (pNoProv.length === 4) {
            tokens.add(pNoProv.slice(0, 2));
            tokens.add(pNoProv.slice(2, 4));
          }
        }
      });
      var sortedTokens = Array.from(tokens).filter(function (tok) {
        return tok.length >= 2 && tok !== ancCore && ancCore.indexOf(tok) === -1 && tok.indexOf(ancCore) === -1;
      }).sort(function (a, b) { return b.length - a.length; });
      sortedTokens.forEach(function (tok) { out = out.split(tok).join(ancCore || '此地'); });
      return out;
    }
    function buildChallengeDeck(langOrOpts) {
      var o = typeof langOrOpts === 'string' ? { lang: langOrOpts } : (langOrOpts || {});
      var l = langOf(o.lang);
      var rng = typeof o.rng === 'function' ? o.rng : Math.random;
      var prefer = Boolean(o.preferCurrentDynasty);
      var dynastyIdx = o.dynastyIdx !== undefined ? o.dynastyIdx : -1;
      var deck = [];
      dynasties.forEach(function (d) {
        if (d.key === 'prc') return;
        (d.settlements || []).forEach(function (s) {
          if (!s.modern || !Array.isArray(s.coord)) return;
          if (d.key === 'roc' && !s.isCapital && !s.remark) return;
          var hasEvents = collectPlaceEventsForDynasty(d, s.coord[0], s.coord[1], { s: s, km: 0 }, l).length > 0;
          if (!s.isCapital && !s.remark && !hasEvents) return;
          var weight = (s.ancient !== s.modern ? 3 : 1) + (hasEvents ? 1 : 0);
          var settlement = Object.assign({}, s, {
            ancientEn: (d.key === 'roc' || d.key === 'prc') ? enModernCity(s.ancient) : enDict(s.ancient),
            modernEn: enModernCity(s.modern || ''),
            remarkEn: enDict(s.remark || '')
          });
          for (var k = 0; k < weight; k++) deck.push({ dynasty: d, settlement: settlement });
        });
      });
      passes.forEach(function (p) {
        if (!p || !Array.isArray(p.coord)) return;
        var focusY = p.focusYear !== undefined ? p.focusYear : p.appear || -221;
        var dIdx = timeline.findDynastyIndex(focusY);
        var d = timeline.dynasties[dIdx] || timeline.dynasties[0];
        if (!d || d.key === 'prc') return;
        var passSettlement = {
          ancient: p.ancientZh, ancientEn: p.ancientEn,
          modern: p.modernZh, modernEn: p.modernEn,
          coord: p.coord, appear: p.appear, vanish: p.vanish, focusYear: focusY,
          isPass: true, passKey: p.key,
          remark: p.rangeZh + ' · ' + p.chokepointZh,
          remarkEn: p.rangeEn + ' — ' + p.chokepointEn
        };
        for (var k = 0; k < 5; k++) deck.push({ dynasty: d, settlement: passSettlement });
      });
      var chosen = [];
      var seen = new Set();
      if (prefer && dynastyIdx >= 0 && dynastyIdx < dynasties.length) {
        var curDyn = dynasties[dynastyIdx];
        if (curDyn && curDyn.key !== 'prc') {
          var firstPick = deck.find(function (c) { return c.dynasty.key === curDyn.key && c.settlement.ancient === '武威'; }) ||
            deck.find(function (c) { return c.dynasty.key === curDyn.key; });
          if (firstPick) {
            seen.add(firstPick.dynasty.key + ':' + firstPick.settlement.ancient);
            chosen.push(firstPick);
          }
        }
      }
      var guard = 0;
      while (chosen.length < 10 && deck.length && guard < 10000) {
        guard++;
        var idx = Math.floor(rng() * deck.length);
        var pick = deck.splice(idx, 1)[0];
        var uid = pick.dynasty.key + ':' + pick.settlement.ancient;
        if (seen.has(uid)) continue;
        var tooClose = chosen.some(function (c) {
          return greatCircleKm(c.settlement.coord, pick.settlement.coord) < 35;
        });
        if (!tooClose) {
          seen.add(uid);
          chosen.push(pick);
        }
      }
      return chosen;
    }
    function challengePointsForKm(km) {
      return km <= 80 ? 100 : km <= 200 ? 80 : km <= 380 ? 55 : km <= 600 ? 25 : 0;
    }
    function evaluateChallengeGuess(guessCoord, targetCoord) {
      var km = Math.round(greatCircleKm(guessCoord, targetCoord));
      return { km: km, points: challengePointsForKm(km), maxPoints: 100 };
    }

    return {
      resolveModernLocationAt: resolveModernLocationAt,
      getCanonicalPlaces: getCanonicalPlaces,
      findNearestSettlement: findNearestSettlement,
      findNearbyPass: findNearbyPass,
      findCoLocatedSettlement: findCoLocatedSettlement,
      resolvePlaceLoreBanner: resolvePlaceLoreBanner,
      collectPlaceEventsForDynasty: collectPlaceEventsForDynasty,
      resolveEraPlaceAt: resolveEraPlaceAt,
      resolveModernIdentity: resolveModernIdentity,
      buildGenealogy: buildGenealogy,
      parsePlaceList: parsePlaceList,
      parseYearList: parseYearList,
      parsePlaceTokens: parsePlaceTokens,
      parseRouteParams: parseRouteParams,
      resolvePlace: resolvePlace,
      personSearchAliases: personSearchAliases,
      formatPersonSpan: formatPersonSpan,
      collectPersonEvents: collectPersonEvents,
      resolvePerson: resolvePerson,
      stripPromptParenthetical: stripPromptParenthetical,
      sanitizeChallengeClue: sanitizeChallengeClue,
      buildChallengeDeck: buildChallengeDeck,
      challengePointsForKm: challengePointsForKm,
      evaluateChallengeGuess: evaluateChallengeGuess,
      getJourneys: function () { return journeys; },
      getPersonProfiles: function () { return personProfiles; },
      getCityLore: function () { return cityLoreList; }
    };
  }

  return { createGenealogy: createGenealogy };
});
