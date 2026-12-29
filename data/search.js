/* F3 full universal search index + era query parsing (full/data/search.js). */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.AtlasFullDataParts = root.AtlasFullDataParts || {};
    root.AtlasFullDataParts.search = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var ERA_DYNASTY_PREFIXES = [
    '南朝宋', '南朝齐', '南朝梁', '南朝陈', '西汉', '东汉', '新莽', '西晋', '东晋',
    '北魏', '东魏', '西魏', '北齐', '北周', '西梁', '武周', '后梁', '后唐', '后晋', '后汉', '后周',
    '北宋', '南宋', '蜀汉', '西夏', '汉', '魏', '吴', '隋', '唐', '辽', '金', '元', '明', '清'
  ];

  function createSearch(ctx) {
    ctx = ctx || {};
    var dynasties = ctx.dynasties || [];
    var timeline = ctx.timeline;
    var i18n = ctx.i18n;
    var lore = ctx.lore || {};
    var snapshots = ctx.snapshots || (timeline && timeline.snapshots) || {};
    var enLocale = ctx.enLocale || { strings: {}, dynasties: {}, milestones: {}, corridors: {}, dict: {} };
    var defaultLang = ctx.lang === 'en' ? 'en' : 'zh';
    var collectPersonEvents = ctx.collectPersonEvents || function () { return []; };
    var resolvePerson = ctx.resolvePerson || function () { return null; };
    var personSearchAliases = ctx.personSearchAliases || function (p) { return [p.key].concat(p.aliases || []); };

    var passes = lore.STRATEGIC_PASSES || [];
    var gazetteer = lore.PLACE_GAZETTEER || [];
    var landmarks = lore.PLACE_LANDMARK_EVENTS || [];
    var personProfiles = lore.PERSON_PROFILES || [];

    function langOf(lang) { return lang === 'en' ? 'en' : lang === 'zh' ? 'zh' : defaultLang; }
    function enDict(text) { return i18n ? i18n.enDict(text) : text; }
    function enModernCity(text) { return i18n ? i18n.enModernCity(text) : text; }
    function enMilestoneHeadline(d, m) { return i18n ? i18n.enMilestoneHeadline(d, m) : m.headline; }
    function fold(s) {
      return String(s || '').toLowerCase().replace(/['\u2019\u2018`\-_.\s]+/g, '');
    }

    var indexCache = null;
    function ensureIndex() {
      if (indexCache) return indexCache;
      var entries = [];

      // 0a. Person profiles
      personProfiles.forEach(function (p) {
        var d = dynasties.find(function (item) { return item.key === p.dynastyKey; }) ||
          dynasties[timeline.findDynastyIndex(p.span ? p.span[0] : 0)] || dynasties[0];
        var evCount = collectPersonEvents(p).length;
        var aliases = personSearchAliases(p);
        var briefCourtesyZh = (p.courtesyZh || d.title).split(/\s*·\s*/)[0];
        var rawFirstEn = (p.courtesyEn || d.title).split(/\s*(?:·|,)\s*/)[0];
        var briefCourtesyEn = rawFirstEn.length <= 14 ? rawFirstEn : '';
        entries.push({
          kind: 'person', personKey: p.key, personProfile: p, dynasty: d, year: null, aliases: aliases,
          titleZh: p.zh,
          subZh: briefCourtesyZh + ' · 共 ' + evCount + ' 处史事',
          titleEn: p.en,
          subEn: briefCourtesyEn ? briefCourtesyEn + ' · ' + evCount + ' events' : evCount + ' chronicle events',
          keywords: (p.zh + ' ' + p.en + ' ' + (p.courtesyZh || '') + ' ' + (p.courtesyEn || '') + ' ' + aliases.join(' ') + ' 人物 生平 事迹 行迹').toLowerCase()
        });
      });

      // 0b. Quiz
      entries.push({
        kind: 'quiz', dynasty: dynasties[2] || dynasties[0], year: null,
        titleZh: '舆图寻址 · 古地名小试',
        subZh: '盲图落针标定历代名城与雄关 · 10题计分',
        titleEn: 'Map Pinpoint · Ancient Place Quiz',
        subEn: 'Pinpoint 10 ancient cities & strategic passes on the map',
        keywords: '舆图寻址 古地名小试 挑战 猜地名 雅集 quiz pinpoint challenge game'.toLowerCase()
      });

      // 0c. Dynasties
      dynasties.forEach(function (d) {
        var enDyn = (enLocale.dynasties && enLocale.dynasties[d.key]) || {};
        var nameEn = enDyn.name || d.title;
        var shortEn = enDyn.short || d.badge || d.title;
        var spanZh = (d.fromYear <= 0 ? '前' + -d.fromYear : d.fromYear) + '—' + (d.toYear <= 0 ? '前' + -d.toYear : d.toYear);
        var spanEn = (d.fromYear <= 0 ? -d.fromYear + ' BCE' : d.fromYear + ' CE') + ' – ' + (d.toYear <= 0 ? -d.toYear + ' BCE' : d.toYear + ' CE');
        entries.push({
          kind: 'dynasty', dynasty: d, year: d.focusYear,
          titleZh: d.title, subZh: spanZh + ' · 都城：' + d.seat,
          titleEn: nameEn, subEn: spanEn + ' · ' + (enDyn.capital || d.seat),
          keywords: (d.title + ' ' + (d.badge || '') + ' ' + (d.seat || '') + ' ' + nameEn + ' ' + shortEn).toLowerCase()
        });
      });

      // 1. Settlements
      dynasties.forEach(function (d) {
        var isModernDyn = d.key === 'roc' || d.key === 'prc';
        var enDyn = (enLocale.dynasties && enLocale.dynasties[d.key]) || {};
        var dynNameEn = enDyn.name || d.title;
        (d.settlements || []).forEach(function (s) {
          var yr = s.appear !== undefined ? Math.max(d.fromYear, s.appear) : d.focusYear;
          var rawAncEn = enDict(s.ancient);
          var ancEn = isModernDyn ? enModernCity(s.ancient) : rawAncEn;
          var modEn = enModernCity(s.modern || '');
          var remEn = enDict(s.remark || '');
          entries.push({
            kind: 'city', dynasty: d, year: yr, coord: s.coord, tier: s.tier || 1,
            isCapital: Boolean(s.isCapital), titleZh: s.ancient, modernZh: s.modern || '',
            subZh: s.modern && s.modern !== s.ancient ? '今' + s.modern : s.remark || '',
            titleEn: ancEn, modernEn: modEn,
            subEn: s.modern && s.modern !== s.ancient ? 'Now ' + modEn : remEn,
            keywords: (s.ancient + ' ' + (s.modern || '') + ' ' + (s.remark || '') + ' ' + d.title + ' ' + dynNameEn + ' ' + rawAncEn + ' ' + ancEn + ' ' + modEn + ' ' + remEn).toLowerCase()
          });
        });
      });

      // 1b. Passes
      passes.forEach(function (p) {
        var dIdx = timeline.findDynastyIndex(p.focusYear || -200);
        var d = dynasties[dIdx] || dynasties[0];
        var aliases = (p.aliases || []).map(function (a) { return a.toLowerCase(); });
        var aliasStr = aliases.join(' ');
        entries.push({
          kind: 'pass', passKey: p.key, dynasty: d, year: p.focusYear || d.focusYear,
          coord: p.coord, aliases: aliases, titleZh: p.ancientZh,
          subZh: '今' + p.modernZh + ' · ' + p.rangeZh, titleEn: p.ancientEn,
          subEn: p.modernEn + ' · ' + p.rangeEn,
          keywords: (p.ancientZh + ' ' + aliasStr + ' ' + p.modernZh + ' ' + p.rangeZh + ' ' + p.ancientEn + ' ' + p.modernEn + ' ' + p.rangeEn + ' 名关 雄关 关隘 险关 pass').toLowerCase()
        });
      });

      // 1c. Gazetteer
      gazetteer.forEach(function (g) {
        var aliases = (g.aliases || []).map(function (a) { return a.toLowerCase(); });
        var aliasSub = (g.aliases || []).slice(0, 3).join(' · ');
        var asciiKeys = (g.asciiAliases || []).join(' ');
        var nameEn = enDict(g.name);
        var modEn = enModernCity(g.modern || '');
        entries.push({
          kind: 'gazetteer', dynasty: null, year: null, coord: g.coord, zoom: g.zoom || 2.5,
          aliases: aliases, titleZh: g.name,
          subZh: '今' + g.modern + (aliasSub ? ' · ' + aliasSub : ''),
          titleEn: nameEn, subEn: modEn ? 'Now ' + modEn : '',
          keywords: (g.name + ' ' + aliases.join(' ') + ' ' + asciiKeys + ' ' + (g.modern || '') + ' ' + nameEn + ' ' + modEn + ' 名胜 古迹 古战场').toLowerCase()
        });
      });

      // 2. Prefectures & macro regions across snapshots
      var seenAdmin = new Set();
      dynasties.forEach(function (d) {
        var phaseList = d.phases && d.phases.length ? d.phases : [{ until: d.toYear, snap: 's_' + d.key }];
        phaseList.forEach(function (ph, idx) {
          var sy = idx === 0 ? d.fromYear : phaseList[idx - 1].until;
          var midY = Math.round((sy + ph.until - 1) * 0.5);
          var snap = snapshots[ph.snap];
          if (!snap) return;
          var items = (snap.regions || []).concat(snap.prefectures || []);
          items.forEach(function (item) {
            if (!item.title || !item.anchor) return;
            var uid = d.key + ':' + item.title;
            if (seenAdmin.has(uid)) return;
            seenAdmin.add(uid);
            var isPref = (snap.prefectures || []).indexOf(item) !== -1;
            var itemEn = enDict(item.title);
            entries.push({
              kind: isPref ? 'prefecture' : 'region', dynasty: d, year: midY, coord: item.anchor,
              prefTitle: isPref ? item.title : null, titleZh: item.title,
              subZh: item.category && !item.title.endsWith(item.category) ? item.category : '',
              titleEn: itemEn, subEn: '',
              keywords: (item.title + ' ' + itemEn + ' ' + d.title).toLowerCase()
            });
          });
        });
      });

      // 3. Milestones
      dynasties.forEach(function (d) {
        (d.milestones || []).forEach(function (m) {
          var enHead = enMilestoneHeadline(d, m);
          var siteEn = m.site ? enDict(m.site) : '';
          var yrEn = m.year <= 0 ? (-m.year || 1) + ' BCE' : m.year + ' CE';
          entries.push({
            kind: 'event', dynasty: d, year: timeline.clampYearToDynasty(d, m.year),
            milestone: m, coord: m.coord, titleZh: m.headline,
            subZh: (m.year <= 0 ? '前' + -m.year : m.year) + '年' + (m.site ? ' · ' + m.site : ''),
            titleEn: enHead,
            subEn: yrEn + (siteEn ? ' · ' + siteEn : ''),
            keywords: (m.headline + ' ' + (m.site || '') + ' ' + enHead + ' ' + siteEn + ' ' + m.year).toLowerCase()
          });
        });
      });

      // 3b. Curated landmark events
      var seenLm = new Set();
      landmarks.forEach(function (lm) {
        if (!lm.zh) return;
        var uid = lm.year + ':' + lm.zh.slice(0, 16);
        if (seenLm.has(uid)) return;
        seenLm.add(uid);
        var d = dynasties.find(function (dyn) { return dyn.key === lm.dynastyKey; }) ||
          dynasties[timeline.findDynastyIndex(lm.year)] || dynasties[0];
        var yrEn = lm.year <= 0 ? (-lm.year || 1) + ' BCE' : lm.year + ' CE';
        var milestoneObj = {
          year: lm.year, headline: lm.zh, headlineEn: lm.en,
          site: lm.site, siteEn: lm.siteEn, coord: lm.coord
        };
        entries.push({
          kind: 'event', dynasty: d, year: timeline.clampYearToDynasty(d, lm.year),
          milestone: milestoneObj, coord: lm.coord, titleZh: lm.zh,
          subZh: (lm.year <= 0 ? '前' + -lm.year : lm.year) + '年' + (lm.site ? ' · ' + lm.site : ''),
          titleEn: lm.en || lm.zh,
          subEn: yrEn + (lm.siteEn ? ' · ' + lm.siteEn : ''),
          keywords: (lm.zh + ' ' + (lm.site || '') + ' ' + (lm.en || '') + ' ' + (lm.siteEn || '') + ' ' + lm.year + ' 史事 事件 战役 名胜').toLowerCase()
        });
      });

      indexCache = entries;
      return entries;
    }

    function parseChineseNumber(str) {
      if (!str) return null;
      if (/^\d+$/.test(str)) return Number(str);
      if (str === '元') return 1;
      var map = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
      if (str.length === 1) return map[str] || null;
      if (str[0] === '十') return 10 + (map[str.slice(1)] || 0);
      if (str[str.length - 1] === '十') return (map[str[0]] || 0) * 10;
      var parts = str.split('十');
      if (parts.length === 2) return (map[parts[0]] || 0) * 10 + (map[parts[1]] || 0);
      return null;
    }

    function matchEraResults(rawQuery) {
      var trimmed = rawQuery.trim();
      if (!trimmed) return [];
      var hits = [];
      var minYear = timeline.minYear;
      var maxYear = timeline.maxYear;

      var directYrMatch = trimmed.match(/^(?:公元)?(前|-)?\s*(\d{1,4})\s*(?:年|bce|bc|ce|ad)?$/i);
      if (directYrMatch) {
        var isBce = Boolean(directYrMatch[1]) || /bce|bc/i.test(trimmed);
        var yr = Number(directYrMatch[2]) * (isBce ? -1 : 1);
        if (yr === 0) yr = 1;
        if (yr >= minYear && yr <= maxYear) {
          var d = timeline.dynasties[timeline.findDynastyIndex(yr)];
          var eraZh = timeline.formatEraLabel(yr, 'zh');
          var yrZh = timeline.formatYear(yr, 'zh');
          var yrEn = timeline.formatYear(yr, 'en');
          hits.push({
            kind: 'era', dynasty: d, year: yr,
            titleZh: yrZh + ' · ' + eraZh, subZh: d.title,
            titleEn: yrEn + ' (' + eraZh + ')',
            subEn: i18n.dynastyName(d, 'en'),
            score: 135
          });
        }
      }

      var isYuanNian = /[元][年载]$/.test(trimmed);
      var q = trimmed.replace(/[年载]$/, '');
      if (!q) return hits;
      var spans = timeline.CHINESE_ERA_SPANS;
      var numMatch = isYuanNian
        ? [q, q.slice(0, -1), '元']
        : q.match(/^(.*?)([一二三四五六七八九十]+|\d+)$/);
      var prefixQ = (numMatch ? numMatch[1] : q).replace(/[·\s]/g, '');
      var qLower = trimmed.toLowerCase();
      var isLatinQuery = qLower.length >= 3 && /[a-z]/i.test(qLower);
      var yearNum = numMatch ? parseChineseNumber(numMatch[2]) : null;
      var seenMonarchOnly = new Set();
      var seenEraHit = new Set();
      var eraSpans = spans.map(function (sp, idx) {
        return [sp, idx + 1 < spans.length ? spans[idx + 1][0] - 1 : 1948];
      }).concat(timeline.REGIONAL_ERA_TRACKS.flatMap(function (t) {
        return t.spans.map(function (sp, idx) {
          return [sp, idx + 1 < t.spans.length ? t.spans[idx + 1][0] - 1 : t.until];
        });
      }));

      eraSpans.forEach(function (pair) {
        var sp = pair[0];
        var endY = pair[1];
        var startY = sp[0];
        var prefix = sp[1];
        var baseNum = sp[2] === undefined ? 1 : sp[2];
        var monarchZh = sp[3] || '';
        var monarchEn = sp[4] || '';
        if (!prefixQ) return;
        var shortMonarch = monarchZh
          .replace(/^(?:西|东|北|南|南朝|武周)/, '')
          .replace(/^汉高帝$/, '汉高祖');
        var dynPfx = ERA_DYNASTY_PREFIXES.find(function (dp) { return prefix.indexOf(dp) === 0; }) || '';
        var eraOnly = dynPfx ? prefix.slice(dynPfx.length) : prefix;
        var fullCombo = monarchZh ? monarchZh + eraOnly : prefix;
        var shortCombo = shortMonarch ? shortMonarch + eraOnly : prefix;
        var monarchEnLower = (monarchEn || '').toLowerCase();
        var monarchEnExpanded = monarchEnLower.replace(/\bemp\./g, 'emperor');
        var monarchBare = monarchEnExpanded.replace(/^emperor\s+/, '');
        var dForSpan = timeline.dynasties[timeline.findDynastyIndex(startY)] || timeline.dynasties[0];
        var enDynObj = (enLocale.dynasties && enLocale.dynasties[dForSpan.key]) || {};
        var enDynShort = (enDynObj.short || enDynObj.name || dForSpan.key || '').toLowerCase();
        var enDynBase = enDynShort.replace(/^[wens]\.\s*/, '');
        var enSearchTarget = monarchEnLower + ' ' + monarchEnExpanded + ' ' + monarchEnExpanded + ' of ' + enDynShort + ' ' +
          monarchEnExpanded + ' of ' + enDynBase + ' ' + monarchBare + ' of ' + enDynBase;

        function reachesTail(s, tailLen) {
          var at = s.lastIndexOf(prefixQ);
          return at >= 0 && at + prefixQ.length > s.length - tailLen;
        }
        var monarchTitleLen = dynPfx && monarchZh.indexOf(dynPfx) === 0 ? monarchZh.length - dynPfx.length : monarchZh.length;
        var enParts = monarchEnExpanded.split(' of ');
        var enName = enParts[0];
        var enOwnRegime = enParts[1] || '';
        var enRegimeOnly = enName.indexOf(qLower) === -1 && (enOwnRegime + ' | ' + enDynShort + ' | ' + enDynBase).indexOf(qLower) !== -1;
        var matchEra = [prefix, fullCombo, shortCombo].some(function (s) { return reachesTail(s, eraOnly.length); });
        var matchMonarchOnly = !matchEra && yearNum === null && (
          (monarchZh && (reachesTail(monarchZh, monarchTitleLen) || reachesTail(shortMonarch, monarchTitleLen) ||
            (prefixQ === '汉高祖' && prefix === '汉高帝'))) ||
          (isLatinQuery && !enRegimeOnly && enSearchTarget.indexOf(qLower) !== -1)
        );

        if (matchEra || matchMonarchOnly) {
          var monarchDedupKey = monarchZh || monarchEnLower;
          if (matchMonarchOnly) {
            if (seenMonarchOnly.has(monarchDedupKey)) return;
            seenMonarchOnly.add(monarchDedupKey);
          } else if (yearNum === null && monarchZh && (prefixQ === monarchZh || prefixQ === shortMonarch)) {
            if (seenMonarchOnly.has(monarchDedupKey)) return;
            seenMonarchOnly.add(monarchDedupKey);
          }
          var targetNum = yearNum !== null ? yearNum : baseNum;
          var targetY = startY + (targetNum - baseNum);
          if (targetY >= startY && targetY <= endY + 5) {
            var d = timeline.dynasties[timeline.findDynastyIndex(targetY)];
            var label = timeline.formatSpanEraZh(sp, targetNum);
            if (seenEraHit.has(targetY + '|' + label)) return;
            seenEraHit.add(targetY + '|' + label);
            var titleZh = startY >= 1368 && startY < 1912 && monarchZh ? label + ' · ' + monarchZh : label;
            var yrZh = targetY <= 0 ? '公元前' + (-targetY) + '年' : '公元 ' + targetY + ' 年';
            var yrEn = targetY <= 0 ? (-targetY) + ' BCE' : targetY + ' CE';
            var enMonarchPart = monarchEn ? ' · ' + monarchEn : '';
            var isExactOrSuffix = prefix.slice(-prefixQ.length) === prefixQ ||
              fullCombo.slice(-prefixQ.length) === prefixQ ||
              shortCombo.slice(-prefixQ.length) === prefixQ ||
              monarchZh === prefixQ || shortMonarch === prefixQ ||
              (isLatinQuery && (monarchEnLower.indexOf(qLower) === 0 || monarchEnExpanded.indexOf(qLower) === 0));
            hits.push({
              kind: 'era', dynasty: d, year: targetY,
              titleZh: titleZh, subZh: yrZh,
              titleEn: label + enMonarchPart + ' (' + yrEn + ')',
              subEn: i18n.dynastyName(d, 'en'),
              score: isExactOrSuffix ? 120 : 95
            });
          }
        }
      });
      return hits;
    }

    function query(rawQuery, opts) {
      opts = opts || {};
      if (!rawQuery || typeof rawQuery !== 'string') return [];
      var rawTrim = rawQuery.trim();
      var q = rawTrim.toLowerCase();
      if (!q) return [];
      var lang = langOf(opts.lang);
      var isAscii = /[a-z]/i.test(q) && !/[\u4e00-\u9fa5]/.test(q);
      var qFold = isAscii ? fold(q) : '';
      var index = ensureIndex();
      var results = matchEraResults(rawTrim).slice();
      var boostIdx = -1;
      if (opts.dynastyIdx !== undefined && opts.dynastyIdx !== null && Number.isFinite(Number(opts.dynastyIdx))) {
        boostIdx = Math.max(0, Math.min(dynasties.length - 1, Math.round(Number(opts.dynastyIdx))));
      } else if (opts.year !== undefined && opts.year !== null && opts.year !== '') {
        boostIdx = timeline.findDynastyIndex(timeline.clampYear(opts.year));
      }
      var boostKey = boostIdx >= 0 && dynasties[boostIdx] ? dynasties[boostIdx].key : null;

      index.forEach(function (item) {
        var score = 0;
        var tZh = (item.titleZh || '').toLowerCase();
        var tEn = (item.titleEn || '').toLowerCase();
        var mZh = (item.modernZh || '').toLowerCase();
        var mEn = (item.modernEn || '').toLowerCase();
        var tEnFold = isAscii ? fold(tEn) : '';
        var mEnFold = isAscii ? fold(mEn) : '';
        if (tZh === q || tEn === q) score = 100;
        else if (isAscii && qFold.length >= 3 && tEnFold === qFold) score = 98;
        else if (mZh && (mZh === q || mZh.split(/[·/、]/).indexOf(q) !== -1 || mEn === q)) score = 96;
        else if (isAscii && qFold.length >= 3 && mEnFold === qFold) score = 94;
        else if (item.aliases && item.aliases.some(function (a) {
          return a === q || (isAscii && qFold.length >= 3 && fold(a) === qFold);
        })) score = 92;
        else if (tZh.indexOf(q) === 0 || tEn.indexOf(q) === 0 ||
          (isAscii && qFold.length >= 3 && tEnFold.indexOf(qFold) === 0)) score = 80;
        else if (mZh && (mZh.indexOf(q) === 0 || mEn.indexOf(q) === 0 ||
          (isAscii && qFold.length >= 3 && mEnFold.indexOf(qFold) === 0))) score = 78;
        else if (item.keywords.indexOf(q) !== -1 ||
          (isAscii && qFold.length >= 4 && fold(item.keywords).indexOf(qFold) !== -1)) score = 55;

        if (score > 0) {
          if (item.kind === 'person') {
            if (score >= 92) score = 148;
            else if (score >= 80) score = 114;
            else score = 72;
          } else {
            if (boostKey && item.dynasty && item.dynasty.key === boostKey) score += 12;
            if (item.isCapital) score += 2;
          }
          results.push(Object.assign({}, item, { score: score }));
        }
      });

      // Dynamic zero-config fallback for unlisted historical figures
      if (
        !results.some(function (r) { return r.kind === 'person'; }) &&
        !results.some(function (r) {
          return (r.kind === 'city' || r.kind === 'pass' || r.kind === 'gazetteer' || r.kind === 'dynasty') && r.score >= 92;
        }) &&
        /^[\u4e00-\u9fa5]{2,4}$/.test(rawTrim)
      ) {
        var adhoc = resolvePerson(rawTrim, lang);
        if (adhoc) {
          var evs = collectPersonEvents(adhoc, lang);
          if (evs.length >= 2) {
            var d = evs[0].dynasty || dynasties[0];
            results.push({
              kind: 'person', personProfile: adhoc, dynasty: d, year: null,
              titleZh: adhoc.zh,
              subZh: (adhoc.courtesyZh || '') + ' · 共 ' + evs.length + ' 处史事',
              titleEn: adhoc.en, subEn: evs.length + ' events',
              score: 126
            });
          }
        }
      }

      results.sort(function (a, b) { return b.score - a.score; });
      var limit = opts.limit > 0 ? Math.floor(opts.limit) : 12;
      var deduped = [];
      var seenPlaceKey = new Set();
      for (var i = 0; i < results.length; i++) {
        var item = results[i];
        if ((item.kind === 'city' || item.kind === 'prefecture' || item.kind === 'region') && item.coord) {
          var pk = item.kind + ':' + item.titleZh + ':' + Math.round(item.coord[0]) + ',' + Math.round(item.coord[1]);
          if (seenPlaceKey.has(pk)) continue;
          seenPlaceKey.add(pk);
        }
        var out = Object.assign({}, item, {
          lang: lang,
          title: lang === 'en' ? item.titleEn : item.titleZh,
          subtitle: lang === 'en' ? item.subEn : item.subZh
        });
        deduped.push(out);
        if (deduped.length >= limit) break;
      }
      return deduped;
    }

    function indexStats() {
      var idx = ensureIndex();
      var counts = {};
      idx.forEach(function (e) { counts[e.kind] = (counts[e.kind] || 0) + 1; });
      return { total: idx.length, byKind: counts };
    }

    return {
      ensureIndex: ensureIndex,
      getIndex: ensureIndex,
      indexStats: indexStats,
      parseChineseNumber: parseChineseNumber,
      matchEraResults: matchEraResults,
      search: query,
      query: query
    };
  }

  return { createSearch: createSearch };
});
