/* JSB-1229-FULL · Panels: chronicle pane, genealogy/person card, milestone balloon, i18n glue. */
(function () {
  'use strict';

  const escHtml = (window.AtlasFullUI && window.AtlasFullUI.escHtml) || ((s) => String(s == null ? '' : s));

  function el(id) {
    return document.getElementById(id);
  }

  function setText(id, text) {
    const n = el(id);
    if (n) n.textContent = text == null ? '' : String(text);
  }

  function clearNode(n) {
    if (n) n.innerHTML = '';
  }

  function formatYearShort(year) {
    return year < 0 ? '前' + -year : String(year);
  }

  function formatYearLong(year, lang) {
    if (lang === 'en') return year < 0 ? `${-year} BCE` : `${year} CE`;
    return year < 0 ? `公元前${-year}年` : `公元${year}年`;
  }

  /* ---------- Chronicle pane ---------- */
  function renderChronicle(ctrl, dynasty, year) {
    const isEn = ctrl.locale === 'en';
    if (!dynasty) return;
    document.documentElement.style.setProperty('--dynasty-accent', dynasty.tint || '#3a3733');
    if (ctrl.dom.svg) ctrl.dom.svg.setAttribute('data-dynasty', dynasty.key || '');
    setText('dynasty-title', ctrl.dynastyName(dynasty));
    setText(
      'dynasty-span',
      `${ctrl.formatYear(dynasty.fromYear, true)} — ${ctrl.formatYear(dynasty.toYear, true)}`
    );
    setText('dynasty-seat', ctrl.dynastySeat(dynasty));
    setText('dynasty-summary', ctrl.dynastySummary(dynasty));

    const list = el('milestone-list');
    if (list) {
      list.innerHTML = '';
      const activeIdx = ctrl.data.getActiveMilestoneIndex(dynasty.key, year);
      (dynasty.milestones || []).forEach((m, idx) => {
        const li = document.createElement('li');
        if (idx === activeIdx) li.classList.add('is-current');
        if (idx < activeIdx) li.classList.add('is-past');
        if (idx > activeIdx) li.classList.add('is-future');
        const yr = document.createElement('span');
        yr.className = 'ev-yr';
        yr.textContent = isEn ? ctrl.formatYear(m.year, true) : `${formatYearShort(m.year)} 年`;
        const txt = document.createElement('span');
        txt.textContent = ctrl.milestoneHeadline(dynasty, m);
        li.appendChild(yr);
        li.appendChild(txt);
        li.addEventListener('click', () => {
          ctrl.stopAutoplay();
          ctrl.jumpToYear(ctrl.clampYearToDynasty(dynasty, m.year));
          ctrl.openMilestoneBalloon(dynasty, m);
        });
        list.appendChild(li);
      });
      const cur = list.querySelector('li.is-current');
      if (cur && typeof cur.scrollIntoView === 'function') {
        cur.scrollIntoView({ block: 'nearest' });
      }
    }
    updateMobileChronicleLabel(ctrl, dynasty);
  }

  function updateMobileChronicleLabel(ctrl, dynasty) {
    const btn = el('act-mobile-chronicle');
    if (!btn) return;
    const isEn = ctrl.locale === 'en';
    const cur = dynasty || ctrl.currentDynasty();
    const count = (cur && cur.milestones && cur.milestones.length) || 0;
    const open = ctrl.dom.workspace.classList.contains('is-mobile-chronicle-open');
    btn.textContent = open
      ? isEn
        ? 'Collapse ▾'
        : '收起史志 ▾'
      : isEn
        ? `Chronicle (${count}) ▲`
        : `史志 · 事件 (${count}) ▲`;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  /* ---------- Milestone balloon ---------- */
  function openMilestoneBalloon(ctrl, dynasty, m, opts = {}) {
    const balloon = el('milestone-balloon');
    if (!balloon) return;
    const isAuto = Boolean(opts && opts.isAuto);
    const list = dynasty.milestones || [];
    const idx = list.indexOf(m);
    if (!isAuto && ctrl.dismissedCalloutIds && idx >= 0) ctrl.dismissedCalloutIds.delete(`${dynasty.key}:${idx}`);
    ctrl.activeMilestone = {
      dynastyKey: dynasty.key,
      milestone: m,
      idx,
      year: ctrl.year,
      isAuto,
    };
    if (ctrl.renderer) ctrl.renderer.updateMilestoneStates(dynasty, ctrl.year);
    if (!m.coord) {
      closeMilestoneBalloon(ctrl);
      return;
    }
    const isEn = ctrl.locale === 'en';
    const yrText = ctrl.formatYear(m.year);
    const siteStr = ctrl.milestoneSite(dynasty, m);
    const traceTitle = isEn ? 'Click to trace place history' : '点击查看此地历代沿革（点地溯源）';
    const traceSuffix = isEn ? 'History ›' : '沿革 ›';
    const placeHtml = siteStr
      ? `<button type="button" class="ep-place" title="${traceTitle}">${escHtml(siteStr)} · ${traceSuffix}</button>`
      : '';
    const closeTitle = isEn ? 'Dismiss event callout' : '关闭此事件浮签';
    balloon.innerHTML =
      `<div class="ep-head"><span class="ep-year">${escHtml(yrText)} · ${escHtml(ctrl.eventEraLabel(dynasty, m))}</span>` +
      placeHtml +
      `<button type="button" class="ep-close" title="${closeTitle}" aria-label="${closeTitle}">×</button></div>` +
      `<div class="ep-text">${escHtml(ctrl.milestoneHeadline(dynasty, m))}</div>`;
    const placeBtn = balloon.querySelector('.ep-place');
    if (placeBtn && m.coord) {
      placeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const co = ctrl.findCoLocatedSettlement(dynasty, m.coord[0], m.coord[1], 28);
        const target = co ? co.coord : m.coord;
        ctrl.openGenealogyAt(target[0], target[1]);
      });
    }
    const closeBtn = balloon.querySelector('.ep-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (ctrl.dismissedCalloutIds && idx >= 0) ctrl.dismissedCalloutIds.add(`${dynasty.key}:${idx}`);
        closeMilestoneBalloon(ctrl);
      });
    }
    balloon.classList.remove('is-hidden', 'is-offscreen');
    const vf = el('viewport-frame');
    if (vf) vf.classList.add('has-open-milestone-balloon');
    if (ctrl.renderer) ctrl.renderer.positionMilestoneBalloon();
  }

  function closeMilestoneBalloon(ctrl) {
    const balloon = el('milestone-balloon');
    ctrl.activeMilestone = null;
    if (balloon) {
      balloon.classList.add('is-hidden');
      balloon.classList.remove('is-offscreen');
    }
    const vf = el('viewport-frame');
    if (vf) vf.classList.remove('has-open-milestone-balloon');
    if (ctrl.dom.grpMilestones) {
      ctrl.dom.grpMilestones
        .querySelectorAll('.milestone-pin.is-active')
        .forEach((n) => n.classList.remove('is-active'));
    }
  }

  function syncAutoMilestoneBalloon(ctrl, dynasty) {
    const balloon = el('milestone-balloon');
    if (!balloon || !dynasty) return;
    const hidden =
      !el('chk-milestones') || !el('chk-milestones').checked ||
      ctrl.dom.grpMilestones.classList.contains('is-hidden');
    const isMobile = window.innerWidth <= 900;
    const genCard = el('genealogy-card');
    const busy =
      isMobile &&
      (ctrl.dom.workspace.classList.contains('is-mobile-chronicle-open') ||
        (genCard && !genCard.classList.contains('is-hidden')));
    if (hidden || ctrl.playing || ctrl.challenge || ctrl.activePerson || busy) {
      if (ctrl.activeMilestone && ctrl.activeMilestone.isAuto) closeMilestoneBalloon(ctrl);
      return;
    }
    if (
      ctrl.activeMilestone &&
      !ctrl.activeMilestone.isAuto &&
      ctrl.activeMilestone.dynastyKey === dynasty.key &&
      ctrl.activeMilestone.year === ctrl.year &&
      !balloon.classList.contains('is-hidden')
    ) {
      if (ctrl.renderer) ctrl.renderer.positionMilestoneBalloon();
      return;
    }
    const activeIdx = ctrl.data.getActiveMilestoneIndex(dynasty.key, ctrl.year);
    const m = activeIdx >= 0 ? (dynasty.milestones || [])[activeIdx] : null;
    if (!m || !m.coord || (ctrl.dismissedCalloutIds && ctrl.dismissedCalloutIds.has(`${dynasty.key}:${activeIdx}`))) {
      closeMilestoneBalloon(ctrl);
      return;
    }
    openMilestoneBalloon(ctrl, dynasty, m, { isAuto: true });
  }

  /* ---------- Genealogy card ---------- */
  function renderGenealogy(ctrl, lng, lat, customLabel, opts = {}) {
    const card = el('genealogy-card');
    if (!card) return null;
    const isEn = ctrl.locale === 'en';
    let info;
    try {
      info = ctrl.data.buildGenealogy(lng, lat, { year: ctrl.year, lang: ctrl.locale });
    } catch (err) {
      console.error('[full/ui] buildGenealogy failed:', err);
      return null;
    }
    ctrl.activeGenealogy = info;
    ctrl.activePerson = null;
    ctrl.activeGenealogyEventsOnly = Boolean(opts.eventsOnly);
    if (opts.returnPerson) ctrl.activeReturnPerson = opts.returnPerson;
    else if (!opts.fromYearSync) ctrl.activeReturnPerson = null;
    const samePlace =
      Array.isArray(ctrl.activeTrace) &&
      Math.hypot(ctrl.activeTrace[0] - lng, ctrl.activeTrace[1] - lat) < 0.01;
    ctrl.activeTrace = [lng, lat];
    if (customLabel != null) ctrl.activeTraceLabel = String(customLabel).trim();
    else if (!samePlace) ctrl.activeTraceLabel = '';
    ctrl.activeCustomRouteStop = Boolean(opts.onCustomRouteStop);

    const kicker = el('txt-genealogy-kicker');
    if (kicker) kicker.textContent = ctrl.uiStr('trace_kicker', isEn ? 'Place Genealogy · 2,400 Years' : '点地溯源 · 古今政区沿革');

    let heading = info.titleMain || '';
    if (info.titleSuffix) heading += info.titleSuffix;
    if (customLabel && customLabel !== info.titleMain) {
      const lbl = isEn ? ctrl.trTerm(customLabel) : customLabel;
      if (lbl && !heading.includes(lbl)) heading = `${lbl} · ${heading}`;
    }
    setText('genealogy-heading', heading);

    card.classList.remove('is-hidden');
    const vf = el('viewport-frame');
    if (vf) vf.classList.add('has-active-genealogy');
    renderGenealogyBody(ctrl, info, lng, lat, opts);
    if (ctrl.renderer) ctrl.renderer.syncTracedPrefecture();
    return info;
  }

  function renderGenealogyBody(ctrl, info, lng, lat, opts = {}) {
    const isEn = ctrl.locale === 'en';
    const subEl = el('genealogy-sub');
    const loreEl = el('genealogy-lore');
    const listEl = el('genealogy-timeline');
    const scrollEl = el('genealogy-body') || listEl;
    if (!subEl || !listEl) return;
    const rows = info.rows || [];
    const totalEvents = info.totalEvents || 0;
    const capDynasties = info.capDynasties || 0;
    const coordText = `${Number(lng).toFixed(2)}°E, ${Number(lat).toFixed(2)}°N${
      capDynasties > 0 ? (isEn ? ` · Capital in ${capDynasties} dynasties` : ` · ${capDynasties} 朝都城`) : ''
    }`;
    const ret = ctrl.activeReturnPerson;
    const retBtn = ret
      ? `<button type="button" class="gen-filter-pill" id="act-return-person">‹ ${escHtml(isEn ? ret.profile.en : ret.profile.zh)}</button>`
      : '';
    if (totalEvents > 0 || retBtn) {
      const btnLabel = ctrl.activeGenealogyEventsOnly
        ? isEn ? 'All Dynasties' : '历代全览'
        : isEn ? `Chronicles · ${totalEvents}` : `史事纪要 · ${totalEvents}`;
      const filterBtn = totalEvents > 0
        ? `<button type="button" class="gen-filter-pill gen-ev-toggle${ctrl.activeGenealogyEventsOnly ? ' is-active' : ''}">${btnLabel}</button>`
        : '';
      subEl.innerHTML = `<span>${escHtml(coordText)}</span><span class="person-sub-actions">${retBtn}${filterBtn}</span>`;
      const rbtn = el('act-return-person');
      if (rbtn && ret) {
        rbtn.addEventListener('click', (e) => {
          e.stopPropagation();
          ctrl.openPersonChronicle(ret.profile, ret.eventIdx);
        });
      }
      const fbtn = subEl.querySelector('.gen-ev-toggle');
      if (fbtn) {
        fbtn.addEventListener('click', (e) => {
          e.stopPropagation();
          ctrl.activeGenealogyEventsOnly = !ctrl.activeGenealogyEventsOnly;
          renderGenealogyBody(ctrl, info, lng, lat, opts);
        });
      }
    } else {
      subEl.textContent = coordText;
    }

    if (loreEl) {
      const lore = info.lore;
      if (lore && !ctrl.activeGenealogyEventsOnly) {
        const badge = isEn ? 'Place Lore' : lore.badge || '地名志';
        const tag = isEn ? lore.tagEn || lore.tag || '' : lore.tag || '';
        const desc = isEn ? lore.descEn || lore.desc || '' : lore.desc || '';
        loreEl.innerHTML =
          `<div class="pass-lore-head"><span class="pass-lore-badge">${escHtml(badge)}</span><span class="pass-lore-range">${escHtml(tag)}</span></div>` +
          `<div class="pass-lore-desc">${escHtml(desc)}</div>`;
        loreEl.classList.remove('is-hidden');
      } else {
        loreEl.innerHTML = '';
        loreEl.classList.add('is-hidden');
      }
    }

    listEl.innerHTML = '';
    const visibleRows = ctrl.activeGenealogyEventsOnly
      ? rows.filter((r) => (r.events && r.events.length) || r.isCapital)
      : rows;
    for (const r of visibleRows) {
      const li = document.createElement('li');
      const curDyn = ctrl.currentDynasty();
      if (curDyn && r.dynastyKey === curDyn.key) li.classList.add('is-current');
      const adminHits = r.adminHits || [];
      const mainStr = adminHits.length
        ? adminHits.join(' · ')
        : r.polity
          ? ctrl.trTerm(r.polity)
          : isEn ? '(Beyond recorded administration)' : '（域外 / 未设郡县）';
      const capLabel = isEn ? 'Capital' : '王朝都城';
      const capBadge = r.isCapital ? `<span class="t-cap-badge">${escHtml(capLabel)}</span>` : '';
      const subParts = [];
      if (adminHits.length && r.polity) subParts.push(`${isEn ? 'Under ' : '属 '}${ctrl.trTerm(r.polity)}`);
      if (r.near) {
        const near = r.near;
        const distStr = near.km < 25 ? (isEn ? 'at this site' : '即此地') : `${Math.round(near.km)} km`;
        const city = isEn ? near.ancient || '' : near.ancient;
        subParts.push(isEn ? `Near ${city} (${distStr})` : `邻近古城：${city}（${distStr}）`);
        if (near.km < 25 && near.remark) subParts.push(isEn ? ctrl.trTerm(near.remark) : near.remark);
      }
      let eventsHtml = '';
      if (r.events && r.events.length) {
        const items = r.events
          .map((ev, evIdx) => {
            const yrLabel = isEn ? ctrl.formatYear(ev.year) : `${ev.year <= 0 ? '前' + -ev.year : ev.year}年`;
            return `<div class="t-ev-row" data-ev-idx="${evIdx}"><span class="t-ev-yr">▸ ${escHtml(yrLabel)}</span><span class="t-ev-txt">${escHtml(isEn ? ev.textEn || ev.text : ev.text)}</span></div>`;
          })
          .join('');
        eventsHtml = `<div class="t-events">${items}</div>`;
      }
      li.innerHTML =
        `<span class="t-era">${escHtml(ctrl.dynastyNameByKey(r.dynastyKey))}</span>` +
        `<span class="t-val">${escHtml(mainStr)}${capBadge}${
          subParts.length ? `<span class="t-sub">${escHtml(subParts.join(' · '))}</span>` : ''
        }${eventsHtml}</span>`;
      li.querySelectorAll('.t-ev-row').forEach((rowEl) => {
        rowEl.addEventListener('click', (e) => {
          e.stopPropagation();
          const ev = (r.events || [])[Number(rowEl.dataset.evIdx)];
          if (!ev) return;
          ctrl.stopAutoplay();
          const dyn = ctrl.dynastyByKey(r.dynastyKey);
          const targetY = dyn ? ctrl.clampYearToDynasty(dyn, ev.year) : ev.year;
          ctrl.jumpToYear(targetY);
          if (ev.milestone && dyn) ctrl.openMilestoneBalloon(dyn, ev.milestone);
        });
      });
      li.addEventListener('click', () => {
        ctrl.stopAutoplay();
        const dyn = ctrl.dynastyByKey(r.dynastyKey);
        ctrl.jumpToYear(dyn ? dyn.focusYear : r.year || ctrl.year);
      });
      listEl.appendChild(li);
    }
    const curLi = listEl.querySelector('li.is-current');
    if (scrollEl) {
      if (curLi && typeof curLi.scrollIntoView === 'function' && !opts.preserveScroll) {
        const top = curLi.offsetTop - (scrollEl === listEl ? listEl.offsetTop : 0);
        scrollEl.scrollTop = Math.max(0, top - scrollEl.clientHeight * 0.35);
      } else if (!opts.preserveScroll) {
        scrollEl.scrollTop = 0;
      }
    }
  }

  function closeGenealogyCard(ctrl) {
    const hadPerson = Boolean(ctrl.activePerson);
    ctrl.activeTrace = null;
    ctrl.activeTraceLabel = '';
    ctrl.activeGenealogy = null;
    ctrl.activePerson = null;
    ctrl.activePersonEventIdx = -1;
    ctrl.activeReturnPerson = null;
    if (ctrl.personTimer) {
      clearInterval(ctrl.personTimer);
      ctrl.personTimer = null;
    }
    const kickerEl = el('txt-genealogy-kicker');
    if (kickerEl) kickerEl.textContent = ctrl.uiStr('trace_kicker', ctrl.locale === 'en' ? 'Place Genealogy · 2,400 Years' : '点地溯源 · 古今政区沿革');
    const card = el('genealogy-card');
    if (card) {
      card.classList.add('is-hidden');
      card.classList.remove('is-sheet-expanded');
    }
    const expandBtn = el('act-expand-genealogy');
    if (expandBtn) {
      expandBtn.setAttribute('aria-expanded', 'false');
      expandBtn.textContent = '⤢';
    }
    const loreEl = el('genealogy-lore');
    if (loreEl) {
      loreEl.innerHTML = '';
      loreEl.classList.add('is-hidden');
    }
    const vf = el('viewport-frame');
    if (vf) vf.classList.remove('has-active-genealogy', 'has-active-person');
    ctrl.activeTrace = null;
    ctrl.activeGenealogyEventsOnly = false;
    if (ctrl.dom.grpGenealogy) ctrl.dom.grpGenealogy.innerHTML = '';
    if (ctrl.dom.grpJourney && !ctrl.activeCustomRoute) ctrl.dom.grpJourney.innerHTML = '';
    if (hadPerson && ctrl._updateAutoplayUi) ctrl._updateAutoplayUi();
    if (ctrl.renderer) ctrl.renderer.syncTracedPrefecture();
  }

  /* ---------- Person chronicle card ---------- */
  function renderPersonChronicle(ctrl, profile, events, curIdx) {
    const isEn = ctrl.locale === 'en';
    const kicker = el('txt-genealogy-kicker');
    if (kicker) kicker.textContent = isEn ? 'Person Chronicle · Life Across Time & Space' : '点人溯事 · 人物生平纪事';
    const span = profile.span || [];
    const spanStr = span.length === 2
      ? `（${isEn ? `${span[0] < 0 ? -span[0] + ' BCE' : span[0] + ' CE'} — ${span[1] < 0 ? -span[1] + ' BCE' : span[1] + ' CE'}` : `${formatYearShort(span[0])} — ${formatYearShort(span[1])}`}）`
      : '';
    setText('genealogy-heading', `${isEn ? profile.en || profile.zh : profile.zh}${spanStr}`);
    const loreEl = el('genealogy-lore');
    if (loreEl) {
      const subTitle = isEn ? profile.courtesyEn || '' : profile.courtesyZh || '';
      const aliases = (profile.aliases || []).slice(0, 4).join(' · ');
      if (subTitle || aliases) {
        loreEl.innerHTML =
          `<div class="pass-lore-head"><span class="pass-lore-badge">${isEn ? 'Biography' : '人物小传'}</span><span class="pass-lore-range">${escHtml(subTitle)}</span></div>` +
          (aliases ? `<div class="pass-lore-desc">${escHtml((isEn ? 'Also searched as: ' : '字号 / 检索词：') + aliases)}</div>` : '');
        loreEl.classList.remove('is-hidden');
      } else {
        loreEl.innerHTML = '';
        loreEl.classList.add('is-hidden');
      }
    }
    const dynCount = new Set(events.map((e) => e.dynasty && e.dynasty.key)).size;
    const subEl = el('genealogy-sub');
    if (subEl) {
      const summaryTxt = isEn
        ? `${events.length} events · ${dynCount} era${dynCount > 1 ? 's' : ''}`
        : `共 ${events.length} 处史事 · 历 ${dynCount} 朝`;
      subEl.innerHTML =
        `<span>${escHtml(summaryTxt)}</span>` +
        `<span class="person-sub-actions">` +
        `<button type="button" class="gen-filter-pill" id="act-person-prev" title="${isEn ? 'Previous event' : '上一处史事'}">‹</button>` +
        `<button type="button" class="gen-filter-pill${curIdx < 0 ? ' is-active' : ''}" id="act-person-overview">${isEn ? 'Overview' : '全图总览'}</button>` +
        `<button type="button" class="gen-filter-pill" id="act-person-next" title="${isEn ? 'Next event' : '下一处史事'}">›</button>` +
        `</span>`;
      const prev = el('act-person-prev');
      const next = el('act-person-next');
      const ov = el('act-person-overview');
      if (prev) prev.addEventListener('click', () => ctrl.stepPersonEvent(-1));
      if (next) next.addEventListener('click', () => ctrl.stepPersonEvent(1));
      if (ov) ov.addEventListener('click', () => ctrl.selectPersonEvent(-1, true));
    }
    const listEl = el('genealogy-timeline');
    const scrollEl = el('genealogy-body') || listEl;
    if (!listEl) return;
    listEl.innerHTML = '';
    let activeLi = null;
    events.forEach((ev, idx) => {
      const li = document.createElement('li');
      li.className = 'person-ev-row' + (idx === curIdx ? ' is-current' : '');
      if (idx === curIdx) activeLi = li;
      const yrStr = isEn ? ctrl.formatYear(ev.year) : `${ev.year <= 0 ? '前' + -ev.year : ev.year}年`;
      const siteLabel = isEn
        ? ev.siteEn || ctrl.trTerm(ev.siteZh)
        : `${ev.siteZh}${ev.modernZh && !String(ev.siteZh).includes(ev.modernZh) ? `（今${ev.modernZh}）` : ''}`;
      const quoteTxt = isEn ? ev.quoteEn || '' : ev.quoteZh || '';
      const quoteHtml = quoteTxt ? `<span class="person-ev-quote">${escHtml(quoteTxt)}</span>` : '';
      li.innerHTML =
        `<span class="t-era person-era-col"><span class="person-idx-line"><span class="cr-stop-num">${idx + 1}</span><span>${escHtml(yrStr)}</span></span>` +
        `<span class="t-sub">${escHtml(ctrl.dynastyName(ev.dynasty))}</span></span>` +
        `<span class="t-val"><span class="person-site-line"><span>${escHtml(siteLabel)}</span>` +
        `<button type="button" class="ev-journey-btn person-place-btn" data-idx="${idx}">${isEn ? 'Place ›' : '沿革 ›'}</button></span>` +
        `<span class="t-sub person-ev-copy">${escHtml(isEn ? ev.textEn || ev.textZh || '' : ev.textZh || '')}</span>${quoteHtml}</span>`;
      li.addEventListener('click', () => ctrl.selectPersonEvent(idx, true));
      const traceBtn = li.querySelector('.person-place-btn');
      if (traceBtn) {
        traceBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const saved = { profile, eventIdx: idx };
          const dyn = ev.dynasty || ctrl.currentDynasty();
          ctrl.jumpToYear(dyn ? ctrl.clampYearToDynasty(dyn, ev.year) : ev.year);
          ctrl.openGenealogyAt(ev.coord[0], ev.coord[1], ev.siteZh, { returnPerson: saved });
        });
      }
      listEl.appendChild(li);
    });
    if (scrollEl) {
      if (activeLi && typeof activeLi.scrollIntoView === 'function') activeLi.scrollIntoView({ block: 'nearest' });
      else scrollEl.scrollTop = 0;
    }
  }

  /* ---------- Locale static labels ---------- */
  function applyLocale(ctrl) {
    const isEn = ctrl.locale === 'en';
    document.documentElement.lang = isEn ? 'en' : 'zh-CN';
    const t = (key, fallback) => ctrl.uiStr(key, fallback);
    setText('txt-seal', t('brand_seal', '江山时序'));
    setText('txt-subtitle', t('brand_sub', isEn ? 'Historical Atlas of China · 403 BCE → Today' : '中国历史地图 · 战国 → 今'));
    setText('lbl-layers-btn', t('btn_layers', isEn ? 'Layers' : '图层'));
    setText('lbl-locale', isEn ? '中' : 'EN');
    setText('lbl-polities', t('toggle_realms', isEn ? 'Territories' : '历史疆域'));
    setText('lbl-prefectures', t('toggle_modern', isEn ? 'Prefectures' : '州道政区'));
    setText('lbl-settlements', t('toggle_cities', isEn ? 'Cities' : '古地名'));
    setText('lbl-corridors', t('toggle_routes', isEn ? 'Passes & Routes' : '关河丝路'));
    setText('lbl-milestones', t('toggle_events', isEn ? 'Events' : '重大事件'));
    setText('lbl-terrain-chk', t('toggle_terrain', isEn ? 'Terrain & Rivers' : '山川水系'));
    setText('lbl-provinces', t('toggle_modern', isEn ? 'Modern Borders' : '现代省界'));
    setText('lbl-prov-names', t('toggle_modern_labels', isEn ? 'Province Names' : '现代省名'));
    setText('txt-layer-grp-hist', t('layer_grp_hist', isEn ? 'Historical map layers' : '历史舆图要素'));
    setText('txt-layer-grp-mod', t('layer_grp_mod', isEn ? 'Terrain & modern reference' : '山川与现代参照'));
    setText('lbl-reset-camera', t('btn_reset', isEn ? 'Reset' : '复位视图'));
    const resetBtn = el('act-reset-camera');
    if (resetBtn) resetBtn.title = isEn ? 'Reset View' : '复位视图';
    const layersBtn = el('act-layers-menu');
    if (layersBtn) layersBtn.title = isEn ? 'Toggle map layers' : '展开或收起地图图层开关';
    const traceHintText = document.querySelector('#grp-settlements .cap-hint-text');
    if (traceHintText) {
      traceHintText.textContent = isEn
        ? '◆ Click city · 2,000 yrs of history ›'
        : '◆ 点按城池 · 阅两千年身世 ›';
      const hintBg = traceHintText.parentNode && traceHintText.parentNode.querySelector('.cap-hint-bg');
      if (hintBg) {
        const pillW = isEn ? 132 : 112;
        hintBg.setAttribute('x', String(-pillW * 0.5));
        hintBg.setAttribute('width', String(pillW));
      }
    }
    setText('txt-seat-label', t('capital_k', isEn ? 'Capital' : '都城'));
    setText('txt-milestones-heading', t('events_h', isEn ? 'Major Events' : '重大事件'));
    setText('txt-disclaimer', t('caveat', isEn ? 'Territories are schematic approximations.' : '历史疆域与政区为示意性近似，非精确测绘边界。'));
    setText('txt-year-suffix', t('year_unit', isEn ? 'CE' : '年'));
    setText('lbl-toggle-pane', isEn ? 'Map' : '全图');
    const searchInp = el('inp-map-search');
    if (searchInp) {
      searchInp.placeholder = isEn
        ? 'Search people / places / prefectures / eras'
        : '搜人物 / 古今地名 / 州府 / 年号';
    }
    const guide = el('gesture-guide');
    if (guide) {
      guide.textContent = isEn
        ? 'Wheel zoom · Drag pan · Click city or double-click for history · ← → events (Shift ±10y) · Space play'
        : '滚轮缩放 · 拖拽平移 · 点击城名或双击任意处查沿革 · ← → 逐事件跳转（Shift+← → ±10年） · 空格播放';
    }
    setText('txt-genealogy-kicker', isEn ? 'Place Genealogy · 2,400 Years' : '点地溯源 · 古今政区沿革');
    const autoplay = el('act-autoplay');
    if (autoplay) {
      autoplay.title = isEn ? 'Autoplay / Pause (Space)' : '自动播放 / 暂停（空格）';
      autoplay.setAttribute('aria-label', isEn ? 'Play' : '播放');
    }
    const prev = el('act-step-prev');
    const next = el('act-step-next');
    if (prev) prev.title = isEn ? 'Previous historical node (←) · Shift+← -10y' : '上一历史阶段 / 事件节点（←）· Shift+← 退十年';
    if (next) next.title = isEn ? 'Next historical node (→) · Shift+→ +10y' : '下一历史阶段 / 事件节点（→）· Shift+→ 进十年';
  }

  window.AtlasFullUI = window.AtlasFullUI || {};
  window.AtlasFullUI.Panels = {
    renderChronicle,
    updateMobileChronicleLabel,
    openMilestoneBalloon,
    closeMilestoneBalloon,
    syncAutoMilestoneBalloon,
    renderGenealogy,
    renderGenealogyBody,
    closeGenealogyCard,
    renderPersonChronicle,
    applyLocale,
    formatYearShort,
    formatYearLong,
  };
})();
