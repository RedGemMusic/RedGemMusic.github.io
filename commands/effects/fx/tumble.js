/*
  tumble.js: things that drift across the screen, turning as they go. Petals, leaves,
  confetti and snow are all this, with their own sprite and defaults. Loads after
  overlay.js; a page calls

    Tumble.run({
      name, storeKey, accent, palettes, defaults,   // as Overlay.run (defaults need colors)
      fields?,                                      // default: Tumble.FIELDS (count..opacity)
      sprite: { w, h, variants?, draw(g, w, h, hex, variant) },
                                                    // g is centred; draw one item filling w x h
      baseSpeed?, baseSize?, baseSway?,             // px/s, px tall, px sway at 1080p (120, 26, 38)
      flutter?,                                     // true: items turn edge-on (petals, confetti)
      flipRate?,                                    // flutter speed multiplier (1)
      tumble2d?,                                    // true: also turn the other way (confetti)
    });

  The motion is Petal Fall's (moved here unchanged when leaves and confetti arrived):
  depth z drives size, speed and opacity; sway, spin and gusts on top; new items fade in,
  surplus ones leave as they go off screen.
*/
(function () {
  'use strict';

  const FIELDS = [
    { k: 'count',   label: 'Amount',     min: 0,    max: 1000, step: 5,    fmt: v => String(v) },
    { k: 'speed',   label: 'Fall speed', min: 0.1,  max: 4,    step: 0.05, fmt: v => v.toFixed(2) + '×' },
    { k: 'dir',     label: 'Direction',  min: -180, max: 180,  step: 1,    fmt: v => v + '°', arrow: true },
    { k: 'size',    label: 'Size',       min: 0.3,  max: 3,    step: 0.05, fmt: v => v.toFixed(2) + '×' },
    { k: 'sway',    label: 'Sway',       min: 0,    max: 3,    step: 0.05, fmt: v => v.toFixed(2) },
    { k: 'spin',    label: 'Spin',       min: 0,    max: 3,    step: 0.05, fmt: v => v.toFixed(2) },
    { k: 'gust',    label: 'Wind gusts', min: 0,    max: 2,    step: 0.05, fmt: v => v.toFixed(2) },
    { k: 'opacity', label: 'Opacity',    min: 0.1,  max: 1,    step: 0.05, fmt: v => Math.round(v * 100) + '%' },
  ];

  // Shade a hex colour toward black (target 0) or white (255) by t.
  function mix(hex, target, t) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const m = (a, z) => Math.round(a + (z - a) * t);
    return `rgb(${m(r, target)},${m(g, target)},${m(b, target)})`;
  }

  function run(o) {
    const SPR = o.sprite, SPR_W = SPR.w, SPR_H = SPR.h, VARIANTS = SPR.variants || 1;
    const BASE_SPEED = o.baseSpeed || 120, BASE_SIZE = o.baseSize || 26, BASE_SWAY = o.baseSway ?? 38;
    const FLUTTER = o.flutter !== false, FLIP_RATE = o.flipRate || 1, TWO_AXES = !!o.tumble2d;

    Overlay.run({
      name: o.name, storeKey: o.storeKey, accent: o.accent,
      fields: o.fields || FIELDS, palettes: o.palettes, defaults: o.defaults,

      create(api) {
        const { ctx, cfg, rand } = api;
        const val = (k, d) => (cfg[k] === undefined ? d : cfg[k]);

        // ---------- sprites, one per colour and variant ----------
        const sprites = new Map();
        function getSprite(hex, variant) {
          const key = hex + '/' + variant;
          let s = sprites.get(key);
          if (s) return s;
          s = document.createElement('canvas');
          s.width = SPR_W; s.height = SPR_H;
          const g = s.getContext('2d');
          g.translate(SPR_W / 2, SPR_H / 2);
          SPR.draw(g, SPR_W * 0.94, SPR_H * 0.94, hex, variant);
          sprites.set(key, s);
          return s;
        }

        // ---------- simulation ----------
        function dirVec() {
          const th = cfg.dir * Math.PI / 180;
          return { dx: Math.sin(th), dy: Math.cos(th) };
        }

        function margin() {
          return (BASE_SIZE * 1.3 * cfg.size + BASE_SWAY * 1.5 * val('sway', 1)) * api.scale + 12;
        }

        function placeAtEdge(p) {
          const { dx, dy } = dirVec();
          const W = api.W, H = api.H;
          const m = margin(), inset = m * 0.6;
          const top = W * Math.abs(dy), side = H * Math.abs(dx);
          if (Math.random() * (top + side) < top) {
            p.x = rand(-inset, W + inset);
            p.y = dy > 0 ? -inset : H + inset;
          } else {
            p.x = dx > 0 ? -inset : W + inset;
            p.y = rand(-inset, H + inset);
          }
          p.fade = 1;
        }

        function newItem(onScreen) {
          const p = {
            z: rand(0.45, 1),               // depth: far items are smaller, slower, fainter
            sf: rand(0.75, 1.25),           // individual speed factor
            sz: rand(0.8, 1.2),             // individual size factor
            rot: rand(0, Math.PI * 2),
            spin: rand(-1.2, 1.2),
            flip: rand(0, Math.PI * 2),
            flipSpeed: rand(1.2, 3.2) * (Math.random() < 0.5 ? -1 : 1) * FLIP_RATE,
            flip2: rand(0, Math.PI * 2),
            flip2Speed: rand(0.8, 2.2) * (Math.random() < 0.5 ? -1 : 1) * FLIP_RATE,
            swayF: rand(0.6, 1.4),
            swayPh: rand(0, Math.PI * 2),
            swayA: rand(0.5, 1.2),
            variant: (Math.random() * VARIANTS) | 0,
            color: api.pickColor(),
            x: 0, y: 0, fade: 1,
          };
          if (onScreen) { p.x = rand(0, api.W); p.y = rand(0, api.H); p.fade = 0; }
          else placeAtEdge(p);
          return p;
        }

        let items = [];
        const sortByDepth = () => items.sort((a, b) => a.z - b.z);

        function syncCount() {
          const need = Math.round(cfg.count) - items.length;
          if (need > 0) {
            for (let i = 0; i < need; i++) items.push(newItem(true));
            sortByDepth();
          }
        }

        function recolor() {
          for (const p of items) p.color = api.pickColor();
        }

        syncCount();

        return {
          change(key) {
            if (key === 'count' || key === 'reset') syncCount();
            if (key === 'colors' || key === 'reset') recolor();
          },

          frame(dt, t) {
            const W = api.W, H = api.H, scale = api.scale;
            const { dx, dy } = dirVec();
            const px = -dy, py = dx;                     // perpendicular to the fall direction
            const gustV = api.gustAt(t) * cfg.gust * 90 * scale;
            const speed = BASE_SPEED * cfg.speed * scale;
            const sway = val('sway', 1), spin = val('spin', 1);
            const m = margin();
            const target = Math.round(cfg.count);

            for (let i = 0; i < items.length; i++) {
              const p = items[i];
              const v = speed * p.z * p.sf;
              p.x += (dx * v + px * gustV * p.z) * dt;
              p.y += (dy * v + py * gustV * p.z) * dt;
              p.rot += p.spin * spin * dt;
              p.flip += p.flipSpeed * spin * dt;
              p.flip2 += p.flip2Speed * spin * dt;
              if (p.fade < 1) p.fade = Math.min(1, p.fade + dt * 1.5);

              if (p.x < -m || p.x > W + m || p.y < -m || p.y > H + m) {
                if (items.length > target) { items.splice(i--, 1); continue; }
                placeAtEdge(p);
                p.color = api.pickColor();
              }

              const swPhase = t * p.swayF * 2 + p.swayPh;
              const sw = Math.sin(swPhase) * p.swayA * BASE_SWAY * sway * scale * p.z;
              const x = p.x + px * sw, y = p.y + py * sw;
              const r = p.rot + Math.cos(swPhase) * 0.35 * Math.min(1, sway);

              const size = BASE_SIZE * cfg.size * p.z * p.sz * scale;
              const s = size / SPR_H;
              const fx = FLUTTER ? Math.cos(p.flip) : 1;       // turning edge-on
              const fy = TWO_AXES ? Math.cos(p.flip2) : 1;
              const cr = Math.cos(r), sr = Math.sin(r);

              ctx.globalAlpha = cfg.opacity * (0.55 + 0.45 * p.z) * p.fade * (fx * fy < 0 ? 0.82 : 1);
              ctx.setTransform(cr * s * fx, sr * s * fx, -sr * s * fy, cr * s * fy, x, y);
              ctx.drawImage(getSprite(p.color, p.variant), -SPR_W / 2, -SPR_H / 2);
            }
          },
        };
      },
    });
  }

  window.Tumble = { run, mix, FIELDS };
})();
