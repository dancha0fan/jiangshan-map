/* JSB-1229-FULL · Map renderer (SVG layers, camera, labels).
 * Thin presentation glue: data/geometry come from AtlasFullData + AtlasFullWasm.
 */
(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const DEG_TO_RAD = Math.PI / 180;
  const RAD_TO_DEG = 180 / Math.PI;

  function escHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function svgNode(tag, attrs, parent) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        if (attrs[k] === undefined || attrs[k] === null) continue;
        el.setAttribute(k, String(attrs[k]));
      }
    }
    if (parent) parent.appendChild(el);
    return el;
  }

  /* WASM-backed projector; explicit JS fallback only when WASM is unavailable. */
  class Projector {
    constructor(wasm) {
      this.wasm = wasm || null;
      this.width = 1000;
      this.height = 700;
      this.bounds = { west: 66, east: 142, south: 14, north: 55 };
      const spanLng = this.bounds.east - this.bounds.west;
      const spanLat = (this._latToMerc(this.bounds.north) - this._latToMerc(this.bounds.south)) * RAD_TO_DEG;
      this.scale = Math.min(this.width / spanLng, this.height / spanLat);
      this.padX = (this.width - spanLng * this.scale) * 0.5;
      this.padY = (this.height - spanLat * this.scale) * 0.5;
      this.northMerc = this._latToMerc(this.bounds.north);
    }

    get usingWasm() {
      return Boolean(this.wasm && this.wasm.backend === 'blood-wasm');
    }

    _latToMerc(lat) {
      return Math.log(Math.tan(Math.PI * 0.25 + (lat * DEG_TO_RAD) * 0.5));
    }

    toScreen(lng, lat) {
      if (this.usingWasm) {
        const p = this.wasm.project(lng, lat);
        return [p[0], p[1]];
      }
      const x = (lng - this.bounds.west) * this.scale + this.padX;
      const y = (this.northMerc - this._latToMerc(lat)) * RAD_TO_DEG * this.scale + this.padY;
      return [x, y];
    }

    toGeo(x, y) {
      if (this.usingWasm) {
        const p = this.wasm.unproject(x, y);
        return [p[0], p[1]];
      }
      const lng = (x - this.padX) / this.scale + this.bounds.west;
      const merc = this.northMerc - (y - this.padY) / (this.scale * RAD_TO_DEG);
      const lat = (2 * Math.atan(Math.exp(merc)) - Math.PI * 0.5) * RAD_TO_DEG;
      return [lng, lat];
    }

    greatCircleKm(a, b) {
      if (this.usingWasm && typeof this.wasm.greatCircleKm === 'function') {
        return this.wasm.greatCircleKm(a, b);
      }
      const dLat = (b[1] - a[1]) * DEG_TO_RAD;
      const dLng = (b[0] - a[0]) * DEG_TO_RAD;
      const h =
        Math.sin(dLat * 0.5) ** 2 +
        Math.cos(a[1] * DEG_TO_RAD) * Math.cos(b[1] * DEG_TO_RAD) * Math.sin(dLng * 0.5) ** 2;
      return 12742 * Math.asin(Math.sqrt(h));
    }

    projectFlat(points) {
      if (!points || !points.length) return new Float64Array(0);
      if (this.usingWasm && typeof this.wasm.projectPointsBatch === 'function') {
        const flat = new Float64Array(points.length * 2);
        for (let i = 0; i < points.length; i++) {
          flat[i * 2] = points[i][0];
          flat[i * 2 + 1] = points[i][1];
        }
        const out = this.wasm.projectPointsBatch(flat);
        return out instanceof Float64Array ? out : Float64Array.from(out || []);
      }
      const out = new Float64Array(points.length * 2);
      for (let i = 0; i < points.length; i++) {
        const p = this.toScreen(points[i][0], points[i][1]);
        out[i * 2] = p[0];
        out[i * 2 + 1] = p[1];
      }
      return out;
    }

    ringToSvgPath(ring) {
      if (!ring || !ring.length) return '';
      const xy = this.projectFlat(ring);
      let out = '';
      for (let i = 0; i < ring.length; i++) {
        out += (i === 0 ? 'M' : 'L') + xy[i * 2].toFixed(1) + ' ' + xy[i * 2 + 1].toFixed(1);
      }
      return out ? out + 'Z' : '';
    }

    smoothRingToSvgPath(ring) {
      if (!ring || ring.length < 3) return '';
      let n = ring.length;
      if (
        n > 3 &&
        Math.abs(ring[0][0] - ring[n - 1][0]) < 1e-6 &&
        Math.abs(ring[0][1] - ring[n - 1][1]) < 1e-6
      ) {
        n--;
      }
      if (n < 3) return this.ringToSvgPath(ring);
      const xy = this.projectFlat(ring.slice(0, n));
      const sx = new Float64Array(n);
      const sy = new Float64Array(n);
      const ex = new Float64Array(n);
      const ey = new Float64Array(n);
      const curved = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        const x0 = xy[i * 2];
        const y0 = xy[i * 2 + 1];
        const x1 = xy[next * 2];
        const y1 = xy[next * 2 + 1];
        const dx = x1 - x0;
        const dy = y1 - y0;
        const len = Math.hypot(dx, dy);
        if (len >= 1.6) {
          const t = Math.min(0.28, 4.2 / len);
          sx[i] = x0 + dx * t;
          sy[i] = y0 + dy * t;
          ex[i] = x1 - dx * t;
          ey[i] = y1 - dy * t;
          curved[i] = 1;
        } else {
          sx[i] = x0;
          sy[i] = y0;
          ex[i] = x1;
          ey[i] = y1;
        }
      }
      let out = `M${sx[0].toFixed(1)} ${sy[0].toFixed(1)}`;
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        if (curved[i]) out += `L${ex[i].toFixed(1)} ${ey[i].toFixed(1)}`;
        const vx = xy[next * 2];
        const vy = xy[next * 2 + 1];
        if (curved[i] && curved[next]) {
          out += `Q${vx.toFixed(1)} ${vy.toFixed(1)} ${sx[next].toFixed(1)} ${sy[next].toFixed(1)}`;
        } else {
          out += `L${sx[next].toFixed(1)} ${sy[next].toFixed(1)}`;
        }
      }
      return out + 'Z';
    }

    orientRing(ring, isHole) {
      if (!ring || ring.length < 3) return ring;
      let area2 = 0;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        area2 += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
      }
      if (area2 === 0) return ring;
      const wantPositive = !isHole;
      return (area2 > 0) === wantPositive ? ring : ring.slice().reverse();
    }

    multiRingsToSvgPath(polygons) {
      return (polygons || [])
        .map((poly) =>
          (poly || []).map((ring, idx) => this.ringToSvgPath(this.orientRing(ring, idx > 0))).join('')
        )
        .join('');
    }

    lineToSvgPath(lines) {
      let d = '';
      for (const line of lines || []) {
        if (!line || line.length < 2) continue;
        const xy = this.projectFlat(line);
        for (let i = 0; i < line.length; i++) {
          d += (i === 0 ? 'M' : 'L') + xy[i * 2].toFixed(1) + ' ' + xy[i * 2 + 1].toFixed(1);
        }
      }
      return d;
    }
  }

  class MapRenderer {
    constructor(ctrl) {
      this.ctrl = ctrl;
      this.dom = ctrl.dom;
      this.svg = ctrl.dom.svg;
      this.projector = new Projector(ctrl.wasm);
      this.camera = { x: 350, y: 215, w: 500, h: 420 };
      this.pathCache = new WeakMap();
      this.regionBoundaryCache = new WeakMap();
      this.regionBoundaryKeyCache = new Map();
      this.lastRenderedSnap = null;
      this.activeSnapKey = null;
      this.ghostTimer = null;
      this.lastLayoutBoxes = null;
      this.labelLayoutRaf = null;
    }

    _id(id) {
      return document.getElementById(id);
    }

    /* ---------- Camera ---------- */
    getViewportAspect() {
      const r = this.svg.getBoundingClientRect();
      if (r.width > 40 && r.height > 40) return r.height / r.width;
      return window.innerWidth < window.innerHeight ? 1.24 : 0.7;
    }

    getDefaultCamera() {
      const w = window.innerWidth;
      if (w <= 640) return { x: 430, y: 225, w: 340, h: 383 };
      if (w <= 900) return { x: 410, y: 220, w: 380, h: 420 };
      return { x: 350, y: 215, w: 500, h: 420 };
    }

    svgViewportRect() {
      return this.svg.getBoundingClientRect();
    }

    clientToSvgPoint(clientX, clientY) {
      const rect = this.svg.getBoundingClientRect();
      const c = this.camera;
      const scale = Math.min(rect.width / c.w, rect.height / c.h);
      const padX = (rect.width - c.w * scale) * 0.5;
      const padY = (rect.height - c.h * scale) * 0.5;
      return [c.x + (clientX - rect.left - padX) / scale, c.y + (clientY - rect.top - padY) / scale];
    }

    applyCamera(forceTypography) {
      const c = this.camera;
      this.svg.setAttribute(
        'viewBox',
        `${c.x.toFixed(1)} ${c.y.toFixed(1)} ${c.w.toFixed(1)} ${c.h.toFixed(1)}`
      );
      this.rescaleSvgTypography();
      this.updateScaleBar();
      if (this.ctrl.activeMilestone) this.positionMilestoneBalloon();
      if (forceTypography) this.runLabelLayout();
    }

    animateCameraTo(target, duration = 520) {
      if (this._camRaf) cancelAnimationFrame(this._camRaf);
      const from = { ...this.camera };
      const t0 = performance.now();
      const dur = Math.max(0, duration);
      if (dur === 0 || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
        this.camera = { ...target };
        this.applyCamera();
        return;
      }
      const step = (now) => {
        const k = Math.min(1, (now - t0) / dur);
        const e = 1 - Math.pow(1 - k, 3);
        this.camera = {
          x: from.x + (target.x - from.x) * e,
          y: from.y + (target.y - from.y) * e,
          w: from.w + (target.w - from.w) * e,
          h: from.h + (target.h - from.h) * e,
        };
        this.applyCamera();
        if (k < 1) this._camRaf = requestAnimationFrame(step);
        else {
          this._camRaf = null;
          this.runLabelLayout();
        }
      };
      this._camRaf = requestAnimationFrame(step);
    }

    resetCamera() {
      this.animateCameraTo(this.getDefaultCamera(), 420);
    }

    zoomBy(factor, clientX, clientY, animate = true) {
      const c = this.camera;
      const anchor =
        clientX !== undefined && clientY !== undefined
          ? this.clientToSvgPoint(clientX, clientY)
          : [c.x + c.w * 0.5, c.y + c.h * 0.5];
      const nextW = Math.max(110, Math.min(1300, c.w / factor));
      const k = nextW / c.w;
      const target = {
        x: anchor[0] - (anchor[0] - c.x) * k,
        y: anchor[1] - (anchor[1] - c.y) * k,
        w: nextW,
        h: c.h * k,
      };
      if (animate) this.animateCameraTo(target, 220);
      else {
        this.camera = target;
        this.applyCamera();
      }
    }

    panByPixels(dx, dy, startCam) {
      const rect = this.svg.getBoundingClientRect();
      const scale = Math.min(rect.width / startCam.w, rect.height / startCam.h);
      if (!scale) return;
      this.camera.x = startCam.x - dx / scale;
      this.camera.y = startCam.y - dy / scale;
      this.applyCamera();
    }

    updateScaleBar() {
      const rect = this.svg.getBoundingClientRect();
      const rw = rect.width || 1000;
      const rh = rect.height || 700;
      const c = this.camera;
      const screenScale = Math.min(rw / c.w, rh / c.h);
      let lat = 34;
      try {
        const geo = this.projector.toGeo(c.x + c.w * 0.5, c.y + c.h * 0.5);
        if (Number.isFinite(geo[1])) lat = Math.max(-70, Math.min(70, geo[1]));
      } catch (_) {}
      const kmPerSvgUnit = (111.32 * Math.cos(lat * DEG_TO_RAD)) / this.projector.scale;
      const kmPerPx = kmPerSvgUnit / Math.max(0.05, screenScale);
      const candidates = [20, 50, 100, 200, 500, 1000, 1500];
      let best = 500;
      let bestDiff = Infinity;
      for (const km of candidates) {
        const px = km / kmPerPx;
        const diff = Math.abs(px - 86);
        if (px >= 46 && px <= 148 && diff < bestDiff) {
          bestDiff = diff;
          best = km;
        }
      }
      const barPx = Math.max(44, Math.min(150, Math.round(best / kmPerPx)));
      const bar = this._id('scale-ruler-bar');
      const label = this._id('scale-label-text');
      if (bar) bar.style.width = barPx + 'px';
      if (label) label.textContent = best + ' km';
    }

    /* ---------- Typography & label layout ---------- */
    rescaleSvgTypography() {
      const vw = window.innerWidth;
      const isMobile = vw <= 900;
      const isNarrow = vw <= 640;
      const boost = isNarrow ? 1.46 : isMobile ? 1.22 : 1.0;
      const z = 1000 / this.camera.w;
      const s = (1 / Math.sqrt(z)) * boost;
      const inv = s.toFixed(3);
      const tier2Min = isMobile ? 3.15 : 2.18;
      const passMin = isMobile ? 3.25 : 2.28;
      this.svg.classList.toggle('is-zoomed-cities', z >= tier2Min);
      this.svg.classList.toggle('is-zoomed-passes', z >= passMin);
      this.svg.classList.toggle('is-mobile-zoomed-detail', !isMobile || z >= 3.55);
      this.svg.classList.toggle(
        'is-corridors-hidden',
        this.dom.grpCorridors.classList.contains('is-hidden')
      );

      const scaleGroups = (selector) => {
        this.svg.querySelectorAll(selector).forEach((node) => {
          const x = node.getAttribute('data-x');
          const y = node.getAttribute('data-y');
          const rot = node.getAttribute('data-rot');
          if (x === null || y === null) return;
          node.setAttribute(
            'transform',
            rot !== null
              ? `translate(${x},${y}) scale(${inv}) rotate(${rot})`
              : `translate(${x},${y}) scale(${inv})`
          );
        });
      };
      scaleGroups('.polity-caption, .region-caption, .neighbor-caption');
      scaleGroups('.settlement-node, .milestone-pin, .corridor-caption, #grp-journey g[data-x], #grp-challenge g[data-x], #grp-genealogy g[data-x]');
      this.svg.querySelectorAll('.hydro-label').forEach((node) => {
        const x = node.getAttribute('data-x');
        const y = node.getAttribute('data-y');
        const rot = node.getAttribute('data-rot') || '0';
        if (x === null) return;
        node.setAttribute('transform', `translate(${x},${y}) scale(${inv}) rotate(${rot})`);
      });
      this.scheduleLabelLayout();
    }

    scheduleLabelLayout() {
      if (this.labelLayoutRaf) return;
      this.labelLayoutRaf = requestAnimationFrame(() => {
        this.labelLayoutRaf = null;
        this.runLabelLayout();
      });
    }

    runLabelLayout() {
      const rect = this.svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const c = this.camera;
      const scale = Math.min(rect.width / c.w, rect.height / c.h);
      const padX = (rect.width - c.w * scale) * 0.5;
      const padY = (rect.height - c.h * scale) * 0.5;
      const toPx = (sx, sy) => [padX + (sx - c.x) * scale, padY + (sy - c.y) * scale];
      const items = [];

      const addItem = (node, label, priority, x, y, fontSize, anchor) => {
        if (!node || !label) return;
        const [px, py] = toPx(x, y);
        if (px < -120 || px > rect.width + 120 || py < -80 || py > rect.height + 80) return;
        const w = Math.max(18, label.length * fontSize * 0.94);
        const h = fontSize * 1.28;
        const left = anchor === 'end' ? px - w : anchor === 'middle' ? px - w / 2 : px;
        items.push({
          node,
          cls: node.classList.contains('region-caption')
            ? 'is-crowded-hidden'
            : 'is-label-crowded',
          box: [left, py - h * 0.8, w, h],
          priority,
          order: items.length,
        });
      };

      // Settlement labels (tier2 only when visible).
      const showTier2 = this.svg.classList.contains('is-zoomed-cities');
      this.dom.grpSettlements.querySelectorAll('.settlement-node').forEach((node) => {
        const tier = node.dataset.tier;
        if (tier === '2' && !showTier2) return;
        if (tier === 'pass' && !this.svg.classList.contains('is-zoomed-passes') && !node.classList.contains('is-pass-highlighted')) return;
        const nameEl = node.querySelector('.name');
        const label = nameEl ? nameEl.textContent : '';
        const x = Number(node.getAttribute('data-x'));
        const y = Number(node.getAttribute('data-y'));
        const align = node.dataset.prefAlign || 'r';
        const anchor = align === 'l' ? 'end' : align === 'b' ? 'middle' : 'start';
        const dx = align === 'l' ? -5.5 : align === 'b' ? 0 : 5.5;
        const dy = align === 'b' ? 10.2 : align === 't' ? -4.8 : 3.0;
        const p = tier === '0' ? 100 : tier === 'pass' ? 62 : tier === '1' ? 74 : 40;
        addItem(node, label, p, x + dx, y + dy, 11.5, anchor);
      });
      this.dom.grpPrefectures.querySelectorAll('.region-caption').forEach((node) => {
        const label = node.textContent || '';
        const x = Number(node.getAttribute('data-x'));
        const y = Number(node.getAttribute('data-y'));
        addItem(node, label, 34, x, y, 12.5, 'middle');
      });
      this.dom.grpPolities.querySelectorAll('.polity-caption').forEach((node) => {
        const label = node.textContent || '';
        const x = Number(node.getAttribute('data-x'));
        const y = Number(node.getAttribute('data-y'));
        const role = node.classList.contains('neighbor') ? 18 : 55;
        addItem(node, label, role, x, y, 15, 'middle');
      });
      this.dom.grpCorridors.querySelectorAll('.corridor-caption').forEach((node) => {
        const label = node.textContent || '';
        const x = Number(node.getAttribute('data-x'));
        const y = Number(node.getAttribute('data-y'));
        addItem(node, label, 30, x, y, 10.5, 'start');
      });

      // Clear previous state first.
      for (const it of items) it.node.classList.remove(it.cls);

      let visible = null;
      if (this.projector.usingWasm && typeof this.ctrl.wasm.layoutLabels === 'function' && items.length) {
        try {
          const boxes = new Float64Array(items.length * 4);
          const priorities = new Int32Array(items.length);
          for (let i = 0; i < items.length; i++) {
            boxes.set(items[i].box, i * 4);
            priorities[i] = items[i].priority;
          }
          const out = this.ctrl.wasm.layoutLabels(boxes, priorities);
          if (out && out.length === items.length) visible = Array.from(out);
        } catch (err) {
          console.warn('[full/ui] label layout failed, using JS fallback:', err);
        }
      }
      if (!visible) {
        // JS greedy fallback for explicit no-WASM mode.
        const order = items.slice().sort((a, b) => b.priority - a.priority || a.order - b.order);
        const placed = [];
        visible = new Array(items.length).fill(0);
        for (const it of order) {
          const [x, y, w, h] = it.box;
          let hit = false;
          for (const b of placed) {
            if (x < b[0] + b[2] && x + w > b[0] && y < b[1] + b[3] && y + h > b[1]) {
              hit = true;
              break;
            }
          }
          if (!hit) {
            visible[it.order] = 1;
            placed.push(it.box);
          }
        }
      }
      for (let i = 0; i < items.length; i++) {
        if (!visible[i]) items[i].node.classList.add(items[i].cls);
      }
      this.lastLayoutBoxes = items.length;
    }

    /* ---------- Static layers ---------- */
    buildModernProvinces() {
      const group = this.dom.grpProvinces;
      const namesGroup = this.dom.grpProvNames;
      if (!group || !this.ctrl.data) return;
      group.innerHTML = '';
      if (namesGroup) namesGroup.innerHTML = '';
      const provinces = this.ctrl.data.getModernProvinces();
      for (const prov of provinces) {
        const isDash = String(prov.code).includes('_JD');
        const d = this.projector.multiRingsToSvgPath(prov.rings);
        if (!d) continue;
        const path = svgNode(
          'path',
          { d, class: isDash ? 'province-shape maritime-dash' : 'province-shape' },
          group
        );
        path.dataset.provTitle = prov.title || '';
        if (!isDash && prov.hub) {
          const [cx, cy] = this.projector.toScreen(prov.hub[0], prov.hub[1]);
          const shortName = String(prov.title || '').replace(
            /(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/,
            ''
          );
          if (namesGroup && shortName) {
            const lbl = svgNode(
              'text',
              {
                x: cx.toFixed(1),
                y: cy.toFixed(1),
                class: 'province-caption',
                'data-x': cx.toFixed(1),
                'data-y': cy.toFixed(1),
              },
              namesGroup
            );
            lbl.dataset.rawName = shortName;
            lbl.textContent = this.ctrl.trTerm(shortName);
          }
        }
      }
      this.buildProvinceBoundaries();
    }

    buildProvinceBoundaries() {
      const group = this.dom.grpProvinces;
      if (!group) return;
      group.querySelectorAll('.province-boundary-interior, .province-boundary-outer').forEach((n) => n.remove());
      const provinces = this.ctrl.data.getModernProvinces().filter(
        (p) => !String(p.code).includes('_JD') && p.rings && p.rings.length
      );
      const edgeCounts = new Map();
      const ptKey = (p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
      const edgeKey = (a, b) => {
        const k1 = ptKey(a);
        const k2 = ptKey(b);
        return k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
      };
      const allRings = [];
      for (const prov of provinces) {
        for (const poly of prov.rings) {
          for (const ring of poly) {
            if (!ring || ring.length < 2) continue;
            allRings.push(ring);
            for (let i = 0; i < ring.length - 1; i++) {
              const ek = edgeKey(ring[i], ring[i + 1]);
              edgeCounts.set(ek, (edgeCounts.get(ek) || 0) + 1);
            }
          }
        }
      }
      const seen = new Set();
      let interior = '';
      let outer = '';
      for (const ring of allRings) {
        let penX = NaN;
        let penY = NaN;
        for (let i = 0; i < ring.length - 1; i++) {
          const p1 = ring[i];
          const p2 = ring[i + 1];
          const ek = edgeKey(p1, p2);
          const shared = (edgeCounts.get(ek) || 0) >= 2;
          if (shared && seen.has(ek)) continue;
          const [x1, y1] = this.projector.toScreen(p1[0], p1[1]);
          const [x2, y2] = this.projector.toScreen(p2[0], p2[1]);
          if (Math.hypot(x2 - x1, y2 - y1) < 0.05) continue;
          let seg = '';
          if (x1 !== penX || y1 !== penY) seg += `M${x1.toFixed(1)} ${y1.toFixed(1)}`;
          seg += `L${x2.toFixed(1)} ${y2.toFixed(1)}`;
          penX = x2;
          penY = y2;
          if (shared) {
            seen.add(ek);
            interior += seg;
          } else {
            outer += seg;
          }
        }
      }
      if (interior) {
        svgNode('path', { d: interior, class: 'province-boundary-interior' }, group);
      }
      if (outer) {
        svgNode('path', { d: outer, class: 'province-boundary-outer' }, group);
      }
    }

    buildNeighbors() {
      const group = this.dom.grpNeighbors;
      if (!group || !this.ctrl.data) return;
      group.innerHTML = '';
      const neighbors = this.ctrl.data.getNeighbors();
      for (const feat of neighbors) {
        if (!feat || !feat.shape) continue;
        const d = this.shapeToSvgPath(feat.shape);
        if (!d) continue;
        const path = svgNode('path', { d, class: 'polity-shape neighbor' }, group);
        path.dataset.polityTitle = feat.title || '';
        path.dataset.polityRole = 'neighbor';
        if (feat.anchor) {
          const [cx, cy] = this.projector.toScreen(feat.anchor[0], feat.anchor[1]);
          const lbl = svgNode(
            'text',
            {
              class: 'polity-caption neighbor',
              'data-x': cx.toFixed(1),
              'data-y': cy.toFixed(1),
            },
            group
          );
          lbl.dataset.polityTitle = feat.title || '';
          lbl.textContent = this.ctrl.trTerm(feat.title || '');
        }
      }
    }

    /* ---------- Per-year layers ---------- */
    renderHydro(year) {
      const group = this.dom.grpRivers;
      if (!group || !this.ctrl.data) return;
      group.innerHTML = '';
      const hydro = this.ctrl.data.getActiveHydro(year);
      if (!hydro) return;
      const isEn = this.ctrl.locale === 'en';
      for (const lk of hydro.lakes || []) {
        const d = (lk.rings || []).map((r) => this.projector.ringToSvgPath(r)).join('');
        if (!d) continue;
        svgNode('path', { d, class: lk.rank <= 2 ? 'hydro-lake rank-major' : 'hydro-lake' }, group);
      }
      for (const riv of hydro.rivers || []) {
        if (riv.rank !== 1) continue;
        const d = this.projector.lineToSvgPath(riv.lines || []);
        if (d) svgNode('path', { d, class: 'hydro-river-casing' }, group);
      }
      for (const riv of hydro.rivers || []) {
        const d = this.projector.lineToSvgPath(riv.lines || []);
        if (!d) continue;
        const cls =
          riv.rank === 1 ? 'rank-trunk' : riv.rank === 2 ? 'rank-major' : riv.rank <= 4 ? 'rank-med' : 'rank-minor';
        svgNode('path', { d, class: `hydro-river ${cls}` }, group);
      }
      for (const lb of hydro.labels || []) {
        if (!lb.coord) continue;
        const [lx, ly] = this.projector.toScreen(lb.coord[0], lb.coord[1]);
        const rot = lb.rot || 0;
        const cls = lb.kind === 'trunk' ? 'is-trunk' : lb.kind === 'lake' ? 'is-lake' : 'is-river';
        const node = svgNode(
          'text',
          {
            class: `hydro-label ${cls}`,
            'data-x': lx.toFixed(1),
            'data-y': ly.toFixed(1),
            'data-rot': String(rot),
            transform: `translate(${lx.toFixed(1)},${ly.toFixed(1)}) rotate(${rot})`,
          },
          group
        );
        node.textContent = isEn ? lb.en || '' : lb.zh || '';
      }
      this.rescaleSvgTypography();
    }

    toggleTerrain(force) {
      const on = force !== undefined ? Boolean(force) : !this.svg.classList.contains('terrain-active');
      this.svg.classList.toggle('terrain-active', on);
      if (this.dom.grpTerrain) this.dom.grpTerrain.classList.toggle('is-hidden', !on);
      const chk = this._id('chk-terrain');
      if (chk) chk.checked = on;
    }

    shapeToSvgPath(shape, smooth = true) {
      if (!shape) return '';
      const cacheKey = smooth ? '_fullPathSmooth' : '_fullPath';
      if (shape[cacheKey] !== undefined) return shape[cacheKey];
      const ringPath = (ring, idx) => {
        const oriented = this.projector.orientRing(ring, idx > 0);
        return smooth ? this.projector.smoothRingToSvgPath(oriented) : this.projector.ringToSvgPath(oriented);
      };
      let d = '';
      if (shape.type === 'Polygon') {
        d = (shape.coordinates || []).map((r, idx) => ringPath(r, idx)).join('');
      } else if (shape.type === 'MultiPolygon') {
        d = (shape.coordinates || [])
          .map((poly) => (poly || []).map((r, idx) => ringPath(r, idx)).join(''))
          .join('');
      }
      try {
        Object.defineProperty(shape, cacheKey, {
          value: d,
          writable: true,
          enumerable: false,
          configurable: true,
        });
      } catch (_) {}
      return d;
    }

    renderSnapshot(snap, dynasty, opts = {}) {
      this.lastRenderedSnap = snap;
      this.activeSnapKey = snap ? snap.snapKey : null;
      const polGroupRoot = this.dom.grpPolities;
      const prefGroupRoot = this.dom.grpPrefectures;
      if (!polGroupRoot || !prefGroupRoot) return;
      polGroupRoot.innerHTML = '';
      prefGroupRoot.innerHTML = '';
      if (!snap) return;

      const polGroup = svgNode('g', { class: 'fade-enter' }, polGroupRoot);
      const zOrder = { neighbor: 0, main: 1, rival: 2, protectorate: 3 };
      const sorted = (snap.polities || [])
        .slice()
        .sort((a, b) => (zOrder[a.role] || 0) - (zOrder[b.role] || 0));
      for (const pol of sorted) {
        if (!pol || !pol.shape) continue;
        const d = this.shapeToSvgPath(pol.shape);
        if (!d) continue;
        const isN = pol.role === 'neighbor';
        const attrs = { d, class: `polity-shape ${pol.role || 'main'}` };
        if (!isN) {
          attrs.fill = pol.tint || '#8c6a4f';
          attrs.stroke = pol.tint || '#8c6a4f';
        }
        const path = svgNode('path', attrs, polGroup);
        path.dataset.polityTitle = pol.title || '';
        path.dataset.polityRole = pol.role || 'main';
        if (pol.anchor) {
          const [cx, cy] = this.projector.toScreen(pol.anchor[0], pol.anchor[1]);
          const lbl = svgNode(
            'text',
            {
              class: `polity-caption ${pol.role || 'main'}`,
              'data-x': cx.toFixed(1),
              'data-y': cy.toFixed(1),
            },
            polGroup
          );
          lbl.dataset.polityTitle = pol.title || '';
          lbl.dataset.polityRole = pol.role || 'main';
          lbl.textContent = this.ctrl.trTerm(pol.title || '');
        }
      }

      const prefGroup = svgNode('g', { class: 'fade-enter' }, prefGroupRoot);
      for (const pref of snap.prefectures || []) {
        if (!pref || !pref.shape) continue;
        const d = this.shapeToSvgPath(pref.shape);
        if (!d) continue;
        const path = svgNode('path', { d, class: 'prefecture-shape' }, prefGroup);
        path.dataset.prefTitle = pref.title || '';
        path.dataset.prefCategory = pref.category || '';
      }
      const regBoundary = this.buildRegionBoundaryPath(snap);
      if (regBoundary) {
        svgNode('path', { d: regBoundary, class: 'region-shape-casing' }, prefGroup);
        svgNode('path', { d: regBoundary, class: 'region-shape' }, prefGroup);
      }
      const isEn = this.ctrl.locale === 'en';
      for (const reg of snap.regions || []) {
        if (!reg || !reg.anchor || !reg.title) continue;
        const [baseX, baseY] = this.projector.toScreen(reg.anchor[0], reg.anchor[1]);
        const isQiao = reg.category === '侨州' || reg.category === '侨郡';
        const lbl = svgNode(
          'text',
          {
            class: isQiao ? 'region-caption is-qiaozhou' : 'region-caption',
            'data-x': baseX.toFixed(1),
            'data-y': baseY.toFixed(1),
          },
          prefGroup
        );
        lbl.textContent = isQiao
          ? isEn
            ? `${this.ctrl.trTerm(reg.title)} (Emigre)`
            : `${reg.title}·侨`
          : this.ctrl.trTerm(reg.title);
      }

      if (!opts.skipLegend) this.renderLegendBox(snap);
      this.syncTracedPrefecture();
      this.rescaleSvgTypography();
    }

    buildRegionBoundaryPath(snap) {
      if (!snap || !Array.isArray(snap.regions) || !snap.regions.length) return '';
      const snapKey = snap.snapKey || '';
      if (snapKey && this.regionBoundaryKeyCache.has(snapKey)) return this.regionBoundaryKeyCache.get(snapKey);
      if (this.regionBoundaryCache.has(snap)) return this.regionBoundaryCache.get(snap);
      const polRings = [];
      for (const pol of snap.polities || []) {
        if (!pol || pol.role === 'neighbor' || !pol.shape) continue;
        const coords = pol.shape.coordinates;
        const polys = pol.shape.type === 'Polygon' ? [coords] : coords || [];
        for (const poly of polys) {
          const ring = poly && poly[0];
          if (!ring || ring.length < 3) continue;
          let minX = Infinity,
            maxX = -Infinity,
            minY = Infinity,
            maxY = -Infinity;
          for (let i = 0; i < ring.length; i++) {
            const x = ring[i][0];
            const y = ring[i][1];
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
          polRings.push({ minX, maxX, minY, maxY, ring });
        }
      }
      const inPolity = (x, y) => {
        if (!polRings.length) return true;
        for (const b of polRings) {
          if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) continue;
          const ring = b.ring;
          let inside = false;
          for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const xi = ring[i][0];
            const yi = ring[i][1];
            const xj = ring[j][0];
            const yj = ring[j][1];
            if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
          }
          if (inside) return true;
        }
        return false;
      };
      const ptKey = (p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;
      const edgeKey = (a, b) => {
        const k1 = ptKey(a);
        const k2 = ptKey(b);
        return k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
      };
      const allRings = [];
      const edgeCounts = new Map();
      for (const reg of snap.regions) {
        if (!reg || !reg.shape) continue;
        const coords = reg.shape.coordinates;
        const polys = reg.shape.type === 'Polygon' ? [coords] : coords || [];
        for (const poly of polys) {
          for (const ring of poly || []) {
            if (!ring || ring.length < 2) continue;
            allRings.push(ring);
            for (let i = 0; i < ring.length - 1; i++) {
              const ek = edgeKey(ring[i], ring[i + 1]);
              edgeCounts.set(ek, (edgeCounts.get(ek) || 0) + 1);
            }
          }
        }
      }
      const seen = new Set();
      let d = '';
      for (const ring of allRings) {
        let penX = NaN;
        let penY = NaN;
        for (let i = 0; i < ring.length - 1; i++) {
          const p1 = ring[i];
          const p2 = ring[i + 1];
          const ek = edgeKey(p1, p2);
          if (
            (edgeCounts.get(ek) || 0) < 2 ||
            seen.has(ek) ||
            !inPolity((p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5)
          ) {
            penX = NaN;
            penY = NaN;
            continue;
          }
          seen.add(ek);
          const [x1, y1] = this.projector.toScreen(p1[0], p1[1]);
          const [x2, y2] = this.projector.toScreen(p2[0], p2[1]);
          if (Math.hypot(x2 - x1, y2 - y1) < 0.05) continue;
          if (x1 !== penX || y1 !== penY) d += `M${x1.toFixed(1)} ${y1.toFixed(1)}`;
          d += `L${x2.toFixed(1)} ${y2.toFixed(1)}`;
          penX = x2;
          penY = y2;
        }
      }
      if (snapKey) this.regionBoundaryKeyCache.set(snapKey, d);
      else this.regionBoundaryCache.set(snap, d);
      return d;
    }

    renderGhostDiff(refSnap, mode = 'fade') {
      const group = this.dom.grpGhostDiff;
      if (!group) return;
      if (this.ghostTimer) {
        clearTimeout(this.ghostTimer);
        this.ghostTimer = null;
      }
      group.innerHTML = '';
      if (!refSnap || !Array.isArray(refSnap.polities)) return;
      const chk = this._id('chk-polities');
      if (chk && !chk.checked) return;
      const curSnap = this.lastRenderedSnap;
      const curPols = ((curSnap && curSnap.polities) || []).filter((p) => p.role !== 'neighbor');
      const curKeys = new Set(curPols.map((p) => `${p.title}:${this.shapeToSvgPath(p.shape)}`));
      const curShapes = new Set(curPols.map((p) => this.shapeToSvgPath(p.shape)));
      const candidates = (refSnap.polities || []).filter((p) => p.role !== 'neighbor');
      const diff = candidates.filter((pol) => {
        const d = this.shapeToSvgPath(pol.shape);
        return d && !curKeys.has(`${pol.title}:${d}`) && !curShapes.has(d);
      });
      const list = diff.length ? diff : mode === 'preview' ? candidates : [];
      let count = 0;
      for (const pol of list) {
        const d = this.shapeToSvgPath(pol.shape);
        if (!d) continue;
        const path = svgNode(
          'path',
          {
            d,
            class: `polity-ghost-path is-${pol.role || 'main'} ${mode === 'preview' ? 'is-preview' : 'is-fade'}`,
            stroke: pol.tint || '#b5452f',
          },
          group
        );
        path.dataset.polityTitle = pol.title || '';
        count++;
      }
      if (count > 0 && mode === 'fade') {
        this.ghostTimer = setTimeout(() => {
          group.innerHTML = '';
          this.ghostTimer = null;
        }, 2850);
      }
    }

    clearPreviewGhost() {
      if (this.ghostTimer) return;
      if (this.dom.grpGhostDiff) this.dom.grpGhostDiff.innerHTML = '';
    }

    renderSettlements(dynasty, year) {
      const group = this.dom.grpSettlements;
      if (!group || !this.ctrl.data) return;
      group.innerHTML = '';
      const g = svgNode('g', { class: 'fade-enter' }, group);
      const isEn = this.ctrl.locale === 'en';
      const activeList = this.ctrl.data.getSettlements(year) || [];
      const trace = this.ctrl.activeTrace;
      const showOnboardingTraceHint =
        !this.ctrl.hasSeenTraceHint &&
        !this.ctrl.activePerson &&
        !this.ctrl.activeCustomRoute &&
        !this.ctrl.challenge;
      const seatStr = String(dynasty.seat || '');
      const hintCapital = showOnboardingTraceHint
        ? activeList.find(
            (item) =>
              item.isCapital &&
              seatStr &&
              seatStr.includes(String(item.ancient || '').split(/[（(]/)[0])
          ) || activeList.find((item) => item.isCapital) || null
        : null;
      for (const item of activeList) {
        const [x, y] = this.projector.toScreen(item.coord[0], item.coord[1]);
        const isTier2 = item.tier === 2 && !item.isCapital;
        const isTraced =
          isTier2 && trace && this.projector.greatCircleKm(trace, item.coord) <= 28;
        const isHintCap = item === hintCapital;
        const cls = item.isCapital
          ? isHintCap
            ? 'settlement-node is-capital has-trace-hint'
            : 'settlement-node is-capital'
          : isTier2
            ? isTraced
              ? 'settlement-node is-tier2 is-trace-city'
              : 'settlement-node is-tier2'
            : 'settlement-node';
        const node = svgNode('g', { class: cls, 'data-x': x.toFixed(1), 'data-y': y.toFixed(1) }, g);
        node.dataset.ancient = item.ancient;
        node.dataset.modern = item.modern || '';
        node.dataset.remark = item.remark || '';
        node.dataset.lng = String(item.coord[0]);
        node.dataset.lat = String(item.coord[1]);
        node.dataset.prefAlign = item.align || 'r';
        node.dataset.tier = item.isCapital ? '0' : isTier2 ? '2' : '1';
        if (item.isCapital) {
          if (isHintCap) {
            svgNode('circle', { class: 'cap-breath-ring', r: 6.5 }, node);
            svgNode('circle', { class: 'cap-breath-ring is-delayed', r: 6.5 }, node);
          }
          svgNode('circle', { class: 'cap-ring', r: 4.5 }, node);
          svgNode('polygon', { class: 'dot', points: '0,-3.2 3.2,0 0,3.2 -3.2,0' }, node);
        } else if (isTier2) {
          svgNode('circle', { class: 'dot', r: 1.7 }, node);
        } else {
          svgNode('circle', { class: 'dot', r: 2.2 }, node);
        }
        const align = item.align || 'r';
        const anchor = align === 'l' ? 'end' : align === 'b' ? 'middle' : 'start';
        const dx = align === 'l' ? -5.5 : align === 'b' ? 0 : 5.5;
        const dy = align === 'b' ? 10.2 : align === 't' ? -4.8 : 3.0;
        const nameEl = svgNode('text', { class: 'name', x: dx, y: dy, 'text-anchor': anchor }, node);
        nameEl.textContent =
          dynasty.key === 'roc' || dynasty.key === 'prc'
            ? this.ctrl.trModernCity(item.ancient)
            : isEn
              ? item.ancientEn || this.ctrl.trTerm(item.ancient)
              : item.ancient;

        if (isHintCap) {
          const tagG = svgNode('g', { class: 'cap-hint-tag', transform: 'translate(0, 15.2)' }, node);
          const innerG = svgNode('g', { class: 'cap-hint-inner' }, tagG);
          svgNode('line', { class: 'cap-hint-stem', x1: '0', y1: '-9.8', x2: '0', y2: '-6.8' }, innerG);
          const pillW = isEn ? 132 : 112;
          svgNode(
            'rect',
            {
              class: 'cap-hint-bg',
              x: String(-pillW * 0.5),
              y: '-6.8',
              width: String(pillW),
              height: '13.6',
              rx: '6.8',
            },
            innerG
          );
          const hintTxt = svgNode('text', { class: 'cap-hint-text', x: '0', y: '0.3' }, innerG);
          hintTxt.textContent = isEn
            ? '◆ Click city · 2,000 yrs of history ›'
            : '◆ 点按城池 · 阅两千年身世 ›';
        }
      }

      // Strategic passes.
      const passes = dynasty.key === 'prc' ? [] : this.ctrl.data.getPasses(year) || [];
      for (const p of passes) {
        const [px, py] = this.projector.toScreen(p.coord[0], p.coord[1]);
        const nearMilestone = (dynasty.milestones || []).some(
          (m) =>
            m.coord &&
            Math.abs(m.year - year) <= 8 &&
            this.projector.greatCircleKm(p.coord, m.coord) <= 42
        );
        const nearTrace = trace && this.projector.greatCircleKm(p.coord, trace) <= 32;
        const cls = [
          'settlement-node',
          'is-pass',
          nearMilestone || nearTrace ? 'is-pass-highlighted' : '',
          nearTrace ? 'is-pass-trace' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const node = svgNode('g', { class: cls, 'data-x': px.toFixed(1), 'data-y': py.toFixed(1) }, g);
        node.dataset.passKey = p.key || '';
        node.dataset.ancient = isEn ? p.ancientEn || p.ancientZh : p.ancientZh;
        node.dataset.modern = isEn ? p.modernEn || p.modernZh : p.modernZh;
        node.dataset.remark = isEn ? p.rangeEn || p.rangeZh : p.rangeZh || '';
        node.dataset.chokepoint = isEn ? p.chokepointEn || p.chokepointZh : p.chokepointZh || '';
        node.dataset.lng = String(p.coord[0]);
        node.dataset.lat = String(p.coord[1]);
        node.dataset.prefAlign = p.align || 'r';
        node.dataset.tier = 'pass';
        svgNode(
          'path',
          {
            class: 'pass-gate-icon',
            d: 'M-3.8,2.6 L-3.3,-0.9 L-3.3,-2.5 L-1.75,-2.5 L-1.75,-0.9 L-0.85,-0.9 L-0.85,-2.5 L0.85,-2.5 L0.85,-0.9 L1.75,-0.9 L1.75,-2.5 L3.3,-2.5 L3.3,-0.9 L3.8,2.6 L1.25,2.6 L1.25,1.1 A1.25,1.25 0 0,0 -1.25,1.1 L-1.25,2.6 Z',
          },
          node
        );
        const align = p.align || 'r';
        const anchor = align === 'l' ? 'end' : align === 'b' ? 'middle' : 'start';
        const dx = align === 'l' ? -5.6 : align === 'b' ? 0 : 5.6;
        const dy = align === 'b' ? 9.8 : align === 't' ? -4.5 : 2.8;
        const nameEl = svgNode('text', { class: 'name pass-name', x: dx, y: dy, 'text-anchor': anchor }, node);
        nameEl.textContent = isEn ? p.ancientEn || p.ancientZh : p.ancientZh;
      }
      // Capitals on top.
      g.querySelectorAll('.settlement-node.is-capital').forEach((n) => g.appendChild(n));
      this.rescaleSvgTypography();
    }

    renderCorridors(year) {
      const group = this.dom.grpCorridors;
      if (!group || !this.ctrl.data) return;
      group.innerHTML = '';
      const g = svgNode('g', { class: 'fade-enter' }, group);
      const corridors = this.ctrl.data.getActiveCorridors(year) || [];
      for (const corr of corridors) {
        const d = this.projector.lineToSvgPath(corr.segments || []);
        if (!d) continue;
        const p = svgNode('path', { d, class: `corridor-line ${corr.kind}` }, g);
        p.dataset.corrTitle = this.ctrl.trCorridor(corr);
        p.dataset.corrSummary = this.ctrl.trCorridorSummary(corr);
        if (corr.labelAt) {
          const [lx, ly] = this.projector.toScreen(corr.labelAt[0], corr.labelAt[1]);
          const lbl = svgNode(
            'text',
            {
              class: `corridor-caption ${corr.kind}`,
              'data-x': lx.toFixed(1),
              'data-y': ly.toFixed(1),
            },
            g
          );
          lbl.textContent = this.ctrl.trCorridor(corr);
        }
      }
      this.rescaleSvgTypography();
      if (this.lastRenderedSnap) this.renderLegendBox(this.lastRenderedSnap);
    }

    renderMilestones(dynasty, year) {
      const group = this.dom.grpMilestones;
      if (!group) return;
      group.innerHTML = '';
      const g = svgNode('g', { class: 'fade-enter' }, group);
      (dynasty.milestones || []).forEach((m, idx) => {
        if (!m.coord) return;
        const [x, y] = this.projector.toScreen(m.coord[0], m.coord[1]);
        const pin = svgNode(
          'g',
          { class: 'milestone-pin', 'data-x': x.toFixed(1), 'data-y': y.toFixed(1), 'data-year': m.year, 'data-idx': idx },
          g
        );
        svgNode('circle', { class: 'ev-ring', r: 9 }, pin);
        svgNode('polygon', { class: 'ev-core', points: '0,-5.5 5.5,0 0,5.5 -5.5,0' }, pin);
      });
      this.updateMilestoneStates(dynasty, year);
      this.rescaleSvgTypography();
    }

    updateMilestoneStates(dynasty, year) {
      const activeIdx = this.ctrl.activeMilestone && !this.ctrl.activeMilestone.isAuto
        ? this.ctrl.activeMilestone.idx
        : this.ctrl.data.getActiveMilestoneIndex(dynasty.key, year);
      let currentPin = null;
      this.dom.grpMilestones.querySelectorAll('.milestone-pin').forEach((pin) => {
        const idx = Number(pin.dataset.idx);
        const m = (dynasty.milestones || [])[idx];
        const effY = m ? this.ctrl.clampYearToDynasty(dynasty, m.year) : Number(pin.dataset.year);
        const future = effY > year && idx !== activeIdx;
        const current = idx === activeIdx;
        pin.classList.toggle('is-future', future);
        pin.classList.toggle('is-past', effY <= year && !current);
        pin.classList.toggle('is-current', current);
        pin.classList.toggle('is-active', Boolean(this.ctrl.activeMilestone && this.ctrl.activeMilestone.idx === idx));
        if (current) currentPin = pin;
      });
      if (currentPin && currentPin.parentNode) currentPin.parentNode.appendChild(currentPin);
    }

    renderLegendBox(snap) {
      const mapKey = this._id('map-key');
      if (!mapKey) return;
      const ctrl = this.ctrl;
      const isEn = ctrl.locale === 'en';
      mapKey.innerHTML = '';
      const curDyn = ctrl.currentDynasty();
      ctrl.mobileLegendOpen = Boolean(ctrl.mobileLegendOpen);
      mapKey.classList.toggle('is-mobile-expanded', ctrl.mobileLegendOpen);
      const bar = document.createElement('div');
      bar.className = 'key-phase-bar';
      if (curDyn && Array.isArray(curDyn.phases) && curDyn.phases.length > 1) {
        const phases = curDyn.phases;
        let pIdx = phases.findIndex((ph) => ctrl.year < ph.until);
        if (pIdx === -1) pIdx = phases.length - 1;
        const phaseStart = (idx) => (idx <= 0 ? curDyn.fromYear : phases[idx - 1].until);
        const curSy = phaseStart(pIdx);
        const curEy = phases[pIdx].until - 1;
        const spanText = `${ctrl.formatYear(curSy, true)}—${ctrl.formatYear(curEy, true)}`;
        const badge = document.createElement('span');
        badge.className = 'key-phase-badge';
        badge.textContent = isEn
          ? `${ctrl.dynastyBadge(curDyn)} · Stage ${pIdx + 1}/${phases.length} (${spanText})`
          : `${ctrl.dynastyBadge(curDyn)} · 阶段 ${pIdx + 1}/${phases.length} (${spanText})`;
        bar.appendChild(badge);
        const dots = document.createElement('div');
        dots.className = 'key-phase-dots';
        phases.forEach((ph, idx) => {
          const dot = document.createElement('button');
          dot.type = 'button';
          dot.className = `phase-dot${idx === pIdx ? ' is-active' : ''}`;
          const sy = phaseStart(idx);
          const ey = ph.until - 1;
          dot.title = `${ctrl.formatYear(sy, true)} — ${ctrl.formatYear(ey, true)}`;
          dot.addEventListener('pointerenter', (e) => {
            if (e.pointerType !== 'touch' && idx !== pIdx) ctrl.previewStageGhost(ph.snap);
          });
          dot.addEventListener('pointerleave', (e) => {
            if (e.pointerType !== 'touch') this.clearPreviewGhost();
          });
          dot.addEventListener('click', () => {
            ctrl.stopAutoplay();
            ctrl.jumpToYear(sy);
          });
          dots.appendChild(dot);
        });
        bar.appendChild(dots);
      } else {
        bar.classList.add('is-single-phase');
        const badge = document.createElement('span');
        badge.className = 'key-phase-badge';
        badge.textContent = curDyn ? ctrl.dynastyName(curDyn) : '';
        bar.appendChild(badge);
      }
      const mobToggle = document.createElement('button');
      mobToggle.type = 'button';
      mobToggle.className = 'key-mobile-toggle';
      const syncMobToggleLabel = () => {
        mobToggle.textContent = ctrl.mobileLegendOpen
          ? isEn ? 'Less ▾' : '收起 ▾'
          : isEn ? 'Legend ▴' : '图例 ▴';
        mobToggle.setAttribute('aria-expanded', ctrl.mobileLegendOpen ? 'true' : 'false');
      };
      syncMobToggleLabel();
      mobToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        ctrl.mobileLegendOpen = !ctrl.mobileLegendOpen;
        mapKey.classList.toggle('is-mobile-expanded', ctrl.mobileLegendOpen);
        syncMobToggleLabel();
      });
      bar.appendChild(mobToggle);
      mapKey.appendChild(bar);

      if (snap && snap.caption) {
        const h = document.createElement('div');
        h.className = 'key-heading';
        h.textContent = ctrl.trTerm(snap.caption);
        mapKey.appendChild(h);
      }

      const grid = document.createElement('div');
      grid.className = 'key-grid key-polities-grid';
      const core = ((snap && snap.polities) || []).filter((p) => p.role !== 'neighbor');
      const hasNeighbors = ((snap && snap.polities) || []).some((p) => p.role === 'neighbor');
      for (const p of core) {
        const entry = document.createElement('span');
        entry.className = 'key-entry is-interactive';
        entry.title = isEn ? 'Hover to highlight · Click to zoom' : '悬停高亮疆域 · 点击聚焦版图';
        const sw = document.createElement('i');
        sw.className = 'swatch';
        sw.style.color = p.tint;
        sw.style.background = `${p.tint}55`;
        if (p.role === 'protectorate') sw.style.borderStyle = 'dashed';
        entry.appendChild(sw);
        entry.appendChild(document.createTextNode(ctrl.trTerm(p.title)));
        entry.addEventListener('pointerenter', (e) => {
          if (e.pointerType !== 'touch') this.setPolityFocus(p.title);
        });
        entry.addEventListener('pointerleave', (e) => {
          if (e.pointerType !== 'touch') this.setPolityFocus(null);
        });
        entry.addEventListener('click', () => this.zoomToPolity(p.title));
        grid.appendChild(entry);
      }
      if (hasNeighbors) {
        const entry = document.createElement('span');
        entry.className = 'key-entry is-interactive key-neighbor-entry';
        entry.title = isEn ? 'Hover to highlight neighbors · Click to reset' : '悬停高亮周边政权 · 点击复位全图';
        const sw = document.createElement('i');
        sw.className = 'swatch';
        sw.style.color = '#6e6256';
        sw.style.borderStyle = 'dashed';
        sw.style.background = 'rgba(138, 124, 107, 0.22)';
        entry.appendChild(sw);
        entry.appendChild(document.createTextNode(isEn ? 'Contemporary neighbors' : '同期周边政权'));
        entry.addEventListener('pointerenter', (e) => {
          if (e.pointerType !== 'touch') this.setPolityFocus('__neighbors__');
        });
        entry.addEventListener('pointerleave', (e) => {
          if (e.pointerType !== 'touch') this.setPolityFocus(null);
        });
        entry.addEventListener('click', () => this.resetCamera());
        grid.appendChild(entry);
      }
      if (grid.firstChild) mapKey.appendChild(grid);
      if (snap && snap.note) {
        const n = document.createElement('div');
        n.className = 'key-note';
        n.textContent = ctrl.trTerm(snap.note);
        mapKey.appendChild(n);
      }
      const status = document.createElement('div');
      status.className = 'key-note';
      status.id = 'full-engine-detail';
      status.textContent = ctrl.engineDetailText();
      mapKey.appendChild(status);
      mapKey.style.display = mapKey.firstChild ? 'flex' : 'none';
    }

    setPolityFocus(targetTitle) {
      const group = this.dom.grpPolities;
      if (!group) return;
      group.classList.toggle('has-polity-focus', Boolean(targetTitle));
      group.querySelectorAll('.polity-shape, .polity-caption').forEach((el) => {
        const title = el.dataset.polityTitle || '';
        const role = el.dataset.polityRole || '';
        let focused;
        if (targetTitle === '__neighbors__') focused = role === 'neighbor';
        else focused = Boolean(targetTitle) && title === targetTitle;
        el.classList.toggle('is-focused', focused);
      });
    }

    zoomToPolity(title) {
      if (!title || !this.lastRenderedSnap) return;
      const pol = (this.lastRenderedSnap.polities || []).find((p) => p.title === title);
      if (!pol || !pol.shape) return;
      const coords = pol.shape.coordinates;
      const polys = pol.shape.type === 'Polygon' ? [coords] : coords || [];
      let minX = Infinity,
        maxX = -Infinity,
        minY = Infinity,
        maxY = -Infinity;
      const visit = (ring) => {
        for (const pt of ring || []) {
          if (pt[0] < minX) minX = pt[0];
          if (pt[0] > maxX) maxX = pt[0];
          if (pt[1] < minY) minY = pt[1];
          if (pt[1] > maxY) maxY = pt[1];
        }
      };
      for (const poly of polys) for (const ring of poly || []) visit(ring);
      if (!Number.isFinite(minX)) return;
      const [x1, y1] = this.projector.toScreen(minX, maxY);
      const [x2, y2] = this.projector.toScreen(maxX, minY);
      const aspect = this.camera.h / this.camera.w;
      const w = Math.max(90, Math.min(900, Math.max(x2 - x1, (y2 - y1) / aspect) * 1.35));
      const h = w * aspect;
      this.animateCameraTo({ x: (x1 + x2) * 0.5 - w * 0.5, y: (y1 + y2) * 0.5 - h * 0.5, w, h }, 520);
    }

    syncTracedPrefecture() {
      const group = this.dom.grpPrefectures;
      const trace = this.ctrl.activeTrace;
      if (!group) return;
      group.querySelectorAll('.prefecture-shape.is-traced').forEach((n) => n.classList.remove('is-traced'));
      if (!trace) return;
      const pt = this.projector.toScreen(trace[0], trace[1]);
      // Prefer exact hit via data adapter; fallback to path contains.
      const hit = this.ctrl.findPrefectureAt(trace[0], trace[1]);
      if (hit && hit.title) {
        const path = Array.from(group.querySelectorAll('.prefecture-shape')).find(
          (n) => n.dataset.prefTitle === hit.title
        );
        if (path) path.classList.add('is-traced');
      } else {
        const el = document.elementFromPoint(
          this.svg.getBoundingClientRect().left + (pt[0] - this.camera.x),
          this.svg.getBoundingClientRect().top + (pt[1] - this.camera.y)
        );
        if (el && el.classList && el.classList.contains('prefecture-shape')) el.classList.add('is-traced');
      }
    }

    positionMilestoneBalloon() {
      const ctrl = this.ctrl;
      const am = ctrl.activeMilestone;
      const balloon = this._id('milestone-balloon');
      if (!am || !am.milestone || !am.milestone.coord || !balloon) return;
      const [sx, sy] = this.projector.toScreen(am.milestone.coord[0], am.milestone.coord[1]);
      const rect = this.svg.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const scale = Math.min(rect.width / this.camera.w, rect.height / this.camera.h);
      const padX = (rect.width - this.camera.w * scale) * 0.5;
      const padY = (rect.height - this.camera.h * scale) * 0.5;
      const px = padX + (sx - this.camera.x) * scale;
      const py = padY + (sy - this.camera.y) * scale;
      if (px < -16 || px > rect.width + 16 || py < -16 || py > rect.height + 16) {
        balloon.classList.add('is-offscreen');
        return;
      }
      balloon.classList.remove('is-offscreen');
      const isMobile = window.innerWidth <= 900;
      const bW = balloon.offsetWidth || (isMobile ? 228 : 260);
      const bH = balloon.offsetHeight || 62;
      const minLeft = isMobile ? 8 : 12;
      const maxLeft = Math.max(minLeft, rect.width - bW - minLeft);
      const minTop = isMobile ? 48 : 12;
      const maxTop = Math.max(minTop, rect.height - bH - (isMobile ? 56 : 16));
      let left = Math.max(minLeft, Math.min(maxLeft, px + 14));
      let top = Math.max(minTop, Math.min(maxTop, py - bH * 0.42));
      let caret = 'left';
      if (px + 14 + bW > rect.width - 8) {
        left = Math.max(minLeft, px - bW - 14);
        caret = 'right';
        if (left <= minLeft) {
          left = Math.max(minLeft, Math.min(maxLeft, px - bW * 0.5));
          if (py - bH - 14 >= minTop) {
            top = py - bH - 14;
            caret = 'bottom';
          } else {
            top = Math.min(maxTop, py + 14);
            caret = 'top';
          }
        }
      }
      balloon.dataset.caret = caret;
      balloon.style.setProperty('--caret-x', `${Math.max(14, Math.min(bW - 14, Math.round(px - left)))}px`);
      balloon.style.setProperty('--caret-y', `${Math.max(12, Math.min(bH - 12, Math.round(py - top)))}px`);
      balloon.style.left = `${Math.round(left)}px`;
      balloon.style.top = `${Math.round(top)}px`;
    }
  }

  window.AtlasFullUI = window.AtlasFullUI || {};
  window.AtlasFullUI.escHtml = escHtml;
  window.AtlasFullUI.svgNode = svgNode;
  window.AtlasFullUI.Projector = Projector;
  window.AtlasFullUI.MapRenderer = MapRenderer;
})();
