'use strict';
/* WIRECREW TV dashboard: planned vs completed timeline, readable across the shop */
(function () {
  const { esc, $, api, fmtMin, fixLabel } = App;

  App.routes['/tv'] = function () {
    document.body.classList.add('tv-mode');
    $('#root').innerHTML = `<div class="tv">
      <div class="tv-head">${App.LOGO}<div><h1>WIRECREW <span style="font-size:16px;letter-spacing:.03em;font-weight:500;color:var(--teal-200)">by Picasso Lighting</span></h1><div class="tag">${App.TAGLINE}</div></div>
        <div class="clock" id="tv-clock"></div>
        <a href="/admin" data-link class="btn ghost sm" style="margin-left:16px">Exit</a></div>
      <div class="tv-legend"><span><i style="background:var(--teal-600)"></i>Planned time</span><span><i style="background:var(--orange)"></i>Completed time</span><span><i style="background:#ff4f2e"></i>Over plan</span></div>
      <div id="tv-body"><p>Loading…</p></div>
      <div class="ticker"><div class="ticker-inner" id="tv-ticker"></div></div>
    </div>`;
    const clock = () => { const c = $('#tv-clock'); if (c) c.textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
    clock();
    App.every(1000, clock);
    load();
    App.every(10000, load);
  };

  async function load() {
    let d;
    try { d = await api('GET', '/api/tv'); } catch (e) { const b = $('#tv-body'); if (b && e.network) b.insertAdjacentHTML('afterbegin', '<p style="color:var(--orange)">Connection lost, retrying…</p>'); return; }
    const body = $('#tv-body');
    if (!body) return;
    const groups = new Map();
    for (const c of d.board.crews) groups.set(`c${c.id}`, { title: c.name, sub: `${c.members.length} people${c.leader_name ? ` · lead ${c.leader_name}` : ''}`, jobs: [] });
    for (const j of d.jobs) {
      const key = j.crew_id ? `c${j.crew_id}` : 'solo';
      if (!groups.has(key)) groups.set(key, { title: j.crew_id ? j.crew_name : 'Individual jobs', sub: '', jobs: [] });
      groups.get(key).jobs.push(j);
    }
    const all = [...groups.values()].filter(g => g.jobs.length);
    const maxMin = Math.max(1, ...d.jobs.map(j => Math.max(j.planned_minutes || 0, j.logged_minutes)));
    body.innerHTML = all.length ? all.map(g => {
      const planned = g.jobs.reduce((s, j) => s + (j.planned_minutes || 0), 0);
      const logged = g.jobs.reduce((s, j) => s + j.logged_minutes, 0);
      return `<div class="tv-group"><h2>${esc(g.title)} <small>${esc(g.sub)} · planned ${fmtMin(planned)} · done ${fmtMin(logged)} · left ${fmtMin(planned - logged)}</small></h2>
        ${g.jobs.map(j => {
          const p = ((j.planned_minutes || 0) / maxMin) * 100;
          const l = (j.logged_minutes / maxMin) * 100;
          const over = j.planned_minutes != null && j.logged_minutes > j.planned_minutes;
          return `<div class="gantt-row"><div class="label">${j.so_number ? `<div class="tv-so">SO# ${esc(j.so_number)}${j.running ? '<span class="live">LIVE</span>' : ''}</div>` : ''}<b>${esc(j.name)}${!j.so_number && j.running ? '<span class="live">LIVE</span>' : ''}</b><span>${j.done_qty}/${j.total_qty} items · ${j.progress}%</span></div>
            <div class="gantt-track"><div class="gantt-plan" style="width:${p}%"></div><div class="gantt-done ${over ? 'over' : ''}" style="width:${Math.min(100, l)}%"></div></div>
            <div class="nums">${fmtMin(j.logged_minutes)} / ${fmtMin(j.planned_minutes)}<br><span class="rem">${j.remaining_minutes != null ? (j.remaining_minutes >= 0 ? `${fmtMin(j.remaining_minutes)} left` : `${fmtMin(-j.remaining_minutes)} over`) : 'no plan'}</span></div></div>`;
        }).join('')}</div>`;
    }).join('') : '<p style="font-size:26px;color:var(--teal-200)">No open jobs right now.</p>';

    const bits = [];
    for (const r of d.running) bits.push(`● ${r.crew_name || r.worker_name}: ${r.job_name} / ${fixLabel(r)} running ${fmtMin(r.minutes)}`);
    for (const j of d.jobs) bits.push(`${j.name}${j.so_number ? ` (SO# ${j.so_number})` : ''}: ${j.done_qty}/${j.total_qty} done · ${j.remaining_minutes != null ? `${fmtMin(j.remaining_minutes)} left` : `${fmtMin(j.logged_minutes)} logged`}`);
    const t = $('#tv-ticker');
    const html = (bits.length ? bits : ['WIRECREW by Picasso Lighting · Assemble the Crew. Power the Wire.']).map(b => `<span>${esc(b)}</span>`).join('');
    if (t.dataset.html !== html) { t.innerHTML = html; t.dataset.html = html; t.style.animationDuration = `${Math.max(30, bits.length * 9)}s`; }
  }
})();
