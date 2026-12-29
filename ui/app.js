/* JSB-1229-FULL · Application controller (UI glue only; data via AtlasFullData, geometry via AtlasFullWasm). */
(function () {
  'use strict';

  const UI = () => window.AtlasFullUI || {};
  const DEG_TO_RAD = Math.PI / 180;
  const SVG_ICONS = {
    play: '<svg class="ico-svg" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><polygon points="4.5,2.8 13.2,8 4.5,13.2" fill="currentColor"/></svg>',
    pause: '<svg class="ico-svg" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="4.2" y="3" width="2.8" height="10" rx="0.8" fill="currentColor"/><rect x="9" y="3" width="2.8" height="10" rx="0.8" fill="currentColor"/></svg>',
  };

  function $(id) {
    return document.getElementById(id);
  }
  function escHtml(s) {
    return (UI().escHtml || ((v) => String(v == null ? '' : v)))(s);
  }
  function svgNode(tag, attrs, parent) {
    return (UI().svgNode || (() => null))(tag, attrs, parent);
  }

  class AtlasApp {
    constructor() {
      this.data = null;
      this.wasm = null;
      this.usingWasm = false;
      this.bootError = null;
      this.dom = {};
      this.locale = new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'zh';
      this.minYear = -403;
      this.maxYear = 2026;
      this.year = -403;
      this.dynastyIdx = 0;
      this.playing = false;
      this.playInterval = null;
      this.personTimer = null;
      this.paneCollapsed = false;
      this.mobileChronicleOpen = false;
      this.activeSnapKey = null;
      this.activeHydroMask = null;
      this.lastRenderedSnap = null;
      this.activeTrace = null;
      this.activeTraceLabel = '';
      this.activePerson = null;
      this.activePersonEventIdx = -1;
      this.activeReturnPerson = null;
      this.activeGenealogy = null;
      this.activeGenealogyEventsOnly = false;
      this.activeCustomRoute = null;
      this.activeCustomRouteStop = false;
      this.customRouteStopIdx = -1;
      this.activeMilestone = null;
      this.challenge = null;
      this.dismissedCalloutIds = new Set();
      this.bandWeights = [];
      this.totalBandWeight = 0;
      this.bandOffsets = [];
      this._timelineStepYears = null;
      this._searchResults = [];
      this._searchActiveIdx = -1;
      this._showcaseIdx = 0;
      this._drag = null;
      this._pointers = new Map();
      this._pinch = null;
      this._suppressClick = false;
      this._bootDone = false;
      this._lastGestureMove = 0;
      this._lastGestureClick = 0;
      this.hasDismissedGestureGuide = false;
      this._queryRestored = false;
      this.lastHit = null;
      try {
        this.hasSeenTraceHint = localStorage.getItem('jiangshan_seen_trace_hint') === '1';
      } catch (_) {
        this.hasSeenTraceHint = false;
      }
    }

    _removeTraceCue() {
      const svg = this.dom.svg || $('atlas-svg');
      if (!svg) return;
      svg.querySelectorAll('.cap-breath-ring, .cap-hint-tag').forEach((el) => el.remove());
      svg.querySelectorAll('.has-trace-hint').forEach((el) => el.classList.remove('has-trace-hint'));
    }

    _dismissTraceOnboarding() {
      if (this.hasSeenTraceHint) return;
      this.hasSeenTraceHint = true;
      try {
        localStorage.setItem('jiangshan_seen_trace_hint', '1');
      } catch (_) {}
      this._removeTraceCue();
    }

    /* ================= Boot ================= */
    async boot() {
      this._bindDom();
      this._cacheDom();
      try {
        this.data = window.AtlasFullData;
        if (!this.data) throw new Error('AtlasFullData not loaded');
        await this.data.ready;
        this.wasm = this.data.getWasm ? this.data.getWasm() : window.AtlasFullWasm;
        this.usingWasm = Boolean(this.wasm && this.wasm.backend === 'blood-wasm');
        if (!this.usingWasm) this.wasm = null;
        this.dynasties = this.data.getDynasties();
        this.minYear = this.dynasties[0].fromYear;
        this.maxYear = this.dynasties[this.dynasties.length - 1].toYear;
        this.year = this.dynasties[0].focusYear;
        this.dynastyIdx = 0;
        this._initBandWeights();
        this.renderer = new (UI().MapRenderer)(this);
        this._renderEngineStatus();
        this._buildScrubberBands();
        this._buildStaticLayers();
        this._attachListeners();
        this._applyLocale();
        this._updateAutoplayUi();
        this._syncTogglePaneButton();
        this._initAudioBoundary();
        const mask = $('full-loading-mask');
        if (mask) mask.classList.add('is-hidden');
        this._bootDone = true;
        this.jumpToYear(this.year, { fromBoot: true });
        if (this.locale === 'en') this._applyLocale();
        this._restoreFromQuery();
        this._syncDocumentSeoMeta();
        window.__FULL_STATE__ = this;
      } catch (err) {
        this.bootError = err;
        console.error('[full/ui] boot failed:', err);
        this._renderEngineStatus(err);
        const mask = $('full-loading-mask');
        if (mask) {
          mask.classList.remove('is-hidden');
          mask.classList.add('is-error');
          mask.textContent = '地图初始化失败：' + (err && err.message ? err.message : String(err));
        }
        const st = $('full-engine-status');
        if (st) {
          st.textContent = '初始化失败';
          st.className = 'action-btn subtle core-status-pill is-error';
        }
      }
    }

    _cacheDom() {
      const ids = [
        'workspace-body', 'viewport-frame', 'atlas-svg', 'chronicle-pane', 'scrubber-dock',
        'grp-terrain', 'grp-neighbors', 'grp-provinces', 'grp-polities', 'grp-prefectures',
        'grp-rivers', 'grp-ghost-diff', 'grp-corridors', 'grp-prov-names', 'grp-settlements',
        'grp-milestones', 'grp-journey', 'grp-challenge', 'grp-genealogy',
      ];
      for (const id of ids) {
        this.dom[id.replace(/-([a-z])/g, (m, c) => c.toUpperCase())] = $(id);
      }
      this.dom.svg = $('atlas-svg');
      this.dom.workspace = $('workspace-body');
      this.dom.viewport = $('viewport-frame');
    }

    _bindDom() {
      const old = $('full-loading-mask');
      if (old) old.remove();
      const mask = document.createElement('div');
      mask.id = 'full-loading-mask';
      mask.textContent = '舆图载入中…';
      const vf = $('viewport-frame');
      if (vf) vf.appendChild(mask);
    }

    _renderEngineStatus(err) {
      const el = $('full-engine-status');
      if (!el) return;
      if (err) {
        el.textContent = '初始化失败';
        el.className = 'action-btn subtle core-status-pill is-error';
        el.title = String(err.message || err);
        return;
      }
      const src = (this.data && this.data.source) || {};
      if (this.usingWasm) {
        el.textContent = 'WASM 核心 · 已就绪';
        el.className = 'action-btn subtle core-status-pill is-wasm';
      } else {
        el.textContent = 'JS 回退 · WASM 不可用';
        el.className = 'action-btn subtle core-status-pill is-fallback';
      }
      const c = this.wasm && this.wasm.counters ? this.wasm.counters : {};
      el.title =
        `backend=${this.usingWasm ? 'blood-wasm' : 'js-fallback'}; ` +
        `decode=${src.decodeBackend || 'unknown'}; pip=${src.pipBackend || 'unknown'}; ` +
        `wasmBytes=${(this.wasm && this.wasm.wasmBytes) || 0}; ` +
        `pool=${JSON.stringify((src.poolStats && src.poolStats.pool) || src.poolStats || null)}; ` +
        `counters=${JSON.stringify(c)}`;
    }

    /* Contract §4 diagnostic state (window.__FULL_STATE__). */
    get bootDone() {
      return this._bootDone;
    }
    get fullSnapshotsLoaded() {
      return Boolean(this.data);
    }
    get snapshotKey() {
      return this.activeSnapKey;
    }
    get dynastyKey() {
      const d = this.currentDynasty();
      return d ? d.key : null;
    }
    get backend() {
      return this.usingWasm ? 'blood-wasm' : 'js-fallback';
    }
    get decodeBackend() {
      return (this.data && this.data.source && this.data.source.decodeBackend) || 'original-js';
    }
    get pipBackend() {
      return (this.data && this.data.source && this.data.source.pipBackend) || 'original-js';
    }
    get wasmBytes() {
      return (this.wasm && this.wasm.wasmBytes) || 0;
    }
    get wasmExports() {
      return (this.wasm && this.wasm.wasmExports) || [];
    }
    get counters() {
      return this.wasm && this.wasm.counters ? { ...this.wasm.counters } : null;
    }
    get poolStats() {
      return (this.data && this.data.source && this.data.source.poolStats) || null;
    }
    get camera() {
      return this.renderer ? { ...this.renderer.camera } : null;
    }
    get activeOverlay() {
      if (this.challenge) return 'quiz';
      if (this.activePerson) return 'person';
      if (this.activeCustomRoute) return 'route';
      if (this.activeTrace) return 'genealogy';
      if (this.activeMilestone) return 'milestone';
      return null;
    }
    get wasmError() {
      const src = this.data && this.data.source;
      return (src && (src.decodeError || src.pipError)) || this._wasmInitError || null;
    }
    get dataError() {
      return this.bootError ? String(this.bootError.message || this.bootError) : null;
    }

    engineDetailText() {
      if (this.usingWasm && this.wasm) {
        const c = this.wasm.counters || {};
        const src = this.data.source || {};
        return `Blood WASM · 投影 ${c.project || 0} · 逆投影 ${c.unproject || 0} · 命中判定 ${(c.hitTestShapes || 0) + (c.pointInShape || 0)} · 解码 ${c.decodeRing || 0} · 标注布局 ${c.labelLayout || 0}${src.decodeBackend && src.decodeBackend !== 'blood-wasm' ? ' · decode=' + src.decodeBackend : ''}`;
      }
      return 'JS 回退渲染 · WASM 不可用（已显式标记）';
    }

    _initAudioBoundary() {
      const btn = $('act-music');
      if (btn) {
        btn.disabled = true;
        btn.classList.remove('is-active');
        btn.setAttribute('aria-disabled', 'true');
        btn.title =
          this.locale === 'en'
            ? 'No local Guqin audio files supplied; muted mode (no external audio request)'
            : '本地未提供古琴音频资源，静音模式（不请求外部音频）';
      }
      const lbl = $('lbl-music');
      if (lbl) lbl.textContent = this.locale === 'en' ? 'Guqin (muted)' : '雅乐 · 静音';
      const nextBtn = $('act-music-next');
      if (nextBtn) nextBtn.classList.add('is-hidden');
    }

    _initBandWeights() {
      const minSpan = 60;
      this.bandWeights = this.dynasties.map((d) => Math.max(d.toYear - d.fromYear, minSpan));
      this.totalBandWeight = this.bandWeights.reduce((a, w) => a + w, 0);
      this.bandOffsets = [];
      this.bandWeights.reduce((acc, w, i) => {
        this.bandOffsets[i] = acc / this.totalBandWeight;
        return acc + w;
      }, 0);
    }

    /* ================= i18n / helpers ================= */
    uiStr(key, fallback) {
      return this.data.t(key, this.locale, fallback);
    }
    trTerm(text) {
      return this.data.trTerm(text, this.locale);
    }
    trModernCity(text) {
      return this.data.trModernCity(text, this.locale);
    }
    dynastyName(d) {
      return this.data.dynastyName(d, this.locale);
    }
    dynastyBadge(d) {
      return this.data.dynastyBadge(d, this.locale);
    }
    dynastySeat(d) {
      return this.data.dynastySeat(d, this.locale);
    }
    dynastySummary(d) {
      return this.data.dynastySummary(d, this.locale);
    }
    milestoneHeadline(d, m) {
      return this.data.milestoneHeadline(d, m, this.locale);
    }
    milestoneSite(d, m) {
      return this.data.milestoneSite(d, m, this.locale);
    }
    corridorTitle(c) {
      return this.data.corridorTitle(c, this.locale);
    }
    corridorSummary(c) {
      return this.data.corridorSummary(c, this.locale);
    }
    trCorridor(c) {
      return this.corridorTitle(c);
    }
    trCorridorSummary(c) {
      return this.corridorSummary(c);
    }
    formatYear(y, compact) {
      return this.data.formatYear(y, this.locale, compact);
    }
    formatSpan(d) {
      return this.data.formatSpan(d, this.locale);
    }
    formatEraLabel(y, d, coord) {
      return this.data.formatEraLabel(y, this.locale, d || undefined, coord || undefined);
    }
    eventEraLabel(d, m) {
      return this.data.eventEraLabel(d, m, this.locale);
    }
    clampYearToDynasty(d, y) {
      if (!d) return y;
      const idx = this.dynasties.indexOf(d);
      const nextFrom = idx >= 0 && idx + 1 < this.dynasties.length ? this.dynasties[idx + 1].fromYear : d.toYear + 1;
      return Math.max(d.fromYear, Math.min(Math.min(d.toYear, nextFrom - 1), y));
    }
    dynastyIndex(y) {
      return this.data.findDynastyIndex(y === undefined ? this.year : y);
    }
    dynastyAt(y) {
      return this.data.dynastyAt(y === undefined ? this.year : y);
    }
    dynastyByKey(key) {
      return this.dynasties.find((d) => d.key === key || d.title === key) || null;
    }
    dynastyNameByKey(key) {
      const d = this.dynastyByKey(key);
      return d ? this.dynastyName(d) : key || '';
    }
    currentDynasty() {
      return this.dynasties[this.dynastyIdx];
    }
    findPrefectureAt(lng, lat) {
      if (!this.lastRenderedSnap) return null;
      return this.data.findPrefectureAt(lng, lat, this.lastRenderedSnap);
    }
    findCoLocatedSettlement(dynasty, lng, lat, maxKm) {
      return this.data.findCoLocatedSettlement(dynasty, lng, lat, maxKm);
    }
    collectPlaceEventsForDynasty(d, lng, lat, near) {
      return this.data.collectPlaceEventsForDynasty(d, lng, lat, near, this.locale);
    }
    sanitizeChallengeClue(text, settlement, displayAncient) {
      if (!text) return '';
      let out = String(text).replace(/（今[^）]+）|\(Now [^)]+\)/gi, '');
      const anc = String(displayAncient || '').trim();
      const tokens = new Set();
      String(settlement.modern || '')
        .split(/[·/、，,\s（）()]+/)
        .forEach((raw) => {
          const p0 = raw.replace(/^今/, '').trim();
          if (!p0) return;
          tokens.add(p0);
          const noDir = p0.replace(/(?:东北|西北|东南|西南|东|西|南|北|境内|一带|附近)$/, '').trim();
          if (noDir.length >= 2) tokens.add(noDir);
        });
      Array.from(tokens)
        .filter((t) => t.length >= 2 && t !== anc && anc.indexOf(t) === -1 && t.indexOf(anc) === -1)
        .sort((a, b) => b.length - a.length)
        .forEach((t) => {
          out = out.split(t).join(anc || '此地');
        });
      return out;
    }

    /* ================= Static layers ================= */
    _buildStaticLayers() {
      this.renderer.buildNeighbors();
      this.renderer.buildModernProvinces();
      this.renderer.toggleTerrain(true);
    }

    /* ================= Scrubber ================= */
    _yearToProgress(y) {
      const idx = this.data.findDynastyIndex(y);
      const d = this.dynasties[idx];
      const span = Math.max(1, d.toYear - d.fromYear);
      const local = Math.max(0, Math.min(1, (y - d.fromYear) / span));
      return this.bandOffsets[idx] + local * (this.bandWeights[idx] / this.totalBandWeight);
    }
    _progressToYear(frac) {
      const clamped = Math.max(0, Math.min(0.999999, frac));
      let idx = this.dynasties.length - 1;
      while (idx > 0 && this.bandOffsets[idx] > clamped) idx--;
      const d = this.dynasties[idx];
      const weightFrac = this.bandWeights[idx] / this.totalBandWeight;
      const local = (clamped - this.bandOffsets[idx]) / weightFrac;
      return Math.round(d.fromYear + local * (d.toYear - d.fromYear));
    }

    _buildScrubberBands() {
      const bands = $('dynasty-bands');
      const ticks = $('scrubber-ticks');
      if (!bands || !ticks) return;
      bands.innerHTML = '';
      ticks.innerHTML = '';
      this.dynasties.forEach((d, idx) => {
        const cell = document.createElement('div');
        cell.className = 'band-cell';
        cell.style.flex = `${this.bandWeights[idx]} 1 0`;
        cell.style.background = d.tint;
        cell.dataset.dynastyIdx = idx;
        cell.setAttribute('role', 'button');
        cell.tabIndex = 0;
        cell.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            if (this.challenge) return;
            this.stopAutoplay();
            this.jumpToYear(d.focusYear !== undefined ? d.focusYear : d.fromYear);
          }
        });
        cell.addEventListener('click', () => {
          if (this.challenge) return;
          this.stopAutoplay();
          this.jumpToYear(d.focusYear !== undefined ? d.focusYear : d.fromYear);
        });
        const lbl = document.createElement('span');
        lbl.className = 'band-label';
        cell.appendChild(lbl);
        const span = Math.max(1, d.toYear - d.fromYear);
        if (Array.isArray(d.phases) && d.phases.length > 1) {
          for (let i = 0; i < d.phases.length - 1; i++) {
            const u = d.phases[i].until;
            if (u > d.fromYear && u < d.toYear) {
              const pt = document.createElement('i');
              pt.className = 'band-phase-tick';
              pt.style.left = `${(((u - d.fromYear) / span) * 100).toFixed(2)}%`;
              cell.appendChild(pt);
            }
          }
        }
        const seen = new Set();
        for (const m of d.milestones || []) {
          const my = this.clampYearToDynasty(d, m.year);
          const pct = Math.max(3, Math.min(97, Math.round(((my - d.fromYear) / span) * 100)));
          if (seen.has(pct)) continue;
          seen.add(pct);
          const dot = document.createElement('i');
          dot.className = 'band-ev-dot';
          dot.style.left = `${pct}%`;
          cell.appendChild(dot);
        }
        bands.appendChild(cell);
        const tick = document.createElement('span');
        tick.style.left = `${(this.bandOffsets[idx] * 100).toFixed(3)}%`;
        ticks.appendChild(tick);
      });
      const endTick = document.createElement('span');
      endTick.id = 'tick-present';
      endTick.style.left = '100%';
      ticks.appendChild(endTick);
      this._refreshBandLabels();
    }

    _refreshBandLabels() {
      const cells = $('dynasty-bands').children;
      const tickNodes = $('scrubber-ticks').children;
      this.dynasties.forEach((d, idx) => {
        const cell = cells[idx];
        if (cell) {
          const lbl = cell.querySelector('.band-label') || cell;
          lbl.textContent = this.dynastyBadge(d);
          const fullLabel = `${this.dynastyName(d)}（${this.formatSpan(d)}）`;
          cell.title = fullLabel;
          cell.setAttribute('aria-label', fullLabel);
        }
        const tk = tickNodes[idx];
        if (tk) {
          tk.textContent =
            d.fromYear <= 0
              ? this.locale === 'en'
                ? `${-d.fromYear} BCE`
                : `前${-d.fromYear}`
              : `${d.fromYear}`;
        }
      });
      const endTick = $('tick-present');
      if (endTick) endTick.textContent = this.uiStr('tick_now', this.locale === 'en' ? 'Now' : '今');
      this._fitBandLabels();
    }

    _fitBandLabels() {
      const cells = $('dynasty-bands')?.children;
      const tickNodes = $('scrubber-ticks')?.children;
      const endTick = $('tick-present');
      if (!cells || !tickNodes) return;
      const maxRight = endTick ? endTick.getBoundingClientRect().left - 4 : Infinity;
      let lastRight = -Infinity;
      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        cell.classList.remove('is-narrow');
        const lbl = cell.querySelector('.band-label');
        const narrow = lbl ? lbl.scrollWidth > cell.clientWidth - 4 : cell.scrollWidth > cell.clientWidth + 1;
        cell.classList.toggle('is-narrow', narrow);
        const tk = tickNodes[i];
        if (tk) {
          const rect = tk.getBoundingClientRect();
          const hide = rect.left < lastRight + 6 || rect.right > maxRight;
          tk.classList.toggle('is-hidden-tick', hide);
          if (!hide) lastRight = rect.right;
        }
      }
    }

    _syncScrubberUi() {
      const pct = this._yearToProgress(this.year) * 100;
      const handle = $('scrubber-handle');
      if (handle) handle.style.left = `${pct}%`;
      const d = this.dynasties[this.dynastyIdx];
      const bubble = $('scrubber-Bubble');
      const bubbleText = $('bubble-text');
      if (bubble && bubbleText) {
        const eraText = `${this.formatYear(this.year)} · ${this.formatEraLabel(this.year, d)}`;
        bubbleText.textContent = eraText;
        if (this.year >= 1368 && this.year < 1912) {
          const sp = this.data.resolveEraSpan(this.year, d);
          const templeZh = sp && sp[3];
          bubble.title = this.locale === 'en' || !templeZh ? eraText : `${eraText}（${templeZh}）`;
        } else {
          bubble.title = eraText;
        }
        const wrap = $('scrubber-rail-wrap');
        const railW = wrap ? wrap.clientWidth : 300;
        const bW = bubble.offsetWidth || 180;
        const handleX = (pct / 100) * railW;
        const maxLeft = Math.max(0, railW - bW);
        const leftPx = Math.max(0, Math.min(maxLeft, handleX - bW * 0.5));
        bubble.style.left = `${leftPx.toFixed(1)}px`;
        bubble.style.transform = 'none';
        const arrowX = Math.max(8, Math.min(bW - 8, handleX - leftPx));
        bubble.style.setProperty('--arrow-left', `${arrowX.toFixed(1)}px`);
      }
      const track = $('scrubber-track');
      if (track) track.setAttribute('aria-valuenow', String(this.year));
      const inpYear = $('inp-year');
      if (inpYear) inpYear.value = this.year === 0 ? 1 : this.year;
      const cells = $('dynasty-bands')?.children || [];
      Array.from(cells).forEach((el, idx) => el.classList.toggle('is-active', idx === this.dynastyIdx));
    }

    _syncChallengeScrubber(locked) {
      for (const id of ['act-autoplay', 'act-step-prev', 'act-step-next', 'inp-year']) {
        const el = $(id);
        if (el) el.disabled = Boolean(locked);
      }
    }
    syncChallengeScrubber(locked) {
      this._syncChallengeScrubber(locked);
    }
    syncImmersivePaneState() {
      this._syncImmersivePaneState();
    }
    syncMobileOverlayState() {
      this._syncMobileOverlayState();
    }

    /* ================= Year / rendering ================= */
    jumpToYear(targetYear, opts = {}) {
      let y = Math.max(this.minYear, Math.min(this.maxYear, Math.round(targetYear)));
      if (y === 0) y = this.year < 0 ? 1 : -1;
      const prevIdx = this.dynastyIdx;
      const prevSnapKey = this.activeSnapKey;
      this.year = y;
      this.dynastyIdx = this.data.findDynastyIndex(y);
      const cur = this.dynasties[this.dynastyIdx];
      const nextSnapKey = this.data.resolveSnapKey(cur, y);

      if (prevIdx !== this.dynastyIdx || !this.dom.grpSettlements.firstChild) {
        if (prevIdx !== this.dynastyIdx && !opts.fromBoot) this._clearQuickSearchInput();
        const prevSnap = this.lastRenderedSnap;
        this._renderDynasty(cur, prevSnap, opts);
        (UI().Panels).renderChronicle(this, cur, y);
      } else {
        if (nextSnapKey !== this.activeSnapKey) {
          const prevSnap = this.lastRenderedSnap;
          this.activeSnapKey = nextSnapKey;
          const snap = this.data.getSnapshot(y);
          this.renderer.renderSnapshot(snap, cur, { skipLegend: true });
          if (!this.playing && prevSnap && !opts.noGhost) this.renderer.renderGhostDiff(prevSnap, 'fade');
          this.renderer.renderLegendBox(snap);
        } else if (this.lastRenderedSnap) {
          this.renderer.renderLegendBox(this.lastRenderedSnap);
        }
        if (this._settlementMask(cur, y) !== this.activeSettlementMask) {
          this.renderer.renderSettlements(cur, y);
        }
        this.renderer.updateMilestoneStates(cur, y);
      }
      const hydro = this.data.getActiveHydro(y);
      const hydroMask = hydro && hydro.mask ? `${hydro.mask.rivers}|${hydro.mask.lakes}|${hydro.mask.labels}` : '';
      if (hydroMask !== this.activeHydroMask) {
        this.activeHydroMask = hydroMask;
        this.renderer.renderHydro(y);
      }
      this.renderer.renderCorridors(y);
      this._syncScrubberUi();
      if (this.activeMilestone && (this.activeMilestone.year !== y || this.activeMilestone.isAuto)) {
        (UI().Panels).closeMilestoneBalloon(this);
      }
      if (!this.activePerson) (UI().Panels).syncAutoMilestoneBalloon(this, cur);
      const genCard = $('genealogy-card');
      if (this.activeTrace && genCard && !genCard.classList.contains('is-hidden')) {
        this.openGenealogyAt(this.activeTrace[0], this.activeTrace[1], this.activeTraceLabel || null, {
          fromYearSync: true,
          preserveScroll: true,
        });
      }
      this._syncDocumentSeoMeta();
      if (!opts.fromBoot) this._writeInspectJson();
    }

    _settlementMask(dynasty, year) {
      const list = this.data.getSettlements(year) || [];
      const passes = dynasty.key === 'prc' ? [] : this.data.getPasses(year) || [];
      return `${dynasty.key}:${list.length}:${passes.length}:${list.map((s) => s.ancient).join(',')}`;
    }

    _renderDynasty(dynasty, prevSnap, opts = {}) {
      const snap = this.data.getSnapshot(this.year);
      this.lastRenderedSnap = snap;
      this.activeSnapKey = snap ? snap.snapKey : null;
      this.activeSettlementMask = this._settlementMask(dynasty, this.year);
      this.renderer.renderHydro(this.year);
      this.activeHydroMask = (() => {
        const hydro = this.data.getActiveHydro(this.year);
        return hydro && hydro.mask ? `${hydro.mask.rivers}|${hydro.mask.lakes}|${hydro.mask.labels}` : '';
      })();
      this.renderer.renderSnapshot(snap, dynasty);
      if (!this.playing && prevSnap && !opts.noGhost) this.renderer.renderGhostDiff(prevSnap, 'fade');
      this.renderer.renderCorridors(this.year);
      this.renderer.renderSettlements(dynasty, this.year);
      this.renderer.renderMilestones(dynasty, this.year);
    }

    previewStageGhost(snapKey) {
      const ref = this.data.getSnapshot(snapKey);
      if (ref) this.renderer.renderGhostDiff(ref, 'preview');
    }

    _clearQuickSearchInput() {
      const searchInp = $('inp-map-search');
      if (searchInp) {
        if (searchInp.value) searchInp.value = '';
        if (document.activeElement === searchInp) searchInp.blur();
      }
      const listEl = $('map-search-results');
      if (listEl) {
        listEl.classList.add('is-hidden');
        listEl.innerHTML = '';
      }
      const boxEl = $('map-search-box');
      if (boxEl) boxEl.classList.remove('is-expanded');
      this._searchResults = [];
      this._searchActiveIdx = -1;
    }

    /* ================= Timeline stepping / autoplay ================= */
    stepTimelineNode(dir) {
      if (this.challenge) return;
      this.stopAutoplay();
      if (this.activeCustomRoute) {
        this.stepCustomRoute(dir > 0 ? 1 : -1);
        return;
      }
      if (this.activePerson) {
        if (this.personTimer) {
          clearInterval(this.personTimer);
          this.personTimer = null;
        }
        this.stepPersonEvent(dir > 0 ? 1 : -1);
        return;
      }
      if (!this._timelineStepYears) {
        const yrs = new Set();
        for (const d of this.dynasties) {
          yrs.add(d.fromYear);
          yrs.add(d.focusYear);
          if (Array.isArray(d.phases)) {
            for (const ph of d.phases) {
              if (ph.until > d.fromYear && ph.until <= d.toYear) yrs.add(ph.until);
            }
          }
          for (const m of d.milestones || []) yrs.add(this.clampYearToDynasty(d, m.year));
        }
        this._timelineStepYears = Array.from(yrs).sort((a, b) => a - b);
      }
      const list = this._timelineStepYears;
      let targetY = this.year;
      if (dir > 0) {
        const nextY = list.find((y) => y > this.year);
        targetY = nextY !== undefined ? nextY : this.maxYear;
      } else {
        targetY = this.minYear;
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i] < this.year) {
            targetY = list[i];
            break;
          }
        }
      }
      this.jumpToYear(targetY);
      const nextDyn = this.dynasties[this.dynastyIdx];
      if (nextDyn && Array.isArray(nextDyn.milestones)) {
        const matched = nextDyn.milestones.filter(
          (m) => this.clampYearToDynasty(nextDyn, m.year) === this.year
        );
        if (matched.length && dir > 0) {
          this.openMilestoneBalloon(nextDyn, matched[matched.length - 1], { fromStep: true });
        }
      }
    }

    _updateAutoplayUi() {
      const btn = $('act-autoplay');
      if (!btn) return;
      const isPlaying = Boolean(this.playing || this.personTimer);
      btn.innerHTML = isPlaying ? SVG_ICONS.pause : SVG_ICONS.play;
      btn.classList.toggle('is-playing', isPlaying);
      btn.setAttribute('aria-pressed', String(isPlaying));
      btn.setAttribute('aria-label', isPlaying ? (this.locale === 'en' ? 'Pause' : '暂停') : this.locale === 'en' ? 'Play' : '播放');
      btn.title = this.locale === 'en' ? 'Autoplay / Pause (Space)' : '自动播放 / 暂停（空格）';
    }

    startAutoplay() {
      if (this.challenge) return;
      if (this.activePerson) {
        this.togglePersonAutoplay();
        return;
      }
      if (this.personTimer) {
        clearInterval(this.personTimer);
        this.personTimer = null;
      }
      this.playing = true;
      this.closeMilestoneBalloon();
      this._updateAutoplayUi();
      if (this.year >= this.maxYear) this.jumpToYear(this.minYear);
      this.playInterval = setInterval(() => {
        const cur = this.dynasties[this.dynastyIdx];
        const delta = Math.max(1, Math.round((cur.toYear - cur.fromYear) / 140));
        if (this.year >= this.maxYear) {
          this.stopAutoplay();
          return;
        }
        this.jumpToYear(this.year + delta, { noGhost: true });
      }, 280);
    }

    stopAutoplay() {
      this.playing = false;
      if (this.playInterval) {
        clearInterval(this.playInterval);
        this.playInterval = null;
      }
      if (this.personTimer) {
        clearInterval(this.personTimer);
        this.personTimer = null;
      }
      this._updateAutoplayUi();
      const cur = this.dynasties[this.dynastyIdx];
      if (cur) (UI().Panels).syncAutoMilestoneBalloon(this, cur);
    }

    toggleAutoplay() {
      if (this.playing || this.personTimer) this.stopAutoplay();
      else this.startAutoplay();
    }

    /* ================= Milestone balloon ================= */
    openMilestoneBalloon(dynasty, m, opts) {
      (UI().Panels).openMilestoneBalloon(this, dynasty, m, opts);
    }
    closeMilestoneBalloon() {
      (UI().Panels).closeMilestoneBalloon(this);
    }

    /* ================= Genealogy / trace ================= */
    openGenealogyAt(lng, lat, customLabel, opts = {}) {
      const genCard = $('genealogy-card');
      if (!genCard) return null;
      const fromYearSync = Boolean(opts.fromYearSync);
      this._dismissTraceOnboarding();
      const onCustomRouteStop = Boolean(opts.onCustomRouteStop || (this.activeCustomRoute && opts.onCustomRouteStop !== false));
      const isSamePlace =
        this.activeTrace &&
        Math.hypot(this.activeTrace[0] - lng, this.activeTrace[1] - lat) < 0.01;
      if (customLabel !== null && customLabel !== undefined) {
        this.activeTraceLabel = String(customLabel).trim();
      } else if (!isSamePlace) {
        this.activeTraceLabel = '';
      }
      if (this.activePerson) {
        if (this.personTimer) {
          clearInterval(this.personTimer);
          this.personTimer = null;
        }
        this.activePerson = null;
        this.activePersonEventIdx = -1;
        const vfPerson = $('viewport-frame');
        if (vfPerson) vfPerson.classList.remove('has-active-person');
        const kickerEl = $('txt-genealogy-kicker');
        if (kickerEl) kickerEl.textContent = this.uiStr('trace_kicker', '点地溯源 · 古今政区沿革');
        this._updateAutoplayUi();
      }
      const hoverTip = $('hover-tip');
      if (hoverTip) {
        hoverTip.classList.add('is-hidden');
        hoverTip.classList.remove('is-interactive');
      }
      if (window.innerWidth <= 900) {
        this.closeMilestoneBalloon();
        if (this.mobileChronicleOpen) this.toggleMobileChronicle(false);
      }
      const info = (UI().Panels).renderGenealogy(this, lng, lat, customLabel, {
        ...opts,
        onCustomRouteStop,
      });
      if (!info) return null;
      this._renderTracePin(lng, lat, onCustomRouteStop);
      if (!this.activeCustomRoute) {
        this.dom.grpJourney.innerHTML = '';
      } else if (this.activeCustomRoute) {
        (UI().RoutesQuiz).drawCustomRouteOverlay(this, this.activeCustomRoute);
      }
      this._syncImmersivePaneState();
      this._syncMobileOverlayState();
      if (!fromYearSync && !onCustomRouteStop) {
        const [sx, sy] = this.renderer.projector.toScreen(lng, lat);
        const cam = this.renderer.camera;
        if (window.innerWidth <= 900 && (sy > cam.y + cam.h * 0.34 || sy < cam.y + cam.h * 0.08)) {
          cam.y = sy - cam.h * 0.2;
          this.renderer.applyCamera(true);
        } else if (window.innerWidth > 900 && sx > cam.x + cam.w * 0.62) {
          cam.x = sx - cam.w * 0.38;
          this.renderer.applyCamera(true);
        } else {
          this.renderer.rescaleSvgTypography();
        }
      }
      this._syncDocumentSeoMeta();
      if (!fromYearSync) this._writeInspectJson();
      return info;
    }

    _renderTracePin(lng, lat, skip) {
      const grp = this.dom.grpGenealogy;
      if (!grp) return;
      grp.innerHTML = '';
      if (skip || !Number.isFinite(lng) || !Number.isFinite(lat)) return;
      const [sx, sy] = this.renderer.projector.toScreen(lng, lat);
      const g = svgNode('g', { 'data-x': sx.toFixed(1), 'data-y': sy.toFixed(1) }, grp);
      svgNode('circle', { class: 'trace-pin', r: 10 }, g);
      svgNode('circle', { class: 'trace-dot', r: 3.5 }, g);
      if (this.activeTraceLabel) {
        const lbl = svgNode('text', { class: 'trace-pin-label', x: '0', y: '22', 'text-anchor': 'middle' }, g);
        lbl.textContent = this.locale === 'en' ? this.trTerm(this.activeTraceLabel) : this.activeTraceLabel;
      }
      this.renderer.rescaleSvgTypography();
    }

    _panToward(lng, lat) {
      const [tx, ty] = this.renderer.projector.toScreen(lng, lat);
      const c = this.renderer.camera;
      const isMobile = window.innerWidth <= 900;
      const genOpen = Boolean($('genealogy-card') && !$('genealogy-card').classList.contains('is-hidden'));
      const xFrac = !isMobile && genOpen ? 0.38 : 0.5;
      const yFrac = isMobile && genOpen ? 0.21 : 0.45;
      const out =
        tx < c.x + c.w * 0.14 ||
        tx > c.x + c.w * 0.86 ||
        ty < c.y + c.h * 0.14 ||
        ty > c.y + c.h * 0.86;
      if (!out) {
        this.renderer.positionMilestoneBalloon();
        return;
      }
      const w = Math.min(c.w, isMobile ? 290 : 380);
      const h = w * (c.h / c.w);
      this.renderer.animateCameraTo({ x: tx - w * xFrac, y: ty - h * yFrac, w, h }, 420);
    }

    closeGenealogyCard() {
      (UI().Panels).closeGenealogyCard(this);
      this._syncImmersivePaneState();
      this._syncMobileOverlayState();
    }

    /* ================= Person chronicle ================= */
    resolvePerson(personOrQuery) {
      if (!personOrQuery) return null;
      if (typeof personOrQuery === 'object' && personOrQuery.zh) return personOrQuery;
      const raw = String(personOrQuery).trim();
      if (!raw) return null;
      const p = this.data.resolvePerson(raw, this.locale);
      if (p) return p;
      const j = (this.data.getJourneys() || []).find((item) => item.key === raw.toLowerCase());
      if (j) return this._profileFromJourney(j);
      return null;
    }

    _profileFromJourney(j) {
      const years = (j.stops || []).map((s) => s.year).filter((y) => Number.isFinite(y));
      return {
        key: j.key,
        zh: j.shortZh || j.titleZh || j.key,
        en: j.shortEn || j.titleEn || j.key,
        courtesyZh: j.titleZh || '',
        courtesyEn: j.titleEn || '',
        dynastyKey: j.dynastyKey || null,
        span: years.length ? [Math.min(...years), Math.max(...years)] : [-403, 2026],
        aliases: [],
        tokens: [],
        journeyKey: j.key,
      };
    }

    openPersonChronicle(personOrQuery, initialIdx = -1) {
      const profile = this.resolvePerson(personOrQuery);
      if (!profile) return false;
      const events = this.data.collectPersonEvents(profile, this.locale);
      if (!events.length) return false;
      this._dismissTraceOnboarding();
      this.stopAutoplay();
      if (this.challenge) (UI().RoutesQuiz).stopChallenge(this, true);
      this.clearCustomRoute();
      this.closeMilestoneBalloon();
      this.activeTrace = null;
      this.activeTraceLabel = '';
      this.activeReturnPerson = null;
      this.activeGenealogy = null;
      if (this.dom.grpGenealogy) this.dom.grpGenealogy.innerHTML = '';
      this.activePerson = { profile, events };
      this.activePersonEventIdx = initialIdx >= 0 && initialIdx < events.length ? initialIdx : -1;
      const cardEl = $('genealogy-card');
      if (cardEl) cardEl.classList.remove('is-hidden');
      const vf = $('viewport-frame');
      if (vf) vf.classList.add('has-active-genealogy', 'has-active-person');
      this._syncImmersivePaneState();
      const anchorEv = this.activePersonEventIdx >= 0 ? events[this.activePersonEventIdx] : events[0];
      if (anchorEv) this.jumpToYear(this.clampYearToDynasty(anchorEv.dynasty, anchorEv.year));
      (UI().RoutesQuiz).renderPersonJourney(this);
      (UI().Panels).renderPersonChronicle(this, profile, events, this.activePersonEventIdx);
      this._syncMobileOverlayState();
      this._syncDocumentSeoMeta();
      if (this.activePersonEventIdx >= 0) this._flyToPersonEvent(events[this.activePersonEventIdx]);
      else this._framePersonOverview();
      this._writeInspectJson();
      return true;
    }

    openJourneyAsPerson(journeyKey, stopIdx = -1) {
      if (!this.openPersonChronicle(journeyKey, -1)) return false;
      if (stopIdx >= 0 && this.activePerson && this.activePerson.events.length) {
        const matchIdx = this.activePerson.events.findIndex((ev) => ev.journeyStopIdx === stopIdx);
        const targetIdx = matchIdx >= 0 ? matchIdx : Math.min(this.activePerson.events.length - 1, stopIdx);
        this.selectPersonEvent(targetIdx, true);
      }
      return true;
    }

    togglePersonAutoplay() {
      if (!this.activePerson || !this.activePerson.events.length) return;
      if (this.personTimer) {
        clearInterval(this.personTimer);
        this.personTimer = null;
        this._updateAutoplayUi();
        return;
      }
      if (this.playing) this.stopAutoplay();
      if (this.activePersonEventIdx < 0) this.selectPersonEvent(0, true);
      this.personTimer = setInterval(() => {
        if (!this.activePerson || this.activePersonEventIdx + 1 >= this.activePerson.events.length) {
          clearInterval(this.personTimer);
          this.personTimer = null;
          this._updateAutoplayUi();
          return;
        }
        this.selectPersonEvent(this.activePersonEventIdx + 1, true);
      }, 2600);
      this._updateAutoplayUi();
    }

    selectPersonEvent(idx, panCamera = true) {
      if (!this.activePerson || !this.activePerson.events.length) return;
      const events = this.activePerson.events;
      if (idx < 0) {
        this.activePersonEventIdx = -1;
        (UI().RoutesQuiz).renderPersonJourney(this);
        (UI().Panels).renderPersonChronicle(this, this.activePerson.profile, events, -1);
        if (panCamera) this._framePersonOverview();
        return;
      }
      const clamped = Math.max(0, Math.min(events.length - 1, idx));
      this.activePersonEventIdx = clamped;
      const ev = events[clamped];
      this.closeMilestoneBalloon();
      this.jumpToYear(this.clampYearToDynasty(ev.dynasty, ev.year));
      (UI().RoutesQuiz).renderPersonJourney(this);
      (UI().Panels).renderPersonChronicle(this, this.activePerson.profile, events, clamped);
      if (panCamera) this._flyToPersonEvent(ev);
      this._writeInspectJson();
    }

    stepPersonEvent(delta) {
      if (!this.activePerson || !this.activePerson.events.length) return;
      const len = this.activePerson.events.length;
      const nextIdx =
        this.activePersonEventIdx < 0
          ? delta >= 0
            ? 0
            : len - 1
          : (this.activePersonEventIdx + delta + len) % len;
      this.selectPersonEvent(nextIdx, true);
    }

    _flyToPersonEvent(ev) {
      if (!ev || !ev.coord) return;
      const [tx, ty] = this.renderer.projector.toScreen(ev.coord[0], ev.coord[1]);
      const aspect = this.renderer.getViewportAspect();
      const isDesktop = window.innerWidth > 900;
      const c = this.renderer.camera;
      if (!isDesktop) {
        const visTop = this._personVisibleTopFrac();
        const w = Math.max(320, Math.min(c.w, 460));
        const h = w * aspect;
        this.renderer.animateCameraTo({ x: tx - w * 0.5, y: ty - h * (visTop * 0.5), w, h }, 460);
        return;
      }
      const w = Math.max(340, Math.min(c.w, 500));
      const h = w * aspect;
      this.renderer.animateCameraTo({ x: tx - w * 0.38, y: ty - h * 0.48, w, h }, 460);
    }

    _personVisibleTopFrac() {
      if (window.innerWidth > 900) return 1;
      const vf = $('viewport-frame');
      const cardEl = $('genealogy-card');
      if (vf && cardEl) {
        const vfRect = vf.getBoundingClientRect();
        const cRect = cardEl.getBoundingClientRect();
        if (!cardEl.classList.contains('is-hidden') && vfRect.height > 80 && cRect.top > vfRect.top + vfRect.height * 0.2) {
          return Math.max(0.38, Math.min(0.9, (cRect.top - vfRect.top - 10) / vfRect.height));
        }
      }
      return 0.56;
    }

    _framePersonOverview() {
      if (!this.activePerson || !this.activePerson.events.length) return;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const ev of this.activePerson.events) {
        const [sx, sy] = this.renderer.projector.toScreen(ev.coord[0], ev.coord[1]);
        minX = Math.min(minX, sx);
        maxX = Math.max(maxX, sx);
        minY = Math.min(minY, sy);
        maxY = Math.max(maxY, sy);
      }
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const aspect = this.renderer.getViewportAspect();
      const isDesktop = window.innerWidth > 900;
      if (!isDesktop) {
        const visTop = this._personVisibleTopFrac();
        const avail = Math.max(0.32, visTop - 0.1);
        const midFrac = 0.055 + avail * 0.5;
        const effAspect = Math.max(0.34, aspect * avail);
        const spanW = Math.max(maxX - minX + 125, (maxY - minY + 86) / effAspect) * 1.12;
        const w = Math.max(300, Math.min(1380, spanW));
        const h = w * aspect;
        this.renderer.animateCameraTo({ x: cx - w * 0.5, y: cy - h * midFrac, w, h }, 460);
        return;
      }
      const spanW = Math.max((maxX - minX + 115) / 0.45, (maxY - minY + 115) / (aspect * 0.84)) * 1.06;
      const w = Math.max(340, Math.min(1060, spanW));
      const h = w * aspect;
      this.renderer.animateCameraTo(
        {
          x: Math.max(-160, Math.min(1000 - w * 0.55, cx - w * 0.475)),
          y: Math.max(-110, Math.min(700 - h + 130, cy - h * 0.46)),
          w,
          h,
        },
        460
      );
    }

    /* ================= Custom multi-stop route ================= */
    renderCustomRoute(stops, explicitZoom) {
      if (!Array.isArray(stops) || stops.length < 2) return;
      this.closeMilestoneBalloon();
      if (this.activeCustomRoute !== stops) {
        this.closeGenealogyCard();
        this.customRouteStopIdx = -1;
      }
      this.activeCustomRoute = stops;
      this.activePerson = null;
      this.activeTrace = null;
      this._removeTraceCue();
      const bounds = (UI().RoutesQuiz).drawCustomRouteOverlay(this, stops);
      if (!bounds) return;
      (UI().RoutesQuiz).renderCustomRouteCard(this);
      const { minX, minY, maxX, maxY } = bounds;
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const aspect = this.renderer.getViewportAspect();
      const isDesktop = window.innerWidth > 900;
      const hasZoom = explicitZoom !== undefined && explicitZoom !== null && explicitZoom !== '' && !Number.isNaN(Number(explicitZoom));
      if (!isDesktop) {
        const spanW = Math.max(maxX - minX + 140, (maxY - minY + 96) / Math.max(0.36, aspect * 0.5)) * 1.14;
        const w = hasZoom ? 1000 / Math.max(1, Math.min(8, Number(explicitZoom))) : Math.max(260, Math.min(1380, spanW));
        const h = w * aspect;
        this.renderer.camera = { x: cx - w * 0.5, y: cy - h * 0.28, w, h };
        this.renderer.applyCamera(true);
      } else {
        const spanW = Math.max(maxX - minX + 140, (maxY - minY + 130) / aspect) * 1.25;
        const w = hasZoom ? 1000 / Math.max(1, Math.min(8, Number(explicitZoom))) : Math.max(260, Math.min(920, spanW));
        const h = w * aspect;
        this.renderer.camera = {
          x: Math.max(-140, Math.min(1000 - w + 140, cx - w * 0.5)),
          y: Math.max(-100, Math.min(700 - h + 120, cy - h * 0.5 + h * 0.05)),
          w,
          h,
        };
        this.renderer.applyCamera(true);
      }
      this._syncImmersivePaneState();
      this._syncMobileOverlayState();
      this._writeInspectJson();
    }

    clearCustomRoute() {
      if (!this.activeCustomRoute) return;
      this.activeCustomRoute = null;
      this.customRouteStopIdx = -1;
      if (this.dom.grpJourney && !this.activePerson) this.dom.grpJourney.innerHTML = '';
      const card = $('journey-card');
      if (card) {
        card.classList.add('is-hidden');
        card.classList.remove('is-custom-route');
        card.innerHTML = '';
      }
      const vf = $('viewport-frame');
      if (vf) vf.classList.remove('has-active-journey');
      this._syncImmersivePaneState();
      this._syncMobileOverlayState();
    }

    selectCustomRouteStop(idx, panCamera = true) {
      if (!Array.isArray(this.activeCustomRoute) || !this.activeCustomRoute.length) return;
      const stops = this.activeCustomRoute;
      const clampedIdx = Math.max(0, Math.min(stops.length - 1, idx));
      this.customRouteStopIdx = clampedIdx;
      const st = stops[clampedIdx];
      if (!st) return;
      if (st.year !== undefined && st.year !== this.year) this.jumpToYear(st.year);
      (UI().RoutesQuiz).drawCustomRouteOverlay(this, stops);
      if (panCamera && st.lng !== undefined && st.lat !== undefined) {
        const [tx, ty] = this.renderer.projector.toScreen(st.lng, st.lat);
        const aspect = this.renderer.getViewportAspect();
        const w = Math.max(320, Math.min(this.renderer.camera.w, 480));
        const h = w * aspect;
        const isDesktop = window.innerWidth > 900;
        const xFrac = isDesktop ? 0.38 : 0.5;
        const yFrac = isDesktop ? 0.44 : 0.3;
        this.renderer.animateCameraTo({ x: tx - w * xFrac, y: ty - h * yFrac, w, h }, 420);
      }
      this.openGenealogyAt(st.lng, st.lat, st.query || st.name, { onCustomRouteStop: true });
      (UI().RoutesQuiz).renderCustomRouteCard(this);
    }

    stepCustomRoute(delta) {
      if (!Array.isArray(this.activeCustomRoute) || !this.activeCustomRoute.length) return;
      const len = this.activeCustomRoute.length;
      const base = this.customRouteStopIdx < 0 ? (delta > 0 ? -1 : 0) : this.customRouteStopIdx;
      const nextIdx = (base + delta + len) % len;
      this.selectCustomRouteStop(nextIdx, true);
    }

    /* ================= Locate / inspect ================= */
    _inspectCoord(lng, lat, d, snap) {
      const isEn = this.locale === 'en';
      const hit = this.data.hitTestAt(lng, lat, snap);
      const polity = hit.polity ? this.trTerm(hit.polity.title) : null;
      const regions = (hit.regions || []).map((r) => this.trTerm(r.title));
      const prefectures = (hit.prefectures || []).map((r) => this.trTerm(r.title));
      const modern = this.data.resolveModernLocationAt(lng, lat);
      const near = this.data.nearestSettlement((d && d.settlements) || [], lng, lat, 170);
      const nearCity = near
        ? {
            ancient: isEn ? this.trTerm(near.item.ancient) : near.item.ancient,
            modern: isEn ? this.trModernCity(near.item.modern || '') : near.item.modern || '',
            distanceKm: Math.round(near.km),
            ...(near.item.isCapital ? { isCapital: true } : {}),
            ...(near.item.remark ? { remark: isEn ? this.trTerm(near.item.remark) : near.item.remark } : {}),
          }
        : null;
      const passHit = this.data.findNearbyPass(lng, lat, 30);
      const closest = this.data.nearestSettlement(this.data.getCanonicalPlaces(), lng, lat, 160);
      const matchedPass = passHit && !(closest && closest.km < passHit.km) ? passHit.pass : null;
      const identityModern =
        closest && closest.item && closest.km <= 25 ? closest.item.modern || '' : '';
      const lore = this.data.resolvePlaceLoreBanner(
        lng,
        lat,
        matchedPass,
        identityModern,
        null,
        this.locale
      );
      return {
        polity,
        regions,
        prefectures,
        modernProvince: modern.inModernChina ? this.trTerm(modern.modernTitle) : null,
        nearestCity: nearCity,
        lore,
      };
    }

    inspect(opts = {}) {
      const { year, place, lng, lat, zoom, person, stop } = opts || {};
      const isEn = this.locale === 'en';
      const personProfile = person ? this.resolvePerson(person) : null;
      const personEvents = personProfile ? this.data.collectPersonEvents(personProfile, this.locale) : [];
      const stopIdx = stop !== undefined && stop !== null && stop !== '' && !Number.isNaN(Number(stop)) ? Number(stop) : -1;
      const activePersonEv = personEvents.length ? personEvents[stopIdx >= 0 && stopIdx < personEvents.length ? stopIdx : 0] : null;
      const personPayload = personProfile && personEvents.length ? {
        key: personProfile.key,
        zh: personProfile.zh,
        en: personProfile.en,
        courtesyZh: personProfile.courtesyZh || '',
        courtesyEn: personProfile.courtesyEn || '',
        span: personProfile.span,
        stop: stopIdx,
        totalEvents: personEvents.length,
        events: personEvents.map((ev, i) => ({
          index: i,
          year: ev.year,
          dynasty: isEn ? this.dynastyName(ev.dynasty) : ev.dynasty.title,
          site: isEn ? ev.siteEn || this.trTerm(ev.siteZh) : ev.siteZh,
          modern: isEn ? ev.modernEn || this.trModernCity(ev.modernZh || '') : ev.modernZh || '',
          coord: ev.coord,
          text: isEn ? ev.textEn : ev.textZh,
          ...(ev.quoteZh || ev.quoteEn ? { quote: isEn ? ev.quoteEn || ev.quoteZh : ev.quoteZh || ev.quoteEn } : {}),
        })),
      } : null;

      const yearList = this.data.parseYearList(year);
      const yr = yearList.length
        ? yearList[0]
        : activePersonEv
          ? this.clampYearToDynasty(activePersonEv.dynasty, activePersonEv.year)
          : this.year;
      const d = this.dynasties[this.data.findDynastyIndex(yr)] || this.dynasties[0];
      const snapKey = this.data.resolveSnapKey(d, yr);
      const snap = this.data.getSnapshot(snapKey) || { polities: [], regions: [], prefectures: [] };
      const placeTokens = this.data.parsePlaceTokens(place, year);

      if (placeTokens.length >= 2) {
        const route = [];
        let totalKm = 0;
        for (const tok of placeTokens) {
          const r = this.data.resolvePlace(tok.place, tok.year);
          if (!r) continue;
          const sd = this.dynasties[this.data.findDynastyIndex(tok.year)] || d;
          const sSnapKey = this.data.resolveSnapKey(sd, tok.year);
          const sSnap = this.data.getSnapshot(sSnapKey) || snap;
          const info = this._inspectCoord(r.lng, r.lat, sd, sSnap);
          const prev = route.length ? route[route.length - 1] : null;
          const segKm = prev ? Math.round(this.renderer.projector.greatCircleKm(prev.coord, [r.lng, r.lat])) : 0;
          totalKm += segKm;
          const cleanPlace = /[<>]/.test(String(tok.place || '')) ? r.name : tok.place;
          route.push({
            step: route.length + 1,
            year: tok.year,
            era: this.formatEraLabel(tok.year, sd, [r.lng, r.lat]),
            dynasty: isEn ? this.dynastyName(sd) : sd.title,
            place: cleanPlace,
            resolvedName: isEn ? this.trTerm(r.name) : r.name,
            modern: isEn ? this.trModernCity(r.modern || '') : r.modern || '',
            coord: [Number(r.lng.toFixed(4)), Number(r.lat.toFixed(4))],
            distanceFromPrevKm: segKm,
            ...info,
          });
        }
        if (route.length >= 2) {
          const first = route[0];
          const isMultiYear = new Set(route.map((s) => s.year)).size > 1;
          const params = new URLSearchParams();
          params.set('year', isMultiYear ? route.map((s) => s.year).join(',') : String(first.year));
          params.set('place', route.map((s) => s.place).join(','));
          if (isEn) params.set('lang', 'en');
          const basePath = `${location.origin}${location.pathname}`;
          return {
            year: first.year,
            years: route.map((s) => s.year),
            era: this.formatEraLabel(first.year, d, first.coord),
            dynasty: { key: d.key, title: isEn ? this.dynastyName(d) : d.title, seat: this.dynastySeat(d), span: [d.fromYear, d.toYear] },
            place: route.map((s) => s.place).join(','),
            coord: first.coord,
            zoom: Number((1000 / this.renderer.camera.w).toFixed(2)),
            polity: first.polity,
            regions: first.regions,
            prefectures: first.prefectures,
            modernProvince: first.modernProvince,
            nearestCity: first.nearestCity,
            route,
            routeDistanceKm: totalKm,
            url: `${basePath}?${params.toString()}`,
          };
        }
      }

      const singlePlace = placeTokens.length === 1 ? placeTokens[0].place : place;
      const singleYear = placeTokens.length === 1 ? placeTokens[0].year : yr;
      const hasExplicitCoord =
        lng !== undefined && lat !== undefined && lng !== '' && lat !== '' && !Number.isNaN(Number(lng)) && !Number.isNaN(Number(lat));
      const resolved = !hasExplicitCoord && singlePlace ? this.data.resolvePlace(singlePlace, singleYear) : null;
      const cLng = hasExplicitCoord ? Number(lng) : resolved ? resolved.lng : activePersonEv ? activePersonEv.coord[0] : null;
      const cLat = hasExplicitCoord ? Number(lat) : resolved ? resolved.lat : activePersonEv ? activePersonEv.coord[1] : null;
      const hasCoord = cLng !== null && cLat !== null;
      const info = hasCoord
        ? this._inspectCoord(cLng, cLat, d, snap)
        : { polity: null, regions: [], prefectures: [], modernProvince: null, nearestCity: null };
      const targetZoom = Math.max(1, Math.min(8, Number(zoom) || (resolved && resolved.zoom) || (hasCoord ? 2.5 : 1000 / this.renderer.camera.w)));
      const rawPlaceStr = singlePlace ? String(singlePlace).trim() : '';
      const placeLabel = rawPlaceStr && !/[<>]/.test(rawPlaceStr) ? rawPlaceStr : resolved ? resolved.name : rawPlaceStr.replace(/[<>]/g, '').trim();
      const params = new URLSearchParams();
      if (year !== undefined && year !== null && year !== '') params.set('year', String(singleYear));
      else if (!personPayload) params.set('year', String(singleYear));
      if (personPayload) {
        params.set('person', personPayload.key);
        if (stopIdx >= 0) params.set('stop', String(stopIdx));
      }
      if (placeLabel) params.set('place', placeLabel);
      if (hasExplicitCoord) {
        params.set('lng', Number(cLng).toFixed(2));
        params.set('lat', Number(cLat).toFixed(2));
      }
      if (zoom !== undefined) params.set('zoom', Number(targetZoom.toFixed(2)));
      if (isEn) params.set('lang', 'en');
      const basePath = `${location.origin}${location.pathname}`;
      return {
        year: singleYear,
        era: this.formatEraLabel(singleYear, d, hasCoord ? [cLng, cLat] : null),
        dynasty: { key: d.key, title: isEn ? this.dynastyName(d) : d.title, seat: this.dynastySeat(d), span: [d.fromYear, d.toYear] },
        place: placeLabel || null,
        resolvedName: resolved
          ? isEn
            ? this.trTerm(resolved.name)
            : resolved.name
          : activePersonEv
            ? isEn
              ? activePersonEv.siteEn || this.trTerm(activePersonEv.siteZh)
              : activePersonEv.siteZh
            : null,
        modern: resolved
          ? isEn
            ? this.trModernCity(resolved.modern || '')
            : resolved.modern || ''
          : activePersonEv
            ? activePersonEv.modernEn || this.trModernCity(activePersonEv.modernZh || '')
            : null,
        coord: hasCoord ? [Number(cLng.toFixed(4)), Number(cLat.toFixed(4))] : null,
        zoom: Number(targetZoom.toFixed(2)),
        ...info,
        route: null,
        routeDistanceKm: 0,
        ...(personPayload ? { person: personPayload } : {}),
        url: `${basePath}?${params.toString()}`,
      };
    }

    locate(opts = {}) {
      const { year, place, lng, lat, zoom } = opts || {};
      this.stopAutoplay();
      const placeTokens = this.data.parsePlaceTokens(place, year);
      const yearList = this.data.parseYearList(year);
      const initialYear = placeTokens.length ? placeTokens[0].year : yearList.length ? yearList[0] : undefined;
      if (initialYear !== undefined) this.jumpToYear(initialYear);
      if (placeTokens.length >= 2) {
        const stops = placeTokens
          .map((tok) => {
            const r = this.data.resolvePlace(tok.place, tok.year);
            if (!r) return null;
            const cleanQuery = /[<>]/.test(String(tok.place || '')) ? r.name : tok.place;
            return { query: cleanQuery, year: tok.year, ...r };
          })
          .filter(Boolean);
        if (stops.length >= 2) {
          this.renderCustomRoute(stops, zoom);
          const res = this.inspect({ year, place, zoom });
          this._writeInspectJson();
          return res;
        }
      }
      if (this.activeCustomRoute) this.clearCustomRoute();
      const singlePlace = placeTokens.length === 1 ? placeTokens[0].place : place;
      const hasExplicitCoord =
        lng !== undefined && lat !== undefined && lng !== '' && lat !== '' && !Number.isNaN(Number(lng)) && !Number.isNaN(Number(lat));
      const resolved = !hasExplicitCoord && singlePlace ? this.data.resolvePlace(singlePlace, this.year) : null;
      const targetLng = hasExplicitCoord ? Number(lng) : resolved ? resolved.lng : null;
      const targetLat = hasExplicitCoord ? Number(lat) : resolved ? resolved.lat : null;
      if (targetLng !== null && targetLat !== null) {
        const z = Math.max(1, Math.min(8, Number(zoom) || (resolved && resolved.zoom) || 2.5));
        const w = 1000 / z;
        const h = w * this.renderer.getViewportAspect();
        const [tx, ty] = this.renderer.projector.toScreen(targetLng, targetLat);
        const isDesktop = window.innerWidth > 900;
        const xFrac = isDesktop ? 0.36 : 0.5;
        const yFrac = isDesktop ? 0.48 : 0.21;
        this.renderer.camera = { x: tx - w * xFrac, y: ty - h * yFrac, w, h };
        this.renderer.applyCamera();
        this.closeMilestoneBalloon();
        const rawTrim = singlePlace ? String(singlePlace).replace(/[<>]/g, '').trim() : '';
        const pinLabel = rawTrim || (resolved ? resolved.name : '');
        this.openGenealogyAt(targetLng, targetLat, pinLabel);
      } else if (zoom !== undefined && zoom !== null && zoom !== '' && !Number.isNaN(Number(zoom))) {
        const z = Math.max(1, Math.min(8, Number(zoom)));
        const w = 1000 / z;
        const h = w * this.renderer.getViewportAspect();
        this.renderer.camera = { ...this.renderer.camera, w, h };
        this.renderer.applyCamera();
      }
      const res = this.inspect({ year: this.year, place: singlePlace, lng: targetLng !== null ? targetLng : undefined, lat: targetLat !== null ? targetLat : undefined, zoom });
      this._writeInspectJson();
      return res;
    }

    resolvePlace(place, year) {
      return this.data.resolvePlace(place, year === undefined ? this.year : year);
    }

    _writeInspectJson() {
      if (!this._queryRestored) return;
      const q = new URLSearchParams(location.search);
      if (!(q.has('year') || q.has('place') || (q.has('lng') && q.has('lat')) || q.has('person') || q.has('journey'))) return;
      let node = $('atlas-inspect-json');
      if (!node) {
        node = document.createElement('script');
        node.id = 'atlas-inspect-json';
        node.type = 'application/json';
        document.body.appendChild(node);
      }
      const personKey = this.activePerson ? this.activePerson.profile.key : q.get('person') || q.get('journey') || undefined;
      const stopIdx = this.activePerson && this.activePersonEventIdx >= 0 ? this.activePersonEventIdx : q.has('stop') ? Number(q.get('stop')) : -1;
      node.textContent = JSON.stringify(
        this.inspect({
          year: q.has('year') ? q.get('year') : undefined,
          place: q.get('place') || '',
          lng: q.has('lng') ? Number(q.get('lng')) : undefined,
          lat: q.has('lat') ? Number(q.get('lat')) : undefined,
          zoom: q.has('zoom') ? Number(q.get('zoom')) : undefined,
          person: personKey,
          stop: stopIdx,
        })
      );
    }

    _restoreFromQuery() {
      const q = new URLSearchParams(location.search);
      this._queryRestored = true;
      if (q.has('terrain')) {
        const tv = q.get('terrain');
        this.renderer.toggleTerrain(tv !== '0' && tv !== 'false');
      }
      if (q.has('person') || q.has('journey')) {
        const stopIdx = q.has('stop') ? Number(q.get('stop')) : -1;
        if (q.has('year')) {
          const ys = this.data.parseYearList(q.get('year'));
          if (ys.length) this.jumpToYear(ys[0]);
        }
        if (q.has('person')) {
          this.openPersonChronicle(q.get('person'), Number.isNaN(stopIdx) ? -1 : stopIdx);
        } else {
          this.openJourneyAsPerson(q.get('journey'), Number.isNaN(stopIdx) ? -1 : stopIdx);
        }
        this._writeInspectJson();
        return;
      }
      if (q.has('place') || (q.has('lng') && q.has('lat'))) {
        this.locate({
          year: q.has('year') ? q.get('year') : undefined,
          place: q.get('place') || '',
          lng: q.has('lng') ? Number(q.get('lng')) : undefined,
          lat: q.has('lat') ? Number(q.get('lat')) : undefined,
          zoom: q.has('zoom') ? Number(q.get('zoom')) : undefined,
        });
      } else {
        if (q.has('year')) {
          const yList = this.data.parseYearList(q.get('year'));
          if (yList.length) this.jumpToYear(yList[0]);
        }
        if (q.has('zoom') || q.has('center')) {
          const z = Math.max(1, Math.min(8, Number(q.get('zoom')) || 1000 / this.renderer.camera.w));
          const w = 1000 / z;
          const h = w * this.renderer.getViewportAspect();
          let x = this.renderer.camera.x;
          let y = this.renderer.camera.y;
          if (q.has('center')) {
            const [clng, clat] = q.get('center').split(',').map(Number);
            if (!Number.isNaN(clng) && !Number.isNaN(clat)) {
              const [tx, ty] = this.renderer.projector.toScreen(clng, clat);
              x = tx - w * 0.5;
              y = ty - h * 0.5;
            }
          }
          this.renderer.camera = { x, y, w, h };
          this.renderer.applyCamera();
        }
        if (q.has('trace')) {
          const parts = q.get('trace').split(',').map(Number);
          if (parts.length >= 2 && !Number.isNaN(parts[0]) && !Number.isNaN(parts[1])) {
            this.openGenealogyAt(parts[0], parts[1]);
          }
        }
      }
      if (q.has('q')) {
        const rawQ = (q.get('q') || '').trim();
        if (rawQ) {
          const inp = $('inp-map-search');
          if (inp) inp.value = rawQ;
          setTimeout(() => {
            const hits = this.data.search(rawQ, { year: this.year, lang: this.locale, limit: 12 });
            if (hits && hits.length) this._selectSearchResult(hits[0]);
          }, 60);
        }
      }
      if (q.has('quiz')) {
        this._paneAutoCollapsed = true;
        this.toggleChroniclePane(true);
        setTimeout(() => (UI().RoutesQuiz).startChallenge(this, { preferCurrentDynasty: q.has('year') }), 120);
      }
      this._writeInspectJson();
    }

    /* ================= Search ================= */
    _attachSearch() {
      const searchInp = $('inp-map-search');
      const searchList = $('map-search-results');
      if (!searchInp || !searchList) return;
      const kindLabel = () => ({
        person: this.locale === 'en' ? 'Figure' : '人物',
        quiz: this.locale === 'en' ? 'Quiz' : '雅集',
        dynasty: this.locale === 'en' ? 'Dynasty' : '朝代',
        era: this.locale === 'en' ? 'Era' : '纪年',
        city: this.locale === 'en' ? 'City' : '古城',
        pass: this.locale === 'en' ? 'Pass' : '雄关',
        gazetteer: this.locale === 'en' ? 'Landmark' : '名胜',
        prefecture: this.locale === 'en' ? 'Prefecture' : '州府',
        region: this.locale === 'en' ? 'Circuit/Prov' : '大区',
        event: this.locale === 'en' ? 'Event' : '史事',
      });
      const esc = escHtml;
      const renderDropdown = () => {
        const q = searchInp.value.trim();
        if (!q) {
          const showcaseOrder = ['sushi', 'zhugeliang', 'huoqubing', 'libai', 'caocao', 'xinqiji', 'xuanzang', 'wangyangming', 'zhangqian', 'dufu'];
          const profiles = this.data.getPersonProfiles();
          const pool = showcaseOrder.map((k) => profiles.find((p) => p.key === k)).filter(Boolean);
          const p = pool.length ? pool[this._showcaseIdx % pool.length] : null;
          const quizItem = (this.data.getSearchIndex ? this.data.getSearchIndex() : []).find((item) => item.kind === 'quiz');
          this._searchResults = p ? [{ kind: 'person', personProfile: p, titleZh: p.zh, subZh: p.courtesyZh, titleEn: p.en, subEn: p.courtesyEn, dynasty: this.dynastyByKey(p.dynastyKey) || this.dynasties[0] }] : [];
          this._searchActiveIdx = -1;
          searchList.innerHTML = '';
          if (p) {
            const li = document.createElement('li');
            li.className = 'sr-showcase-row';
            const mainText = this.locale === 'en' ? p.en : p.zh;
            const subText = (this.locale === 'en' ? p.courtesyEn : p.courtesyZh) || '';
            const egLabel = this.locale === 'en' ? 'e.g.' : '示例';
            const tagText = `${this.dynastyBadge(this.dynastyByKey(p.dynastyKey) || this.dynasties[0])} · ${kindLabel().person}`;
            li.innerHTML =
              `<div><span class="sr-eg-pill">${egLabel}</span><span class="sr-main">${esc(mainText)}</span>${subText ? `<span class="sr-sub">${esc(subText)}</span>` : ''}</div>` +
              `<span class="sr-right-meta"><span class="sr-tag">${esc(tagText)}</span><button type="button" class="sr-cycle-btn" title="${this.locale === 'en' ? 'Try another figure' : '换一位人物示例'}" aria-label="next">↻</button></span>`;
            const cycleBtn = li.querySelector('.sr-cycle-btn');
            if (cycleBtn) {
              cycleBtn.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
              });
              cycleBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this._showcaseIdx = (this._showcaseIdx + 1) % pool.length;
                renderDropdown();
                searchInp.focus();
              });
            }
            li.addEventListener('mousedown', (e) => {
              e.preventDefault();
              searchList.classList.add('is-hidden');
              this.openPersonChronicle(p, -1);
              searchInp.blur();
            });
            searchList.appendChild(li);
          }
          const guideLi = document.createElement('li');
          guideLi.className = 'sr-search-guide';
          guideLi.setAttribute('role', 'presentation');
          const tryLabel = this.locale === 'en' ? 'Try' : '试试搜';
          const sampleQueries = this.locale === 'en' ? ["Chang'an", 'Chibi', '627', 'Cao Cao'] : ['长安', '赤壁', '贞观', '霍去病'];
          const chipsWrap = document.createElement('div');
          chipsWrap.className = 'sr-guide-chips';
          const guideLbl = document.createElement('span');
          guideLbl.className = 'sr-guide-label';
          guideLbl.textContent = tryLabel;
          chipsWrap.appendChild(guideLbl);
          for (const kw of sampleQueries) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'sr-chip-btn';
            btn.textContent = kw;
            btn.addEventListener('mousedown', (e) => {
              e.preventDefault();
              e.stopPropagation();
            });
            btn.addEventListener('click', (e) => {
              e.preventDefault();
              e.stopPropagation();
              searchInp.value = kw;
              renderDropdown();
              searchInp.focus();
            });
            chipsWrap.appendChild(btn);
          }
          guideLi.appendChild(chipsWrap);
          if (quizItem || this.challenge) {
            const quizBtn = document.createElement('button');
            quizBtn.type = 'button';
            quizBtn.id = 'act-challenge';
            quizBtn.className = 'sr-quiz-link';
            const quizText = this.challenge
              ? this.locale === 'en'
                ? 'Exit Quiz ×'
                : '退出小试 ×'
              : this.locale === 'en'
                ? 'Quiz ›'
                : '古地名小试 ›';
            quizBtn.innerHTML = `<span id="lbl-challenge">${quizText}</span>`;
            quizBtn.addEventListener('mousedown', (e) => {
              e.preventDefault();
              e.stopPropagation();
            });
            quizBtn.addEventListener('click', (e) => {
              e.preventDefault();
              e.stopPropagation();
              searchList.classList.add('is-hidden');
              searchInp.blur();
              if (this.challenge) (UI().RoutesQuiz).stopChallenge(this);
              else (UI().RoutesQuiz).startChallenge(this);
            });
            guideLi.appendChild(quizBtn);
          }
          searchList.appendChild(guideLi);
          searchList.classList.remove('is-hidden');
          return;
        }
        const results = this.data.search(q, { year: this.year, lang: this.locale, limit: 12 });
        this._searchResults = results;
        this._searchActiveIdx = results.length ? 0 : -1;
        searchList.innerHTML = '';
        if (!results.length) {
          const empty = document.createElement('li');
          empty.innerHTML = `<span class="sr-sub">${this.locale === 'en' ? 'No matching place, era, or event' : '未找到匹配的古今地名、州府、年号或事件'}</span>`;
          searchList.appendChild(empty);
          searchList.classList.remove('is-hidden');
          return;
        }
        results.forEach((item, idx) => {
          const li = document.createElement('li');
          if (idx === this._searchActiveIdx) li.classList.add('is-active');
          if (item.kind === 'quiz') li.classList.add('is-quiz-entry');
          const mainText = this.locale === 'en' ? item.titleEn : item.titleZh;
          const subText = this.locale === 'en' ? item.subEn : item.subZh;
          const tagText = `${this.dynastyBadge(item.dynasty || this.dynasties[0])} · ${kindLabel()[item.kind] || ''}`;
          li.innerHTML =
            `<div><span class="sr-main">${esc(mainText)}</span>${subText ? `<span class="sr-sub">${esc(subText)}</span>` : ''}</div>` +
            `<span class="sr-tag">${esc(tagText)}</span>`;
          let picked = false;
          const pick = (e) => {
            e.preventDefault();
            if (picked) return;
            picked = true;
            setTimeout(() => {
              picked = false;
            }, 250);
            searchList.classList.add('is-hidden');
            this._selectSearchResult(item);
            searchInp.blur();
          };
          li.addEventListener('mousedown', pick);
          li.addEventListener('click', pick);
          searchList.appendChild(li);
        });
        searchList.classList.remove('is-hidden');
      };
      const searchBox = $('map-search-box');
      if (searchBox) {
        searchBox.addEventListener('click', (e) => {
          if (e.target && e.target.closest && e.target.closest('#map-search-results, #inp-map-search')) return;
          if (window.innerWidth <= 640 && !searchBox.classList.contains('is-expanded')) {
            searchBox.classList.add('is-expanded');
            setTimeout(() => searchInp.focus(), 20);
          }
        });
      }
      searchInp.addEventListener('input', renderDropdown);
      searchInp.addEventListener('focus', renderDropdown);
      searchInp.addEventListener('blur', () => {
        setTimeout(() => {
          if (searchBox && !searchInp.value.trim()) searchBox.classList.remove('is-expanded');
        }, 180);
      });
      searchInp.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && this._searchResults.length) {
          e.preventDefault();
          const step = e.key === 'ArrowDown' ? 1 : -1;
          this._searchActiveIdx = (this._searchActiveIdx + step + this._searchResults.length) % this._searchResults.length;
          Array.from(searchList.querySelectorAll('li:not(.sr-section-head):not(.sr-search-guide):not(.sr-showcase-row)')).forEach((el, i) => {
            const active = i === this._searchActiveIdx;
            el.classList.toggle('is-active', active);
            if (active && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
          });
        } else if (e.key === 'Enter' && this._searchResults.length) {
          e.preventDefault();
          const pick = this._searchResults[Math.max(0, this._searchActiveIdx)];
          if (pick) {
            this._selectSearchResult(pick);
            searchList.classList.add('is-hidden');
            searchInp.blur();
          }
        } else if (e.key === 'Escape') {
          searchList.classList.add('is-hidden');
          if (searchBox) searchBox.classList.remove('is-expanded');
          searchInp.blur();
        }
      });
      document.addEventListener('pointerdown', (e) => {
        const box = $('map-search-box');
        if (box && !box.contains(e.target)) {
          searchList.classList.add('is-hidden');
          box.classList.remove('is-expanded');
        }
      });
    }

    _selectSearchResult(item) {
      if (!item) return;
      this.stopAutoplay();
      this._clearQuickSearchInput();
      if (item.kind === 'quiz') {
        (UI().RoutesQuiz).startChallenge(this);
        return;
      }
      if (item.kind === 'person') {
        this.openPersonChronicle(item.personProfile || item.personKey || item.titleZh, -1);
        return;
      }
      const y = item.year !== undefined && item.year !== null ? item.year : item.dynasty ? item.dynasty.focusYear : this.year;
      if (y !== undefined) this.jumpToYear(y);
      if (item.kind === 'event') {
        const dyn = item.dynasty || this.currentDynasty();
        if (item.milestone) {
          this.jumpToYear(this.clampYearToDynasty(dyn, item.year));
          this.openMilestoneBalloon(dyn, item.milestone, { fromStep: true });
          if (item.coord) this._panToward(item.coord[0], item.coord[1]);
        } else if (item.coord) {
          this.locate({ year: item.year, lng: item.coord[0], lat: item.coord[1], zoom: 2.6 });
        }
        return;
      }
      if (item.kind === 'dynasty' || item.kind === 'era') {
        return;
      }
      if ((item.kind === 'city' || item.kind === 'pass' || item.kind === 'gazetteer') && item.coord) {
        const chkSettle = $('chk-settlements');
        if (chkSettle && !chkSettle.checked) {
          chkSettle.checked = true;
          this.dom.grpSettlements.classList.remove('is-hidden');
        }
        const isDesktop = window.innerWidth > 900;
        const minCityZoom = isDesktop ? 2.4 : 3.25;
        const rawZoom = item.zoom || (item.kind === 'pass' ? 2.35 : item.tier === 2 ? 2.4 : 1.85);
        const targetZoom = item.kind === 'gazetteer' || item.tier === 2 ? Math.max(rawZoom, minCityZoom) : rawZoom;
        const [tx, ty] = this.renderer.projector.toScreen(item.coord[0], item.coord[1]);
        const w = Math.min(this.renderer.camera.w, 1000 / targetZoom);
        const h = w * this.renderer.getViewportAspect();
        const xFrac = isDesktop ? 0.38 : 0.5;
        const yFrac = isDesktop ? 0.45 : 0.32;
        this.renderer.animateCameraTo({ x: tx - w * xFrac, y: ty - h * yFrac, w, h }, 460);
        this.openGenealogyAt(item.coord[0], item.coord[1], item.kind === 'gazetteer' ? item.titleZh : undefined);
        return;
      }
      if ((item.kind === 'prefecture' || item.kind === 'region') && item.coord) {
        const chkPref = $('chk-prefectures');
        if (chkPref && !chkPref.checked) {
          chkPref.checked = true;
          this.dom.grpPrefectures.classList.remove('is-hidden');
        }
        const [tx, ty] = this.renderer.projector.toScreen(item.coord[0], item.coord[1]);
        const w = Math.min(this.renderer.camera.w, 1000 / 1.95);
        const h = w * this.renderer.getViewportAspect();
        this.renderer.animateCameraTo({ x: tx - w * 0.5, y: ty - h * 0.48, w, h }, 460);
        if (item.prefTitle) {
          setTimeout(() => {
            this.dom.grpPrefectures
              .querySelectorAll('.prefecture-shape.is-hovered')
              .forEach((el) => el.classList.remove('is-hovered'));
            const el = Array.from(this.dom.grpPrefectures.querySelectorAll('.prefecture-shape')).find(
              (n) => n.dataset.prefTitle === item.prefTitle
            );
            if (el) el.classList.add('is-hovered');
          }, 80);
        }
        return;
      }
      if (item.coord) {
        this.locate({ year: item.year, lng: item.coord[0], lat: item.coord[1], zoom: 2.4, place: item.titleZh });
      }
    }

    /* ================= Canvas interactions ================= */
    _clientToSvg(clientX, clientY) {
      return this.renderer.clientToSvgPoint(clientX, clientY);
    }

    _attachCanvas() {
      const svg = this.dom.svg;
      if (!svg) return;
      svg.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        if (e.target.closest && e.target.closest('.journey-node')) return;
        this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try {
          svg.setPointerCapture(e.pointerId);
        } catch (_) {}
        if (this._pointers.size === 1) {
          this._drag = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            lastX: e.clientX,
            lastY: e.clientY,
            startCam: { ...this.renderer.camera },
            moved: false,
          };
        } else if (this._pointers.size === 2) {
          const pts = Array.from(this._pointers.values());
          this._pinch = {
            dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
            cam: { ...this.renderer.camera },
            mid: [(pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2],
          };
          this._drag = null;
        }
      });
      svg.addEventListener('pointermove', (e) => {
        if (this._pointers.has(e.pointerId)) this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this._pinch && this._pointers.size === 2) {
          const pts = Array.from(this._pointers.values());
          const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          if (this._pinch.dist > 0 && dist > 0) {
            const factor = dist / this._pinch.dist;
            const c0 = this._pinch.cam;
            const anchor = this.renderer.clientToSvgPoint(this._pinch.mid[0], this._pinch.mid[1]);
            const nextW = Math.max(110, Math.min(1300, c0.w / factor));
            const k = nextW / c0.w;
            this.renderer.camera = {
              x: anchor[0] - (anchor[0] - c0.x) * k,
              y: anchor[1] - (anchor[1] - c0.y) * k,
              w: nextW,
              h: c0.h * k,
            };
            this.renderer.applyCamera();
          }
          return;
        }
        if (this._drag && e.pointerId === this._drag.pointerId) {
          const dx = e.clientX - this._drag.startX;
          const dy = e.clientY - this._drag.startY;
          if (!this._drag.moved && Math.hypot(dx, dy) > 4) this._drag.moved = true;
          if (this._drag.moved) {
            this.renderer.panByPixels(dx, dy, this._drag.startCam);
            this._lastGestureMove = Date.now();
            this._recordGestureMove();
          }
        } else if (!this._pinch) {
          this._updateHoverTip(e);
        }
      });
      const endPointer = (e) => {
        const wasDrag = this._drag && this._drag.pointerId === e.pointerId ? this._drag : null;
        this._pointers.delete(e.pointerId);
        try {
          svg.releasePointerCapture(e.pointerId);
        } catch (_) {}
        if (this._pointers.size < 2) this._pinch = null;
        if (wasDrag) {
          this._drag = null;
          if (wasDrag.moved) {
            this._suppressClick = true;
            setTimeout(() => {
              this._suppressClick = false;
            }, 60);
          }
        }
      };
      svg.addEventListener('pointerup', endPointer);
      svg.addEventListener('pointercancel', endPointer);
      svg.addEventListener('wheel', (e) => {
        e.preventDefault();
        const factor = Math.exp(-e.deltaY * 0.0015);
        this.renderer.zoomBy(factor, e.clientX, e.clientY, false);
        this._lastGestureMove = Date.now();
        this._recordGestureMove();
      }, { passive: false });
      svg.addEventListener('dblclick', (e) => {
        if (this.challenge) return;
        const [sx, sy] = this._clientToSvg(e.clientX, e.clientY);
        const geo = this.renderer.projector.toGeo(sx, sy);
        this.openGenealogyAt(geo[0], geo[1]);
      });
      svg.addEventListener('click', (e) => {
        if (this._suppressClick) return;
        this._handleCanvasClick(e);
      });
      svg.addEventListener('pointerleave', () => {
        const tip = $('hover-tip');
        if (tip) tip.classList.add('is-hidden');
      });
    }

    _handleCanvasClick(e) {
      const target = e.target;
      if (this.challenge) {
        const [sx, sy] = this._clientToSvg(e.clientX, e.clientY);
        if (this.challenge.answered) return;
        if (this.challenge.pendingGuess) {
          (UI().RoutesQuiz).confirmGuess(this);
        } else {
          (UI().RoutesQuiz).previewGuess(this, sx, sy);
          if (e.pointerType !== 'touch') (UI().RoutesQuiz).confirmGuess(this);
        }
        return;
      }
      if (target.closest && target.closest('.journey-node')) {
        const node = target.closest('.journey-node');
        if (this.activeCustomRoute) {
          this.selectCustomRouteStop(Number(node.dataset.stopIdx), true);
        } else if (this.activePerson) {
          this.selectPersonEvent(Number(node.dataset.stopIdx), true);
        }
        return;
      }
      const settlement = target.closest ? target.closest('.settlement-node') : null;
      if (settlement) {
        const lng = Number(settlement.dataset.lng);
        const lat = Number(settlement.dataset.lat);
        const ancient = settlement.dataset.ancient || '';
        if (Number.isFinite(lng) && Number.isFinite(lat)) {
          this.stopAutoplay();
          this.openGenealogyAt(lng, lat, ancient);
        }
        return;
      }
      this._recordGestureClick();
      const [sx, sy] = this._clientToSvg(e.clientX, e.clientY);
      const geo = this.renderer.projector.toGeo(sx, sy);
      const hit = this.data.hitTestAt(geo[0], geo[1], this.lastRenderedSnap);
      this.lastHit = {
        lng: Number(geo[0].toFixed(4)),
        lat: Number(geo[1].toFixed(4)),
        polity: hit.polity ? hit.polity.title : null,
        regions: (hit.regions || []).map((r) => r.title),
        prefectures: (hit.prefectures || []).map((p) => p.title),
      };
      this.stopAutoplay();
      this.openGenealogyAt(geo[0], geo[1]);
    }

    _recordGestureMove() {
      if (!this._bootDone || this.hasDismissedGestureGuide) return;
      this._gestureMoved = true;
      this._checkDismissGestureGuide();
    }
    _recordGestureClick() {
      if (!this._bootDone || this.hasDismissedGestureGuide) return;
      this._gestureClicked = true;
      this._checkDismissGestureGuide();
    }
    _checkDismissGestureGuide() {
      if (this.hasDismissedGestureGuide || this._gestureGuideTimer) return;
      if (this._gestureMoved && this._gestureClicked) {
        this._gestureGuideTimer = setTimeout(() => {
          this.hasDismissedGestureGuide = true;
          const gg = $('gesture-guide');
          if (gg) gg.classList.add('is-dismissed');
        }, 2000);
      }
    }

    _updateHoverTip(e) {
      const tip = $('hover-tip');
      if (!tip) return;
      const target = e.target;
      let text = '';
      let interactive = false;
      if (target && target.closest) {
        const settle = target.closest('.settlement-node');
        if (settle) {
          const ancient = settle.dataset.ancient || '';
          const modern = settle.dataset.modern || '';
          const remark = settle.dataset.remark || '';
          text = `${ancient}${modern ? `（今${modern}）` : ''}${remark ? ` · ${remark}` : ''}`;
          interactive = true;
        } else if (target.closest('.corridor-line')) {
          const line = target.closest('.corridor-line');
          text = `${line.dataset.corrTitle || ''}${line.dataset.corrSummary ? ' · ' + line.dataset.corrSummary : ''}`;
          interactive = true;
        } else if (target.closest('.polity-shape')) {
          const pol = target.closest('.polity-shape');
          text = pol.dataset.polityTitle || '';
          if (pol.dataset.polityRole === 'neighbor') text += this.uiStr('tag_neighbor', '（同期周边政权）');
          interactive = true;
        } else if (target.closest('.prefecture-shape')) {
          const pref = target.closest('.prefecture-shape');
          text = pref.dataset.prefTitle || '';
          if (pref.dataset.prefCategory) text += `（${pref.dataset.prefCategory}）`;
          interactive = true;
        } else if (target.closest('.region-caption')) {
          text = target.closest('.region-caption').textContent || '';
          interactive = true;
        }
      }
      if (!text) {
        tip.classList.add('is-hidden');
        tip.classList.remove('is-interactive');
        return;
      }
      tip.textContent = text;
      tip.classList.toggle('is-interactive', interactive);
      tip.classList.remove('is-hidden');
      const vf = this.dom.viewport.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      let left = e.clientX - vf.left + 14;
      let top = e.clientY - vf.top + 16;
      if (left + tipRect.width > vf.width - 8) left = Math.max(8, e.clientX - vf.left - tipRect.width - 14);
      if (top + tipRect.height > vf.height - 8) top = Math.max(8, e.clientY - vf.top - tipRect.height - 14);
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    }

    /* ================= Layers / pane / locale ================= */
    _attachLayers() {
      const btn = $('act-layers-menu');
      const pop = $('layers-popover');
      const close = () => {
        if (!pop || !btn) return;
        pop.classList.add('is-hidden');
        btn.classList.remove('is-active');
        btn.setAttribute('aria-expanded', 'false');
      };
      if (btn && pop) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const willOpen = pop.classList.contains('is-hidden');
          if (willOpen) {
            if (window.innerWidth > 640) {
              const btnRect = btn.getBoundingClientRect();
              const navRect = $('nav-bar').getBoundingClientRect();
              pop.style.left = `${Math.max(12, Math.min(window.innerWidth - 300, btnRect.left - navRect.left))}px`;
              pop.style.right = 'auto';
            } else {
              pop.style.left = '';
              pop.style.right = '';
            }
            pop.classList.remove('is-hidden');
            btn.classList.add('is-active');
            btn.setAttribute('aria-expanded', 'true');
          } else {
            close();
          }
        });
        document.addEventListener('pointerdown', (e) => {
          if (!pop.contains(e.target) && !btn.contains(e.target)) close();
        });
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape') close();
        });
      }
      const toggleLayer = (id, group, visibleFn) => {
        const chk = $(id);
        if (!chk || !group) return;
        chk.addEventListener('change', () => group.classList.toggle('is-hidden', !chk.checked));
        group.classList.toggle('is-hidden', !chk.checked);
      };
      toggleLayer('chk-polities', this.dom.grpPolities);
      toggleLayer('chk-prefectures', this.dom.grpPrefectures);
      toggleLayer('chk-settlements', this.dom.grpSettlements);
      toggleLayer('chk-corridors', this.dom.grpCorridors);
      toggleLayer('chk-milestones', this.dom.grpMilestones);
      const chkProv = $('chk-provinces');
      if (chkProv) {
        const apply = () => {
          this.dom.grpProvinces.classList.toggle('is-hidden', !chkProv.checked);
          if (chkProv.checked) this.renderer.buildProvinceBoundaries();
        };
        chkProv.addEventListener('change', apply);
        apply();
      }
      const chkNames = $('chk-prov-names');
      if (chkNames) {
        const apply = () => this.dom.grpProvNames.classList.toggle('is-hidden', !chkNames.checked);
        chkNames.addEventListener('change', apply);
        apply();
      }
      const chkTerrain = $('chk-terrain');
      if (chkTerrain) {
        chkTerrain.addEventListener('change', () => this.renderer.toggleTerrain(chkTerrain.checked));
      }
      const chkSettle = $('chk-settlements');
      if (chkSettle) {
        chkSettle.addEventListener('change', () => {
          if (this.challenge && chkSettle.checked) this.dom.grpSettlements.classList.add('is-hidden');
        });
      }
    }

    _attachScrubber() {
      const track = $('scrubber-track');
      if (!track) return;
      let dragging = false;
      const setFromClientX = (clientX) => {
        if (this.challenge) return;
        const rect = track.getBoundingClientRect();
        if (!rect.width) return;
        const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        const y = this._progressToYear(frac);
        if (y !== this.year) this.jumpToYear(y, { noGhost: true });
      };
      track.addEventListener('pointerdown', (e) => {
        if (this.challenge) return;
        dragging = true;
        this.stopAutoplay();
        try {
          track.setPointerCapture(e.pointerId);
        } catch (_) {}
        setFromClientX(e.clientX);
      });
      track.addEventListener('pointermove', (e) => {
        if (dragging) setFromClientX(e.clientX);
      });
      const up = (e) => {
        dragging = false;
        try {
          track.releasePointerCapture(e.pointerId);
        } catch (_) {}
      };
      track.addEventListener('pointerup', up);
      track.addEventListener('pointercancel', up);
      track.addEventListener('keydown', (e) => {
        if (this.challenge) return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          e.stopPropagation();
          const dir = e.key === 'ArrowRight' ? 1 : -1;
          this.jumpToYear(this.year + dir * (e.shiftKey ? 10 : 1));
        } else if (e.key === 'Home') {
          e.preventDefault();
          this.jumpToYear(this.minYear);
        } else if (e.key === 'End') {
          e.preventDefault();
          this.jumpToYear(this.maxYear);
        }
      });
      const inp = $('inp-year');
      if (inp) {
        const commit = () => {
          if (this.challenge) return;
          const v = Number(inp.value);
          if (!Number.isNaN(v)) {
            this.stopAutoplay();
            this.jumpToYear(v);
          }
        };
        inp.addEventListener('change', commit);
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
            inp.blur();
          }
          e.stopPropagation();
        });
      }
    }

    _syncMobileOverlayState() {
      const wb = this.dom.workspace;
      if (wb && wb.classList) {
        wb.classList.toggle('has-mobile-overlay', Boolean(this.activeCustomRoute || this.activeTrace || this.activePerson || this.challenge));
      }
    }

    _syncImmersivePaneState() {
      const immersive = Boolean(this.activePerson || this.challenge);
      if (immersive) {
        if (!this.paneCollapsed) {
          this._paneAutoCollapsed = true;
          this.toggleChroniclePane(true);
        }
        if (this.mobileChronicleOpen) this.toggleMobileChronicle(false);
      } else if (this._paneAutoCollapsed) {
        this._paneAutoCollapsed = false;
        this.toggleChroniclePane(false);
      }
      this._syncMobileOverlayState();
    }

    toggleChroniclePane(force) {
      this.paneCollapsed = force !== undefined ? force : !this.paneCollapsed;
      if (this.dom.workspace) this.dom.workspace.classList.toggle('is-pane-collapsed', this.paneCollapsed);
      this._syncTogglePaneButton();
      setTimeout(() => {
        this.renderer.updateScaleBar();
        this.renderer.positionMilestoneBalloon();
      }, 240);
    }

    toggleMobileChronicle(force) {
      this.mobileChronicleOpen = force !== undefined ? force : !this.mobileChronicleOpen;
      if (this.mobileChronicleOpen) {
        if (this.paneCollapsed) {
          this.paneCollapsed = false;
          if (this.dom.workspace) this.dom.workspace.classList.remove('is-pane-collapsed');
        }
        this.closeMilestoneBalloon();
        this.closeGenealogyCard();
        if (this.challenge && window.innerWidth <= 900) (UI().RoutesQuiz).stopChallenge(this, true);
      }
      const pane = $('chronicle-pane');
      if (pane) pane.scrollTop = 0;
      if (this.dom.workspace) this.dom.workspace.classList.toggle('is-mobile-chronicle-open', this.mobileChronicleOpen);
      (UI().Panels).updateMobileChronicleLabel(this, this.currentDynasty());
      this._syncTogglePaneButton();
      setTimeout(() => {
        if (pane && !this.mobileChronicleOpen) pane.scrollTop = 0;
        this.renderer.updateScaleBar();
        this.renderer.positionMilestoneBalloon();
      }, 230);
    }

    _syncTogglePaneButton() {
      const btn = $('act-toggle-pane');
      if (!btn) return;
      const isMobile = window.innerWidth <= 900;
      const isCollapsed = isMobile ? !this.mobileChronicleOpen : Boolean(this.paneCollapsed);
      const arrow = isCollapsed ? '‹' : '›';
      const label = isCollapsed ? (this.locale === 'en' ? 'Info' : '史志') : this.locale === 'en' ? 'Full' : '全图';
      btn.innerHTML = `<span class="tp-arrow" aria-hidden="true">${arrow}</span><span class="tp-label" id="lbl-toggle-pane">${label}</span>`;
      btn.classList.toggle('is-collapsed', isCollapsed);
      btn.title = isCollapsed ? (this.locale === 'en' ? 'Expand chronicle pane' : '展开编年侧栏') : this.locale === 'en' ? 'Collapse chronicle pane (Full-map view)' : '收起编年侧栏（全屏看图）';
    }

    _applyLocale() {
      (UI().Panels).applyLocale(this);
      this._refreshBandLabels();
      if (this.lastRenderedSnap) this.renderer.renderLegendBox(this.lastRenderedSnap);
      const cur = this.currentDynasty();
      if (cur) (UI().Panels).renderChronicle(this, cur, this.year);
      if (this.activePerson) {
        const p = this.activePerson.profile;
        this.activePerson.events = this.data.collectPersonEvents(p, this.locale);
        (UI().RoutesQuiz).renderPersonJourney(this);
        (UI().Panels).renderPersonChronicle(this, p, this.activePerson.events, this.activePersonEventIdx);
      } else if (this.activeTrace && $('genealogy-card') && !$('genealogy-card').classList.contains('is-hidden')) {
        this.openGenealogyAt(this.activeTrace[0], this.activeTrace[1], this.activeTraceLabel || null, {
          fromYearSync: true,
          preserveScroll: true,
        });
      }
      if (this.activeCustomRoute) (UI().RoutesQuiz).renderCustomRouteCard(this);
      if (this.activeMilestone && !this.activeMilestone.isAuto) {
        (UI().Panels).openMilestoneBalloon(this, this.activeMilestone.dynastyKey ? this.dynastyByKey(this.activeMilestone.dynastyKey) : cur, this.activeMilestone.milestone);
      }
      this._syncDocumentSeoMeta();
      this._initAudioBoundary();
      this._renderEngineStatus();
    }

    toggleLocale() {
      this.locale = this.locale === 'en' ? 'zh' : 'en';
      this._applyLocale();
    }

    /* ================= SEO meta ================= */
    _syncDocumentSeoMeta() {
      if (!this.data) return;
      const isEn = this.locale === 'en';
      const baseSiteUrl = `${location.origin}${location.pathname}`;
      let pageTitle = isEn ? 'Jiangshan Timeline · Historical Atlas of China' : '江山时序 · 中国历史地图（前403年—今）';
      let pageDesc = isEn
        ? 'Interactive historical atlas of China from the Warring States (403 BCE) to the present.'
        : '交互式中国历史地图时间轴（公元前403年战国三家分晋至现代）。';
      let canonicalUrl = baseSiteUrl;
      const cur = this.currentDynasty();
      if (this.activePerson) {
        const p = this.activePerson.profile;
        const pName = isEn ? p.en : p.zh;
        pageTitle = isEn ? `${pName} — Historical Events Map · Jiangshan Atlas of China` : `${pName}生平纪事地图 · 江山时序中国历史地图`;
        pageDesc = isEn
          ? `Interactive spatio-temporal chronicle of ${pName} across ${this.activePerson.events.length} historical sites.`
          : `${pName}生平 ${this.activePerson.events.length} 处历史事件时空落点、历代疆域与古今地名对照。`;
        canonicalUrl = `${baseSiteUrl}?person=${encodeURIComponent(p.key)}${isEn ? '&lang=en' : ''}`;
      } else if (cur) {
        const dName = this.dynastyName(cur);
        const dSpan = this.formatSpan(cur);
        const dSeat = this.dynastySeat(cur);
        const dSum = this.dynastySummary(cur);
        pageTitle = isEn ? `${dName} (${dSpan}) Map · Jiangshan Historical Atlas of China` : `${dName}历史地图（${dSpan}）疆域政区与古今地名 · 江山时序`;
        pageDesc = isEn
          ? `${dName} (${dSpan}) historical territory, administrative divisions & cities. Capital: ${dSeat}. ${dSum}`
          : `${dName}（${dSpan}）历史疆域与州郡政区地图。都城：${dSeat}。${dSum}`;
        const q = new URLSearchParams(location.search);
        if (q.has('year')) canonicalUrl = `${baseSiteUrl}?year=${this.year}${isEn ? '&lang=en' : ''}`;
        else if (isEn) canonicalUrl = `${baseSiteUrl}?lang=en`;
      }
      document.title = pageTitle;
      const setMeta = (id, attr, val) => {
        const el = $(id);
        if (el && val) el.setAttribute(attr, val);
      };
      setMeta('meta-description', 'content', pageDesc);
      setMeta('og-title', 'content', pageTitle);
      setMeta('og-description', 'content', pageDesc);
      setMeta('og-url', 'content', canonicalUrl);
      setMeta('tw-title', 'content', pageTitle);
      setMeta('tw-description', 'content', pageDesc);
      setMeta('lnk-canonical', 'href', canonicalUrl);
    }

    /* ================= Event listeners ================= */
    _attachListeners() {
      this._attachSearch();
      this._attachCanvas();
      this._attachLayers();
      this._attachScrubber();

      const bindClick = (id, fn) => {
        const el = $(id);
        if (el) el.addEventListener('click', fn);
      };
      bindClick('act-autoplay', () => this.toggleAutoplay());
      bindClick('act-step-prev', () => this.stepTimelineNode(-1));
      bindClick('act-step-next', () => this.stepTimelineNode(1));
      bindClick('act-reset-camera', () => {
        this.clearCustomRoute();
        this.renderer.resetCamera();
      });
      bindClick('act-locale', () => this.toggleLocale());
      bindClick('act-close-genealogy', () => this.closeGenealogyCard());
      bindClick('act-expand-genealogy', () => {
        const card = $('genealogy-card');
        if (!card) return;
        const expanded = card.classList.toggle('is-sheet-expanded');
        const btn = $('act-expand-genealogy');
        if (btn) {
          btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
          btn.textContent = expanded ? '⤡' : '⤢';
        }
      });
      bindClick('act-toggle-pane', () => {
        if (window.innerWidth <= 900) this.toggleMobileChronicle();
        else this.toggleChroniclePane();
      });
      bindClick('act-mobile-chronicle', () => this.toggleMobileChronicle());
      bindClick('act-close-challenge', () => (UI().RoutesQuiz).stopChallenge(this));
      bindClick('act-next-round', () => {
        const btn = $('act-next-round');
        if (btn && btn.onclick) return;
        (UI().RoutesQuiz).nextRound(this);
      });

      window.addEventListener('resize', () => {
        this._fitBandLabels();
        this.renderer.updateScaleBar();
        this.renderer.rescaleSvgTypography();
        this.renderer.positionMilestoneBalloon();
        this._syncTogglePaneButton();
      });

      document.addEventListener('keydown', (e) => {
        const tag = (e.target && e.target.tagName) || '';
        const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
        if (typing) return;
        if (e.key === 'Escape') {
          if (this.activeCustomRoute) {
            this.clearCustomRoute();
            this.closeGenealogyCard();
          } else if (this.challenge) {
            (UI().RoutesQuiz).stopChallenge(this);
          } else if ($('genealogy-card') && !$('genealogy-card').classList.contains('is-hidden')) {
            this.closeGenealogyCard();
          } else {
            this.closeMilestoneBalloon();
          }
          return;
        }
        if (e.key === ' ' || e.code === 'Space') {
          e.preventDefault();
          this.toggleAutoplay();
          return;
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          e.preventDefault();
          const dir = e.key === 'ArrowRight' ? 1 : -1;
          if (this.challenge) return;
          if (e.shiftKey) {
            this.stopAutoplay();
            this.jumpToYear(this.year + dir * 10);
          } else {
            this.stepTimelineNode(dir);
          }
        }
      });

      const seoDirNav = $('seo-atlas-directory');
      if (seoDirNav) {
        seoDirNav.addEventListener('click', (e) => {
          const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
          if (!a) return;
          e.preventDefault();
          const u = new URL(a.href, location.href);
          if (u.origin !== location.origin || !u.pathname.endsWith(location.pathname)) return;
          if (u.searchParams.has('person')) {
            const st = u.searchParams.has('stop') ? Number(u.searchParams.get('stop')) : -1;
            this.openPersonChronicle(u.searchParams.get('person'), Number.isNaN(st) ? -1 : st);
          } else if (u.searchParams.has('journey')) {
            const st = u.searchParams.has('stop') ? Number(u.searchParams.get('stop')) : -1;
            this.openJourneyAsPerson(u.searchParams.get('journey'), Number.isNaN(st) ? -1 : st);
          } else if (u.searchParams.has('trace')) {
            const parts = u.searchParams.get('trace').split(',').map(Number);
            if (u.searchParams.has('year')) this.jumpToYear(Number(u.searchParams.get('year')));
            if (parts.length >= 2 && !Number.isNaN(parts[0]) && !Number.isNaN(parts[1])) this.openGenealogyAt(parts[0], parts[1]);
          } else {
            this.locate({
              year: u.searchParams.has('year') ? u.searchParams.get('year') : undefined,
              place: u.searchParams.get('place') || '',
              lng: u.searchParams.has('lng') ? Number(u.searchParams.get('lng')) : undefined,
              lat: u.searchParams.has('lat') ? Number(u.searchParams.get('lat')) : undefined,
              zoom: u.searchParams.has('zoom') ? Number(u.searchParams.get('zoom')) : undefined,
            });
          }
        });
      }
    }
  }

  /* ================= atlasAPI ================= */
  function installAtlasApi(app) {
    const api = {
      version: '2.0-full',
      locate: (opts) => app.locate(opts || {}),
      inspect: (opts) => app.inspect(opts || {}),
      resolvePlace: (place, year) => app.resolvePlace(place, year),
      openPerson: (who, idx = -1) => app.openPersonChronicle(who, idx),
      openJourney: (key, stop = -1) => app.openJourneyAsPerson(key, stop),
      getState: () => ({
        year: app.year,
        dynasty: app.currentDynasty() ? app.currentDynasty().key : null,
        locale: app.locale,
        snapKey: app.activeSnapKey,
        backend: app.usingWasm ? 'blood-wasm' : 'js-fallback',
        usingWasm: app.usingWasm,
        decodeBackend: app.data ? app.data.source.decodeBackend : null,
        pipBackend: app.data ? app.data.source.pipBackend : null,
        counters: app.wasm ? { ...app.wasm.counters } : null,
        camera: { ...app.renderer.camera },
      }),
    };
    window.atlasAPI = api;
    window.atlasApp = app;
  }

  function start() {
    const app = new AtlasApp();
    window.__atlasApp = app;
    window.__FULL_STATE__ = app;
    installAtlasApi(app);
    app.boot().catch((err) => console.error('[full/ui] fatal:', err));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
