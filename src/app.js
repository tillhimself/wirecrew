'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { createDb } = require('./db');
const { parseCSV, toCSV } = require('./csv');

const APP_VERSION = '2.0.0';
const MOUNTING_TYPES = ['Pendant', 'Surface Mount', 'Wall Mount', 'Recessed'];
const LENS_PRESETS = ['FLUSH', 'REGRESSED', 'DROPPED', 'BATWING', 'ASYMMETRIC', 'STRETCH', 'CUSTOM'];
const SESSION_DAYS = 30;
const MAX_BACKDATE_MS = 48 * 3600 * 1000; // offline actions may be replayed up to 48h later
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;   // photos are stored in the database

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => new HttpError(400, msg);

// ---------- helpers ----------
const now = () => Date.now();
const str = (v, max = 500) => (v === undefined || v === null ? '' : String(v).trim().slice(0, max));
const optNum = (v, label) => {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw bad(`${label} must be a positive number`);
  return Math.round(n * 100) / 100;
};
const optId = (v) => {
  if (v === undefined || v === null || v === '' || v === 'null') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad('Invalid id');
  return n;
};
const truthy = (v) => v === true || v === 1 || /^(1|true|yes|y|x|on)$/i.test(String(v ?? '').trim());
const round2 = (n) => Math.round(n * 100) / 100;

const PW_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function randomPassword(len = 8) {
  let s = '';
  for (let i = 0; i < len; i++) s += PW_ALPHABET[crypto.randomInt(PW_ALPHABET.length)];
  return s;
}
function slug(name) {
  const base = String(name || 'user').normalize('NFKD').replace(/[^\w\s.-]/g, '')
    .trim().toLowerCase().split(/\s+/)[0].replace(/[^a-z0-9]/g, '').slice(0, 12);
  return base || 'user';
}

function createApp(opts = {}) {
  const tz = opts.timezone || process.env.APP_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const secureCookie = opts.secureCookie ?? process.env.COOKIE_SECURE === '1';
  const dbUrl = opts.databaseUrl !== undefined ? opts.databaseUrl
    : (process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL || '');
  const dataDir = opts.dataDir || process.env.DATA_DIR || (process.env.VERCEL ? null : path.join(__dirname, '..', 'data'));
  if (!dbUrl && process.env.VERCEL) {
    console.error('WIRECREW: DATABASE_URL is not set. Connect a Postgres database (e.g. Neon) in the Vercel project.');
  }
  let db = null;
  let bootstrapInfo = null;

  const ready = (async () => {
    db = await createDb({ url: dbUrl, dir: dbUrl ? null : (opts.inMemory ? null : path.join(dataDir, 'pg')) });
    // ---------- bootstrap admin ----------
    const admins = await db.one("SELECT COUNT(*)::int c FROM users WHERE role='admin'");
    if (!admins.c) {
      const username = opts.adminUsername || process.env.ADMIN_USERNAME || 'admin';
      const password = opts.adminPassword || process.env.ADMIN_PASSWORD || randomPassword(10);
      const t = now();
      try {
        await db.run(`INSERT INTO users(name,role,username,password_hash,temp_password,active,created_at,updated_at)
                      VALUES (?,?,?,?,?,1,?,?)`,
        ['Administrator', 'admin', username, bcrypt.hashSync(password, 10), password, t, t]);
        bootstrapInfo = { username, password };
        if (!opts.quiet) {
          console.log('==============================================');
          console.log(' WIRECREW first start: admin account created');
          console.log(`   username: ${username}`);
          console.log(process.env.ADMIN_PASSWORD ? '   password: (the ADMIN_PASSWORD you set)' : `   password: ${password}`);
          console.log(' Sign in and change it under "My Account".');
          console.log('==============================================');
        }
      } catch (e) {
        if (e.code !== '23505') throw e; // another instance created it at the same time
      }
    }
  })();
  ready.catch(e => console.error('WIRECREW: database start-up failed:', e));

  const tx = (fn) => db.tx(fn);

  // ---------- users / credentials ----------
  async function uniqueUsername(x, name) {
    const base = slug(name);
    for (let i = 0; i < 200; i++) {
      const candidate = `${base}${crypto.randomInt(100, 1000)}`;
      if (!(await x.one('SELECT 1 FROM users WHERE lower(username) = lower(?)', [candidate]))) return candidate;
    }
    return `${base}${crypto.randomInt(10000, 100000)}`;
  }
  function validateUsername(u) {
    if (!/^[A-Za-z0-9._-]{3,32}$/.test(u)) throw bad('Username must be 3-32 characters: letters, numbers, dot, dash, underscore');
  }
  function validatePassword(p) {
    if (typeof p !== 'string' || p.length < 6 || p.length > 128) throw bad('Password must be at least 6 characters');
  }
  async function usernameTaken(x, u, exceptId = 0) {
    return !!(await x.one('SELECT 1 FROM users WHERE lower(username) = lower(?) AND id <> ?', [u, exceptId]));
  }
  function validateRole(role) {
    const r = String(role || '').toLowerCase();
    if (r === 'leader' || r === 'worker') return r;
    throw bad('Role must be Leader or Worker');
  }
  const userByUsername = (x, u, nonAdmin = false) =>
    x.one(`SELECT * FROM users WHERE lower(username) = lower(?)${nonAdmin ? " AND role <> 'admin'" : ''}`, [u]);

  async function createPerson(x, { name, role, username, password }) {
    name = str(name, 100);
    if (!name) throw bad('Name is required');
    role = validateRole(role);
    username = str(username, 32) || await uniqueUsername(x, name);
    validateUsername(username);
    if (await usernameTaken(x, username)) throw bad(`Username "${username}" is already taken`);
    password = password ? String(password) : randomPassword();
    validatePassword(password);
    const t = now();
    const row = await x.one(`INSERT INTO users(name,role,username,password_hash,temp_password,active,created_at,updated_at)
                             VALUES (?,?,?,?,?,1,?,?) RETURNING id`,
    [name, role, username, bcrypt.hashSync(password, 10), password, t, t]);
    return { id: row.id, username, password };
  }

  const crewOf = (x, userId) =>
    x.one('SELECT c.* FROM crew_members m JOIN crews c ON c.id=m.crew_id WHERE m.user_id=?', [userId]);

  // ---------- crew membership + live run participants ----------
  // Moves a person to a crew (or to the pool when crewId is null). Updates running timers:
  // time already logged stays with the old crew; from now on it counts for the new crew.
  async function moveMember(x, userId, crewId, actorId, at = now()) {
    const user = await x.one('SELECT * FROM users WHERE id=?', [userId]);
    if (!user || user.role === 'admin') throw bad('Unknown worker');
    if (crewId) {
      const crew = await x.one('SELECT * FROM crews WHERE id=?', [crewId]);
      if (!crew) throw bad('Unknown crew');
      if (crew.archived) throw bad('Crew is archived');
      if (!user.active) throw bad(`${user.name} is deactivated`);
    }
    const current = await x.one('SELECT * FROM crew_members WHERE user_id=?', [userId]);
    const fromCrew = current ? current.crew_id : null;
    if ((fromCrew || null) === (crewId || null)) return false;
    if (fromCrew) {
      await x.run('DELETE FROM crew_members WHERE user_id=?', [userId]);
      await x.run(`UPDATE run_participants SET left_at=? WHERE user_id=? AND left_at IS NULL
                   AND run_id IN (SELECT id FROM runs WHERE ended_at IS NULL AND owner_crew_id=?)`, [at, userId, fromCrew]);
      await x.run('UPDATE crews SET leader_id=NULL, updated_at=? WHERE id=? AND leader_id=?', [at, fromCrew, userId]);
    }
    if (crewId) {
      await x.run('INSERT INTO crew_members(user_id,crew_id,joined_at) VALUES (?,?,?)', [userId, crewId, at]);
      const running = await x.all('SELECT id FROM runs WHERE ended_at IS NULL AND owner_crew_id=?', [crewId]);
      for (const r of running) await x.run('INSERT INTO run_participants(run_id,user_id,joined_at) VALUES (?,?,?)', [r.id, userId, at]);
      if (user.role === 'leader') {
        await x.run('UPDATE crews SET leader_id=?, updated_at=? WHERE id=? AND leader_id IS NULL', [userId, at, crewId]);
      }
    }
    await x.run('INSERT INTO crew_moves(user_id,from_crew_id,to_crew_id,moved_by,moved_at) VALUES (?,?,?,?,?)',
      [userId, fromCrew, crewId || null, actorId, at]);
    return true;
  }

  async function setCrewLeader(x, crewId, leaderId, actorId) {
    if (leaderId) {
      const leader = await x.one('SELECT * FROM users WHERE id=?', [leaderId]);
      if (!leader || leader.role !== 'leader') throw bad('Crew leader must be a person with the Leader role');
      if (!leader.active) throw bad(`${leader.name} is deactivated`);
      const other = await x.one('SELECT name FROM crews WHERE leader_id=? AND id<>? AND archived=0', [leaderId, crewId]);
      if (other) throw bad(`${leader.name} already leads crew "${other.name}"`);
      await moveMember(x, leaderId, crewId, actorId);
    }
    await x.run('UPDATE crews SET leader_id=?, updated_at=? WHERE id=?', [leaderId || null, now(), crewId]);
  }

  async function setCrewMembers(x, crewId, memberIds, actorId) {
    const wanted = new Set(memberIds.map(Number));
    const crew = await x.one('SELECT * FROM crews WHERE id=?', [crewId]);
    if (crew.leader_id) wanted.add(crew.leader_id);
    const currentIds = (await x.all('SELECT user_id FROM crew_members WHERE crew_id=?', [crewId])).map(r => r.user_id);
    for (const id of currentIds) if (!wanted.has(id)) await moveMember(x, id, null, actorId);
    for (const id of wanted) await moveMember(x, id, crewId, actorId);
  }

  // ---------- fixtures: planned + history ----------
  // Time-per-item history. Runs before a fixture's history_reset_at are ignored unless allTime is set (reports).
  async function fixtureHistory(x, allTime = false) {
    const rows = await x.all(`
      SELECT ji.fixture_id, SUM(r.ended_at - r.started_at)::float8 ms, SUM(r.qty_completed)::int qty, COUNT(DISTINCT COALESCE(r.session_id, r.id))::int runs
      FROM runs r JOIN job_items ji ON ji.id=r.job_item_id JOIN fixtures fx ON fx.id=ji.fixture_id
      WHERE r.ended_at IS NOT NULL AND r.reset_at IS NULL
        AND (${allTime ? 'TRUE' : 'fx.history_reset_at IS NULL OR r.started_at >= fx.history_reset_at'})
        AND COALESCE(r.session_id, r.id) IN (SELECT COALESCE(session_id, id) FROM runs WHERE qty_completed > 0 AND reset_at IS NULL)
      GROUP BY ji.fixture_id`);
    const map = new Map();
    for (const r of rows) map.set(r.fixture_id, { avg_minutes: round2(r.ms / 60000 / r.qty), total_qty: r.qty, runs: r.runs });
    return map;
  }

  async function listFixtures(x) {
    const hist = await fixtureHistory(x);
    const used = new Map((await x.all('SELECT fixture_id, COUNT(DISTINCT job_id)::int n FROM job_items GROUP BY fixture_id')).map(r => [r.fixture_id, r.n]));
    const resetBy = new Map((await x.all(`SELECT DISTINCT ON (h.fixture_id) h.fixture_id, u.name FROM fixture_history_resets h
      LEFT JOIN users u ON u.id=h.reset_by ORDER BY h.fixture_id, h.reset_at DESC`)).map(r => [r.fixture_id, r.name]));
    return (await x.all('SELECT * FROM fixtures ORDER BY lower(name), lower(size)')).map(f => ({
      ...f, ind: !!f.ind, run: !!f.run, archived: !!f.archived, used_in_jobs: used.get(f.id) || 0, history: hist.get(f.id) || null,
      // admin value overrides history; history is used when the admin left it empty
      effective_time_per_item: f.time_per_item ?? (hist.get(f.id)?.avg_minutes ?? null),
      time_source: f.time_per_item != null ? 'admin' : hist.get(f.id) ? 'history' : null,
      history_reset_by_name: resetBy.get(f.id) || null,
    }));
  }
  async function listLenses(x) {
    const custom = (await x.all('SELECT name FROM lens_types ORDER BY name')).map(r => r.name).filter(n => !LENS_PRESETS.includes(n));
    return { presets: LENS_PRESETS, custom };
  }
  async function registerLens(x, lens) {
    if (lens && !LENS_PRESETS.includes(lens)) await x.run('INSERT INTO lens_types(name,created_at) VALUES (?,?) ON CONFLICT (name) DO NOTHING', [lens, now()]);
  }

  function fixtureInput(b) {
    const name = str(b.name, 120);
    if (!name) throw bad('Fixture name is required');
    const size = str(b.size, 60);
    const ind = truthy(b.ind), run = truthy(b.run);
    if (ind && run) throw bad('Pick IND or RUN, not both');
    let mounting = str(b.mounting_type, 40);
    if (mounting) {
      const m = MOUNTING_TYPES.find(v => v.toLowerCase() === mounting.toLowerCase());
      if (!m) throw bad(`Mounting type must be one of: ${MOUNTING_TYPES.join(', ')}`);
      mounting = m;
    }
    const lens = str(b.lens, 40).replace(/\s+/g, ' ').toUpperCase();
    return { name, size, ind: ind ? 1 : 0, run: run ? 1 : 0, mounting_type: mounting, lens, time_per_item: optNum(b.time_per_item, 'Time per item') };
  }

  // ---------- jobs ----------
  const runMinutes = (r, t = now()) => ((r.ended_at || t) - r.started_at) / 60000;

  async function jobDetails(x, where = 'TRUE', params = []) {
    const t = now();
    const hist = await fixtureHistory(x);
    const jobs = await x.all(`
      SELECT j.*, u.name worker_name, u.username worker_username, c.name crew_name, nu.name notes_by_name
      FROM jobs j LEFT JOIN users u ON u.id=j.worker_id LEFT JOIN crews c ON c.id=j.crew_id LEFT JOIN users nu ON nu.id=j.notes_by
      WHERE ${where} ORDER BY j.created_at DESC, j.id DESC`, params);
    if (!jobs.length) return [];
    const ids = jobs.map(j => j.id);
    const items = await x.all(`
      SELECT ji.*, f.name fixture_name, f.size fixture_size, f.mounting_type, f.lens, f.ind, f.run, f.time_per_item, cu.name comment_by_name
      FROM job_items ji JOIN fixtures f ON f.id=ji.fixture_id LEFT JOIN users cu ON cu.id=ji.comment_by WHERE ji.job_id = ANY(?::int[]) ORDER BY ji.id`, [ids]);
    const runs = await x.all('SELECT * FROM runs WHERE job_id = ANY(?::int[]) AND reset_at IS NULL ORDER BY started_at, id', [ids]);
    const byItem = new Map();
    for (const r of runs) {
      if (!byItem.has(r.job_item_id)) byItem.set(r.job_item_id, []);
      byItem.get(r.job_item_id).push(r);
    }
    const byJob = new Map(jobs.map(j => [j.id, { ...j, items: [] }]));
    for (const it of items) {
      const rs = byItem.get(it.id) || [];
      const qty_done = rs.reduce((s, r) => s + (r.qty_completed || 0), 0);
      const logged = rs.reduce((s, r) => s + runMinutes(r, t), 0);
      const h = hist.get(it.fixture_id);
      const perItem = it.time_per_item ?? (h ? h.avg_minutes : null);
      const planned = it.planned_minutes ?? (perItem != null ? perItem * it.qty : null);
      const running = rs.find(r => !r.ended_at) || null;
      const last = rs[rs.length - 1] || null;
      const sessionOf = (r) => r.session_id || r.id;
      const sessionBefore = (r) => rs.filter(o => o.id !== r.id && sessionOf(o) === sessionOf(r) && o.ended_at).reduce((sum, o) => sum + (o.ended_at - o.started_at), 0);
      const paused = !running && last && last.paused ? last : null;
      byJob.get(it.job_id).items.push({
        id: it.id, fixture_id: it.fixture_id, fixture_name: it.fixture_name, fixture_size: it.fixture_size,
        mounting_type: it.mounting_type, lens: it.lens, type: it.ind ? 'IND' : it.run ? 'RUN' : '',
        comment: it.comment, comment_by_name: it.comment_by_name || null, comment_at: it.comment_at,
        qty: it.qty, qty_done, done: !!it.done,
        planned_minutes: planned != null ? round2(planned) : null,
        planned_is_custom: it.planned_minutes != null,
        logged_minutes: round2(logged),
        minutes_per_item: qty_done > 0 ? round2(rs.filter(r => r.ended_at).reduce((s, r) => s + runMinutes(r), 0) / qty_done) : null,
        running_run: running ? { id: running.id, started_at: running.started_at, started_by: running.started_by, session_ms_before: sessionBefore(running) } : null,
        paused_run: paused ? { id: paused.id, paused_at: paused.ended_at, session_ms: sessionBefore(paused) + (paused.ended_at - paused.started_at) } : null,
      });
    }
    return [...byJob.values()].map(j => {
      const itemsPlanned = j.items.length && j.items.every(i => i.planned_minutes != null)
        ? j.items.reduce((s, i) => s + i.planned_minutes, 0) : null;
      const planned = j.planned_minutes ?? itemsPlanned;
      const logged = j.items.reduce((s, i) => s + i.logged_minutes, 0);
      const totalQty = j.items.reduce((s, i) => s + i.qty, 0);
      const doneQty = j.items.reduce((s, i) => s + Math.min(i.qty_done, i.qty), 0);
      return {
        ...j,
        planned_minutes_custom: j.planned_minutes,
        planned_minutes: planned != null ? round2(planned) : null,
        logged_minutes: round2(logged),
        remaining_minutes: planned != null ? round2(planned - logged) : null,
        total_qty: totalQty, done_qty: doneQty,
        progress: totalQty ? Math.round((doneQty / totalQty) * 100) : 0,
        running: j.items.some(i => i.running_run),
        paused: j.items.some(i => i.paused_run && !i.done),
      };
    });
  }

  const getJob = async (x, id) => (await jobDetails(x, 'j.id = ?', [id]))[0] || null;
  const fixtureById = (x, id) => x.one('SELECT * FROM fixtures WHERE id=?', [id]);

  async function jobInput(x, b) {
    const name = str(b.name, 150);
    if (!name) throw bad('Job name is required');
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) throw bad('Pick at least one fixture');
    const seen = new Set();
    const clean = [];
    for (const it of items) {
      const fid = optId(it.fixture_id);
      if (!fid || !(await fixtureById(x, fid))) throw bad('Unknown fixture');
      if (seen.has(fid)) throw bad('Each fixture can only be picked once per job; adjust its quantity instead');
      seen.add(fid);
      const qty = Number(it.qty);
      if (!Number.isInteger(qty) || qty <= 0 || qty > 100000) throw bad('Quantity must be a whole number greater than 0');
      clean.push({ id: optId(it.id), fixture_id: fid, qty, planned_minutes: optNum(it.planned_minutes, 'Item planned time') });
    }
    return {
      name, so_number: str(b.so_number, 60), description: str(b.description, 4000),
      worker_id: optId(b.worker_id), crew_id: optId(b.crew_id), planned_minutes: optNum(b.planned_minutes, 'Time planned'), items: clean,
    };
  }

  async function checkAssignment(x, worker_id, crew_id, existingJob) {
    if (worker_id && (!existingJob || existingJob.worker_id !== worker_id)) {
      const w = await x.one("SELECT * FROM users WHERE id=? AND role<>'admin'", [worker_id]);
      if (!w) throw bad('Unknown worker');
      if (!w.active) throw bad(`${w.name} is deactivated`);
      if (await crewOf(x, worker_id)) throw bad(`${w.name} belongs to a crew. Assign the job to the crew, or move them to the pool first`);
    }
    if (crew_id && (!existingJob || existingJob.crew_id !== crew_id)) {
      const c = await x.one('SELECT * FROM crews WHERE id=?', [crew_id]);
      if (!c) throw bad('Unknown crew');
      if (c.archived) throw bad('Crew is archived');
    }
  }

  async function saveJob(x, input, id) {
    const t = now();
    if (id) {
      const existing = await x.one('SELECT * FROM jobs WHERE id=?', [id]);
      if (!existing) throw new HttpError(404, 'Job not found');
      await checkAssignment(x, input.worker_id, input.crew_id, existing);
      await x.run(`UPDATE jobs SET name=?, so_number=?, description=?, worker_id=?, crew_id=?, planned_minutes=?, updated_at=? WHERE id=?`,
        [input.name, input.so_number, input.description, input.worker_id, input.crew_id, input.planned_minutes, t, id]);
      const oldItems = await x.all('SELECT * FROM job_items WHERE job_id=?', [id]);
      const keep = new Set();
      for (const it of input.items) {
        const match = oldItems.find(o => (it.id && o.id === it.id) || o.fixture_id === it.fixture_id);
        if (match) {
          keep.add(match.id);
          await x.run('UPDATE job_items SET fixture_id=?, qty=?, planned_minutes=? WHERE id=?', [it.fixture_id, it.qty, it.planned_minutes, match.id]);
        } else {
          await x.run('INSERT INTO job_items(job_id,fixture_id,qty,planned_minutes) VALUES (?,?,?,?)', [id, it.fixture_id, it.qty, it.planned_minutes]);
        }
      }
      for (const o of oldItems) {
        if (keep.has(o.id)) continue;
        if (await x.one('SELECT 1 FROM runs WHERE job_item_id=?', [o.id])) throw bad('A fixture that already has logged time cannot be removed from the job (history is kept)');
        await x.run('DELETE FROM job_items WHERE id=?', [o.id]);
      }
      return id;
    }
    await checkAssignment(x, input.worker_id, input.crew_id, null);
    const row = await x.one(`INSERT INTO jobs(name,so_number,description,worker_id,crew_id,planned_minutes,status,created_at,updated_at)
                             VALUES (?,?,?,?,?,?, 'open', ?, ?) RETURNING id`,
    [input.name, input.so_number, input.description, input.worker_id, input.crew_id, input.planned_minutes, t, t]);
    for (const it of input.items) {
      await x.run('INSERT INTO job_items(job_id,fixture_id,qty,planned_minutes) VALUES (?,?,?,?)', [row.id, it.fixture_id, it.qty, it.planned_minutes]);
    }
    return row.id;
  }

  async function setJobStatus(x, jobId, status) {
    const t = now();
    if (status === 'done') {
      if (await x.one('SELECT 1 FROM runs WHERE job_id=? AND ended_at IS NULL', [jobId])) throw bad('Stop the running timer before marking the job done');
      await x.run("UPDATE jobs SET status='done', completed_at=COALESCE(completed_at, ?), updated_at=? WHERE id=?", [t, t, jobId]);
      await x.run('UPDATE job_items SET done=1 WHERE job_id=?', [jobId]);
    } else if (status === 'open' || status === 'in_progress') {
      const anyRuns = await x.one('SELECT 1 FROM runs WHERE job_id=?', [jobId]);
      const s = status === 'open' && anyRuns ? 'in_progress' : status;
      await x.run('UPDATE jobs SET status=?, completed_at=NULL, updated_at=? WHERE id=?', [s, t, jobId]);
    } else throw bad('Invalid status');
  }

  // ---------- tablet access ----------
  async function canAccessJob(x, user, job) {
    if (!job) return false;
    if (user.role === 'admin') return true;
    if (user.role === 'leader') {
      const crew = await crewOf(x, user.id);
      return !!(crew && job.crew_id === crew.id);
    }
    return job.worker_id === user.id;
  }

  async function visibleJobs(x, user, includeDone = false) {
    const statusClause = includeDone ? 'TRUE' : "j.status <> 'done'";
    if (user.role === 'admin') return jobDetails(x, statusClause);
    if (user.role === 'leader') {
      const crew = await crewOf(x, user.id);
      if (!crew) return [];
      return jobDetails(x, `${statusClause} AND j.crew_id = ?`, [crew.id]);
    }
    return jobDetails(x, `${statusClause} AND j.worker_id = ?`, [user.id]);
  }

  function clampAt(at, min = 0) {
    const t = now();
    let v = Number(at);
    if (!Number.isFinite(v) || v > t || v < t - MAX_BACKDATE_MS) v = t;
    return Math.max(Math.round(v), min);
  }

  async function startRun(x, user, jobItemId, at) {
    const item = await x.one('SELECT * FROM job_items WHERE id=?', [jobItemId]);
    if (!item) throw new HttpError(404, 'Item not found');
    const job = await x.one('SELECT * FROM jobs WHERE id=? FOR UPDATE', [item.job_id]);
    if (!(await canAccessJob(x, user, job))) throw new HttpError(403, 'This job is not assigned to you');
    if (job.status === 'done') throw bad('This job is already marked done');
    if (item.done) throw bad('This item is already marked done');
    let ownerCrew = null, ownerWorker = null;
    if (user.role === 'worker' || (job.worker_id === user.id && user.role !== 'admin')) ownerWorker = user.id;
    else if (job.crew_id) ownerCrew = job.crew_id;
    else if (job.worker_id) ownerWorker = job.worker_id;
    else throw bad('Assign this job to a crew or a worker first');
    if (await x.one('SELECT 1 FROM runs WHERE job_item_id=? AND ended_at IS NULL', [item.id])) throw new HttpError(409, 'This fixture\'s timer is already running');
    // Several fixtures of the SAME job may run at once; a different job must be stopped first.
    const busy = ownerCrew
      ? await x.one('SELECT r.id, j.name FROM runs r JOIN jobs j ON j.id=r.job_id WHERE r.ended_at IS NULL AND r.owner_crew_id=? AND r.job_id<>?', [ownerCrew, job.id])
      : await x.one('SELECT r.id, j.name FROM runs r JOIN jobs j ON j.id=r.job_id WHERE r.ended_at IS NULL AND r.owner_worker_id=? AND r.job_id<>?', [ownerWorker, job.id]);
    if (busy) throw new HttpError(409, `A timer is running on another job (${busy.name}). Stop it first.`);
    const last = await x.one('SELECT * FROM runs WHERE job_item_id=? AND reset_at IS NULL ORDER BY started_at DESC, id DESC LIMIT 1', [item.id]);
    const resumeOf = last && last.paused && last.ended_at ? last : null;
    const t = clampAt(at, resumeOf ? resumeOf.ended_at : 0);
    const run = await x.one(`INSERT INTO runs(job_id,job_item_id,owner_crew_id,owner_worker_id,started_by,started_at,session_id)
                             VALUES (?,?,?,?,?,?,?) RETURNING id`, [job.id, item.id, ownerCrew, ownerWorker, user.id, t, resumeOf ? (resumeOf.session_id || resumeOf.id) : null]);
    await logEvent(x, { job_id: job.id, job_item_id: item.id, run_id: run.id, user_id: user.id, type: resumeOf ? 'resume' : 'start', at: t });
    if (ownerCrew) {
      for (const m of await x.all('SELECT user_id FROM crew_members WHERE crew_id=?', [ownerCrew])) {
        await x.run('INSERT INTO run_participants(run_id,user_id,joined_at) VALUES (?,?,?)', [run.id, m.user_id, t]);
      }
    } else await x.run('INSERT INTO run_participants(run_id,user_id,joined_at) VALUES (?,?,?)', [run.id, ownerWorker, t]);
    if (job.status === 'open') await x.run("UPDATE jobs SET status='in_progress', updated_at=? WHERE id=?", [now(), job.id]);
    return run.id;
  }

  function parsePhoto(dataUrl) {
    const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
    if (!m) throw bad('Photo must be a JPEG, PNG or WebP image');
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > MAX_PHOTO_BYTES) throw bad('Photo is too large (max 3 MB)');
    const ext = m[1] === 'jpg' ? 'jpeg' : m[1];
    return { buf, mime: `image/${ext}`, ext };
  }

  async function stopRun(x, user, runId, { qty, notes, photo, at }) {
    const run = await x.one('SELECT * FROM runs WHERE id=? FOR UPDATE', [runId]);
    if (!run) throw new HttpError(404, 'Timer not found');
    const job = await x.one('SELECT * FROM jobs WHERE id=?', [run.job_id]);
    if (!(await canAccessJob(x, user, job))) throw new HttpError(403, 'This job is not assigned to you');
    if (run.reset_at) throw bad('This timer was reset');
    const finalizing = run.ended_at && run.paused; // STOP pressed while paused
    if (run.ended_at && !finalizing) return run; // idempotent (offline replays)
    const q = Number(qty);
    if (!Number.isInteger(q) || q < 0 || q > 100000) throw bad('Enter how many items were completed (0 or more)');
    const t = finalizing ? run.ended_at : clampAt(at, run.started_at);
    let photoName = null;
    if (photo) {
      const p = parsePhoto(photo);
      photoName = `run-${runId}-${crypto.randomBytes(6).toString('hex')}.${p.ext}`;
      await x.run('INSERT INTO photos(name,run_id,mime,data,created_at) VALUES (?,?,?,?,?)', [photoName, runId, p.mime, p.buf, now()]);
    }
    await x.run('UPDATE runs SET ended_at=?, qty_completed=?, notes=?, photo=?, paused=0 WHERE id=?', [t, q, str(notes, 2000), photoName, runId]);
    await x.run('UPDATE run_participants SET left_at=? WHERE run_id=? AND left_at IS NULL', [t, runId]);
    const ses = await sessionRuns(x, run);
    await logEvent(x, { job_id: run.job_id, job_item_id: run.job_item_id, run_id: run.id, user_id: user.id, type: 'stop', at: finalizing ? now() : t,
      minutes: ses.minutes, qty: q, details: str(notes, 2000) });
    const out = await x.one('SELECT * FROM runs WHERE id=?', [runId]);
    return { ...out, session_minutes: ses.minutes };
  }

  async function sessionRuns(x, run) {
    const sid = run.session_id || run.id;
    const rows = await x.all('SELECT * FROM runs WHERE (id=? OR session_id=?) ORDER BY started_at', [sid, sid]);
    return { rows, minutes: round2(rows.reduce((s, r) => s + ((r.ended_at || now()) - r.started_at), 0) / 60000) };
  }

  async function logEvent(x, e) {
    await x.run('INSERT INTO job_events(job_id,job_item_id,run_id,user_id,type,minutes,qty,details,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [e.job_id, e.job_item_id ?? null, e.run_id ?? null, e.user_id ?? null, e.type, e.minutes ?? null, e.qty ?? null, e.details || '', e.at || now()]);
  }

  async function jobEvents(x, ids, limit = 60) {
    if (!ids.length) return new Map();
    const rows = await x.all(`
      SELECT e.*, u.name user_name, f.name fixture_name, f.size fixture_size
      FROM job_events e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN job_items ji ON ji.id=e.job_item_id LEFT JOIN fixtures f ON f.id=ji.fixture_id
      WHERE e.job_id = ANY(?::int[]) ORDER BY e.created_at DESC, e.id DESC`, [ids]);
    const map = new Map();
    for (const r of rows) {
      if (!map.has(r.job_id)) map.set(r.job_id, []);
      const list = map.get(r.job_id);
      if (list.length < limit) list.push({ id: r.id, type: r.type, at: r.created_at, user_name: r.user_name, minutes: r.minutes, qty: r.qty, details: r.details,
        job_item_id: r.job_item_id, fixture: r.fixture_name ? `${r.fixture_name}${r.fixture_size ? ` (${r.fixture_size})` : ''}` : null });
    }
    return map;
  }

  async function pauseRun(x, user, runId, at) {
    const run = await x.one('SELECT * FROM runs WHERE id=? FOR UPDATE', [runId]);
    if (!run) throw new HttpError(404, 'Timer not found');
    const job = await x.one('SELECT * FROM jobs WHERE id=?', [run.job_id]);
    if (!(await canAccessJob(x, user, job))) throw new HttpError(403, 'This job is not assigned to you');
    if (run.ended_at) return run; // idempotent (offline replays)
    const t = clampAt(at, run.started_at);
    await x.run('UPDATE runs SET ended_at=?, qty_completed=0, paused=1 WHERE id=?', [t, runId]);
    await x.run('UPDATE run_participants SET left_at=? WHERE run_id=? AND left_at IS NULL', [t, runId]);
    const ses = await sessionRuns(x, run);
    await logEvent(x, { job_id: run.job_id, job_item_id: run.job_item_id, run_id: run.id, user_id: user.id, type: 'pause', at: t, minutes: ses.minutes });
    return x.one('SELECT * FROM runs WHERE id=?', [runId]);
  }

  // RESET: cancel the fixture's current (running or paused) timer session. Nothing is deleted:
  // the runs are kept with reset_at/reset_by (and excluded from totals) and the reset is logged in the job history.
  async function resetItem(x, user, itemId) {
    const item = await x.one('SELECT * FROM job_items WHERE id=?', [itemId]);
    if (!item) throw new HttpError(404, 'Item not found');
    const job = await x.one('SELECT * FROM jobs WHERE id=? FOR UPDATE', [item.job_id]);
    if (!(await canAccessJob(x, user, job))) throw new HttpError(403, 'This job is not assigned to you');
    const last = await x.one('SELECT * FROM runs WHERE job_item_id=? AND reset_at IS NULL ORDER BY started_at DESC, id DESC LIMIT 1', [item.id]);
    if (!last || (last.ended_at && !last.paused)) throw bad('Nothing to reset: this fixture has no running or paused timer');
    const t = now();
    if (!last.ended_at) {
      await x.run('UPDATE runs SET ended_at=?, qty_completed=0 WHERE id=?', [t, last.id]);
      await x.run('UPDATE run_participants SET left_at=? WHERE run_id=? AND left_at IS NULL', [t, last.id]);
    }
    const ses = await sessionRuns(x, last);
    const ids = ses.rows.map(r => r.id);
    await x.run('UPDATE runs SET reset_at=?, reset_by=?, paused=0 WHERE id = ANY(?::int[])', [t, user.id, ids]);
    const from = Math.min(...ses.rows.map(r => r.started_at));
    await logEvent(x, { job_id: job.id, job_item_id: item.id, run_id: last.id, user_id: user.id, type: 'reset', at: t, minutes: ses.minutes, qty: 0,
      details: `Reset ${ses.minutes} min of timer time (${ids.length} segment${ids.length > 1 ? 's' : ''}, started ${new Date(from).toISOString()}). Kept in the database, not counted in totals.` });
    return { job_id: job.id, minutes: ses.minutes, runs: ids.length };
  }

  // ---------- reports ----------
  const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayKey = (ms) => dayFmt.format(new Date(ms));
  function weekKey(ms) {
    const [y, m, d] = dayKey(ms).split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    const dow = (date.getUTCDay() + 6) % 7; // Monday = 0
    date.setUTCDate(date.getUTCDate() - dow);
    return date.toISOString().slice(0, 10);
  }

  // ---------- weekly report ----------
  // Local midnight (in the app time zone) of a YYYY-MM-DD date, as epoch ms.
  function tzMidnight(date) {
    const guess = Date.parse(`${date}T00:00:00Z`);
    const off = (ms) => {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        .formatToParts(new Date(ms)).map(v => [v.type, v.value]));
      return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
    };
    let t = guess - off(guess);
    t = guess - off(t); // settle across a DST change
    return t;
  }
  const addDays = (date, n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

  async function weeklyReport(x, weekStart) {
    const start = tzMidnight(weekStart);
    const endDate = addDays(weekStart, 7);
    const end = tzMidnight(endDate);
    const t = now();
    const clip = (a, b) => Math.max(0, Math.min(b ?? t, end) - Math.max(a, start));
    const days = [...Array(7)].map((_, i) => addDays(weekStart, i));
    const runs = await x.all(`
      SELECT r.*, j.name job_name, j.so_number, ji.fixture_id, f.name fixture_name, f.size fixture_size, f.time_per_item,
             c.name crew_name, w.name worker_name
      FROM runs r JOIN jobs j ON j.id=r.job_id JOIN job_items ji ON ji.id=r.job_item_id JOIN fixtures f ON f.id=ji.fixture_id
      LEFT JOIN crews c ON c.id=r.owner_crew_id LEFT JOIN users w ON w.id=r.owner_worker_id
      WHERE r.reset_at IS NULL AND r.started_at < ? AND COALESCE(r.ended_at, ?) > ?`, [end, t, start]);
    const parts = await x.all(`
      SELECT p.*, u.name FROM run_participants p JOIN runs r ON r.id=p.run_id JOIN users u ON u.id=p.user_id
      WHERE r.reset_at IS NULL AND p.joined_at < ? AND COALESCE(p.left_at, ?) > ?`, [end, t, start]);
    const madeIn = (r) => r.ended_at && r.ended_at >= start && r.ended_at < end ? (r.qty_completed || 0) : 0;
    const add = (m, k, init) => { if (!m.has(k)) m.set(k, init()); return m.get(k); };
    const sessions = new Set();
    let totalMs = 0, totalItems = 0;
    const crews = new Map(), jobs = new Map(), fixtures = new Map(), people = new Map();
    for (const r of runs) {
      const ms = clip(r.started_at, r.ended_at), q = madeIn(r);
      totalMs += ms; totalItems += q; sessions.add(r.session_id || r.id);
      const ck = r.owner_crew_id ? `c${r.owner_crew_id}` : `w${r.owner_worker_id}`;
      const c = add(crews, ck, () => ({ name: r.crew_name || `${r.worker_name} (individual)`, ms: 0, items: 0, jobs: new Set() }));
      c.ms += ms; c.items += q; c.jobs.add(r.job_id);
      const j = add(jobs, r.job_id, () => ({ id: r.job_id, ms: 0, items: 0 }));
      j.ms += ms; j.items += q;
      const f = add(fixtures, r.fixture_id, () => ({ name: r.fixture_name, size: r.fixture_size, admin_time: r.time_per_item, ms: 0, items: 0, sessions: new Set(), doneMs: 0 }));
      f.ms += ms; f.items += q;
    }
    // minutes per item this week: whole sessions that finished this week with a quantity
    const finished = runs.filter(r => r.qty_completed > 0 && r.ended_at >= start && r.ended_at < end);
    for (const r of finished) {
      const sid = r.session_id || r.id;
      const seg = await x.all('SELECT started_at, ended_at FROM runs WHERE (id=? OR session_id=?) AND reset_at IS NULL', [sid, sid]);
      const f = fixtures.get(r.fixture_id);
      if (f && !f.sessions.has(sid)) { f.sessions.add(sid); f.doneMs += seg.reduce((s, o) => s + ((o.ended_at || t) - o.started_at), 0); f.doneItems = (f.doneItems || 0) + r.qty_completed; }
    }
    for (const p of parts) {
      const o = add(people, p.user_id, () => ({ name: p.name, ms: 0, daily: Object.fromEntries(days.map(d => [d, 0])) }));
      const a = Math.max(p.joined_at, start), b = Math.min(p.left_at ?? t, end);
      if (b <= a) continue;
      o.ms += b - a;
      for (let i = 0; i < 7; i++) {
        const ds = tzMidnight(days[i]), de = tzMidnight(addDays(days[i], 1));
        o.daily[days[i]] += Math.max(0, Math.min(b, de) - Math.max(a, ds));
      }
    }
    const jobRows = await jobDetails(x, `(j.id = ANY(?::int[]) OR (j.completed_at >= ? AND j.completed_at < ?) OR (j.created_at >= ? AND j.created_at < ?))`,
      [[...jobs.keys()], start, end, start, end]);
    const events = await x.all(`SELECT e.type, COUNT(*)::int n FROM job_events e WHERE e.created_at >= ? AND e.created_at < ? GROUP BY e.type`, [start, end]);
    const ev = Object.fromEntries(events.map(e => [e.type, e.n]));
    const resets = await x.all(`SELECT e.created_at, e.minutes, u.name user_name, j.name job_name, j.so_number, f.name fixture_name
      FROM job_events e LEFT JOIN users u ON u.id=e.user_id JOIN jobs j ON j.id=e.job_id LEFT JOIN job_items ji ON ji.id=e.job_item_id LEFT JOIN fixtures f ON f.id=ji.fixture_id
      WHERE e.type='reset' AND e.created_at >= ? AND e.created_at < ? ORDER BY e.created_at`, [start, end]);
    const min = (ms) => round2(ms / 60000);
    return {
      week_start: weekStart, week_end: addDays(weekStart, 6), timezone: tz, generated_at: t, days,
      summary: {
        timer_minutes: min(totalMs), items_made: totalItems, timer_sessions: sessions.size,
        people_worked: [...people.values()].filter(p => p.ms > 0).length,
        jobs_worked: jobs.size, jobs_completed: jobRows.filter(j => j.completed_at >= start && j.completed_at < end).length,
        jobs_created: jobRows.filter(j => j.created_at >= start && j.created_at < end).length,
        minutes_per_item: totalItems ? round2(totalMs / 60000 / totalItems) : null,
        pauses: ev.pause || 0, resets: ev.reset || 0,
      },
      crews: [...crews.values()].map(c => ({ name: c.name, minutes: min(c.ms), items: c.items, jobs: c.jobs.size })).sort((a, b) => b.minutes - a.minutes),
      people: [...people.values()].filter(p => p.ms > 0).map(p => ({ name: p.name, minutes: min(p.ms), daily: Object.fromEntries(Object.entries(p.daily).map(([k, v]) => [k, min(v)])) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      jobs: jobRows.map(j => {
        const w = jobs.get(j.id) || { ms: 0, items: 0 };
        return { so_number: j.so_number, name: j.name, assigned: j.crew_name || j.worker_name || '', status: j.status,
          planned_minutes: j.planned_minutes, logged_total: j.logged_minutes, logged_week: min(w.ms), items_week: w.items,
          done_qty: j.done_qty, total_qty: j.total_qty, progress: j.progress, completed_at: j.completed_at, over_plan: j.planned_minutes != null && j.logged_minutes > j.planned_minutes };
      }).sort((a, b) => (b.logged_week - a.logged_week) || String(a.so_number).localeCompare(String(b.so_number))),
      fixtures: [...fixtures.values()].map(f => ({ label: `${f.name}${f.size ? ` (${f.size})` : ''}`, minutes: min(f.ms), items: f.items,
        min_per_item: f.doneItems ? round2(f.doneMs / 60000 / f.doneItems) : null, admin_time: f.admin_time ?? null })).sort((a, b) => b.minutes - a.minutes),
      resets: resets.map(r => ({ at: r.created_at, minutes: r.minutes, user: r.user_name, job: `${r.so_number ? `SO# ${r.so_number} ` : ''}${r.job_name}`, fixture: r.fixture_name })),
    };
  }

  async function rollups(x, days = 14) {
    const t = now();
    const since = t - days * 86400000;
    const parts = await x.all(`
      SELECT p.user_id, p.joined_at, p.left_at, r.id run_id, r.started_at, r.ended_at, r.qty_completed, r.job_item_id,
             u.name, ji.fixture_id
      FROM run_participants p JOIN runs r ON r.id=p.run_id JOIN users u ON u.id=p.user_id
      JOIN job_items ji ON ji.id=r.job_item_id
      WHERE COALESCE(p.left_at, ?) >= ? AND r.reset_at IS NULL`, [t, since]);
    const people = new Map();
    for (const p of parts) {
      const mins = ((p.left_at || t) - p.joined_at) / 60000;
      if (!people.has(p.user_id)) people.set(p.user_id, { user_id: p.user_id, name: p.name, daily: {}, weekly: {}, minutes: 0, items: 0 });
      const o = people.get(p.user_id);
      o.minutes += mins;
      const dk = dayKey(p.joined_at), wk = weekKey(p.joined_at);
      o.daily[dk] = (o.daily[dk] || 0) + mins;
      o.weekly[wk] = (o.weekly[wk] || 0) + mins;
      // credit items in proportion to the share of the run this person was present for
      if (p.ended_at && p.qty_completed) {
        const runMs = p.ended_at - p.started_at;
        const share = runMs > 0 ? ((p.left_at || p.ended_at) - p.joined_at) / runMs : 1;
        o.items += p.qty_completed * Math.min(1, Math.max(0, share));
      }
    }
    const perWorker = [...people.values()].map(o => ({
      ...o, minutes: round2(o.minutes), items: round2(o.items),
      minutes_per_item: o.items > 0 ? round2(o.minutes / o.items) : null,
      daily: Object.fromEntries(Object.entries(o.daily).map(([k, v]) => [k, round2(v)])),
      weekly: Object.fromEntries(Object.entries(o.weekly).map(([k, v]) => [k, round2(v)])),
    })).sort((a, b) => a.name.localeCompare(b.name));
    const hist = await fixtureHistory(x, true);
    const perFixture = (await x.all('SELECT id, name, size FROM fixtures')).filter(f => hist.has(f.id)).map(f => ({ ...f, ...hist.get(f.id) }));
    const dayList = [];
    for (let i = days - 1; i >= 0; i--) {
      const k = dayKey(t - i * 86400000);
      if (!dayList.includes(k)) dayList.push(k);
    }
    const weekList = [...new Set(dayList.map(d => weekKey(Date.parse(d + 'T12:00:00Z'))))];
    return { timezone: tz, days: dayList, weeks: weekList, per_worker: perWorker, per_fixture: perFixture };
  }

  async function listRuns(x, status, limit = 200) {
    const t = now();
    const where = (status === 'running' ? 'r.ended_at IS NULL' : status === 'completed' ? 'r.ended_at IS NOT NULL' : 'TRUE') + ' AND r.reset_at IS NULL';
    const rows = await x.all(`
      SELECT r.*, j.name job_name, j.so_number, f.name fixture_name, f.size fixture_size, c.name crew_name,
             w.name worker_name, s.name started_by_name
      FROM runs r JOIN jobs j ON j.id=r.job_id JOIN job_items ji ON ji.id=r.job_item_id JOIN fixtures f ON f.id=ji.fixture_id
      LEFT JOIN crews c ON c.id=r.owner_crew_id LEFT JOIN users w ON w.id=r.owner_worker_id JOIN users s ON s.id=r.started_by
      WHERE ${where} ORDER BY r.started_at DESC LIMIT ?`, [limit]);
    if (!rows.length) return [];
    const parts = await x.all(`SELECT p.run_id, u.name, p.joined_at, p.left_at FROM run_participants p JOIN users u ON u.id=p.user_id
                               WHERE p.run_id = ANY(?::int[]) ORDER BY p.joined_at`, [rows.map(r => r.id)]);
    return rows.map(r => {
      const minutes = runMinutes(r, t);
      return {
        ...r, minutes: round2(minutes),
        minutes_per_item: r.ended_at && r.qty_completed > 0 ? round2(minutes / r.qty_completed) : null,
        participants: parts.filter(p => p.run_id === r.id).map(p => ({ name: p.name, joined_at: p.joined_at, left_at: p.left_at, active: !p.left_at })),
      };
    });
  }

  async function boardData(x) {
    const crews = await x.all(`SELECT c.*, u.name leader_name FROM crews c LEFT JOIN users u ON u.id=c.leader_id WHERE c.archived=0 ORDER BY lower(c.name)`);
    const members = await x.all(`SELECT m.crew_id, u.id, u.name, u.role FROM crew_members m JOIN users u ON u.id=m.user_id ORDER BY lower(u.name)`);
    const pool = await x.all(`SELECT u.id, u.name, u.role FROM users u WHERE u.role<>'admin' AND u.active=1
                              AND u.id NOT IN (SELECT user_id FROM crew_members) ORDER BY lower(u.name)`);
    const openJobs = await jobDetails(x, "j.status <> 'done'");
    const runningPeople = new Set((await x.all(`SELECT p.user_id FROM run_participants p JOIN runs r ON r.id=p.run_id
                                               WHERE r.ended_at IS NULL AND p.left_at IS NULL`)).map(r => r.user_id));
    const mark = (p) => ({ ...p, on_timer: runningPeople.has(p.id) });
    return {
      pool: pool.map(mark),
      crews: crews.map(c => {
        const jobs = openJobs.filter(j => j.crew_id === c.id);
        const planned = jobs.reduce((s, j) => s + (j.planned_minutes || 0), 0);
        const logged = jobs.reduce((s, j) => s + j.logged_minutes, 0);
        const mem = members.filter(m => m.crew_id === c.id).map(({ crew_id, ...p }) => mark(p));
        return {
          id: c.id, name: c.name, leader_id: c.leader_id, leader_name: c.leader_name,
          members: mem,
          jobs: jobs.map(j => ({ id: j.id, name: j.name, so_number: j.so_number, progress: j.progress, running: j.running, planned_minutes: j.planned_minutes, logged_minutes: j.logged_minutes, remaining_minutes: j.remaining_minutes })),
          planned_minutes: round2(planned), logged_minutes: round2(logged), remaining_minutes: round2(planned - logged),
          load_per_person: mem.length ? round2(Math.max(0, planned - logged) / mem.length) : null,
        };
      }),
      individual_jobs: openJobs.filter(j => !j.crew_id).map(j => ({ id: j.id, name: j.name, so_number: j.so_number, worker_id: j.worker_id, worker_name: j.worker_name, progress: j.progress, running: j.running, remaining_minutes: j.remaining_minutes })),
      timelines: await jobTimelines(x, openJobs),
      stats: await boardStats(x, { crews, members, pool, openJobs, runningPeople }),
      updated_at: now(),
    };
  }

  // Job timelines for the board: planned vs logged per job and per item, plus first start / last activity.
  async function jobTimelines(x, openJobs) {
    if (!openJobs.length) return [];
    const ids = openJobs.map(j => j.id);
    const spans = await x.all(`SELECT job_id, MIN(started_at) first_start, MAX(COALESCE(ended_at, ?)) last_activity, COUNT(*)::int runs
                               FROM runs WHERE job_id = ANY(?::int[]) AND reset_at IS NULL GROUP BY job_id`, [now(), ids]);
    const ev = await jobEvents(x, ids, 15);
    return openJobs.map(j => {
      const sp = spans.find(v => v.job_id === j.id) || {};
      return {
        id: j.id, name: j.name, so_number: j.so_number, status: j.status, history: ev.get(j.id) || [], notes: j.notes, notes_by_name: j.notes_by_name, notes_at: j.notes_at,
        crew_id: j.crew_id, crew_name: j.crew_name, worker_id: j.worker_id, worker_name: j.worker_name,
        created_at: j.created_at, first_start: sp.first_start || null, last_activity: sp.last_activity || null, runs: sp.runs || 0,
        planned_minutes: j.planned_minutes, logged_minutes: j.logged_minutes, remaining_minutes: j.remaining_minutes,
        total_qty: j.total_qty, done_qty: j.done_qty, progress: j.progress, running: j.running,
        items: j.items.map(i => ({
          id: i.id, label: `${i.fixture_name}${i.fixture_size ? ` (${i.fixture_size})` : ''}`, type: i.type,
          qty: i.qty, qty_done: Math.min(i.qty_done, i.qty), done: i.done,
          planned_minutes: i.planned_minutes, logged_minutes: i.logged_minutes, minutes_per_item: i.minutes_per_item,
          running: !!i.running_run, paused: !!i.paused_run && !i.done, comment: i.comment, comment_by_name: i.comment_by_name,
        })),
      };
    });
  }

  // Headline numbers for the board.
  async function boardStats(x, { crews, members, pool, openJobs, runningPeople }) {
    const t = now();
    const today = dayKey(t);
    const recent = await x.all(`SELECT r.started_at, r.ended_at, r.qty_completed FROM runs r WHERE r.reset_at IS NULL AND (r.ended_at IS NULL OR r.ended_at > ?)`, [t - 36 * 3600000]);
    let minutesToday = 0, itemsToday = 0;
    for (const r of recent) {
      if (dayKey(r.ended_at || t) !== today) continue;
      minutesToday += ((r.ended_at || t) - r.started_at) / 60000;
      itemsToday += r.qty_completed || 0;
    }
    const doneToday = (await x.all(`SELECT completed_at FROM jobs WHERE status='done' AND completed_at > ?`, [t - 36 * 3600000]))
      .filter(j => dayKey(j.completed_at) === today).length;
    const planned = openJobs.reduce((s, j) => s + (j.planned_minutes || 0), 0);
    const logged = openJobs.reduce((s, j) => s + j.logged_minutes, 0);
    const totalQty = openJobs.reduce((s, j) => s + j.total_qty, 0);
    const doneQty = openJobs.reduce((s, j) => s + j.done_qty, 0);
    const overPlan = openJobs.filter(j => j.planned_minutes != null && j.logged_minutes > j.planned_minutes).length;
    return {
      crews: crews.length,
      people_in_crews: members.length,
      people_in_pool: pool.length,
      people_on_timer: runningPeople.size,
      open_jobs: openJobs.length,
      running_jobs: openJobs.filter(j => j.running).length,
      jobs_over_plan: overPlan,
      unassigned_jobs: openJobs.filter(j => !j.crew_id && !j.worker_id).length,
      planned_minutes: round2(planned), logged_minutes: round2(logged), remaining_minutes: round2(planned - logged),
      total_qty: totalQty, done_qty: doneQty, progress: totalQty ? Math.round((doneQty / totalQty) * 100) : 0,
      minutes_today: round2(minutesToday), items_today: itemsToday, jobs_done_today: doneToday,
    };
  }

  // ---------- lists ----------
  async function listWorkers(x) {
    return (await x.all(`
      SELECT u.id, u.name, u.role, u.username, u.temp_password, u.active, u.created_at, u.updated_at,
             c.id crew_id, c.name crew_name, (c.leader_id IS NOT NULL AND c.leader_id = u.id) is_crew_leader
      FROM users u LEFT JOIN crew_members m ON m.user_id=u.id LEFT JOIN crews c ON c.id=m.crew_id
      WHERE u.role <> 'admin' ORDER BY u.active DESC, lower(u.name)`))
      .map(u => ({ ...u, active: !!u.active, is_crew_leader: !!u.is_crew_leader, password_set_by_user: !u.temp_password }));
  }

  async function listCrews(x) {
    const crews = await x.all(`SELECT c.*, u.name leader_name, u.username leader_username FROM crews c LEFT JOIN users u ON u.id=c.leader_id
                               ORDER BY c.archived, lower(c.name)`);
    const members = await x.all(`SELECT m.crew_id, u.id, u.name, u.role, u.username FROM crew_members m JOIN users u ON u.id=m.user_id ORDER BY lower(u.name)`);
    const jobCounts = await x.all(`SELECT crew_id, (COUNT(*) FILTER (WHERE status <> 'done'))::int open, COUNT(*)::int total
                                   FROM jobs WHERE crew_id IS NOT NULL GROUP BY crew_id`);
    return crews.map(c => {
      const jc = jobCounts.find(j => j.crew_id === c.id) || {};
      return {
        ...c, archived: !!c.archived,
        members: members.filter(m => m.crew_id === c.id).map(({ crew_id, ...m }) => m),
        open_jobs: jc.open || 0, total_jobs: jc.total || 0,
      };
    });
  }

  // ---------- CSV import / export ----------
  const iso = (ms) => (ms ? new Date(ms).toISOString() : '');
  async function exportCSV(x, type) {
    if (type === 'workers') {
      return toCSV(['name', 'role', 'username', 'initial_password', 'crew', 'active', 'created'],
        (await listWorkers(x)).map(w => ({ name: w.name, role: w.role === 'leader' ? 'Leader' : 'Worker', username: w.username,
          initial_password: w.temp_password || '', crew: w.crew_name || '', active: w.active ? 'yes' : 'no', created: iso(w.created_at) })));
    }
    if (type === 'crews') {
      return toCSV(['name', 'leader_username', 'members', 'archived', 'open_jobs', 'created'],
        (await listCrews(x)).map(c => ({ name: c.name, leader_username: c.leader_username || '', members: c.members.map(m => m.username).join('; '),
          archived: c.archived ? 'yes' : 'no', open_jobs: c.open_jobs, created: iso(c.created_at) })));
    }
    if (type === 'fixtures') {
      return toCSV(['name', 'size', 'type', 'mounting_type', 'lens', 'archived', 'time_per_item_min', 'history_min_per_item', 'history_items_made'],
        (await listFixtures(x)).map(f => ({ name: f.name, size: f.size, type: f.ind ? 'IND' : f.run ? 'RUN' : '', mounting_type: f.mounting_type, lens: f.lens, archived: f.archived ? 'yes' : 'no',
          time_per_item_min: f.time_per_item ?? '', history_min_per_item: f.history ? f.history.avg_minutes : '', history_items_made: f.history ? f.history.total_qty : '' })));
    }
    if (type === 'jobs') {
      return toCSV(['name', 'so_number', 'description', 'fixtures', 'worker_username', 'crew', 'planned_minutes', 'status', 'logged_minutes', 'progress_pct', 'created', 'completed'],
        (await jobDetails(x)).map(j => ({ name: j.name, so_number: j.so_number, description: j.description,
          fixtures: j.items.map(i => `${i.fixture_name}${i.fixture_size ? ` (${i.fixture_size})` : ''} x ${i.qty}`).join('; '),
          worker_username: j.worker_username || '', crew: j.crew_name || '', planned_minutes: j.planned_minutes_custom ?? '',
          status: j.status, logged_minutes: j.logged_minutes, progress_pct: j.progress, created: iso(j.created_at), completed: iso(j.completed_at) })));
    }
    if (type === 'timers') {
      return toCSV(['job', 'so_number', 'fixture', 'crew', 'worker', 'started_by', 'started', 'ended', 'minutes', 'qty_completed', 'minutes_per_item', 'people', 'notes'],
        (await listRuns(x, 'all', 100000)).map(r => ({ job: r.job_name, so_number: r.so_number, fixture: `${r.fixture_name}${r.fixture_size ? ` (${r.fixture_size})` : ''}`,
          crew: r.crew_name || '', worker: r.worker_name || '', started_by: r.started_by_name, started: iso(r.started_at),
          ended: iso(r.ended_at), minutes: r.minutes, qty_completed: r.qty_completed ?? '',
          minutes_per_item: r.minutes_per_item ?? '', people: r.participants.map(p => p.name).join('; '), notes: r.notes })));
    }
    if (type === 'rollups') {
      const r = await rollups(x, 56);
      const rows = [];
      for (const w of r.per_worker) {
        for (const [d, m] of Object.entries(w.daily)) rows.push({ person: w.name, period: 'day', date: d, minutes: m });
        for (const [d, m] of Object.entries(w.weekly)) rows.push({ person: w.name, period: 'week (starting)', date: d, minutes: m });
      }
      return toCSV(['person', 'period', 'date', 'minutes'], rows);
    }
    throw new HttpError(404, 'Unknown export');
  }

  async function findFixture(x, label) {
    label = label.trim();
    const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(label);
    if (m) {
      const f = await x.one('SELECT * FROM fixtures WHERE lower(name)=lower(?) AND lower(size)=lower(?)', [m[1].trim(), m[2].trim()]);
      if (f) return f;
    }
    const all = await x.all('SELECT * FROM fixtures WHERE lower(name)=lower(?)', [label]);
    if (all.length === 1) return all[0];
    if (all.length > 1) throw bad(`"${label}" matches several fixtures; add the size in brackets, e.g. "${label} (4ft)"`);
    return null;
  }

  async function importCSV(type, text, actorId) {
    const rows = parseCSV(text);
    if (!rows.length) throw bad('The file has no data rows');
    return tx(async (x) => {
      const result = { created: 0, updated: 0, skipped: 0, errors: [], credentials: [] };
      for (let idx = 0; idx < rows.length; idx++) {
        const sp = `sp_${idx}`;
        await x.exec(`SAVEPOINT ${sp}`);
        const snap = { created: result.created, updated: result.updated, skipped: result.skipped, creds: result.credentials.length };
        try {
          await importRow(x, type, rows[idx], actorId, result);
          await x.exec(`RELEASE SAVEPOINT ${sp}`);
        } catch (e) {
          await x.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
          await x.exec(`RELEASE SAVEPOINT ${sp}`);
          Object.assign(result, { created: snap.created, updated: snap.updated, skipped: snap.skipped });
          result.credentials.length = snap.creds;
          const msg = e instanceof HttpError ? e.message : uniqueMessage(e);
          if (!msg) throw e;
          result.errors.push(`Row ${idx + 2}: ${msg}`);
        }
      }
      return result;
    });
  }

  async function importRow(x, type, row, actorId, result) {
    if (type === 'workers') {
      const name = str(row.name || row.worker_name || row.full_name, 100);
      if (!name) throw bad('name is empty');
      const role = validateRole(row.role || 'worker');
      const username = str(row.username, 32);
      const existing = username ? await userByUsername(x, username, true) : null;
      let personId, created = null;
      const crewName = str(row.crew, 100);
      if (existing) {
        personId = existing.id;
        const sameCrew = ((await crewOf(x, existing.id))?.name || '').toLowerCase() === crewName.toLowerCase();
        if (existing.name === name && existing.role === role && (!crewName || sameCrew)) { result.skipped++; return; }
        await updatePerson(x, existing.id, { name, role }, actorId);
        result.updated++;
      } else {
        const pw = str(row.password || row.initial_password, 128) || null;
        const c = await createPerson(x, { name, role, username, password: pw });
        personId = c.id;
        created = { name, username: c.username, password: c.password };
      }
      if (crewName) {
        const crew = await x.one('SELECT * FROM crews WHERE lower(name)=lower(?) AND archived=0', [crewName]);
        if (!crew) throw bad(`crew "${crewName}" not found (create crews first, or leave the crew column empty)`);
        await moveMember(x, personId, crew.id, actorId);
      }
      if (created) { result.created++; result.credentials.push(created); }
    } else if (type === 'crews') {
      const name = str(row.name || row.crew_name || row.crew, 100);
      if (!name) throw bad('name is empty');
      let crew = await x.one('SELECT * FROM crews WHERE lower(name)=lower(?)', [name]);
      if (!crew) {
        const t = now();
        crew = await x.one('INSERT INTO crews(name,created_at,updated_at) VALUES (?,?,?) RETURNING *', [name, t, t]);
        result.created++;
      } else {
        if (crew.archived) throw bad(`crew "${name}" is archived`);
        result.updated++;
      }
      const lookup = async (u) => {
        const p = await userByUsername(x, u, true);
        if (!p) throw bad(`unknown username "${u}"`);
        return p;
      };
      const memberNames = str(row.members, 4000).split(/[;|]/).map(s => s.trim()).filter(Boolean);
      const memberIds = [];
      for (const u of memberNames) memberIds.push((await lookup(u)).id);
      const lu = str(row.leader_username, 32);
      if (lu) {
        const leader = await lookup(lu);
        if (crew.leader_id !== leader.id) await setCrewLeader(x, crew.id, leader.id, actorId);
      }
      for (const id of memberIds) await moveMember(x, id, crew.id, actorId);
    } else if (type === 'fixtures') {
      const typeCol = str(row.type, 10).toUpperCase();
      const input = fixtureInput({
        name: row.name || row.fixture_name || row.fixture, size: row.size || row.length || row.length_diameter_size || row.length_size,
        ind: row.ind !== undefined ? row.ind : typeCol === 'IND', run: row.run !== undefined ? row.run : typeCol === 'RUN',
        mounting_type: row.mounting_type || row.mounting, lens: row.lens,
        time_per_item: row.time_per_item_min ?? row.time_per_item,
      });
      const archived = row.archived !== undefined && row.archived !== '' ? (truthy(row.archived) ? 1 : 0) : null;
      await registerLens(x, input.lens);
      const existing = await x.one('SELECT * FROM fixtures WHERE lower(name)=lower(?) AND lower(size)=lower(?)', [input.name, input.size]);
      const t = now();
      if (existing) {
        const arch = archived ?? existing.archived;
        const same = existing.ind === input.ind && existing.run === input.run && existing.mounting_type === input.mounting_type
          && existing.lens === input.lens && existing.time_per_item === input.time_per_item && existing.archived === arch;
        if (same) { result.skipped++; return; }
        await x.run('UPDATE fixtures SET ind=?, run=?, mounting_type=?, lens=?, archived=?, time_per_item=?, updated_at=? WHERE id=?',
          [input.ind, input.run, input.mounting_type, input.lens, arch, input.time_per_item, t, existing.id]);
        result.updated++;
      } else {
        await x.run('INSERT INTO fixtures(name,size,ind,run,mounting_type,lens,archived,time_per_item,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
          [input.name, input.size, input.ind, input.run, input.mounting_type, input.lens, archived ?? 0, input.time_per_item, t, t]);
        result.created++;
      }
    } else if (type === 'jobs') {
      const items = [];
      for (const part of str(row.fixtures, 4000).split(';').map(s => s.trim()).filter(Boolean)) {
        const m = /^(.*?)\s*[x×*]\s*(\d+)\s*$/i.exec(part);
        const label = m ? m[1] : part;
        const f = await findFixture(x, label);
        if (!f) throw bad(`fixture "${label}" is not in the Fixture Library`);
        items.push({ fixture_id: f.id, qty: m ? Number(m[2]) : 1 });
      }
      let worker_id = null, crew_id = null;
      const wu = str(row.worker_username || row.worker, 32);
      if (wu) {
        const w = await userByUsername(x, wu, true);
        if (!w) throw bad(`unknown worker username "${wu}"`);
        worker_id = w.id;
      }
      const cn = str(row.crew, 100);
      if (cn) {
        const c = await x.one('SELECT id FROM crews WHERE lower(name)=lower(?)', [cn]);
        if (!c) throw bad(`unknown crew "${cn}"`);
        crew_id = c.id;
      }
      const input = await jobInput(x, {
        name: row.name || row.job_name || row.name_of_the_job, so_number: row.so_number || row.so || row.sales_order || row.sales_order_number,
        description: row.description, items, worker_id, crew_id, planned_minutes: row.planned_minutes,
      });
      if (await x.one('SELECT id FROM jobs WHERE name=? AND so_number=?', [input.name, input.so_number])) { result.skipped++; return; }
      const id = await saveJob(x, input, null);
      if (str(row.status, 20).toLowerCase() === 'done') await setJobStatus(x, id, 'done');
      result.created++;
    } else throw new HttpError(404, 'Unknown import type');
  }

  async function updatePerson(x, id, b, actorId) {
    const u = await x.one("SELECT * FROM users WHERE id=? AND role<>'admin'", [id]);
    if (!u) throw new HttpError(404, 'Worker not found');
    const name = b.name !== undefined ? str(b.name, 100) : u.name;
    if (!name) throw bad('Name is required');
    const role = b.role !== undefined ? validateRole(b.role) : u.role;
    const active = b.active !== undefined ? (truthy(b.active) ? 1 : 0) : u.active;
    await x.run('UPDATE users SET name=?, role=?, active=?, updated_at=? WHERE id=?', [name, role, active, now(), id]);
    if (role !== 'leader') await x.run('UPDATE crews SET leader_id=NULL WHERE leader_id=?', [id]);
    if (!active) {
      await moveMember(x, id, null, actorId);
      await x.run('DELETE FROM sessions WHERE user_id=?', [id]);
    }
  }

  function uniqueMessage(e) {
    if (!e || e.code !== '23505') return null;
    if (/crews_name/.test(e.constraint || e.message)) return 'A crew with that name already exists';
    if (/username/.test(e.constraint || e.message)) return 'That username is already taken';
    return 'That record already exists';
  }

  // ======================================================================
  // HTTP layer
  // ======================================================================
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'SAMEORIGIN');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });

  // Everything under /api waits for the database to be ready (cold starts on Vercel).
  app.use('/api', async (req, res, next) => {
    try { await ready; next(); } catch (e) { res.status(503).json({ error: 'The database is not available. Check the DATABASE_URL setting.' }); }
  });
  app.use(express.json({ limit: '4mb' }));
  app.use(express.text({ type: ['text/csv', 'text/plain'], limit: '4mb' }));

  // CSRF guard: state-changing API calls must be JSON or CSV (forces a CORS preflight cross-site).
  app.use('/api', (req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const ct = req.headers['content-type'] || '';
      if (!/application\/json|text\/csv/.test(ct)) return res.status(415).json({ error: 'Unsupported content type' });
    }
    next();
  });

  function parseCookies(h) {
    const out = {};
    (h || '').split(';').forEach(p => {
      const i = p.indexOf('=');
      if (i > 0) { try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch {} }
    });
    return out;
  }
  const COOKIE = 'wirecrew_session';
  const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');
  app.use('/api', async (req, res, next) => {
    try {
      const token = parseCookies(req.headers.cookie)[COOKIE];
      if (token) {
        const s = await db.one('SELECT * FROM sessions WHERE token=?', [hashToken(token)]);
        if (s && s.expires_at > now()) {
          const u = await db.one('SELECT * FROM users WHERE id=? AND active=1', [s.user_id]);
          if (u) { req.user = u; req.sessionToken = token; }
        }
      }
      next();
    } catch (e) { next(e); }
  });
  async function setSession(req, res, userId) {
    const token = crypto.randomBytes(32).toString('hex');
    await db.run('INSERT INTO sessions(token,user_id,expires_at) VALUES (?,?,?)', [hashToken(token), userId, now() + SESSION_DAYS * 86400000]);
    await db.run('DELETE FROM sessions WHERE expires_at < ?', [now()]);
    res.set('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${(secureCookie || req.secure) ? '; Secure' : ''}`);
  }
  const publicUser = async (u) => ({
    id: u.id, name: u.name, role: u.role, username: u.username, must_change_password: !!u.temp_password,
    crew: u.role === 'admin' ? null : await crewOf(db, u.id),
  });

  const wrap = (fn) => async (req, res) => {
    try {
      const out = await fn(req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (e) {
      if (res.headersSent) return;
      if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
      const u = uniqueMessage(e);
      if (u) return res.status(400).json({ error: u });
      console.error(e);
      res.status(500).json({ error: 'Something went wrong on the server' });
    }
  };
  const auth = (req, res, next) => req.user ? next() : res.status(401).json({ error: 'Please sign in' });
  const admin = (req, res, next) => !req.user ? res.status(401).json({ error: 'Please sign in' })
    : req.user.role !== 'admin' ? res.status(403).json({ error: 'Admins only' }) : next();

  // --- login throttle (per IP + username), stored in the database so it works across serverless instances ---
  const WINDOW = 10 * 60000;
  async function throttled(key) {
    const a = await db.one('SELECT * FROM login_attempts WHERE key=?', [key]);
    return !!(a && a.count >= 8 && now() - a.first_at < WINDOW);
  }
  async function failed(key) {
    const t = now();
    await db.run(`INSERT INTO login_attempts(key,count,first_at) VALUES (?,1,?)
                  ON CONFLICT (key) DO UPDATE SET
                    count = CASE WHEN ? - login_attempts.first_at > ? THEN 1 ELSE login_attempts.count + 1 END,
                    first_at = CASE WHEN ? - login_attempts.first_at > ? THEN ? ELSE login_attempts.first_at END`,
    [key, t, t, WINDOW, t, WINDOW, t]);
  }

  app.get('/api/health', wrap(async () => {
    await db.one('SELECT 1 AS ok');
    return { ok: true, app: 'WIRECREW', version: APP_VERSION, database: db.kind };
  }));

  app.post('/api/login', wrap(async (req, res) => {
    const username = str(req.body?.username, 64);
    const password = String(req.body?.password || '');
    const key = `${req.ip}|${username.toLowerCase()}`;
    if (await throttled(key)) throw new HttpError(429, 'Too many attempts. Wait 10 minutes and try again.');
    const u = await userByUsername(db, username);
    if (!u || !bcrypt.compareSync(password, u.password_hash)) { await failed(key); throw new HttpError(401, 'Wrong username or password'); }
    if (!u.active) throw new HttpError(403, 'This account is deactivated. Ask your admin.');
    await db.run('DELETE FROM login_attempts WHERE key=? OR first_at < ?', [key, now() - WINDOW]);
    await setSession(req, res, u.id);
    return { user: await publicUser(u) };
  }));
  app.post('/api/logout', wrap(async (req, res) => {
    if (req.sessionToken) await db.run('DELETE FROM sessions WHERE token=?', [hashToken(req.sessionToken)]);
    res.set('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    return { ok: true };
  }));
  app.get('/api/me', auth, wrap(async (req) => ({ user: await publicUser(req.user), version: APP_VERSION })));

  // A person changes their own username / password.
  app.post('/api/me/credentials', auth, wrap(async (req) => {
    const u = req.user;
    const b = req.body || {};
    if (!bcrypt.compareSync(String(b.current_password || ''), u.password_hash)) throw bad('Current password is wrong');
    const newUsername = str(b.new_username, 32);
    const newPassword = b.new_password ? String(b.new_password) : '';
    if (!newUsername && !newPassword) throw bad('Enter a new username or a new password');
    if (newUsername && newUsername.toLowerCase() !== u.username.toLowerCase()) {
      validateUsername(newUsername);
      if (await usernameTaken(db, newUsername, u.id)) throw bad('That username is already taken');
    }
    if (newPassword) validatePassword(newPassword);
    await db.run('UPDATE users SET username=?, password_hash=?, temp_password=?, updated_at=? WHERE id=?',
      [newUsername || u.username, newPassword ? bcrypt.hashSync(newPassword, 10) : u.password_hash,
        newPassword ? null : u.temp_password, now(), u.id]);
    if (newPassword) await db.run('DELETE FROM sessions WHERE user_id=? AND token<>?', [u.id, hashToken(req.sessionToken)]);
    return { user: await publicUser(await db.one('SELECT * FROM users WHERE id=?', [u.id])) };
  }));

  // ---- workers ----
  app.get('/api/workers', admin, wrap(() => listWorkers(db)));
  app.post('/api/workers', admin, wrap(async (req) => {
    const c = await tx((x) => createPerson(x, req.body || {}));
    return { worker: (await listWorkers(db)).find(w => w.id === c.id), credentials: { username: c.username, password: c.password } };
  }));
  app.put('/api/workers/:id', admin, wrap(async (req) => {
    const id = Number(req.params.id);
    await tx((x) => updatePerson(x, id, req.body || {}, req.user.id));
    return (await listWorkers(db)).find(w => w.id === id);
  }));
  app.post('/api/workers/:id/credentials', admin, wrap(async (req) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const u = await db.one("SELECT * FROM users WHERE id=? AND role<>'admin'", [id]);
    if (!u) throw new HttpError(404, 'Worker not found');
    const username = str(b.username, 32) || u.username;
    validateUsername(username);
    if (await usernameTaken(db, username, id)) throw bad('That username is already taken');
    const password = b.password ? String(b.password) : (b.generate_password ? randomPassword() : null);
    if (password) validatePassword(password);
    await db.run('UPDATE users SET username=?, password_hash=?, temp_password=?, updated_at=? WHERE id=?',
      [username, password ? bcrypt.hashSync(password, 10) : u.password_hash, password || u.temp_password, now(), id]);
    if (password) await db.run('DELETE FROM sessions WHERE user_id=?', [id]);
    return { username, password: password || null };
  }));

  // ---- crews ----
  app.get('/api/crews', admin, wrap(() => listCrews(db)));
  async function saveCrew(x, b, id, actorId) {
    const name = str(b.name, 100);
    if (!name) throw bad('Crew name is required');
    const t = now();
    let crewId = id;
    if (id) {
      const c = await x.one('SELECT * FROM crews WHERE id=?', [id]);
      if (!c) throw new HttpError(404, 'Crew not found');
      await x.run('UPDATE crews SET name=?, updated_at=? WHERE id=?', [name, t, id]);
      if (b.archived !== undefined) {
        const arch = truthy(b.archived);
        if (arch && !c.archived) {
          if (await x.one('SELECT 1 FROM runs WHERE owner_crew_id=? AND ended_at IS NULL', [id])) throw bad('Stop the crew\'s running timer first');
          for (const m of await x.all('SELECT user_id FROM crew_members WHERE crew_id=?', [id])) await moveMember(x, m.user_id, null, actorId);
          await x.run('UPDATE crews SET archived=1, leader_id=NULL WHERE id=?', [id]);
          return crewId;
        }
        if (!arch && c.archived) await x.run('UPDATE crews SET archived=0 WHERE id=?', [id]);
      }
    } else {
      crewId = (await x.one('INSERT INTO crews(name,created_at,updated_at) VALUES (?,?,?) RETURNING id', [name, t, t])).id;
    }
    const leaderId = optId(b.leader_id);
    const current = await x.one('SELECT * FROM crews WHERE id=?', [crewId]);
    if (current.archived) return crewId;
    if (leaderId !== current.leader_id) await setCrewLeader(x, crewId, leaderId, actorId);
    if (Array.isArray(b.member_ids)) await setCrewMembers(x, crewId, b.member_ids.map(optId).filter(Boolean), actorId);
    return crewId;
  }
  app.post('/api/crews', admin, wrap(async (req) => {
    const id = await tx((x) => saveCrew(x, req.body || {}, null, req.user.id));
    return (await listCrews(db)).find(c => c.id === id);
  }));
  app.put('/api/crews/:id', admin, wrap(async (req) => {
    const id = await tx((x) => saveCrew(x, req.body || {}, Number(req.params.id), req.user.id));
    return (await listCrews(db)).find(c => c.id === id);
  }));

  // ---- fixtures ----
  app.get('/api/fixtures', auth, wrap(() => listFixtures(db)));
  app.get('/api/fixtures/lenses', auth, wrap(() => listLenses(db)));
  app.post('/api/fixtures', admin, wrap(async (req) => {
    const f = fixtureInput(req.body || {});
    const t = now();
    const id = await tx(async (x) => {
      await registerLens(x, f.lens);
      return (await x.one('INSERT INTO fixtures(name,size,ind,run,mounting_type,lens,time_per_item,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?) RETURNING id',
        [f.name, f.size, f.ind, f.run, f.mounting_type, f.lens, f.time_per_item, t, t])).id;
    });
    return (await listFixtures(db)).find(v => v.id === id);
  }));
  const fixtureParam = async (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !(await fixtureById(db, id))) throw new HttpError(404, 'Fixture not found');
    return id;
  };
  app.put('/api/fixtures/:id', admin, wrap(async (req) => {
    const id = await fixtureParam(req);
    const f = fixtureInput(req.body || {});
    await tx(async (x) => {
      await registerLens(x, f.lens);
      await x.run('UPDATE fixtures SET name=?, size=?, ind=?, run=?, mounting_type=?, lens=?, time_per_item=?, updated_at=? WHERE id=?',
        [f.name, f.size, f.ind, f.run, f.mounting_type, f.lens, f.time_per_item, now(), id]);
    });
    return (await listFixtures(db)).find(v => v.id === id);
  }));
  // Reset time-per-item history: nothing is deleted. Runs stay in the database (reports keep them);
  // the fixture's history simply starts again from now, and each reset is logged with who/when/what it was.
  app.post('/api/fixtures/history/reset', admin, wrap(async (req) => {
    const ids = Array.isArray(req.body?.fixture_ids) ? req.body.fixture_ids.map(Number).filter(Number.isInteger) : null;
    const t = now();
    const n = await tx(async (x) => {
      const hist = await fixtureHistory(x);
      const rows = ids ? await x.all('SELECT id FROM fixtures WHERE id = ANY(?::int[])', [ids]) : await x.all('SELECT id FROM fixtures');
      if (ids && rows.length !== ids.length) throw new HttpError(404, 'Fixture not found');
      for (const r of rows) {
        const h = hist.get(r.id);
        await x.run('INSERT INTO fixture_history_resets(fixture_id,reset_by,reset_at,avg_minutes_before,items_before,runs_before) VALUES (?,?,?,?,?,?)',
          [r.id, req.user.id, t, h ? h.avg_minutes : null, h ? h.total_qty : 0, h ? h.runs : 0]);
        await x.run('UPDATE fixtures SET history_reset_at=?, updated_at=? WHERE id=?', [t, t, r.id]);
      }
      return rows.length;
    });
    return { reset: n, fixtures: await listFixtures(db) };
  }));
  app.post('/api/fixtures/:id/archive', admin, wrap(async (req) => {
    const id = await fixtureParam(req);
    const archived = req.body && req.body.archived !== undefined ? truthy(req.body.archived) : true;
    await db.run('UPDATE fixtures SET archived=?, updated_at=? WHERE id=?', [archived ? 1 : 0, now(), id]);
    return (await listFixtures(db)).find(v => v.id === id);
  }));
  app.delete('/api/fixtures/:id', admin, wrap(async (req) => {
    const id = await fixtureParam(req);
    const used = await db.one('SELECT COUNT(DISTINCT job_id)::int n FROM job_items WHERE fixture_id=?', [id]);
    if (used.n) throw new HttpError(409, `This fixture is used in ${used.n} job${used.n > 1 ? 's' : ''}, so it can't be deleted without losing job history. Archive it instead.`);
    await tx(async (x) => {
      await x.run('DELETE FROM fixture_history_resets WHERE fixture_id=?', [id]); // unused fixture: nothing measured to keep
      await x.run('DELETE FROM fixtures WHERE id=?', [id]);
    });
    return { ok: true };
  }));

  // ---- jobs ----
  app.get('/api/jobs', admin, wrap(() => jobDetails(db)));
  app.get('/api/jobs/assignable-workers', admin, wrap(() =>
    db.all(`SELECT id, name, role, username FROM users WHERE role<>'admin' AND active=1
            AND id NOT IN (SELECT user_id FROM crew_members) ORDER BY lower(name)`)));
  app.post('/api/jobs', admin, wrap(async (req) => {
    const id = await tx(async (x) => saveJob(x, await jobInput(x, req.body || {}), null));
    return getJob(db, id);
  }));
  app.put('/api/jobs/:id', admin, wrap(async (req) => {
    const id = Number(req.params.id);
    await tx(async (x) => {
      await saveJob(x, await jobInput(x, req.body || {}), id);
      if (req.body.status) await setJobStatus(x, id, String(req.body.status));
    });
    return getJob(db, id);
  }));
  app.post('/api/jobs/:id/status', admin, wrap(async (req) => {
    const id = Number(req.params.id);
    if (!(await db.one('SELECT 1 FROM jobs WHERE id=?', [id]))) throw new HttpError(404, 'Job not found');
    await tx((x) => setJobStatus(x, id, String(req.body?.status)));
    return getJob(db, id);
  }));

  // ---- rebalancing board ----
  app.get('/api/board', admin, wrap(() => boardData(db)));
  app.post('/api/board/move-worker', admin, wrap(async (req) => {
    await tx((x) => moveMember(x, Number(req.body?.worker_id), optId(req.body?.crew_id), req.user.id));
    return boardData(db);
  }));
  app.post('/api/board/move-job', admin, wrap(async (req) => {
    const b = req.body || {};
    await tx(async (x) => {
      const id = Number(b.job_id);
      const job = await x.one('SELECT * FROM jobs WHERE id=?', [id]);
      if (!job) throw new HttpError(404, 'Job not found');
      if (await x.one('SELECT 1 FROM runs WHERE job_id=? AND ended_at IS NULL', [id])) throw bad('Stop the running timer on this job before moving it');
      const crew_id = optId(b.crew_id);
      const worker_id = b.worker_id !== undefined ? optId(b.worker_id) : (crew_id ? null : job.worker_id);
      await checkAssignment(x, worker_id, crew_id, null);
      await x.run('UPDATE jobs SET crew_id=?, worker_id=?, updated_at=? WHERE id=?', [crew_id, worker_id, now(), id]);
    });
    return boardData(db);
  }));

  // ---- color schemes: the active scheme is app-wide (every device), custom schemes are saved in the DB ----
  const SCHEME_KEYS = ['bg', 'surface', 'primary', 'accent', 'text'];
  const cleanColors = (c) => {
    const out = {};
    for (const k of SCHEME_KEYS) {
      const v = String(c?.[k] || '').trim().toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(v)) throw bad(`Pick a valid color for ${k}`);
      out[k] = v;
    }
    return out;
  };
  const cleanSchemeName = (n) => {
    const v = String(n || '').trim().slice(0, 40);
    if (!v) throw bad('Give the color scheme a name');
    return v;
  };
  const getTheme = async () => {
    const r = await db.one("SELECT value FROM meta WHERE key='theme'");
    try { return r ? JSON.parse(r.value) : null; } catch { return null; }
  };
  app.get('/api/theme', wrap(async () => ({ theme: await getTheme() })));
  app.put('/api/theme', admin, wrap(async (req) => {
    const b = req.body || {};
    const theme = { id: String(b.id || 'custom').slice(0, 60), name: cleanSchemeName(b.name), colors: b.colors ? cleanColors(b.colors) : null,
      set_by: req.user.id, set_at: now() };
    await db.run(`INSERT INTO meta(key,value) VALUES ('theme', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(theme)]);
    return { theme };
  }));
  const schemeRow = (r) => ({ id: r.id, name: r.name, colors: JSON.parse(r.colors), created_by_name: r.created_by_name, created_at: r.created_at, updated_at: r.updated_at });
  app.get('/api/schemes', admin, wrap(async () => (await db.all(
    'SELECT s.*, u.name created_by_name FROM color_schemes s LEFT JOIN users u ON u.id=s.created_by ORDER BY s.name')).map(schemeRow)));
  app.post('/api/schemes', admin, wrap(async (req) => {
    const name = cleanSchemeName(req.body?.name), colors = cleanColors(req.body?.colors), t = now();
    const r = await db.one('INSERT INTO color_schemes(name,colors,created_by,created_at,updated_at) VALUES (?,?,?,?,?) RETURNING id',
      [name, JSON.stringify(colors), req.user.id, t, t]);
    return { id: r.id, name, colors };
  }));
  app.put('/api/schemes/:id', admin, wrap(async (req) => {
    const id = Number(req.params.id);
    const name = cleanSchemeName(req.body?.name), colors = cleanColors(req.body?.colors);
    const found = await db.one('SELECT id FROM color_schemes WHERE id=?', [id]);
    if (!found) throw new HttpError(404, 'Color scheme not found');
    await db.run('UPDATE color_schemes SET name=?, colors=?, updated_at=? WHERE id=?', [name, JSON.stringify(colors), now(), id]);
    const cur = await getTheme();
    if (cur && cur.id === `custom-${id}`) {
      await db.run("UPDATE meta SET value=? WHERE key='theme'", [JSON.stringify({ ...cur, name, colors })]);
    }
    return { id, name, colors };
  }));
  app.delete('/api/schemes/:id', admin, wrap(async (req) => {
    const id = Number(req.params.id);
    const cur = await getTheme();
    if (cur && cur.id === `custom-${id}`) throw bad('This scheme is in use. Switch to another scheme first.');
    await db.run('DELETE FROM color_schemes WHERE id=?', [id]);
    return { ok: true };
  }));

  // ---- timers & reports ----
  app.get('/api/timers', admin, wrap((req) => listRuns(db, String(req.query.status || 'all'), Math.min(1000, Number(req.query.limit) || 200))));
  // ---- weekly reports: every generated report is saved (a re-run of a week is saved as a new version) ----
  const weekOf = (v) => {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null;
    return weekKey(d ? tzMidnight(d) + 12 * 3600000 : now());
  };
  app.get('/api/reports/weekly', admin, wrap(async () => {
    const rows = await db.all(`SELECT r.id, r.week_start, r.week_end, r.timezone, r.created_at, u.name created_by_name, r.data
      FROM weekly_reports r LEFT JOIN users u ON u.id=r.created_by ORDER BY r.week_start DESC, r.created_at DESC`);
    const thisWeek = weekKey(now());
    return { this_week: thisWeek, last_week: addDays(thisWeek, -7), reports: rows.map(r => {
      const s = JSON.parse(r.data).summary || {};
      return { id: r.id, week_start: r.week_start, week_end: r.week_end, created_at: r.created_at, created_by_name: r.created_by_name,
        timer_minutes: s.timer_minutes, items_made: s.items_made, jobs_completed: s.jobs_completed };
    }) };
  }));
  app.post('/api/reports/weekly', admin, wrap(async (req) => {
    const weekStart = weekOf(req.body?.week_start);
    if (tzMidnight(weekStart) > now()) throw bad('That week has not started yet');
    const data = await weeklyReport(db, weekStart);
    const row = await db.one('INSERT INTO weekly_reports(week_start,week_end,timezone,data,created_by,created_at) VALUES (?,?,?,?,?,?) RETURNING id',
      [data.week_start, data.week_end, tz, JSON.stringify(data), req.user.id, now()]);
    return { id: row.id, ...data };
  }));
  app.get('/api/reports/weekly/:id', admin, wrap(async (req) => {
    const r = await db.one(`SELECT r.*, u.name created_by_name FROM weekly_reports r LEFT JOIN users u ON u.id=r.created_by WHERE r.id=?`, [Number(req.params.id)]);
    if (!r) throw new HttpError(404, 'Report not found');
    return { id: r.id, created_at: r.created_at, created_by_name: r.created_by_name, ...JSON.parse(r.data) };
  }));
  app.get('/api/reports/rollups', admin, wrap((req) => rollups(db, Math.min(120, Math.max(1, Number(req.query.days) || 14)))));
  app.get('/api/tv', admin, wrap(async () => ({
    jobs: await jobDetails(db, "j.status <> 'done'"), board: await boardData(db), running: await listRuns(db, 'running'), updated_at: now(),
  })));
  app.get('/api/photos/:file', auth, wrap(async (req, res) => {
    const p = await db.one('SELECT * FROM photos WHERE name=?', [String(req.params.file)]);
    if (!p) throw new HttpError(404, 'Not found');
    const run = await db.one('SELECT * FROM runs WHERE id=?', [p.run_id]);
    const job = await db.one('SELECT * FROM jobs WHERE id=?', [run.job_id]);
    if (!(await canAccessJob(db, req.user, job))) throw new HttpError(403, 'Not allowed');
    res.set('Content-Type', p.mime);
    res.set('Cache-Control', 'private, max-age=86400');
    res.send(Buffer.from(p.data));
  }));

  // ---- full data backup (admin): every table as JSON ----
  app.get('/api/admin/backup', admin, wrap(async (req, res) => {
    const tables = ['users', 'crews', 'crew_members', 'crew_moves', 'fixtures', 'lens_types', 'jobs', 'job_items', 'runs', 'run_participants', 'job_events', 'fixture_history_resets', 'weekly_reports', 'color_schemes'];
    const out = { app: 'WIRECREW', version: APP_VERSION, exported_at: new Date().toISOString(), tables: {} };
    for (const t of tables) out.tables[t] = await db.all(`SELECT * FROM ${t} ORDER BY 1`);
    out.tables.users = out.tables.users.map(({ password_hash, ...u }) => u);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="wirecrew-backup-${stamp}.json"`);
    res.send(JSON.stringify(out, null, 1));
  }));

  // ---- CSV ----
  app.get('/api/export/:type', admin, wrap(async (req, res) => {
    const csv = await exportCSV(db, req.params.type);
    const stamp = new Date().toISOString().slice(0, 10);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="wirecrew-${req.params.type}-${stamp}.csv"`);
    res.send(csv);
  }));
  app.post('/api/import/:type', admin, wrap((req) => {
    const text = typeof req.body === 'string' ? req.body : String(req.body?.csv || '');
    if (!['workers', 'crews', 'fixtures', 'jobs'].includes(req.params.type)) throw new HttpError(404, 'Unknown import type');
    return importCSV(req.params.type, text, req.user.id);
  }));

  // ---- tablet ----
  app.get('/api/tablet', auth, wrap(async (req) => {
    const u = req.user;
    const crew = u.role === 'admin' ? null : await crewOf(db, u.id);
    const members = crew ? await db.all('SELECT u.id, u.name, u.role FROM crew_members m JOIN users u ON u.id=m.user_id WHERE m.crew_id=? ORDER BY lower(u.name)', [crew.id]) : [];
    const jobs = await visibleJobs(db, u, false);
    const recentDone = (await visibleJobs(db, u, true)).filter(j => j.status === 'done').slice(0, 10);
    const ev = await jobEvents(db, jobs.map(j => j.id), 40);
    for (const j of jobs) j.history = ev.get(j.id) || [];
    return { user: await publicUser(u), crew, members, jobs, recent_done: recentDone, server_time: now() };
  }));
  app.post('/api/tablet/start', auth, wrap(async (req) => ({
    run_id: await tx((x) => startRun(x, req.user, Number(req.body?.job_item_id), req.body?.at)),
  })));
  app.post('/api/tablet/stop', auth, wrap(async (req) => {
    const r = await tx((x) => stopRun(x, req.user, Number(req.body?.run_id), req.body || {}));
    const mins = r.session_minutes ?? (r.ended_at - r.started_at) / 60000;
    return { run: r, minutes_per_item: r.qty_completed > 0 ? round2(mins / r.qty_completed) : null };
  }));
  app.post('/api/tablet/pause', auth, wrap(async (req) => ({
    run: await tx((x) => pauseRun(x, req.user, Number(req.body?.run_id), req.body?.at)),
  })));
  app.post('/api/tablet/items/:id/reset', auth, wrap(async (req) => {
    const r = await tx((x) => resetItem(x, req.user, Number(req.params.id)));
    return { ...r, job: await getJob(db, r.job_id) };
  }));
  app.get('/api/jobs/:id/history', auth, wrap(async (req) => {
    const id = Number(req.params.id);
    const job = await db.one('SELECT * FROM jobs WHERE id=?', [id]);
    if (!job) throw new HttpError(404, 'Job not found');
    if (!(await canAccessJob(db, req.user, job))) throw new HttpError(403, 'This job is not assigned to you');
    return (await jobEvents(db, [id], 500)).get(id) || [];
  }));
  app.post('/api/tablet/items/:id/done', auth, wrap(async (req) => {
    const jobId = await tx(async (x) => {
      const item = await x.one('SELECT * FROM job_items WHERE id=?', [Number(req.params.id)]);
      if (!item) throw new HttpError(404, 'Item not found');
      const job = await x.one('SELECT * FROM jobs WHERE id=?', [item.job_id]);
      if (!(await canAccessJob(x, req.user, job))) throw new HttpError(403, 'This job is not assigned to you');
      const done = truthy(req.body?.done);
      if (done && await x.one('SELECT 1 FROM runs WHERE job_item_id=? AND ended_at IS NULL', [item.id])) throw bad('Stop the timer first');
      await x.run('UPDATE job_items SET done=? WHERE id=?', [done ? 1 : 0, item.id]);
      await logEvent(x, { job_id: job.id, job_item_id: item.id, user_id: req.user.id, type: done ? 'item_done' : 'item_reopen' });
      if (!done && job.status === 'done') await setJobStatus(x, job.id, 'in_progress');
      return job.id;
    });
    return getJob(db, jobId);
  }));
  app.post('/api/tablet/jobs/:id/notes', auth, wrap(async (req) => {
    const id = Number(req.params.id);
    await tx(async (x) => {
      const job = await x.one('SELECT * FROM jobs WHERE id=?', [id]);
      if (!job) throw new HttpError(404, 'Job not found');
      if (!(await canAccessJob(x, req.user, job))) throw new HttpError(403, 'This job is not assigned to you');
      await x.run('UPDATE jobs SET notes=?, notes_by=?, notes_at=?, updated_at=? WHERE id=?', [str(req.body?.notes, 4000), req.user.id, now(), now(), id]);
      await logEvent(x, { job_id: id, user_id: req.user.id, type: 'notes', details: str(req.body?.notes, 4000) });
    });
    return getJob(db, id);
  }));
  app.post('/api/tablet/items/:id/comment', auth, wrap(async (req) => {
    const jobId = await tx(async (x) => {
      const item = await x.one('SELECT * FROM job_items WHERE id=?', [Number(req.params.id)]);
      if (!item) throw new HttpError(404, 'Item not found');
      const job = await x.one('SELECT * FROM jobs WHERE id=?', [item.job_id]);
      if (!(await canAccessJob(x, req.user, job))) throw new HttpError(403, 'This job is not assigned to you');
      await x.run('UPDATE job_items SET comment=?, comment_by=?, comment_at=? WHERE id=?', [str(req.body?.comment, 2000), req.user.id, now(), item.id]);
      await logEvent(x, { job_id: job.id, job_item_id: item.id, user_id: req.user.id, type: 'comment', details: str(req.body?.comment, 2000) });
      return job.id;
    });
    return getJob(db, jobId);
  }));
  app.post('/api/tablet/jobs/:id/done', auth, wrap(async (req) => {
    const id = Number(req.params.id);
    await tx(async (x) => {
      const job = await x.one('SELECT * FROM jobs WHERE id=?', [id]);
      if (!(await canAccessJob(x, req.user, job))) throw new HttpError(403, 'This job is not assigned to you');
      const d = truthy(req.body?.done ?? true);
      await setJobStatus(x, job.id, d ? 'done' : 'in_progress');
      await logEvent(x, { job_id: job.id, user_id: req.user.id, type: d ? 'job_done' : 'job_reopen' });
    });
    return getJob(db, id);
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Upload is too large' });
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request body' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server' });
  });

  // ---- static front end (local / Docker; on Vercel the CDN serves public/) ----
  const pub = path.join(__dirname, '..', 'public');
  app.use(express.static(pub, { index: false, maxAge: '1h', setHeaders: (res, p) => { if (/\.(html|webmanifest)$/.test(p) || p.endsWith('sw.js')) res.set('Cache-Control', 'no-cache'); } }));
  app.get(['/', '/admin', '/tablet', '/tv', '/account', '/login', '/report'], (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(pub, 'index.html'));
  });

  app.locals.ready = ready;
  app.locals.db = () => db;
  app.locals.bootstrapInfo = () => bootstrapInfo;
  app.locals.close = async () => { await ready.catch(() => {}); if (db) await db.close(); };
  return app;
}

module.exports = { createApp, APP_VERSION, MOUNTING_TYPES };
