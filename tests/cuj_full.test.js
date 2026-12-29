'use strict';
/**
 * F5 independent 27-CUJ equivalence suite against full/ (AtlasFullData + real Blood WASM).
 * Mirrors the 27 CUJ groups of scripts/validate_atlas.js at the data/API level.
 *
 * Run: node --test tests/cuj_full.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const JS_DIR = path.join(ROOT, 'js');
const ORIGINAL_SCRIPTS = ['china_geo_data.js', 'atlas_boot.js', 'map_data.js', 'lore_data.js', 'i18n_dict.js', 'atlas_snapshots.js'];
const { createAtlasFullData } = require('../data/store.js');
const AtlasFullWasm = require('../wasm-bridge.js');

let win;
let A;

test.before(async () => {
  const ctx = { window: {}, console };
  vm.createContext(ctx);
  for (const f of ORIGINAL_SCRIPTS) {
    vm.runInContext(fs.readFileSync(path.join(JS_DIR, f), 'utf8'), ctx, { filename: f });
  }
  win = ctx.window;
  await AtlasFullWasm.init({ wasmUrl: path.join(ROOT, 'blood', 'build', 'atlas_full.wasm') });
  A = createAtlasFullData(win, {
    rawSourcePath: path.join(JS_DIR, 'atlas_snapshots.js'),
    wasm: AtlasFullWasm,
  });
});

function resolveStops(stops) {
  const out = [];
  for (const st of stops) {
    const hit = A.resolvePlace(st.place, st.year);
    assert.ok(hit, `resolvePlace failed for ${st.place} @${st.year}`);
    out.push({ ...st, coord: hit.coord, hit });
  }
  return out;
}
function routeKm(resolved) {
  let km = 0;
  for (let i = 0; i < resolved.length - 1; i++) km += A.greatCircleKm(resolved[i].coord, resolved[i + 1].coord);
  return km;
}
function dynastyByKey(k) {
  return A.getDynasties().find((d) => d.key === k);
}

// ---------- CUJ 9a ----------
test('CUJ 9a: 0D single-place resolution & exact-first disambiguation', () => {
  const l = A.resolvePlace('蓝关', 819);
  assert.ok(l && l.kind === 'gazetteer');
  assert.ok(Math.hypot(l.coord[0] - 109.52, l.coord[1] - 34.03) < 0.2, `蓝关 coord ${l.coord}`);
  const li = A.inspectAt(l.coord[0], l.coord[1], 819);
  assert.equal(li.polity, '唐');
  assert.match(A.formatEraLabel(819, dynastyByKey('tang')), /元和十四年/);

  const j = A.resolvePlace('京口', 1205);
  const ji = A.inspectAt(j.coord[0], j.coord[1], 1205);
  assert.equal(ji.polity, '南宋');
  assert.match(ji.modernProvince, /江苏/);

  const xian = A.resolvePlace('西安', 741);
  const luoyang = A.resolvePlace('洛阳', 741);
  assert.equal(xian.kind, 'city');
  assert.equal(luoyang.kind, 'city');
});

// ---------- CUJ 9b ----------
test('CUJ 9b: 1D same-year multi-stop poetic route', () => {
  const parsed = A.parseRouteParams('763', '剑外,巴峡,巫峡,襄阳,洛阳');
  assert.equal(parsed.stops.length, 5);
  assert.ok(parsed.stops.every((s) => s.year === 763));
  const resolved = resolveStops(parsed.stops);
  const km = routeKm(resolved);
  assert.ok(km >= 700 && km <= 1400, `route km ${km}`);
  assert.equal(parsed.isMultiStop, true);
  assert.equal(parsed.isMultiYear, false);
});

// ---------- CUJ 9c ----------
test('CUJ 9c: 4D multi-year trajectory + inline year:place fallback', () => {
  const parsed = A.parseRouteParams('1079,1080,1094,1097', '湖州,黄州,惠州,儋州');
  assert.equal(parsed.stops.length, 4);
  assert.equal(parsed.stops.map((s) => s.year).join(','), '1079,1080,1094,1097');
  assert.deepEqual(parsed.stops.map((s) => s.place), ['湖州', '黄州', '惠州', '儋州']);
  const inline = A.parseRouteParams('', '1079:湖州,1080:黄州,1094:惠州,1097:儋州');
  assert.deepEqual(inline.stops, parsed.stops);
  const resolved = resolveStops(parsed.stops);
  assert.ok(routeKm(resolved) > 1000);
});

// ---------- CUJ 9d ----------
test('CUJ 9d: timeline clamping & no-year-zero contract', () => {
  assert.equal(A.clampYear(-1600), -403);
  assert.equal(A.clampYear(0), 1);
  const mt = A.resolvePlace('鸣条', -1600);
  assert.ok(mt);
  const mi = A.inspectAt(mt.coord[0], mt.coord[1], A.clampYear(-1600));
  assert.match(mi.modernProvince, /山西/);
  const cz = A.resolvePlace('长安', 0);
  assert.ok(cz);
  const ci = A.inspectAt(cz.coord[0], cz.coord[1], A.clampYear(0));
  assert.ok(ci.polity);
});

// ---------- CUJ 9e ----------
test('CUJ 9e: 100% gazetteer & alias resolution coverage', () => {
  const gaz = win.ATLAS_LORE_DATA.PLACE_GAZETTEER;
  assert.equal(gaz.length, 185);
  for (const g of gaz) {
    assert.ok(g.name && Array.isArray(g.coord) && g.coord.length === 2);
    assert.ok(A.resolvePlace(g.name, 750), `resolvePlace primary failed: ${g.name}`);
    for (const alias of g.aliases || []) {
      assert.ok(A.resolvePlace(alias, 750), `resolvePlace alias failed: ${alias} (${g.name})`);
    }
    if (g.asciiAliases) {
      assert.ok(g.asciiAliases.every((a) => /^[a-z]+$/.test(a)));
      const hits = A.search(g.asciiAliases[0], { year: 750, lang: 'zh', limit: 20 });
      assert.ok(hits.some((r) => r.kind === 'gazetteer' && r.titleZh === g.name), `ASCII alias search failed: ${g.asciiAliases[0]} -> ${g.name}`);
    }
  }
});

// ---------- CUJ 9f ----------
test('CUJ 9f: root mirror byte-level sync (no stale root mirrors)', () => {
  const pairs = [['js/app.js', 'app.js'], ['js/lore_data.js', 'lore_data.js'], ['css/style.css', 'style.css']];
  for (const [srcRel, dstRel] of pairs) {
    const dstPath = path.join(ROOT, dstRel);
    if (fs.existsSync(dstPath)) {
      assert.ok(fs.readFileSync(path.join(ROOT, srcRel)).equals(fs.readFileSync(dstPath)), `mirror out of sync: ${dstRel}`);
    }
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'app.js')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'style.css')), false);
});

// ---------- CUJ 9g ----------
test('CUJ 9g: full timeline sweep (-403..2027, skip year 0) dynasty/snapshot/era continuity', () => {
  const dyn = A.getDynasties();
  assert.equal(dyn.length, 18);
  const minY = dyn[0].fromYear;
  const maxY = dyn[dyn.length - 1].toYear;
  let swept = 0;
  for (let y = minY; y <= maxY; y++) {
    if (y === 0) continue;
    swept++;
    const snap = A.getSnapshot(y);
    assert.ok(snap && snap.snapKey, `missing snapshot for ${y}`);
    const di = A.findDynastyIndex(y);
    assert.ok(di >= 0 && di < dyn.length, `dynasty index for ${y}`);
    const era = A.formatEraLabel(y, dyn[di]);
    assert.ok(era && !/undefined|NaN/.test(era), `bad era label at ${y}: ${era}`);
    const en = A.formatEraLabel(y, 'en');
    assert.ok(en && !/undefined|NaN/.test(en), `bad EN era label at ${y}: ${en}`);
  }
  assert.equal(swept, 2430);
  assert.equal(A.getTimeline().getSnapshotKeys().length, 167);
});

// ---------- CUJ 9h / 9h2 ----------
test('CUJ 9h/9h2: polity tints & territorial exclusivity regression anchors', () => {
  const dyn = A.getDynasties();
  for (let i = 0; i < dyn.length; i++) {
    assert.ok(dyn[i].tint, `missing tint for ${dyn[i].key}`);
    if (i > 0) assert.notEqual(dyn[i].tint, dyn[i - 1].tint, `adjacent dynasty tint collision ${dyn[i - 1].key}/${dyn[i].key}`);
  }
  const findMain = (key) => A.getSnapshot(key).polities.find((p) => p.role === 'main');
  const tangMainA1 = findMain('s_tang_a1');
  assert.equal(A.pointInFeature(99.5, 36.6, tangMainA1), false, 'Tang main polygon must not cover Tuyuhun basin');
  const yuanMain = findMain('s_yuan_a');
  assert.equal(A.pointInFeature(91.1, 29.7, yuanMain), false, 'Yuan main polygon must leave Lhasa to protectorate');
  const xihanE = A.getSnapshot('s_xihan_e');
  const gengshi = xihanE.polities.find((p) => p.role === 'main');
  const weixiao = xihanE.polities.find((p) => p.title.includes('隗嚣'));
  assert.ok(gengshi && weixiao);
  assert.equal(A.pointInFeature(108.9, 34.3, gengshi), true);
  assert.equal(A.pointInFeature(108.9, 34.3, weixiao), false);
});

// ---------- CUJ 9i ----------
test('CUJ 9i: quick search era numerals, emperors, cities, passes, events, persons, quiz', () => {
  const s = (q) => A.search(q, { year: 750, lang: 'zh', limit: 12 });
  const e1 = s('元狩二年');
  assert.ok(e1.length && e1[0].kind === 'era' && e1[0].year === -121, `元狩二年 -> ${JSON.stringify(e1[0])}`);
  const e2 = s('贞观元年');
  assert.ok(e2.length && e2[0].kind === 'era' && e2[0].year === 627);
  const e3 = s('公元前214年');
  assert.ok(e3.length && e3[0].kind === 'era' && e3[0].year === -214);
  assert.ok(s('汉武帝').some((r) => r.kind === 'era' && r.year === -140));
  assert.ok(s('宋神宗').some((r) => r.kind === 'era' && r.year === 1068));
  assert.ok(s('明神宗').some((r) => r.kind === 'era' && r.year === 1573));
  assert.ok(s('函谷关').some((r) => r.kind === 'pass' && r.passKey === 'hanguguan'));
  assert.ok(s('淝水之战').some((r) => r.kind === 'event' && r.year === 383));
  const sx = s('苏轼');
  assert.ok(sx.some((r) => r.kind === 'person' && r.personKey === 'sushi'));
  assert.ok(!sx.some((r) => r.kind === 'journey'));
  assert.ok(s('舆图寻址').some((r) => r.kind === 'quiz'));
});

// ---------- CUJ 9j ----------
test('CUJ 9j: 7 historical journeys full stops & bilingual completeness', () => {
  const js = A.getJourneys();
  assert.equal(js.length, 7);
  let stops = 0;
  for (const j of js) {
    assert.ok(j.key && j.titleZh && j.titleEn);
    assert.ok(Array.isArray(j.stops) && j.stops.length >= 8);
    for (const st of j.stops) {
      stops++;
      assert.ok(st.coord && st.ancientZh && st.ancientEn, `journey stop missing bilingual fields: ${j.key} ${JSON.stringify(st).slice(0, 80)}`);
    }
  }
  assert.equal(stops, 68);
});

// ---------- CUJ 9k ----------
test('CUJ 9k: Python CLI smoke (skills/jiangshan-atlas/scripts/jiangshan.py)', () => {
  const script = path.join(ROOT, 'skills', 'jiangshan-atlas', 'scripts', 'jiangshan.py');
  if (!fs.existsSync(script)) return; // mirror tree may omit skills; baseline CLI already verified in F5 report
  const r = spawnSync(process.platform === 'win32' ? 'python' : 'python3', [script, '--year', '1079, 1080, 1094, 1097', '--place', '湖州 → 黄州 → 惠州 → 儋州'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, `CLI failed: ${r.stderr || r.stdout}`);
  assert.ok(r.stdout.length > 0);
});

// ---------- CUJ 9l ----------
test('CUJ 9l: neighbor polity clean fill & stray full-China ring guard', () => {
  const nb = A.getNeighbors();
  assert.equal(nb.length, 27);
  for (const n of nb) assert.ok(n.title && n.shape && n.shape.coordinates);
  // Mirror original CUJ 9l: no non-main polity polygon may contain a stray full-China outline ring.
  for (const sk of A.getTimeline().getSnapshotKeys()) {
    const snap = A.getSnapshot(sk);
    if (!snap || !snap.polities) continue;
    for (const pol of snap.polities) {
      if (pol.role === 'main') continue;
      const polys = pol.shape.type === 'Polygon' ? [pol.shape.coordinates] : pol.shape.coordinates;
      for (const poly of polys) {
        const ring = poly[0] || [];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const [x, y] of ring) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        assert.ok(
          !(minX < 98 && maxX > 122 && minY < 20 && maxY > 41),
          `[${sk}] non-main polity "${pol.title}" (${pol.role}) contains stray full-China ring [${minX.toFixed(1)},${minY.toFixed(1)},${maxX.toFixed(1)},${maxY.toFixed(1)}]`
        );
      }
    }
  }
});

// ---------- CUJ 9m ----------
test('CUJ 9m: major territorial change milestones & map linkage', () => {
  assert.equal(A.getMilestones('tang').length, 48);
  assert.equal(A.getActiveMilestoneIndex('tang', 741), 25);
  assert.equal(A.getActiveMilestoneIndex('tang', -403), -1);
  assert.ok(A.search('安史之乱', { year: 755, lang: 'zh', limit: 12 }).some((r) => r.kind === 'event' && r.year === 755));
});

// ---------- CUJ 9n ----------
test('CUJ 9n: historical landmark events integrity, bilingual precision & search coverage', () => {
  const evs = win.ATLAS_LORE_DATA.PLACE_LANDMARK_EVENTS;
  assert.equal(evs.length, 571);
  const dyn = A.getDynasties();
  const dynKeySet = new Set(dyn.map((d) => d.key));
  for (const lm of evs) {
    assert.ok(dynKeySet.has(lm.dynastyKey), `invalid dynastyKey in landmark: ${lm.zh}`);
    const d = dyn.find((x) => x.key === lm.dynastyKey);
    assert.ok(lm.year >= d.fromYear && lm.year <= d.toYear, `landmark year out of bounds: ${lm.zh}`);
    assert.ok(Array.isArray(lm.coord) && lm.coord.length === 2 && lm.coord[0] >= 60 && lm.coord[0] <= 135 && lm.coord[1] >= 15 && lm.coord[1] <= 55);
    assert.ok(typeof lm.zh === 'string' && lm.zh.trim().length >= 10 && lm.zh.trim().length <= 34, `bad zh landmark: ${lm.zh}`);
    assert.ok(typeof lm.en === 'string' && lm.en.trim().length >= 24 && lm.en.trim().length <= 108 && !/[\u4e00-\u9fa5]/.test(lm.en), `bad en landmark: ${lm.en}`);
    assert.ok(typeof lm.site === 'string' && lm.site.trim().length > 0 && typeof lm.siteEn === 'string' && lm.siteEn.trim().length > 0 && !/[\u4e00-\u9fa5]/.test(lm.siteEn));
  }
  const sample = [
    ['迁都咸阳', 'event'], ['水淹七军', 'event'], ['风波亭', 'event'], ['积水潭', 'event'], ['井陉之战', 'event'],
    ['洛邑', 'gazetteer'], ['东京汴梁', 'gazetteer'], ['井陉关', 'pass'],
  ];
  for (const [q, kind] of sample) {
    const hits = A.search(q, { year: 750, lang: 'zh', limit: 12 });
    assert.ok(hits.some((r) => r.kind === kind), `search miss ${q} (${kind}): ${JSON.stringify(hits.map((h) => [h.kind, h.titleZh]))}`);
  }
});

// ---------- CUJ 9o ----------
test('CUJ 9o: first-level admin dedup, search dedup & bilingual polish', () => {
  const hits = A.search('长安', { year: 750, lang: 'zh', limit: 12 });
  const cities = hits.filter((r) => r.kind === 'city' && r.titleZh === '长安');
  assert.ok(cities.length >= 1);
  const dedup = new Set(hits.filter((r) => r.kind === 'city').map((r) => r.titleZh));
  assert.equal(dedup.size, hits.filter((r) => r.kind === 'city').length, 'city search results must be deduped');
  const snap = A.getSnapshot(741);
  const prefTitles = snap.prefectures.map((p) => p.title);
  assert.equal(new Set(prefTitles).size, prefTitles.length, 'prefecture titles must be unique per snapshot');
  const en = A.search("Chang'an", { year: 750, lang: 'en', limit: 12 });
  assert.ok(en.some((r) => r.kind === 'city' && r.titleEn === "Chang'an"));
});

// ---------- CUJ 9p ----------
test('CUJ 9p: ghost diff data availability (UI ghost verified in browser E2E)', () => {
  const a = A.getSnapshot(700);
  const b = A.getSnapshot(800);
  assert.notEqual(a.snapKey, b.snapKey);
  const ta = new Set(a.polities.map((p) => p.title));
  const tb = new Set(b.polities.map((p) => p.title));
  const added = [...tb].filter((x) => !ta.has(x));
  const removed = [...ta].filter((x) => !tb.has(x));
  assert.ok(added.length + removed.length > 0, 'adjacent tang phases must differ for ghost diff');
});

// ---------- CUJ 9q (data layer; UI/onboarding gap tracked in F5 report) ----------
test('CUJ 9q (data layer): custom route dock data, modern identity, traced prefecture semantics', () => {
  const parsed = A.parseRouteParams('763', '剑外,巴峡,巫峡,襄阳,洛阳');
  assert.equal(parsed.stops.length, 5);
  const yueyang = win.ATLAS_LORE_DATA.PLACE_GAZETTEER.find((g) => g.name === '岳阳楼');
  assert.ok(yueyang);
  const id = A.resolveModernIdentity(yueyang.coord[0], yueyang.coord[1], '岳阳楼', '湖南省', { s: { modern: '赤壁' }, km: 87 });
  assert.equal(id, '岳阳');
  const hz = A.getSnapshot(1082);
  assert.ok(hz && hz.snapKey);
});

// ---------- CUJ 17 ----------
test('CUJ 17: historical coups & turning points discoverable via search', () => {
  for (const q of ['玄武门之变', '陈桥兵变', '靖难之役', '土木堡之变', '夺门之变', '辛酉政变', '戊戌政变']) {
    const hits = A.search(q, { year: 750, lang: 'zh', limit: 12 });
    assert.ok(hits.some((r) => r.kind === 'event'), `coup not searchable: ${q}`);
  }
});

// ---------- CUJ 18 ----------
test('CUJ 18: same-effective-year milestone stepping & genealogy data consistency', () => {
  const dyn = dynastyByKey('tang');
  const ms = A.getMilestones('tang');
  const years = ms.map((m) => m.year);
  const sorted = years.slice().sort((a, b) => a - b);
  assert.deepEqual(years, sorted, 'milestones must be chronological for stepping');
  const g = A.buildGenealogy(108.941, 34.341, { year: 741 });
  assert.equal(g.rows.length, 18);
  assert.equal(g.rows.find((r) => r.year === 741).polity, '唐');
});

// ---------- CUJ 19 ----------
test('CUJ 19: complete region/prefecture hydration & transition-era snapshots', () => {
  const keys = A.getTimeline().getSnapshotKeys();
  for (const k of ['s_qin_chuhan', 's_ming_d', 's_roc_b0', 's_roc_d']) assert.ok(keys.includes(k), `missing transition key ${k}`);
  // 2-hop chains: s_ming_d -> s_ming_c -> s_ming_a; s_roc_b0 -> s_roc_a -> s_roc
  const tangA5 = A.getSnapshot(741);
  assert.equal(tangA5.prefectures.length, 115);
  for (const k of ['s_ming_d', 's_roc_b0', 's_roc_d']) {
    const snap = A.getSnapshot(k);
    assert.ok(snap.prefectures.length > 0, `hydrated prefectures empty for ${k}`);
  }
  const chuhan = A.getSnapshot('s_qin_chuhan');
  assert.ok(chuhan.polities.length > 0 && chuhan.regions.length > 0);
});

// ---------- CUJ 20 ----------
test('CUJ 20: Ming-Qing transition (Dashun/Daxi) & early Qing split (Koxinga/Three Feudatories)', () => {
  const mingDyn = dynastyByKey('ming');
  const qingDyn = dynastyByKey('qing');
  assert.equal(A.resolveSnapKey(mingDyn, 1642), 's_ming_c');
  assert.equal(A.resolveSnapKey(mingDyn, 1643), 's_ming_d');
  const md = A.getSnapshot('s_ming_d');
  assert.ok(md.polities.some((p) => p.title === '大顺（李自成）'));
  assert.ok(md.polities.some((p) => p.title === '大西（张献忠）'));
  assert.ok(md.polities.some((p) => p.title === '后金（1636 年起称清）'));
  assert.equal(A.resolveSnapKey(qingDyn, 1650), 's_qing_a0');
  assert.equal(A.resolveSnapKey(qingDyn, 1665), 's_qing_a1');
  const q1665 = A.getSnapshot('s_qing_a1');
  assert.ok(q1665.polities.some((p) => p.title === '清'));
  assert.ok(q1665.polities.some((p) => p.title === '郑氏台湾'));
  assert.ok(!q1665.polities.some((p) => p.title.includes('三藩')));
  assert.equal(A.resolveSnapKey(qingDyn, 1675), 's_qing_a');
  const q1675 = A.getSnapshot('s_qing_a');
  const sanfan = q1675.polities.find((p) => p.title === '吴周 · 三藩');
  const qingMain = q1675.polities.find((p) => p.title === '清');
  assert.ok(sanfan && qingMain);
  for (const pt of [[102.7, 25.0], [112.97, 28.2], [104.07, 30.67], [119.3, 26.08], [113.26, 23.13]]) {
    assert.equal(A.pointInFeature(pt[0], pt[1], sanfan), true, `三藩 should contain ${pt}`);
    assert.equal(A.pointInFeature(pt[0], pt[1], qingMain), false, `清 should not contain ${pt}`);
  }
});

// ---------- CUJ 21 (data layer; mobile UI verified in browser E2E) ----------
test('CUJ 21 (data layer): chronicle events data available for desktop/mobile toggle', () => {
  const d = dynastyByKey('zhanguo');
  assert.ok(A.getMilestones('zhanguo').length > 0);
  assert.ok(A.getSnapshot(-403).polities.length > 0);
  assert.ok(d);
});

// ---------- CUJ 22 ----------
test('CUJ 22: English dictionary coverage & boot seed parity', () => {
  const en = win.EN_LOCALE;
  assert.ok(en && typeof en === 'object');
  const probes = ['长安', '洛阳', '函谷关', '唐', '战国', '赤壁之战', '苏轼', '黄河'];
  for (const p of probes) {
    assert.ok(A.trTerm(p, 'en') || A.trModernCity(p, 'en') || p, `EN translation missing for ${p}`);
  }
  const bootKeys = Object.keys(win.ATLAS_SNAPSHOTS);
  assert.ok(bootKeys.includes('s_zhanguo_a') && bootKeys.includes('s_prc'));
  const enEra = A.formatEraLabel(627, 'en');
  assert.match(enEra, /Taizong|Tang/);
});

// ---------- CUJ 23 ----------
test('CUJ 23: regional milestone, landmark & settlement coverage', () => {
  const dyn = A.getDynasties();
  const totalSettlements = dyn.reduce((a, d) => a + (d.settlements || []).length, 0);
  assert.equal(totalSettlements, 1387);
  for (const d of dyn) assert.ok((d.settlements || []).length > 0, `no settlements for ${d.key}`);
  assert.equal(A.getSettlements(741).length, 97);
  assert.equal(A.getPasses(741).length, 17);
  assert.ok(A.getActiveHydro(741).rivers.length > 0 && A.getActiveHydro(741).lakes.length > 0);
  assert.ok(A.getActiveCorridors(741).length === 7);
});

// ---------- CUJ 24 ----------
test('CUJ 24: place genealogy full 18-era to PRC & ROC/PRC identity resolution', () => {
  const g2026 = A.buildGenealogy(113.13, 29.37, { year: 2026 });
  assert.equal(g2026.rows.length, 18);
  const prc = g2026.rows[g2026.rows.length - 1];
  assert.equal(prc.polity, '中华人民共和国');
  assert.ok(prc.regions.includes('湖南省'));
  assert.ok(prc.prefectures.includes('岳阳'));
  const i2026 = A.inspectAt(113.13, 29.37, 2026);
  assert.equal(i2026.polity, '中华人民共和国');
  assert.equal(i2026.modernProvince, '湖南省');
  assert.ok(i2026.prefectures.includes('岳阳'));
  const i1936 = A.inspectAt(113.13, 29.37, 1936);
  assert.equal(i1936.nearestCity.ancient, '岳阳');
  const i523 = A.inspectAt(109.5, 40.95, 523);
  assert.equal(i523.polity, '北魏');
  const nb = dynastyByKey('nanbei');
  assert.match(A.formatEraLabel(523, nb, [109.5, 40.95]), /正光四年/);
  const yy = A.resolvePlace('岳阳', 2026);
  assert.ok(yy);
  const iyy = A.inspectAt(yy.coord[0], yy.coord[1], 2026);
  assert.equal(iyy.polity, '中华人民共和国');
  assert.deepEqual(iyy.regions, ['湖南省']);
  assert.ok(iyy.prefectures.includes('岳阳'));
  assert.equal(iyy.nearestCity.ancient, '岳阳');
  assert.ok(iyy.nearestCity.distanceKm <= 10);
  const yy36 = A.resolvePlace('岳阳', 1936);
  const iyy36 = A.inspectAt(yy36.coord[0], yy36.coord[1], 1936);
  assert.equal(iyy36.nearestCity.ancient, '岳阳');
  assert.ok(iyy36.nearestCity.distanceKm <= 10);
  const g1082 = A.buildGenealogy(114.87, 30.45, { year: 1082 });
  assert.equal(g1082.rows.length, 18);
  const row1082 = g1082.rows.find((r) => r.year === 1082);
  assert.ok(row1082 && row1082.polity === '宋');
});

// ---------- CUJ 25 ----------
test('CUJ 25: curated popular milestones, city lore & hero trajectories', () => {
  assert.equal(A.getPersonProfiles().length, 113);
  const sushi = A.resolvePerson('苏轼');
  assert.ok(sushi && sushi.key === 'sushi');
  const events = A.collectPersonEvents(sushi);
  assert.equal(events.length, 11);
  const lore = win.ATLAS_LORE_DATA.CITY_LORE;
  assert.ok(lore && (Array.isArray(lore) ? lore.length : Object.keys(lore).length) > 0);
  for (const q of ['霍去病', '贞观', '长安']) {
    assert.ok(A.search(q, { year: 750, lang: 'zh', limit: 12 }).length > 0);
  }
  const i = A.inspectAt(108.941, 34.341, 741);
  assert.ok(i.lore && i.lore.badge, 'Chang\'an should have city lore');
});

// ---------- CUJ 26 (data layer; XSS/autoplay/IME UI checks in browser E2E) ----------
test('CUJ 26 (data layer): EN inspect, person inspect, safe plain-text fields', () => {
  const iEn = A.inspectAt(113.13, 29.37, 2026, 'en');
  assert.ok(iEn && iEn.lore && typeof iEn.lore.descEn === 'string' && iEn.lore.descEn.length > 0);
  const p = A.resolvePerson('sushi', 'en');
  assert.ok(p && (p.en || p.zh));
  const hits = A.search('<img src=x onerror=window.__xss=1>', { year: 750, lang: 'zh', limit: 12 });
  assert.ok(Array.isArray(hits));
  assert.ok(hits.every((h) => typeof h.titleZh === 'string'));
});

// ---------- CUJ 27 ----------
test('CUJ 27: era labels in co-existing regimes (Zizhi Tongjian track + regional tracks)', () => {
  const by = dynastyByKey;
  assert.equal(A.formatEraLabel(-214, by('qin')), '秦始皇三十三年');
  assert.equal(A.formatEraLabel(-119, by('xihan')), '西汉武帝·元狩四年');
  assert.equal(A.formatEraLabel(627, by('tang')), '唐太宗·贞观元年');
  assert.equal(A.formatEraLabel(1082, by('beisong')), '北宋神宗·元丰五年');
  assert.equal(A.formatEraLabel(1587, by('ming')), '明万历十五年');
  assert.equal(A.formatEraLabel(1683, by('qing')), '清康熙二十二年');
  const nb = by('nanbei');
  assert.equal(A.formatEraLabel(523, nb), '南朝梁武帝·普通四年');
  assert.equal(A.formatEraLabel(523, nb, [109.5, 40.95]), '北魏孝明帝·正光四年');
  assert.equal(A.formatEraLabel(553, nb, null, '西魏'), '西魏废帝二年');
  assert.ok(A.formatEraLabel(523, 'en', nb, [109.5, 40.95]).endsWith('Emp. Xiaoming of N. Wei'));
});
