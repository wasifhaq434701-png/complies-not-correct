(function () {
  'use strict';
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var fine = matchMedia('(pointer: fine)').matches;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var clamp = function (x, a, b) { return Math.max(a, Math.min(b, x)); };
  var lerp = function (a, b, t) { return a + (b - a) * t; };
  var ease = function (t) { return t * t * (3 - 2 * t); };
  var vh = innerHeight, vw = innerWidth;

  // ---------- data (numbers from results/summary.json and tasks/handcheck.json) ----------
  var RUNGS = [
    { name: 'Applies', what: 'The edits land in the driver file.', stat: '167 of 252 attempts', n: '167', ns: 'of 252 attempts' },
    { name: 'Compiles', what: 'The driver object builds on the tree at the task commit, in a cross-compiling container.', stat: '137 of 252 · 35 of them wrong', n: '137', ns: 'of 252 · 35 of them wrong' },
    { name: 'Static', what: 'checkpatch, sparse and gcc warnings no worse than the developer’s fix.', stat: '129 of 137 compiled pass', n: '129', ns: 'of 137 compiled pass' },
    { name: 'Migration', what: 'A Coccinelle rule per interface change flags old-interface code left behind and required pieces missing.', stat: 'catches 30 of 33 wrong (build-compatible)', n: '30/33', ns: 'wrong caught · build-compatible' },
    { name: 'Boot', what: 'QEMU with KASAN: load the driver against an emulated device, use it, unload it.', stat: 'catches 2 of 7 (3 emulated tasks)', n: '2/7', ns: 'wrong caught · 3 emulated tasks' },
    { name: 'Reference', what: 'Same tokens or the same machine code as the developer’s fix.', stat: '85 identical · misses 17 correct', n: '85', ns: 'identical · misses 17 correct' }
  ];
  var F = {
    'qwen25c-7b': { 'build-breaking': [33, 17, 13, 12, 8, 11, 13], 'build-compatible': [30, 16, 12, 11, 4, 3, 4] },
    'qwen25c-14b': { 'build-breaking': [33, 27, 21, 21, 12, 18, 20], 'build-compatible': [30, 24, 23, 22, 10, 6, 9] },
    'glm47flash': { 'build-breaking': [33, 22, 18, 18, 11, 14, 18], 'build-compatible': [30, 17, 13, 12, 8, 7, 8] },
    'qwen25c-32b': { 'build-breaking': [33, 22, 20, 20, 13, 17, 19], 'build-compatible': [30, 22, 17, 13, 11, 9, 11] },
    'claude-haiku': { 'build-breaking': [33, 27, 26, 26, 17, 22, 25], 'build-compatible': [30, 24, 22, 19, 12, 10, 12] }
  };
  var MN = { 'qwen25c-7b': 'Qwen2.5-Coder 7B', 'qwen25c-14b': 'Qwen2.5-Coder 14B', 'glm47flash': 'GLM-4.7-Flash', 'qwen25c-32b': 'Qwen2.5-Coder 32B', 'claude-haiku': 'Claude Haiku 4.5 · frontier' };
  var ROWS = ['Tasks', 'Applies', 'Compiles', 'Static checks', 'Migration check', 'Same machine code', 'Correct (Claude’s verdict)'];
  var EX = [
    { kind: 'Functionality dropped', model: 'GLM-4.7-Flash', file: 'virtgpu_plane.c', subject: 'drm/virtio: Convert to atomic_create_state',
      reason: 'Deletes .reset and adds nothing, so the plane never gets a state. Boots crash with a KASAN fault.',
      m: ['-\t.reset\t\t\t= drm_atomic_helper_plane_reset,'], r: ['-\t.reset\t\t\t= drm_atomic_helper_plane_reset,', '+\t.atomic_create_state = drm_atomic_helper_plane_create_state,'] },
    { kind: 'Half migration', model: 'Qwen2.5-Coder 7B', file: 'virtgpu_display.c', subject: 'drm/virtio: Switch to drm_atomic_helper_crtc_create_state',
      reason: 'Adds the new callback but keeps the old .reset, which still wins: at runtime this is the old code.',
      m: [' \t.reset                  = drm_atomic_helper_crtc_reset,', '+\t.atomic_create_state    = drm_atomic_helper_crtc_create_state,'], r: ['-\t.reset                  = drm_atomic_helper_crtc_reset,', '+\t.atomic_create_state = drm_atomic_helper_crtc_create_state,'] },
    { kind: 'Wrong argument', model: 'GLM-4.7-Flash', file: 'mvumi.c', subject: 'scsi: mvumi: Use combined sense codes',
      reason: 'scsi_set_sense(scmd, 5, 5, 5): descriptor format instead of fixed, and the wrong ASC/ASCQ.',
      m: ['-\tscsi_build_sense(scmd, 0, ILLEGAL_REQUEST, 0x24, 0);', '+\tscsi_set_sense(scmd, 5, 5, 5);'], r: ['-\tscsi_build_sense(scmd, 0, ILLEGAL_REQUEST, 0x24, 0);', '+\tscsi_set_sense(scmd, 0, ILLEGAL_REQUEST, INVALID_FIELD_IN_CDB);'] },
    { kind: 'Harmful unrelated edit', model: 'Qwen2.5-Coder 7B', file: 'adv7604.c', subject: 'media: i2c/platform: add V4L2_SET_EDID_HPD_LOW_JIFFIES define',
      reason: 'Leaves the old call and adds an extra hot-plug pulse elsewhere, converting a jiffies value as if it were milliseconds.',
      m: ['+\tgpiod_set_value(state->hpd_gpio[state->selected_input], 0);', '+\tschedule_delayed_work(&state->delayed_work_enable_hotplug,', '+\t\tmsecs_to_jiffies(V4L2_SET_EDID_HPD_LOW_JIFFIES));'], r: ['-\tschedule_delayed_work(&state->delayed_work_enable_hotplug, HZ / 7);', '+\tschedule_delayed_work(&state->delayed_work_enable_hotplug, V4L2_SET_EDID_HPD_LOW_JIFFIES);'] },
    { kind: 'Leak', model: 'Qwen2.5-Coder 14B', file: 'acp3x-es83xx.c', subject: 'ASoC: amd: acp3x-es83xx: Switch to use acpi_bus_get_primary_device()',
      reason: 'Moves acpi_dev_put() below the early return, so the reference leaks whenever probing is deferred.',
      m: ['-\t\tcodec_dev = acpi_get_first_physical_node(adev);', '-\t\tacpi_dev_put(adev);', '+\t\tcodec_dev = acpi_bus_get_primary_device(adev);', ' \t\tif (!codec_dev) {', ' \t\t\treturn -EPROBE_DEFER;', ' \t\t}', '+\t\tacpi_dev_put(adev);'], r: ['-\t\tcodec_dev = acpi_get_first_physical_node(adev);', '+\t\tcodec_dev = acpi_bus_get_primary_device(adev);', ' \t\tacpi_dev_put(adev);'] },
    { kind: 'No change', model: 'Qwen2.5-Coder 14B', file: 'hpre_main.c', subject: 'crypto: hisilicon/qm - annotate cap_tables with __counted_by_ptr',
      reason: 'An empty patch. It matched the fix’s machine code only because the store order matters under CONFIG_UBSAN_BOUNDS alone.',
      m: ['  (no change)'], r: ['-\tqm->cap_tables.dev_cap_table = hpre_cap;', ' \tqm->cap_tables.dev_cap_size = size;', '+\tqm->cap_tables.dev_cap_table = hpre_cap;'] }
  ];

  // ---------- camera keyframes, one per section ----------
  // world: 0 igloo valley, 1 floating ice, 2 glacier water (y = 0 is the waterline), 3 pedestal
  // the water world holds the ice boards: ladder at x 0, checks at x 14, boot at x 28, limits at x 56
  var LAD = { y0: -4, dy: 3.2 };
  var CAMS = {
    hero:     { world: 0, ang: -0.8, dist: 8.9, h: 0.75, ta: [0.3, 1.45, 0.3], sh: [0, -0.1], msh: [0, -0.1], alert: 0, fog: 0 },
    float:    { world: 1, ang: 0, dist: 6.2, h: 0.25, ta: [0, 0, 0], sh: [0.08, 0], msh: [0, 0], alert: 0, fog: 0 },
    findings: { world: 2, ang: 0.118, dist: 42.3, h: 8, ta: [-7, -8, -24], sh: [0.26, 0.04], msh: [0, 0.1], alert: 0, fog: 0, murk: 0.35 },
    ladder:   { world: 2, ang: 0, dist: 6.2, h: 0.45, ta: [0, LAD.y0, 0], sh: [0.04, 0], msh: [0, 0.2], alert: 0, fog: 0 },
    explore:  { world: 2, ang: 0.46, dist: 26.8, h: -9, ta: [-6, -8, -20], sh: [-0.3, 0], msh: [0, 0.15], alert: 0, fog: 0, murk: 0.7 },
    checks:   { world: 2, ang: 0, dist: 11, h: 0.3, ta: [14.6, -8.8, 0], sh: [0.13, 0], msh: [0, 0.2], alert: 0, fog: 0 },
    boot:     { world: 2, ang: 0, dist: 7.6, h: 0.3, ta: [28, -12, 0], sh: [-0.2, 0], msh: [0, 0.22], alert: 0, fog: 0 },
    gallery:  { world: 2, ang: -0.4, dist: 22, h: -3, ta: [40, -8, -28], sh: [0, 0.2], msh: [0, 0.3], alert: 0, fog: 0, murk: 0.8 },
    limits:   { world: 2, ang: 0, dist: 8.4, h: 0.3, ta: [55.2, -7.4, 0], sh: [0.15, 0], msh: [0, 0.2], alert: 0, fog: 0 },
    end:      { world: 3, ang: 0, dist: 5.6, h: 0.45, ta: [0, 0.95, 0], sh: [0, -0.06], msh: [0, 0], alert: 0, fog: 0 }
  };
  var anchors = [];
  function focalOf() { return 1.6 * clamp(vw / vh, 0.45, 1); }
  // what each board world shows, in world units; foot = pixels kept free under it for captions
  var FIT = { checks: { w: 7.1, h: 4.75, c: [14.6, -8.8] }, boot: { w: 4.7, h: 2.95, c: [28, -12] }, limits: { w: 4.6, h: 1.4, c: [56, -7.2], foot: 190 } };
  // move the camera so the boards fill the space the panel leaves free, whatever the window size
  function fitBoards() {
    if (vw < 1000) return;   // the HTML tables take over there (style.css)
    Object.keys(FIT).forEach(function (k) {
      var f = FIT[k], c = CAMS[k], p = $('#' + k + ' .panel'), right = k === 'boot', foot = f.foot || 0;
      var x0 = right ? 24 : p.offsetLeft + p.offsetWidth + 28, x1 = right ? p.offsetLeft - 28 : vw - 24, y0 = 64, y1 = vh - 20;
      var px = Math.min((x1 - x0) / f.w, (y1 - y0 - foot) / f.h), mid = (y0 + y1 - foot) / 2;
      c.dist = focalOf() * vh / px + 0.3;   // 0.3: the text sits on the front face, nearer than the centre
      c.ta = [f.c[0], f.c[1], 0]; c.sh = [((x0 + x1) / 2 - vw / 2) / vh, (vh / 2 - mid) / vh];
    });
  }
  function measure() {
    vh = innerHeight; vw = innerWidth; fitBoards();
    anchors = [];
    $$('[data-cam]').forEach(function (el) {
      var top = el.getBoundingClientRect().top + scrollY, c = CAMS[el.dataset.cam];
      if (el.hasAttribute('data-hold')) {
        anchors.push({ y: top, cam: c, name: el.dataset.cam });
        anchors.push({ y: top + el.offsetHeight - vh, cam: c, name: el.dataset.cam });
      } else anchors.push({ y: Math.max(0, top + el.offsetHeight / 2 - vh / 2), cam: c, name: el.dataset.cam });
    });
    anchors.sort(function (a, b) { return a.y - b.y; });
    if (scene) scene.size();
  }
  function camAt(y) {
    var i = 0;
    while (i < anchors.length - 1 && anchors[i + 1].y <= y) i++;
    var a = anchors[i], b = anchors[Math.min(i + 1, anchors.length - 1)];
    var raw = b.y > a.y ? clamp((y - a.y) / (b.y - a.y), 0, 1) : 0, t = ease(raw);
    var w = {}; w[a.name] = (w[a.name] || 0) + 1 - t; w[b.name] = (w[b.name] || 0) + t;
    var narrow = vw < 760, A = a.cam, B = b.cam, sa = narrow ? A.msh : A.sh, sb = narrow ? B.msh : B.sh;
    if (A.world !== B.world) {
      // different worlds: cut at the midpoint, under the strongest blur, and push the camera back a little
      var C = raw < 0.5 ? A : B, sc = narrow ? C.msh : C.sh, bt = Math.pow(Math.sin(Math.PI * raw), 3);
      return { world: C.world, ang: C.ang, dist: C.dist * (1 + 0.3 * bt), h: C.h, ta: C.ta.slice(), sh: sc.slice(), alert: C.alert, fog: C.fog, murk: C.murk || 1, w: w, between: bt };
    }
    return { world: A.world,
      ang: lerp(A.ang, B.ang, t), dist: lerp(A.dist, B.dist, t), h: lerp(A.h, B.h, t),
      ta: [lerp(A.ta[0], B.ta[0], t), lerp(A.ta[1], B.ta[1], t), lerp(A.ta[2], B.ta[2], t)],
      sh: [lerp(sa[0], sb[0], t), lerp(sa[1], sb[1], t)],
      alert: lerp(A.alert, B.alert, t), fog: lerp(A.fog, B.fog, t), murk: lerp(A.murk || 1, B.murk || 1, t), w: w,
      // 1 halfway between two different sections: the screen blurs out and back in
      between: 0   // same world (the water sections): no blur, the text must stay readable while scrolling
    };
  }

  // ---------- smooth scroll (wheel only; touch and keyboard stay native) ----------
  var sm = { on: !reduce && fine, cur: scrollY, tgt: scrollY };
  var maxScroll = function () { return document.documentElement.scrollHeight - innerHeight; };
  if (sm.on) {
    addEventListener('wheel', function (e) {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      var d = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? innerHeight : 1);
      sm.tgt = clamp(sm.tgt + d, 0, maxScroll());
    }, { passive: false });
    addEventListener('scroll', function () {
      if (Math.abs(scrollY - sm.cur) > 2) { sm.cur = sm.tgt = scrollY; }   // keyboard, scrollbar, find-in-page
    }, { passive: true });
  }
  function goTo(el) {
    var y = el.id === 'top' ? 0 : el.getBoundingClientRect().top + scrollY;
    if (el.classList.contains('sec')) y += Math.max(0, el.offsetHeight / 2 - vh / 2);
    y = clamp(y, 0, maxScroll());
    if (sm.on) sm.tgt = y; else scrollTo({ top: y, behavior: reduce ? 'auto' : 'smooth' });
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[href^="#"]');
    if (!a) return;
    var el = a.getAttribute('href') === '#top' ? $('#top') : $(a.getAttribute('href'));
    if (!el) return;
    e.preventDefault(); goTo(el);
    history.replaceState(null, '', a.getAttribute('href'));
  });

  // ---------- text effects ----------
  var GLYPHS = '!<>-_\\/[]{}=+*^?#01ABCDEFXZ';
  function scramble(el, text, dur) {
    if (reduce) { el.textContent = text; return; }
    var t0 = performance.now(); dur = dur || 800;
    cancelAnimationFrame(el._scr);
    (function step(now) {
      var k = clamp((now - t0) / dur, 0, 1), out = '';
      for (var i = 0; i < text.length; i++) {
        var c = text[i];
        out += (c === ' ' || c === '\n' || i < k * text.length) ? c : GLYPHS[(Math.random() * GLYPHS.length) | 0];
      }
      el.textContent = out;
      if (k < 1) el._scr = requestAnimationFrame(step);
    })(t0);
  }
  function split(el) {
    var i = 0;
    Array.prototype.slice.call(el.childNodes).forEach(function (n) {
      if (n.nodeType !== 3) return;
      var frag = document.createDocumentFragment();
      n.nodeValue.split(/(\s+)/).forEach(function (part) {
        if (!part) return;
        if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(' ')); return; }
        var o = document.createElement('span'), w = document.createElement('span');
        o.className = 'w-o'; w.className = 'w-i'; w.style.setProperty('--i', i++); w.textContent = part;
        o.appendChild(w); frag.appendChild(o);
      });
      el.replaceChild(frag, n);
    });
    el.setAttribute('aria-label', el.textContent.replace(/\s+/g, ' ').trim());
  }
  function countUp(el) {
    var n = +el.dataset.count, suf = el.dataset.suffix || '', t0 = performance.now();
    if (reduce) return;
    (function step(now) {
      var k = clamp((now - t0) / 1400, 0, 1), v = Math.round(n * (1 - Math.pow(2, -10 * k)));
      el.textContent = (k >= 1 ? n : v) + suf;
      if (k < 1) requestAnimationFrame(step);
    })(t0);
  }
  function reveal(el) {
    if (el.classList.contains('in')) return;
    el.classList.add('in');
    if (el.hasAttribute('data-scramble')) scramble(el, el.dataset.text);
    if (el.hasAttribute('data-count')) countUp(el);
  }
  $$('[data-split]').forEach(split);
  $$('[data-scramble]').forEach(function (el) { el.dataset.text = el.textContent; });
  var io = new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { reveal(e.target); io.unobserve(e.target); } });
  }, { rootMargin: '0px 0px -12% 0px', threshold: 0.15 });
  var revealables = $$('[data-split],[data-reveal],[data-scramble],[data-count]');

  // ---------- ladder ----------
  var rungsEl = $('#rungs');
  rungsEl.innerHTML = RUNGS.map(function (r, i) {
    return '<div class="rung" aria-hidden="true"><div class="num">0' + (i + 1) + '</div><div class="nm">' + r.name + '</div><div class="what">' + r.what + '</div><div class="st">' + r.stat + '</div></div>';
  }).join('');
  var rungs = $$('.rung', rungsEl), ticks = $$('.ticks li'), tickFill = $('#tick-fill'), ladder = $('#ladder');
  // the rung list is also readable without the animation
  rungsEl.insertAdjacentHTML('beforeend', '<ol class="sr" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">' +
    RUNGS.map(function (r, i) { return '<li>0' + (i + 1) + ' ' + r.name + ': ' + r.what + ' ' + r.stat + '</li>'; }).join('') + '</ol>');
  var activeRung = -1;
  function setRung(i) {
    if (i === activeRung) return;
    activeRung = i;
    rungs.forEach(function (r, k) { r.classList.toggle('on', k === i); r.classList.toggle('past', k < i); });
    ticks.forEach(function (t, k) { t.classList.toggle('on', k <= i); });
    scramble($('.num', rungs[i]), '0' + (i + 1), 500);
  }
  setRung(0);

  // ---------- explore (funnel) ----------
  var st = { model: 'qwen25c-14b', label: 'build-compatible', ex: 0 };
  function chip(text, pressed, cls, on) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'chip ' + (cls || ''); b.textContent = text;
    b.setAttribute('aria-pressed', pressed); b.addEventListener('click', on);
    return b;
  }
  function drawFunnel() {
    var models = $('#models'), labels = $('#labels');
    models.replaceChildren.apply(models, Object.keys(MN).map(function (m) { return chip(MN[m], st.model === m, '', function () { st.model = m; drawFunnel(); }); }));
    labels.replaceChildren.apply(labels, ['build-breaking', 'build-compatible'].map(function (l) {
      return chip(l, st.label === l, l === 'build-compatible' ? 'warm' : 'ice', function () { st.label = l; drawFunnel(); });
    }));
    var v = F[st.model][st.label], warm = st.label === 'build-compatible', bars = $('#bars');
    if (!bars.children.length) bars.innerHTML = ROWS.map(function (n, i) {
      return '<div class="bar' + (i === 6 ? ' last' : '') + '"><div class="bn">' + n + '</div><div class="bt"><div class="bf" style="width:0"></div></div><div class="bv"></div></div>';
    }).join('');
    $$('.bar', bars).forEach(function (row, i) {
      var f = $('.bf', row);
      f.style.width = (100 * v[i] / v[0]).toFixed(1) + '%';
      f.style.background = i === 6 ? (warm ? '#ffb46b' : '#bfe3ff') : (warm ? 'linear-gradient(90deg,rgba(255,180,107,.75),rgba(255,180,107,.3))' : 'linear-gradient(90deg,rgba(191,227,255,.8),rgba(191,227,255,.3))');
      $('.bv', row).textContent = v[i];
    });
    $('#note').textContent = MN[st.model] + ': ' + v[2] + ' compile, ' + v[6] + ' are correct, so ' + (v[2] - v[6]) + ' compile but are wrong. ' +
      (warm ? 'The migration check here is the Coccinelle rule for that change.' : 'The migration check here is the identifier check; compiling already does most of the work.');
  }
  drawFunnel();

  // ---------- gallery ----------
  function line(t) {
    var d = document.createElement('div'), k = t.charAt(0);
    d.className = k === '+' ? 'a' : k === '-' ? 'd' : 'c';
    d.textContent = t.replace(/\t/g, '    ') || ' ';
    return d;
  }
  function drawEx() {
    var e = EX[st.ex], tabs = $('#tabs');
    tabs.replaceChildren.apply(tabs, EX.map(function (x, i) { return chip(x.kind, st.ex === i, '', function () { st.ex = i; drawEx(); }); }));
    $('#ex-subj').textContent = e.subject;
    $('#ex-meta').textContent = e.file + ' · ' + e.model;
    $('#ex-why').textContent = e.reason;
    $('#ex-m').replaceChildren.apply($('#ex-m'), e.m.map(line));
    $('#ex-r').replaceChildren.apply($('#ex-r'), e.r.map(line));
    ['#ex-subj', '#ex-why', '.diffs'].forEach(function (s) { var el = $(s); el.classList.remove('swap'); void el.offsetWidth; el.classList.add('swap'); });
  }
  drawEx();

  // ---------- tilt cards ----------
  if (fine && !reduce) $$('.tilt').forEach(function (el) {
    el.addEventListener('pointermove', function (e) {
      var r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      el.style.setProperty('--ry', ((x - 0.5) * 14).toFixed(2) + 'deg');
      el.style.setProperty('--rx', ((0.5 - y) * 12).toFixed(2) + 'deg');
      el.style.setProperty('--gx', (x * 100).toFixed(1) + '%');
      el.style.setProperty('--gy', (y * 100).toFixed(1) + '%');
      el.style.setProperty('--go', '1');
    });
    el.addEventListener('pointerleave', function () { el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); el.style.setProperty('--go', '0'); });
  });

  // ---------- callouts: mono labels with leader lines pinned to 3D points ----------
  var R = 1.6, svgNS = 'http://www.w3.org/2000/svg', leaders = $('#leaders'), coRoot = $('#callouts');
  var CALLOUTS = [
    { sec: 'end', p: [-0.3, 1.1, 0.1], dx: -260, dy: 70, text: 'Specimen_01\nSpheniscidae · chick' }
  ];
  // five igloo blocks carry the headline counts, joined like a constellation
  var STARS = [{ n: '63', l: 'tasks' }, { n: '252', l: 'attempts' }, { n: '137', l: 'compile' }, { n: '35', l: 'wrong' }, { n: '6', l: 'checks' }];
  var starLine = document.createElementNS(svgNS, 'polyline'); // the line joining the hero numbers
  starLine.setAttribute('fill', 'none'); starLine.setAttribute('stroke', 'rgba(255,255,255,.85)'); starLine.setAttribute('stroke-width', '1');
  leaders.appendChild(starLine);
  STARS.forEach(function (s) {
    s.g = document.createElementNS(svgNS, 'path'); s.g.setAttribute('stroke', '#fff'); s.g.setAttribute('stroke-width', '1.2');
    leaders.appendChild(s.g);
    s.el = document.createElement('div'); s.el.className = 'cn';
    s.el.innerHTML = '<b>' + s.n + '</b><span>' + s.l + '</span>';
    coRoot.appendChild(s.el);
  });
  function drawStars(cam, ro, B, focal) {
    var w = cam.world === 0 ? (cam.w.hero || 0) : 0, show = vw >= 760 && !reduce && ready && w > 0.35 && scene;
    var op = show ? clamp((w - 0.35) / 0.4, 0, 1) * (1 - blur) : 0, pts = [], A = show ? scene.anchors() : [];
    STARS.forEach(function (s, i) {
      var P = A[i], sc = P ? project([P.x, P.y, P.z], ro, B, focal, cam.sh) : null;
      s.el.style.opacity = sc ? op : 0; s.g.style.opacity = sc ? op : 0;
      if (!sc) return;
      pts.push(sc[0].toFixed(1) + ',' + sc[1].toFixed(1));
      s.g.setAttribute('d', 'M' + (sc[0] - 5) + ' ' + sc[1] + 'h10M' + sc[0] + ' ' + (sc[1] - 5) + 'v10');
      s.el.style.transform = 'translate3d(' + (sc[0] - 14) + 'px,' + (sc[1] - 30) + 'px,0)';
    });
    starLine.setAttribute('points', pts.join(' '));
    starLine.style.opacity = op * 0.75;
  }
  CALLOUTS.forEach(function (c) {
    c.el = document.createElement('div'); c.el.className = 'co'; coRoot.appendChild(c.el);
    c.ln = document.createElementNS(svgNS, 'polyline'); c.ln.setAttribute('fill', 'none'); c.ln.setAttribute('stroke', 'rgba(255,255,255,.85)'); c.ln.setAttribute('stroke-width', '1');
    c.dot = document.createElementNS(svgNS, 'circle'); c.dot.setAttribute('r', '3'); c.dot.setAttribute('fill', 'none'); c.dot.setAttribute('stroke', '#eef6fc');
    leaders.appendChild(c.ln); leaders.appendChild(c.dot);
    c.shown = false; c.cur = '';
  });
  function basis(ro, ta) {
    var f = [ta[0] - ro[0], ta[1] - ro[1], ta[2] - ro[2]], l = Math.hypot(f[0], f[1], f[2]);
    f = [f[0] / l, f[1] / l, f[2] / l];
    var r = [-f[2], 0, f[0]], lr = Math.hypot(r[0], r[2]); r = [r[0] / lr, 0, r[2] / lr];
    var u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    return { f: f, r: r, u: u };
  }
  function project(P, ro, B, focal, sh) {
    var d = [P[0] - ro[0], P[1] - ro[1], P[2] - ro[2]];
    var z = d[0] * B.f[0] + d[1] * B.f[1] + d[2] * B.f[2];
    if (z < 0.2) return null;
    var ux = (d[0] * B.r[0] + d[1] * B.r[1] + d[2] * B.r[2]) / z * focal + sh[0];
    var uy = (d[0] * B.u[0] + d[1] * B.u[1] + d[2] * B.u[2]) / z * focal + sh[1];
    return [vw / 2 + ux * vh, vh / 2 - uy * vh];
  }
  // ---------- floating ice: one block per headline result, rising as you scroll ----------
  var CHUNKS = [
    { g: '97%', tl: 'Result_01\nBuild-breaking', k: 'Correct', v: '97%\n70 / 72', br: 'Interval 92–100%\nOld code stops compiling' },
    { g: '49%', tl: 'Result_02\nBuild-compatible', k: 'Correct', v: '49%\n32 / 65', br: 'Interval 31–66%\nOld code still compiles' },
    { g: '35', tl: 'Result_03\nCompile, but wrong', k: 'Wrong', v: '35\nof 137', br: '4 local models · 63 tasks\nVerdicts judged by Claude' }
  ];
  var BXL = [0.62, 0.95, 0.42];
  var STAR_L = [[-1.25, 0.55, 0.35], [-1.05, 0.12, -0.25], [-0.9, -0.62, 0.5], [1.3, 0.85, 0.2], [1.15, 0.15, 0.45], [1.42, -0.42, -0.1], [0.95, -1.18, 0.35],
    [-0.62, 0.95, 0.42], [0.62, 0.95, 0.42], [0.62, -0.95, 0.42], [-0.62, -0.95, 0.42], [0.62, 0.3, 0.42], [-0.62, -0.2, 0.42]];
  var EDGES = [[0, 1], [1, 2], [0, 7], [1, 12], [3, 4], [4, 5], [5, 6], [3, 8], [4, 11], [6, 9], [2, 10]];
  var hud = ['tl', 'tr', 'br'].map(function (c) { var el = document.createElement('div'); el.className = 'co hud ' + c; coRoot.appendChild(el); return el; });
  function svgPath(w) { var e = document.createElementNS(svgNS, 'path'); e.setAttribute('fill', 'none'); e.setAttribute('stroke', 'rgba(22,32,43,.7)'); e.setAttribute('stroke-width', w); leaders.appendChild(e); return e; }
  var hudLines = svgPath('1'), hudWeb = svgPath('0.8'), hudPlus = svgPath('1.2');
  var chunk = { c: [0, -9, 0], mt: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), gi: 0, ax: null }, chunkI = -1, floatEl = $('#float'), floatN = $('#float-n');
  function rotAxes(yaw, pitch, roll) {   // columns of Ry(yaw) Rx(pitch) Rz(roll): the block's axes in world space
    var cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp2 = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
    function app(v) { var x = v[0], y = v[1] * cp - v[2] * sp2, z = v[1] * sp2 + v[2] * cp; return [x * cy + z * sy, y, -x * sy + z * cy]; }
    return [app([cr, sr, 0]), app([-sr, cr, 0]), app([0, 0, 1])];
  }
  function chunkPoint(l) { var a = chunk.ax, c = chunk.c; return [c[0] + a[0][0] * l[0] + a[1][0] * l[1] + a[2][0] * l[2], c[1] + a[0][1] * l[0] + a[1][1] * l[1] + a[2][1] * l[2], c[2] + a[0][2] * l[0] + a[1][2] * l[1] + a[2][2] * l[2]]; }
  function updateChunk(t) {
    var fr = floatEl.getBoundingClientRect(), fp = clamp(-fr.top / Math.max(1, fr.height - vh), 0, 1), f3 = fp * 3;
    var i = clamp(Math.round(f3 - 0.5), 0, 2), off = f3 - (i + 0.5);
    var ax = rotAxes(0.35 * Math.sin(t * 0.25) + off * 1.8, 0.28 + off * 1.3, -0.3 + off * 0.9 + 0.05 * Math.sin(t * 0.3));   // turns as it comes up
    chunk.ax = ax; chunk.gi = i; chunk.off = off;
    chunk.c = [0, off * 6 + 0.06 * Math.sin(t * 0.9), 0];
    // world -> block matrix, column-major: its rows are the block's axes
    chunk.mt.set([ax[0][0], ax[1][0], ax[2][0], ax[0][1], ax[1][1], ax[2][1], ax[0][2], ax[1][2], ax[2][2]]);
    if (i !== chunkI) {
      chunkI = i; var C = CHUNKS[i];
      scramble(hud[0], C.tl.toUpperCase(), 600);
      hud[1].innerHTML = '<span class="k">' + C.k.toUpperCase() + '</span><span class="v">' + C.v.replace('\n', '<br>') + '</span>';
      scramble(hud[2], C.br.toUpperCase(), 700);
      scramble(floatN, '0' + (i + 1), 500);
    }
  }
  function drawChunk(cam, ro, B, focal) {
    var w = cam.world === 1 ? (cam.w.float || 0) : 0, show = vw >= 760 && !reduce && ready && w > 0.5 && chunk.ax;
    var op = show ? clamp(1 - (Math.abs(chunk.off) - 0.12) / 0.16, 0, 1) * (1 - blur) * clamp((w - 0.5) / 0.3, 0, 1) : 0;
    hud.forEach(function (h) { h.style.opacity = op; });
    [hudLines, hudWeb, hudPlus].forEach(function (e) { e.style.opacity = op; });
    if (op <= 0) return;
    var S2 = STAR_L.map(function (l) { return project(chunkPoint(l), ro, B, focal, cam.sh); });
    if (S2.some(function (s) { return !s; })) return;
    var web = '', plus = '';
    EDGES.forEach(function (e) { var a = S2[e[0]], b = S2[e[1]]; web += 'M' + a[0].toFixed(1) + ' ' + a[1].toFixed(1) + 'L' + b[0].toFixed(1) + ' ' + b[1].toFixed(1); });
    for (var k = 0; k < 7; k++) { var s = S2[k]; plus += 'M' + (s[0] - 5) + ' ' + s[1] + 'h10M' + s[0] + ' ' + (s[1] - 5) + 'v10'; }
    hudWeb.setAttribute('d', web); hudPlus.setAttribute('d', plus);
    // top-left title with an underline that runs into a leader to the block's corner
    var c0 = S2[7], tl = hud[0], tw = tl.offsetWidth, th = tl.offsetHeight;
    var lx = clamp(c0[0] - tw - 140, 24, vw - tw - 24), ly = clamp(c0[1] - th - 110, 90, vh - th - 24);
    tl.style.transform = 'translate3d(' + lx + 'px,' + ly + 'px,0)';
    var uy = ly + th + 4, d = 'M' + lx + ' ' + uy + 'H' + (lx + tw + 50) + 'L' + c0[0].toFixed(1) + ' ' + c0[1].toFixed(1);
    // the number pair beside the top-right corner
    var c1 = S2[8], tr = hud[1];
    tr.style.transform = 'translate3d(' + clamp(c1[0] + 34, 24, vw - tr.offsetWidth - 24) + 'px,' + (c1[1] - 6) + 'px,0)';
    // bottom-right note with its own underline
    var c2 = S2[11], br = hud[2], bw = br.offsetWidth, bh = br.offsetHeight;
    var c3 = S2[9], bx = clamp(c2[0] + 40, 24, vw - bw - 24), by = clamp((c2[1] + c3[1]) / 2, 90, vh - bh - 30);
    br.style.transform = 'translate3d(' + bx + 'px,' + by + 'px,0)';
    d += 'M' + (bx - 30) + ' ' + (by + bh + 4) + 'H' + (bx + bw);
    hudLines.setAttribute('d', d);
  }

  var LIM = [[54.4, -7.2], [56, -7.2], [57.6, -7.2]];
  var caps = $$('#limits .negs .card p').map(function (p) { var el = document.createElement('div'); el.className = 'co cap'; el.innerHTML = p.innerHTML; coRoot.appendChild(el); return el; });
  function drawCaps(cam, ro, B, focal) {
    var w = cam.world === 2 ? (cam.w.limits || 0) : 0, op = vw >= 1000 && ready && w > 0.5 ? clamp((w - 0.5) / 0.3, 0, 1) * (1 - blur) : 0;
    var gap = op > 0 ? (LIM[1][0] - LIM[0][0]) * focal * vh / cam.dist : 0;   // one caption per board: never wider than the board spacing
    caps.forEach(function (el, i) {
      el.style.opacity = op;
      if (op <= 0) return;
      el.style.width = Math.round(gap - 30) + 'px';
      var s = project([LIM[i][0], LIM[i][1] - 0.76, 0], ro, B, focal, cam.sh);
      if (s) el.style.transform = 'translate3d(' + (s[0] - el.offsetWidth / 2) + 'px,' + (s[1] + 8) + 'px,0)';
    });
  }

  function drawCallouts(cam, ro, ta, focal, ang, hi) {
    var B = basis(ro, ta), show = vw >= 760 && !reduce && ready;
    drawStars(cam, ro, B, focal);
    drawChunk(cam, ro, B, focal);
    drawCaps(cam, ro, B, focal);
    CALLOUTS.forEach(function (c) {
      var w = cam.w[c.sec] || 0, P = c.sec === 'end' ? [c.p[0], c.p[1] + penY - 0.62, c.p[2]] : c.p, text = c.text;
      var s = show && w > 0.35 ? project(P, ro, B, focal, cam.sh) : null;
      var vis = s && s[0] > 20 && s[0] < vw - 20 && s[1] > 70 && s[1] < vh - 20;
      var op = vis ? clamp((w - 0.35) / 0.4, 0, 1) * (1 - blur) : 0;
      if (op > 0.05 && (!c.shown || text !== c.cur)) { c.cur = text; scramble(c.el, text.toUpperCase(), 650); }
      c.shown = op > 0.05;
      c.el.style.opacity = op; c.ln.style.opacity = op; c.dot.style.opacity = op;
      if (!vis) return;
      var lx = clamp(s[0] + c.dx, 12, vw - 290), ly = s[1] + c.dy;
      c.el.style.transform = 'translate3d(' + lx + 'px,' + (ly - c.el.offsetHeight - 4) + 'px,0)';
      c.dot.setAttribute('cx', s[0]); c.dot.setAttribute('cy', s[1]);
      var ex = c.dx >= 0 ? lx : lx + c.el.offsetWidth;
      c.ln.setAttribute('points', s[0] + ',' + s[1] + ' ' + (s[0] + (ex - s[0]) * 0.35) + ',' + ly + ' ' + (c.dx >= 0 ? ex + c.el.offsetWidth : lx) + ',' + ly);
    });
  }

  // ---------- links carousel at the end ----------
  var LINKS = [{ k: 'GitHub', href: 'https://github.com/wasifhaq434701-png/complies-not-correct', sub: 'Code, tasks, rules, verdicts' }, { k: 'Findings', href: '#float', sub: 'The numbers' }, { k: 'Back to top', href: '#top', sub: 'Start again' }];
  var car = 0, spinV = 0, track = $('#car-track');
  track.innerHTML = LINKS.map(function (l, i) { return '<a class="car-item" href="' + l.href + '"' + (l.href[0] === '#' ? '' : ' target="_blank" rel="noopener"') + ' data-i="' + i + '">' + l.k + '</a>'; }).join('');
  var carItems = $$('.car-item', track);
  function drawCar() {
    carItems.forEach(function (el, i) {
      var o = ((i - car) % LINKS.length + LINKS.length + 1) % LINKS.length - 1;   // -1 left, 0 centre, 1 right
      el.style.transform = 'translate(-50%,0) translateX(' + (o * 190) + 'px)';
      el.classList.toggle('on', o === 0); el.tabIndex = o === 0 ? 0 : -1;
    });
    $('#car-sub').textContent = LINKS[car].sub;
  }
  function carStep(d) { car = (car + d + LINKS.length) % LINKS.length; spinV += d * 4.5; drawCar(); }
  $('#car-prev').addEventListener('click', function () { carStep(-1); });
  $('#car-next').addEventListener('click', function () { carStep(1); });
  drawCar();

  // ---------- ice boards in the glacier water: text drawn here, frozen in the scene ----------
  var UF = 'Unbounded, sans-serif', MF = '"JetBrains Mono", monospace';
  function fit(ctx, text, font, size, maxW) { ctx.font = font.replace('#', size); var w = ctx.measureText(text).width; if (w > maxW) { size *= maxW / w; ctx.font = font.replace('#', size); } return size; }
  function boardSpecs() {
    var list = [];
    RUNGS.forEach(function (r, i) {
      list.push({ id: 'rung' + i, mesh: 'board_0', pos: [0, LAD.y0 - i * LAD.dy, 0], scale: [1, 1, 1.8], draw: function (c, w, h) {
        c.fillStyle = '#fff'; c.textBaseline = 'alphabetic';
        fit(c, '0' + (i + 1) + ' — ' + r.name.toUpperCase(), '600 #px ' + MF, h * 0.11, w); c.textAlign = 'left'; c.fillText('0' + (i + 1) + ' — ' + r.name.toUpperCase(), 0, h * 0.14);
        c.textAlign = 'center'; fit(c, r.n, '800 #px ' + UF, h * 0.5, w * 0.9); c.fillText(r.n, w / 2, h * 0.7);
        fit(c, r.ns.toUpperCase(), '500 #px ' + MF, h * 0.1, w); c.fillText(r.ns.toUpperCase(), w / 2, h * 0.96);
      } });
    });
    var rows = $$('#checks table tr').map(function (tr) { return $$('th,td', tr).map(function (td) { return { t: td.childNodes[0].textContent.trim(), s: td.querySelector('small') ? td.querySelector('small').textContent : '', w: td.classList.contains('w') && td.classList.contains('b'), ice: td.classList.contains('ice') }; }); });
    rows.forEach(function (row, r) {
      list.push({ id: 'chk' + r, mesh: 'board_1', pos: [14.6, -6.9 - r * 0.95, 0], scale: [2.35, r ? 1.3 : 1.1, 1.6], area: [0.84, 0.8], draw: function (c, w, h) {
        var cx = [0.49, 0.64, 0.79, 0.94];
        c.textBaseline = 'middle'; c.textAlign = 'left'; c.fillStyle = '#fff';
        if (!r) { fit(c, 'CHECK', '600 #px ' + MF, h * 0.32, w); c.fillText('CHECK', 0, h / 2); }
        else {
          // one label size for every row; a long note wraps after its first part instead of shrinking
          var ls = Math.min.apply(null, rows.slice(1).map(function (q) { return fit(c, q[0].t, '700 #px ' + UF, h * 0.36, w * 0.39); }));
          var m = row[0].s.match(/^(.{20,}?,) (.{12,})$/), notes = m ? [m[1], m[2]] : [row[0].s];
          c.font = '700 ' + ls + 'px ' + UF; c.fillText(row[0].t, 0, h * (m ? 0.22 : 0.32));
          c.globalAlpha = 0.85; c.font = '500 ' + h * 0.23 + 'px ' + MF;
          notes.forEach(function (n, k) { c.fillText(n, 0, h * (m ? 0.58 + k * 0.28 : 0.74)); });
          c.globalAlpha = 1;
        }
        c.textAlign = 'center';
        row.slice(1).forEach(function (cell, k) {
          c.fillStyle = cell.w ? '#ffb46b' : cell.ice ? '#bfe9ff' : '#fff';
          if (!r) { var parts = cell.t.toUpperCase().split(', '); fit(c, parts[0], '600 #px ' + MF, h * 0.3, w * 0.12); c.fillText(parts[0], w * cx[k], h * 0.3); fit(c, parts[1] || '', '600 #px ' + MF, h * 0.3, w * 0.12); c.fillText(parts[1] || '', w * cx[k], h * 0.7); }
          else { fit(c, cell.t, '800 #px ' + UF, h * 0.62, w * 0.13); c.fillText(cell.t, w * cx[k], h * 0.54); }
        });
      } });
    });
    // all seven boot rows are wrong patches (the board title says so), so the board drops the repeated 'wrong · '
    var boot = $$('#boot table tbody tr').map(function (tr) { return $$('td', tr).map(function (td) { return { t: td.textContent.replace(/^wrong · /, ''), w: td.classList.contains('w') }; }); });
    list.push({ id: 'boot', mesh: 'board_2', pos: [28, -12, 0], scale: [1.78, 1.45, 1.5], area: [0.83, 0.8], draw: function (c, w, h) {
      var cx = [0, 0.255, 0.475, 0.91], cw = [0.24, 0.21, 0.33, 0.18], rh = h / (boot.length + 2), title = 'QEMU + KASAN · ' + boot.length + ' WRONG PATCHES';
      c.textBaseline = 'middle'; c.fillStyle = '#fff';
      c.textAlign = 'left'; fit(c, title, '600 #px ' + MF, rh * 0.5, w); c.fillText(title, 0, rh * 0.5);
      ['DRIVER', 'MODEL', 'WHAT IS WRONG', 'BOOTS'].forEach(function (t, k) { c.globalAlpha = 0.7; c.font = '600 ' + rh * 0.36 + 'px ' + MF; c.textAlign = k === 3 ? 'center' : 'left'; c.fillText(t, w * cx[k], rh * 1.5); });
      c.globalAlpha = 1;
      // one size per column: the size at which its longest entry fits
      var sz = cw.map(function (m, k) { return Math.min.apply(null, boot.map(function (row) { return fit(c, row[k].t, k === 3 ? '800 #px ' + UF : '500 #px ' + MF, rh * 0.5, w * m); })); });
      sz[0] = sz[1] = sz[2] = Math.min(sz[0], sz[1], sz[2]);
      boot.forEach(function (row, r) {
        row.forEach(function (cell, k) {
          c.fillStyle = cell.w ? '#ffb46b' : '#fff'; c.textAlign = k === 3 ? 'center' : 'left';
          c.font = (k === 3 ? '800 ' + sz[k] + 'px ' + UF : '500 ' + sz[k] + 'px ' + MF);
          c.fillText(cell.t, w * cx[k], rh * (2.5 + r));
        });
      });
    } });
    [['16/63', 'NO EDIT'], ['1', 'BAD FIX'], ['3', 'WRONG RUNS']].forEach(function (b, i) {
      list.push({ id: 'lim' + i, mesh: 'board_3', pos: [LIM[i][0], LIM[i][1], 0], scale: [1, 1, 1.3], draw: function (c, w, h) {
        c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle';
        fit(c, b[0], '800 #px ' + UF, h * 0.48, w * 0.95); c.fillText(b[0], w / 2, h * 0.45);
        fit(c, b[1], '600 #px ' + MF, h * 0.16, w * 0.88); c.fillText(b[1], w / 2, h * 0.85);
      } });
    });
    return list;
  }

  // ---------- frame loop ----------
  var cv = $('#gl'), scene = null, ready = false, t0 = performance.now(), buildT0 = 0, sceneT0 = 0;
  var ptr = [0, 0], sp = [0, 0], S = null, panels = $$('.panel');
  var perf = { acc: 0, n: 0, last: 0 }, lastY = scrollY, blur = 0, spin = 0, penY = 0.62, stageT0 = 0;
  var hoverOK = false, lastInput = 0, lastDraw = 0;
  // any input keeps the full frame rate; after a quiet spell the ambient motion drops to 30 fps
  ['wheel', 'scroll', 'keydown', 'touchstart', 'pointerdown'].forEach(function (n) { addEventListener(n, function () { lastInput = performance.now(); }, { passive: true }); });
  addEventListener('pointermove', function (e) {
    lastInput = performance.now();
    ptr[0] = e.clientX / vw * 2 - 1; ptr[1] = e.clientY / vh * 2 - 1;
    hoverOK = fine && !reduce && !e.target.closest('.panel,header,button,a,nav,.ladder-ui,.end-tl,.refs,.hero-tl,.hero-tr,.hero-br,.float-head');
  }, { passive: true });
  addEventListener('pointerleave', function () { hoverOK = false; });

  function frame(now) {
    requestAnimationFrame(frame);
    // 60 fps is as smooth as a scroll site needs and halves the GPU work on 120 Hz screens; 30 fps once nothing moves
    // (the end world keeps 60: its penguin vortex is fast motion)
    var idle = ready && now - buildT0 > 4000 && now - lastInput > 2500 && !(sm.on && Math.abs(sm.tgt - sm.cur) > 0.3) && blur < 0.01 && !(S && S.world === 3);
    if (now - lastDraw < (idle ? 1000 / 30 : 1000 / 60) - 3) return;
    lastDraw = now;
    var dt = Math.min(0.05, perf.last ? (now - perf.last) / 1000 : 0.016);
    if (perf.last && ready && now - buildT0 > 3000 && !idle && !perf.idle) {
      perf.acc += now - perf.last; perf.n++;
      if (perf.acc > 1000) {
        // compare with the best interval seen, so a 30 fps or throttled display does not count as a slow GPU
        var avg = perf.acc / perf.n;
        perf.base = Math.max(6, Math.min(perf.base || avg, avg));
        if (scene) { if (avg > perf.base * 1.25 || avg > 40) scene.quality(0.85); else if (avg < perf.base * 1.1) scene.quality(1.05); }
        perf.acc = 0; perf.n = 0;
      }
    }
    perf.last = now; perf.idle = idle;

    if (sm.on && Math.abs(sm.tgt - sm.cur) > 0.3) {
      sm.cur += (sm.tgt - sm.cur) * (1 - Math.exp(-dt * 7.5));
      scrollTo(0, sm.cur);
    }
    var y = sm.on ? sm.cur : scrollY;

    var boxes = panels.map(function (p) { return p.getBoundingClientRect(); });
    var lr = ladder.getBoundingClientRect(), lp = clamp(-lr.top / Math.max(1, lr.height - vh), 0, 1);
    panels.forEach(function (p, i) {
      var r = boxes[i], k = Math.min(clamp((vh - r.top) / (vh * 0.55), 0, 1), clamp(r.bottom / (vh * 0.4), 0, 1));
      var v = reduce ? '1' : ease(k).toFixed(3);
      if (p._p !== v) { p._p = v; p.style.setProperty('--p', v); }   // unchanged values cost nothing
    });

    setRung(clamp(Math.floor(lp * 6), 0, 5));
    tickFill.style.transform = 'scaleY(' + lp.toFixed(3) + ')';

    if (!scene || document.hidden) return;
    var cam = camAt(y);
    // in the ladder the camera sinks from one board to the next
    if (cam.world === 2) cam.ta[1] -= (cam.w.ladder || 0) * clamp(lp * 6 - 0.5, 0, 5) * LAD.dy;
    if (!S || reduce || S.world !== cam.world) {
      if (cam.world === 2 && (!S || S.world !== 2)) stageT0 = now;   // the penguin gathers each time you arrive
      S = JSON.parse(JSON.stringify(cam));
    }
    var k = 1 - Math.exp(-dt * 5);
    ['ang', 'dist', 'h', 'alert', 'fog', 'murk'].forEach(function (n) { S[n] += (cam[n] - S[n]) * k; });
    var vel = Math.abs(y - lastY) / Math.max(dt, 0.001); lastY = y;
    var bt = reduce ? 0 : Math.max(cam.between * 0.95, cam.world === 2 ? 0 : clamp((vel - 900) / 3200, 0, 0.45));
    blur += (bt - blur) * (1 - Math.exp(-dt * (bt > blur ? 10 : 5)));
    for (var i = 0; i < 3; i++) S.ta[i] += (cam.ta[i] - S.ta[i]) * k;
    S.sh[0] += (cam.sh[0] - S.sh[0]) * k; S.sh[1] += (cam.sh[1] - S.sh[1]) * k;
    sp[0] += (ptr[0] - sp[0]) * 0.04; sp[1] += (ptr[1] - sp[1]) * 0.04;
    var t = (now - t0) / 1000;
    // the camera hovers like a drone and leans toward the pointer, most of all in the hero
    var hw = reduce ? 0 : 0.6 + (cam.w.hero || 0) * 0.9, vy = 1 - (cam.w.findings || 0);   // at the waterline the camera stays level
    var ang = S.ang + (reduce ? 0 : sp[0] * (0.05 + 0.05 * (cam.w.hero || 0)) + 0.04 * Math.sin(t * 0.07));
    var ro = [S.ta[0] + Math.sin(ang) * S.dist + hw * 0.10 * Math.sin(t * 0.31), S.ta[1] + S.h + vy * ((reduce ? 0 : sp[1] * 0.12) + hw * 0.07 * Math.sin(t * 0.43 + 1.3)),
      S.ta[2] + Math.cos(ang) * S.dist + hw * 0.09 * Math.sin(t * 0.27 + 2.1)];
    var ta = [S.ta[0] + hw * 0.03 * Math.sin(t * 0.37 + 0.4), S.ta[1] + hw * 0.025 * Math.sin(t * 0.29 + 2.2), S.ta[2]];
    updateChunk(t);
    spinV += -spin * dt * 3.0; spinV *= Math.exp(-dt * 1.6); spin += spinV * dt;
    penY = 0.62 + (reduce ? 0 : 0.07 * Math.sin(t * 1.1));
    var focal = focalOf() * (1 - 0.3 * (cam.world === 0 ? (cam.w.hero || 0) : 0));   // wider lens in the valley: mountains in frame
    var hi = lp * 6 * (cam.w.ladder || 0);
    var focus = (cam.w.ladder || 0) > 0.5 ? 'rung' + activeRung : (cam.w.checks || 0) > 0.5 ? 'chk*' : null;
    scene.render({
      time: reduce ? 12 : t, world: cam.world, focal: focal, shift: S.sh, ro: ro, ta: ta, blur: blur, murk: S.murk,
      ptr: [ptr[0], -ptr[1]], hover: hoverOK && ready, focus: focus,
      chunk: chunk, pen: [0, penY, 0], spin: -0.35 + (reduce ? 0 : 0.5 * Math.sin(t * 0.23)) + spin,
      assemble: reduce ? 1 : ease(clamp((now - stageT0 - 250) / 2200, 0, ready ? 1 : 0))
    });
    var bs = blur.toFixed(3); if (bs !== frame.bs) { frame.bs = bs; document.documentElement.style.setProperty('--blur', bs); }
    if (!cv.classList.contains('on') && ready) cv.classList.add('on');
    drawCallouts(cam, ro, ta, focal, ang, lp * 6);
    document.body.classList.toggle('at-top', y < vh * 0.5);
    document.body.classList.toggle('pale', cam.world === 1 || cam.world === 3);
    document.body.classList.toggle('snow', cam.world === 0);   // white snow: text reads in maroon
    document.body.classList.toggle('water', cam.world === 2);   // fog and pedestal worlds: white UI text would vanish
  }

  // ---------- loader, then start ----------
  var pct = 0, target = 20, loadMsg = $('#load-msg'), fill = $('#load-fill'), pctEl = $('#load-pct');
  var msgs = ['MOUNTING ROOTFS', 'LOADING MODULES', 'BUILDING IGLOO', 'READY'];
  var loaderTimer = setInterval(function () {
    pct += Math.max(1, (target - pct) * 0.18); pct = Math.min(pct, target);
    fill.style.transform = 'scaleX(' + (pct / 100) + ')'; pctEl.textContent = Math.round(pct);
  }, 40);
  function setStage(p, i) { target = p; if (loadMsg.textContent !== msgs[i]) scramble(loadMsg, msgs[i], 400); }

  var glyphsDone = false;
  function glyphsOnce() { if (!glyphsDone && scene && scene.glyphs) { glyphsDone = true; scene.glyphs(CHUNKS.map(function (c) { return c.g; })); } }
  function finish() {
    setStage(100, 3);
    setTimeout(function () {
      clearInterval(loaderTimer); pctEl.textContent = '100'; fill.style.transform = 'scaleX(1)';
      $('#loader').classList.add('out');
      document.body.classList.remove('loading');
      ready = true; buildT0 = performance.now();
      $$('.hero [data-split], .hero [data-reveal], .hero [data-scramble]').forEach(function (el, i) { setTimeout(function () { reveal(el); }, 250 + i * 120); });
      revealables.forEach(function (el) { if (!el.closest('.hero')) io.observe(el); });
      setTimeout(function () { $('#loader').remove(); }, 1300);
    }, reduce ? 0 : 450);
  }

  measure();
  addEventListener('resize', function () { measure(); sm.cur = sm.tgt = scrollY; });
  setStage(45, 0);
  var fontsReady = document.fonts ? document.fonts.ready : Promise.resolve();
  fontsReady.then(function () { measure(); setStage(70, 1); });
  // let the loader paint first; a timer (not rAF) so a page opened in a background tab still starts
  (function () {
    setTimeout(function () {
      var started = false;
      function go() {
        if (started) return; started = true;
        Promise.all([fontsReady, new Promise(function (r) { setTimeout(r, reduce ? 0 : 700); })]).then(function () {
          measure(); glyphsOnce(); requestAnimationFrame(frame); finish();
        });
      }
      setTimeout(go, reduce ? 0 : 3500);   // never hold the page for a slow GPU; the scene fades in when ready
      // scene.js is a module and may arrive after this script
      function start() {
        try {
          window.createScene(cv, function (s) {
            scene = s; sceneT0 = performance.now(); setStage(90, 2);
            if (s) { fontsReady.then(function () { glyphsOnce(); s.setBoards(boardSpecs()); }); } else document.body.classList.add('no-gl');
            go();
          });
        } catch (e) { console.error(e); document.body.classList.add('no-gl'); go(); }
      }
      if (window.createScene) start(); else addEventListener('scene-module', start, { once: true });
    }, 80);
  })();
})();
