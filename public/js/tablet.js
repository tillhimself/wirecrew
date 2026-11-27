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
  // runs: job_item_id -> {run_id|temp, started_at, before}; paused: job_item_id -> {run_id|temp, session_ms}
  function effectiveState() {
    const runs = new Map(), paused = new Map();
    if (T) for (const j of T.jobs) for (const i of j.items) {
      if (i.running_run) runs.set(i.id, { run_id: i.running_run.id, started_at: i.running_run.started_at, before: i.running_run.session_ms_before || 0 });
      else if (i.paused_run && !i.done) paused.set(i.id, { run_id: i.paused_run.id, session_ms: i.paused_run.session_ms });
    }
    const same = (a, r) => (a.run_id && r.run_id === a.run_id) || (a.temp && r.temp === a.temp);
    for (const a of qForUser()) {
      if (a.type === 'start') { const p = paused.get(a.job_item_id); paused.delete(a.job_item_id); runs.set(a.job_item_id, { temp: a.temp, started_at: a.at, before: p ? p.session_ms : 0, pending: true }); }
      if (a.type === 'pause') for (const [k, r] of runs) if (same(a, r)) { runs.delete(k); paused.set(k, { run_id: r.run_id, temp: r.temp, session_ms: r.before + (a.at - r.started_at), pending: true }); }
      if (a.type === 'stop') {
        for (const [k, r] of runs) if (same(a, r)) runs.delete(k);
        for (const [k, r] of paused) if (same(a, r)) paused.delete(k);
      }
    }
    return { runs, paused };
  }
  const effectiveRuns = () => effectiveState().runs;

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
            q.slice(1).forEach(x => { if ((x.type === 'stop' || x.type === 'pause') && x.temp === a.temp) { x.run_id = r.run_id; delete x.temp; } });
          } else if (a.type === 'pause') {
            const runId = a.run_id || map[a.temp];
            if (runId) await api('POST', '/api/tablet/pause', { run_id: runId, at: a.at });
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
          if (a.type === 'start') q = q.filter(x => !((x.type === 'stop' || x.type === 'pause') && x.temp === a.temp));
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
    $('#tablet').addEventListener('input', onInput);
    $('#tablet').addEventListener('toggle', (e) => { if (e.target.classList?.contains('job-history')) { sel.histOpen = e.target.open; saveSel(); } }, true);
    refresh();
    App.every(1000, tick);
    App.every(15000, () => { if (!document.hidden) refresh(); });
  };
  window.addEventListener('online', () => { if (location.pathname === '/tablet') refresh(); });
  window.addEventListener('offline', () => setOffline(true));

  function currentJob() { return T && T.jobs.find(j => j.id === sel.job); }
  const drafts = {}; // unsaved notes/comments survive re-renders: 'job:<id>' / 'item:<id>' -> text
  const typing = () => document.activeElement && document.activeElement.closest && document.activeElement.closest('#tablet textarea');
  const stamp = (by, at) => by && at ? `Saved by ${esc(by)} · ${new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : '';

  function render() {
    const root = $('#tablet');
    if (!root) return;
    if (typing()) { renderPending = true; return; } // never wipe a note while someone types
    renderPending = false;
    if (!T) { root.innerHTML = '<p class="empty">No data yet. Waiting for the connection…</p>'; return; }
    const { runs, paused } = effectiveState();
    const runningJobIds = new Set(T.jobs.filter(j => j.items.some(i => runs.has(i.id))).map(j => j.id));
    // If something is running, focus that job (admins may browse freely).
    if (runningJobIds.size && !runningJobIds.has(sel.job) && (!sel.job || App.user.role !== 'admin')) sel.job = [...runningJobIds][0];
    if (!currentJob()) sel.job = T.jobs[0]?.id;
    saveSel();
    const job = currentJob();
    const jobRunning = job && job.items.some(i => runs.has(i.id) || paused.has(i.id));
    const otherBusy = App.user.role !== 'admin' && [...runningJobIds].some(id => id !== sel.job);
    const who = App.user.role === 'leader' ? (T.crew ? (/^crew\b/i.test(T.crew.name) ? esc(T.crew.name) : `Crew ${esc(T.crew.name)}`) : 'No crew yet') : App.user.role === 'admin' ? 'All jobs (admin)' : 'My jobs';
    const nRunning = job ? job.items.filter(i => runs.has(i.id)).length : 0;
    const jobNote = job ? (drafts[`job:${job.id}`] ?? job.notes ?? '') : '';

    const fxCard = (i) => {
      const run = runs.get(i.id);
      const pz = !run && paused.get(i.id);
      const done = Math.min(i.qty_done, i.qty);
      const note = drafts[`item:${i.id}`] ?? i.comment ?? '';
      return `<div class="fx-card ${run ? 'running' : ''} ${pz ? 'paused' : ''} ${i.done ? 'is-done' : ''}" data-item="${i.id}">
        <div class="fx-top">
          <div class="fx-name"><div class="nm">${esc(fixLabel(i))}</div>
            <div class="small muted">${[i.type, i.mounting_type, i.lens].filter(Boolean).join(' · ')}${i.planned_minutes != null ? ` · planned ${fmtMin(i.planned_minutes)}` : ''} · logged ${fmtMin(i.logged_minutes)}${i.minutes_per_item ? ` · ${i.minutes_per_item} min/item` : ''}</div></div>
          <div class="fx-qty">${done}<span>/${i.qty}</span></div>
        </div>
        <div class="progress"><span style="width:${Math.min(100, (i.qty_done / i.qty) * 100)}%"></span></div>
        <div class="fx-timer">
          <div class="fx-clockwrap"><div class="fx-clock" ${run ? `data-start="${run.started_at - run.before}"` : ''}>${run ? fmtClock(Date.now() - run.started_at + run.before) : pz ? fmtClock(pz.session_ms) : '00:00:00'}</div>
            ${pz ? '<span class="fx-state paused">❚❚ PAUSED</span>' : run ? '<span class="fx-state fx-live">● RUNNING</span>' : ''}</div>
          <div class="fx-btns">
            ${run ? `<button class="mid pause" data-pause-item="${i.id}">PAUSE</button>`
              : `<button class="mid start" data-start-item="${i.id}" ${i.done || otherBusy ? 'disabled' : ''}>${pz ? 'RESUME' : 'START'}</button>`}
            <button class="mid stop" data-stop-item="${i.id}" ${run || pz ? '' : 'disabled'}>STOP</button>
          </div>
        </div>
        ${(run && run.pending) || (pz && pz.pending) ? '<p class="small muted" style="margin:4px 0 0">Saved on tablet, will sync.</p>' : ''}
        <div class="fx-comment">
          <textarea data-comment="${i.id}" rows="2" maxlength="2000" placeholder="Comment for this fixture…">${esc(note)}</textarea>
          <button class="btn sm" data-save-comment="${i.id}" ${note === (i.comment || '') ? 'disabled' : ''}>Save</button>
        </div>
        <div class="fx-foot"><span class="small muted">${stamp(i.comment_by_name, i.comment_at)}</span>
          <span class="fx-foot-btns"><button class="btn sm ghost reset" data-reset-item="${i.id}" ${run || pz ? '' : 'disabled'} title="Reset this fixture's timer (kept in the job history)">↺ Reset</button>
          <button class="btn sm ghost" data-item-done="${i.id}" data-v="${i.done ? 0 : 1}" ${run || pz ? 'disabled' : ''}>${i.done ? 'Reopen fixture' : '✓ Fixture done'}</button></span></div>
      </div>`;
    };

    root.innerHTML = `
      <div class="tab-head"><h2>${who}</h2>
        ${T.members.length ? `<div class="chips">${T.members.map(m => `<span class="chip">${esc(m.name)}${T.crew && m.id === T.crew.leader_id ? ' ★' : ''}</span>`).join('')}</div>` : ''}
      </div>
      ${App.user.role === 'leader' && !T.crew ? '<div class="tab-panel"><p class="empty">You are not in a crew yet. Ask your admin to add you to one.</p></div>' : ''}
      ${!T.jobs.length ? `<div class="tab-panel"><p class="empty">No open jobs are assigned to ${App.user.role === 'leader' ? 'your crew' : 'you'} right now.</p></div>` : `
      <div class="tab-panel">
        <label class="field">Job<select id="t-job">${T.jobs.map(j => `<option value="${j.id}" ${j.id === sel.job ? 'selected' : ''}>${j.so_number ? `SO# ${esc(j.so_number)} · ` : ''}${esc(j.name)}${App.user.role === 'admin' && j.crew_name ? ` · ${esc(j.crew_name)}` : ''}${runningJobIds.has(j.id) ? ' ● running' : ''}</option>`).join('')}</select></label>
        <div class="job-hero">
          ${job.so_number ? `<div class="job-so">SO# ${esc(job.so_number)}</div>` : ''}
          <div class="job-nm">${esc(job.name)} <span class="badge ${job.status}">${statusLabel(job.status)}</span>${nRunning ? ` <span class="badge in_progress">● ${nRunning} running</span>` : ''}</div>
          <div class="small muted">Planned ${fmtMin(job.planned_minutes)} · logged ${fmtMin(job.logged_minutes)} · left ${fmtMin(job.remaining_minutes)} · ${job.done_qty}/${job.total_qty} items</div>
          ${job.description ? `<p class="muted" style="margin:8px 0 0">${esc(job.description)}</p>` : ''}
        </div>
        <div class="job-notes">
          <label class="field" for="t-job-notes">General job notes</label>
          <textarea id="t-job-notes" data-job-notes="${job.id}" rows="3" maxlength="4000" placeholder="Notes for the whole job…">${esc(jobNote)}</textarea>
          <div class="fx-foot"><span class="small muted">${stamp(job.notes_by_name, job.notes_at)}</span>
            <button class="btn sm" data-save-notes="${job.id}" ${jobNote === (job.notes || '') ? 'disabled' : ''}>Save notes</button></div>
        </div>
        ${otherBusy ? '<p class="small" style="color:var(--orange-dark);font-weight:700;margin:10px 0 0">A timer is running on another job. Stop it there before starting this one.</p>' : ''}
      </div>
      <div class="tab-panel">
        <h3 class="fx-title">Fixtures <span class="small muted" style="font-weight:400">Each fixture has its own timer. Run several at once.</span></h3>
        <div class="fx-grid">${job.items.map(fxCard).join('')}</div>
        <div class="actions" style="justify-content:center">
          <button class="btn" data-job-done="${job.id}" ${jobRunning ? 'disabled title="Stop all fixture timers first"' : ''}>✓ Mark job done</button>
        </div>
      </div>
      <details class="tab-panel job-history" ${sel.histOpen ? 'open' : ''}>
        <summary>Job history <span class="small muted">(${(job.history || []).length} recent)</span></summary>
        ${historyList(job.history || [])}
      </details>`}
      ${T.recent_done.length ? `<div class="tab-panel"><h3 style="margin:0 0 6px;color:var(--teal-800)">Recently finished</h3>${T.recent_done.map(j => `<div class="small">${esc(j.name)}${j.so_number ? ` · SO# ${esc(j.so_number)}` : ''} · ${fmtMin(j.logged_minutes)} · <button class="btn sm ghost" data-job-reopen="${j.id}">Reopen</button></div>`).join('')}</div>` : ''}`;
    setOffline(!navigator.onLine);
  }
  let renderPending = false;
  const EV = { start: ['▶', 'Started'], resume: ['▶', 'Resumed'], pause: ['❚❚', 'Paused'], stop: ['■', 'Stopped'], reset: ['↺', 'RESET'],
    notes: ['✎', 'Job notes saved'], comment: ['💬', 'Comment saved'], item_done: ['✓', 'Fixture marked done'], item_reopen: ['↩', 'Fixture reopened'],
    job_done: ['✓', 'Job marked done'], job_reopen: ['↩', 'Job reopened'] };
  function historyList(list) {
    if (!list.length) return '<p class="empty small">Nothing yet.</p>';
    return `<ul class="hist">${list.map(e => {
      const [ic, label] = EV[e.type] || ['•', e.type];
      const extra = [e.minutes != null && ['pause', 'stop', 'reset'].includes(e.type) ? `${fmtClock(e.minutes * 60000)} on the clock` : '', e.type === 'stop' && e.qty != null ? `${e.qty} made` : ''].filter(Boolean).join(' · ');
      return `<li class="ev-${e.type}"><span class="ic">${ic}</span><div><b>${label}</b>${e.fixture ? ` · ${esc(e.fixture)}` : ''}${extra ? ` · ${extra}` : ''}
        <div class="small muted">${esc(e.user_name || 'Unknown')} · ${new Date(e.at).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>
        ${e.details && e.type !== 'reset' ? `<div class="small ev-det">${esc(e.details)}</div>` : ''}</div></li>`;
    }).join('')}</ul>`;
  }
  App.historyList = historyList;

  function tick() {
    $$('#tablet [data-start]').forEach(c => { c.textContent = fmtClock(Date.now() - Number(c.dataset.start)); });
    if (renderPending && !typing()) render();
  }

  function onChange(e) {
    if (e.target.id === 't-job') { sel.job = Number(e.target.value); render(); }
  }
  function onInput(e) {
    const t = e.target;
    if (t.dataset.comment) {
      const it = currentJob()?.items.find(i => i.id === Number(t.dataset.comment));
      drafts[`item:${t.dataset.comment}`] = t.value;
      const b = $(`[data-save-comment="${t.dataset.comment}"]`); if (b) b.disabled = t.value === (it?.comment || '');
    }
    if (t.dataset.jobNotes) {
      drafts[`job:${t.dataset.jobNotes}`] = t.value;
      const b = $(`[data-save-notes="${t.dataset.jobNotes}"]`); if (b) b.disabled = t.value === (currentJob()?.notes || '');
    }
  }

  async function onClick(e) {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.startItem) return start(Number(d.startItem));
    if (d.stopItem) return stopDialog(Number(d.stopItem));
    if (d.pauseItem) return pause(Number(d.pauseItem));
    if (d.resetItem) return resetItem(Number(d.resetItem));
    if (d.saveComment) {
      const key = `item:${d.saveComment}`;
      const text = $(`[data-comment="${d.saveComment}"]`).value;
      try { b.disabled = true; await api('POST', `/api/tablet/items/${d.saveComment}/comment`, { comment: text }); delete drafts[key]; toast('Comment saved'); refresh(); }
      catch (err) { b.disabled = false; fail(err.network ? new Error('Offline: the comment stays on screen. Save it again when the connection is back.') : err); }
      return;
    }
    if (d.saveNotes) {
      const key = `job:${d.saveNotes}`;
      const text = $('#t-job-notes').value;
      try { b.disabled = true; await api('POST', `/api/tablet/jobs/${d.saveNotes}/notes`, { notes: text }); delete drafts[key]; toast('Job notes saved'); refresh(); }
      catch (err) { b.disabled = false; fail(err.network ? new Error('Offline: the notes stay on screen. Save them again when the connection is back.') : err); }
      return;
    }
    if (d.itemDone) {
      try { await api('POST', `/api/tablet/items/${d.itemDone}/done`, { done: d.v === '1' }); refresh(); } catch (err) { fail(err); }
      return;
    }
    if (d.jobDone) {
      const job = currentJob();
      const unfinished = job.items.filter(i => i.qty_done < i.qty).length;
      if (!(await App.confirm(unfinished ? `${unfinished} fixture(s) are not at full quantity yet. Mark "${job.name}" done anyway?` : `Mark "${job.name}" done?`, 'Mark done'))) return;
      try { await api('POST', `/api/tablet/jobs/${d.jobDone}/done`, { done: true }); toast('Job marked done'); sel.job = null; refresh(); } catch (err) { fail(err); }
      return;
    }
    if (d.jobReopen) { try { await api('POST', `/api/tablet/jobs/${d.jobReopen}/done`, { done: false }); refresh(); } catch (err) { fail(err); } }
  }

  async function start(itemId) {
    const item = currentJob()?.items.find(i => i.id === itemId);
    if (!item) return;
    const at = Date.now();
    try {
      await api('POST', '/api/tablet/start', { job_item_id: item.id, at });
      toast(`Timer started: ${fixLabel(item)}`);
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

  function stopDialog(itemId) {
    const item = currentJob()?.items.find(i => i.id === itemId);
    const st = effectiveState();
    const live = item && st.runs.get(item.id);
    const pz = item && !live && st.paused.get(item.id);
    const run = live || pz;
    if (!run) return;
    const stoppedAt = Date.now();
    const sessionMs = live ? stoppedAt - live.started_at + live.before : pz.session_ms;
    const left = Math.max(0, item.qty - item.qty_done);
    App.modal(`<h3>Stop timer: ${esc(fixLabel(item))}</h3>
      <p class="muted" style="margin-top:0">Time on this fixture's timer: <b>${fmtClock(sessionMs)}</b>${pz ? ' (paused)' : ''}. How many items did the ${App.user.role === 'worker' ? '' : 'crew '}finish?</p>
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
  async function pause(itemId) {
    const item = currentJob()?.items.find(i => i.id === itemId);
    const run = item && effectiveRuns().get(item.id);
    if (!run) return;
    const at = Date.now();
    const queue = (a) => { const q = loadQ(); q.push({ type: 'pause', user_id: App.user.id, at, ...a }); saveQ(q); toast('Offline: pause saved on this tablet. It will sync later.'); setOffline(true); render(); };
    if (run.temp) return queue({ temp: run.temp });
    try { await api('POST', '/api/tablet/pause', { run_id: run.run_id, at }); toast(`Paused: ${fixLabel(item)}`); refresh(); }
    catch (err) { if (!err.network) return fail(err); queue({ run_id: run.run_id }); }
  }
  async function resetItem(itemId) {
    const item = currentJob()?.items.find(i => i.id === itemId);
    if (!item) return;
    if (qForUser().length) return toast('Wait until saved offline actions have synced, then reset.', true);
    const st = effectiveState();
    const r = st.runs.get(item.id), pz = st.paused.get(item.id);
    const ms = r ? Date.now() - r.started_at + r.before : pz ? pz.session_ms : 0;
    if (!(await App.confirm(`Reset the timer for "${fixLabel(item)}"? ${fmtClock(ms)} on the clock goes back to 00:00:00. The time is kept in the database and the reset is recorded in the job history with your name, but it no longer counts in the totals.`, 'Reset'))) return;
    try { const res = await api('POST', `/api/tablet/items/${item.id}/reset`, {}); toast(`Timer reset (${fmtMin(res.minutes)} kept in history)`); refresh(); }
    catch (err) { fail(err.network ? new Error('Reset needs a connection. Try again when online.') : err); }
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
