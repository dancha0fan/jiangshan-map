/* F3 bilingual helpers (full/data/i18n.js). Read-only over original data. */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.AtlasFullDataParts = root.AtlasFullDataParts || {};
    root.AtlasFullDataParts.i18n = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var ZH_STRINGS = {
    title: '江山时序 · 中国历史地图（前403年—今）',
    brand_seal: '江山时序',
    brand_sub: '中国历史地图 · 战国 → 今',
    btn_layers: '图层',
    layer_grp_hist: '历史舆图要素',
    layer_grp_mod: '山川与现代参照',
    toggle_terrain: '山川水系',
    toggle_modern: '现代省界',
    toggle_modern_labels: '现代省名',
    toggle_realms: '历史疆域',
    toggle_cities: '古地名',
    toggle_routes: '关河丝路',
    toggle_events: '重大事件',
    btn_reset: '复位视图',
    hint: '滚轮缩放 · 拖拽平移 · 点击古城或双击点地溯源 · ← → 跳转大事（Shift+← → ±10年） · 空格播放',
    capital_k: '都城',
    events_h: '重大事件',
    caveat: '历史疆界为示意性近似，并非精确测绘。',
    year_unit: '年',
    trace_kicker: '点地溯源 · 古今政区沿革',
    belongs_to: '属 ',
    at_here: '即此地',
    near_city: '邻近古城：',
    outside_modern: '现代省界外 / 海域',
    beyond_recorded: '（域外 / 未设郡县）',
    trace_click_hint: '点击任一朝代可切换地图',
    tick_now: '今',
    trace_hint: '点击地图任意位置，查看该地自前403年至今的历代政区沿革；点击任一朝代行可跳转至该年。',
    leg_neighbor: '同期周边政权',
    leg_wall: '长城',
    leg_canal: '大运河',
    leg_road: '陆上丝路 / 古道',
    leg_sea: '海上丝路 / 郑和航线',
    quiz_score: '得分',
    quiz_see_result: '查看成绩',
    verdict_100: '正中靶心！',
    verdict_80: '非常接近！',
    verdict_55: '方位基本正确。',
    verdict_25: '稍有点远。',
    verdict_0: '偏离较远。',
    title_850: '太史令 · 舆图大家',
    title_650: '职方郎中 · 熟稔疆理',
    title_400: '州郡从事 · 略通古今',
    title_0: '江湖行客 · 不妨多逛逛时间轴',
    quiz_again_msg: '可再战一局，或关闭回到自由浏览。',
    quiz_again: '再来一局',
    click_for_detail: '点击查看详情',
    tag_neighbor: '（同期周边政权）',
    tag_prot: '（都护府 / 羁縻）',
    tag_hist: '（历史疆域）',
    now_prov: '今：',
    play_title: '自动播放 / 暂停（空格）'
  };

  function createI18n(opts) {
    opts = opts || {};
    var enLocale = opts.enLocale || { strings: {}, dynasties: {}, milestones: {}, corridors: {}, dict: {} };
    var dynasties = opts.dynasties || [];
    var defaultLang = opts.lang === 'en' ? 'en' : 'zh';

    function normLang(lang) {
      return lang === 'en' ? 'en' : lang === 'zh' ? 'zh' : defaultLang;
    }
    function enDict(text) {
      if (!text) return '';
      if (text === '中华人民共和国') return "People's Republic of China";
      var dict = enLocale && enLocale.dict;
      if (!dict) return text;
      if (dict[text]) return dict[text];
      var provMatch = String(text).match(
        /^(黑龙江|内蒙古|新疆|广西|宁夏|西藏|北京|天津|上海|重庆|河北|山西|辽宁|吉林|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|台湾)(.+)$/
      );
      if (provMatch && dict[provMatch[1]] && dict[provMatch[2]]) {
        return dict[provMatch[2]] + ', ' + dict[provMatch[1]];
      }
      return text;
    }
    function enModernCity(text) {
      var res = enDict(text);
      return typeof res === 'string' ? res.replace(/\b([A-Z][a-z]+)\s+Zhou\b/g, '$1zhou') : res;
    }
    function t(key, lang, fallback) {
      var l = normLang(lang);
      if (l === 'en' && enLocale.strings && enLocale.strings[key] !== undefined) {
        return enLocale.strings[key];
      }
      if (fallback !== undefined && fallback !== null) return fallback;
      if (ZH_STRINGS[key] !== undefined) return ZH_STRINGS[key];
      return key;
    }
    function trTerm(text, lang) {
      if (!text) return text;
      return normLang(lang) === 'en' ? enDict(text) : text;
    }
    function trModernCity(text, lang) {
      var res = trTerm(text, lang);
      return typeof res === 'string' ? res.replace(/\b([A-Z][a-z]+)\s+Zhou\b/g, '$1zhou') : res;
    }
    function dynastyEn(d) {
      if (!d) return null;
      return (enLocale.dynasties && enLocale.dynasties[d.key]) || null;
    }
    function dynastyName(d, lang) {
      if (!d) return '';
      var en = dynastyEn(d);
      return normLang(lang) === 'en' && en ? en.name || d.title : d.title;
    }
    function dynastyBadge(d, lang) {
      if (!d) return normLang(lang) === 'en' ? 'All Eras' : '历代';
      var en = dynastyEn(d);
      return normLang(lang) === 'en' && en ? en.short || d.badge || d.title : d.badge || d.title;
    }
    function dynastySeat(d, lang) {
      if (!d) return '';
      var en = dynastyEn(d);
      return normLang(lang) === 'en' && en ? en.capital || d.seat : d.seat;
    }
    function dynastySummary(d, lang) {
      if (!d) return '';
      var en = dynastyEn(d);
      return normLang(lang) === 'en' && en ? en.desc || d.summary : d.summary;
    }
    function localizeDynasty(d, lang) {
      if (!d) return null;
      return {
        key: d.key,
        title: dynastyName(d, lang),
        name: dynastyName(d, lang),
        badge: dynastyBadge(d, lang),
        short: dynastyBadge(d, lang),
        seat: dynastySeat(d, lang),
        capital: dynastySeat(d, lang),
        summary: dynastySummary(d, lang),
        desc: dynastySummary(d, lang),
        fromYear: d.fromYear,
        toYear: d.toYear,
        focusYear: d.focusYear,
        tint: d.tint,
        raw: d
      };
    }
    function trDynasty(d, lang) {
      return dynastyName(d, lang);
    }
    function dynastyForMilestone(d, m) {
      if (d) return d;
      if (!m) return null;
      if (m.dynasty) return m.dynasty;
      if (m.dynastyKey) {
        var byKey = dynasties.find(function (item) { return item.key === m.dynastyKey; });
        if (byKey) return byKey;
      }
      for (var j = 0; j < dynasties.length; j++) {
        var list = dynasties[j].milestones || [];
        for (var k = 0; k < list.length; k++) {
          if (list[k] === m || (list[k].year === m.year && list[k].headline === m.headline)) {
            return dynasties[j];
          }
        }
      }
      if (m.year !== undefined && m.year !== null) {
        for (var i = dynasties.length - 1; i >= 0; i--) {
          if (m.year >= dynasties[i].fromYear) return dynasties[i];
        }
      }
      return null;
    }
    function enMilestoneHeadline(d, m) {
      if (!m) return '';
      if (m.headlineEn) return m.headlineEn;
      d = dynastyForMilestone(d, m);
      var key = d ? d.key + ':' + m.year : null;
      var hit = key && enLocale.milestones && enLocale.milestones[key];
      if (hit) return Array.isArray(hit) ? hit[0] : hit;
      return m.headline || '';
    }
    function milestoneHeadline(d, m, lang) {
      if (!m) return '';
      return normLang(lang) === 'en' ? enMilestoneHeadline(d, m) : m.headline || '';
    }
    function milestoneSite(d, m, lang) {
      if (!m || !m.site) return '';
      d = dynastyForMilestone(d, m);
      if (normLang(lang) === 'en') {
        if (m.siteEn) return m.siteEn;
        var key = d ? d.key + ':' + m.year : null;
        var hit = key && enLocale.milestones && enLocale.milestones[key];
        if (Array.isArray(hit) && hit[1]) return hit[1];
      }
      return d && (d.key === 'roc' || d.key === 'prc')
        ? trModernCity(m.site, lang)
        : trTerm(m.site, lang);
    }
    function trMilestone(m, lang, d) {
      return milestoneHeadline(d || null, m, lang);
    }
    function corridorEn(c) {
      return c && enLocale.corridors && enLocale.corridors[c.key];
    }
    function corridorTitle(c, lang) {
      if (!c) return '';
      if (normLang(lang) === 'en') {
        var hit = corridorEn(c);
        if (hit) return (Array.isArray(hit) ? hit[0] : hit.name) || c.title;
      }
      return c.title;
    }
    function corridorSummary(c, lang) {
      if (!c) return '';
      if (normLang(lang) === 'en') {
        var hit = corridorEn(c);
        if (hit) return (Array.isArray(hit) ? hit[1] : hit.note) || '';
      }
      return c.summary || '';
    }
    function trCorridor(c, lang) {
      return corridorTitle(c, lang);
    }
    function formatYear(y, lang, compact) {
      var n = Math.round(Number(y) || 0);
      if (normLang(lang) === 'en') {
        if (n <= 0) return (-n || 1) + ' BCE';
        return compact ? String(n) : n + ' CE';
      }
      if (n <= 0) return (compact ? '前' : '公元前') + (-n || 1) + (compact ? '' : '年');
      return compact ? String(n) : '公元 ' + n + ' 年';
    }
    function formatSpan(d, lang) {
      if (!d) return '';
      return formatYear(d.fromYear, lang, true) + ' — ' + formatYear(d.toYear, lang, true);
    }
    function toChineseEraNum(n) {
      if (n <= 1) return '元';
      var digits = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
      if (n <= 10) return digits[n];
      if (n < 20) return '十' + digits[n - 10];
      var tens = Math.floor(n / 10);
      var rem = n % 10;
      return digits[tens] + '十' + (rem ? digits[rem] : '');
    }
    function resolveDynastyByName(keyOrObj) {
      if (!keyOrObj) return null;
      if (typeof keyOrObj === 'object') return keyOrObj;
      return dynasties.find(function (d) { return d.key === keyOrObj || d.title === keyOrObj; }) || null;
    }

    return {
      ZH_STRINGS: ZH_STRINGS,
      enDict: enDict,
      enModernCity: enModernCity,
      t: t,
      trTerm: trTerm,
      trModernCity: trModernCity,
      dynastyName: dynastyName,
      dynastyBadge: dynastyBadge,
      dynastySeat: dynastySeat,
      dynastySummary: dynastySummary,
      localizeDynasty: localizeDynasty,
      trDynasty: trDynasty,
      enMilestoneHeadline: enMilestoneHeadline,
      milestoneHeadline: milestoneHeadline,
      milestoneSite: milestoneSite,
      trMilestone: trMilestone,
      corridorTitle: corridorTitle,
      corridorSummary: corridorSummary,
      trCorridor: trCorridor,
      formatYear: formatYear,
      formatSpan: formatSpan,
      toChineseEraNum: toChineseEraNum,
      resolveDynastyByName: resolveDynastyByName
    };
  }

  return { createI18n: createI18n, ZH_STRINGS: ZH_STRINGS };
});
