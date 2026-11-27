'use strict';
/* WIRECREW admin dashboard */
(function () {
  const { esc, $, $$, api, toast, fail, fmtMin, fmtDate, fixLabel, roleLabel, statusLabel } = App;
  const D = App.data = { workers: [], crews: [], fixtures: [], jobs: [], assignable: [], lenses: { presets: [], custom: [] } };
  let editingWorker = null;   // id of worker row in inline edit
  let editingCrew = null;
  let editingFixture = null;
  let editingJob = null;
  let jobLines = [];          // [{fixture_id, qty, planned_minutes, id?}]

  function moduleBox(id, title, body, opts = {}) {
    return `<section class="module" id="mod-${id}">
      <div class="mod-head" data-fold="mod-${id}" ${opts.onopen ? `data-onopen="${opts.onopen}"` : ''}>
        ${App.CHEV}<h2>${title}</h2><span class="count" id="count-${id}">0</span><span class="spacer"></span>
        <button type="button" class="btn clear" data-clear="${id}" title="Clear this module's form and filters">CLEAR</button>
      </div>
      <div class="mod-body">${body}</div>
    </section>`;
  }
  function subBox(id, title, body, dflt) {
    return `<div class="sub" id="sub-${id}"><div class="sub-head" data-fold="sub-${id}" ${dflt ? `data-default="${dflt}"` : ''}>${App.CHEV}<span id="subtitle-${id}">${title}</span><span class="spacer"></span></div>
      <div class="sub-body">${body}</div></div>`;
  }
  const csvTools = (type, extra = '') => `<div class="toolbar">
      <button type="button" class="btn ghost sm" data-export="${type}">⬇ EXPORT .csv</button>
      <button type="button" class="btn ghost sm" data-import="${type}">⬆ IMPORT .csv</button>
      <span class="grow"></span>${extra}</div>`;

  App.routes['/admin'] = function () {
    const v = App.shell('/admin');
    v.innerHTML = `
      ${moduleBox('workers', 'MASTER WORKER POOL', `
        <form id="w-form" class="grid" autocomplete="off">
          <label class="field">Name<input type="text" name="name" maxlength="100" required placeholder="Full name"></label>
          <label class="field">Role<select name="role"><option value="worker">Worker</option><option value="leader">Leader</option></select></label>
          <div class="actions wide" style="margin-top:0"><button class="btn primary" type="submit">+ Add worker</button>
          <span class="muted small">A random username and password are created and tied to the person. They can change them later under My Account.</span></div>
        </form>
        <div id="w-cred"></div>
        ${csvTools('workers', `<label class="checks small"><label><input type="checkbox" id="w-show-off"> Show deactivated</label></label><input type="search" class="search" id="w-search" placeholder="Search workers">`)}
        ${subBox('workers-list', 'Saved workers', '<div id="w-list"></div>')}
      `)}
      ${moduleBox('crews', 'CREATE NEW CREW', `
        <form id="c-form" class="grid" autocomplete="off">
          <label class="field">Crew name<input type="text" name="name" maxlength="100" required placeholder="e.g. Crew A"></label>
          <label class="field">Crew leader<select name="leader_id" id="c-leader"></select></label>
          <div class="field wide"><span>Crew members</span>
            <div class="chip-field"><span class="chip-hint">Each person belongs to one crew at a time. Picking someone from another crew moves them here.</span>
            <div id="c-members" class="chips"></div></div></div>
          <div class="actions wide" style="margin-top:0"><button class="btn primary" type="submit" id="c-submit">+ Save crew</button>
          <button class="btn ghost" type="button" id="c-cancel" hidden>Cancel edit</button></div>
        </form>
        ${csvTools('crews', `<input type="search" class="search" id="c-search" placeholder="Search crews">`)}
        <div id="c-list"></div>
        ${subBox('crews-archived', 'Archived crews', '<div id="c-archived"></div>', 'folded')}
      `)}
      ${moduleBox('fixtures', 'FIXTURE LIBRARY', `
        <form id="f-form" class="grid" autocomplete="off">
          <div class="field">Fixture name
            <div class="combo" id="f-name-combo"><input type="text" name="name" maxlength="120" required placeholder="Pick a saved name or type a new one" role="combobox" aria-autocomplete="list" aria-expanded="false">
              <button type="button" class="combo-btn" id="f-name-btn" tabindex="-1" aria-label="Show saved fixture names">▾</button>
              <div class="combo-panel" id="f-name-panel" role="listbox" hidden></div></div></div>
          <label class="field">Length / Diameter / Size<input type="text" name="size" maxlength="60" placeholder="e.g. 4ft, 24in Ø"></label>
          <div class="field">Type<div class="checks"><label><input type="checkbox" name="ind"> IND</label><label><input type="checkbox" name="run"> RUN</label></div></div>
          <label class="field">Mounting type<select name="mounting_type"><option value="">Select…</option>${App.MOUNTING.map(m => `<option>${m}</option>`).join('')}</select></label>
          <div class="field">Lens<select name="lens" id="f-lens"></select>
            <input type="text" id="f-lens-new" maxlength="40" placeholder="New lens name, e.g. WALLWASH" hidden style="margin-top:6px"></div>
          <label class="field">Time per item<input type="number" placeholder="Optional, minutes (empty = use history)" name="time_per_item" min="0" step="0.1" inputmode="decimal"></label>
          <div class="actions wide" style="margin-top:0"><button class="btn primary" type="submit" id="f-submit">+ Save fixture</button>
          <button class="btn ghost" type="button" id="f-cancel" hidden>Cancel edit</button></div>
        </form>
        ${csvTools('fixtures', `<input type="search" class="search" id="f-search" placeholder="Search fixtures">
          <span class="tool-group"><button type="button" class="btn sm ghost reset" id="f-reset-all" title="Start time-per-item history again for every saved fixture">↺ Reset all history</button>
          <label class="toggle-inline"><input type="checkbox" id="f-show-archived"> Show archived <span id="f-archived-count"></span></label></span>`)}
        ${subBox('fixtures-list', 'Saved fixtures', '<div id="f-list"></div>')}
      `)}
      ${moduleBox('jobs', 'CREATE NEW JOB', `
        <form id="j-form" class="grid" autocomplete="off">
          <label class="field">Name of the job<input type="text" name="name" maxlength="150" required placeholder="e.g. Lobby lights"></label>
          <label class="field">SO#<input type="text" name="so_number" maxlength="60" placeholder="Sales Order number"></label>
          <label class="field wide">Description<textarea name="description" maxlength="4000" placeholder="Optional details for the crew"></textarea></label>
          <div class="field wide"><span>Pick fixtures</span>
            <div class="multi" id="j-multi"><button type="button" class="multi-btn" id="j-multi-btn"><span id="j-multi-label">Pick one or more from the Fixture Library</span><span>▾</span></button>
              <div class="multi-panel" id="j-multi-panel" hidden><input type="search" id="j-fix-search" placeholder="Search fixtures" style="margin-bottom:6px"><div id="j-fix-options"></div></div></div>
            <div class="line-items" id="j-lines"></div></div>
          <label class="field">Pick a worker<select name="worker_id" id="j-worker"></select></label>
          <label class="field">Pick a crew<select name="crew_id" id="j-crew"></select></label>
          <label class="field">Time planned for the job<input type="number" id="j-plan" placeholder="Optional, minutes" name="planned_minutes" min="0" step="1" inputmode="numeric"></label>
          <div class="actions wide" style="margin-top:0"><button class="btn primary" type="submit" id="j-submit">+ Save job</button>
          <button class="btn ghost" type="button" id="j-cancel" hidden>Cancel edit</button></div>
        </form>
        ${csvTools('jobs', `<select id="j-filter" style="width:auto"><option value="">All statuses</option><option value="open">Open</option><option value="in_progress">In progress</option><option value="done">Done</option></select><input type="search" class="search" id="j-search" placeholder="Search jobs, SO#">`)}
        ${subBox('jobs-list', 'Job history', '<div id="j-list"></div>')}
      `)}
      ${moduleBox('board', 'LIVE TEAM REBALANCING &amp; JOB PROGRESS BOARD', `
        <div class="toolbar"><span class="muted small">Drag a name onto another crew or back to the Worker Pool. On a tablet, use the small menu on each name. Time already logged stays with the old crew; new time counts for the new crew from the moment of the move.</span><span class="grow"></span>
          <input type="search" class="search" id="b-search" placeholder="Highlight a person, job or SO#"></div>
        ${subBox('board-stats', 'Stats &amp; charts', `
          <div class="stat-grid" id="b-kpis"></div>
          ${subBox('board-chart-crew', 'Planned vs logged time by crew', '<div id="b-chart-crew"></div>')}
          ${subBox('board-chart-load', 'Remaining work per person, by crew', '<div id="b-chart-load"></div>')}
          ${subBox('board-chart-progress', 'Progress by job (items finished)', '<div id="b-chart-progress"></div>')}
        `)}
        ${subBox('board-crews', 'Crews &amp; worker pool', '<div id="board" class="board"></div>')}
        ${subBox('board-timelines', 'Job timelines', '<div id="b-timelines"></div>')}
        <p class="muted small" id="b-updated"></p>
      `, { onopen: 'board-open' })}
      ${moduleBox('timers', 'RUNNING &amp; COMPLETED TIMERS', `
        <div class="toolbar"><button type="button" class="btn ghost sm" data-export="timers">⬇ EXPORT .csv</button><span class="grow"></span>
          <select id="t-filter" style="width:auto"><option value="all">All timers</option><option value="running">Running</option><option value="completed">Completed</option></select>
          <input type="search" class="search" id="t-search" placeholder="Search job, crew, person"></div>
        <div id="t-list"></div>`, { onopen: 'timers-open' })}
      ${moduleBox('reports', 'TIME PER ITEM &amp; ROLLUPS', `
        <div class="toolbar"><button type="button" class="btn ghost sm" data-export="rollups">⬇ EXPORT .csv</button><span class="grow"></span>
          <label class="small">Period <select id="r-days" style="width:auto"><option value="7">Last 7 days</option><option value="14" selected>Last 14 days</option><option value="28">Last 4 weeks</option><option value="56">Last 8 weeks</option></select></label></div>
        <div id="r-body"></div>`, { onopen: 'reports-open' })}
      ${moduleBox('weekly', 'WEEKLY REPORTS', `
        <div class="weekly-gen">
          <label class="field">Week<select id="wk-week"></select></label>
          <div class="actions"><button type="button" class="btn primary" id="wk-generate">Generate &amp; save report</button></div>
        </div>
        <p class="small muted" style="margin:0 0 12px">Each report is a saved snapshot. Generating the same week again saves a new version; older versions are kept. Open a report to print it (black &amp; white, ink-saving).</p>
        ${subBox('weekly-list', 'Saved weekly reports', '<div id="wk-list"></div>')}`)}
      ${moduleBox('colors', 'COLOR SCHEME', `
        <p class="small muted" style="margin:0 0 12px">Pick a scheme to switch the colors of the whole app: dashboard, tablets, TV board and sign-in page, on every device.</p>
        <div class="sub-label">Built-in schemes</div>
        <div class="scheme-grid" id="cs-presets"></div>
        <div class="sub-label">Your schemes</div>
        <div class="scheme-grid" id="cs-custom"></div>
        ${subBox('colors-editor', 'Create your own scheme', `
          <form id="cs-form" class="scheme-form" autocomplete="off">
            <div class="grid">
              <label class="field wide">Scheme name<input type="text" id="cs-name" maxlength="40" placeholder="e.g. Shop floor night"></label>
              ${WCTheme.KEYS.map(k => `<label class="field">${WCTheme.LABELS[k]}<span class="color-pick"><input type="color" id="cs-${k}" data-key="${k}"><input type="text" id="cs-${k}-hex" data-hex="${k}" maxlength="7" spellcheck="false"></span></label>`).join('')}
            </div>
            <p class="small" id="cs-warn"></p>
            <div class="scheme-preview" id="cs-preview"></div>
            <div class="actions">
              <button type="submit" class="btn primary" id="cs-save">Save &amp; use</button>
              <button type="button" class="btn" id="cs-save-only">Save</button>
              <button type="button" class="btn ghost" id="cs-preview-btn">Preview on this screen</button>
              <button type="button" class="btn ghost" id="cs-cancel" hidden>Stop preview</button>
              <button type="button" class="btn ghost" id="cs-new">Start over</button>
            </div>
          </form>`)}`)}
    `;
    // Dashboard layout (Phase 1, step 1.1): board on top, then two pairs side by side, then timers and rollups.
    const grid = document.createElement('div');
    grid.className = 'dash-grid';
    [['board', true], ['workers'], ['crews'], ['fixtures'], ['jobs'], ['timers', true], ['reports', true], ['weekly', true], ['colors', true]].forEach(([id, wide]) => {
      const m = $(`#mod-${id}`);
      if (wide) m.classList.add('span-2');
      grid.appendChild(m);
    });
    v.appendChild(grid);
    App.bindFolds(v);
    bindWorkers(); bindCrews(); bindFixtures(); bindJobs(); bindBoard(); bindTimers(); bindReports(); bindWeekly(); bindColors();
    v.addEventListener('click', (e) => {
      const ex = e.target.closest('[data-export]');
      if (ex) return App.downloadCSV(ex.dataset.export);
      const im = e.target.closest('[data-import]');
      if (im) return App.pickCSV(im.dataset.import, () => loadAll());
      const cl = e.target.closest('[data-clear]');
      if (cl) { clearModule(cl.dataset.clear); }
    });
    loadAll();
    App.every(15000, () => { if (!document.hidden && !anyEditing()) loadAll(true); });
  };

  const anyEditing = () => editingWorker || editingCrew || editingFixture || editingJob || document.activeElement?.closest?.('form');

  function clearModule(id) {
    if (id === 'workers') { $('#w-form').reset(); $('#w-cred').innerHTML = ''; $('#w-search').value = ''; $('#w-show-off').checked = false; editingWorker = null; renderWorkers(); }
    if (id === 'crews') { resetCrewForm(); $('#c-search').value = ''; renderCrews(); }
    if (id === 'fixtures') { resetFixtureForm(); $('#f-search').value = ''; $('#f-show-archived').checked = false; renderFixtures(); }
    if (id === 'jobs') { resetJobForm(); $('#j-search').value = ''; $('#j-filter').value = ''; renderJobs(); }
    if (id === 'board') { $('#b-search').value = ''; renderBoard(); }
    if (id === 'timers') { $('#t-filter').value = 'all'; $('#t-search').value = ''; loadTimers(); }
    if (id === 'reports') { $('#r-days').value = '14'; loadReports(); }
    if (id === 'colors') { $('#cs-new').click(); }
    toast('Cleared');
  }

  async function loadAll(quiet) {
    try {
      const [workers, crews, fixtures, jobs, assignable, lenses] = await Promise.all([
        api('GET', '/api/workers'), api('GET', '/api/crews'), api('GET', '/api/fixtures'), api('GET', '/api/jobs'), api('GET', '/api/jobs/assignable-workers'),
        api('GET', '/api/fixtures/lenses')]);
      Object.assign(D, { workers, crews, fixtures, jobs, assignable, lenses });
      renderWorkers(); renderCrews(); renderCrewForm(); renderFixtures(); renderJobForm(); renderJobs();
      if (!$('#mod-board').classList.contains('folded')) loadBoard();
      if (!$('#mod-timers').classList.contains('folded')) loadTimers();
      if (!$('#mod-reports').classList.contains('folded') && !quiet) loadReports();
    } catch (e) { if (!quiet) fail(e); }
  }
  App.reloadAdmin = loadAll;



  // =================== MASTER WORKER POOL ===================
  function bindWorkers() {
    $('#w-form').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        const r = await api('POST', '/api/workers', { name: f.name.value, role: f.role.value });
        showCredentials(r.worker.name, r.credentials.username, r.credentials.password);
        f.reset(); f.name.focus();
        toast(`${r.worker.name} added`);
        loadAll(true);
      } catch (err) { fail(err); }
    };
    $('#w-search').oninput = renderWorkers;
    $('#w-show-off').onchange = renderWorkers;
    $('#w-list').addEventListener('click', onWorkerClick);
  }
  function showCredentials(name, username, password) {
    $('#w-cred').innerHTML = `<div class="cred-box"><b>Login for ${esc(name)}</b>
      <table><tr><td>Username</td><td class="mono">${esc(username)}</td></tr>${password ? `<tr><td>Password</td><td class="mono">${esc(password)}</td></tr>` : ''}</table>
      <div class="small" style="margin-top:6px;color:var(--teal-200)">Hand these to the person. They can change both under My Account.</div></div>`;
  }
  function renderWorkers() {
    const q = $('#w-search').value.trim().toLowerCase();
    const showOff = $('#w-show-off').checked;
    const list = D.workers.filter(w => (showOff || w.active) && (!q || `${w.name} ${w.username} ${w.crew_name || ''}`.toLowerCase().includes(q)));
    $('#count-workers').textContent = D.workers.filter(w => w.active).length;
    $('#subtitle-workers-list').textContent = `Saved workers (${list.length})`;
    if (!list.length) { $('#w-list').innerHTML = `<p class="empty">${D.workers.length ? 'No one matches.' : 'No workers yet. Add the first one above.'}</p>`; return; }
    $('#w-list').innerHTML = `<div class="table-scroll"><table class="list"><thead><tr><th>Name</th><th>Role</th><th>Crew</th><th>Username</th><th>Password</th><th>Status</th><th></th></tr></thead><tbody>
      ${list.map(w => editingWorker === w.id ? `
        <tr class="editing" data-id="${w.id}">
          <td><input type="text" data-f="name" value="${esc(w.name)}" maxlength="100"></td>
          <td><select data-f="role"><option value="worker" ${w.role === 'worker' ? 'selected' : ''}>Worker</option><option value="leader" ${w.role === 'leader' ? 'selected' : ''}>Leader</option></select></td>
          <td>${esc(w.crew_name || '-')}</td><td class="mono">${esc(w.username)}</td><td></td>
          <td><label class="small"><input type="checkbox" data-f="active" ${w.active ? 'checked' : ''}> Active</label></td>
          <td style="white-space:nowrap"><button class="btn sm primary" data-act="save">Save</button> <button class="btn sm ghost" data-act="cancel">Cancel</button></td>
        </tr>` : `
        <tr class="${w.active ? '' : 'inactive'}" data-id="${w.id}">
          <td><b>${esc(w.name)}</b></td>
          <td><span class="badge ${w.role}">${roleLabel(w.role)}</span>${w.is_crew_leader ? ' <span class="small muted">crew lead</span>' : ''}</td>
          <td>${esc(w.crew_name || '-')}</td>
          <td class="mono">${esc(w.username)}</td>
          <td>${w.temp_password ? `<span class="mono">${esc(w.temp_password)}</span>` : '<span class="muted small">set by person</span>'}</td>
          <td>${w.active ? '<span class="badge">Active</span>' : '<span class="badge off">Deactivated</span>'}</td>
          <td style="white-space:nowrap"><button class="btn sm ghost" data-act="edit">Edit</button> <button class="btn sm ghost" data-act="login">Login…</button></td>
        </tr>`).join('')}</tbody></table></div>`;
  }
  async function onWorkerClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const tr = b.closest('tr');
    const id = Number(tr.dataset.id);
    const w = D.workers.find(x => x.id === id);
    if (b.dataset.act === 'edit') { editingWorker = id; renderWorkers(); $('input[data-f=name]', tr.parentElement)?.focus(); }
    if (b.dataset.act === 'cancel') { editingWorker = null; renderWorkers(); }
    if (b.dataset.act === 'save') {
      const body = { name: $('[data-f=name]', tr).value, role: $('[data-f=role]', tr).value, active: $('[data-f=active]', tr).checked };
      if (!body.active && w.active && !(await App.confirm(`Deactivate ${w.name}? They will be signed out and removed from their crew. Their record and history stay in the database.`, 'Deactivate'))) return;
      try { await api('PUT', `/api/workers/${id}`, body); editingWorker = null; toast('Saved'); loadAll(true); }
      catch (err) { fail(err); }
    }
    if (b.dataset.act === 'login') credentialsModal(w);
  }
  function credentialsModal(w) {
    App.modal(`<h3>Login details: ${esc(w.name)}</h3>
      <form id="cred-form" class="grid" style="grid-template-columns:1fr">
        <label class="field">Username<input type="text" name="username" value="${esc(w.username)}" autocapitalize="none"></label>
        <label class="field">New password<input type="text" name="password" autocomplete="off" placeholder="Empty = keep current, or generate a random one"></label>
        <div class="actions"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" data-gen>Generate random password</button><button class="btn ghost" type="button" data-close>Cancel</button></div>
      </form>`, (m, close) => {
      const f = $('#cred-form', m);
      const send = async (body) => {
        try {
          const r = await api('POST', `/api/workers/${w.id}/credentials`, body);
          close();
          showCredentials(w.name, r.username, r.password);
          $('#mod-workers').classList.remove('folded');
          toast('Login details updated');
          loadAll(true);
        } catch (err) { fail(err); }
      };
      f.onsubmit = (e) => { e.preventDefault(); send({ username: f.username.value, password: f.password.value }); };
      $('[data-gen]', m).onclick = () => send({ username: f.username.value, generate_password: true });
    });
  }

  // =================== CREWS ===================
  function bindCrews() {
    $('#c-form').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      const member_ids = $$('#c-members input:checked').map(i => Number(i.value));
      const body = { name: f.name.value, leader_id: f.leader_id.value || null, member_ids };
      try {
        if (editingCrew) await api('PUT', `/api/crews/${editingCrew}`, body);
        else await api('POST', '/api/crews', body);
        toast(editingCrew ? 'Crew updated' : 'Crew created');
        resetCrewForm();
        loadAll(true);
      } catch (err) { fail(err); }
    };
    $('#c-cancel').onclick = resetCrewForm;
    $('#c-search').oninput = renderCrews;
    $('#c-leader').onchange = () => {
      const id = $('#c-leader').value;
      if (id) { const cb = $(`#c-members input[value="${id}"]`); if (cb) cb.checked = true; }
    };
    const onCrew = async (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const id = Number(b.closest('[data-crew]').dataset.crew);
      const c = D.crews.find(x => x.id === id);
      if (b.dataset.act === 'edit') {
        editingCrew = id;
        renderCrewForm();
        const f = $('#c-form');
        f.name.value = c.name;
        f.leader_id.value = c.leader_id || '';
        $$('#c-members input').forEach(i => { i.checked = c.members.some(m => m.id === Number(i.value)); });
        $('#c-submit').textContent = 'Save changes';
        $('#c-cancel').hidden = false;
        f.scrollIntoView({ behavior: 'smooth', block: 'center' });
        f.name.focus();
      }
      if (b.dataset.act === 'archive') {
        if (!(await App.confirm(`Archive crew "${c.name}"? Its members go back to the Worker Pool. The crew and its job history stay in the database and can be restored.`, 'Archive'))) return;
        try { await api('PUT', `/api/crews/${id}`, { name: c.name, archived: true }); toast('Crew archived'); loadAll(true); } catch (err) { fail(err); }
      }
      if (b.dataset.act === 'restore') {
        try { await api('PUT', `/api/crews/${id}`, { name: c.name, archived: false, leader_id: null }); toast('Crew restored'); loadAll(true); } catch (err) { fail(err); }
      }
    };
    $('#c-list').addEventListener('click', onCrew);
    $('#c-archived').addEventListener('click', onCrew);
  }
  function resetCrewForm() {
    editingCrew = null;
    $('#c-form').reset();
    $('#c-submit').textContent = '+ Save crew';
    $('#c-cancel').hidden = true;
    renderCrewForm();
  }
  function renderCrewForm() {
    const f = $('#c-form');
    const keepLeader = f.leader_id.value;
    const checked = new Set($$('#c-members input:checked').map(i => i.value));
    const leaders = D.workers.filter(w => w.active && w.role === 'leader' && (!w.is_crew_leader || w.crew_id === editingCrew));
    $('#c-leader').innerHTML = `<option value="">No leader yet</option>` + leaders.map(l => `<option value="${l.id}">${esc(l.name)}${l.crew_name && l.crew_id !== editingCrew ? ` (now in ${esc(l.crew_name)})` : ''}</option>`).join('');
    if ([...$('#c-leader').options].some(o => o.value === keepLeader)) $('#c-leader').value = keepLeader;
    const people = D.workers.filter(w => w.active);
    $('#c-members').innerHTML = people.length ? people.map(p => `<label class="chip" style="cursor:pointer;display:flex;gap:6px;align-items:center">
      <input type="checkbox" value="${p.id}" ${checked.has(String(p.id)) ? 'checked' : ''} style="accent-color:var(--orange)"> ${esc(p.name)}
      <span class="small muted">${roleLabel(p.role)}${p.crew_name && p.crew_id !== editingCrew ? ` · ${esc(p.crew_name)}` : ''}</span></label>`).join('')
      : '<span class="empty">Add people in the Master Worker Pool first.</span>';
  }
  function crewCard(c) {
    return `<div class="crew-card ${c.archived ? 'archived' : ''}" data-crew="${c.id}">
      <div class="sub-head" data-fold="crew-${c.id}" data-default="folded">${App.CHEV}
        <span>${esc(c.name)}</span>
        <span class="small muted" style="font-weight:400">${c.leader_name ? `Leader: ${esc(c.leader_name)}` : 'No leader'} · ${c.members.length} people · ${c.open_jobs} open jobs</span>
        <span class="spacer"></span>
        ${c.archived ? `<button class="btn sm ghost" data-act="restore">Restore</button>` : `<button class="btn sm ghost" data-act="edit">Edit</button><button class="btn sm danger" data-act="archive">Archive</button>`}
      </div>
      <div class="sub-body">
        ${c.members.length ? `<div class="chips">${c.members.map(m => `<span class="chip">${esc(m.name)}${m.id === c.leader_id ? ' ★' : ''} <span class="small muted">${roleLabel(m.role)}</span></span>`).join('')}</div>` : '<p class="empty">No members.</p>'}
        <p class="small muted">Created ${fmtDate(c.created_at)} · ${c.total_jobs} jobs in history</p>
      </div></div>`;
  }
  function renderCrews() {
    const q = $('#c-search').value.trim().toLowerCase();
    const match = (c) => !q || `${c.name} ${c.leader_name || ''} ${c.members.map(m => m.name).join(' ')}`.toLowerCase().includes(q);
    const active = D.crews.filter(c => !c.archived && match(c));
    const archived = D.crews.filter(c => c.archived && match(c));
    $('#count-crews').textContent = D.crews.filter(c => !c.archived).length;
    $('#c-list').innerHTML = active.length ? active.map(crewCard).join('') : `<p class="empty">${D.crews.length ? 'No crews match.' : 'No crews yet.'}</p>`;
    $('#subtitle-crews-archived').textContent = `Archived crews (${archived.length})`;
    $('#c-archived').innerHTML = archived.length ? archived.map(crewCard).join('') : '<p class="empty">None.</p>';
    App.bindFolds($('#mod-crews'));
  }

  // =================== FIXTURES ===================
  const NEW_LENS = '__new__';
  function bindFixtures() {
    const f = $('#f-form');
    f.ind.onchange = () => { if (f.ind.checked) f.run.checked = false; };
    f.run.onchange = () => { if (f.run.checked) f.ind.checked = false; };
    // ---- fixture name combo: saved names + free typing ----
    const panel = $('#f-name-panel');
    const openNames = (all) => { renderNameOptions(all); panel.hidden = false; f.name.setAttribute('aria-expanded', 'true'); };
    const closeNames = () => { panel.hidden = true; f.name.setAttribute('aria-expanded', 'false'); };
    f.name.addEventListener('input', () => openNames(false));
    f.name.addEventListener('focus', () => openNames(false));
    f.name.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== f.name) closeNames(); }, 120));
    f.name.addEventListener('keydown', (e) => {
      const opts = [...panel.querySelectorAll('[data-name]')];
      const cur = opts.findIndex(o => o.classList.contains('active'));
      if (e.key === 'Escape') return closeNames();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); if (panel.hidden) openNames(false);
        const all = [...panel.querySelectorAll('[data-name]')]; if (!all.length) return;
        const next = e.key === 'ArrowDown' ? (cur + 1) % all.length : (cur <= 0 ? all.length - 1 : cur - 1);
        all.forEach((o, i) => o.classList.toggle('active', i === next)); all[next].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && !panel.hidden && cur >= 0) { e.preventDefault(); f.name.value = opts[cur].dataset.name; closeNames(); }
    });
    $('#f-name-btn').onclick = () => { if (panel.hidden) { openNames(true); f.name.focus(); } else closeNames(); };
    panel.addEventListener('mousedown', (e) => e.preventDefault());
    panel.addEventListener('click', (e) => { const o = e.target.closest('[data-name]'); if (o) { f.name.value = o.dataset.name; closeNames(); f.size.focus(); } });
    document.addEventListener('click', (e) => { if (!e.target.closest('#f-name-combo')) closeNames(); });
    // ---- lens: presets, saved custom lenses, add new ----
    $('#f-lens').onchange = () => {
      const isNew = $('#f-lens').value === NEW_LENS;
      $('#f-lens-new').hidden = !isNew;
      if (isNew) $('#f-lens-new').focus();
    };
    f.onsubmit = async (e) => {
      e.preventDefault();
      let lens = $('#f-lens').value;
      if (lens === NEW_LENS) {
        lens = $('#f-lens-new').value.trim();
        if (!lens) { $('#f-lens-new').focus(); return toast('Type the new lens name', true); }
      }
      const body = { name: f.name.value, size: f.size.value, ind: f.ind.checked, run: f.run.checked, mounting_type: f.mounting_type.value, lens, time_per_item: f.time_per_item.value };
      try {
        if (editingFixture) await api('PUT', `/api/fixtures/${editingFixture}`, body);
        else await api('POST', '/api/fixtures', body);
        toast(editingFixture ? 'Fixture updated' : 'Fixture saved');
        resetFixtureForm();
        loadAll(true);
      } catch (err) { fail(err); }
    };
    $('#f-cancel').onclick = resetFixtureForm;
    $('#f-search').oninput = renderFixtures;
    $('#f-show-archived').onchange = renderFixtures;
    $('#f-reset-all').onclick = async () => {
      const n = D.fixtures.filter(x => x.history).length;
      if (!(await App.confirm(`Reset the time-per-item history for ALL ${D.fixtures.length} saved fixtures${n ? ` (${n} have history now)` : ''}? History starts counting again from now. Old timer data stays in the database and in Reports, and admin-entered times keep being used.`, 'Reset all history'))) return;
      try { const r = await api('POST', '/api/fixtures/history/reset', {}); toast(`History reset for ${r.reset} fixtures`); loadAll(true); } catch (err) { fail(err); }
    };
    $('#f-list').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const fx = D.fixtures.find(x => x.id === Number(b.dataset.id));
      if (!fx) return;
      const label = fixLabel(fx);
      if (b.dataset.act === 'edit') {
        editingFixture = fx.id;
        f.name.value = fx.name; f.size.value = fx.size; f.ind.checked = fx.ind; f.run.checked = fx.run;
        f.mounting_type.value = fx.mounting_type; f.time_per_item.value = fx.time_per_item ?? '';
        renderLensOptions(fx.lens || '');
        $('#f-submit').textContent = 'Save changes';
        $('#f-cancel').hidden = false;
        f.scrollIntoView({ behavior: 'smooth', block: 'center' });
        f.name.focus(); closeNames();
      } else if (b.dataset.act === 'reset-history') {
        if (!(await App.confirm(`Reset the time-per-item history of "${label}" (now ${fx.history.avg_minutes} min from ${fx.history.total_qty} made)? It starts counting again from now. The old timer data stays in the database and in Reports.${fx.time_per_item != null ? ` The admin value (${fx.time_per_item} min) keeps being used.` : ''}`, 'Reset history'))) return;
        try { await api('POST', '/api/fixtures/history/reset', { fixture_ids: [fx.id] }); toast('History reset'); loadAll(true); } catch (err) { fail(err); }
      } else if (b.dataset.act === 'archive' || b.dataset.act === 'restore') {
        const archived = b.dataset.act === 'archive';
        if (archived && !(await App.confirm(`Archive "${label}"? It disappears from the job picker, but its history stays and you can restore it any time.`, 'Archive'))) return;
        try { await api('POST', `/api/fixtures/${fx.id}/archive`, { archived }); toast(archived ? 'Fixture archived' : 'Fixture restored'); loadAll(true); } catch (err) { fail(err); }
      } else if (b.dataset.act === 'delete') {
        if (fx.used_in_jobs) return toast(`"${label}" is used in ${fx.used_in_jobs} job${fx.used_in_jobs > 1 ? 's' : ''}. Archive it instead so job history stays intact.`, true);
        if (!(await App.confirm(`Delete "${label}" permanently? This can't be undone.`, 'Delete'))) return;
        try {
          await api('DELETE', `/api/fixtures/${fx.id}`, {});
          if (editingFixture === fx.id) resetFixtureForm();
          toast('Fixture deleted'); loadAll(true);
        } catch (err) { fail(err); }
      }
    });
    renderLensOptions('');
  }
  function renderNameOptions(all) {
    const q = all ? '' : $('#f-form').name.value.trim().toLowerCase();
    const names = [...new Map(D.fixtures.map(fx => [fx.name.toLowerCase(), fx.name])).values()].sort((a, b) => a.localeCompare(b));
    const list = names.filter(n => !q || n.toLowerCase().includes(q));
    const typed = $('#f-form').name.value.trim();
    const isNew = typed && !names.some(n => n.toLowerCase() === typed.toLowerCase());
    $('#f-name-panel').innerHTML = (list.length ? list.map(n => `<div class="combo-opt" role="option" data-name="${esc(n)}">${esc(n)}</div>`).join('')
      : `<p class="empty" style="margin:4px">${names.length ? 'No saved name matches.' : 'No saved names yet.'}</p>`)
      + (isNew ? `<div class="combo-new">New name: <b>${esc(typed)}</b> will be saved with this fixture</div>` : '');
  }
  function renderLensOptions(keep) {
    const sel = $('#f-lens');
    const { presets, custom } = D.lenses;
    const extra = keep && !presets.includes(keep) && !custom.includes(keep) ? [keep] : [];
    sel.innerHTML = `<option value="">Select…</option>${presets.map(l => `<option>${esc(l)}</option>`).join('')}`
      + (custom.length || extra.length ? `<optgroup label="Added lenses">${[...custom, ...extra].map(l => `<option>${esc(l)}</option>`).join('')}</optgroup>` : '')
      + `<option value="${NEW_LENS}">+ ADD NEW…</option>`;
    sel.value = keep || '';
    $('#f-lens-new').hidden = true; $('#f-lens-new').value = '';
  }
  function resetFixtureForm() {
    editingFixture = null;
    $('#f-form').reset();
    renderLensOptions('');
    $('#f-submit').textContent = '+ Save fixture';
    $('#f-cancel').hidden = true;
  }
  function renderFixtures() {
    const q = $('#f-search').value.trim().toLowerCase();
    const showArch = $('#f-show-archived').checked;
    const active = D.fixtures.filter(f => !f.archived);
    const archivedN = D.fixtures.length - active.length;
    $('#f-archived-count').textContent = archivedN ? `(${archivedN})` : '';
    const list = D.fixtures.filter(f => (showArch || !f.archived) && (!q || `${f.name} ${f.size} ${f.mounting_type} ${f.lens}`.toLowerCase().includes(q)));
    $('#count-fixtures').textContent = active.length;
    $('#subtitle-fixtures-list').textContent = `Saved fixtures (${list.length})`;
    if (!editingFixture && document.activeElement !== $('#f-lens') && $('#f-lens').value !== NEW_LENS) renderLensOptions($('#f-lens').value);
    if (!list.length) { $('#f-list').innerHTML = `<p class="empty">${D.fixtures.length ? 'No fixtures match.' : 'No fixtures yet.'}</p>`; return; }
    $('#f-list').innerHTML = `<div class="table-scroll"><table class="list"><thead><tr><th>Fixture</th><th>Size</th><th>Type / Mounting</th><th>Lens</th><th>Time / item</th><th></th></tr></thead><tbody>
      ${list.map(f => `<tr class="${f.archived ? 'archived-row' : ''}"><td><b>${esc(f.name)}</b>${f.archived ? ' <span class="badge muted-badge">ARCHIVED</span>' : ''}</td><td>${esc(f.size || '-')}</td>
        <td>${f.ind ? '<span class="badge">IND</span> ' : f.run ? '<span class="badge">RUN</span> ' : ''}${esc(f.mounting_type || (f.ind || f.run ? '' : '-'))}</td>
        <td>${f.lens ? `<span class="badge lens">${esc(f.lens)}</span>` : '-'}</td>
        <td class="tpi">${f.effective_time_per_item == null ? '<span class="muted">-</span>' : `<b class="tpi-v">${esc(f.effective_time_per_item)} min</b>
          <span class="badge ${f.time_source === 'admin' ? 'src-admin' : 'src-hist'}">${f.time_source === 'admin' ? 'SET BY ADMIN' : 'HISTORY'}</span>`}
          <div class="small muted">${f.history ? `History ${esc(f.history.avg_minutes)} min (${f.history.total_qty} made, ${f.history.runs} run${f.history.runs === 1 ? "" : "s"})` : 'No history yet'}${f.history_reset_at ? ` · reset ${fmtDate(f.history_reset_at)}${f.history_reset_by_name ? ` by ${esc(f.history_reset_by_name)}` : ''}` : ''}</div></td>
        <td class="row-actions"><div class="row-acts"><button class="btn sm ghost" data-act="edit" data-id="${f.id}">Edit</button>
          ${f.history ? `<button class="btn sm ghost reset" data-act="reset-history" data-id="${f.id}" title="Reset this fixture's time-per-item history">↺ History</button>` : ''}
          ${f.archived ? `<button class="btn sm ghost" data-act="restore" data-id="${f.id}">Restore</button>` : `<button class="btn sm ghost" data-act="archive" data-id="${f.id}">Archive</button>`}
          <button class="btn sm danger" data-act="delete" data-id="${f.id}" ${f.used_in_jobs ? `title="Used in ${f.used_in_jobs} job(s): archive instead"` : 'title="Delete permanently"'}>Delete</button></div></td></tr>`).join('')}</tbody></table></div>`;
  }

  // =================== JOBS ===================
  function bindJobs() {
    const f = $('#j-form');
    $('#j-multi-btn').onclick = () => { $('#j-multi-panel').hidden = !$('#j-multi-panel').hidden; if (!$('#j-multi-panel').hidden) $('#j-fix-search').focus(); };
    document.addEventListener('click', (e) => { if (!e.target.closest('#j-multi') && $('#j-multi-panel')) $('#j-multi-panel').hidden = true; });
    $('#j-fix-search').oninput = renderFixtureOptions;
    $('#j-fix-options').addEventListener('change', (e) => {
      const id = Number(e.target.value);
      if (e.target.checked) { if (!jobLines.some(l => l.fixture_id === id)) jobLines.push({ fixture_id: id, qty: 1, planned_minutes: '' }); }
      else jobLines = jobLines.filter(l => l.fixture_id !== id);
      renderLines();
    });
    $('#j-lines').addEventListener('input', (e) => {
      const tr = e.target.closest('tr[data-fid]');
      if (!tr) return;
      const l = jobLines.find(x => x.fixture_id === Number(tr.dataset.fid));
      if (e.target.dataset.f === 'qty') l.qty = e.target.value;
      if (e.target.dataset.f === 'planned') l.planned_minutes = e.target.value;
      updatePlanHint();
    });
    $('#j-lines').addEventListener('click', (e) => {
      const b = e.target.closest('[data-rm]');
      if (!b) return;
      jobLines = jobLines.filter(x => x.fixture_id !== Number(b.dataset.rm));
      renderLines(); renderFixtureOptions();
    });
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (!jobLines.length) return toast('Pick at least one fixture', true);
      const body = {
        name: f.name.value, so_number: f.so_number.value, description: f.description.value,
        items: jobLines.map(l => ({ id: l.id, fixture_id: l.fixture_id, qty: Number(l.qty), planned_minutes: l.planned_minutes })),
        worker_id: f.worker_id.value || null, crew_id: f.crew_id.value || null, planned_minutes: f.planned_minutes.value,
      };
      try {
        if (editingJob) await api('PUT', `/api/jobs/${editingJob}`, body);
        else await api('POST', '/api/jobs', body);
        toast(editingJob ? 'Job updated' : 'Job created');
        resetJobForm();
        loadAll(true);
      } catch (err) { fail(err); }
    };
    $('#j-cancel').onclick = resetJobForm;
    $('#j-search').oninput = renderJobs;
    $('#j-filter').onchange = renderJobs;
    $('#j-list').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const job = D.jobs.find(j => j.id === Number(b.dataset.id));
      if (b.dataset.act === 'edit') {
        editingJob = job.id;
        f.name.value = job.name; f.so_number.value = job.so_number; f.description.value = job.description;
        jobLines = job.items.map(i => ({ id: i.id, fixture_id: i.fixture_id, qty: i.qty, planned_minutes: i.planned_is_custom ? i.planned_minutes : '' }));
        renderJobForm();
        f.worker_id.value = job.worker_id || ''; f.crew_id.value = job.crew_id || '';
        f.planned_minutes.value = job.planned_minutes_custom ?? '';
        renderLines(); renderFixtureOptions();
        $('#j-submit').textContent = 'Save changes';
        $('#j-cancel').hidden = false;
        f.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      if (b.dataset.act === 'done' || b.dataset.act === 'reopen') {
        try { await api('POST', `/api/jobs/${job.id}/status`, { status: b.dataset.act === 'done' ? 'done' : 'in_progress' }); loadAll(true); } catch (err) { fail(err); }
      }
    });
  }
  function resetJobForm() {
    editingJob = null;
    jobLines = [];
    $('#j-form').reset();
    $('#j-submit').textContent = '+ Save job';
    $('#j-cancel').hidden = true;
    renderJobForm();
  }
  function renderJobForm() {
    const f = $('#j-form');
    const keepW = f.worker_id.value, keepC = f.crew_id.value;
    const workers = [...D.assignable];
    const editing = editingJob && D.jobs.find(j => j.id === editingJob);
    if (editing && editing.worker_id && !workers.some(w => w.id === editing.worker_id)) workers.unshift({ id: editing.worker_id, name: editing.worker_name, role: '', current: true });
    $('#j-worker').innerHTML = `<option value="">People who are not in a crew right now…</option>` + workers.map(w => `<option value="${w.id}">${esc(w.name)}${w.role ? ` (${roleLabel(w.role)})` : ' (current)'}</option>`).join('');
    const crews = D.crews.filter(c => !c.archived || (editing && editing.crew_id === c.id));
    $('#j-crew').innerHTML = `<option value="">No crew</option>` + crews.map(c => `<option value="${c.id}">${esc(c.name)}${c.leader_name ? ` (lead: ${esc(c.leader_name)})` : ''}</option>`).join('');
    if ([...$('#j-worker').options].some(o => o.value === keepW)) $('#j-worker').value = keepW;
    if ([...$('#j-crew').options].some(o => o.value === keepC)) $('#j-crew').value = keepC;
    // drop lines whose fixture was deleted
    jobLines = jobLines.filter(l => D.fixtures.some(fx => fx.id === l.fixture_id));
    renderFixtureOptions(); renderLines();
  }
  function renderFixtureOptions() {
    const q = $('#j-fix-search').value.trim().toLowerCase();
    const picked = new Set(jobLines.map(l => l.fixture_id));
    const list = D.fixtures.filter(f => (!f.archived || picked.has(f.id)) && (!q || fixLabel(f).toLowerCase().includes(q)));
    $('#j-fix-options').innerHTML = list.length ? list.map(f => `<label><input type="checkbox" value="${f.id}" ${picked.has(f.id) ? 'checked' : ''}>
      <span>${esc(fixLabel(f))} <span class="small muted">${[f.ind ? 'IND' : f.run ? 'RUN' : '', f.mounting_type, f.lens, f.archived ? 'archived' : ''].filter(Boolean).join(' · ')}</span></span></label>`).join('')
      : `<p class="empty">${D.fixtures.length ? 'No match.' : 'The Fixture Library is empty. Add fixtures first.'}</p>`;
    $('#j-multi-label').textContent = jobLines.length ? `${jobLines.length} fixture${jobLines.length > 1 ? 's' : ''} picked` : 'Pick one or more from the Fixture Library';
  }
  function perItemEstimate(fx) { return fx ? (fx.time_per_item ?? (fx.history ? fx.history.avg_minutes : null)) : null; }
  function renderLines() {
    if (!jobLines.length) { $('#j-lines').innerHTML = ''; updatePlanHint(); return; }
    $('#j-lines').innerHTML = `<table class="list"><thead><tr><th>Fixture</th><th style="width:110px">Qty</th><th style="width:150px">Planned min (optional)</th><th>Estimate</th><th></th></tr></thead><tbody>
      ${jobLines.map(l => {
        const fx = D.fixtures.find(f => f.id === l.fixture_id);
        const per = perItemEstimate(fx);
        return `<tr data-fid="${l.fixture_id}"><td>${esc(fixLabel(fx))}</td>
          <td><input type="number" min="1" step="1" data-f="qty" value="${esc(l.qty)}" required inputmode="numeric"></td>
          <td><input type="number" min="0" step="1" data-f="planned" value="${esc(l.planned_minutes ?? '')}" placeholder="${per != null ? 'auto' : ''}"></td>
          <td class="small muted">${per != null ? `${per} min/item` : 'no time per item yet'}</td>
          <td><button type="button" class="btn sm danger" data-rm="${l.fixture_id}" title="Remove">✕</button></td></tr>`;
      }).join('')}</tbody></table>`;
    updatePlanHint();
  }
  function updatePlanHint() {
    let total = 0, known = true;
    for (const l of jobLines) {
      if (l.planned_minutes !== '' && l.planned_minutes != null) { total += Number(l.planned_minutes) || 0; continue; }
      const per = perItemEstimate(D.fixtures.find(f => f.id === l.fixture_id));
      if (per == null) { known = false; continue; }
      total += per * (Number(l.qty) || 0);
    }
    $('#j-plan').placeholder = jobLines.length && known ? `Optional, minutes · estimate from fixtures: ${fmtMin(total)}` : 'Optional, minutes';
  }
  function renderJobs() {
    const q = $('#j-search').value.trim().toLowerCase();
    const st = $('#j-filter').value;
    const list = D.jobs.filter(j => (!st || j.status === st) && (!q || `${j.name} ${j.so_number} ${j.description} ${j.crew_name || ''} ${j.worker_name || ''}`.toLowerCase().includes(q)));
    $('#count-jobs').textContent = D.jobs.filter(j => j.status !== 'done').length;
    $('#subtitle-jobs-list').textContent = `Job history (${list.length} of ${D.jobs.length})`;
    if (!list.length) { $('#j-list').innerHTML = `<p class="empty">${D.jobs.length ? 'No jobs match.' : 'No jobs yet.'}</p>`; return; }
    $('#j-list').innerHTML = `<div class="table-scroll"><table class="list"><thead><tr><th>Created</th><th>Job</th><th>SO#</th><th>Fixtures</th><th>Assigned to</th><th>Status</th><th>Progress</th><th>Planned / Logged / Left</th><th></th></tr></thead><tbody>
      ${list.map(j => `<tr><td class="small">${fmtDate(j.created_at)}</td><td><b>${esc(j.name)}</b>${j.running ? ' <span class="badge in_progress">● timer</span>' : ''}${j.description ? `<div class="small muted">${esc(j.description.slice(0, 90))}</div>` : ''}</td>
        <td class="mono">${esc(j.so_number || '-')}</td>
        <td class="small">${j.items.map(i => `${esc(fixLabel(i))} × ${i.qty}`).join('<br>')}</td>
        <td class="small">${[j.crew_name ? `Crew: ${esc(j.crew_name)}` : '', j.worker_name ? `Worker: ${esc(j.worker_name)}` : ''].filter(Boolean).join('<br>') || '<span class="muted">Unassigned</span>'}</td>
        <td><span class="badge ${j.status}">${statusLabel(j.status)}</span></td>
        <td><div class="progress"><span style="width:${j.progress}%"></span></div><span class="small muted">${j.done_qty}/${j.total_qty}</span></td>
        <td class="small">${fmtMin(j.planned_minutes)} / ${fmtMin(j.logged_minutes)} / <b style="color:${j.remaining_minutes < 0 ? 'var(--red)' : 'inherit'}">${fmtMin(j.remaining_minutes)}</b></td>
        <td style="white-space:nowrap"><button class="btn sm ghost" data-act="edit" data-id="${j.id}">Edit</button>
        ${j.status === 'done' ? `<button class="btn sm ghost" data-act="reopen" data-id="${j.id}">Reopen</button>` : `<button class="btn sm" data-act="done" data-id="${j.id}">Mark done</button>`}</td></tr>`).join('')}
      </tbody></table></div>`;
  }

  // =================== LIVE TEAM REBALANCING BOARD ===================
  let board = null;
  let dragging = false;
  function bindBoard() {
    App.on('board-open', loadBoard);
    $('#b-search').oninput = renderBoard;
    App.every(5000, () => { if (!document.hidden && !dragging && !document.activeElement?.closest?.('#board') && !$('#mod-board').classList.contains('folded')) loadBoard(); });
    const el = $('#board');
    el.addEventListener('dragstart', (e) => {
      const p = e.target.closest('[data-drag]');
      if (!p) return;
      dragging = true;
      p.classList.add('dragging');
      e.dataTransfer.setData('text/plain', p.dataset.drag);
      e.dataTransfer.effectAllowed = 'move';
    });
    el.addEventListener('dragend', (e) => { dragging = false; e.target.closest?.('[data-drag]')?.classList.remove('dragging'); $$('.col.drop-ok').forEach(c => c.classList.remove('drop-ok')); if (boardStale) renderBoard(); });
    el.addEventListener('dragover', (e) => { const c = e.target.closest('.col'); if (c) { e.preventDefault(); $$('.col.drop-ok').forEach(x => x !== c && x.classList.remove('drop-ok')); c.classList.add('drop-ok'); } });
    el.addEventListener('dragleave', (e) => { const c = e.target.closest('.col'); if (c && !c.contains(e.relatedTarget)) c.classList.remove('drop-ok'); });
    el.addEventListener('drop', (e) => {
      const c = e.target.closest('.col');
      if (!c) return;
      e.preventDefault();
      c.classList.remove('drop-ok');
      dragging = false;
      const [kind, id] = e.dataTransfer.getData('text/plain').split(':');
      const target = c.dataset.crew === 'pool' ? null : Number(c.dataset.crew);
      if (kind === 'p') movePerson(Number(id), target);
      if (kind === 'j') moveJob(Number(id), target);
    });
    el.addEventListener('change', (e) => {
      const s = e.target;
      if (s.dataset.movePerson) movePerson(Number(s.dataset.movePerson), s.value === 'pool' ? null : Number(s.value));
      if (s.dataset.moveJob) moveJob(Number(s.dataset.moveJob), s.value === 'none' ? null : Number(s.value));
    });
  }
  async function loadBoard() {
    try { board = await api('GET', '/api/board'); renderBoard(); } catch (e) { fail(e); }
  }
  async function movePerson(id, crewId) {
    try { board = await api('POST', '/api/board/move-worker', { worker_id: id, crew_id: crewId }); renderBoard(); toast('Moved'); loadAll(true); }
    catch (e) { fail(e); loadBoard(); }
  }
  async function moveJob(id, crewId) {
    try { board = await api('POST', '/api/board/move-job', { job_id: id, crew_id: crewId }); renderBoard(); toast('Job moved'); loadAll(true); }
    catch (e) { fail(e); loadBoard(); }
  }
  let boardStale = false;
  function renderBoard() {
    if (!board) return;
    if (dragging) { boardStale = true; return; } // never swap the DOM under a drag
    boardStale = false;
    const q = $('#b-search').value.trim().toLowerCase();
    const hit = (txt) => q && String(txt || '').toLowerCase().includes(q);
    const crewOpts = (current) => `<option value="pool" ${current == null ? 'selected' : ''}>Pool</option>` + board.crews.map(c => `<option value="${c.id}" ${c.id === current ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    const person = (p, crewId, leaderId) => `<div class="person ${p.id === leaderId ? 'lead' : ''} ${hit(p.name) ? 'hit' : ''}" draggable="true" data-drag="p:${p.id}">
        <span class="dot ${p.on_timer ? 'on' : ''}" title="${p.on_timer ? 'On a running timer' : 'Idle'}"></span>
        <span class="nm">${esc(p.name)}${p.id === leaderId ? ' ★' : ''}</span><span class="small muted">${p.role === 'leader' ? 'L' : 'W'}</span>
        <select data-move-person="${p.id}" aria-label="Move ${esc(p.name)}">${crewOpts(crewId)}</select></div>`;
    const maxLoad = Math.max(1, ...board.crews.map(c => c.load_per_person || 0));
    const jobOpts = (current) => `<option value="none" ${current == null ? 'selected' : ''}>No crew</option>` + board.crews.map(c => `<option value="${c.id}" ${c.id === current ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    const jobMini = (j, crewId) => `<div class="jobmini ${hit(`${j.so_number} ${j.name}`) ? 'hit' : ''}" draggable="${j.running ? 'false' : 'true'}" data-drag="j:${j.id}" title="${j.running ? 'Timer running: stop it before moving this job' : 'Drag to another crew'}">
        ${j.so_number ? `<div class="so">SO# ${esc(j.so_number)}</div>` : ''}
        <div class="jn">${esc(j.name)} ${j.running ? '<span class="small" style="color:var(--orange-light)">● running</span>' : ''}</div>
        <div class="small">${j.progress}% · left ${fmtMin(j.remaining_minutes)}</div>
        <div class="progress"><span style="width:${j.progress}%"></span></div>
        ${j.running ? '' : `<select data-move-job="${j.id}" aria-label="Move job">${jobOpts(crewId)}</select>`}</div>`;
    const chev = App.CHEV;
    // Always visible, folded or not: leader, assigned job, planned/logged, worker count.
    const crewSummary = (c) => {
      const j = c.jobs[0];
      const job = j ? `${j.so_number ? `<b class="sum-so">SO# ${esc(j.so_number)}</b> ` : ''}${esc(j.name)}${c.jobs.length > 1 ? ` <span class="sum-more">+${c.jobs.length - 1} more</span>` : ''}` : '<span class="muted">None</span>';
      return `<dl class="crew-sum">
        <dt>Lead</dt><dd>${c.leader_name ? esc(c.leader_name) : '<span class="muted">None</span>'}</dd>
        <dt>Job</dt><dd>${job}</dd>
        <dt title="Planned / logged time">Plan / Log</dt><dd>${fmtMin(c.planned_minutes)} <span class="muted">/</span> <b class="sum-logged">${fmtMin(c.logged_minutes)}</b></dd>
        <dt>Workers</dt><dd>${c.members.length}</dd></dl>`;
    };

    // ---- Crews & worker pool (each column folds on its own) ----
    $('#board').innerHTML = `
      <div class="col pool" data-crew="pool"><div class="col-plate">
        <div class="col-head" data-fold="bcol-pool">${chev}<h3>Worker Pool</h3><span class="badge">${board.pool.length}</span></div>
        <div class="col-body">
          <div class="stats">Not in any crew</div>
          ${board.pool.map(p => person(p, null, null)).join('') || '<p class="empty">Everyone is in a crew.</p>'}
          ${board.individual_jobs.length ? `<div class="col-section">Jobs without a crew</div>${board.individual_jobs.map(j => jobMini(j, null) + (j.worker_name ? `<div class="small muted" style="margin:-4px 0 6px 6px">→ ${esc(j.worker_name)}</div>` : '')).join('')}` : ''}
        </div>
      </div></div>
      ${board.crews.map(c => `<div class="col" data-crew="${c.id}"><div class="col-plate">
        <div class="col-head" data-fold="bcol-${c.id}">${chev}<h3>${esc(c.name)}</h3><span class="badge" title="Workers in this crew">${c.members.length}</span>${c.jobs.some(j => j.running) ? '<span class="dot on" title="Timer running"></span>' : ''}</div>
        ${crewSummary(c)}
        <div class="col-body">
          <div class="stats">Left: <b>${fmtMin(c.remaining_minutes)}</b>${c.load_per_person != null ? ` · ${fmtMin(c.load_per_person)} per person` : ''}</div>
          <div class="load" title="Remaining work per person"><span style="width:${Math.min(100, ((c.load_per_person || 0) / maxLoad) * 100)}%"></span></div>
          <div class="col-section">People</div>
          ${c.members.map(p => person(p, c.id, c.leader_id)).join('') || '<p class="empty small">Drop people here.</p>'}
          <div class="col-section">Open jobs (${c.jobs.length})</div>
          ${c.jobs.map(j => jobMini(j, c.id)).join('') || '<p class="empty small">No open jobs.</p>'}
        </div>
      </div></div>`).join('')}
      ${board.crews.length ? '' : '<p class="empty">Create a crew to start rebalancing.</p>'}`;

    renderBoardStats();
    renderTimelines(hit);
    App.bindFolds($('#mod-board'));
    $('#count-board').textContent = board.crews.length;
    $('#subtitle-board-crews').textContent = `Crews & worker pool (${board.crews.length} crews, ${board.pool.length} in pool)`;
    $('#subtitle-board-timelines').textContent = `Job timelines (${board.timelines.length} open)`;
    $('#b-updated').textContent = `Live. Updated ${new Date(board.updated_at).toLocaleTimeString()}. Orange dot = on a running timer.`;
  }

  // ---- Stats & charts ----
  function hbar(rows, opts) {
    // rows: [{label, values:[{v, cls, text}]}]; one shared scale, labelled values, legend above.
    const max = Math.max(1, ...rows.flatMap(r => r.values.map(v => v.v || 0)));
    return `${opts.legend ? `<div class="legend">${opts.legend.map(l => `<span><i class="${l.cls}"></i>${esc(l.label)}</span>`).join('')}</div>` : ''}
      <div class="hchart">${rows.map(r => `<div class="hrow"><div class="hlabel" title="${esc(r.label)}">${esc(r.label)}</div><div class="hbars">
        ${r.values.map(v => `<div class="hbar-line" title="${esc(`${r.label}: ${v.text}`)}"><span class="hbar ${v.cls}" style="width:${Math.max(v.v > 0 ? 1.5 : 0, (v.v / max) * 100)}%"></span><span class="hval">${esc(v.text)}</span></div>`).join('')}
      </div></div>`).join('') || '<p class="empty small">No data yet.</p>'}</div>`;
  }
  function renderBoardStats() {
    const s = board.stats;
    const tiles = [
      [s.open_jobs, 'Open jobs', 'teal'], [s.running_jobs, 'Timers running', 'orange'],
      [`${s.people_on_timer}/${s.people_in_crews + s.people_in_pool}`, 'People on a timer', 'orange'], [s.people_in_pool, 'In worker pool', 'teal'],
      [`${s.progress}%`, 'Overall progress', 'teal'], [`${s.done_qty}/${s.total_qty}`, 'Items done (open jobs)', 'teal'],
      [fmtMin(s.planned_minutes), 'Planned', 'teal'], [fmtMin(s.logged_minutes), 'Logged', 'teal'], [fmtMin(s.remaining_minutes), 'Remaining', s.remaining_minutes < 0 ? 'orange' : 'teal'],
      [fmtMin(s.minutes_today), 'Timer time today', 'orange'], [s.items_today, 'Items made today', 'orange'], [s.jobs_done_today, 'Jobs finished today', 'orange'],
      [s.jobs_over_plan, 'Jobs over plan', 'orange'], [s.unassigned_jobs, 'Unassigned jobs', 'orange'],
    ];
    $('#b-kpis').innerHTML = tiles.map(([b, l]) => `<div class="stat"><div class="stat-frame"><div class="stat-in">
      <b class="stat-value">${esc(b)}</b><span class="stat-label">${esc(l)}</span></div></div></div>`).join('');
    $('#b-chart-crew').innerHTML = hbar(board.crews.map(c => ({ label: c.name, values: [
      { v: c.planned_minutes, cls: 'planned', text: `planned ${fmtMin(c.planned_minutes)}` },
      { v: c.logged_minutes, cls: 'logged', text: `logged ${fmtMin(c.logged_minutes)}` }] })),
    { legend: [{ cls: 'planned', label: 'Planned time' }, { cls: 'logged', label: 'Logged time' }] });
    $('#b-chart-load').innerHTML = hbar(board.crews.map(c => ({ label: `${c.name} (${c.members.length} people)`, values: [
      { v: c.load_per_person || 0, cls: 'planned', text: c.load_per_person != null ? `${fmtMin(c.load_per_person)} per person` : 'no people' }] })), {});
    const jobs = [...board.timelines].sort((a, b) => a.progress - b.progress);
    $('#b-chart-progress').innerHTML = hbar(jobs.map(j => ({ label: `${j.so_number ? `SO# ${j.so_number} · ` : ''}${j.name}`, values: [
      { v: j.progress, cls: 'logged', text: `${j.progress}% (${j.done_qty}/${j.total_qty} items)` }] })), {});
  }

  // ---- Job timelines (each job folds on its own) ----
  function renderTimelines(hit) {
    const list = [...board.timelines].sort((a, b) => (b.running - a.running) || (a.created_at - b.created_at));
    const max = Math.max(1, ...list.map(j => Math.max(j.planned_minutes || 0, j.logged_minutes)));
    const track = (planned, logged, scale) => {
      const over = planned != null && logged > planned;
      return `<div class="tl-track" title="Planned ${fmtMin(planned)} · logged ${fmtMin(logged)}">
        <div class="tl-plan" style="width:${((planned || 0) / scale) * 100}%"></div>
        <div class="tl-done ${over ? 'over' : ''}" style="width:${Math.min(100, (logged / scale) * 100)}%"></div></div>`;
    };
    $('#b-timelines').innerHTML = list.length ? `<div class="legend"><span><i class="planned"></i>Planned time</span><span><i class="logged"></i>Logged time</span><span><i class="over"></i>Over plan</span></div>` + list.map(j => `
      <div class="tl-card ${j.running ? 'is-running' : ''} ${hit(`${j.so_number} ${j.name} ${j.crew_name} ${j.worker_name}`) ? 'hit' : ''}">
        <div class="tl-head" data-fold="tl-${j.id}" data-default="folded">${App.CHEV}
          <div class="tl-id">
            <div class="tl-so">${j.so_number ? `SO# ${esc(j.so_number)}` : '<span class="muted">No SO#</span>'}</div>
            <div class="tl-name">${esc(j.name)}</div>
            <div class="tl-crew">${j.crew_name ? `Crew: ${esc(j.crew_name)}` : ''}${j.crew_name && j.worker_name ? ' · ' : ''}${j.worker_name ? `Worker: ${esc(j.worker_name)}` : ''}${!j.crew_name && !j.worker_name ? 'Unassigned' : ''}</div>
          </div>
          <div class="tl-main">${track(j.planned_minutes, j.logged_minutes, max)}
            <div class="tl-nums"><span>${fmtMin(j.logged_minutes)} / ${fmtMin(j.planned_minutes)}</span>
            <b class="${j.remaining_minutes != null && j.remaining_minutes < 0 ? 'neg' : ''}">${j.remaining_minutes == null ? 'no plan' : j.remaining_minutes >= 0 ? `${fmtMin(j.remaining_minutes)} left` : `${fmtMin(-j.remaining_minutes)} over`}</b>
            <span>${j.progress}% · ${j.done_qty}/${j.total_qty} items</span>${j.running ? '<span class="live-tag">● LIVE</span>' : ''}</div>
          </div>
        </div>
        <div class="sub-body tl-body">
          <div class="tl-meta small muted">Created ${fmtDate(j.created_at)} · first timer ${fmtDate(j.first_start)} · last activity ${fmtDate(j.last_activity)} · ${j.runs} timer run${j.runs === 1 ? '' : 's'} · <span class="badge ${j.status}">${statusLabel(j.status)}</span></div>
          ${j.notes ? `<div class="tl-note"><b>Job notes</b>${j.notes_by_name ? ` <span class="small muted">by ${esc(j.notes_by_name)}</span>` : ''}<div>${esc(j.notes)}</div></div>` : ''}
          ${j.items.map(i => {
            const scale = Math.max(1, i.planned_minutes || 0, i.logged_minutes);
            return `<div class="tl-item"><div class="tl-item-name">${esc(i.label)}${i.type ? ` <span class="small muted">${i.type}</span>` : ''}${i.running ? ' <span class="live-tag">● running</span>' : ''}${i.paused ? ' <span class="badge paused-tag">❚❚ paused</span>' : ''}${i.done ? ' <span class="badge done">Done</span>' : ''}</div>
              ${track(i.planned_minutes, i.logged_minutes, scale)}
              <div class="tl-nums small"><span>${i.qty_done}/${i.qty} made</span><span>${fmtMin(i.logged_minutes)} / ${fmtMin(i.planned_minutes)}</span><span>${i.minutes_per_item != null ? `${i.minutes_per_item} min/item` : ''}</span></div>
              ${i.comment ? `<div class="tl-comment">💬 ${esc(i.comment)}${i.comment_by_name ? ` <span class="small muted">· ${esc(i.comment_by_name)}</span>` : ''}</div>` : ''}</div>`;
          }).join('')}
          ${j.history.length ? `<details class="tl-history"><summary>History log (${j.history.length} most recent)</summary>${App.historyList ? App.historyList(j.history) : ''}</details>` : ''}
        </div>
      </div>`).join('') : '<p class="empty">No open jobs.</p>';
  }

  // =================== WEEKLY REPORTS ===================
  let weekly = null;
  function bindWeekly() {
    $('#wk-generate').onclick = async () => {
      const b = $('#wk-generate');
      try {
        b.disabled = true;
        const r = await api('POST', '/api/reports/weekly', { week_start: $('#wk-week').value });
        toast(`Weekly report saved (${weekLabel(r.week_start, r.week_end)})`);
        await loadWeekly();
        window.open(`/report?id=${r.id}`, '_blank', 'noopener');
      } catch (err) { fail(err); } finally { b.disabled = false; }
    };
    loadWeekly();
  }
  const weekLabel = (a, b) => {
    const f = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });
    return `${f(a)} – ${f(b)}, ${b.slice(0, 4)}`;
  };
  const addDaysStr = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  async function loadWeekly() {
    try { weekly = await api('GET', '/api/reports/weekly'); } catch (err) { return fail(err); }
    const sel = $('#wk-week'), keep = sel.value;
    const weeks = [...Array(16)].map((_, i) => addDaysStr(weekly.this_week, -7 * i));
    sel.innerHTML = weeks.map((w, i) => `<option value="${w}">${weekLabel(w, addDaysStr(w, 6))}${i === 0 ? ' (this week, so far)' : i === 1 ? ' (last week)' : ''}</option>`).join('');
    sel.value = keep && weeks.includes(keep) ? keep : weekly.last_week;
    $('#count-weekly').textContent = weekly.reports.length;
    $('#subtitle-weekly-list').textContent = `Saved weekly reports (${weekly.reports.length})`;
    $('#wk-list').innerHTML = weekly.reports.length ? `<div class="table-scroll"><table class="list"><thead><tr><th>Week</th><th>Generated</th><th>By</th><th>Timer time</th><th>Items made</th><th>Jobs finished</th><th></th></tr></thead><tbody>
      ${weekly.reports.map(r => `<tr><td><b>${esc(weekLabel(r.week_start, r.week_end))}</b></td><td>${fmtDate(r.created_at)}</td><td>${esc(r.created_by_name || '-')}</td>
        <td>${fmtMin(r.timer_minutes)}</td><td>${r.items_made ?? '-'}</td><td>${r.jobs_completed ?? '-'}</td>
        <td class="row-actions"><div class="row-acts"><a class="btn sm ghost" href="/report?id=${r.id}" target="_blank" rel="noopener">Open</a>
          <a class="btn sm" href="/report?id=${r.id}&print=1" target="_blank" rel="noopener">🖨 Print</a></div></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="empty">No weekly reports yet. Pick a week and press Generate.</p>';
  }

  // =================== COLOR SCHEMES ===================
  const CS = { custom: [], active: null, editing: null, previewing: false };
  const swatches = (c) => `<span class="swatches">${WCTheme.KEYS.map(k => `<i style="background:${c[k]}" title="${WCTheme.LABELS[k]} ${c[k]}"></i>`).join('')}</span>`;
  const sameColors = (a, b) => a && b && WCTheme.KEYS.every(k => String(a[k]).toLowerCase() === String(b[k]).toLowerCase());
  function isActive(id, colors) {
    const a = CS.active;
    if (!a) return id === 'wirecrew-teal';
    return a.id === id && (!a.colors || !colors || sameColors(a.colors, colors));
  }
  function schemeCard(s, custom) {
    const on = isActive(custom ? `custom-${s.id}` : s.id, s.colors);
    const mode = WCTheme.isDark(s.colors) ? 'Dark' : 'Light';
    return `<div class="scheme-card${on ? ' on' : ''}" data-scheme="${custom ? `custom-${s.id}` : s.id}">
      <div class="scheme-mini" style="background:${s.colors.bg}">
        <span class="mini-bar" style="background:${WCTheme.mix(s.colors.primary, '#000000', 0.6)}"><b style="background:${s.colors.accent}"></b></span>
        <span class="mini-card" style="background:${s.colors.surface};color:${s.colors.text}">Aa<b style="background:${s.colors.primary}"></b><b style="background:${s.colors.accent}"></b></span>
      </div>
      <div class="scheme-info"><b>${esc(s.name)}</b>${on ? '<span class="badge in-use">IN USE</span>' : ''}
        <span class="small muted">${esc(s.note || (custom ? `${mode} · by ${s.created_by_name || 'admin'}` : mode))}</span>${swatches(s.colors)}</div>
      <div class="row-acts">
        ${on ? '' : `<button type="button" class="btn sm primary" data-cs-use>Use</button>`}
        <button type="button" class="btn sm ghost" data-cs-copy>${custom ? 'Edit' : 'Copy & edit'}</button>
        ${custom && !on ? '<button type="button" class="btn sm danger" data-cs-del>Delete</button>' : ''}
      </div></div>`;
  }
  function findScheme(key) {
    if (key.startsWith('custom-')) { const c = CS.custom.find(x => `custom-${x.id}` === key); return c && { ...c, key, custom: true }; }
    const p = WCTheme.PRESETS.find(x => x.id === key); return p && { ...p, key };
  }
  function renderSchemes() {
    $('#cs-presets').innerHTML = WCTheme.PRESETS.map(p => schemeCard(p, false)).join('');
    $('#cs-custom').innerHTML = CS.custom.length ? CS.custom.map(c => schemeCard(c, true)).join('')
      : '<p class="empty">No schemes of your own yet. Use "Create your own scheme" below, or press "Copy &amp; edit" on any scheme.</p>';
    $('#count-colors').textContent = WCTheme.PRESETS.length + CS.custom.length;
  }
  async function useScheme(s) {
    const theme = { id: s.key, name: s.name, colors: s.colors };
    try {
      const r = await api('PUT', '/api/theme', theme);
      CS.active = r.theme; CS.previewing = false; $('#cs-cancel').hidden = true;
      WCTheme.use(r.theme);
      toast(`Color scheme "${s.name}" is now used on every device`);
      renderSchemes();
    } catch (err) { fail(err); }
  }
  function formColors() {
    const c = {};
    WCTheme.KEYS.forEach(k => { c[k] = $(`#cs-${k}`).value.toLowerCase(); });
    return c;
  }
  function fillForm(name, colors, editingId) {
    CS.editing = editingId || null;
    $('#cs-name').value = name || '';
    WCTheme.KEYS.forEach(k => { $(`#cs-${k}`).value = colors[k]; $(`#cs-${k}-hex`).value = colors[k]; });
    $('#subtitle-colors-editor').textContent = editingId ? `Edit scheme: ${name}` : 'Create your own scheme';
    $('#cs-save-only').textContent = editingId ? 'Save changes' : 'Save';
    formChanged();
  }
  function formChanged() {
    const c = formColors();
    const ratio = WCTheme.contrast(c.text, c.surface), ratioBg = WCTheme.contrast(c.text, c.bg);
    const warn = $('#cs-warn');
    if (ratio < 4.5 || ratioBg < 3) {
      warn.className = 'small warn-note';
      warn.textContent = `Text may be hard to read (contrast ${ratio.toFixed(1)}:1 on cards). Pick a lighter or darker text color.`;
    } else { warn.className = 'small muted'; warn.textContent = `Readability looks good (text contrast ${ratio.toFixed(1)}:1). ${WCTheme.isDark(c) ? 'Dark' : 'Light'} scheme.`; }
    const v = WCTheme.derive(c).vars;
    $('#cs-preview').innerHTML = `<div class="pv" style="background:${c.bg};color:${v.ink}">
      <div class="pv-top" style="background:linear-gradient(90deg, ${v.deepest}, ${v['teal-900']})"><b style="color:#fff">WIRECREW</b><span class="pv-tag" style="background:${v['aplate-2']};color:${v['on-accent']}">Assemble the Crew. Power the Wire.</span></div>
      <div class="pv-body"><div class="pv-card" style="background:${c.surface};border-color:${v.line}">
        <div class="pv-head" style="background:linear-gradient(90deg, ${v['modhead-1']}, ${v['modhead-2']});color:${v['on-modhead']};border-bottom:2px solid ${c.accent}">MODULE TITLE</div>
        <div style="padding:10px 12px"><div style="color:${v.head};font-weight:700">Heading text</div><div style="color:${v.muted}">Secondary text</div>
          <div class="pv-field" style="background:${v.field};border-color:${v.line};color:${v.placeholder}">Input field</div>
          <span class="pv-btn" style="background:${v['teal-600']};color:${v['on-plate']}">Button</span> <span class="pv-btn" style="background:${c.accent};color:${v['on-accent']}">Save</span> <a style="color:${v['accent-text']}">Link</a></div></div>
        <div class="pv-plate" style="background:repeating-linear-gradient(135deg, ${v['plate-1']} 0 10px, ${v['plate-2']} 10px 20px);color:${v['on-plate']}"><b>CREW CARD</b><small style="color:${v['on-plate-soft']}">Lead · 3 workers</small></div>
        <div class="pv-plate" style="background:repeating-linear-gradient(135deg, ${v['aplate-1']} 0 10px, ${v['aplate-2']} 10px 20px);color:${v['on-accent']}"><b>WORKER POOL</b><small>2 people</small></div>
      </div></div>`;
    if (CS.previewing) WCTheme.apply({ id: 'preview', name: 'Preview', colors: c });
  }
  function stopPreview() {
    CS.previewing = false; $('#cs-cancel').hidden = true;
    WCTheme.apply(CS.active);
  }
  async function saveForm(andUse) {
    const name = $('#cs-name').value.trim();
    if (!name) { $('#cs-name').focus(); return fail(new Error('Give the color scheme a name')); }
    const colors = formColors();
    try {
      const r = CS.editing ? await api('PUT', `/api/schemes/${CS.editing}`, { name, colors }) : await api('POST', '/api/schemes', { name, colors });
      toast(CS.editing ? `Scheme "${name}" updated` : `Scheme "${name}" saved`);
      await loadSchemes();
      if (CS.editing && CS.active && CS.active.id === `custom-${r.id}`) { CS.active = { ...CS.active, name, colors }; WCTheme.use(CS.active); }
      if (andUse) await useScheme({ key: `custom-${r.id}`, name, colors });
      else if (CS.previewing) stopPreview();
      fillForm(name, colors, r.id);
      renderSchemes();
    } catch (err) { fail(err); }
  }
  async function loadSchemes() {
    try {
      const [list, t] = await Promise.all([api('GET', '/api/schemes'), api('GET', '/api/theme')]);
      CS.custom = list; CS.active = t.theme;
    } catch (err) { return fail(err); }
    if (!CS.touched && !CS.editing) fillForm('', (CS.active && CS.active.colors) || WCTheme.PRESETS[0].colors, null);
    renderSchemes();
  }
  function bindColors() {
    const cur = (CS.active && CS.active.colors) || WCTheme.PRESETS[0].colors;
    fillForm('', cur, null);
    $('#cs-form').addEventListener('input', (e) => {
      const k = e.target.dataset.key, h = e.target.dataset.hex;
      if (k) $(`#cs-${k}-hex`).value = e.target.value;
      if (h) { let val = e.target.value.trim(); if (!val.startsWith('#')) val = '#' + val; if (/^#[0-9a-fA-F]{6}$/.test(val)) $(`#cs-${h}`).value = val.toLowerCase(); else return; }
      if (k || h) { CS.touched = true; formChanged(); }
    });
    $('#cs-form').onsubmit = (e) => { e.preventDefault(); saveForm(true); };
    $('#cs-save-only').onclick = () => saveForm(false);
    $('#cs-preview-btn').onclick = () => { CS.previewing = true; $('#cs-cancel').hidden = false; formChanged(); toast('Previewing on this screen only. Save & use to apply everywhere.'); };
    $('#cs-cancel').onclick = stopPreview;
    $('#cs-new').onclick = () => { if (CS.previewing) stopPreview(); fillForm('', (CS.active && CS.active.colors) || WCTheme.PRESETS[0].colors, null); };
    $('#mod-colors').addEventListener('click', async (e) => {
      const card = e.target.closest('[data-scheme]');
      if (!card) return;
      const s = findScheme(card.dataset.scheme);
      if (!s) return;
      if (e.target.closest('[data-cs-use]')) return useScheme(s);
      if (e.target.closest('[data-cs-copy]')) {
        fillForm(s.custom ? s.name : `${s.name} (copy)`, s.colors, s.custom ? s.id : null);
        const sub = $('#sub-colors-editor');
        if (sub.classList.contains('folded')) sub.querySelector('.sub-head').click();
        sub.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (e.target.closest('[data-cs-del]')) {
        if (!(await App.confirm(`Delete the color scheme "${s.name}"?`, 'Delete'))) return;
        try { await api('DELETE', `/api/schemes/${s.id}`, {}); toast('Scheme deleted'); if (CS.editing === s.id) fillForm('', s.colors, null); loadSchemes(); } catch (err) { fail(err); }
      }
    });
    loadSchemes();
  }

  // =================== TIMERS ===================
  let timers = [];
  function bindTimers() {
    App.on('timers-open', loadTimers);
    $('#t-filter').onchange = loadTimers;
    $('#t-search').oninput = renderTimers;
    App.every(10000, () => { if (!document.hidden && !$('#mod-timers').classList.contains('folded')) loadTimers(); });
  }
  async function loadTimers() {
    try { timers = await api('GET', `/api/timers?status=${$('#t-filter').value}`); renderTimers(); } catch (e) { fail(e); }
  }
  function renderTimers() {
    const q = $('#t-search').value.trim().toLowerCase();
    const list = timers.filter(r => !q || `${r.job_name} ${r.so_number} ${r.crew_name || ''} ${r.worker_name || ''} ${r.fixture_name} ${r.participants.map(p => p.name).join(' ')}`.toLowerCase().includes(q));
    $('#count-timers').textContent = timers.filter(r => !r.ended_at).length;
    if (!list.length) { $('#t-list').innerHTML = '<p class="empty">No timers yet.</p>'; return; }
    $('#t-list').innerHTML = `<div class="table-scroll"><table class="list"><thead><tr><th>Status</th><th>Job</th><th>Fixture</th><th>Crew / Worker</th><th>People</th><th>Started</th><th>Minutes</th><th>Qty</th><th>Min/item</th><th>Notes</th></tr></thead><tbody>
      ${list.map(r => `<tr><td>${r.ended_at ? '<span class="badge">Done</span>' : '<span class="badge in_progress">● Running</span>'}</td>
        <td><b>${esc(r.job_name)}</b><div class="small mono">${esc(r.so_number || '')}</div></td><td>${esc(fixLabel(r))}</td>
        <td>${esc(r.crew_name || r.worker_name || '-')}<div class="small muted">by ${esc(r.started_by_name)}</div></td>
        <td class="small">${r.participants.map(p => `${esc(p.name)}${p.left_at && r.ended_at && p.left_at < r.ended_at ? ' (moved)' : ''}`).join(', ')}</td>
        <td class="small">${fmtDate(r.started_at)}</td><td>${fmtMin(r.minutes)}</td><td>${r.qty_completed ?? '-'}</td><td><b>${r.minutes_per_item ?? '-'}</b></td>
        <td class="small">${esc(r.notes || '')}${r.photo ? ` <a href="/api/photos/${esc(r.photo)}" target="_blank" rel="noopener">photo</a>` : ''}</td></tr>`).join('')}
      </tbody></table></div>`;
  }

  // =================== REPORTS ===================
  function bindReports() {
    App.on('reports-open', loadReports);
    $('#r-days').onchange = loadReports;
  }
  async function loadReports() {
    try {
      const r = await api('GET', `/api/reports/rollups?days=${$('#r-days').value}`);
      const dayCols = r.days.slice(-14);
      $('#count-reports').textContent = r.per_worker.length;
      $('#r-body').innerHTML = `
        <h3 style="color:var(--head);margin:4px 0 8px">Minutes per item by fixture <span class="small muted" style="font-weight:400">(all history: session minutes ÷ items completed)</span></h3>
        ${r.per_fixture.length ? `<div class="table-scroll"><table class="list"><thead><tr><th>Fixture</th><th>Min per item</th><th>Items made</th><th>Runs</th></tr></thead><tbody>
          ${r.per_fixture.map(f => `<tr><td>${esc(fixLabel(f))}</td><td><b>${f.avg_minutes}</b></td><td>${f.total_qty}</td><td>${f.runs}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">No completed timers yet.</p>'}
        <h3 style="color:var(--head);margin:18px 0 8px">Per person <span class="small muted" style="font-weight:400">(time counts for every person on the crew while the timer runs)</span></h3>
        ${r.per_worker.length ? `<div class="table-scroll"><table class="list"><thead><tr><th>Person</th><th>Total time</th><th>Items credited</th><th>Min per item</th></tr></thead><tbody>
          ${r.per_worker.map(w => `<tr><td>${esc(w.name)}</td><td>${fmtMin(w.minutes)}</td><td>${w.items}</td><td><b>${w.minutes_per_item ?? '-'}</b></td></tr>`).join('')}</tbody></table></div>
        <h3 style="color:var(--head);margin:18px 0 8px">Daily rollup (minutes)</h3>
        <div class="table-scroll"><table class="list heat"><thead><tr><th>Person</th>${dayCols.map(d => `<th>${d.slice(5)}</th>`).join('')}</tr></thead><tbody>
          ${r.per_worker.map(w => `<tr><td>${esc(w.name)}</td>${dayCols.map(d => `<td class="v">${w.daily[d] ? Math.round(w.daily[d]) : ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
        <h3 style="color:var(--head);margin:18px 0 8px">Weekly rollup (weeks start Monday)</h3>
        <div class="table-scroll"><table class="list heat"><thead><tr><th>Person</th>${r.weeks.map(d => `<th>${d}</th>`).join('')}</tr></thead><tbody>
          ${r.per_worker.map(w => `<tr><td>${esc(w.name)}</td>${r.weeks.map(d => `<td class="v">${w.weekly[d] ? fmtMin(w.weekly[d]) : ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
        <p class="small muted">Time zone: ${esc(r.timezone)}</p>` : '<p class="empty">No logged time in this period.</p>'}`;
    } catch (e) { fail(e); }
  }
})();
