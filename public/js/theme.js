'use strict';
/* WIRECREW color schemes: five picked colors drive every color variable in the app.
   Loaded in <head> so the cached scheme paints before the page shows. */
(function () {
  const W = window.WCTheme = {};
  W.KEYS = ['bg', 'surface', 'primary', 'accent', 'text'];
  W.LABELS = { bg: 'Background', surface: 'Cards & panels', primary: 'Main color', accent: 'Accent', text: 'Text' };
  W.STORE = 'wirecrew.theme';

  // Built-in presets. The first one is the original look (no overrides at all).
  W.PRESETS = [
    { id: 'wirecrew-teal', name: 'WIRECREW Teal', colors: { bg: '#031d1c', surface: '#072b2a', primary: '#137a77', accent: '#f2811d', text: '#eaf7f5' }, original: true },
    { id: 'iron-ore', name: 'Iron Ore & Terracotta', note: 'Iron Ore, Chelsea Gray, Terracotta, White',
      colors: { bg: '#2c2c2b', surface: '#434341', primary: '#b6b7b0', accent: '#c8643b', text: '#ffffff' } },
    { id: 'iron-ore-light', name: 'Chelsea Gray & Terracotta', note: 'Light version: Chelsea Gray, White, Iron Ore, Terracotta',
      colors: { bg: '#b6b7b0', surface: '#ffffff', primary: '#434341', accent: '#c8643b', text: '#434341' } },
    { id: 'midnight-amber', name: 'Midnight Steel', colors: { bg: '#0b1220', surface: '#131c2e', primary: '#2f5d9e', accent: '#f5b324', text: '#e8eef8' } },
    { id: 'safety-yellow', name: 'Safety Yellow', colors: { bg: '#141414', surface: '#1f1f1f', primary: '#4a4a4a', accent: '#ffd21f', text: '#f4f4f4' } },
    { id: 'copper-wire', name: 'Copper Wire', colors: { bg: '#1b1411', surface: '#271d18', primary: '#7a4b32', accent: '#e0873f', text: '#f6ece4' } },
    { id: 'forest-lime', name: 'Forest & Lime', colors: { bg: '#0d1a12', surface: '#13261a', primary: '#2f6b45', accent: '#a6d936', text: '#eaf5ec' } },
    { id: 'daylight', name: 'Daylight', colors: { bg: '#e9eef2', surface: '#ffffff', primary: '#1f5f8b', accent: '#e8682a', text: '#1d2a35' } },
    { id: 'high-contrast', name: 'High Contrast', colors: { bg: '#000000', surface: '#111111', primary: '#3a3a3a', accent: '#ff8a00', text: '#ffffff' } },
  ];

  const hex = (h) => { h = String(h).replace('#', ''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)); };
  const toHex = (c) => '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  const mix = (a, b, t) => { const x = hex(a), y = hex(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)); };
  const rgb = (h) => hex(h).join(' ');
  const lum = (h) => {
    const [r, g, b] = hex(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  W.mix = mix; W.lum = lum; W.contrast = contrast;
  W.isDark = (c) => lum(c.bg) < 0.2;

  // Every CSS variable the stylesheet uses, worked out from the five colors.
  W.derive = function (c) {
    const A = c.accent, S = c.surface, B = c.bg, T = c.text, P0 = c.primary;
    const dark = W.isDark(c);
    const K = '#000000', Wh = '#ffffff';
    // On dark schemes a very light main color is toned down for plates, buttons and headers so white text stays readable.
    let P = P0;
    if (dark) for (let i = 0; i < 20 && lum(P) > 0.14; i++) P = mix(P, K, 0.08);
    const v = {};
    v['teal-950'] = mix(P, K, 0.72); v['teal-900'] = mix(P, K, 0.6); v['teal-800'] = mix(P, K, 0.42); v['teal-700'] = mix(P, K, 0.23);
    v['teal-600'] = P; v['teal-500'] = P === P0 ? mix(P, Wh, 0.14) : P0; v['teal-400'] = mix(P0, Wh, 0.3); v['teal-300'] = mix(P0, Wh, 0.46);
    v['teal-200'] = mix(P0, Wh, 0.64); v['teal-100'] = mix(P0, Wh, 0.82); v['teal-50'] = mix(P0, Wh, 0.93);
    v.orange = A; v['orange-dark'] = mix(A, K, 0.16); v['orange-light'] = mix(A, Wh, 0.4);
    v.bg = B; v.surface = S;
    v['surface-2'] = mix(S, P, dark ? 0.14 : 0.07); v['surface-3'] = mix(S, P, dark ? 0.28 : 0.14);
    v.field = dark ? mix(B, S, 0.3) : mix(S, B, 0.12);
    v.line = mix(S, dark ? P : T, dark ? 0.5 : 0.28); v['line-soft'] = mix(S, dark ? P : T, dark ? 0.28 : 0.14);
    v.head = T; v.ink = mix(T, S, 0.07); v.muted = mix(T, S, dark ? 0.42 : 0.38);
    v.soft = dark ? (contrast(mix(P0, Wh, 0.64), S) > 4.5 ? mix(P0, Wh, 0.64) : mix(T, S, 0.2)) : mix(T, S, 0.18);
    v['accent-text'] = dark ? mix(A, Wh, 0.4) : (contrast(A, S) > 4 ? A : mix(A, K, 0.3));
    v.placeholder = mix(T, S, 0.62);
    // Plates (crew cards, counters, buttons): the main color in a stripe; text flips dark on light plates.
    v['plate-1'] = mix(P, K, 0.4); v['plate-2'] = mix(P, K, 0.25); v['plate-3'] = P;
    const lightPlate = lum(v['plate-2']) > 0.3;
    v['on-plate'] = lightPlate ? mix(P, K, 0.85) : mix(Wh, P, 0.06);
    v['on-plate-soft'] = lightPlate ? mix(P, K, 0.65) : mix(P0, Wh, 0.64);
    v['aplate-1'] = mix(A, K, 0.42); v['aplate-2'] = mix(A, K, 0.22); v['aplate-3'] = mix(A, K, 0.06);
    v['on-accent'] = lum(A) > 0.4 ? '#1a1a1a' : '#ffffff';
    v.deep = mix(P, K, 0.83); v.deepest = mix(P, K, 0.9);
    if (lum(v['teal-900']) > 0.06) { v['teal-900'] = mix(P, K, 0.72); v.deep = mix(P, K, 0.88); v.deepest = mix(P, K, 0.93); }
    v['bg-glow'] = mix(B, P, dark ? 0.3 : 0.18);
    v['modhead-1'] = dark ? mix(S, P, 0.4) : mix(P, K, 0.2); v['modhead-2'] = dark ? mix(S, P, 0.6) : P;
    v['on-modhead'] = lum(v['modhead-2']) > 0.35 ? mix(P, K, 0.85) : '#ffffff';
    v['warn-bg'] = mix(S, A, dark ? 0.22 : 0.12); v['warn-bg-2'] = mix(dark ? B : S, A, 0.07);
    v['warn-text'] = dark ? mix(A, Wh, 0.7) : mix(A, K, 0.45); v['warn-line'] = mix(S, A, dark ? 0.45 : 0.5);
    v['tl-plan'] = mix(S, P, dark ? 0.6 : 0.35); v['chart-planned'] = dark ? (P === P0 ? mix(P, Wh, 0.14) : P0) : mix(P, Wh, 0.1);
    v['danger-text'] = dark ? '#ff8a73' : '#b3321c'; v['danger-line'] = dark ? '#7a3326' : '#e3a093';
    v['pause-text'] = dark ? '#f5c06a' : '#8a5a00';
    v['accent-rgb'] = rgb(A); v['deep-rgb'] = rgb(v.deep); v['glow-rgb'] = rgb(v['teal-300']);
    v['accent-glow-rgb'] = rgb(mix(A, Wh, 0.65)); v['accent-deep-rgb'] = rgb(mix(A, K, 0.78));
    v.ink = mix(T, S, 0.07);
    return { vars: v, dark };
  };

  let applied = [];
  W.apply = function (theme) {
    const root = document.documentElement;
    applied.forEach(k => root.style.removeProperty('--' + k));
    applied = [];
    const preset = theme && W.PRESETS.find(p => p.id === theme.id);
    const colors = theme && (theme.colors || (preset && preset.colors));
    const original = !theme || (preset && preset.original && !theme.colors) ||
      (preset && preset.original && JSON.stringify(theme.colors) === JSON.stringify(preset.colors));
    let bg = '#031d1c', dark = true;
    if (!original && colors) {
      const d = W.derive(colors);
      for (const [k, val] of Object.entries(d.vars)) { root.style.setProperty('--' + k, val); applied.push(k); }
      root.style.setProperty('color-scheme', d.dark ? 'dark' : 'light'); applied.push('color-scheme');
      bg = colors.bg; dark = d.dark;
    }
    root.classList.toggle('theme-light', !dark);
    root.dataset.theme = (theme && theme.id) || 'wirecrew-teal';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', bg);
    W.current = theme || { id: 'wirecrew-teal', name: 'WIRECREW Teal', colors: null };
  };
  W.save = function (theme) {
    try { theme ? localStorage.setItem(W.STORE, JSON.stringify(theme)) : localStorage.removeItem(W.STORE); } catch {}
  };
  W.use = function (theme) { W.apply(theme); W.save(theme); };
  // Fetch the app-wide scheme from the server (works signed out too, so the login page matches).
  W.sync = async function () {
    try {
      const r = await fetch('/api/theme', { credentials: 'same-origin' });
      if (!r.ok) return;
      const { theme } = await r.json();
      W.use(theme);
    } catch {}
  };

  // Paint the cached scheme right away.
  try { const cached = JSON.parse(localStorage.getItem(W.STORE)); if (cached) W.apply(cached); } catch {}
})();
