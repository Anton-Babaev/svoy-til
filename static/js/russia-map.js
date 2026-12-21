/*
 * Интерактивная карта России: 89 субъектов, 8 федеральных округов.
 *
 * Бесконечный цикл (requestAnimationFrame + canvas поверх SVG):
 *   1. Москва -> центры 8 округов. По прилёту округ подсвечивается целиком и по границе.
 *   2. Округ -> субъекты. По прилёту субъект подсвечивается и плавно гаснет.
 *   3. Субъект -> города и сёла сети. Точки загораются по мере достижения.
 *   4. Города и сёла -> Москва напрямую (без возврата через округа). Ядро Москвы вспыхивает.
 *
 * Управляющих кнопок, легенды и счётчиков нет. На мобильных города не рисуются:
 * после субъектов обратная связь идёт от центров субъектов напрямую в Москву.
 * При prefers-reduced-motion анимация не запускается — остаётся статичная карта.
 *
 * Данные:
 *   data/russia-subjects.geojson  — 89 субъектов (reg_code, district, center_lat/lon)
 *   data/russia-districts.geojson — 8 округов (id, center_lat/lon)
 *   data/russia-branches.json     — регион -> города {lat, lon, branch}
 */
(function () {
  'use strict';

  var container = document.getElementById('russia-map');
  if (!container) return;
  if (typeof d3 === 'undefined') {
    var st = document.getElementById('russia-map-status');
    if (st) st.textContent = 'Не удалось загрузить библиотеку карты';
    return;
  }

  var statusEl = document.getElementById('russia-map-status');
  var tooltipEl = document.getElementById('russia-map-tooltip');

  var subjectsUrl = container.getAttribute('data-subjects-url');
  var districtsUrl = container.getAttribute('data-districts-url');
  var branchesUrl = container.getAttribute('data-branches-url');
  var supportUrl = container.getAttribute('data-support-url') || '/support/';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var VIEW_W = 1200;
  var VIEW_H = 620;
  var PAD = 18;

  var COLOR_OUT = '#4cc9f0';
  var COLOR_IN = '#7dffb0';
  var COLOR_OUT_HEAD = '#e8fbff';
  var COLOR_IN_HEAD = '#eafff2';
  var TRAIL_TIME = 0.45;

  /* Подсветка волны: быстрый мягкий подъём и плавное затухание. */
  var HIGHLIGHT_RISE = 0.16;
  var HIGHLIGHT_FADE = 1.6;

  var DISTRICT_FILL = {
    cfo: '#152c4a', szfo: '#122c46', yufo: '#1a2f4c', skfo: '#182a44',
    pfo: '#16304a', ufo: '#172b46', sfo: '#132e46', dfo: '#1b2d4a'
  };

  var reduceMotion = !!(window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var isMobile = !!(window.matchMedia && window.matchMedia('(max-width: 767px)').matches);

  var state = {
    inView: true,
    elapsed: 0,
    lastTs: 0,
    cycle: 12.5
  };

  var dom = {};
  var subjects = [];
  var subjectByCode = {};
  var branches = {};
  var projection = null;
  var subjectCenter = {};
  var districtCenter = {};
  var subjectNodes = {};
  var districtNodes = {};
  var districtOf = {};
  var cityPoints = [];
  var cityList = [];
  var moscowPoint = null;
  var pulses = [];
  var districtArrival = {};
  var subjectArrival = {};
  var cityArrival = [];
  var moscowArrivals = [];

  function svgEl(name, attrs) {
    var el = document.createElementNS(SVG_NS, name);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) { el.setAttribute(key, attrs[key]); });
    }
    return el;
  }

  /* ------------------------------------------------------------- загрузка */
  function loadJson(url) {
    return fetch(url, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error(url + ': ' + r.status);
      return r.json();
    });
  }

  Promise.all([loadJson(subjectsUrl), loadJson(districtsUrl), loadJson(branchesUrl)])
    .then(function (res) { build(res[0], res[1], res[2]); })
    .catch(function (err) {
      if (statusEl) {
        statusEl.textContent = 'Не удалось загрузить карту. Попробуйте обновить страницу.';
        statusEl.classList.remove('is-hidden');
      }
      if (window.console) console.error('russia-map:', err);
    });

  /* ------------------------------------------------------------- построение */
  function build(subjectsGeo, districtsGeo, branchesJson) {
    subjects = subjectsGeo.features || [];
    var districts = districtsGeo.features || [];
    branches = branchesJson.regions || {};

    subjects.forEach(function (f) { subjectByCode[f.properties.reg_code] = f; });

    projection = d3.geoConicConformal().parallels([55, 65]).rotate([-100, 0]);
    projection.fitExtent(
      [[PAD, PAD], [VIEW_W - PAD, VIEW_H - PAD]],
      { type: 'FeatureCollection', features: subjects }
    );
    var geoPath = d3.geoPath(projection);

    var svg = svgEl('svg', {
      'class': 'russia-map-svg',
      viewBox: '0 0 ' + VIEW_W + ' ' + VIEW_H,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'group',
      'aria-roledescription': 'интерактивная карта',
      'aria-label': 'Федеральные округа и субъекты России'
    });
    svg.appendChild(svgEl('rect', {
      'class': 'map-bg', x: 0, y: 0, width: VIEW_W, height: VIEW_H
    }));

    var gDistricts = svgEl('g', { 'class': 'map-layer map-layer-districts', 'aria-hidden': 'true' });
    var gSubjects = svgEl('g', { 'class': 'map-layer map-layer-subjects' });
    var gBranches = svgEl('g', { 'class': 'map-layer map-layer-branches', 'aria-hidden': 'true' });
    var gCore = svgEl('g', { 'class': 'map-layer map-layer-core', 'aria-hidden': 'true' });
    var gLabels = svgEl('g', { 'class': 'map-layer map-layer-labels', 'aria-hidden': 'true' });

    svg.appendChild(gDistricts);
    svg.appendChild(gSubjects);
    svg.appendChild(gBranches);
    svg.appendChild(gCore);
    svg.appendChild(gLabels);

    var canvas = document.createElement('canvas');
    canvas.id = 'russia-map-canvas';
    canvas.setAttribute('aria-hidden', 'true');

    container.appendChild(svg);
    container.appendChild(canvas);

    /* округа */
    districts.forEach(function (f) {
      var p = f.properties;
      var node = svgEl('path', {
        'class': 'district-outline',
        d: geoPath(f),
        'data-district': p.id
      });
      gDistricts.appendChild(node);
      districtNodes[p.id] = node;
      var c = projection([p.center_lon, p.center_lat]);
      if (c && isFinite(c[0]) && isFinite(c[1])) districtCenter[p.id] = c;
    });

    /* субъекты */
    subjects.forEach(function (f) {
      var p = f.properties;
      var code = p.reg_code;
      var fill = DISTRICT_FILL[p.district] || '#152c4a';
      var node = svgEl('path', {
        'class': 'subject',
        d: geoPath(f),
        fill: fill,
        'data-region': code,
        'data-district': p.district,
        tabindex: '0',
        role: 'button',
        'aria-label': p.name + ', нажмите, чтобы открыть меры поддержки'
      });
      node.addEventListener('pointerenter', function (ev) { onEnter(f, node, ev); });
      node.addEventListener('pointermove', function (ev) { onMove(ev); });
      node.addEventListener('pointerleave', function () { onLeave(f, node); });
      node.addEventListener('click', function (ev) { ev.stopPropagation(); goToRegion(code); });
      node.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') {
          ev.preventDefault();
          goToRegion(code);
        }
      });
      node.addEventListener('focus', function () { onFocus(f, node); });
      node.addEventListener('blur', function () { onLeave(f, node); });
      gSubjects.appendChild(node);

      subjectNodes[code] = node;
      districtOf[code] = p.district;

      var c = projection([p.center_lon, p.center_lat]);
      if (c && isFinite(c[0]) && isFinite(c[1])) subjectCenter[code] = c;
    });

    /* города и населённые пункты сети */
    Object.keys(branches).forEach(function (reg) {
      var r = branches[reg];
      (r.cities || []).forEach(function (city) {
        var c = projection([city.lon, city.lat]);
        if (!c || !isFinite(c[0]) || !isFinite(c[1])) return;
        cityPoints.push({
          region: reg, id: city.id, name: city.name,
          branch: !!city.branch, x: c[0], y: c[1]
        });
      });
    });

    var moscowCity = cityPoints.filter(function (c) { return c.id === 'moscow'; })[0];
    if (!moscowCity) moscowCity = cityPoints.filter(function (c) { return c.region === 'moscow'; })[0];
    if (moscowCity) {
      moscowPoint = [moscowCity.x, moscowCity.y];
    } else if (subjectCenter['moscow']) {
      moscowPoint = [subjectCenter['moscow'][0], subjectCenter['moscow'][1]];
    }

    cityList = cityPoints.filter(function (c) { return c.id !== 'moscow'; });

    /* На мобильных детализация городов отключена. */
    if (!isMobile) {
      cityPoints.forEach(function (c) {
        if (c.id === 'moscow') return;
        gBranches.appendChild(svgEl('circle', {
          'class': 'branch-dot' + (c.branch ? ' is-main' : ''),
          cx: c.x.toFixed(2), cy: c.y.toFixed(2),
          r: c.branch ? 3.3 : 2.1
        }));
      });
    }

    /* ядро Москвы */
    if (moscowPoint) {
      dom.halo = svgEl('circle', {
        'class': 'moscow-halo', cx: moscowPoint[0].toFixed(2), cy: moscowPoint[1].toFixed(2), r: 16
      });
      dom.core = svgEl('circle', {
        'class': 'moscow-core', cx: moscowPoint[0].toFixed(2), cy: moscowPoint[1].toFixed(2), r: 5.2
      });
      gCore.appendChild(dom.halo);
      gCore.appendChild(dom.core);
      var label = svgEl('text', {
        'class': 'map-label',
        x: (moscowPoint[0] + 11).toFixed(2),
        y: (moscowPoint[1] - 8).toFixed(2)
      });
      label.textContent = 'Москва';
      gLabels.appendChild(label);
    }

    dom.svg = svg;
    dom.canvas = canvas;
    dom.ctx = canvas.getContext('2d');
    dom.districts = gDistricts;
    dom.subjects = gSubjects;
    dom.branches = gBranches;
    dom.labels = gLabels;

    container.setAttribute('aria-busy', 'false');
    if (statusEl) statusEl.classList.add('is-hidden');

    resizeCanvas();
    if (window.ResizeObserver) {
      new window.ResizeObserver(resizeCanvas).observe(container);
    } else {
      window.addEventListener('resize', resizeCanvas);
    }
    buildSchedule();
    startAnimation();
  }

  /* -------------------------------------------------------------- анимация */
  function easeInOut(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  /* 0..1: мягкий подъём после прилёта и плавное затухание. */
  function glowAt(t, arrival) {
    if (arrival == null) return 0;
    var dt = t - arrival;
    if (dt < 0) return 0;
    if (dt < HIGHLIGHT_RISE) {
      var x = dt / HIGHLIGHT_RISE;
      return x * (2 - x);
    }
    var y = (dt - HIGHLIGHT_RISE) / HIGHLIGHT_FADE;
    if (y >= 1) return 0;
    return Math.pow(1 - y, 1.6);
  }

  function makePulse(from, to, color, start, dur, arc, sign) {
    var x1 = from[0], y1 = from[1], x2 = to[0], y2 = to[1];
    var dx = x2 - x1, dy = y2 - y1;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    var nx = -dy / len, ny = dx / len;
    return {
      x1: x1, y1: y1, x2: x2, y2: y2,
      cx: mx + nx * len * arc * sign,
      cy: my + ny * len * arc * sign,
      color: color, start: start, dur: dur
    };
  }

  function bezier(p, t) {
    var mt = 1 - t;
    return [
      mt * mt * p.x1 + 2 * mt * t * p.cx + t * t * p.x2,
      mt * mt * p.y1 + 2 * mt * t * p.cy + t * t * p.y2
    ];
  }

  /*
   * Единый циклический распорядок. Времена считаются от начала цикла.
   *   p1: Москва -> округа
   *   p2: округа -> субъекты
   *   p3: субъекты -> города (только десктоп)
   *   p4: обратная связь -> сразу Москва
   */
  function buildSchedule() {
    var useCities = !isMobile;
    var S = useCities ? {
      cycle: 12.5,
      p1: { start: 0.0, dur: 1.8, stagger: 0.08 },
      p2: { start: 2.2, dur: 1.6, stagger: 0.5, districtStagger: 0.04 },
      p3: { start: 4.6, dur: 1.3, stagger: 0.8 },
      p4: { start: 7.9, dur: 1.9, stagger: 0.8 }
    } : {
      cycle: 8.9,
      p1: { start: 0.0, dur: 1.8, stagger: 0.08 },
      p2: { start: 2.2, dur: 1.6, stagger: 0.5, districtStagger: 0.04 },
      p4: { start: 4.8, dur: 1.6, stagger: 0.6 }
    };
    state.cycle = S.cycle;
    pulses = [];
    districtArrival = {};
    subjectArrival = {};
    cityArrival = [];
    moscowArrivals = [];

    var districtIds = Object.keys(districtCenter);

    /* 1. Москва -> округа */
    if (moscowPoint) {
      districtIds.forEach(function (id, i) {
        var start = S.p1.start + i * S.p1.stagger;
        districtArrival[id] = start + S.p1.dur;
        pulses.push(makePulse(moscowPoint, districtCenter[id], COLOR_OUT, start, S.p1.dur, 0.16, 1));
      });
    }

    /* 2. округа -> субъекты (внутри округа — с запада на восток) */
    var byDistrict = {};
    Object.keys(subjectCenter).forEach(function (code) {
      var d = districtOf[code];
      if (!d) return;
      (byDistrict[d] = byDistrict[d] || []).push(code);
    });
    districtIds.forEach(function (id, di) {
      var list = (byDistrict[id] || []).slice().sort(function (a, b) {
        return subjectCenter[a][0] - subjectCenter[b][0];
      });
      var n = list.length;
      list.forEach(function (code, j) {
        var from = districtCenter[id];
        var to = subjectCenter[code];
        if (!from || !to) return;
        var start = S.p2.start + di * S.p2.districtStagger +
          (n > 1 ? (j / (n - 1)) * S.p2.stagger : 0);
        subjectArrival[code] = start + S.p2.dur;
        pulses.push(makePulse(from, to, COLOR_OUT, start, S.p2.dur, 0.10, 1));
      });
    });

    if (useCities) {
      /* 3. субъекты -> города и сёла */
      var i;
      for (i = 0; i < cityList.length; i++) {
        var c = cityList[i];
        var from = subjectCenter[c.region];
        if (!from) { cityArrival[i] = null; continue; }
        var start = S.p3.start + (cityList.length > 1 ? (i / (cityList.length - 1)) * S.p3.stagger : 0);
        cityArrival[i] = start + S.p3.dur;
        pulses.push(makePulse(from, [c.x, c.y], COLOR_OUT, start, S.p3.dur, 0.08, 1));
      }
      /* 4. города и сёла -> сразу Москва */
      for (i = 0; i < cityList.length; i++) {
        var cc = cityList[i];
        var start2 = S.p4.start + (cityList.length > 1 ? (i / (cityList.length - 1)) * S.p4.stagger : 0);
        moscowArrivals.push(start2 + S.p4.dur);
        pulses.push(makePulse([cc.x, cc.y], moscowPoint, COLOR_IN, start2, S.p4.dur, 0.12, -1));
      }
    } else {
      /* Мобильная упрощённая версия: после субъектов обратная связь идёт от них в Москву. */
      var codes = Object.keys(subjectCenter);
      codes.forEach(function (code, idx) {
        var start3 = S.p4.start + (codes.length > 1 ? (idx / (codes.length - 1)) * S.p4.stagger : 0);
        moscowArrivals.push(start3 + S.p4.dur);
        pulses.push(makePulse(subjectCenter[code], moscowPoint, COLOR_IN, start3, S.p4.dur, 0.12, -1));
      });
    }
  }

  function resizeCanvas() {
    if (!dom.canvas) return;
    var rect = container.getBoundingClientRect();
    var cw = Math.max(1, Math.round(rect.width));
    var ch = Math.max(1, Math.round(rect.height));
    var dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    dom.canvas.width = Math.round(cw * dpr);
    dom.canvas.height = Math.round(ch * dpr);
    dom.canvas.style.width = cw + 'px';
    dom.canvas.style.height = ch + 'px';
    var scale = Math.min(cw / VIEW_W, ch / VIEW_H);
    dom.metrics = {
      dpr: dpr, cw: cw, ch: ch, scale: scale,
      offX: (cw - VIEW_W * scale) / 2,
      offY: (ch - VIEW_H * scale) / 2
    };
  }

  /* ------------------------------------------------------ подсветка волны */
  function updateSubjectHighlights(t) {
    var codes = Object.keys(subjectCenter);
    for (var i = 0; i < codes.length; i++) {
      var code = codes[i];
      var node = subjectNodes[code];
      if (!node) continue;
      var os = subjectArrival[code] != null ? glowAt(t, subjectArrival[code]) : 0;
      var op = os;
      var prev = node.__litOp || 0;

      if (op > 0.012) {
        if (Math.abs(op - prev) < 0.06) continue;
        node.style.stroke = 'rgba(176, 238, 255, ' + (0.95 * op).toFixed(3) + ')';
        node.style.strokeWidth = (0.8 + 1.55 * op).toFixed(2);
        node.__litOp = op;
      } else if (prev > 0) {
        node.style.stroke = '';
        node.style.strokeWidth = '';
        node.__litOp = 0;
      }
    }

    Object.keys(districtNodes).forEach(function (id) {
      var node = districtNodes[id];
      var op = districtArrival[id] != null ? glowAt(t, districtArrival[id]) : 0;
      var prev = node.__litOp || 0;
      if (op > 0.012) {
        if (Math.abs(op - prev) < 0.06) return;
        node.style.stroke = 'rgba(143, 216, 255, ' + (0.95 * op).toFixed(3) + ')';
        node.style.strokeOpacity = (0.55 + 0.45 * op).toFixed(3);
        node.style.strokeWidth = (1.6 + 2.6 * op).toFixed(2);
        node.style.filter = 'drop-shadow(0 0 ' + (3 + 7 * op).toFixed(1) +
          'px rgba(80, 190, 255, ' + (0.8 * op).toFixed(2) + '))';
        node.__litOp = op;
      } else if (prev > 0) {
        node.style.stroke = '';
        node.style.strokeOpacity = '';
        node.style.strokeWidth = '';
        node.style.filter = '';
        node.__litOp = 0;
      }
    });
  }

  function drawCityGlow(ctx, t) {
    if (!cityList.length) return;
    var bins = [null, null, null, null, null, null];
    for (var i = 0; i < cityList.length; i++) {
      var arrival = cityArrival[i];
      if (arrival == null) continue;
      var op = glowAt(t, arrival);
      if (op <= 0.012) continue;
      var b = Math.max(1, Math.min(5, Math.ceil(op * 5)));
      if (!bins[b]) bins[b] = [];
      bins[b].push(cityList[i].x, cityList[i].y);
    }
    for (var b = 1; b <= 5; b++) {
      var pts = bins[b];
      if (!pts) continue;
      var o = b / 5;
      var r = 2.2 + 2.4 * o;
      ctx.beginPath();
      for (var k = 0; k < pts.length; k += 2) {
        ctx.moveTo(pts[k] + r, pts[k + 1]);
        ctx.arc(pts[k], pts[k + 1], r, 0, Math.PI * 2);
      }
      ctx.fillStyle = 'rgba(190, 242, 255, ' + (0.85 * o).toFixed(3) + ')';
      ctx.shadowColor = 'rgba(110, 220, 255, ' + (0.6 * o).toFixed(2) + ')';
      ctx.shadowBlur = 8 * o;
      ctx.fill();
      ctx.shadowBlur = 0;

      var r2 = 4.0 + 2.8 * o;
      ctx.beginPath();
      for (var k2 = 0; k2 < pts.length; k2 += 2) {
        ctx.moveTo(pts[k2] + r2, pts[k2 + 1]);
        ctx.arc(pts[k2], pts[k2 + 1], r2, 0, Math.PI * 2);
      }
      ctx.strokeStyle = 'rgba(160, 235, 255, ' + (0.42 * o).toFixed(3) + ')';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
  }

  function drawPulses(ctx, t) {
    var out = { seg: [[], [], [], []], heads: [], cores: [], color: COLOR_OUT, headColor: COLOR_OUT_HEAD };
    var inn = { seg: [[], [], [], []], heads: [], cores: [], color: COLOR_IN, headColor: COLOR_IN_HEAD };

    for (var i = 0; i < pulses.length; i++) {
      var p = pulses[i];
      var local = t - p.start;
      if (local < 0 || local > p.dur) continue;
      var prog = local / p.dur;
      var headProg = easeInOut(prog);
      var head = bezier(p, headProg);
      var trailTime = local - TRAIL_TIME;
      var tailProg = trailTime <= 0 ? 0 : easeInOut(Math.min(1, trailTime / p.dur));
      var g = p.color === COLOR_IN ? inn : out;

      var segs = 4;
      for (var s = 0; s < segs; s++) {
        var a = tailProg + (headProg - tailProg) * (s / segs);
        var b = tailProg + (headProg - tailProg) * ((s + 1) / segs);
        var pa = bezier(p, a), pb = bezier(p, b);
        g.seg[s].push(pa[0], pa[1], pb[0], pb[1]);
      }
      g.heads.push(head[0], head[1]);
      g.cores.push(head[0], head[1]);
    }

    [out, inn].forEach(function (g) {
      if (!g.heads.length) return;
      for (var s = 0; s < 4; s++) {
        var pts = g.seg[s];
        if (!pts.length) continue;
        ctx.beginPath();
        for (var k = 0; k < pts.length; k += 4) {
          ctx.moveTo(pts[k], pts[k + 1]);
          ctx.lineTo(pts[k + 2], pts[k + 3]);
        }
        ctx.strokeStyle = g.color;
        ctx.globalAlpha = 0.10 + 0.62 * ((s + 1) / segs);
        ctx.lineWidth = 2.4;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      ctx.beginPath();
      for (var j = 0; j < g.heads.length; j += 2) {
        ctx.moveTo(g.heads[j] + 2.9, g.heads[j + 1]);
        ctx.arc(g.heads[j], g.heads[j + 1], 2.9, 0, Math.PI * 2);
      }
      ctx.fillStyle = g.color;
      ctx.shadowColor = g.color;
      ctx.shadowBlur = 14;
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.beginPath();
      for (var c = 0; c < g.cores.length; c += 2) {
        ctx.moveTo(g.cores[c] + 1.2, g.cores[c + 1]);
        ctx.arc(g.cores[c], g.cores[c + 1], 1.2, 0, Math.PI * 2);
      }
      ctx.fillStyle = g.headColor;
      ctx.fill();
    });
    ctx.globalAlpha = 1;
  }

  function drawMoscowFlash(ctx, t) {
    var flash = 0;
    for (var i = 0; i < moscowArrivals.length; i++) {
      var g = glowAt(t, moscowArrivals[i]);
      if (g > flash) flash = g;
    }
    if (dom.core) dom.core.setAttribute('r', (5.2 + 2.6 * flash).toFixed(2));
    if (dom.halo) dom.halo.setAttribute('r', (16 + 16 * flash).toFixed(2));
    if (flash <= 0.012 || !moscowPoint) return;

    var x = moscowPoint[0], y = moscowPoint[1];
    var radius = 34 + 46 * flash;
    var grad = ctx.createRadialGradient(x, y, 0, x, y, radius);
    grad.addColorStop(0, 'rgba(255, 245, 190, ' + (0.85 * flash).toFixed(3) + ')');
    grad.addColorStop(0.35, 'rgba(160, 255, 190, ' + (0.42 * flash).toFixed(3) + ')');
    grad.addColorStop(1, 'rgba(125, 255, 176, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  function renderFrame(t) {
    var ctx = dom.ctx, m = dom.metrics;
    if (!ctx || !m) return;
    ctx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);
    ctx.clearRect(0, 0, m.cw, m.ch);
    ctx.setTransform(m.dpr * m.scale, 0, 0, m.dpr * m.scale, m.dpr * m.offX, m.dpr * m.offY);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    updateSubjectHighlights(t);
    drawCityGlow(ctx, t);
    drawPulses(ctx, t);
    drawMoscowFlash(ctx, t);

    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
  }

  function startAnimation() {
    if (reduceMotion) return;
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        state.inView = entries[0].isIntersecting;
        if (state.inView) state.lastTs = 0;
      }, { threshold: 0.05 }).observe(container);
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) state.lastTs = 0;
    });

    function tick(now) {
      if (!state.inView || document.hidden) {
        state.lastTs = 0;
        requestAnimationFrame(tick);
        return;
      }
      if (!state.lastTs) state.lastTs = now;
      var dt = (now - state.lastTs) / 1000;
      state.lastTs = now;
      if (dt > 0.25) dt = 0.25;
      state.elapsed = (state.elapsed + dt) % state.cycle;
      renderFrame(state.elapsed);
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  /* ------------------------------------------------------------- интерактив */
  function onEnter(f, node, ev) {
    if (ev && ev.pointerType === 'touch') return;
    node.classList.add('is-hover');
    showTooltip(f);
    moveTooltip(ev.clientX, ev.clientY);
  }

  function onMove(ev) {
    if (ev && ev.pointerType === 'touch') return;
    moveTooltip(ev.clientX, ev.clientY);
  }

  function onLeave(f, node) {
    node.classList.remove('is-hover');
    hideTooltip();
  }

  function onFocus(f, node) {
    node.classList.add('is-hover');
    showTooltip(f);
    var r = node.getBoundingClientRect();
    moveTooltip(r.left + r.width / 2, r.top + r.height / 2);
  }

  function moveTooltip(clientX, clientY) {
    if (!tooltipEl) return;
    var rect = container.getBoundingClientRect();
    tooltipEl.style.left = (clientX - rect.left) + 'px';
    tooltipEl.style.top = (clientY - rect.top) + 'px';
  }

  function hideTooltip() {
    if (tooltipEl) tooltipEl.classList.remove('is-visible');
  }

  function showTooltip(f) {
    if (!tooltipEl) return;
    var p = f.properties;
    tooltipEl.textContent = '';

    var name = document.createElement('div');
    name.className = 'map-tooltip__name';
    name.textContent = p.name;
    tooltipEl.appendChild(name);

    var hint = document.createElement('div');
    hint.className = 'map-tooltip__hint';
    hint.textContent = 'Клик — меры поддержки региона';
    tooltipEl.appendChild(hint);

    tooltipEl.classList.add('is-visible');
  }

  function goToRegion(code) {
    if (!code) return;
    window.location.href = supportUrl + '?region=' + encodeURIComponent(code) + '#measures-list';
  }
})();
