/* JSB-1229-FULL · Routes (person journeys / custom multi-stop) + Map Pinpoint Quiz. */
(function () {
  'use strict';

  const UI = () => window.AtlasFullUI || {};
  const escHtml = (s) => (UI().escHtml || ((v) => String(v == null ? '' : v)))(s);
  const svgNode = (tag, attrs, parent) => UI().svgNode(tag, attrs, parent);
  const ARROW_R = '→';
  const ARROW_L = '←';
  const DEG_TO_RAD = Math.PI / 180;

  function el(id) {
    return document.getElementById(id);
  }

  function buildArcSegment(proj, a, b, via) {
    if (!a || !b) return null;
    const [x1, y1] = proj.toScreen(a[0], a[1]);
    const [x2, y2] = proj.toScreen(b[0], b[1]);
    const chord = Math.hypot(x2 - x1, y2 - y1);
    if (chord < 0.5) return null;
    const dx = x2 - x1;
    const dy = y2 - y1;
    let cx;
    let cy;
    if (Array.isArray(via) && via.length) {
      const pv = proj.toScreen(via[0], via[1]);
      cx = pv[0];
      cy = pv[1];
    } else {
      const mx0 = (x1 + x2) * 0.5;
      const my0 = (y1 + y2) * 0.5;
      const bend = Math.min(46, chord * 0.17) * (dx * dy > 0 ? 1 : -1);
      const nx = -dy / chord;
      const ny = dx / chord;
      cx = mx0 + nx * bend;
      cy = my0 + ny * bend;
    }
    const d = `M${x1.toFixed(1)} ${y1.toFixed(1)}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    const mx = 0.25 * x1 + 0.5 * cx + 0.25 * x2;
    const my = 0.25 * y1 + 0.5 * cy + 0.25 * y2;
    const tx = 2 * (0.5 * (cx - x1) + 0.5 * (x2 - cx));
    const ty = 2 * (0.5 * (cy - y1) + 0.5 * (y2 - cy));
    const angleDeg = (Math.atan2(ty, tx) * 180) / Math.PI;
    return { d, mx, my, angleDeg, chord, from: a, to: b };
  }

  function renderTrajectory(ctrl, segments, curIdx, accentColor) {
    const grp = ctrl.dom.grpJourney;
    if (!grp || !segments.length) return;
    const appendChevron = (seg, cls) => {
      const g = svgNode(
        'g',
        {
          class: `journey-dir-mark${cls ? ' ' + cls : ''}`,
          'data-x': seg.mx.toFixed(1),
          'data-y': seg.my.toFixed(1),
          'data-rot': seg.angleDeg.toFixed(1),
        },
        grp
      );
      g.style.color = accentColor;
      svgNode('path', { d: 'M-3.5 -2.45L2.75 0L-3.5 2.45L-1.85 0Z', class: 'journey-chevron' }, g);
    };
    if (curIdx < 0) {
      const fullD = segments.map((s) => s.d).join(' ');
      svgNode('path', { d: fullD, class: 'journey-track-halo' }, grp);
      svgNode('path', { d: fullD, class: 'journey-track-thread', stroke: accentColor }, grp);
      const placed = [];
      for (const seg of segments) {
        if (seg.chord < 20) continue;
        if (placed.some(([px, py]) => Math.hypot(px - seg.mx, py - seg.my) < 15)) continue;
        placed.push([seg.mx, seg.my]);
        appendChevron(seg, '');
      }
      return;
    }
    const passedSegs = segments.filter((s) => s.toIdx < curIdx);
    const passedD = passedSegs.map((s) => s.d).join(' ');
    const focusSeg = segments.find((s) => s.toIdx === curIdx) || null;
    const upcomingD = segments.filter((s) => s.toIdx > curIdx).map((s) => s.d).join(' ');
    const bgD = [passedD, upcomingD].filter(Boolean).join(' ');
    if (bgD) svgNode('path', { d: bgD, class: 'journey-track-halo' }, grp);
    if (upcomingD) svgNode('path', { d: upcomingD, class: 'journey-track-upcoming' }, grp);
    if (passedD) {
      svgNode('path', { d: passedD, class: 'journey-track-passed', stroke: '#b83327' }, grp);
      const placed = [];
      for (const seg of passedSegs) {
        if (seg.chord < 26) continue;
        if (placed.some(([px, py]) => Math.hypot(px - seg.mx, py - seg.my) < 18)) continue;
        placed.push([seg.mx, seg.my]);
        appendChevron(seg, 'is-muted');
      }
    }
    if (focusSeg) {
      svgNode('path', { d: focusSeg.d, class: 'journey-track-halo is-focus' }, grp);
      svgNode('path', { d: focusSeg.d, class: 'journey-track-focus', stroke: '#c6281c' }, grp);
      appendChevron(focusSeg, 'is-focus');
    }
  }

  /* ---------- Person journey overlay ---------- */
  function renderPersonJourney(ctrl) {
    const grp = ctrl.dom.grpJourney;
    if (!grp) return;
    grp.innerHTML = '';
    if (!ctrl.activePerson) return;
    const { profile, events } = ctrl.activePerson;
    if (!events || !events.length) return;
    const curIdx = ctrl.activePersonEventIdx;
    const accentColor = '#bd2d22';
    const rawPts = events.map((ev) => ctrl.renderer.projector.toScreen(ev.coord[0], ev.coord[1]));
    const clusters = rawPts.map(([sx, sy], i) => {
      const peers = [];
      rawPts.forEach(([ox, oy], j) => {
        if (Math.hypot(ox - sx, oy - sy) < 6.5) peers.push(j);
      });
      if (peers.length <= 1) return { ox: 0, oy: 0, isPrimary: true, peers };
      const pos = peers.indexOf(i);
      if (peers.length === 2) {
        return { ox: pos === 0 ? -8.6 : 8.6, oy: 0, isPrimary: pos === 0, peers };
      }
      const ringR = Math.max(9.6, 8.3 / Math.sin(Math.PI / peers.length));
      const angle = -Math.PI * 0.75 + (pos / peers.length) * Math.PI * 2;
      return {
        ox: Math.cos(angle) * ringR,
        oy: Math.sin(angle) * ringR,
        isPrimary: pos === 0,
        peers,
      };
    });

    const segments = [];
    for (let i = 0; i < events.length - 1; i++) {
      const nextEv = events[i + 1];
      const seg = buildArcSegment(
        ctrl.renderer.projector,
        events[i].coord,
        nextEv.coord,
        nextEv.via || null
      );
      if (seg) segments.push({ ...seg, toIdx: i + 1 });
    }
    renderTrajectory(ctrl, segments, curIdx, accentColor);

    const order = events
      .map((_, idx) => idx)
      .sort((a, b) => (a === curIdx ? 1 : b === curIdx ? -1 : a - b));
    for (const idx of order) {
      const ev = events[idx];
      const [sx, sy] = rawPts[idx];
      const cl = clusters[idx];
      const isCur = idx === curIdx;
      const stateCls =
        curIdx < 0 ? 'is-passed' : isCur ? 'is-current' : idx < curIdx ? 'is-passed' : 'is-upcoming';
      const g = svgNode(
        'g',
        {
          class: `journey-node ${stateCls}`,
          'data-x': sx.toFixed(1),
          'data-y': sy.toFixed(1),
          'data-ox': cl.ox.toFixed(2),
          'data-oy': cl.oy.toFixed(2),
          'data-stop-idx': String(idx),
        },
        grp
      );
      g.style.color = accentColor;
      const inner = svgNode(
        'g',
        { class: 'jn-pin-shift', transform: `translate(${cl.ox.toFixed(2)},${cl.oy.toFixed(2)})` },
        g
      );
      svgNode('circle', { class: 'jn-hit', r: 14, fill: 'transparent' }, inner);
      if (isCur) svgNode('circle', { class: 'jn-pulse', r: 11.2 }, inner);
      svgNode('circle', { class: 'jn-disc', r: isCur ? 7.6 : 5.8 }, inner);
      const numTxt = svgNode('text', { class: 'jn-num', y: '0.5' }, inner);
      numTxt.textContent = String(idx + 1);
      const clusterHasCur = curIdx >= 0 && cl.peers.includes(curIdx);
      const ownsClusterLabel = isCur || (!clusterHasCur && cl.isPrimary);
      if (ownsClusterLabel) {
        const fullLbl = ctrl.locale === 'en' ? ev.siteEn || ctrl.trTerm(ev.siteZh) : ev.siteZh;
        const compactLbl =
          isCur ? fullLbl : fullLbl.replace(/\s*[（(][^）)]*[）)]\s*/g, '').trim() || fullLbl;
        const lblTxt = svgNode('text', { class: 'jn-label', x: '0', y: '-11.5' }, inner);
        lblTxt.textContent = compactLbl;
      }
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        ctrl.selectPersonEvent(idx, true);
      });
    }
    ctrl.renderer.rescaleSvgTypography();
  }

  /* ---------- Custom multi-stop route ---------- */
  function drawCustomRouteOverlay(ctrl, stops) {
    const grp = ctrl.dom.grpJourney;
    if (!grp || !Array.isArray(stops) || stops.length < 2) return null;
    grp.innerHTML = '';
    const routeColor = '#9e2a2b';
    const segments = [];
    for (let i = 0; i < stops.length - 1; i++) {
      const segInfo = buildArcSegment(ctrl.renderer.projector, stops[i].coord, stops[i + 1].coord);
      if (segInfo) segments.push({ ...segInfo, toIdx: i + 1 });
    }
    renderTrajectory(ctrl, segments, ctrl.customRouteStopIdx, routeColor);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let prevSx = null;
    let prevSy = null;
    let prevBelow = false;
    const isMultiYear = new Set(stops.map((s) => s.year)).size > 1;
    stops.forEach((st, idx) => {
      const [sx, sy] = ctrl.renderer.projector.toScreen(st.lng, st.lat);
      minX = Math.min(minX, sx);
      maxX = Math.max(maxX, sx);
      minY = Math.min(minY, sy);
      maxY = Math.max(maxY, sy);
      const isHighlighted =
        ctrl.customRouteStopIdx >= 0
          ? idx === ctrl.customRouteStopIdx
          : idx === 0 || idx === stops.length - 1;
      const g = svgNode(
        'g',
        {
          class: `journey-node ${isHighlighted ? 'is-current' : 'is-passed'}`,
          'data-x': sx.toFixed(1),
          'data-y': sy.toFixed(1),
          'data-stop-idx': String(idx),
        },
        grp
      );
      g.style.color = routeColor;
      if (isHighlighted) svgNode('circle', { class: 'jn-pulse', r: 11.2 }, g);
      svgNode('circle', { class: 'jn-disc', r: isHighlighted ? 7.8 : 6.6 }, g);
      const numTxt = svgNode('text', { class: 'jn-num', y: '0.5' }, g);
      numTxt.textContent = String(idx + 1);
      let below = false;
      if (prevSx !== null && Math.hypot(sx - prevSx, sy - prevSy) < 90) below = !prevBelow;
      prevSx = sx;
      prevSy = sy;
      prevBelow = below;
      const lblTxt = svgNode('text', { class: 'jn-label', x: '0', y: below ? '17.5' : '-11' }, g);
      const rawLbl = st.query || st.name;
      const isEn = ctrl.locale === 'en';
      const baseLbl = isEn ? ctrl.trTerm(rawLbl) : rawLbl;
      const yrTag = st.year < 0 ? (isEn ? `${-st.year} BCE` : `前${-st.year}`) : `${st.year}`;
      lblTxt.textContent = isMultiYear && st.year !== undefined ? `${baseLbl} (${yrTag})` : baseLbl;
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        ctrl.selectCustomRouteStop(idx, true);
      });
    });
    ctrl.renderer.rescaleSvgTypography();
    return { minX, minY, maxX, maxY };
  }

  function renderCustomRouteCard(ctrl) {
    const card = el('journey-card');
    if (!card || !Array.isArray(ctrl.activeCustomRoute) || ctrl.activeCustomRoute.length < 2) return;
    const stops = ctrl.activeCustomRoute;
    const curIdx = ctrl.customRouteStopIdx;
    const isEn = ctrl.locale === 'en';
    const isMultiYear = new Set(stops.map((s) => s.year)).size > 1;
    let totalKm = 0;
    for (let i = 0; i < stops.length - 1; i++) {
      totalKm += ctrl.renderer.projector.greatCircleKm(stops[i].coord, stops[i + 1].coord);
    }
    const distStr = totalKm > 0 ? (isEn ? `~${Math.round(totalKm)} km` : `全程约 ${Math.round(totalKm)} km`) : '';
    const pillsHtml = stops
      .map((st, i) => {
        const rawLbl = st.query || st.name;
        const baseLbl = isEn ? ctrl.trTerm(rawLbl) : rawLbl;
        const yrTag = st.year < 0 ? (isEn ? `${-st.year} BCE` : `前${-st.year}`) : `${st.year}`;
        const lbl = isMultiYear && st.year !== undefined ? `${baseLbl} (${yrTag})` : baseLbl;
        const cls = i === curIdx ? 'cr-stop-pill is-current' : 'cr-stop-pill';
        return `<button type="button" class="${cls}" data-cidx="${i}"><span class="cr-stop-num">${i + 1}</span><span>${escHtml(lbl)}</span></button>`;
      })
      .join('<span class="cr-stop-arrow">→</span>');
    card.classList.remove('is-hidden', 'is-collapsed');
    card.classList.add('is-custom-route');
    const vf = el('viewport-frame');
    if (vf) vf.classList.add('has-active-journey');
    card.innerHTML =
      `<div class="jc-top-bar">` +
      `<span class="jc-step-badge" style="background:#9e2a2b">${
        isEn ? `Route · ${stops.length} Stops` : `行迹路线 · 共 ${stops.length} 站`
      }</span>` +
      (distStr ? `<span class="cr-dist-label">${distStr}</span>` : '') +
      `<div class="cr-top-actions">` +
      `<button type="button" class="jc-close-btn" id="act-custom-overview" title="${
        isEn ? 'Fit entire route on map' : '全线总览视图'
      }">${isEn ? 'Full Route' : '全线视图'}</button>` +
      `<button type="button" class="jc-close-btn" id="act-close-custom-route" title="${
        isEn ? 'Clear Route (Esc)' : '清除自定义路线 (Esc)'
      }">${isEn ? 'Clear ×' : '清除路线 ×'}</button>` +
      `</div></div>` +
      `<div class="cr-stops-bar"><div class="cr-stops-list">${pillsHtml}</div>` +
      `<div class="jc-controls">` +
      `<button type="button" class="jc-nav-btn" id="act-custom-prev">${ARROW_L} ${isEn ? 'Prev' : '上一站'}</button>` +
      `<button type="button" class="jc-nav-btn is-primary" id="act-custom-next">${isEn ? 'Next' : '下一站'} ${ARROW_R}</button>` +
      `</div></div>`;
    card.querySelectorAll('.cr-stop-pill').forEach((btn) => {
      btn.addEventListener('click', () => ctrl.selectCustomRouteStop(Number(btn.dataset.cidx), true));
    });
    const prevBtn = el('act-custom-prev');
    if (prevBtn) prevBtn.addEventListener('click', () => ctrl.stepCustomRoute(-1));
    const nextBtn = el('act-custom-next');
    if (nextBtn) nextBtn.addEventListener('click', () => ctrl.stepCustomRoute(1));
    const ovBtn = el('act-custom-overview');
    if (ovBtn) {
      ovBtn.addEventListener('click', () => {
        ctrl.closeGenealogyCard();
        ctrl.customRouteStopIdx = -1;
        ctrl.renderCustomRoute(stops);
      });
    }
    const closeBtn = el('act-close-custom-route');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        ctrl.clearCustomRoute();
        ctrl.closeGenealogyCard();
      });
    }
  }

  /* ---------- Map Pinpoint Quiz ---------- */
  function startChallenge(ctrl, opts = {}) {
    ctrl.stopAutoplay();
    ctrl.clearCustomRoute();
    ctrl.closeMilestoneBalloon();
    ctrl.closeGenealogyCard();
    const sb = el('map-search-box');
    if (sb) sb.classList.add('is-hidden');
    const vf = el('viewport-frame');
    if (vf) {
      vf.classList.add('has-active-challenge');
      vf.classList.remove('is-challenge-answered');
    }
    const dock = el('scrubber-dock');
    if (dock) dock.classList.add('is-challenge-locked');
    ctrl.syncChallengeScrubber(true);
    ctrl.challenge = {
      variant: 'locate',
      deck: ctrl.data.buildChallengeDeck({ preferCurrentDynasty: Boolean(opts.preferCurrentDynasty), dynastyIdx: ctrl.dynastyIndex() }),
      index: 0,
      score: 0,
      answered: false,
      pendingGuess: null,
    };
    el('challenge-card').classList.remove('is-hidden');
    const nextRoundBtn = el('act-next-round');
    if (nextRoundBtn) nextRoundBtn.onclick = null;
    const actChal = el('act-challenge');
    if (actChal) actChal.classList.add('is-active');
    const lblChal = el('lbl-challenge') || actChal;
    if (lblChal) {
      lblChal.textContent =
        ctrl.locale === 'en' ? 'Quiz Active · Click to Exit' : '挑战进行中 · 点击退出';
    }
    ctrl.dom.svg.classList.add('is-crosshair');
    ctrl.dom.grpSettlements.classList.add('is-hidden');
    if (ctrl.dom.grpMilestones) ctrl.dom.grpMilestones.classList.add('is-hidden');
    presentChallengeRound(ctrl);
  }

  function stopChallenge(ctrl, keepPaneState = false) {
    ctrl.challenge = null;
    if (ctrl.dom.grpChallenge) ctrl.dom.grpChallenge.innerHTML = '';
    const card = el('challenge-card');
    if (card) card.classList.add('is-hidden');
    const vf = el('viewport-frame');
    if (vf) vf.classList.remove('has-active-challenge', 'is-challenge-answered');
    const dock = el('scrubber-dock');
    if (dock) dock.classList.remove('is-challenge-locked');
    ctrl.syncChallengeScrubber(false);
    const sb = el('map-search-box');
    if (sb) sb.classList.remove('is-hidden');
    const actChal = el('act-challenge');
    if (actChal) actChal.classList.remove('is-active');
    const lblChal = el('lbl-challenge') || actChal;
    if (lblChal) {
      lblChal.textContent =
        ctrl.locale === 'en' ? 'Map Pinpoint · Ancient Place Quiz' : '舆图寻址 · 古地名小试';
    }
    ctrl.dom.svg.classList.remove('is-crosshair');
    const chkSettle = el('chk-settlements');
    ctrl.dom.grpSettlements.classList.toggle('is-hidden', Boolean(chkSettle && !chkSettle.checked));
    const chkMilestones = el('chk-milestones');
    if (ctrl.dom.grpMilestones) {
      ctrl.dom.grpMilestones.classList.toggle(
        'is-hidden',
        Boolean(chkMilestones && !chkMilestones.checked)
      );
    }
    if (!keepPaneState) ctrl.syncImmersivePaneState();
  }

  function presentChallengeRound(ctrl) {
    const q = ctrl.challenge;
    if (!q) return;
    ctrl.dom.grpChallenge.innerHTML = '';
    q.answered = false;
    q.finished = false;
    q.pendingGuess = null;
    const vf = el('viewport-frame');
    if (vf) vf.classList.remove('is-challenge-answered');
    const cur = q.deck[q.index];
    if (!cur) return;
    const defCam = ctrl.renderer.getDefaultCamera();
    if (
      ctrl.renderer.camera.w < defCam.w * 0.92 ||
      Math.hypot(ctrl.renderer.camera.x - defCam.x, ctrl.renderer.camera.y - defCam.y) > 40
    ) {
      ctrl.renderer.resetCamera();
    }
    let roundYear =
      cur.settlement.focusYear !== undefined ? cur.settlement.focusYear : cur.dynasty.focusYear;
    if (cur.settlement.appear !== undefined && roundYear < cur.settlement.appear) {
      roundYear = cur.settlement.appear;
    }
    if (cur.settlement.vanish !== undefined && roundYear > cur.settlement.vanish) {
      roundYear = cur.settlement.vanish;
    }
    ctrl.jumpToYear(ctrl.clampYearToDynasty(cur.dynasty, roundYear));
    ctrl.dom.grpSettlements.classList.add('is-hidden');
    if (ctrl.dom.grpMilestones) ctrl.dom.grpMilestones.classList.add('is-hidden');
    el('challenge-result').classList.add('is-hidden');
    renderChallengeQuestion(ctrl);
  }

  function renderChallengeQuestion(ctrl) {
    const q = ctrl.challenge;
    if (!q || q.index >= q.deck.length) return;
    const cur = q.deck[q.index];
    const isEn = ctrl.locale === 'en';
    el('challenge-step').textContent = isEn
      ? `Q ${q.index + 1} / ${q.deck.length}`
      : `第 ${q.index + 1} / ${q.deck.length} 题`;
    el('challenge-points').textContent = `${ctrl.uiStr('quiz_score', isEn ? 'Score' : '得分')} ${q.score}`;
    const stripParen = (name) => String(name || '').replace(/（[^）]+）|\([^)]+\)/g, '').trim();
    const displayAncientZh = stripParen(cur.settlement.ancient);
    const rawAncientEn = cur.settlement.ancientEn
      ? cur.settlement.ancientEn
      : cur.dynasty.key === 'roc' || cur.dynasty.key === 'prc'
        ? ctrl.trModernCity(displayAncientZh)
        : ctrl.trTerm(displayAncientZh);
    const displayAncientEn = stripParen(rawAncientEn);
    const displayTarget = isEn ? displayAncientEn : displayAncientZh;
    const rawBaseClue = cur.settlement.isPass
      ? isEn
        ? cur.settlement.remarkEn || cur.settlement.remark
        : cur.settlement.remark
      : cur.settlement.remark
        ? ctrl.trTerm(cur.settlement.remark)
        : cur.settlement.isCapital
          ? isEn
            ? 'Imperial / Dynastic Capital'
            : '当朝都城'
          : isEn
            ? 'Strategic Prefecture & Hub'
            : '当朝重镇州府';
    const clue = ctrl.sanitizeChallengeClue(rawBaseClue, cur.settlement, displayTarget);
    const placeEvents = ctrl.collectPlaceEventsForDynasty(
      cur.dynasty,
      cur.settlement.coord[0],
      cur.settlement.coord[1],
      { s: cur.settlement, km: 0 }
    );
    let extraEventStr = '';
    if (placeEvents.length && !cur.settlement.isPass) {
      const ev = placeEvents[0];
      const yrLbl = isEn ? ctrl.formatYear(ev.year) : `${ev.year <= 0 ? '前' + -ev.year : ev.year}年`;
      const cleanEv = ctrl.sanitizeChallengeClue(ev.text, cur.settlement, displayTarget);
      extraEventStr = ` · ${yrLbl}：${cleanEv}`;
    }
    const clueTag = cur.settlement.isPass
      ? isEn
        ? 'Strategic Pass'
        : '雄关形胜'
      : isEn
        ? 'Historical Clue'
        : '当朝掌故';
    const promptHtml = cur.settlement.isPass
      ? isEn
        ? `Click on the map to pinpoint <b>${ctrl.dynastyName(cur.dynasty)}</b>’s strategic pass <b>“${escHtml(displayAncientEn)}”</b>`
        : `请在舆图上标定 <b>【${ctrl.dynastyName(cur.dynasty)}】</b> 时期的天下名关 <b>「${escHtml(displayAncientZh)}」</b>`
      : isEn
        ? `Click on the map to pinpoint <b>${ctrl.dynastyName(cur.dynasty)}</b>’s <b>“${escHtml(displayAncientEn)}”</b>`
        : `请在舆图上标定 <b>【${ctrl.dynastyName(cur.dynasty)}】</b> 时期的 <b>「${escHtml(displayAncientZh)}」</b>`;
    el('challenge-question').innerHTML =
      `<div>${promptHtml}</div>` +
      `<div class="challenge-clue-box"><span class="clue-tag">${clueTag}</span><span>${escHtml(clue + extraEventStr)}</span></div>`;
  }

  function previewGuess(ctrl, svgX, svgY) {
    const q = ctrl.challenge;
    if (!q || q.answered) return;
    q.pendingGuess = [svgX, svgY];
    const grp = ctrl.dom.grpChallenge;
    grp.innerHTML = '';
    const gPin = svgNode('g', { 'data-x': svgX.toFixed(1), 'data-y': svgY.toFixed(1) }, grp);
    svgNode('circle', { class: 'guess-preview-ring', r: 10 }, gPin);
    svgNode('circle', { class: 'guess-pin', r: 4.5 }, gPin);
    ctrl.renderer.rescaleSvgTypography();
    el('challenge-verdict').textContent =
      ctrl.locale === 'en'
        ? 'Pin placed. Tap elsewhere to adjust, or confirm below.'
        : '已落针，可点击他处微调位置，或点击下方确认作答。';
    el('act-next-round').innerHTML =
      ctrl.locale === 'en' ? `Confirm Pin ${ARROW_R}` : `确认落针 ${ARROW_R}`;
    el('challenge-result').classList.remove('is-hidden');
  }

  function confirmGuess(ctrl) {
    const q = ctrl.challenge;
    if (!q || q.answered || !q.pendingGuess) return;
    const cur = q.deck[q.index];
    const [gx, gy] = q.pendingGuess;
    const guessGeo = ctrl.renderer.projector.toGeo(gx, gy);
    const ev = ctrl.data.evaluateChallengeGuess(guessGeo, cur.settlement.coord);
    q.answered = true;
    q.lastKm = ev.km;
    q.lastPts = ev.points;
    q.score += ev.points;
    const vf = el('viewport-frame');
    if (vf) vf.classList.add('is-challenge-answered');
    ctrl.dom.grpChallenge.innerHTML = '';
    const [ax, ay] = ctrl.renderer.projector.toScreen(
      cur.settlement.coord[0],
      cur.settlement.coord[1]
    );
    const radPx =
      (200 / (111 * Math.cos(cur.settlement.coord[1] * DEG_TO_RAD))) * ctrl.renderer.projector.scale;
    svgNode(
      'circle',
      { class: 'target-ring', cx: ax.toFixed(1), cy: ay.toFixed(1), r: radPx.toFixed(1) },
      ctrl.dom.grpChallenge
    );
    svgNode(
      'line',
      {
        class: 'error-line',
        x1: gx.toFixed(1),
        y1: gy.toFixed(1),
        x2: ax.toFixed(1),
        y2: ay.toFixed(1),
      },
      ctrl.dom.grpChallenge
    );
    const gp = svgNode('g', { 'data-x': gx.toFixed(1), 'data-y': gy.toFixed(1) }, ctrl.dom.grpChallenge);
    svgNode('circle', { class: 'guess-pin', r: 4.5 }, gp);
    const ansG = svgNode('g', { 'data-x': ax.toFixed(1), 'data-y': ay.toFixed(1) }, ctrl.dom.grpChallenge);
    svgNode('circle', { class: 'answer-pin', r: 5 }, ansG);
    const ansAncEn = cur.settlement.ancientEn
      ? cur.settlement.ancientEn
      : cur.dynasty.key === 'roc' || cur.dynasty.key === 'prc'
        ? ctrl.trModernCity(cur.settlement.ancient)
        : ctrl.trTerm(cur.settlement.ancient);
    const ansModEn = cur.settlement.modernEn || ctrl.trModernCity(cur.settlement.modern);
    const lbl = svgNode(
      'text',
      { x: 8, y: 4, style: 'font-size:12px;font-weight:700;fill:#1f5f3e;filter:url(#label-halo)' },
      ansG
    );
    lbl.textContent =
      ctrl.locale === 'en'
        ? `${ansAncEn} (${ansModEn})`
        : `${cur.settlement.ancient}（今${cur.settlement.modern}）`;
    ctrl.renderer.rescaleSvgTypography();
    renderChallengeVerdict(ctrl);
  }

  function renderChallengeVerdict(ctrl) {
    const q = ctrl.challenge;
    if (!q || !q.answered) return;
    const cur = q.deck[q.index];
    const isEn = ctrl.locale === 'en';
    const km = q.lastKm || 0;
    const pts = q.lastPts || 0;
    el('challenge-points').textContent = `${ctrl.uiStr('quiz_score', isEn ? 'Score' : '得分')} ${q.score}`;
    const comment =
      pts === 100
        ? ctrl.uiStr('verdict_100', isEn ? 'Bullseye!' : '正中靶心！')
        : pts >= 80
          ? ctrl.uiStr('verdict_80', isEn ? 'Very close!' : '非常接近！')
          : pts >= 55
            ? ctrl.uiStr('verdict_55', isEn ? 'Broadly right.' : '方位基本正确。')
            : pts > 0
              ? ctrl.uiStr('verdict_25', isEn ? 'A bit far.' : '稍有点远。')
              : ctrl.uiStr('verdict_0', isEn ? 'Way off.' : '偏离较远。');
    const ansAncEn = cur.settlement.ancientEn || ctrl.trTerm(cur.settlement.ancient);
    const ansModEn = cur.settlement.modernEn || ctrl.trModernCity(cur.settlement.modern);
    el('challenge-verdict').innerHTML = isEn
      ? `${comment} Off by <b>${km} km</b> (+${pts} pts) · Answer: ${escHtml(ansAncEn)} (${escHtml(ansModEn)})`
      : `${comment} 偏差 <b>${km} 公里</b>（+${pts} 分）· 答案：${escHtml(cur.settlement.ancient)}（今${escHtml(cur.settlement.modern)}）`;
    el('act-next-round').innerHTML =
      q.index + 1 >= q.deck.length
        ? ctrl.uiStr('quiz_see_result', isEn ? 'See Result' : '查看成绩')
        : `${isEn ? 'Next' : '下一题'} ${ARROW_R}`;
    el('challenge-result').classList.remove('is-hidden');
  }

  function nextRound(ctrl) {
    const q = ctrl.challenge;
    if (!q) return;
    if (!q.answered) {
      if (q.pendingGuess) confirmGuess(ctrl);
      return;
    }
    if (q.index + 1 >= q.deck.length) {
      renderChallengeSummary(ctrl);
      return;
    }
    q.index++;
    presentChallengeRound(ctrl);
  }

  function renderChallengeSummary(ctrl) {
    const q = ctrl.challenge;
    if (!q) return;
    if (ctrl.dom.grpChallenge) ctrl.dom.grpChallenge.innerHTML = '';
    const isEn = ctrl.locale === 'en';
    const score = q.score;
    const max = q.deck.length * 100;
    const titleKey =
      score >= 850 ? 'title_850' : score >= 650 ? 'title_650' : score >= 400 ? 'title_400' : 'title_0';
    const titleTxt = ctrl.uiStr(titleKey, '');
    el('challenge-step').textContent = isEn ? `Result ${score}/${max}` : `成绩 ${score}/${max}`;
    el('challenge-question').innerHTML =
      `<div>${escHtml(titleTxt)}</div>` +
      `<div class="challenge-clue-box"><span class="clue-tag">${isEn ? 'Total' : '总分'}</span><span>${escHtml(
        isEn
          ? `${score} / ${max} points across ${q.deck.length} rounds.`
          : `共 ${q.deck.length} 题，累计 ${score} / ${max} 分。`
      )}</span></div>`;
    el('challenge-verdict').textContent = ctrl.uiStr(
      'quiz_again_msg',
      isEn ? 'Play again, or close to return to free browsing.' : '可再战一局，或关闭回到自由浏览。'
    );
    el('act-next-round').innerHTML = ctrl.uiStr('quiz_again', isEn ? 'Play Again' : '再来一局');
    el('challenge-result').classList.remove('is-hidden');
    q.finished = true;
    const btn = el('act-next-round');
    btn.onclick = () => {
      btn.onclick = null;
      startChallenge(ctrl, { preferCurrentDynasty: false });
    };
  }

  window.AtlasFullUI = window.AtlasFullUI || {};
  window.AtlasFullUI.RoutesQuiz = {
    renderPersonJourney,
    drawCustomRouteOverlay,
    renderCustomRouteCard,
    startChallenge,
    stopChallenge,
    presentChallengeRound,
    previewGuess,
    confirmGuess,
    nextRound,
    renderChallengeSummary,
    buildArcSegment,
  };
})();
