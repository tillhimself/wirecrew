'use strict';
/* WIRECREW by Picasso Lighting - shared front-end helpers */
const App = window.App = {
  user: null,
  version: '2.0.0',
  timers: [],
};

App.LOGO = `<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="2" y="2" width="60" height="60" rx="14" style="fill:var(--teal-700);stroke:var(--teal-400)" stroke-width="2"/><path d="M8 40 C 18 40, 20 24, 32 24 S 46 40, 56 40" fill="none" style="stroke:var(--teal-300)" stroke-width="3" stroke-linecap="round"/><path d="M35 8 L22 35 H31 L27 56 L43 27 H33 Z" style="fill:var(--orange)" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
App.CHEV = `<svg class="chev" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 7l5 6 5-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
App.TAGLINE = 'Assemble the Crew. Power the Wire.';
App.MOUNTING = ['Pendant', 'Surface Mount', 'Wall Mount', 'Recessed'];

App.esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
App.$ = (sel, el = document) => el.querySelector(sel);
App.$$ = (sel, el = document) => [...el.querySelectorAll(sel)];

App.api = async function (method, url, body, opts = {}) {
  const init = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) {
    if (opts.csv) { init.headers['Content-Type'] = 'text/csv'; init.body = body; }
    else { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  }
  let res;
  try { res = await fetch(url, init); }
  catch (e) { const err = new Error('Cannot reach the server. Check the connection.'); err.network = true; throw err; }
  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) data = await res.json();
  else data = await res.text();
  if (!res.ok) {
    if (res.status === 401 && !opts.noRedirect && App.user) { App.user = null; App.route('/login'); }
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
};

App.toast = function (msg, isErr = false) {
  const box = App.$('#toast');
  const t = document.createElement('div');
  t.className = 'toast' + (isErr ? ' err' : '');
  t.textContent = msg;
  box.appendChild(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => t.remove(), isErr ? 6000 : 3200);
};
App.fail = (e) => App.toast(e.message || String(e), true);

App.fmtMin = function (m) {
  if (m === null || m === undefined || Number.isNaN(m)) return '-';
  const neg = m < 0; m = Math.abs(m);
  const h = Math.floor(m / 60), mm = Math.round(m - h * 60);
  const s = h ? `${h}h ${String(mm).padStart(2, '0')}m` : `${Math.round(m * 10) / 10} min`;
  return neg ? `-${s}` : s;
};
App.fmtClock = function (ms) {
  ms = Math.max(0, ms);
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
};
App.fmtDate = (ms) => ms ? new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '-';
App.fixLabel = (f) => `${f.name || f.fixture_name}${(f.size || f.fixture_size) ? ` (${f.size || f.fixture_size})` : ''}`;
App.roleLabel = (r) => r === 'leader' ? 'Leader' : r === 'admin' ? 'Admin' : 'Worker';
App.statusLabel = (s) => ({ open: 'Open', in_progress: 'In progress', done: 'Done' }[s] || s);

/* ----- fold state remembered per device ----- */
App.foldKey = 'wirecrew.folds';
App.folds = (() => { try { return JSON.parse(localStorage.getItem(App.foldKey)) || {}; } catch { return {}; } })();
App.isFolded = (id, dflt = false) => (id in App.folds ? App.folds[id] : dflt);
App.setFold = (id, v) => { App.folds[id] = v; try { localStorage.setItem(App.foldKey, JSON.stringify(App.folds)); } catch {} };
/* Wire every [data-fold] header inside `root` to toggle its parent. */
App.bindFolds = function (root) {
  App.$$('[data-fold]', root).forEach(head => {
    if (head._bound) return;
    head._bound = true;
    const box = head.parentElement;
    const id = head.dataset.fold;
    box.classList.toggle('folded', App.isFolded(id, head.dataset.default === 'folded'));
    head.setAttribute('role', 'button');
    head.setAttribute('tabindex', '0');
    const toggle = (e) => {
      if (e.target.closest('button, a, input, select, label')) return;
      const f = !box.classList.contains('folded');
      box.classList.toggle('folded', f);
      App.setFold(id, f);
      head.setAttribute('aria-expanded', String(!f));
      if (!f && head.dataset.onopen) App.emit(head.dataset.onopen);
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(e); } });
    head.setAttribute('aria-expanded', String(!box.classList.contains('folded')));
  });
};
App.listeners = {};
App.on = (n, fn) => { (App.listeners[n] = App.listeners[n] || []).push(fn); };
App.emit = (n, ...a) => (App.listeners[n] || []).forEach(fn => fn(...a));

App.downloadCSV = function (type) {
  const a = document.createElement('a');
  a.href = `/api/export/${type}`;
  a.download = '';
  document.body.appendChild(a); a.click(); a.remove();
};
App.pickCSV = function (type, done) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.csv,text/csv';
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const r = await App.api('POST', `/api/import/${type}`, text, { csv: true });
      let msg = `Import done: ${r.created} added, ${r.updated} updated, ${r.skipped} unchanged`;
      if (r.errors.length) msg += `, ${r.errors.length} rows with problems`;
      App.toast(msg, r.errors.length > 0);
      if (r.errors.length || (r.credentials && r.credentials.length)) App.importReport(r);
      done && done(r);
    } catch (e) { App.fail(e); }
  };
  input.click();
};
App.importReport = function (r) {
  const creds = (r.credentials || []).map(c => `<tr><td>${App.esc(c.name)}</td><td class="mono">${App.esc(c.username)}</td><td class="mono">${App.esc(c.password)}</td></tr>`).join('');
  App.modal(`<h3>Import report</h3>
    ${r.errors.length ? `<p><b>Rows that were not imported:</b></p><ul>${r.errors.map(e => `<li>${App.esc(e)}</li>`).join('')}</ul>` : ''}
    ${creds ? `<p><b>Login details for new people</b> (also visible in the Master Worker Pool until each person sets their own password):</p>
      <div class="table-scroll"><table class="list"><tr><th>Name</th><th>Username</th><th>Password</th></tr>${creds}</table></div>` : ''}
    <div class="actions"><button class="btn" data-close>OK</button></div>`);
};

App.modal = function (html, onMount) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => { back.remove(); document.removeEventListener('keydown', esc); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', esc);
  back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-close]')) close(); });
  document.body.appendChild(back);
  if (onMount) onMount(back.firstElementChild, close);
  const first = back.querySelector('input, select, textarea, button');
  if (first) first.focus();
  return close;
};
App.confirm = (text, okLabel = 'Yes') => new Promise(resolve => {
  App.modal(`<h3>Please confirm</h3><p>${App.esc(text)}</p>
    <div class="actions"><button class="btn primary" data-ok>${App.esc(okLabel)}</button><button class="btn ghost" data-close>Cancel</button></div>`,
  (m, close) => {
    m.querySelector('[data-ok]').onclick = () => { close(); resolve(true); };
    m.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => resolve(false)));
  });
});

App.clearTimers = () => { App.timers.forEach(t => clearInterval(t)); App.timers = []; };
App.every = (ms, fn) => { const t = setInterval(fn, ms); App.timers.push(t); return t; };

/* ----- layout ----- */
App.shell = function (active) {
  const u = App.user;
  const links = u.role === 'admin'
    ? [['/admin', 'Dashboard'], ['/tablet', 'Tablet'], ['/tv', 'TV Board'], ['/account', 'My Account']]
    : [['/tablet', 'Tablet'], ['/account', 'My Account']];
  document.body.classList.remove('tv-mode', 'report-mode');
  App.$('#root').innerHTML = `
    <header class="topbar">
      <a class="brand" href="${u.role === 'admin' ? '/admin' : '/tablet'}" data-link>
        ${App.LOGO}
        <span class="brand-name">WIRECREW<small>by Picasso Lighting</small></span>
      </a>
      <span class="tagline">${App.TAGLINE}</span>
      <nav class="nav">
        ${links.map(([href, label]) => `<a href="${href}" data-link class="${active === href ? 'active' : ''}">${label}</a>`).join('')}
        ${u.role === 'admin' ? '<a href="/api/admin/backup" download title="Download a full copy of all data (JSON)">⬇ Backup</a>' : ''}
        <span class="who">${App.esc(u.name)} · ${App.roleLabel(u.role)}</span>
        <button id="logout">Sign out</button>
      </nav>
    </header>
    ${u.must_change_password && active !== '/account' ? `<div class="banner"><span>${u.role === 'admin' ? 'You are using the starting admin password. Please choose your own.' : 'You are signed in with a password your admin set for you. Please choose your own.'}</span><a class="btn sm primary" href="/account" data-link>Set my password</a></div>` : ''}
    <div id="offline" class="banner offline-banner" hidden></div>
    <main id="view"></main>`;
  App.$('#logout').onclick = async () => {
    try { await App.api('POST', '/api/logout', {}); } catch {}
    App.user = null;
    try { localStorage.removeItem('wirecrew.lastUser'); } catch {}
    App.route('/login');
  };
  return App.$('#view');
};

App.loginView = function () {
  App.clearTimers();
  document.body.classList.remove('tv-mode', 'report-mode');
  App.$('#root').innerHTML = `
    <div class="login-wrap">
      <form class="login-card" id="login-form" autocomplete="on">
        <div class="logo">${App.LOGO}</div>
        <h1>WIRECREW</h1>
        <p class="by">by Picasso Lighting</p>
        <p class="tag">${App.TAGLINE}</p>
        <label class="field">Username<input type="text" name="username" autocomplete="username" autocapitalize="none" required></label>
        <label class="field" style="margin-top:12px">Password<input type="password" name="password" autocomplete="current-password" required></label>
        <div class="actions"><button class="btn primary" style="width:100%;justify-content:center" type="submit">Sign in</button></div>
      </form>
    </div>`;
  App.$('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      const r = await App.api('POST', '/api/login', { username: f.username.value, password: f.password.value }, { noRedirect: true });
      App.user = r.user;
      try { localStorage.setItem('wirecrew.lastUser', JSON.stringify(r.user)); } catch {}
      App.route(App.user.role === 'admin' ? '/admin' : '/tablet');
    } catch (err) { App.fail(err); f.password.select(); }
  };
};

App.accountView = function () {
  const v = App.shell('/account');
  v.innerHTML = `
    <section class="module" style="max-width:560px">
      <div class="mod-head"><h2>MY ACCOUNT</h2></div>
      <div class="mod-body">
        <p>Signed in as <b>${App.esc(App.user.name)}</b> (${App.roleLabel(App.user.role)}). Your username is <b class="mono">${App.esc(App.user.username)}</b>.</p>
        <form id="acct" class="grid" style="grid-template-columns:1fr">
          <label class="field">New username<input type="text" placeholder="Leave empty to keep the current one" name="new_username" autocomplete="username" autocapitalize="none"></label>
          <label class="field">New password<input type="password" placeholder="At least 6 characters. Empty = keep current" name="new_password" autocomplete="new-password"></label>
          <label class="field">Repeat new password<input type="password" name="repeat" autocomplete="new-password"></label>
          <label class="field">Current password<input type="password" placeholder="Required to save changes" name="current_password" autocomplete="current-password" required></label>
          <div class="actions"><button class="btn primary" type="submit">Save</button><button class="btn clear" type="reset">CLEAR</button></div>
        </form>
      </div>
    </section>`;
  App.$('#acct').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.new_password.value !== f.repeat.value) return App.toast('The two new passwords do not match', true);
    try {
      const r = await App.api('POST', '/api/me/credentials', { current_password: f.current_password.value, new_username: f.new_username.value, new_password: f.new_password.value });
      App.user = r.user;
      App.toast('Saved. Use your new details next time you sign in.');
      App.accountView();
    } catch (err) { App.fail(err); }
  };
};

App.routes = {};
App.route = function (path, push = true) {
  App.clearTimers();
  if (push && location.pathname !== path) history.pushState({}, '', path);
  if (!App.user) return App.loginView();
  let p = path;
  if (p === '/' || p === '/login') p = App.user.role === 'admin' ? '/admin' : '/tablet';
  if (App.user.role !== 'admin' && (p === '/admin' || p === '/tv')) p = '/tablet';
  if (p !== path) history.replaceState({}, '', p);
  const view = App.routes[p] || App.routes['/tablet'];
  view();
  window.scrollTo(0, 0);
};
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); App.route(a.getAttribute('href')); }
});
window.addEventListener('popstate', () => App.route(location.pathname, false));
