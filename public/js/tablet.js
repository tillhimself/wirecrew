'use strict';
/* WIRECREW tablet layout (Leaders, Workers, and Admin) with offline queue */
(function () {
  const { esc, $, $$, api, toast, fail, fmtMin, fmtClock, fixLabel, statusLabel } = App;
  const QKEY = 'wirecrew.queue';
  const SELKEY = 'wirecrew.tablet.sel';
  let T = null;          // last server snapshot
  let sel = (() => { try { return JSON.parse(localStorage.getItem(SELKEY)) || {}; } catch { return {}; } })();
  let flushing = false;

  const loadQ = () => { try { return JSON.parse(localStorage.getItem(QKEY)) || []; } catch { return []; } };
  const saveQ = (q) => { try { localStorage.setItem(QKEY, JSON.stringify(q)); } catch { toast('Device storage is full; offline actions could not be saved', true); } };
  const saveSel = () => { try { localStorage.setItem(SELKEY, JSON.stringify(sel)); } catch {} };
  const qForUser = () => loadQ().filter(a => a.user_id === App.user.id);

  // Apply queued (not yet synced) actions on top of server data, so the UI is right while offline.
  function effectiveRuns() {
    const runs = new Map(); // job_item_id -> {run_id|temp, started_at}
    if (T) for (const j of T.jobs) for (const i of j.items) if (i.running_run) runs.set(i.id, { run_id: i.running_run.id, started_at: i.running_run.started_at });
    for (const a of qForUser()) {
      if (a.type === 'start') runs.set(a.job_item_id, { temp: a.temp, started_at: a.at, pending: true });
      if (a.type === 'stop') for (const [k, r] of runs) if ((a.run_id && r.run_id === a.run_id) || (a.temp && r.temp === a.temp)) runs.delete(k);
    }
    return runs;
  }

  async function flush() {
    if (flushing) return;
    flushing = true;
    try {
      let q = loadQ();
      const map = {};
      while (q.length) {
        const a = q[0];
        if (a.user_id !== App.user?.id) { q.shift(); continue; } // another person's leftovers stay for them
        try {
          if (a.type === 'start') {
            const r = await api('POST', '/api/tablet/start', { job_item_id: a.job_item_id, at: a.at });
            map[a.temp] = r.run_id;
            q.slice(1).forEach(x => { if (x.type === 'stop' && x.temp === a.temp) { x.run_id = r.run_id; delete x.temp; } });
          } else if (a.type === 'stop') {
            const runId = a.run_id || map[a.temp];
            if (runId) await api('POST', '/api/tablet/stop', { run_id: runId, qty: a.qty, notes: a.notes, photo: a.photo, at: a.at });
          }
          q.shift();
          saveQ(q);
        } catch (e) {
          if (e.network) break;
          // server refused it (e.g. job reassigned meanwhile): drop it and tell the person
          toast(`Could not sync an offline action: ${e.message}`, true);
          q.shift();
          if (a.type === 'start') q = q.filter(x => !(x.type === 'stop' && x.temp === a.temp));
          saveQ(q);
        }
      }
    } finally { flushing = false; }
  }

  async function refresh() {
    await flush();
    try {
      T = await api('GET', '/api/tablet');
      if (T.user) { App.user = Object.assign(App.user, T.user); }
      setOffline(false);
    } catch (e) {
      if (e.network) setOffline(true); else fail(e);
    }
    render();
  }
  function setOffline(off) {
    const b = $('#offline');
    if (!b) return;
    const n = qForUser().length;
    b.hidden = !off && !n;
    b.textContent = off ? `Offline. Timers keep running on this tablet${n ? ` and ${n} action${n > 1 ? 's' : ''} will sync when the connection is back` : ''}.`
      : `Syncing ${n} saved action${n > 1 ? 's' : ''}…`;
  }

  App.routes['/tablet'] = function () {
    const v = App.shell('/tablet');
    v.innerHTML = `<div class="tablet" id="tablet"><p class="muted">Loading…</p></div>`;
    $('#tablet').addEventListener('change', onChange);
    $('#tablet').addEventListener('click', onClick);
    refresh();
    App.every(1000, tick);
    App.every(15000, () => { if (!document.hidden) refresh(); });
  };
  window.addEventListener('online', () => { if (location.pathname === '/tablet') refresh(); });
  window.addEventListener('offline', () => setOffline(true));

  function currentJob() { return T && T.jobs.find(j => j.id === sel.job); }
  function currentItem() { const j = currentJob(); return j && j.items.find(i => i.id === sel.item); }

  function render() {
    const root = $('#tablet');
    if (!root) return;
    if (!T) { root.innerHTML = '<p class="empty">No data yet. Waiting for the connection…</p>'; return; }
    const runs = effectiveRuns();
    // If something is running, focus it.
    const runningItemIds = [...runs.keys()];
    if (runningItemIds.length && !runs.has(sel.item)) {
      const jobOf = T.jobs.find(j => j.items.some(i => runs.has(i.id)));
      if (jobOf && (!sel.job || App.user.role !== 'admin')) { sel.job = jobOf.id; sel.item = jobOf.items.find(i => runs.has(i.id)).id; }
    }
    if (!currentJob()) { sel.job = T.jobs[0]?.id; sel.item = null; }
    const job = currentJob();
    if (job && !currentItem()) sel.item = (job.items.find(i => !i.done) || job.items[0])?.id;
    saveSel();
    const item = currentItem();
    const run = item && runs.get(item.id);
    const ownerBusy = App.user.role !== 'admin' && runningItemIds.length > 0 && !run;
    const who = App.user.role === 'leader' ? (T.crew ? (/^crew\b/i.test(T.crew.name) ? esc(T.crew.name) : `Crew ${esc(T.crew.name)}`) : 'No crew yet') : App.user.role === 'admin' ? 'All jobs (admin)' : 'My jobs';

    root.innerHTML = `
      <div class="tab-head"><h2>${who}</h2>
        ${T.members.length ? `<div class="chips">${T.members.map(m => `<span class="chip">${esc(m.name)}${T.crew && m.id === T.crew.leader_id ? ' ★' : ''}</span>`).join('')}</div>` : ''}
      </div>
      ${App.user.role === 'leader' && !T.crew ? '<div class="tab-panel"><p class="empty">You are not in a crew yet. Ask your admin to add you to one.</p></div>' : ''}
      ${!T.jobs.length ? `<div class="tab-panel"><p class="empty">No open jobs are assigned to ${App.user.role === 'leader' ? 'your crew' : 'you'} right now.</p></div>` : `
      <div class="tab-panel">
        <div class="grid" style="grid-template-columns:1fr 1fr">
          <label class="field">Job<select id="t-job" ${run ? 'disabled' : ''}>${T.jobs.map(j => `<option value="${j.id}" ${j.id === sel.job ? 'selected' : ''}>${esc(j.name)}${j.so_number ? ` · SO# ${esc(j.so_number)}` : ''}${App.user.role === 'admin' && j.crew_name ? ` · ${esc(j.crew_name)}` : ''}</option>`).join('')}</select></label>
          <label class="field">Item<select id="t-item" ${run ? 'disabled' : ''}>${job.items.map(i => `<option value="${i.id}" ${i.id === sel.item ? 'selected' : ''}>${esc(fixLabel(i))} · ${Math.min(i.qty_done, i.qty)}/${i.qty}${i.done ? ' ✓' : ''}</option>`).join('')}</select></label>
        </div>
        ${job.description ? `<p class="muted" style="margin:10px 0 0">${esc(job.description)}</p>` : ''}
        <div class="timer-face ${run ? 'running' : ''}">
          <div class="clock" id="clock">${run ? fmtClock(Date.now() - run.started_at) : '00:00:00'}</div>
          <div class="what">${item ? `${esc(fixLabel(item))} · ${Math.min(item.qty_done, item.qty)} of ${item.qty} done${item.minutes_per_item ? ` · ${item.minutes_per_item} min/item so far` : ''}` : ''}${run && run.pending ? ' · saved on tablet, will sync' : ''}</div>
        </div>
        <div class="big-btns">
          <button class="big start" id="b-start" ${run || !item || item.done || ownerBusy ? 'disabled' : ''}>START</button>
          <button class="big stop" id="b-stop" ${run ? '' : 'disabled'}>STOP</button>
        </div>
        ${ownerBusy ? '<p class="small muted" style="text-align:center">Another timer is running for you. Stop it first.</p>' : ''}
        <div class="actions" style="justify-content:center">
          ${item ? `<button class="btn ghost" data-item-done="${item.id}" data-v="${item.done ? 0 : 1}" ${run ? 'disabled' : ''}>${item.done ? 'Reopen item' : '✓ Mark item done'}</button>` : ''}
          <button class="btn" data-job-done="${job.id}" ${run ? 'disabled' : ''}>✓ Mark job done</button>
        </div>
      </div>
      <div class="tab-panel">
        <h3 style="margin:0 0 6px;color:var(--teal-800)">${esc(job.name)} <span class="badge ${job.status}">${statusLabel(job.status)}</span></h3>
        <p class="small muted" style="margin:0 0 8px">Planned ${fmtMin(job.planned_minutes)} · logged ${fmtMin(job.logged_minutes)} · left ${fmtMin(job.remaining_minutes)}</p>
        ${job.items.map(i => `<div class="item-row ${i.done ? 'is-done' : ''}"><div><div class="nm">${esc(fixLabel(i))}</div>
            <div class="small muted">${[i.type, i.mounting_type].filter(Boolean).join(' · ')}${i.planned_minutes != null ? ` · planned ${fmtMin(i.planned_minutes)}` : ''} · logged ${fmtMin(i.logged_minutes)}</div>
            <div class="progress" style="margin-top:4px"><span style="width:${Math.min(100, (i.qty_done / i.qty) * 100)}%"></span></div></div>
          <div style="font-size:20px;font-weight:800">${Math.min(i.qty_done, i.qty)}/${i.qty}</div>
          <div>${runs.has(i.id) ? '<span class="badge in_progress">● running</span>' : i.done ? '<span class="badge done">Done</span>' : ''}</div></div>`).join('')}
      </div>`}
      ${T.recent_done.length ? `<div class="tab-panel"><h3 style="margin:0 0 6px;color:var(--teal-800)">Recently finished</h3>${T.recent_done.map(j => `<div class="small">${esc(j.name)}${j.so_number ? ` · SO# ${esc(j.so_number)}` : ''} · ${fmtMin(j.logged_minutes)} · <button class="btn sm ghost" data-job-reopen="${j.id}">Reopen</button></div>`).join('')}</div>` : ''}`;
    setOffline(!navigator.onLine);
  }

  function tick() {
    const c = $('#clock');
    if (!c || !T) return;
    const item = currentItem();
    const run = item && effectiveRuns().get(item.id);
    if (run) c.textContent = fmtClock(Date.now() - run.started_at);
  }

  function onChange(e) {
    if (e.target.id === 't-job') { sel.job = Number(e.target.value); sel.item = null; render(); }
    if (e.target.id === 't-item') { sel.item = Number(e.target.value); render(); }
  }

  async function onClick(e) {
    if (e.target.id === 'b-start') return start();
    if (e.target.id === 'b-stop') return stopDialog();
    const id = e.target.dataset.itemDone;
    if (id) {
      try { await api('POST', `/api/tablet/items/${id}/done`, { done: e.target.dataset.v === '1' }); refresh(); } catch (err) { fail(err); }
    }
    const jd = e.target.dataset.jobDone;
    if (jd) {
      const job = currentJob();
      const unfinished = job.items.filter(i => i.qty_done < i.qty).length;
      if (!(await App.confirm(unfinished ? `${unfinished} item(s) are not at full quantity yet. Mark "${job.name}" done anyway?` : `Mark "${job.name}" done?`, 'Mark done'))) return;
      try { await api('POST', `/api/tablet/jobs/${jd}/done`, { done: true }); toast('Job marked done'); sel.job = null; refresh(); } catch (err) { fail(err); }
    }
    const jr = e.target.dataset.jobReopen;
    if (jr) { try { await api('POST', `/api/tablet/jobs/${jr}/done`, { done: false }); refresh(); } catch (err) { fail(err); } }
  }

  async function start() {
    const item = currentItem();
    if (!item) return;
    const at = Date.now();
    try {
      await api('POST', '/api/tablet/start', { job_item_id: item.id, at });
      toast('Timer started');
      refresh();
    } catch (e) {
      if (!e.network) return fail(e);
      const q = loadQ();
      q.push({ type: 'start', user_id: App.user.id, job_item_id: item.id, at, temp: `t${at}${Math.random().toString(36).slice(2, 6)}` });
      saveQ(q);
      toast('Offline: timer started on this tablet. It will sync later.');
      setOffline(true); render();
    }
  }

  function stopDialog() {
    const item = currentItem();
    const run = item && effectiveRuns().get(item.id);
    if (!run) return;
    const stoppedAt = Date.now();
    const left = Math.max(0, item.qty - item.qty_done);
    App.modal(`<h3>Stop timer: ${esc(fixLabel(item))}</h3>
      <p class="muted" style="margin-top:0">Time on this run: <b>${fmtClock(stoppedAt - run.started_at)}</b>. How many items did the ${App.user.role === 'worker' ? '' : 'crew '}finish?</p>
      <form id="stop-form">
        <div class="qty-pad"><button type="button" data-d="-1">−</button><input type="number" name="qty" min="0" step="1" value="${left ? 1 : 0}" inputmode="numeric" required><button type="button" data-d="1">+</button></div>
        <p class="small muted" style="text-align:center;margin:0">${left} still to make on this line</p>
        <label class="field" style="margin-top:12px">Notes <span class="hint">Optional</span><textarea name="notes" maxlength="2000"></textarea></label>
        <label class="field" style="margin-top:12px">Photo <span class="hint">Optional proof of work</span><input type="file" name="photo" accept="image/*" capture="environment"></label>
        <div class="actions"><button class="btn primary" type="submit" style="flex:1;justify-content:center;min-height:56px;font-size:18px">Save and stop</button><button class="btn ghost" type="button" data-close>Keep running</button></div>
      </form>`, (m, close) => {
      const f = $('#stop-form', m);
      $$('[data-d]', m).forEach(b => b.onclick = () => { f.qty.value = Math.max(0, (Number(f.qty.value) || 0) + Number(b.dataset.d)); });
      f.onsubmit = async (e) => {
        e.preventDefault();
        const qty = Number(f.qty.value);
        if (!Number.isInteger(qty) || qty < 0) return toast('Enter a whole number', true);
        let photo = null;
        if (f.photo.files[0]) { try { photo = await shrinkPhoto(f.photo.files[0]); } catch { toast('Could not read the photo; saving without it', true); } }
        const payload = { qty, notes: f.notes.value, photo, at: stoppedAt };
        close();
        if (run.temp) return queueStop({ ...payload, temp: run.temp });
        try {
          const r = await api('POST', '/api/tablet/stop', { run_id: run.run_id, ...payload });
          toast(r.minutes_per_item ? `Saved: ${r.minutes_per_item} min per item` : 'Saved');
          refresh();
        } catch (err) {
          if (!err.network) return fail(err);
          queueStop({ ...payload, run_id: run.run_id });
        }
      };
    });
  }
  function queueStop(a) {
    const q = loadQ();
    if (a.photo && a.photo.length > 1500000) { a.photo = null; toast('Photo too large to keep offline; it was left out', true); }
    q.push({ type: 'stop', user_id: App.user.id, ...a });
    saveQ(q);
    toast('Offline: stop saved on this tablet. It will sync later.');
    setOffline(true); render();
  }
  // Downscale photos on the tablet before upload (max 1024px, JPEG) to keep the database small.
  function shrinkPhoto(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.7));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }
})();
