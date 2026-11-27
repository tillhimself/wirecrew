'use strict';
/* WIRECREW printable weekly report: black & white, ink-saving */
(function () {
  const { esc, $, api, fmtMin } = App;
  const dmy = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const longDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const when = (ms) => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const status = (s) => App.statusLabel(s);

  App.routes['/report'] = async function () {
    if (App.user.role !== 'admin') return App.route('/tablet');
    document.body.classList.add('report-mode');
    const root = $('#root');
    root.innerHTML = '<div class="rpt"><p>Loading report…</p></div>';
    const q = new URLSearchParams(location.search);
    let r;
    try { r = await api('GET', `/api/reports/weekly/${Number(q.get('id'))}`); }
    catch (e) { root.innerHTML = `<div class="rpt"><p>Could not load this report: ${esc(e.message)}</p><p><a href="/admin">Back to the dashboard</a></p></div>`; return; }
    const s = r.summary;
    const table = (head, rows, cls = '') => rows.length
      ? `<table class="rpt-t ${cls}"><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(c => `<tr>${c.map(v => `<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table>`
      : '<p class="rpt-empty">Nothing recorded this week.</p>';
    root.innerHTML = `<div class="rpt">
      <div class="rpt-bar no-print"><a href="/admin" class="btn ghost sm">← Dashboard</a><span class="grow"></span><button class="btn primary" id="rpt-print">🖨 Print</button></div>
      <header class="rpt-head">
        <div><div class="rpt-brand">WIRECREW <span>by Picasso Lighting</span></div>
          <h1>Weekly Report</h1>
          <div class="rpt-week">${longDate(r.week_start)} – ${longDate(r.week_end)}</div></div>
        <div class="rpt-meta">Report #${r.id}<br>Generated ${when(r.created_at)}${r.created_by_name ? `<br>by ${esc(r.created_by_name)}` : ''}<br>Time zone: ${esc(r.timezone)}</div>
      </header>

      <section><h2>Summary</h2>
        <div class="rpt-sum">
          ${[[fmtMin(s.timer_minutes), 'Timer time'], [s.items_made, 'Items made'], [s.minutes_per_item != null ? `${s.minutes_per_item} min` : '-', 'Avg. time per item'],
            [s.jobs_completed, 'Jobs finished'], [s.jobs_worked, 'Jobs worked on'], [s.jobs_created, 'Jobs created'],
            [s.people_worked, 'People on timers'], [s.timer_sessions, 'Timer sessions'], [`${s.pauses} / ${s.resets}`, 'Pauses / resets']]
            .map(([v, l]) => `<div><b>${esc(v)}</b><span>${l}</span></div>`).join('')}
        </div></section>

      <section><h2>Crews</h2>
        ${table(['Crew', 'Timer time', 'Items made', 'Jobs worked'], r.crews.map(c => [`<b>${esc(c.name)}</b>`, fmtMin(c.minutes), c.items, c.jobs]))}</section>

      <section><h2>People: time on timers by day</h2>
        ${table(['Name', ...r.days.map(d => dmy(d)), 'Total'], r.people.map(p => [`<b>${esc(p.name)}</b>`, ...r.days.map(d => p.daily[d] ? fmtMin(p.daily[d]) : '·'), `<b>${fmtMin(p.minutes)}</b>`]), 'rpt-days')}</section>

      <section><h2>Jobs</h2>
        ${table(['SO#', 'Job', 'Assigned to', 'Status', 'Planned', 'Logged (all)', 'This week', 'Items this week', 'Progress'],
          r.jobs.map(j => [`<b class="rpt-so">${esc(j.so_number || '-')}</b>`, esc(j.name), esc(j.assigned || '-'),
            `${status(j.status)}${j.completed_at ? `<br><small>${when(j.completed_at)}</small>` : ''}`, fmtMin(j.planned_minutes),
            `${fmtMin(j.logged_total)}${j.over_plan ? ' <b>(over)</b>' : ''}`, fmtMin(j.logged_week), j.items_week, `${j.done_qty}/${j.total_qty} (${j.progress}%)`]))}</section>

      <section><h2>Fixtures: time per item</h2>
        ${table(['Fixture', 'Timer time', 'Items made', 'Actual min / item', 'Admin min / item'],
          r.fixtures.map(f => [`<b>${esc(f.label)}</b>`, fmtMin(f.minutes), f.items, f.min_per_item ?? '-', f.admin_time ?? '-']))}</section>

      <section><h2>Timer resets</h2>
        ${table(['When', 'Who', 'Job', 'Fixture', 'Time reset'], r.resets.map(x => [when(x.at), esc(x.user || '-'), esc(x.job), esc(x.fixture || '-'), fmtMin(x.minutes)]))}
        <p class="rpt-note">Reset time is kept in the database but not counted in the totals above.</p></section>

      <footer class="rpt-foot">WIRECREW by Picasso Lighting · Weekly Report #${r.id} · ${longDate(r.week_start)} – ${longDate(r.week_end)}</footer>
    </div>`;
    $('#rpt-print').onclick = () => window.print();
    if (q.get('print') === '1') setTimeout(() => window.print(), 400);
  };
})();
