/*
  overlay.js: the engine shared by every effect overlay in this folder (petal-fall.html,
  rain-fall.html, ...). An effect page loads overlay.css and this file, then calls
  Overlay.run({...}) with its settings and its simulation. Everything else lives here, so
  every effect behaves the same way:

    - A transparent, full-window canvas, tuned for 1080p: api.scale = height / 1080.
    - Settings come from the defaults, then what this browser saved (localStorage), then
      URL params. URL params win, so the URL in an OBS source is the authority.
    - ?config (or ?edit) opens the settings panel over a visible backdrop; C toggles it at
      any time, including through OBS "Interact". Changes apply live and are saved.
    - "Copy OBS URL" gives this page's address with every setting as a param.
    - One animation loop, with each step capped at 50 ms so a stalled tab can't jump.

  Works from file:// (OBS: untick "Local file", or the query string is dropped) and from
  http://localhost:8880/Overlays/. Plain <script src> loads fine from file://.

  Effect contract:
    Overlay.run({
      name, storeKey,
      accent: { main, strong, hover },             // panel colours
      fields: [                                    // shown in this order, URL in this order
        { k, label, min, max, step, fmt, arrow? }, // slider (the default type); arrow: true = a
                                                   // direction (0 = down), 'up' = one with 0 = up
        { k, label, type: 'toggle' },              // on/off; URL 1/0
        { k, label, type: 'choice', options: [[value, label], ...] },
      ],
      defaults: { <one value per field>, colors?: [{ c, w }] },
      palettes?: { Name: [[hex, weight], ...] },   // present = the colour section is shown
      create(api) { return { frame(dt, t), change?(key), resize?() }; },
    });

    api: canvas, ctx, cfg (the live settings), W, H, scale (getters, updated on resize),
         rand(a, b), clamp(v, a, b), pickColor() (weighted from cfg.colors), gustAt(t).
    Overlay.flowFrame(W, H, deg) is for effects that can point any way (see below).
    The engine clears the canvas before every frame(dt, t). change(key) runs after a
    setting changes: a field's key, 'colors', or 'reset'.

  window.overlay is left on the page (cfg, api, step(dt)) for testing and for embedding.
*/
(function () {
  'use strict';

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const rand = (a, b) => a + Math.random() * (b - a);
  const typeOf = f => f.type || 'range';

  function normHex(s) {
    s = String(s || '').trim().replace(/^#/, '').toLowerCase();
    if (/^[0-9a-f]{3}$/.test(s)) s = s.split('').map(ch => ch + ch).join('');
    return /^[0-9a-f]{6}$/.test(s) ? '#' + s : null;
  }

  // Smooth pseudo-random wind from layered sines, roughly in [-1, 1].
  function gustAt(time) {
    return 0.55 * Math.sin(time * 0.21) + 0.3 * Math.sin(time * 0.53 + 1.7) + 0.15 * Math.sin(time * 1.31 + 4.2);
  }

  // A flow box for effects that turn a full 360°: the effect simulates as if it ran
  // straight down (or up) in a box of size W x H (fields), drawn turned by deg (clockwise)
  // about the screen centre. The box is just big enough to cover the screen at that angle;
  // area = box area / screen area (scale the count by it to keep the same density on screen).
  // apply(ctx) turns the canvas so drawing in box coordinates lands on screen;
  // toScreen / toField convert points, vec turns a direction from box to screen.
  function flowFrame(W, H, deg) {
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const fw = W * Math.abs(c) + H * Math.abs(s), fh = W * Math.abs(s) + H * Math.abs(c);
    return {
      W: fw, H: fh, area: (fw * fh) / (W * H),
      apply(ctx) { ctx.translate(W / 2, H / 2); ctx.rotate(a); ctx.translate(-fw / 2, -fh / 2); },
      toScreen(x, y) { const u = x - fw / 2, v = y - fh / 2; return [W / 2 + u * c - v * s, H / 2 + u * s + v * c]; },
      toField(x, y) { const u = x - W / 2, v = y - H / 2; return [fw / 2 + u * c + v * s, fh / 2 - u * s + v * c]; },
      vec(x, y) { return [x * c - y * s, x * s + y * c]; },
    };
  }

  const toColors = list => list.map(([c, w]) => ({ c, w }));
  const copyColors = list => list.map(x => ({ ...x }));

  // ---------- "HUD sample" preview backdrop ----------
  // A still of the music HUD's layout, so an effect can be judged against the real
  // overlay without running it. Painted once, on first use, at 1920x1080.
  let hudSampleUrl = null;
  function hudSample() {
    if (hudSampleUrl) return hudSampleUrl;
    const W = 1920, H = 1080, BAR_TOP = H - 5 - 305;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#0a1322'); sky.addColorStop(0.55, '#152238'); sky.addColorStop(1, '#1c2434');
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    let seed = 7;
    const r = () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    for (let i = 0; i < 46; i++) {
      const x = r() * W, y = (0.35 + r() * 0.65) * H, size = 18 + r() * 72;
      const rg = g.createRadialGradient(x, y, 0, x, y, size);
      rg.addColorStop(0, ['#f2b56b', '#8fb8ff', '#ffd9a0'][i % 3]); rg.addColorStop(1, 'rgba(0,0,0,0)');
      g.globalAlpha = 0.05 + r() * 0.15; g.fillStyle = rg;
      g.beginPath(); g.arc(x, y, size, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
    const box = (x, y, w, h, rr) => { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, rr); else g.rect(x, y, w, h); };
    const text = (s, x, y, size, o = {}) => {
      g.font = `${o.italic ? 'italic ' : ''}${o.bold === false ? '' : 'bold '}${size}px "Segoe UI", system-ui, sans-serif`;
      g.textAlign = o.align || 'left'; g.lineJoin = 'round'; g.globalAlpha = o.alpha ?? 1;
      g.shadowColor = 'rgba(0,0,0,0.9)'; g.shadowBlur = 10; g.shadowOffsetY = 2;
      g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,0.9)'; g.strokeText(s, x, y);
      g.shadowColor = 'transparent'; g.fillStyle = o.color || '#fff'; g.fillText(s, x, y);
      if (o.underline) { const w = g.measureText(s).width; g.fillRect(o.align === 'right' ? x - w : x, y + 5, w, 2); }
      g.globalAlpha = 1;
    };
    g.fillStyle = 'rgba(30, 40, 60, 0.4)'; box(5, BAR_TOP, W - 10, 305, 8); g.fill();
    const art = g.createLinearGradient(20, 785, 295, 1060);
    art.addColorStop(0, '#5b1622'); art.addColorStop(0.6, '#9a3b32'); art.addColorStop(1, '#d6b25e');
    g.fillStyle = art; box(20, 785, 275, 275, 8); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.3)'; g.lineWidth = 3; box(11.5, 776.5, 292, 292, 12); g.stroke();
    text('Song tags:', 325, 880, 24); text('piano, strings', 452, 880, 24, { bold: false });
    text('Requested by: PixelPanda', 325, 916, 24, { bold: false });
    text('Lumière', 325, 966, 40); text('Clair Obscur: Expedition 33', 325, 1006, 30);
    text('2:14 / 4:51', 325, 1048, 30);
    g.fillStyle = 'rgba(255,255,255,0.2)'; box(505, 1027, 830, 15, 8); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.4)'; g.lineWidth = 2; g.stroke();
    g.fillStyle = '#4a90e2'; box(507, 1029, 375, 11, 6); g.fill();
    text('Diricos - 10.0', 1900, 860, 24, { bold: false, align: 'right' });
    text('PixelPanda - 9.5', 1900, 893, 24, { bold: false, align: 'right' });
    text('NightOwl42 - 9.0', 1900, 926, 24, { bold: false, align: 'right' });
    text('Community Rating (Open)', 1900, 976, 30, { align: 'right', underline: true });
    text('8.81 - Great', 1900, 1014, 28, { align: 'right' });
    text('Rank: 412 / 5424 (6 Ratings)', 1900, 1052, 24, { bold: false, align: 'right' });
    text('Playing random music', 20, 45, 30, { italic: true, color: '#cccccc', alpha: 0.5 });
    hudSampleUrl = c.toDataURL('image/jpeg', 0.9);
    return hudSampleUrl;
  }

  // ---------- the engine ----------

  function run(def) {
    const FIELDS = def.fields;
    const PALETTES = def.palettes || null;
    const DEFAULTS = def.defaults;
    const STORE_KEY = def.storeKey;

    // --- settings ---

    function sanitize(o) {
      const out = {};
      for (const f of FIELDS) {
        if (!(f.k in o)) continue;
        const raw = o[f.k], t = typeOf(f);
        if (t === 'toggle') {
          if (raw === true || raw === '1' || raw === 'true' || raw === 1) out[f.k] = true;
          else if (raw === false || raw === '0' || raw === 'false' || raw === 0) out[f.k] = false;
        } else if (t === 'choice') {
          if (f.options.some(([v]) => v === raw)) out[f.k] = raw;
        } else {
          const v = parseFloat(raw);
          if (Number.isFinite(v)) out[f.k] = clamp(v, f.min, f.max);
        }
      }
      if (PALETTES && Array.isArray(o.colors)) {
        const list = o.colors
          .map(x => ({ c: normHex(x.c), w: clamp(parseFloat(x.w) || 0, 0, 10) }))
          .filter(x => x.c);
        if (list.length) out.colors = list;
      }
      return out;
    }

    function parseQuery(q) {
      const o = {};
      for (const f of FIELDS) if (q.has(f.k)) o[f.k] = q.get(f.k);
      if (PALETTES && q.has('colors')) {
        o.colors = q.get('colors').split(',').map(s => {
          const [c, w] = s.split(':');
          return { c, w: w === undefined ? 1 : w };
        });
      }
      return sanitize(o);
    }

    function loadSaved() {
      try { return sanitize(JSON.parse(localStorage.getItem(STORE_KEY) || '{}')); }
      catch { return {}; }
    }
    function save() {
      try { localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch { /* storage unavailable */ }
    }

    function toQuery(c) {
      const parts = FIELDS.map(f => {
        const t = typeOf(f), v = c[f.k];
        const s = t === 'toggle' ? (v ? 1 : 0) : t === 'choice' ? encodeURIComponent(v) : +v.toFixed(2);
        return f.k + '=' + s;
      });
      if (PALETTES) parts.push('colors=' + c.colors.map(x => x.c.slice(1) + ':' + (+x.w.toFixed(2))).join(','));
      return parts.join('&');
    }

    function defaultsCopy() {
      const d = Object.assign({}, DEFAULTS);
      if (DEFAULTS.colors) d.colors = copyColors(DEFAULTS.colors);
      return d;
    }

    const query = new URLSearchParams(location.search);
    const cfg = Object.assign(defaultsCopy(), loadSaved(), parseQuery(query));

    // --- canvas ---

    const canvas = document.createElement('canvas');
    canvas.id = 'overlay-canvas';
    document.body.prepend(canvas);
    const ctx = canvas.getContext('2d');
    let W = 0, H = 0, scale = 1;

    function pickColor() {
      const list = cfg.colors;
      const total = list.reduce((s, x) => s + x.w, 0);
      if (total <= 0) return list[(Math.random() * list.length) | 0].c;
      let r = Math.random() * total;
      for (const x of list) { if ((r -= x.w) < 0) return x.c; }
      return list[list.length - 1].c;
    }

    const api = {
      canvas, ctx, cfg, rand, clamp, gustAt, pickColor,
      get W() { return W; }, get H() { return H; }, get scale() { return scale; },
    };

    let fx = null;
    function resize() {
      W = canvas.width = window.innerWidth;
      H = canvas.height = window.innerHeight;
      scale = H / 1080;               // everything is tuned for 1080p and scales with the window
      if (fx && fx.resize) fx.resize();
    }
    window.addEventListener('resize', resize);
    resize();
    fx = def.create(api);
    const notify = key => { if (fx.change) fx.change(key); };

    // --- loop ---

    let t = 0, last = performance.now();
    function step(dt) {
      t += dt;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, W, H);
      fx.frame(dt, t);
    }
    function frame(now) {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      step(dt);
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(now => { last = now; requestAnimationFrame(frame); });

    // --- settings panel ---

    const panel = document.createElement('div');
    panel.id = 'panel';
    panel.hidden = true;
    if (def.accent) {
      panel.style.setProperty('--accent', def.accent.main);
      panel.style.setProperty('--accent-strong', def.accent.strong);
      panel.style.setProperty('--accent-hover', def.accent.hover);
    }
    panel.innerHTML =
      `<h1></h1>` +
      `<p class="hint">Press <b>C</b> to hide/show this panel. Settings save automatically in this browser.</p>` +
      `<div id="sliders"></div>` +
      (PALETTES
        ? `<h2>Colors &amp; proportions</h2>` +
          `<div class="inline"><select id="preset"><option value="">Load a palette…</option></select>` +
          `<button id="addColor" title="Add a color">+ Color</button></div>` +
          `<div class="bar" id="propBar" style="margin-top:10px"></div>` +
          `<div id="colorList"></div>`
        : '') +
      `<h2>Preview</h2>` +
      `<div class="inline"><span style="color:#cfd0da">Background</span><select id="bg">` +
      `<option value="check">Checkerboard</option><option value="dark">Dark</option>` +
      `<option value="light">Light</option><option value="hud">HUD sample</option>` +
      `<option value="">Transparent</option></select></div>` +
      `<h2>Use in OBS</h2>` +
      `<p class="hint" style="margin-bottom:0">Browser source → untick <i>Local file</i> → paste this URL, size 1920×1080. URL settings win over saved ones.</p>` +
      `<input id="url" type="text" readonly>` +
      `<div class="btns"><button class="primary" id="copy">Copy OBS URL</button><button id="reset">Reset all</button></div>`;
    panel.querySelector('h1').textContent = def.name;
    document.body.appendChild(panel);

    const $ = id => document.getElementById(id);
    const urlBox = $('url');
    function refreshUrl() { urlBox.value = location.href.split(/[?#]/)[0] + '?' + toQuery(cfg); }
    function changed() { save(); refreshUrl(); }

    const controls = {};
    for (const f of FIELDS) {
      const row = document.createElement('div');
      row.className = 'row';
      const t = typeOf(f);
      const id = 'f_' + f.k;
      const arrow = f.arrow ? ` <span class="arrow" id="arrow_${f.k}">${f.arrow === 'up' ? '↑' : '↓'}</span>` : '';
      if (t === 'toggle') {
        row.innerHTML = `<label for="${id}">${f.label}</label><input id="${id}" type="checkbox"><output></output>`;
      } else if (t === 'choice') {
        row.innerHTML = `<label for="${id}">${f.label}</label><select id="${id}">` +
          f.options.map(([v, l]) => `<option value="${v}">${l}</option>`).join('') + `</select>`;
      } else {
        row.innerHTML = `<label for="${id}">${f.label}${arrow}</label>` +
          `<input id="${id}" type="range" min="${f.min}" max="${f.max}" step="${f.step}"><output></output>`;
      }
      $('sliders').appendChild(row);
      const input = row.querySelector('input, select'), out = row.querySelector('output');
      controls[f.k] = { input, out, f };
      const read = () => t === 'toggle' ? input.checked : t === 'choice' ? input.value : parseFloat(input.value);
      input.addEventListener(t === 'range' ? 'input' : 'change', () => {
        cfg[f.k] = read(); showField(f.k); notify(f.k); changed();
      });
      if (t === 'range') {
        // double-click a slider to reset it
        input.addEventListener('dblclick', () => {
          cfg[f.k] = DEFAULTS[f.k]; showField(f.k); notify(f.k); changed();
        });
      }
    }

    function showField(k) {
      const { input, out, f } = controls[k], t = typeOf(f);
      if (t === 'toggle') { input.checked = !!cfg[k]; out.textContent = cfg[k] ? 'On' : 'Off'; }
      else if (t === 'choice') input.value = cfg[k];
      else {
        input.value = cfg[k];
        out.textContent = f.fmt(cfg[k]);
        if (f.arrow) $('arrow_' + k).style.transform = `rotate(${f.arrow === 'up' ? cfg[k] : -cfg[k]}deg)`;
      }
    }

    // --- colours (only for effects with palettes) ---

    const totalWeight = () => cfg.colors.reduce((s, x) => s + x.w, 0);
    const pctOf = x => { const tw = totalWeight(); return tw > 0 ? (x.w / tw) * 100 : 100 / cfg.colors.length; };
    const recolored = () => notify('colors');

    function renderBar() {
      $('propBar').innerHTML = cfg.colors
        .map(x => `<span style="background:${x.c};width:${pctOf(x)}%"></span>`).join('');
      $('colorList').querySelectorAll('.pct').forEach((el, i) => {
        el.textContent = Math.round(pctOf(cfg.colors[i])) + '%';
      });
    }

    function renderColors() {
      if (!PALETTES) return;
      const list = $('colorList');
      list.innerHTML = '';
      cfg.colors.forEach((x, i) => {
        const row = document.createElement('div');
        row.className = 'crow';
        row.innerHTML =
          `<input type="color" value="${x.c}">` +
          `<input type="text" class="hex" value="${x.c}" maxlength="7" spellcheck="false">` +
          `<input type="range" min="0" max="10" step="0.5" value="${x.w}" title="Proportion">` +
          `<span class="pct"></span>` +
          `<button class="x" title="Remove">✕</button>`;
        const [picker, hex, weight] = row.querySelectorAll('input');
        picker.addEventListener('input', () => {
          x.c = picker.value; hex.value = x.c; recolored(); renderBar(); changed();
        });
        hex.addEventListener('change', () => {
          const h = normHex(hex.value);
          if (h) { x.c = h; picker.value = h; recolored(); renderBar(); changed(); }
          hex.value = x.c;
        });
        weight.addEventListener('input', () => {
          x.w = parseFloat(weight.value); recolored(); renderBar(); changed();
        });
        row.querySelector('button').addEventListener('click', () => {
          if (cfg.colors.length <= 1) return;
          cfg.colors.splice(i, 1); recolored(); renderColors(); changed();
        });
        list.appendChild(row);
      });
      renderBar();
    }

    if (PALETTES) {
      for (const name of Object.keys(PALETTES)) {
        const o = document.createElement('option');
        o.value = o.textContent = name;
        $('preset').appendChild(o);
      }
      $('preset').addEventListener('change', e => {
        const p = PALETTES[e.target.value];
        if (p) { cfg.colors = toColors(p); recolored(); renderColors(); changed(); }
        e.target.value = '';
      });
      $('addColor').addEventListener('click', () => {
        if (cfg.colors.length >= 12) return;
        cfg.colors.push({ c: '#ffffff', w: 1 });
        recolored(); renderColors(); changed();
      });
    }

    // --- preview backdrop, copy, reset, keyboard ---

    function setBackdrop(v) {
      document.body.className = v ? 'bg-' + v : '';
      document.body.style.backgroundImage = v === 'hud' ? `url("${hudSample()}")` : '';
    }
    $('bg').addEventListener('change', e => setBackdrop(e.target.value));

    $('copy').addEventListener('click', async () => {
      refreshUrl();
      let ok = false;
      try { await navigator.clipboard.writeText(urlBox.value); ok = true; } catch { /* fall back below */ }
      if (!ok) { urlBox.select(); try { ok = document.execCommand('copy'); } catch { /* ignore */ } }
      $('copy').textContent = ok ? 'Copied!' : 'Select & copy above';
      setTimeout(() => { $('copy').textContent = 'Copy OBS URL'; }, 1500);
    });

    $('reset').addEventListener('click', () => {
      Object.assign(cfg, defaultsCopy());
      FIELDS.forEach(f => showField(f.k));
      notify('reset'); renderColors(); changed();
    });

    window.addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT' && e.target.type === 'text') return;
      if (e.key === 'c' || e.key === 'C') panel.hidden = !panel.hidden;
    });

    FIELDS.forEach(f => showField(f.k));
    renderColors();
    refreshUrl();
    $('bg').value = '';
    if (query.has('config') || query.has('edit')) {
      // opened in a normal browser to set up: show the panel over a visible backdrop
      panel.hidden = false;
      $('bg').value = 'check';
      setBackdrop('check');
    }

    // set(key, value): change one setting live from outside (the website's Stream Effects
    // tester drives effects this way). key is a field's k or 'colors' ([{c, w}] list).
    function set(key, value) {
      if (key === 'colors') {
        if (!PALETTES) return;
        const s = sanitize({ colors: value });
        if (!s.colors) return;
        cfg.colors = s.colors;
        renderColors();
      } else {
        const s = sanitize({ [key]: value });
        if (!(key in s)) return;
        cfg[key] = s[key];
        showField(key);
      }
      notify(key);
      refreshUrl();
    }

    // def (fields, defaults, palettes) is exposed so a host page can build its own controls.
    window.overlay = { cfg, api, step, set, def, toQuery: () => toQuery(cfg) };
  }

  window.Overlay = { run, toColors, normHex, clamp, rand, gustAt, flowFrame };
})();
