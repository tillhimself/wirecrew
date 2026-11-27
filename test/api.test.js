'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../src/app');

let server, base, app, dir;
const PGURL = process.env.TEST_DATABASE_URL || '';

class Client {
  constructor() { this.cookie = ''; }
  async req(method, url, body, csv) {
    const headers = {};
    if (this.cookie) headers.cookie = this.cookie;
    let payload;
    if (body !== undefined) {
      headers['content-type'] = csv ? 'text/csv' : 'application/json';
      payload = csv ? body : JSON.stringify(body);
    }
    const res = await fetch(base + url, { method, headers, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data };
  }
  get(u) { return this.req('GET', u); }
  post(u, b) { return this.req('POST', u, b ?? {}); }
  put(u, b) { return this.req('PUT', u, b); }
  del(u, b) { return this.req('DELETE', u, b ?? {}); }
  async login(username, password) {
    const r = await this.post('/api/login', { username, password });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data.user;
  }
}
const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, `HTTP ${r.status}: ${JSON.stringify(r.data)}`); return r.data; };

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wirecrew-test-'));
  if (PGURL) {
    const pg = require('pg');
    const c = new pg.Client({ connectionString: PGURL });
    await c.connect();
    await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await c.end();
  }
  app = createApp({ dataDir: dir, databaseUrl: PGURL, adminUsername: 'admin', adminPassword: 'admin-pass-1', quiet: true });
  await app.locals.ready;
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { if (server.listening) server.close(); if (app) await app.locals.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const DB = () => app.locals.db();

const A = new Client();
const S = {}; // shared state

test('health and branding', async () => {
  const r = ok(await new Client().get('/api/health'));
  assert.equal(r.app, 'WIRECREW');
  assert.equal(r.version, '2.0.0');
  const html = (await new Client().get('/')).data;
  assert.match(html, /WIRECREW by Picasso Lighting/);
  assert.doesNotMatch(html, /\bWC\b/);
});

test('auth: rejects anonymous and bad password; admin signs in', async () => {
  assert.equal((await new Client().get('/api/workers')).status, 401);
  assert.equal((await new Client().post('/api/login', { username: 'admin', password: 'nope' })).status, 401);
  const u = await A.login('admin', 'admin-pass-1');
  assert.equal(u.role, 'admin');
});

test('csrf guard: form-encoded posts are refused', async () => {
  const res = await fetch(base + '/api/workers', { method: 'POST', headers: { cookie: A.cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=x&role=worker' });
  assert.equal(res.status, 415);
});

test('workers: create with generated credentials, edit name and role', async () => {
  const r = ok(await A.post('/api/workers', { name: 'Maria Lopez', role: 'leader' }));
  assert.match(r.credentials.username, /^maria\d{3}$/);
  assert.equal(r.credentials.password.length, 8);
  S.leader = { id: r.worker.id, ...r.credentials };
  const w1 = ok(await A.post('/api/workers', { name: 'Tom Hill', role: 'worker' }));
  const w2 = ok(await A.post('/api/workers', { name: 'Ana Ruiz', role: 'worker' }));
  const w3 = ok(await A.post('/api/workers', { name: 'Solo Sam', role: 'worker' }));
  const l2 = ok(await A.post('/api/workers', { name: 'Leo Grant', role: 'leader' }));
  S.w1 = { id: w1.worker.id, ...w1.credentials };
  S.w2 = { id: w2.worker.id, ...w2.credentials };
  S.solo = { id: w3.worker.id, ...w3.credentials };
  S.leader2 = { id: l2.worker.id, ...l2.credentials };
  assert.equal((await A.post('/api/workers', { name: '', role: 'worker' })).status, 400);
  assert.equal((await A.post('/api/workers', { name: 'X', role: 'admin' })).status, 400);
  const upd = ok(await A.put(`/api/workers/${S.w2.id}`, { name: 'Ana Ruiz-Diaz', role: 'worker' }));
  assert.equal(upd.name, 'Ana Ruiz-Diaz');
  const list = ok(await A.get('/api/workers'));
  assert.equal(list.length, 5);
  assert.ok(list.find(w => w.id === S.leader.id).temp_password, 'admin sees initial password');
});

test('person changes their own username and password', async () => {
  const c = new Client();
  const u = await c.login(S.solo.username, S.solo.password);
  assert.equal(u.must_change_password, true);
  assert.equal((await c.post('/api/me/credentials', { current_password: 'wrong', new_password: 'abcdef' })).status, 400);
  const r = ok(await c.post('/api/me/credentials', { current_password: S.solo.password, new_username: 'sam.solo', new_password: 'mysecret1' }));
  assert.equal(r.user.username, 'sam.solo');
  assert.equal(r.user.must_change_password, false);
  S.solo.username = 'sam.solo'; S.solo.password = 'mysecret1';
  await new Client().login('sam.solo', 'mysecret1');
  const list = ok(await A.get('/api/workers'));
  assert.equal(list.find(w => w.id === S.solo.id).temp_password, null, 'admin no longer sees it');
});

test('admin resets credentials', async () => {
  const r = ok(await A.post(`/api/workers/${S.leader2.id}/credentials`, { username: 'leo.lead', generate_password: true }));
  assert.equal(r.username, 'leo.lead');
  assert.ok(r.password);
  S.leader2.username = r.username; S.leader2.password = r.password;
  await new Client().login('leo.lead', r.password);
  assert.equal((await A.post(`/api/workers/${S.leader2.id}/credentials`, { username: S.leader.username })).status, 400, 'duplicate username');
});

test('crews: create, leader is a member, one crew per person', async () => {
  const c = ok(await A.post('/api/crews', { name: 'Crew A', leader_id: S.leader.id, member_ids: [S.w1.id, S.w2.id] }));
  S.crewA = c.id;
  assert.equal(c.members.length, 3);
  assert.equal(c.leader_id, S.leader.id);
  const c2 = ok(await A.post('/api/crews', { name: 'Crew B', leader_id: S.leader2.id, member_ids: [] }));
  S.crewB = c2.id;
  assert.equal((await A.post('/api/crews', { name: 'crew a' })).status, 400, 'duplicate name');
  assert.equal((await A.post('/api/crews', { name: 'Crew C', leader_id: S.w1.id })).status, 400, 'worker cannot lead');
  assert.equal((await A.post('/api/crews', { name: 'Crew D', leader_id: S.leader.id })).status, 400, 'leader already leads');
  const assignable = ok(await A.get('/api/jobs/assignable-workers'));
  assert.deepEqual(assignable.map(a => a.id), [S.solo.id], 'only people not in a crew');
});

test('fixtures: fields, validation, IND or RUN', async () => {
  const f1 = ok(await A.post('/api/fixtures', { name: 'Linear Pendant', size: '4ft', ind: true, run: false, mounting_type: 'Pendant', time_per_item: 12 }));
  const f2 = ok(await A.post('/api/fixtures', { name: 'Round Downlight', size: '6in', run: true, mounting_type: 'recessed' }));
  assert.equal(f2.mounting_type, 'Recessed');
  assert.equal(f2.time_per_item, null);
  S.f1 = f1.id; S.f2 = f2.id;
  assert.equal((await A.post('/api/fixtures', { name: 'Bad', ind: true, run: true })).status, 400);
  assert.equal((await A.post('/api/fixtures', { name: 'Bad', mounting_type: 'Ceiling' })).status, 400);
  assert.equal((await A.post('/api/fixtures', { name: '' })).status, 400);
  assert.equal((await A.post('/api/fixtures', { name: 'Neg', time_per_item: -3 })).status, 400);
  const upd = ok(await A.put(`/api/fixtures/${S.f2}`, { name: 'Round Downlight', size: '6in', run: true, mounting_type: 'Recessed', time_per_item: 5 }));
  assert.equal(upd.time_per_item, 5);
});

test('fixtures: lens presets, add new lens, archive, delete', async () => {
  const lenses = ok(await A.get('/api/fixtures/lenses'));
  assert.deepEqual(lenses.presets, ['FLUSH', 'REGRESSED', 'DROPPED', 'BATWING', 'ASYMMETRIC', 'STRETCH', 'CUSTOM']);
  const a = ok(await A.post('/api/fixtures', { name: 'Linear Pendant', size: '8ft', lens: 'batwing' }));
  assert.equal(a.lens, 'BATWING');
  const b = ok(await A.post('/api/fixtures', { name: 'Wall Washer', size: '2ft', lens: 'wall  wash' }));
  assert.equal(b.lens, 'WALL WASH');
  assert.ok(ok(await A.get('/api/fixtures/lenses')).custom.includes('WALL WASH'), 'new lens is remembered');
  assert.equal((await new Client().post('/api/fixtures', { name: 'X' })).status, 401);
  const arch = ok(await A.post(`/api/fixtures/${a.id}/archive`, { archived: true }));
  assert.equal(arch.archived, true);
  assert.equal(ok(await A.post(`/api/fixtures/${a.id}/archive`, { archived: false })).archived, false);
  ok(await A.req('DELETE', `/api/fixtures/${b.id}`, {}));
  assert.ok(!ok(await A.get('/api/fixtures')).some(f => f.id === b.id));
  assert.equal((await A.req('DELETE', `/api/fixtures/${b.id}`, {})).status, 404);
  ok(await A.req('DELETE', `/api/fixtures/${a.id}`, {}));
  const csv = (await A.get('/api/export/fixtures')).data;
  assert.match(csv.split('\n')[0], /lens/);
});

test('jobs: multi fixture with qty, worker must be crewless, planned time estimate', async () => {
  const j = ok(await A.post('/api/jobs', { name: 'Lobby Lights', so_number: 'SO-1001', description: 'Main lobby',
    items: [{ fixture_id: S.f1, qty: 10 }, { fixture_id: S.f2, qty: 4 }], crew_id: S.crewA }));
  S.jobA = j.id;
  assert.equal(j.items.length, 2);
  assert.equal(j.planned_minutes, 10 * 12 + 4 * 5);
  assert.equal(j.status, 'open');
  const solo = ok(await A.post('/api/jobs', { name: 'Solo build', so_number: 'SO-1002', items: [{ fixture_id: S.f2, qty: 3 }], worker_id: S.solo.id, planned_minutes: 30 }));
  S.jobSolo = solo.id;
  assert.equal(solo.planned_minutes, 30);
  assert.equal((await A.post('/api/jobs', { name: 'X', items: [{ fixture_id: S.f1, qty: 1 }], worker_id: S.w1.id })).status, 400, 'crew member rejected');
  assert.equal((await A.post('/api/jobs', { name: 'X', items: [] })).status, 400);
  assert.equal((await A.post('/api/jobs', { name: 'X', items: [{ fixture_id: S.f1, qty: 0 }] })).status, 400);
  assert.equal((await A.post('/api/jobs', { name: 'X', items: [{ fixture_id: S.f1, qty: 1 }, { fixture_id: S.f1, qty: 2 }] })).status, 400);
  ok(await A.post('/api/jobs', { name: 'Crew B job', so_number: 'SO-1003', items: [{ fixture_id: S.f1, qty: 2 }], crew_id: S.crewB }));
});

test('role access: leader sees only crew jobs, worker only own jobs, no admin access', async () => {
  const L = new Client(); await L.login(S.leader.username, S.leader.password);
  const lt = ok(await L.get('/api/tablet'));
  assert.deepEqual(lt.jobs.map(j => j.name), ['Lobby Lights']);
  assert.equal((await L.get('/api/workers')).status, 403);
  assert.equal((await L.get('/api/jobs')).status, 403);
  assert.equal((await L.get('/api/board')).status, 403);
  const W = new Client(); await W.login(S.solo.username, S.solo.password);
  const wt = ok(await W.get('/api/tablet'));
  assert.deepEqual(wt.jobs.map(j => j.name), ['Solo build']);
  const W1 = new Client(); await W1.login(S.w1.username, S.w1.password);
  assert.deepEqual(ok(await W1.get('/api/tablet')).jobs, [], 'crew worker has no individual jobs');
  const lobby = lt.jobs[0];
  assert.equal((await W.post('/api/tablet/start', { job_item_id: lobby.items[0].id })).status, 403);
  S.L = L; S.W = W; S.W1 = W1; S.lobbyItems = lobby.items.map(i => i.id);
});

test('timer loop: start, one at a time, stop with qty, minutes per item', async () => {
  const { L } = S;
  const start = ok(await L.post('/api/tablet/start', { job_item_id: S.lobbyItems[0] }));
  assert.ok(start.run_id);
  assert.equal((await L.post('/api/tablet/start', { job_item_id: S.lobbyItems[0] })).status, 409, 'same fixture cannot run twice');
  // backdate the run 30 minutes to get a measurable duration
  await DB().run('UPDATE runs SET started_at = started_at - 1800000 WHERE id=?', [start.run_id]);
  await DB().run('UPDATE run_participants SET joined_at = joined_at - 1800000 WHERE run_id=?', [start.run_id]);
  const running = ok(await A.get('/api/timers?status=running'));
  assert.equal(running.length, 1);
  assert.equal(running[0].participants.length, 3);
  assert.equal((await L.post('/api/tablet/stop', { run_id: start.run_id, qty: -1 })).status, 400);
  const stop = ok(await L.post('/api/tablet/stop', { run_id: start.run_id, qty: 3, notes: 'first batch' }));
  assert.ok(Math.abs(stop.minutes_per_item - 10) < 0.1, `got ${stop.minutes_per_item}`);
  // idempotent
  ok(await L.post('/api/tablet/stop', { run_id: start.run_id, qty: 3 }));
  const fx = ok(await A.get('/api/fixtures')).find(f => f.id === S.f1);
  assert.ok(Math.abs(fx.history.avg_minutes - 10) < 0.1);
  assert.equal(fx.history.total_qty, 3);
  const job = ok(await A.get('/api/jobs')).find(j => j.id === S.jobA);
  assert.equal(job.status, 'in_progress');
  assert.equal(job.items[0].qty_done, 3);
});

test('rebalancing: move mid-run splits time between crews', async () => {
  const { L } = S;
  const r = ok(await L.post('/api/tablet/start', { job_item_id: S.lobbyItems[0] }));
  S.runMove = r.run_id;
  // Ana moves from Crew A to Crew B while the timer runs
  const b = ok(await A.post('/api/board/move-worker', { worker_id: S.w2.id, crew_id: S.crewB }));
  assert.ok(b.crews.find(c => c.id === S.crewB).members.some(m => m.id === S.w2.id));
  const parts = await DB().one('SELECT * FROM run_participants WHERE run_id=? AND user_id=?', [r.run_id, S.w2.id]);
  assert.ok(parts.left_at, 'left_at set at the move');
  // Solo Sam moves into Crew A mid-run and is added to the running timer
  ok(await A.post('/api/board/move-worker', { worker_id: S.solo.id, crew_id: S.crewA }));
  const joined = await DB().one('SELECT * FROM run_participants WHERE run_id=? AND user_id=?', [r.run_id, S.solo.id]);
  assert.ok(joined && !joined.left_at);
  // Solo's individual job stays visible to them
  assert.deepEqual(ok(await S.W.get('/api/tablet')).jobs.map(j => j.name), ['Solo build']);
  ok(await L.post('/api/tablet/stop', { run_id: r.run_id, qty: 1 }));
  // move back to the pool
  ok(await A.post('/api/board/move-worker', { worker_id: S.solo.id, crew_id: null }));
  const board = ok(await A.get('/api/board'));
  assert.ok(board.pool.some(p => p.id === S.solo.id));
});

test('moving the crew leader out clears the leader slot', async () => {
  ok(await A.post('/api/board/move-worker', { worker_id: S.leader2.id, crew_id: null }));
  const crews = ok(await A.get('/api/crews'));
  assert.equal(crews.find(c => c.id === S.crewB).leader_id, null);
  const L2 = new Client(); await L2.login(S.leader2.username, S.leader2.password);
  assert.deepEqual(ok(await L2.get('/api/tablet')).jobs, [], 'leader without crew sees nothing');
  // dropping a leader into a crew with no leader makes them its leader
  ok(await A.post('/api/board/move-worker', { worker_id: S.leader2.id, crew_id: S.crewB }));
  assert.equal(ok(await A.get('/api/crews')).find(c => c.id === S.crewB).leader_id, S.leader2.id);
});

test('move job between crews; blocked while its timer runs', async () => {
  const jobs = ok(await A.get('/api/jobs'));
  const jb = jobs.find(j => j.name === 'Crew B job');
  ok(await A.post('/api/board/move-job', { job_id: jb.id, crew_id: S.crewA }));
  assert.ok(ok(await S.L.get('/api/tablet')).jobs.some(j => j.id === jb.id));
  const r = ok(await S.L.post('/api/tablet/start', { job_item_id: jb.items[0].id }));
  assert.equal((await A.post('/api/board/move-job', { job_id: jb.id, crew_id: S.crewB })).status, 400);
  assert.equal((await S.L.post(`/api/tablet/jobs/${jb.id}/done`, { done: true })).status, 400, 'must stop first');
  ok(await S.L.post('/api/tablet/stop', { run_id: r.run_id, qty: 2 }));
  const done = ok(await S.L.post(`/api/tablet/jobs/${jb.id}/done`, { done: true }));
  assert.equal(done.status, 'done');
  assert.ok(!ok(await S.L.get('/api/tablet')).jobs.some(j => j.id === jb.id), 'done jobs leave the active list');
  assert.ok(ok(await A.get('/api/jobs')).some(j => j.id === jb.id), 'but stay in job history');
});

test('worker runs own job, offline replay with backdated times', async () => {
  const { W } = S;
  const t = ok(await W.get('/api/tablet'));
  const item = t.jobs[0].items[0];
  const startAt = Date.now() - 20 * 60000;
  const r = ok(await W.post('/api/tablet/start', { job_item_id: item.id, at: startAt }));
  const stop = ok(await W.post('/api/tablet/stop', { run_id: r.run_id, qty: 4, at: startAt + 20 * 60000 }));
  assert.ok(Math.abs(stop.minutes_per_item - 5) < 0.1);
  // future/ancient timestamps are clamped to now
  const r2 = ok(await W.post('/api/tablet/start', { job_item_id: item.id, at: Date.now() + 9e9 }));
  const run = await DB().one('SELECT * FROM runs WHERE id=?', [r2.run_id]);
  assert.ok(run.started_at <= Date.now());
  ok(await W.post('/api/tablet/stop', { run_id: r2.run_id, qty: 0 }));
});

test('photo on stop is saved and only visible to allowed people', async () => {
  const { L } = S;
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const r = ok(await L.post('/api/tablet/start', { job_item_id: S.lobbyItems[1] }));
  const s = ok(await L.post('/api/tablet/stop', { run_id: r.run_id, qty: 1, photo: png }));
  assert.ok(s.run.photo);
  assert.equal((await L.get(`/api/photos/${s.run.photo}`)).status, 200);
  assert.equal((await S.W.get(`/api/photos/${s.run.photo}`)).status, 403);
  assert.equal((await L.post('/api/tablet/start', { job_item_id: S.lobbyItems[1] })).status, 200);
  const bad = await L.post('/api/tablet/stop', { run_id: (await DB().one('SELECT MAX(id) id FROM runs')).id, qty: 1, photo: 'data:text/html;base64,PGgxPg==' });
  assert.equal(bad.status, 400);
  ok(await L.post('/api/tablet/stop', { run_id: (await DB().one('SELECT MAX(id) id FROM runs')).id, qty: 0 }));
});

test('reports: rollups per person and per fixture', async () => {
  const r = ok(await A.get('/api/reports/rollups?days=14'));
  assert.ok(r.per_worker.length >= 3);
  const maria = r.per_worker.find(w => w.name === 'Maria Lopez');
  assert.ok(maria.minutes >= 30);
  assert.ok(Object.keys(maria.daily).length >= 1);
  assert.ok(Object.keys(maria.weekly).length >= 1);
  assert.ok(r.per_fixture.length >= 2);
  const b = ok(await A.get('/api/board'));
  assert.ok(b.stats && typeof b.stats.open_jobs === 'number' && typeof b.stats.items_today === 'number');
  assert.ok(Array.isArray(b.timelines) && b.timelines.length > 0);
  const tl = b.timelines.find(t => t.so_number === 'SO-1001');
  assert.ok(tl && tl.items.length === 2 && tl.runs > 0 && tl.first_start);
  const tv = ok(await A.get('/api/tv'));
  assert.ok(Array.isArray(tv.jobs));
});

test('job edit keeps items with history; status reopen', async () => {
  const job = ok(await A.get('/api/jobs')).find(j => j.id === S.jobA);
  assert.equal((await A.put(`/api/jobs/${S.jobA}`, { name: job.name, items: [{ fixture_id: S.f2, qty: 4 }], crew_id: S.crewA })).status, 400);
  const upd = ok(await A.put(`/api/jobs/${S.jobA}`, { name: 'Lobby Lights v2', so_number: job.so_number, items: job.items.map(i => ({ id: i.id, fixture_id: i.fixture_id, qty: i.qty + 1 })), crew_id: S.crewA, planned_minutes: 200 }));
  assert.equal(upd.name, 'Lobby Lights v2');
  assert.equal(upd.items[0].qty, 11);
  assert.equal(upd.planned_minutes, 200);
  assert.equal(upd.items[0].qty_done, 4, 'history kept');
  const d = ok(await A.post(`/api/jobs/${S.jobA}/status`, { status: 'done' }));
  assert.equal(d.status, 'done');
  const re = ok(await A.post(`/api/jobs/${S.jobA}/status`, { status: 'open' }));
  assert.equal(re.status, 'in_progress', 'reopened job with history goes back to in progress');
});

test('CSV export and import round trip for all four modules', async () => {
  for (const type of ['workers', 'crews', 'fixtures', 'jobs', 'timers', 'rollups']) {
    const r = await A.get(`/api/export/${type}`);
    assert.equal(r.status, 200, type);
    assert.ok(r.data.split('\n').length >= 2, type);
  }
  const fx = await A.req('POST', '/api/import/fixtures',
    'Fixture Name,Size,Type,Mounting Type,Time per item min\n"Wall Washer, LED",2ft,RUN,Wall Mount,7.5\nLinear Pendant,4ft,IND,Pendant,12\nBroken,1ft,IND,Ceiling,\n', true);
  const fr = ok(fx);
  assert.equal(fr.created, 1);
  assert.equal(fr.skipped, 1, 'identical fixture skipped');
  assert.equal(fr.errors.length, 1);
  const wk = ok(await A.req('POST', '/api/import/workers', 'name,role,username,crew\nNew Person,Worker,,\nOther Person,leader,other.p,\nTom Hill,worker,' + S.w1.username + ',\nNo Crew Guy,worker,,Missing Crew\n', true));
  assert.equal(wk.created, 2);
  assert.equal(wk.credentials.length, 2);
  assert.equal(wk.errors.length, 1);
  assert.equal(ok(await A.get('/api/workers')).filter(w => w.name === 'No Crew Guy').length, 0, 'failed row rolled back');
  await new Client().login('other.p', wk.credentials.find(c => c.username === 'other.p').password);
  const cr = ok(await A.req('POST', '/api/import/crews', `name,leader_username,members\nCrew Imported,other.p,${wk.credentials[0].username}\n`, true));
  assert.equal(cr.created, 1);
  const crews = ok(await A.get('/api/crews'));
  const ci = crews.find(c => c.name === 'Crew Imported');
  assert.equal(ci.members.length, 2);
  const jb = ok(await A.req('POST', '/api/import/jobs', `name,so_number,description,fixtures,worker_username,crew,planned_minutes\nImported Job,SO-9,desc,"Linear Pendant (4ft) x 3; Wall Washer, LED x 2",,Crew Imported,45\nBad Job,SO-10,,Nope x 1,,,\n`, true));
  assert.equal(jb.created, 1);
  assert.equal(jb.errors.length, 1);
  const again = ok(await A.req('POST', '/api/import/jobs', `name,so_number,fixtures\nImported Job,SO-9,Linear Pendant (4ft) x 3\n`, true));
  assert.equal(again.skipped, 1, 'duplicate job not doubled');
  // exported jobs file re-imports cleanly (round trip)
  const exp = (await A.get('/api/export/jobs')).data;
  const rt = ok(await A.req('POST', '/api/import/jobs', exp, true));
  assert.equal(rt.errors.length, 0, JSON.stringify(rt.errors));
  assert.equal(rt.created, 0);
  const expW = (await A.get('/api/export/workers')).data;
  const rtw = ok(await A.req('POST', '/api/import/workers', expW, true));
  assert.equal(rtw.errors.length, 0, JSON.stringify(rtw.errors));
  assert.equal(rtw.created, 0);
  const expF = (await A.get('/api/export/fixtures')).data;
  const rtf = ok(await A.req('POST', '/api/import/fixtures', expF, true));
  assert.equal(rtf.errors.length, 0, JSON.stringify(rtf.errors));
  assert.equal(rtf.created, 0);
  const expC = (await A.get('/api/export/crews')).data;
  const rtc = ok(await A.req('POST', '/api/import/crews', expC, true));
  assert.equal(rtc.errors.length, 0, JSON.stringify(rtc.errors));
  assert.equal(rtc.created, 0);
});

test('CSV export neutralises formula injection', async () => {
  ok(await A.post('/api/workers', { name: '=HYPERLINK("x")', role: 'worker' }));
  const csv = (await A.get('/api/export/workers')).data;
  assert.match(csv, /'=HYPERLINK/);
});

test('deactivate keeps the record, blocks login, removes from crew', async () => {
  ok(await A.put(`/api/workers/${S.w1.id}`, { active: false }));
  const w = ok(await A.get('/api/workers')).find(x => x.id === S.w1.id);
  assert.equal(w.active, false);
  assert.equal(w.crew_id, null);
  assert.equal((await S.W1.get('/api/tablet')).status, 401, 'session ended');
  assert.equal((await new Client().post('/api/login', { username: S.w1.username, password: S.w1.password })).status, 403);
});

test('archive crew releases members and keeps the crew', async () => {
  const crews = ok(await A.get('/api/crews'));
  const ci = crews.find(c => c.name === 'Crew Imported');
  ok(await A.put(`/api/crews/${ci.id}`, { name: ci.name, archived: true }));
  const after = ok(await A.get('/api/crews')).find(c => c.id === ci.id);
  assert.equal(after.archived, true);
  assert.equal(after.members.length, 0);
  ok(await A.put(`/api/crews/${ci.id}`, { name: ci.name, archived: false }));
});

test('history is never deleted: no DELETE routes except unused fixtures', async () => {
  for (const u of ['/api/workers/1', '/api/crews/1', '/api/jobs/1']) {
    const r = await A.req('DELETE', u, {});
    assert.equal(r.status, 404);
  }
  assert.equal((await A.req('DELETE', `/api/fixtures/${S.f1}`, {})).status, 409, 'fixture used in jobs cannot be deleted');
});

test('tablet: fixtures of one job run at once, job notes, fixture comments', async () => {
  const W = new Client(); await W.login(S.solo.username, S.solo.password);
  const j = ok(await A.post('/api/jobs', { name: 'Parallel build', so_number: 'SO-2001', items: [{ fixture_id: S.f1, qty: 2 }, { fixture_id: S.f2, qty: 2 }], worker_id: S.solo.id }));
  const other = ok(await A.post('/api/jobs', { name: 'Other build', items: [{ fixture_id: S.f1, qty: 1 }], worker_id: S.solo.id }));
  const r1 = ok(await W.post('/api/tablet/start', { job_item_id: j.items[0].id }));
  const r2 = ok(await W.post('/api/tablet/start', { job_item_id: j.items[1].id }));
  assert.notEqual(r1.run_id, r2.run_id);
  assert.equal((await W.post('/api/tablet/start', { job_item_id: other.items[0].id })).status, 409, 'other job blocked');
  let job = ok(await W.get('/api/tablet')).jobs.find(x => x.id === j.id);
  assert.ok(job.items.every(i => i.running_run), 'both fixtures running');
  ok(await W.post('/api/tablet/stop', { run_id: r1.run_id, qty: 2 }));
  job = ok(await W.get('/api/tablet')).jobs.find(x => x.id === j.id);
  assert.ok(!job.items[0].running_run && job.items[1].running_run, 'stopping one leaves the other running');
  ok(await W.post('/api/tablet/stop', { run_id: r2.run_id, qty: 1 }));
  const n = ok(await W.post(`/api/tablet/jobs/${j.id}/notes`, { notes: 'Deliver to dock 3' }));
  assert.equal(n.notes, 'Deliver to dock 3');
  assert.ok(n.notes_by_name);
  const c = ok(await W.post(`/api/tablet/items/${j.items[1].id}/comment`, { comment: 'Driver missing, waiting' }));
  assert.equal(c.items[1].comment, 'Driver missing, waiting');
  assert.equal((await S.L.post(`/api/tablet/jobs/${j.id}/notes`, { notes: 'x' })).status, 403);
  assert.equal((await S.L.post(`/api/tablet/items/${j.items[0].id}/comment`, { comment: 'x' })).status, 403);
  ok(await A.get('/api/jobs')).find(x => x.id === j.id).notes === 'Deliver to dock 3' || assert.fail('admin sees notes');
});

test('tablet: pause/resume a fixture, reset keeps data and logs who/when', async () => {
  const W = new Client(); await W.login(S.solo.username, S.solo.password);
  const j = ok(await A.post('/api/jobs', { name: 'Pause build', so_number: 'SO-3001', items: [{ fixture_id: S.f1, qty: 5 }, { fixture_id: S.f2, qty: 5 }], worker_id: S.solo.id }));
  const [i1, i2] = j.items.map(i => i.id);
  const r1 = ok(await W.post('/api/tablet/start', { job_item_id: i1 }));
  await DB().run('UPDATE runs SET started_at = started_at - 600000 WHERE id=?', [r1.run_id]); // 10 min
  ok(await W.post('/api/tablet/pause', { run_id: r1.run_id }));
  let item = ok(await W.get('/api/tablet')).jobs.find(x => x.id === j.id).items[0];
  assert.ok(!item.running_run && item.paused_run, 'paused');
  assert.ok(Math.abs(item.paused_run.session_ms - 600000) < 5000);
  const r2 = ok(await W.post('/api/tablet/start', { job_item_id: i1 })); // resume
  item = ok(await W.get('/api/tablet')).jobs.find(x => x.id === j.id).items[0];
  assert.ok(item.running_run && Math.abs(item.running_run.session_ms_before - 600000) < 5000, 'resume continues the session clock');
  await DB().run('UPDATE runs SET started_at = started_at - 600000 WHERE id=?', [r2.run_id]); // +10 min
  ok(await W.post('/api/tablet/pause', { run_id: r2.run_id }));
  const stop = ok(await W.post('/api/tablet/stop', { run_id: r2.run_id, qty: 4 })); // STOP while paused
  assert.ok(Math.abs(stop.minutes_per_item - 5) < 0.2, `20 min / 4 = 5, got ${stop.minutes_per_item}`);
  item = ok(await W.get('/api/tablet')).jobs.find(x => x.id === j.id).items[0];
  assert.ok(!item.paused_run && !item.running_run && item.qty_done === 4);
  // reset on the second fixture
  assert.equal((await W.post(`/api/tablet/items/${i2}/reset`, {})).status, 400, 'nothing to reset');
  const r3 = ok(await W.post('/api/tablet/start', { job_item_id: i2 }));
  await DB().run('UPDATE runs SET started_at = started_at - 900000 WHERE id=?', [r3.run_id]);
  const reset = ok(await W.post(`/api/tablet/items/${i2}/reset`, {}));
  assert.ok(Math.abs(reset.minutes - 15) < 0.2);
  const it2 = reset.job.items[1];
  assert.ok(!it2.running_run && !it2.paused_run && it2.logged_minutes === 0, 'reset time not counted');
  const kept = await DB().one('SELECT * FROM runs WHERE id=?', [r3.run_id]);
  assert.ok(kept.reset_at && kept.reset_by === S.solo.id, 'reset data kept with who/when');
  const hist = ok(await W.get(`/api/jobs/${j.id}/history`));
  assert.deepEqual(hist.map(e => e.type).reverse(), ['start', 'pause', 'resume', 'pause', 'stop', 'start', 'reset']);
  assert.equal(hist[0].user_name, 'Solo Sam');
  assert.equal((await S.L.get(`/api/jobs/${j.id}/history`)).status, 403);
  ok(await A.get(`/api/jobs/${j.id}/history`));
});

test('fixtures: reset time-per-item history, admin value overrides history', async () => {
  let fx = ok(await A.get('/api/fixtures')).find(f => f.id === S.f1);
  assert.ok(fx.history && fx.history.avg_minutes > 0, 'has history');
  assert.equal(fx.time_source, 'admin'); // f1 has time_per_item 12 set by admin
  assert.equal(fx.effective_time_per_item, 12);
  const f2 = ok(await A.get('/api/fixtures')).find(f => f.id === S.f2);
  const r1 = ok(await A.post('/api/fixtures/history/reset', { fixture_ids: [S.f1] }));
  assert.equal(r1.reset, 1);
  fx = r1.fixtures.find(f => f.id === S.f1);
  assert.equal(fx.history, null, 'history cleared');
  assert.equal(fx.effective_time_per_item, 12, 'admin value still used');
  assert.ok(fx.history_reset_at && fx.history_reset_by_name);
  assert.deepEqual(r1.fixtures.find(f => f.id === S.f2).history, f2.history, 'other fixtures untouched');
  const kept = await DB().one('SELECT avg_minutes_before FROM fixture_history_resets WHERE fixture_id=?', [S.f1]);
  assert.ok(kept.avg_minutes_before > 0, 'old average kept in the database');
  const all = ok(await A.post('/api/fixtures/history/reset', {}));
  assert.ok(all.fixtures.every(f => !f.history), 'all reset');
  assert.ok(ok(await A.get('/api/reports/rollups')).per_fixture.length > 0, 'reports still show all-time data');
  assert.equal((await S.L.post('/api/fixtures/history/reset', {})).status, 403);
});

test('weekly report: generate, saved in the database, listed, readable', async () => {
  const list0 = ok(await A.get('/api/reports/weekly'));
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(list0.this_week));
  const r = ok(await A.post('/api/reports/weekly', { week_start: list0.this_week }));
  assert.equal(r.week_start, list0.this_week);
  assert.equal(r.days.length, 7);
  assert.ok(r.summary.timer_minutes > 0, 'timer time this week');
  assert.ok(r.summary.items_made > 0);
  assert.ok(r.jobs.length > 0 && r.people.length > 0 && r.fixtures.length > 0 && r.crews.length > 0);
  assert.ok(r.resets.length >= 1, 'timer resets listed');
  const again = ok(await A.post('/api/reports/weekly', {})); // defaults to this week, saved as a new version
  assert.notEqual(again.id, r.id);
  const list = ok(await A.get('/api/reports/weekly'));
  assert.equal(list.reports.length, 2);
  const got = ok(await A.get(`/api/reports/weekly/${r.id}`));
  assert.equal(got.summary.items_made, r.summary.items_made);
  assert.ok(got.created_by_name);
  assert.equal((await A.post('/api/reports/weekly', { week_start: '2999-01-04' })).status, 400);
  assert.equal((await S.L.get('/api/reports/weekly')).status, 403);
  const empty = ok(await A.post('/api/reports/weekly', { week_start: '2020-01-06' }));
  assert.equal(empty.summary.timer_minutes, 0);
});

test('color schemes: app-wide theme, custom schemes saved in the database', async () => {
  const anon = new Client();
  assert.equal(ok(await anon.get('/api/theme')).theme, null, 'no scheme picked yet: default look');
  assert.equal((await S.L.put('/api/theme', { id: 'iron-ore', name: 'x' })).status, 403, 'only admins change the scheme');
  const set = ok(await A.put('/api/theme', { id: 'iron-ore', name: 'Iron Ore & Terracotta', colors: { bg: '#2C2C2B', surface: '#434341', primary: '#b6b7b0', accent: '#c8643b', text: '#ffffff' } }));
  assert.equal(set.theme.colors.bg, '#2c2c2b');
  assert.equal(ok(await anon.get('/api/theme')).theme.id, 'iron-ore', 'signed-out pages (login) see the scheme too');
  assert.equal((await A.post('/api/schemes', { name: 'Bad', colors: { bg: 'red' } })).status, 400);
  assert.equal((await A.post('/api/schemes', { name: '', colors: set.theme.colors })).status, 400);
  const mine = ok(await A.post('/api/schemes', { name: 'Night shift', colors: { ...set.theme.colors, accent: '#ff0000' } }));
  ok(await A.put('/api/theme', { id: `custom-${mine.id}`, name: 'Night shift', colors: { ...set.theme.colors, accent: '#ff0000' } }));
  assert.equal((await A.del(`/api/schemes/${mine.id}`, {})).status, 400, 'cannot delete the scheme in use');
  ok(await A.put(`/api/schemes/${mine.id}`, { name: 'Night shift 2', colors: { ...set.theme.colors, accent: '#00ff00' } }));
  const t = ok(await anon.get('/api/theme')).theme;
  assert.equal(t.name, 'Night shift 2'); assert.equal(t.colors.accent, '#00ff00', 'editing the scheme in use updates every device');
  const list = ok(await A.get('/api/schemes'));
  assert.equal(list.length, 1); assert.equal(list[0].created_by_name.length > 0, true);
  ok(await A.put('/api/theme', { id: 'wirecrew-teal', name: 'WIRECREW Teal' }));
  ok(await A.del(`/api/schemes/${mine.id}`, {}));
  assert.equal(ok(await A.get('/api/schemes')).length, 0);
});

test('login throttling', async () => {
  const c = new Client();
  for (let i = 0; i < 8; i++) await c.post('/api/login', { username: 'ghost', password: 'x' });
  assert.equal((await c.post('/api/login', { username: 'ghost', password: 'x' })).status, 429);
});

test('admin database backup download', async () => {
  const res = await fetch(base + '/api/admin/backup', { headers: { cookie: A.cookie } });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.app, 'WIRECREW');
  assert.ok(data.tables.jobs.length > 0);
  assert.ok(!('password_hash' in data.tables.users[0]), 'no password hashes in backups');
  assert.equal((await S.L.get('/api/admin/backup')).status, 403);
});

test('data persists across restart', async () => {
  const n = (await DB().one('SELECT COUNT(*)::int c FROM jobs')).c;
  assert.ok(n > 0);
  await new Promise(r => server.close(r));
  await app.locals.close();
  app = null;
  const app2 = createApp({ dataDir: dir, databaseUrl: PGURL, quiet: true });
  await app2.locals.ready;
  assert.equal((await app2.locals.db().one('SELECT COUNT(*)::int c FROM jobs')).c, n);
  assert.equal(app2.locals.bootstrapInfo(), null, 'no second admin');
  await app2.locals.close();
});
