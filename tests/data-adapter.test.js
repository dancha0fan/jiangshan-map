'use strict';
/**
 * F3 full data layer tests (full/data/*).
 * Node: node --test tests/data-adapter.test.js
 * Read-only against original js/*.js; no historical data copied.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const JS_DIR = path.join(ROOT, 'js');
const ORIGINAL_SCRIPTS = [
  'china_geo_data.js',
  'atlas_boot.js',
  'map_data.js',
  'lore_data.js',
  'i18n_dict.js',
  'atlas_snapshots.js'
];
const storeModule = require('../data/store.js');
const { createAtlasFullData, createBrowserAtlasFullData } = storeModule;

function makeOriginalWindow() {
  const ctx = { window: {}, console };
  vm.createContext(ctx);
  for (const f of ORIGINAL_SCRIPTS) {
    vm.runInContext(fs.readFileSync(path.join(JS_DIR, f), 'utf8'), ctx, { filename: f });
  }
  return ctx.window;
}

function makeData(win, extra) {
  return createAtlasFullData(win, Object.assign({ rawSourcePath: path.join(JS_DIR, 'atlas_snapshots.js') }, extra || {}));
}

function repoFileForUrl(u) {
  const p = decodeURIComponent(u.pathname);
  if (p.startsWith('/js/')) return path.join(ROOT, p.slice(1));
  if (p.startsWith('/full/')) return path.join(ROOT, p.slice(6));
  if (p.startsWith('/data/')) return path.join(ROOT, p.slice(1));
  throw new Error('unexpected URL ' + u.href);
}

function makeBrowserHarness(opts) {
  const requests = { scripts: [], fetches: [] };
  const pageUrl = opts.pageUrl;
  let ctx = null;
  const win2 = {
    location: { href: pageUrl },
    document: {
      currentScript: opts.scriptUrl ? { src: opts.scriptUrl } : null,
      createElement: () => ({ src: '', async: false, onload: null, onerror: null }),
      head: {
        appendChild(s) {
          requests.scripts.push(s.src);
          setTimeout(() => {
            try {
              const file = repoFileForUrl(new URL(s.src, pageUrl));
              vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: s.src });
              if (s.onload) s.onload();
            } catch (e) {
              if (s.onerror) s.onerror(e);
            }
          }, 0);
        }
      }
    },
    fetch(url) {
      requests.fetches.push(String(url));
      return Promise.resolve().then(() => {
        const file = repoFileForUrl(new URL(url, pageUrl));
        return { ok: true, text: () => Promise.resolve(fs.readFileSync(file, 'utf8')) };
      });
    },
    console,
    setTimeout,
    clearTimeout,
    URL,
    Promise
  };
  const sandbox = {
    window: win2,
    document: win2.document,
    console,
    setTimeout,
    clearTimeout,
    URL,
    Promise,
    fetch: win2.fetch
  };
  ctx = vm.createContext(sandbox);
  return { api: createBrowserAtlasFullData(win2), win: win2, requests, ctx };
}

const win = makeOriginalWindow();
const A = makeData(win);

test('source metadata, license and original data files remain untouched', () => {
  assert.match(A.source.license, /GPL-3\.0/);
  assert.match(A.source.license, /DeanChensj/);
  assert.match(A.source.dataTerms, /CHGIS V6/);
  assert.match(A.source.dataTerms, /non-commercial/i);
  assert.deepEqual(A.source.scripts, ORIGINAL_SCRIPTS.map((f) => '../js/' + f));
  assert.equal(A.source.decodeBackend, 'original-js');
  assert.match(A.source.decodeError, /AtlasFullWasm not loaded/);
  assert.equal(A.source.pipBackend, 'original-js');
  // No generated/cached copy of historical data under full/.
  const fullDataFiles = fs.readdirSync(path.join(ROOT, 'data')).sort();
  assert.deepEqual(fullDataFiles, ['genealogy.js', 'i18n.js', 'search.js', 'store.js', 'timeline.js']);
});

test('safe snapshot builder matches original lazy snapshots without evaluating source', () => {
  const source = fs.readFileSync(path.join(JS_DIR, 'atlas_snapshots.js'), 'utf8');
  const rawData = storeModule.extractRawSnapshotData(source);
  const target = {};
  const built = storeModule.buildSnapshotsFromRawData(rawData, target);
  assert.equal(target.ATLAS_FULL_SNAPSHOTS_LOADED, true);
  assert.equal(Object.keys(built).length, 167);
  assert.equal(built.s_tang_a5.prefRef, 's_tang_a');
  assert.equal(built.s_tang_a5.prefectures, undefined);
  assert.equal(built.s_tang_a5.polities.length, 27);
  assert.equal(built.s_prc.regions, undefined);
  assert.equal(built.neighbors.length, 27);
  // Raw D.f stays pristine for WASM shape registration.
  assert.ok(Array.isArray(rawData.f[0].shape._p) || Array.isArray(rawData.f[0].shape._m));

  // Compare with the original script evaluated in an isolated VM context.
  const origCtx = { window: {}, console };
  vm.createContext(origCtx);
  vm.runInContext(source, origCtx, { filename: 'atlas_snapshots.js' });
  const orig = origCtx.window.ATLAS_SNAPSHOTS;
  assert.equal(Object.keys(orig).length, Object.keys(built).length);
  for (const key of ['neighbors', 's_zhanguo_a', 's_tang_a5', 's_ming_a']) {
    const a = built[key];
    const b = orig[key];
    if (Array.isArray(a)) {
      assert.equal(a.length, b.length);
      assert.deepEqual(JSON.parse(JSON.stringify(a[0].shape.coordinates)), JSON.parse(JSON.stringify(b[0].shape.coordinates)));
    } else {
      for (const bucket of ['polities', 'prefectures', 'regions']) {
        if (!Array.isArray(a[bucket]) && !Array.isArray(b[bucket])) continue;
        assert.equal((a[bucket] || []).length, (b[bucket] || []).length);
        for (let i = 0; i < Math.min((a[bucket] || []).length, 8); i++) {
          assert.equal(a[bucket][i].shape.type, b[bucket][i].shape.type);
          assert.deepEqual(
            JSON.parse(JSON.stringify(a[bucket][i].shape.coordinates)),
            JSON.parse(JSON.stringify(b[bucket][i].shape.coordinates))
          );
        }
      }
    }
  }
  const tangBuilt = built.s_tang_a5.polities.find((p) => p.title === '唐');
  const tangOrig = orig.s_tang_a5.polities.find((p) => p.title === '唐');
  assert.deepEqual(JSON.parse(JSON.stringify(tangBuilt.shape.coordinates)), JSON.parse(JSON.stringify(tangOrig.shape.coordinates)));
  assert.equal(tangBuilt.shape.coordinates, tangBuilt.shape.coordinates, 'lazy coordinates cached');
});

test('2026 s_prc and year-layer caches are reused (no repeated modern province construction)', () => {
  const p1 = A.getSnapshot(2026);
  const p2 = A.getSnapshot(2026);
  assert.equal(p1.snapKey, 's_prc');
  assert.equal(p1.regions.length, 34);
  assert.equal(p1.regions, p2.regions, 's_prc regions array cached across getSnapshot calls');
  assert.equal(p1.regions[0], p2.regions[0]);
  assert.equal(p1.regions[0].shape, p2.regions[0].shape);
  assert.equal(A.getSnapshot('s_prc').regions, p1.regions);

  const s1 = A.getSettlements(2026);
  const s2 = A.getSettlements(2026);
  assert.equal(s1, s2, 'settlement list cached per year');
  assert.equal(s1.length, 192);
  assert.equal(A.getSettlements(741), A.getSettlements(741));
  assert.notEqual(A.getSettlements(741), s1);

  const h1 = A.getActiveHydro(2026);
  const h2 = A.getActiveHydro(2026);
  assert.equal(h1, h2, 'hydro result cached per year');
  assert.equal(A.getActiveHydro(741), A.getActiveHydro(741));
  assert.notEqual(A.getActiveHydro(741), h1);

  const c1 = A.getActiveCorridors(741);
  assert.equal(c1, A.getActiveCorridors(741));
  assert.equal(A.getPasses(741), A.getPasses(741));
});

test('timeline: 18 dynasties, 167 snapshots, prefRef hydration, s_prc and no mutation', () => {
  const dynasties = A.getDynasties();
  assert.equal(dynasties.length, 18);
  assert.equal(dynasties[0].fromYear, -403);
  assert.equal(dynasties[dynasties.length - 1].toYear, 2027);
  assert.equal(A.getTimeline().getSnapshotKeys().length, 167);
  assert.equal(A.clampYear(-1600), -403);
  assert.equal(A.clampYear(0), 1);
  assert.equal(A.clampYear(9999), 2027);

  assert.equal(A.getSnapshot(-403).snapKey, 's_zhanguo_a');
  assert.equal(A.getSnapshot(741).snapKey, 's_tang_a5');
  assert.equal(A.getSnapshot(1415).snapKey, 's_ming_a');
  assert.deepEqual(A.getSnapshot(-403).counts, { polities: 35, prefectures: 11, regions: 11 });
  assert.deepEqual(A.getSnapshot(741).counts, { polities: 27, prefectures: 115, regions: 13 });
  assert.deepEqual(A.getSnapshot(1415).counts, { polities: 26, prefectures: 246, regions: 16 });

  // prefRef hydrated without mutating the original snapshot.
  assert.equal(A.getSnapshot(741).prefectures.length, 115);
  assert.equal(A.getSnapshot('s_tang_a5').prefectures.length, 115);
  const mingKeySnap = A.getSnapshot('s_ming_a');
  assert.equal(mingKeySnap.dynasty.key, 'ming');
  assert.equal(A.resolveSnapKey(A.dynastyAt(mingKeySnap.year), mingKeySnap.year), 's_ming_a');
  assert.equal(win.ATLAS_SNAPSHOTS.s_tang_a5.prefectures, undefined);

  const prc = A.getSnapshot(2026);
  assert.equal(prc.snapKey, 's_prc');
  assert.equal(prc.polities.length, 0);
  assert.equal(prc.regions.length, 34);
  assert.equal(A.getNeighbors().length, 27);
  assert.equal(A.getModernProvinces().length, 35);
  assert.ok(A.getSnapshot(741).polities.every((p) => p.id && p.shape && p.shape.type));
  assert.equal(A.getSnapshot(741).polities[0].shape.coordinates[0][0][0].length, 2);
});

test('hydro, corridors, settlements, passes and milestones', () => {
  const h403 = A.getActiveHydro(-403);
  const h741 = A.getActiveHydro(741);
  const h1415 = A.getActiveHydro(1415);
  assert.equal(h403.rivers.length, 180);
  assert.equal(h403.lakes.length, 60);
  assert.equal(h403.mask.rivers.length, 11);
  assert.notEqual(h403.mask.rivers, h741.mask.rivers);
  assert.notEqual(h741.mask.rivers, h1415.mask.rivers);
  assert.ok(h403.lakes.some((l) => l.appear !== undefined || l.vanish !== undefined));

  assert.equal(A.getActiveCorridors(-403).length, 0);
  assert.equal(A.getActiveCorridors(741).length, 7);
  assert.ok(A.getActiveCorridors(741).every((c) => c.key && c.titleEn));
  assert.equal(A.getActiveCorridors(741).find((c) => c.key === 'silk_hexi').titleEn, 'Silk Road · Hexi Corridor');

  const s741 = A.getSettlements(741);
  assert.equal(s741.length, 97);
  assert.ok(s741.every((s) => Array.isArray(s.coord) && s.lng === s.coord[0] && s.lat === s.coord[1]));
  const firstCapital = s741.findIndex((s) => s.isCapital);
  const lastNonCapital = s741.map((s) => Boolean(s.isCapital)).lastIndexOf(false);
  assert.ok(firstCapital > lastNonCapital, 'capitals paint after non-capitals');
  assert.ok(s741.some((s) => s.ancientEn && s.modernEn));

  assert.equal(A.getPasses(741).length, 17);
  assert.equal(A.getPasses(741)[0].isPass, true);
  assert.equal(A.getMilestones('tang').length, 48);
  assert.equal(A.getActiveMilestoneIndex('tang', 741), 25);
  assert.equal(A.getActiveMilestoneIndex('tang', -403), -1);
});

test('era labels: reference, regional tracks, events, English and full sweep', () => {
  const d = A.getDynasties();
  const by = (k) => d.find((x) => x.key === k);
  const nanbei = by('nanbei');
  assert.equal(A.formatEraLabel(-214, by('qin')), '秦始皇三十三年');
  assert.equal(A.formatEraLabel(-119, by('xihan')), '西汉武帝·元狩四年');
  assert.equal(A.formatEraLabel(627, by('tang')), '唐太宗·贞观元年');
  assert.equal(A.formatEraLabel(819, by('tang')), '唐宪宗·元和十四年');
  assert.equal(A.formatEraLabel(1082, by('beisong')), '北宋神宗·元丰五年');
  assert.equal(A.formatEraLabel(1587, by('ming')), '明万历十五年');
  assert.equal(A.formatEraLabel(1683, by('qing')), '清康熙二十二年');
  assert.equal(A.formatEraLabel(479, nanbei), '南朝齐高帝·建元元年');
  assert.equal(A.formatEraLabel(523, nanbei), '南朝梁武帝·普通四年');
  assert.equal(A.formatEraLabel(523, nanbei, [109.5, 40.95]), '北魏孝明帝·正光四年');
  assert.equal(A.formatEraLabel(523, 'zh', [109.5, 40.95]), '北魏孝明帝·正光四年');
  assert.equal(A.formatEraLabel(523, 'zh', nanbei, [109.5, 40.95]), '北魏孝明帝·正光四年');
  assert.ok(A.formatEraLabel(523, 'en', nanbei, [109.5, 40.95]).endsWith('Emp. Xiaoming of N. Wei'));
  assert.equal(A.formatEraLabel(553, nanbei, null, '西魏'), '西魏废帝二年');
  assert.ok(A.formatEraLabel(523, 'en', [109.5, 40.95]).endsWith('Emp. Xiaoming of N. Wei'));
  assert.equal(A.formatYear(-403, 'zh'), '公元前403年');
  assert.equal(A.formatYear(741, 'en'), '741 CE');

  for (const track of A.getRegionalEraTracks()) {
    for (let y = track.spans[0][0]; y <= track.until; y++) {
      const lbl = A.formatEraLabel(y, A.dynastyAt(y), null, track.regime);
      assert.ok(/年$/.test(lbl) && !/undefined|NaN|·年/.test(lbl), `${track.regime} ${y} -> ${lbl}`);
    }
  }
  const findM = (k, y, kw) => by(k).milestones.find((m) => m.year === y && m.headline.includes(kw));
  for (const [k, y, kw, expected] of [
    ['nanbei', 523, '六镇之乱', '北魏孝明帝·正光四年'],
    ['sanguo', 221, '刘备在成都称帝', '蜀汉昭烈帝·章武元年'],
    ['sanguo', 222, '夷陵之战', '吴大帝·黄武元年'],
    ['nanbei', 546, '玉壁之战', '西魏文帝·大统十二年'],
    ['wudai', 916, '耶律阿保机', '辽太祖·神册元年'],
    ['beisong', 1038, '元昊', '西夏景宗·天授礼法延祚元年'],
    ['beisong', 1115, '完颜阿骨打', '金太祖·收国元年'],
    ['nansong', 1275, '马可·波罗', '元世祖·至元十二年']
  ]) {
    const m = findM(k, y, kw);
    assert.ok(m, `missing milestone ${k}:${y}:${kw}`);
    assert.equal(A.eventEraLabel(by(k), m), expected);
  }
  let bad = 0;
  let years = 0;
  for (let y = -403; y <= 2027; y++) {
    if (y === 0) continue;
    years++;
    const dyn = A.dynastyAt(y);
    const key = A.resolveSnapKey(dyn, y);
    if (!A.getSnapshot(key)) bad++;
    const lbl = A.formatEraLabel(y, dyn);
    if (typeof lbl !== 'string' || !lbl.length || lbl.includes('undefined') || lbl.includes('NaN')) bad++;
  }
  assert.equal(years, 2430);
  assert.equal(bad, 0);
});

test('universal search: index, era numerals, emperors, regional eras, kinds and dedup', () => {
  const stats = A.getSearchIndexStats();
  assert.deepEqual(stats.byKind, {
    person: 113,
    quiz: 1,
    dynasty: 18,
    city: 1387,
    pass: 20,
    gazetteer: 185,
    prefecture: 2478,
    region: 396,
    event: 1013
  });
  assert.equal(stats.total, 5611);

  for (const [q, year] of [['元狩二年', -121], ['贞观元年', 627], ['公元前214年', -214]]) {
    const hit = A.search(q)[0];
    assert.equal(hit.kind, 'era', q);
    assert.equal(hit.year, year, q);
  }
  for (const [q, year] of [['汉武帝', -140], ['宋神宗', 1068], ['明神宗', 1573]]) {
    assert.ok(A.search(q).some((h) => h.kind === 'era' && h.year === year), q);
  }
  assert.ok(A.search('函谷关').some((h) => h.kind === 'pass' && h.passKey === 'hanguguan'));
  assert.ok(A.search('淝水之战').some((h) => h.kind === 'event' && h.year === 383));
  assert.ok(A.search('舆图寻址').some((h) => h.kind === 'quiz'));
  const sushi = A.search('苏轼');
  assert.ok(sushi.some((h) => h.kind === 'person' && h.personKey === 'sushi'));
  assert.ok(!sushi.some((h) => h.kind === 'journey'));

  for (const [q, kind] of [
    ['迁都咸阳', 'event'], ['水淹七军', 'event'], ['风波亭', 'event'], ['积水潭', 'event'],
    ['井陉之战', 'event'], ['洛邑', 'gazetteer'], ['东京汴梁', 'gazetteer'], ['井陉关', 'pass']
  ]) {
    assert.ok(A.search(q).some((h) => h.kind === kind), `${q} -> ${kind}`);
  }
  for (const [q, year, kw] of [
    ['太和十八年', 494, '北魏孝文帝'], ['正光四年', 523, '北魏孝明帝'],
    ['章武元年', 221, '蜀汉昭烈帝'], ['统和二十五年', 1007, '辽圣宗'],
    ['天授礼法延祚元年', 1038, '西夏景宗'], ['西魏废帝二年', 553, '西魏废帝'],
    ['普通四年', 523, '南朝梁武帝']
  ]) {
    const hit = A.search(q).find((h) => h.kind === 'era');
    assert.ok(hit && hit.year === year && hit.titleZh.includes(kw), q);
  }
  assert.equal(A.search('太建五年').filter((h) => h.kind === 'era').length, 1);
  for (const q of ['北魏', '金', '南宋', 'liao']) {
    assert.ok(!A.search(q).some((h) => h.kind === 'era'), `bare regime ${q}`);
  }
  for (const [q, year] of [['Emperor Wu of Han', -140], ['Taizong of Tang', 627]]) {
    assert.ok(A.search(q).some((h) => h.kind === 'era' && h.year === year), q);
  }
  for (const [kw, dynKey, year] of [
    ['沙丘政变', 'qin', -210], ['巫蛊之祸', 'xihan', -91], ['霍光', 'xihan', -74],
    ['永元之隆', 'donghan', 92], ['甘露之变', 'sanguo', 260], ['曹髦', 'sanguo', 260],
    ['王敦之乱', 'dongjin', 322], ['桓玄', 'dongjin', 404], ['景龙政变', 'tang', 707],
    ['唐隆政变', 'tang', 710], ['先天政变', 'tang', 713], ['马嵬驿兵变', 'tang', 756],
    ['永贞内禅', 'tang', 805], ['甘露之变', 'tang', 835], ['兴教门之变', 'wudai', 926],
    ['斧声烛影', 'beisong', 976], ['苗刘兵变', 'nansong', 1129], ['绍熙内禅', 'nansong', 1194],
    ['南坡之变', 'yuan', 1323], ['夺门之变', 'ming', 1457], ['壬寅宫变', 'ming', 1542],
    ['辛酉政变', 'qing', 1861], ['戊戌政变', 'qing', 1898]
  ]) {
    assert.ok(A.search(kw).some((h) => h.dynasty && h.dynasty.key === dynKey && h.year === year), `${kw} ${dynKey}:${year}`);
  }
  const changan = A.search('长安');
  assert.equal(changan.filter((h) => h.kind === 'city' && h.titleZh === '长安').length, 1);
  assert.ok(changan.some((h) => h.kind === 'event' || h.kind === 'person'));
  const wf = A.search('潍坊', { year: 2026 });
  assert.equal(wf[0].kind, 'city');
  assert.equal(wf[0].dynasty.key, 'prc');
  const en = A.search('苏轼', { lang: 'en' });
  assert.equal(en[0].title, 'Su Shi');
  assert.equal(en[0].lang, 'en');
  assert.equal(A.search('长安', { limit: 2 }).length, 2);
});

test('resolvePlace: exact-first, era disambiguation, 100% gazetteer coverage and routes', () => {
  const rp = (p, y) => A.resolvePlace(p, y);
  assert.equal(rp('西安', 741).kind, 'city');
  assert.equal(rp('洛阳', 741).kind, 'city');
  assert.ok(Math.abs(rp('江州', 1102).lng - 115.98) < 0.2);
  assert.ok(Math.abs(rp('江州', 1102).lat - 29.71) < 0.2);
  assert.ok(Math.abs(rp('江州', -300).lng - 106.55) < 0.2);
  assert.ok(Math.abs(rp('江州', -300).lat - 29.56) < 0.2);
  for (const [p, y, ex, ey] of [
    ['蓝关', 819, 109.52, 34.03], ['京口', 1205, 119.45, 32.22],
    ['浔阳楼', 1102, 115.98, 29.71], ['梁山泊', 1119, 116.09, 35.80],
    ['景阳冈', 1102, 115.92, 36.11], ['大名府', 1115, 115.15, 36.28],
    ['风波亭', 1142, 120.14, 30.25]
  ]) {
    const hit = rp(p, y);
    assert.ok(hit && Math.abs(hit.lng - ex) < 0.2 && Math.abs(hit.lat - ey) < 0.2, p);
  }
  for (const g of win.ATLAS_LORE_DATA.PLACE_GAZETTEER) {
    assert.ok(rp(g.name, 750), `primary ${g.name}`);
    for (const alias of g.aliases || []) assert.ok(rp(alias, 750), `alias ${alias} of ${g.name}`);
    if (g.asciiAliases) {
      const hits = A.search(g.asciiAliases[0]);
      assert.ok(hits.some((h) => h.kind === 'gazetteer' && h.titleZh === g.name), `ascii ${g.asciiAliases[0]}`);
    }
  }

  const dufu = A.parseRouteParams('763', '剑外,巴峡,巫峡,襄阳,洛阳');
  assert.deepEqual(dufu.years, [763, 763, 763, 763, 763]);
  assert.equal(dufu.stops.length, 5);
  assert.equal(dufu.isMultiStop, true);
  assert.equal(dufu.isMultiYear, false);
  const sushi = A.parseRouteParams('1079,1080,1094,1097', '湖州,黄州,惠州,儋州');
  assert.deepEqual(sushi.years, [1079, 1080, 1094, 1097]);
  assert.equal(sushi.isMultiYear, true);
  const inline = A.parseRouteParams('', '1079:湖州,1080:黄州,1094:惠州,1097:儋州');
  assert.deepEqual(inline.stops, sushi.stops);
  assert.deepEqual(A.parseRouteParams('-1600', '鸣条').years, [-403]);
  assert.deepEqual(A.parseRouteParams('0', '长安').years, [1]);
  for (const stop of dufu.stops.concat(sushi.stops)) {
    assert.ok(A.resolvePlace(stop.place, stop.year), `${stop.place}@${stop.year}`);
  }
});

test('genealogy: 18 eras, modern province, PRC/ROC identity, frontier and city lore', () => {
  const yueyang = A.buildGenealogy(113.129, 29.357, { year: 2026 });
  assert.equal(yueyang.rows.length, 18);
  assert.equal(yueyang.rows[0].dynastyKey, 'zhanguo');
  assert.equal(yueyang.rows[17].dynastyKey, 'prc');
  assert.equal(yueyang.modernProvince, '湖南省');
  const prcRow = yueyang.rows.find((r) => r.year === 2026);
  assert.equal(prcRow.polity, '中华人民共和国');
  assert.deepEqual(prcRow.regions, ['湖南省']);
  assert.deepEqual(prcRow.prefectures, ['岳阳']);
  assert.equal(prcRow.near.ancient, '岳阳');
  assert.equal(prcRow.near.km, 0);

  const rocRow = A.buildGenealogy(113.129, 29.357, { year: 1936 }).rows.find((r) => r.year === 1936);
  assert.equal(rocRow.polity, '中华民国');
  assert.equal(rocRow.near.ancient, '岳阳');
  assert.ok(rocRow.near.km <= 10);

  const frontier = A.buildGenealogy(109.5, 40.95, { year: 523 }).rows.find((r) => r.dynastyKey === 'nanbei');
  assert.equal(frontier.polity, '北魏');
  assert.ok(frontier.events.some((e) => e.text.includes('六镇之乱')));

  const hz = A.buildGenealogy(114.88, 30.45, { year: 1082 }).rows.find((r) => r.dynastyKey === 'beisong');
  assert.equal(hz.polity, '宋');
  assert.deepEqual(Array.from(hz.prefectures), ['黄州']);
  assert.ok(hz.regions.includes('荆湖北路'));

  const changan = A.buildGenealogy(108.94, 34.34, { year: 741 });
  assert.equal(changan.modernProvince, '陕西省');
  assert.equal(changan.closestOverall.ancient, '长安');
  assert.equal(changan.lore.badge, '名城形胜');
  assert.ok(changan.totalEvents > 0);

  const yueyangTower = A.buildGenealogy(113.09, 29.38, { year: 1102 });
  assert.equal(yueyangTower.lore.badge, '名城形胜');
  assert.equal(A.getCanonicalPlaces().length, 362);
  assert.ok(A.getCanonicalPlaces().length >= 220);
  assert.equal(A.getCanonicalPlaces(), A.getCanonicalPlaces());

  const prcHit = A.hitTestAt(113.129, 29.357, 2026);
  assert.equal(prcHit.polity.title, '中华人民共和国');
  assert.deepEqual(prcHit.regions.map((r) => r.title), ['湖南省']);
  assert.deepEqual(prcHit.prefectures.map((p) => p.title), ['岳阳']);
  const info2026 = A.inspectAt(113.129, 29.357, 2026);
  assert.equal(info2026.polity, '中华人民共和国');
  assert.deepEqual(info2026.regions, ['湖南省']);
  assert.deepEqual(info2026.prefectures, ['岳阳']);
  assert.equal(info2026.nearestCity.ancient, '岳阳');
  assert.ok(info2026.nearestCity.distanceKm <= 10);
  const info1936 = A.inspectAt(113.129, 29.357, 1936);
  assert.equal(info1936.nearestCity.ancient, '岳阳');
  assert.ok(info1936.nearestCity.distanceKm <= 10);
  const info819 = A.inspectAt(109.52, 34.03, 819);
  assert.equal(info819.polity, '唐');
  assert.equal(info819.modernProvince, '陕西省');

  const nc = A.nearestCity(108.94, 34.34, 170);
  assert.equal(nc.ancient, '长安');
  assert.equal(nc.item.ancient, '长安');
  assert.ok(nc.distanceKm < 1);
  const nearTang = A.nearestSettlement(A.dynastyAt(741).settlements, 108.94, 34.34, 170);
  assert.equal(nearTang.item.ancient, '长安');
  assert.ok(nearTang.km < 1);
  const coloc = A.findCoLocatedSettlement(741, 108.94, 34.34, 30);
  assert.equal(coloc.ancient, '长安');
  assert.equal(coloc.isCapital, true);
  assert.equal(typeof coloc.distanceKm, 'number');
});

test('persons, journeys, challenge deck, scoring and bilingual helpers', () => {
  assert.equal(A.getPersonProfiles().length, 113);
  assert.equal(A.getJourneys().length, 7);
  const sushi = A.resolvePerson('sushi');
  assert.equal(sushi.zh, '苏轼');
  assert.equal(A.collectPersonEvents(sushi).length, 11);
  assert.ok(A.resolvePerson('不存在的历史人物') === null);

  let sawPass = false;
  for (let run = 0; run < 45; run++) {
    const deck = A.buildChallengeDeck();
    assert.equal(deck.length, 10);
    for (let i = 0; i < deck.length; i++) {
      const q = deck[i];
      if (q.settlement.isPass) sawPass = true;
      const evs = A.collectPlaceEventsForDynasty(q.dynasty, q.settlement.coord[0], q.settlement.coord[1], { s: q.settlement, km: 0 });
      assert.ok(q.settlement.isCapital || q.settlement.remark || q.settlement.isPass || evs.length > 0);
      for (let j = i + 1; j < deck.length; j++) {
        assert.ok(A.greatCircleKm(q.settlement.coord, deck[j].settlement.coord) >= 35);
      }
    }
  }
  assert.ok(sawPass, 'passes appear across 45 decks');
  assert.equal(A.stripPromptParenthetical('襄平（辽阳）'), '襄平');
  assert.equal(A.stripPromptParenthetical('山海关（渝关）'), '山海关');
  const scrubbed = A.sanitizeChallengeClue('齐国都城（今山东淄博临淄），姜太公封地，淄博重镇', { ancient: '临淄', modern: '山东淄博临淄' }, '临淄');
  assert.ok(!scrubbed.includes('淄博') && !scrubbed.includes('山东'));
  assert.deepEqual(A.evaluateChallengeGuess([108.94, 34.34], [121.47, 31.23]), { km: 1220, points: 0, maxPoints: 100 });
  assert.equal(A.challengePointsForKm(80), 100);
  assert.equal(A.challengePointsForKm(200), 80);
  assert.equal(A.challengePointsForKm(380), 55);
  assert.equal(A.challengePointsForKm(600), 25);
  assert.equal(A.challengePointsForKm(601), 0);

  assert.equal(A.t('trace_kicker', 'zh'), '点地溯源 · 古今政区沿革');
  assert.ok(A.t('trace_kicker', 'en'));
  assert.equal(A.trTerm('陕西省', 'en'), 'Shaanxi');
  assert.equal(A.trModernCity('西安', 'en'), "Xi'an");
  assert.equal(A.trDynasty(A.dynastyAt(741), 'en'), 'Tang');
  const tangMilestone = A.getMilestones('tang').find((m) => m.year === 742);
  assert.ok(A.trMilestone(tangMilestone, 'en'));
  const silk = A.getActiveCorridors(741).find((c) => c.key === 'silk_hexi');
  assert.equal(A.trCorridor(silk, 'en'), 'Silk Road · Hexi Corridor');
  assert.ok(A.localizeDynasty(A.dynastyAt(741), 'en').summary);
});

test('browser wrapper: single fetch initializes ATLAS_SNAPSHOTS, full/root dataBase, WASM and no-WASM fallback', async () => {
  const W = require('../wasm-bridge.js');
  const wasmPath = path.join(ROOT, 'blood', 'build', 'atlas_full.wasm');
  const hasWasm = fs.existsSync(wasmPath);
  if (hasWasm) await W.init({ wasmUrl: wasmPath });

  // 1) full/index.html entry, script /full/data/store.js, no dataBase option.
  const fullHarness = makeBrowserHarness({
    pageUrl: 'http://localhost/full/index.html',
    scriptUrl: 'http://localhost/full/data/store.js'
  });
  const fullApi = fullHarness.api;
  assert.equal(typeof fullApi.ready.then, 'function');
  assert.throws(() => fullApi.getSnapshot(741), /not ready/i);
  await (hasWasm ? fullApi.init({ wasm: W }) : fullApi.ready);
  await fullApi.ready;
  assert.equal(fullHarness.requests.fetches.length, 1, 'atlas_snapshots fetched exactly once');
  assert.match(fullHarness.requests.fetches[0], /\/js\/atlas_snapshots\.js$/);
  assert.equal(
    fullHarness.requests.scripts.filter((s) => /\/atlas_snapshots\.js$/.test(s)).length,
    0,
    'atlas_snapshots must not also be loaded as a script'
  );
  assert.equal(fullHarness.requests.scripts.filter((s) => /\/js\/china_geo_data\.js$/.test(s)).length, 1);
  assert.equal(fullHarness.win.ATLAS_FULL_SNAPSHOTS_LOADED, true);
  assert.equal(Object.keys(fullHarness.win.ATLAS_SNAPSHOTS).length, 167);
  assert.equal(fullHarness.win.ATLAS_SNAPSHOTS.s_tang_a5.polities.length, 27);
  assert.equal(fullApi.source.dataBase, 'http://localhost/js/');
  assert.equal(fullApi.source.snapshotInit.initialized, true);
  assert.equal(fullApi.getDynasties().length, 18);
  assert.equal(fullApi.getSnapshot(741).prefectures.length, 115);
  assert.equal(fullApi.resolvePlace('长安', 741).name, '长安');
  if (hasWasm) {
    assert.equal(fullApi.source.decodeBackend, 'blood-wasm');
    assert.equal(fullApi.source.pipBackend, 'blood-wasm-resident');
    assert.equal(fullApi.source.poolReady, true);
  } else {
    assert.equal(fullApi.source.decodeBackend, 'original-js');
    assert.match(fullApi.source.decodeError, /AtlasFullWasm not loaded/);
  }
  const info = fullApi.inspectAt(113.129, 29.357, 2026);
  assert.deepEqual(info.prefectures, ['岳阳']);

  // 2) versioned root entry /index.html with /data/store.js and js/ dataBase.
  const rootHarness = makeBrowserHarness({
    pageUrl: 'http://localhost/index.html',
    scriptUrl: 'http://localhost/data/store.js?v=test'
  });
  await rootHarness.api.init({ dataBase: 'js/', wasm: hasWasm ? W : null });
  assert.equal(rootHarness.requests.fetches.length, 1);
  assert.match(rootHarness.requests.fetches[0], /\/js\/atlas_snapshots\.js\?v=test$/);
  assert.equal(rootHarness.requests.scripts.filter((s) => /\/atlas_snapshots\.js(?:\?|$)/.test(s)).length, 0);
  assert.equal(rootHarness.requests.scripts.length, 9);
  for (const src of rootHarness.requests.scripts) assert.equal(new URL(src).search, '?v=test');
  assert.equal(rootHarness.api.source.dataBase, 'http://localhost/js/');
  assert.equal(rootHarness.win.ATLAS_FULL_SNAPSHOTS_LOADED, true);
  assert.equal(rootHarness.api.getSnapshot(741).prefectures.length, 115);

  // 2b) unversioned root entry with no dataBase option auto-resolves js/ -> /js/.
  const rootDefaultHarness = makeBrowserHarness({
    pageUrl: 'http://localhost/index.html',
    scriptUrl: 'http://localhost/data/store.js'
  });
  await rootDefaultHarness.api.init({ wasm: hasWasm ? W : null });
  assert.equal(rootDefaultHarness.requests.fetches.length, 1);
  assert.match(rootDefaultHarness.requests.fetches[0], /\/js\/atlas_snapshots\.js$/);
  assert.equal(rootDefaultHarness.api.source.dataBase, 'http://localhost/js/');
  assert.equal(rootDefaultHarness.api.getSnapshot(741).prefectures.length, 115);

  // 3) explicit original-js fallback without WASM still uses fetched source once.
  const fallbackHarness = makeBrowserHarness({
    pageUrl: 'http://localhost/full/index.html',
    scriptUrl: 'http://localhost/full/data/store.js'
  });
  await fallbackHarness.api.init();
  assert.equal(fallbackHarness.requests.fetches.length, 1);
  assert.equal(fallbackHarness.api.source.decodeBackend, 'original-js');
  assert.match(fallbackHarness.api.source.decodeError, /AtlasFullWasm not loaded/);
  assert.equal(fallbackHarness.api.source.pipBackend, 'original-js');
  assert.equal(fallbackHarness.win.ATLAS_FULL_SNAPSHOTS_LOADED, true);
  assert.equal(fallbackHarness.api.getSnapshot(741).prefectures.length, 115);
  assert.equal(fallbackHarness.api.resolvePlace('长安', 741).name, '长安');
  const fbSnap = fallbackHarness.api.getSnapshot(741);
  const fbTang = fbSnap.polities.find((p) => p.title === '唐');
  assert.ok(fbTang && Array.isArray(fbTang.shape.coordinates) && fbTang.shape.coordinates.length > 0);
});

test('Blood WASM resident pool: decode, PIP, hit test, nearest and genealogy match original data', async (t) => {
  const wasmPath = path.join(ROOT, 'blood', 'build', 'atlas_full.wasm');
  if (!fs.existsSync(wasmPath)) {
    t.skip('F1 atlas_full.wasm not built yet');
    return;
  }
  const W = require('../wasm-bridge.js');
  await W.init({ wasmUrl: wasmPath });
  const wasmA = makeData(win, { wasm: W });
  assert.equal(wasmA.source.decodeBackend, 'blood-wasm');
  assert.equal(wasmA.source.pipBackend, 'blood-wasm-resident');
  assert.equal(wasmA.source.decodeError, '');
  assert.equal(wasmA.source.pipError, '');
  assert.equal(wasmA.source.poolReady, true);
  assert.equal(wasmA.source.poolStats.ringsLoaded, 4209);
  assert.equal(wasmA.source.poolStats.shapesLoaded, 3489);

  const snap = wasmA.getSnapshot(741);
  const tang = snap.polities.find((p) => p.title === '唐');
  assert.ok(tang.shapeId !== null && tang.shapeId !== undefined);
  const origTang = win.ATLAS_SNAPSHOTS.s_tang_a5.polities.find((p) => p.title === '唐');
  W.resetCounters();
  const coords = tang.shape.coordinates;
  assert.equal(W.counters.decodeRing, 2, 'two rings decoded via WASM');
  assert.deepEqual(
    JSON.parse(JSON.stringify(coords)),
    JSON.parse(JSON.stringify(origTang.shape.coordinates)),
    'WASM decoded coordinates equal original JS decode'
  );

  assert.equal(wasmA.pointInFeature(108.94, 34.34, tang), true);
  const hit = wasmA.hitTestAt(108.94, 34.34, 741);
  assert.equal(hit.polity.title, '唐');
  assert.ok(hit.regions.some((r) => r.title === '关内道'));
  assert.equal(wasmA.polityAt(108.94, 34.34, snap).title, '唐');
  assert.ok(W.counters.pointInShape > 0);
  assert.ok(W.counters.hitTestShapes > 0);

  const gen = wasmA.buildGenealogy(108.94, 34.34, { year: 741 });
  assert.equal(gen.rows.length, 18);
  assert.equal(gen.rows.find((r) => r.year === 741).polity, '唐');
  assert.equal(gen.modernProvince, '陕西省');
  assert.ok(W.counters.hitTestShapes >= 4);
  assert.ok(W.counters.nearestPoints > 0);

  const near = wasmA.nearestCity(108.94, 34.34, 170);
  assert.equal(near.ancient, '长安');
  assert.ok(near.distanceKm < 1);
  const guess = wasmA.evaluateChallengeGuess([108.94, 34.34], [121.47, 31.23]);
  assert.equal(guess.km, 1220);
  assert.ok(W.counters.greatCircle > 0);

  const info = wasmA.inspectAt(113.129, 29.357, 2026);
  assert.equal(info.polity, '中华人民共和国');
  assert.deepEqual(info.regions, ['湖南省']);
  assert.deepEqual(info.prefectures, ['岳阳']);
});
