'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const { openDb } = require('./db');
const { parseCSV, toCSV } = require('./csv');

const APP_VERSION = '2.0.0';
const MOUNTING_TYPES = ['Pendant', 'Surface Mount', 'Wall Mount', 'Recessed'];
const SESSION_DAYS = 30;
const MAX_BACKDATE_MS = 48 * 3600 * 1000; // offline actions may be replayed up to 48h later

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
  const dataDir = opts.dataDir || process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  const dbFile = opts.dbFile || path.join(dataDir, 'wirecrew.db');
  const photoDir = path.join(dataDir, 'photos');
  fs.mkdirSync(photoDir, { recursive: true });
  const db = openDb(dbFile);
  const tz = opts.timezone || process.env.APP_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const secureCookie = opts.secureCookie ?? process.env.COOKIE_SECURE === '1';
  const tx = (fn) => db.transaction(fn);

  // ---------- bootstrap admin ----------
  const adminCount = db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin'").get().c;
  let bootstrapInfo = null;
  if (!adminCount) {
    const username = opts.adminUsername || process.env.ADMIN_USERNAME || 'admin';
    const password = opts.adminPassword || process.env.ADMIN_PASSWORD || randomPassword(10);
    const t = now();
    db.prepare(`INSERT INTO users(name,role,username,password_hash,temp_password,active,created_at,updated_at)
                VALUES (?,?,?,?,?,1,?,?)`)
      .run('Administrator', 'admin', username, bcrypt.hashSync(password, 10), password, t, t);
    bootstrapInfo = { username, password };
    if (!opts.quiet) {
      console.log('==============================================');
      console.log(' WIRECREW first start: admin account created');
      console.log(`   username: ${username}`);
      console.log(`   password: ${password}`);
      console.log(' Sign in and change it under "My Account".');
      console.log('==============================================');
    }
  }

  // ---------- users / credentials ----------
  function uniqueUsername(name) {
    const base = slug(name);
    const exists = db.prepare('SELECT 1 FROM users WHERE username = ?');
    for (let i = 0; i < 200; i++) {
      const candidate = `${base}${crypto.randomInt(100, 1000)}`;
      if (!exists.get(candidate)) return candidate;
    }
    return `${base}${crypto.randomInt(10000, 100000)}`;
  }
  function validateUsername(u) {
    if (!/^[A-Za-z0-9._-]{3,32}$/.test(u)) throw bad('Username must be 3-32 characters: letters, numbers, dot, dash, underscore');
  }
  function validatePassword(p) {
    if (typeof p !== 'string' || p.length < 6 || p.length > 128) throw bad('Password must be at least 6 characters');
  }
  function usernameTaken(u, exceptId = 0) {
    return !!db.prepare('SELECT 1 FROM users WHERE username = ? AND id != ?').get(u, exceptId);
  }
  function validateRole(role, allowAdmin = false) {
    const r = String(role || '').toLowerCase();
    if (r === 'leader' || r === 'worker' || (allowAdmin && r === 'admin')) return r;
    throw bad('Role must be Leader or Worker');
  }

  function createPerson({ name, role, username, password }, actorId = null) {
    name = str(name, 100);
    if (!name) throw bad('Name is required');
    role = validateRole(role);
    username = str(username, 32) || uniqueUsername(name);
    validateUsername(username);
    if (usernameTaken(username)) throw bad(`Username "${username}" is already taken`);
    const generated = !password;
    password = password ? String(password) : randomPassword();
    validatePassword(password);
    const t = now();
    const info = db.prepare(`INSERT INTO users(name,role,username,password_hash,temp_password,active,created_at,updated_at)
                             VALUES (?,?,?,?,?,1,?,?)`)
      .run(name, role, username, bcrypt.hashSync(password, 10), password, t, t);
    return { id: info.lastInsertRowid, username, password, generated };
  }

  function crewOf(userId) {
    return db.prepare(`SELECT c.* FROM crew_members m JOIN crews c ON c.id=m.crew_id WHERE m.user_id=?`).get(userId) || null;
  }

  // ---------- crew membership + live run participants ----------
  // Moves a person to a crew (or to the pool when crewId is null). Updates running timers:
  // time already logged stays with the old crew; from now on it counts for the new crew.
  function moveMember(userId, crewId, actorId, at = now()) {
    const user = db.prepare('SELECT * FROM users WHERE id=?').get(userId);
    if (!user || user.role === 'admin') throw bad('Unknown worker');
    if (crewId) {
      const crew = db.prepare('SELECT * FROM crews WHERE id=?').get(crewId);
      if (!crew) throw bad('Unknown crew');
      if (crew.archived) throw bad('Crew is archived');
      if (!user.active) throw bad(`${user.name} is deactivated`);
    }
    const current = db.prepare('SELECT * FROM crew_members WHERE user_id=?').get(userId);
    const fromCrew = current ? current.crew_id : null;
    if ((fromCrew || null) === (crewId || null)) return false;
    if (fromCrew) {
      db.prepare('DELETE FROM crew_members WHERE user_id=?').run(userId);
      db.prepare(`UPDATE run_participants SET left_at=? WHERE user_id=? AND left_at IS NULL
                  AND run_id IN (SELECT id FROM runs WHERE ended_at IS NULL AND owner_crew_id=?)`).run(at, userId, fromCrew);
      db.prepare('UPDATE crews SET leader_id=NULL, updated_at=? WHERE id=? AND leader_id=?').run(at, fromCrew, userId);
    }
    if (crewId) {
      db.prepare('INSERT INTO crew_members(user_id,crew_id,joined_at) VALUES (?,?,?)').run(userId, crewId, at);
      const running = db.prepare('SELECT id FROM runs WHERE ended_at IS NULL AND owner_crew_id=?').all(crewId);
      const ins = db.prepare('INSERT INTO run_participants(run_id,user_id,joined_at) VALUES (?,?,?)');
      for (const r of running) ins.run(r.id, userId, at);
      if (user.role === 'leader') {
        db.prepare('UPDATE crews SET leader_id=?, updated_at=? WHERE id=? AND leader_id IS NULL').run(userId, at, crewId);
      }
    }
    db.prepare('INSERT INTO crew_moves(user_id,from_crew_id,to_crew_id,moved_by,moved_at) VALUES (?,?,?,?,?)')
      .run(userId, fromCrew, crewId || null, actorId, at);
    return true;
  }

  function setCrewLeader(crewId, leaderId, actorId) {
    if (leaderId) {
      const leader = db.prepare('SELECT * FROM users WHERE id=?').get(leaderId);
      if (!leader || leader.role !== 'leader') throw bad('Crew leader must be a person with the Leader role');
      if (!leader.active) throw bad(`${leader.name} is deactivated`);
      const other = db.prepare('SELECT name FROM crews WHERE leader_id=? AND id!=? AND archived=0').get(leaderId, crewId);
      if (other) throw bad(`${leader.name} already leads crew "${other.name}"`);
      moveMember(leaderId, crewId, actorId);
    }
    db.prepare('UPDATE crews SET leader_id=?, updated_at=? WHERE id=?').run(leaderId || null, now(), crewId);
  }

  function setCrewMembers(crewId, memberIds, actorId) {
    const wanted = new Set(memberIds.map(Number));
    const crew = db.prepare('SELECT * FROM crews WHERE id=?').get(crewId);
    if (crew.leader_id) wanted.add(crew.leader_id);
    const currentIds = db.prepare('SELECT user_id FROM crew_members WHERE crew_id=?').all(crewId).map(r => r.user_id);
    for (const id of currentIds) if (!wanted.has(id)) moveMember(id, null, actorId);
    for (const id of wanted) moveMember(id, crewId, actorId);
  }

  // ---------- fixtures: planned + history ----------
  function fixtureHistory() {
    const rows = db.prepare(`
      SELECT ji.fixture_id, SUM(r.ended_at - r.started_at) ms, SUM(r.qty_completed) qty, COUNT(*) runs
      FROM runs r JOIN job_items ji ON ji.id=r.job_item_id
      WHERE r.ended_at IS NOT NULL AND r.qty_completed > 0
      GROUP BY ji.fixture_id`).all();
    const map = new Map();
    for (const r of rows) map.set(r.fixture_id, {
      avg_minutes: Math.round((r.ms / 60000 / r.qty) * 100) / 100,
      total_qty: r.qty, runs: r.runs,
    });
    return map;
  }

  function listFixtures() {
    const hist = fixtureHistory();
    return db.prepare('SELECT * FROM fixtures ORDER BY name COLLATE NOCASE, size COLLATE NOCASE').all().map(f => ({
      ...f, ind: !!f.ind, run: !!f.run,
      history: hist.get(f.id) || null,
    }));
  }

  function fixtureInput(b) {
    const name = str(b.name, 120);
    if (!name) throw bad('Fixture name is required');
    const size = str(b.size, 60);
    const ind = truthy(b.ind), run = truthy(b.run);
    if (ind && run) throw bad('Pick IND or RUN, not both');
    let mounting = str(b.mounting_type, 40);
    if (mounting) {
      const m = MOUNTING_TYPES.find(x => x.toLowerCase() === mounting.toLowerCase());
      if (!m) throw bad(`Mounting type must be one of: ${MOUNTING_TYPES.join(', ')}`);
      mounting = m;
    }
    return { name, size, ind: ind ? 1 : 0, run: run ? 1 : 0, mounting_type: mounting, time_per_item: optNum(b.time_per_item, 'Time per item') };
  }

  // ---------- jobs ----------
  function runMinutes(r, t = now()) { return ((r.ended_at || t) - r.started_at) / 60000; }

  function jobDetails(where = '1=1', params = []) {
    const t = now();
    const hist = fixtureHistory();
    const jobs = db.prepare(`
      SELECT j.*, u.name worker_name, u.username worker_username, c.name crew_name
      FROM jobs j LEFT JOIN users u ON u.id=j.worker_id LEFT JOIN crews c ON c.id=j.crew_id
      WHERE ${where} ORDER BY j.created_at DESC, j.id DESC`).all(...params);
    if (!jobs.length) return [];
    const ids = jobs.map(j => j.id);
    const ph = ids.map(() => '?').join(',');
    const items = db.prepare(`
      SELECT ji.*, f.name fixture_name, f.size fixture_size, f.mounting_type, f.ind, f.run, f.time_per_item
      FROM job_items ji JOIN fixtures f ON f.id=ji.fixture_id WHERE ji.job_id IN (${ph}) ORDER BY ji.id`).all(...ids);
    const runs = db.prepare(`SELECT * FROM runs WHERE job_id IN (${ph})`).all(...ids);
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
      byJob.get(it.job_id).items.push({
        id: it.id, fixture_id: it.fixture_id, fixture_name: it.fixture_name, fixture_size: it.fixture_size,
        mounting_type: it.mounting_type, type: it.ind ? 'IND' : it.run ? 'RUN' : '',
        qty: it.qty, qty_done, done: !!it.done,
        planned_minutes: planned != null ? round2(planned) : null,
        planned_is_custom: it.planned_minutes != null,
        logged_minutes: round2(logged),
        minutes_per_item: qty_done > 0 ? round2(rs.filter(r => r.ended_at).reduce((s, r) => s + runMinutes(r), 0) / qty_done) : null,
        running_run: running ? { id: running.id, started_at: running.started_at, started_by: running.started_by } : null,
      });
    }
    return [...byJob.values()].map(j => {
      const itemsPlanned = j.items.every(i => i.planned_minutes != null) && j.items.length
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
      };
    });
  }
  const round2 = (n) => Math.round(n * 100) / 100;

  function getJob(id) { return jobDetails('j.id = ?', [id])[0] || null; }

  function jobInput(b, fixturesById) {
    const name = str(b.name, 150);
    if (!name) throw bad('Job name is required');
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length) throw bad('Pick at least one fixture');
    const seen = new Set();
    const clean = items.map(it => {
      const fid = optId(it.fixture_id);
      if (!fid || !fixturesById(fid)) throw bad('Unknown fixture');
      if (seen.has(fid)) throw bad('Each fixture can only be picked once per job; adjust its quantity instead');
      seen.add(fid);
      const qty = Number(it.qty);
      if (!Number.isInteger(qty) || qty <= 0 || qty > 100000) throw bad('Quantity must be a whole number greater than 0');
      return { id: optId(it.id), fixture_id: fid, qty, planned_minutes: optNum(it.planned_minutes, 'Item planned time') };
    });
    const worker_id = optId(b.worker_id);
    const crew_id = optId(b.crew_id);
    return {
      name, so_number: str(b.so_number, 60), description: str(b.description, 4000),
      worker_id, crew_id, planned_minutes: optNum(b.planned_minutes, 'Time planned'), items: clean,
    };
  }

  function checkAssignment(worker_id, crew_id, existingJob) {
    if (worker_id && (!existingJob || existingJob.worker_id !== worker_id)) {
      const w = db.prepare("SELECT * FROM users WHERE id=? AND role!='admin'").get(worker_id);
      if (!w) throw bad('Unknown worker');
      if (!w.active) throw bad(`${w.name} is deactivated`);
      if (crewOf(worker_id)) throw bad(`${w.name} belongs to a crew. Assign the job to the crew, or move them to the pool first`);
    }
    if (crew_id && (!existingJob || existingJob.crew_id !== crew_id)) {
      const c = db.prepare('SELECT * FROM crews WHERE id=?').get(crew_id);
      if (!c) throw bad('Unknown crew');
      if (c.archived) throw bad('Crew is archived');
    }
  }

  const fixtureById = (id) => db.prepare('SELECT * FROM fixtures WHERE id=?').get(id);

  const saveJob = tx((input, id) => {
    const t = now();
    let jobId = id;
    if (id) {
      const existing = db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
      if (!existing) throw new HttpError(404, 'Job not found');
      checkAssignment(input.worker_id, input.crew_id, existing);
      db.prepare(`UPDATE jobs SET name=?, so_number=?, description=?, worker_id=?, crew_id=?, planned_minutes=?, updated_at=? WHERE id=?`)
        .run(input.name, input.so_number, input.description, input.worker_id, input.crew_id, input.planned_minutes, t, id);
      const oldItems = db.prepare('SELECT * FROM job_items WHERE job_id=?').all(id);
      const keep = new Set();
      for (const it of input.items) {
        const match = oldItems.find(o => (it.id && o.id === it.id) || o.fixture_id === it.fixture_id);
        if (match) {
          keep.add(match.id);
          db.prepare('UPDATE job_items SET fixture_id=?, qty=?, planned_minutes=? WHERE id=?').run(it.fixture_id, it.qty, it.planned_minutes, match.id);
        } else {
          db.prepare('INSERT INTO job_items(job_id,fixture_id,qty,planned_minutes) VALUES (?,?,?,?)').run(id, it.fixture_id, it.qty, it.planned_minutes);
        }
      }
      for (const o of oldItems) {
        if (keep.has(o.id)) continue;
        const hasRuns = db.prepare('SELECT 1 FROM runs WHERE job_item_id=?').get(o.id);
        if (hasRuns) throw bad('A fixture that already has logged time cannot be removed from the job (history is kept)');
        db.prepare('DELETE FROM job_items WHERE id=?').run(o.id);
      }
    } else {
      checkAssignment(input.worker_id, input.crew_id, null);
      const info = db.prepare(`INSERT INTO jobs(name,so_number,description,worker_id,crew_id,planned_minutes,status,created_at,updated_at)
                               VALUES (?,?,?,?,?,?, 'open', ?, ?)`)
        .run(input.name, input.so_number, input.description, input.worker_id, input.crew_id, input.planned_minutes, t, t);
      jobId = info.lastInsertRowid;
      const ins = db.prepare('INSERT INTO job_items(job_id,fixture_id,qty,planned_minutes) VALUES (?,?,?,?)');
      for (const it of input.items) ins.run(jobId, it.fixture_id, it.qty, it.planned_minutes);
    }
    return jobId;
  });

  function setJobStatus(jobId, status) {
    const t = now();
    if (status === 'done') {
      const running = db.prepare('SELECT 1 FROM runs WHERE job_id=? AND ended_at IS NULL').get(jobId);
      if (running) throw bad('Stop the running timer before marking the job done');
      db.prepare("UPDATE jobs SET status='done', completed_at=COALESCE(completed_at, ?), updated_at=? WHERE id=?").run(t, t, jobId);
      db.prepare('UPDATE job_items SET done=1 WHERE job_id=?').run(jobId);
    } else if (status === 'open' || status === 'in_progress') {
      const anyRuns = db.prepare('SELECT 1 FROM runs WHERE job_id=?').get(jobId);
      const s = status === 'open' && anyRuns ? 'in_progress' : status;
      db.prepare('UPDATE jobs SET status=?, completed_at=NULL, updated_at=? WHERE id=?').run(s, t, jobId);
    } else throw bad('Invalid status');
  }

  // ---------- tablet access ----------
  function canAccessJob(user, job) {
    if (!job) return false;
    if (user.role === 'admin') return true;
    if (user.role === 'leader') {
      const crew = crewOf(user.id);
      return !!(crew && job.crew_id === crew.id);
    }
    return job.worker_id === user.id;
  }

  function visibleJobs(user, includeDone = false) {
    const statusClause = includeDone ? '1=1' : "j.status != 'done'";
    if (user.role === 'admin') return jobDetails(statusClause);
    if (user.role === 'leader') {
      const crew = crewOf(user.id);
      if (!crew) return [];
      return jobDetails(`${statusClause} AND j.crew_id = ?`, [crew.id]);
    }
    return jobDetails(`${statusClause} AND j.worker_id = ?`, [user.id]);
  }

  function clampAt(at, min = 0) {
    const t = now();
    let v = Number(at);
    if (!Number.isFinite(v) || v > t || v < t - MAX_BACKDATE_MS) v = t;
    return Math.max(v, min);
  }

  const startRun = tx((user, jobItemId, at) => {
    const item = db.prepare('SELECT * FROM job_items WHERE id=?').get(jobItemId);
    if (!item) throw new HttpError(404, 'Item not found');
    const job = db.prepare('SELECT * FROM jobs WHERE id=?').get(item.job_id);
    if (!canAccessJob(user, job)) throw new HttpError(403, 'This job is not assigned to you');
    if (job.status === 'done') throw bad('This job is already marked done');
    if (item.done) throw bad('This item is already marked done');
    // Who owns the run?
    let ownerCrew = null, ownerWorker = null;
    if (user.role === 'worker' || (job.worker_id === user.id && user.role !== 'admin')) ownerWorker = user.id;
    else if (job.crew_id) ownerCrew = job.crew_id;
    else if (job.worker_id) ownerWorker = job.worker_id;
    else throw bad('Assign this job to a crew or a worker first');
    const busy = ownerCrew
      ? db.prepare('SELECT r.id, j.name FROM runs r JOIN jobs j ON j.id=r.job_id WHERE r.ended_at IS NULL AND r.owner_crew_id=?').get(ownerCrew)
      : db.prepare('SELECT r.id, j.name FROM runs r JOIN jobs j ON j.id=r.job_id WHERE r.ended_at IS NULL AND r.owner_worker_id=?').get(ownerWorker);
    if (busy) throw new HttpError(409, `A timer is already running (${busy.name}). Stop it first.`);
    const t = clampAt(at);
    const info = db.prepare(`INSERT INTO runs(job_id,job_item_id,owner_crew_id,owner_worker_id,started_by,started_at)
                             VALUES (?,?,?,?,?,?)`).run(job.id, item.id, ownerCrew, ownerWorker, user.id, t);
    const runId = info.lastInsertRowid;
    const ins = db.prepare('INSERT INTO run_participants(run_id,user_id,joined_at) VALUES (?,?,?)');
    if (ownerCrew) {
      for (const m of db.prepare('SELECT user_id FROM crew_members WHERE crew_id=?').all(ownerCrew)) ins.run(runId, m.user_id, t);
    } else ins.run(runId, ownerWorker, t);
    if (job.status === 'open') db.prepare("UPDATE jobs SET status='in_progress', updated_at=? WHERE id=?").run(now(), job.id);
    return runId;
  });

  const stopRun = tx((user, runId, { qty, notes, photo, at }) => {
    const run = db.prepare('SELECT * FROM runs WHERE id=?').get(runId);
    if (!run) throw new HttpError(404, 'Timer not found');
    const job = db.prepare('SELECT * FROM jobs WHERE id=?').get(run.job_id);
    if (!canAccessJob(user, job)) throw new HttpError(403, 'This job is not assigned to you');
    if (run.ended_at) return run; // idempotent (offline replays)
    const q = Number(qty);
    if (!Number.isInteger(q) || q < 0 || q > 100000) throw bad('Enter how many items were completed (0 or more)');
    const t = clampAt(at, run.started_at);
    let photoName = null;
    if (photo) photoName = savePhoto(photo, runId);
    db.prepare('UPDATE runs SET ended_at=?, qty_completed=?, notes=?, photo=? WHERE id=?').run(t, q, str(notes, 2000), photoName, runId);
    db.prepare('UPDATE run_participants SET left_at=? WHERE run_id=? AND left_at IS NULL').run(t, runId);
    return db.prepare('SELECT * FROM runs WHERE id=?').get(runId);
  });

  function savePhoto(dataUrl, runId) {
    const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
    if (!m) throw bad('Photo must be a JPEG, PNG or WebP image');
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 6 * 1024 * 1024) throw bad('Photo is too large (max 6 MB)');
    const ext = m[1] === 'jpg' ? 'jpeg' : m[1];
    const name = `run-${runId}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
    fs.writeFileSync(path.join(photoDir, name), buf);
    return name;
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

  function rollups(days = 14) {
    const t = now();
    const since = t - days * 86400000;
    const parts = db.prepare(`
      SELECT p.user_id, p.joined_at, p.left_at, r.id run_id, r.started_at, r.ended_at, r.qty_completed, r.job_item_id,
             u.name, ji.fixture_id, f.name fixture_name, f.size fixture_size
      FROM run_participants p JOIN runs r ON r.id=p.run_id JOIN users u ON u.id=p.user_id
      JOIN job_items ji ON ji.id=r.job_item_id JOIN fixtures f ON f.id=ji.fixture_id
      WHERE COALESCE(p.left_at, ?) >= ?`).all(t, since);
    const people = new Map();
    for (const p of parts) {
      const mins = ((p.left_at || t) - p.joined_at) / 60000;
      if (!people.has(p.user_id)) people.set(p.user_id, { user_id: p.user_id, name: p.name, daily: {}, weekly: {}, minutes: 0, items: 0 });
      const o = people.get(p.user_id);
      o.minutes += mins;
      const dk = dayKey(p.joined_at), wk = weekKey(p.joined_at);
      o.daily[dk] = (o.daily[dk] || 0) + mins;
      o.weekly[wk] = (o.weekly[wk] || 0) + mins;
      // credit items proportionally to the share of the run this person was present for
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
    const hist = fixtureHistory();
    const perFixture = db.prepare('SELECT id, name, size FROM fixtures').all()
      .filter(f => hist.has(f.id)).map(f => ({ ...f, ...hist.get(f.id) }));
    const dayList = [];
    for (let i = days - 1; i >= 0; i--) {
      const k = dayKey(t - i * 86400000);
      if (!dayList.includes(k)) dayList.push(k);
    }
    const weekList = [...new Set(dayList.map(d => weekKey(Date.parse(d + 'T12:00:00Z'))))];
    return { timezone: tz, days: dayList, weeks: weekList, per_worker: perWorker, per_fixture: perFixture };
  }

  function listRuns(status, limit = 200) {
    const t = now();
    const where = status === 'running' ? 'r.ended_at IS NULL' : status === 'completed' ? 'r.ended_at IS NOT NULL' : '1=1';
    const rows = db.prepare(`
      SELECT r.*, j.name job_name, j.so_number, f.name fixture_name, f.size fixture_size, c.name crew_name,
             w.name worker_name, s.name started_by_name
      FROM runs r JOIN jobs j ON j.id=r.job_id JOIN job_items ji ON ji.id=r.job_item_id JOIN fixtures f ON f.id=ji.fixture_id
      LEFT JOIN crews c ON c.id=r.owner_crew_id LEFT JOIN users w ON w.id=r.owner_worker_id JOIN users s ON s.id=r.started_by
      WHERE ${where} ORDER BY r.started_at DESC LIMIT ?`).all(limit);
    const partStmt = db.prepare('SELECT u.name, p.joined_at, p.left_at FROM run_participants p JOIN users u ON u.id=p.user_id WHERE p.run_id=? ORDER BY p.joined_at');
    return rows.map(r => {
      const minutes = runMinutes(r, t);
      return {
        ...r, minutes: round2(minutes),
        minutes_per_item: r.ended_at && r.qty_completed > 0 ? round2(minutes / r.qty_completed) : null,
        participants: partStmt.all(r.id).map(p => ({ ...p, active: !p.left_at })),
      };
    });
  }

  function boardData() {
    const crews = db.prepare(`SELECT c.*, u.name leader_name FROM crews c LEFT JOIN users u ON u.id=c.leader_id WHERE c.archived=0 ORDER BY c.name COLLATE NOCASE`).all();
    const members = db.prepare(`SELECT m.crew_id, u.id, u.name, u.role FROM crew_members m JOIN users u ON u.id=m.user_id ORDER BY u.name COLLATE NOCASE`).all();
    const pool = db.prepare(`SELECT u.id, u.name, u.role FROM users u WHERE u.role!='admin' AND u.active=1
                             AND u.id NOT IN (SELECT user_id FROM crew_members) ORDER BY u.name COLLATE NOCASE`).all();
    const openJobs = jobDetails("j.status != 'done'");
    const runningPeople = new Set(db.prepare(`SELECT p.user_id FROM run_participants p JOIN runs r ON r.id=p.run_id
                                             WHERE r.ended_at IS NULL AND p.left_at IS NULL`).all().map(r => r.user_id));
    const mark = (p) => ({ ...p, on_timer: runningPeople.has(p.id) });
    return {
      pool: pool.map(mark),
      crews: crews.map(c => {
        const jobs = openJobs.filter(j => j.crew_id === c.id);
        const planned = jobs.reduce((s, j) => s + (j.planned_minutes || 0), 0);
        const logged = jobs.reduce((s, j) => s + j.logged_minutes, 0);
        const mem = members.filter(m => m.crew_id === c.id).map(mark);
        return {
          id: c.id, name: c.name, leader_id: c.leader_id, leader_name: c.leader_name,
          members: mem, jobs: jobs.map(j => ({ id: j.id, name: j.name, so_number: j.so_number, progress: j.progress, running: j.running, planned_minutes: j.planned_minutes, logged_minutes: j.logged_minutes, remaining_minutes: j.remaining_minutes })),
          planned_minutes: round2(planned), logged_minutes: round2(logged), remaining_minutes: round2(planned - logged),
          // remaining work hours per head: a simple load indicator for rebalancing
          load_per_person: mem.length ? round2(Math.max(0, planned - logged) / mem.length) : null,
        };
      }),
      individual_jobs: openJobs.filter(j => !j.crew_id).map(j => ({ id: j.id, name: j.name, so_number: j.so_number, worker_id: j.worker_id, worker_name: j.worker_name, progress: j.progress, running: j.running, remaining_minutes: j.remaining_minutes })),
      updated_at: now(),
    };
  }

  // ---------- lists ----------
  function listWorkers() {
    return db.prepare(`
      SELECT u.id, u.name, u.role, u.username, u.temp_password, u.active, u.created_at, u.updated_at,
             c.id crew_id, c.name crew_name, (c.leader_id = u.id) is_crew_leader
      FROM users u LEFT JOIN crew_members m ON m.user_id=u.id LEFT JOIN crews c ON c.id=m.crew_id
      WHERE u.role != 'admin' ORDER BY u.active DESC, u.name COLLATE NOCASE`).all()
      .map(u => ({ ...u, active: !!u.active, is_crew_leader: !!u.is_crew_leader, password_set_by_user: !u.temp_password }));
  }

  function listCrews() {
    const crews = db.prepare(`SELECT c.*, u.name leader_name, u.username leader_username FROM crews c LEFT JOIN users u ON u.id=c.leader_id
                              ORDER BY c.archived, c.name COLLATE NOCASE`).all();
    const members = db.prepare(`SELECT m.crew_id, u.id, u.name, u.role, u.username FROM crew_members m JOIN users u ON u.id=m.user_id ORDER BY u.name COLLATE NOCASE`).all();
    const jobCounts = db.prepare(`SELECT crew_id, SUM(status!='done') open, COUNT(*) total FROM jobs WHERE crew_id IS NOT NULL GROUP BY crew_id`).all();
    return crews.map(c => ({
      ...c, archived: !!c.archived,
      members: members.filter(m => m.crew_id === c.id),
      open_jobs: (jobCounts.find(j => j.crew_id === c.id) || {}).open || 0,
      total_jobs: (jobCounts.find(j => j.crew_id === c.id) || {}).total || 0,
    }));
  }

  // ---------- CSV import / export ----------
  function exportCSV(type) {
    if (type === 'workers') {
      return toCSV(['name', 'role', 'username', 'initial_password', 'crew', 'active', 'created'],
        listWorkers().map(w => ({ name: w.name, role: w.role === 'leader' ? 'Leader' : 'Worker', username: w.username,
          initial_password: w.temp_password || '', crew: w.crew_name || '', active: w.active ? 'yes' : 'no', created: new Date(w.created_at).toISOString() })));
    }
    if (type === 'crews') {
      return toCSV(['name', 'leader_username', 'members', 'archived', 'open_jobs', 'created'],
        listCrews().map(c => ({ name: c.name, leader_username: c.leader_username || '', members: c.members.map(m => m.username).join('; '),
          archived: c.archived ? 'yes' : 'no', open_jobs: c.open_jobs, created: new Date(c.created_at).toISOString() })));
    }
    if (type === 'fixtures') {
      return toCSV(['name', 'size', 'type', 'mounting_type', 'time_per_item_min', 'history_min_per_item', 'history_items_made'],
        listFixtures().map(f => ({ name: f.name, size: f.size, type: f.ind ? 'IND' : f.run ? 'RUN' : '', mounting_type: f.mounting_type,
          time_per_item_min: f.time_per_item ?? '', history_min_per_item: f.history ? f.history.avg_minutes : '', history_items_made: f.history ? f.history.total_qty : '' })));
    }
    if (type === 'jobs') {
      return toCSV(['name', 'so_number', 'description', 'fixtures', 'worker_username', 'crew', 'planned_minutes', 'status', 'logged_minutes', 'progress_pct', 'created', 'completed'],
        jobDetails().map(j => ({ name: j.name, so_number: j.so_number, description: j.description,
          fixtures: j.items.map(i => `${i.fixture_name}${i.fixture_size ? ` (${i.fixture_size})` : ''} x ${i.qty}`).join('; '),
          worker_username: j.worker_username || '', crew: j.crew_name || '', planned_minutes: j.planned_minutes_custom ?? '',
          status: j.status, logged_minutes: j.logged_minutes, progress_pct: j.progress,
          created: new Date(j.created_at).toISOString(), completed: j.completed_at ? new Date(j.completed_at).toISOString() : '' })));
    }
    if (type === 'timers') {
      return toCSV(['job', 'so_number', 'fixture', 'crew', 'worker', 'started_by', 'started', 'ended', 'minutes', 'qty_completed', 'minutes_per_item', 'people', 'notes'],
        listRuns('all', 100000).map(r => ({ job: r.job_name, so_number: r.so_number, fixture: `${r.fixture_name}${r.fixture_size ? ` (${r.fixture_size})` : ''}`,
          crew: r.crew_name || '', worker: r.worker_name || '', started_by: r.started_by_name, started: new Date(r.started_at).toISOString(),
          ended: r.ended_at ? new Date(r.ended_at).toISOString() : '', minutes: r.minutes, qty_completed: r.qty_completed ?? '',
          minutes_per_item: r.minutes_per_item ?? '', people: r.participants.map(p => p.name).join('; '), notes: r.notes })));
    }
    if (type === 'rollups') {
      const r = rollups(56);
      const rows = [];
      for (const w of r.per_worker) {
        for (const [d, m] of Object.entries(w.daily)) rows.push({ person: w.name, period: 'day', date: d, minutes: m });
        for (const [d, m] of Object.entries(w.weekly)) rows.push({ person: w.name, period: 'week (starting)', date: d, minutes: m });
      }
      return toCSV(['person', 'period', 'date', 'minutes'], rows);
    }
    throw new HttpError(404, 'Unknown export');
  }

  function findFixture(label) {
    label = label.trim();
    const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(label);
    if (m) {
      const f = db.prepare('SELECT * FROM fixtures WHERE name=? COLLATE NOCASE AND size=? COLLATE NOCASE').get(m[1].trim(), m[2].trim());
      if (f) return f;
    }
    const all = db.prepare('SELECT * FROM fixtures WHERE name=? COLLATE NOCASE').all(label);
    if (all.length === 1) return all[0];
    if (all.length > 1) throw bad(`"${label}" matches several fixtures; add the size in brackets, e.g. "${label} (4ft)"`);
    return null;
  }

  const importCSV = tx((type, text, actorId) => {
    const rows = parseCSV(text);
    const result = { created: 0, updated: 0, skipped: 0, errors: [], credentials: [] };
    if (!rows.length) throw bad('The file has no data rows');
    rows.forEach((row, idx) => {
      const line = idx + 2;
      const sp = `sp_${idx}`;
      db.exec(`SAVEPOINT ${sp}`);
      const snap = { created: result.created, updated: result.updated, skipped: result.skipped, creds: result.credentials.length };
      try {
        importRow(type, row, actorId, result);
        db.exec(`RELEASE ${sp}`);
      } catch (e) {
        db.exec(`ROLLBACK TO ${sp}`); db.exec(`RELEASE ${sp}`);
        Object.assign(result, { created: snap.created, updated: snap.updated, skipped: snap.skipped });
        result.credentials.length = snap.creds;
        if (!(e instanceof HttpError)) throw e;
        result.errors.push(`Row ${line}: ${e.message}`);
      }
    });
    return result;
  });

  function importRow(type, row, actorId, result) {
    if (type === 'workers') {
      const name = str(row.name || row.worker_name || row.full_name, 100);
      if (!name) throw bad('name is empty');
      const role = validateRole(row.role || 'worker');
      const username = str(row.username, 32);
      const existing = username ? db.prepare("SELECT * FROM users WHERE username=? AND role!='admin'").get(username) : null;
      let personId, created = null;
      const crewName = str(row.crew, 100);
      if (existing) {
        personId = existing.id;
        const sameCrew = (crewOf(existing.id)?.name || '').toLowerCase() === crewName.toLowerCase();
        if (existing.name === name && existing.role === role && (!crewName || sameCrew)) { result.skipped++; return; }
        updatePerson(existing.id, { name, role }, actorId);
        result.updated++;
      } else {
        const pw = str(row.password || row.initial_password, 128) || null;
        const c = createPerson({ name, role, username, password: pw }, actorId);
        personId = c.id;
        created = { name, username: c.username, password: c.password };
      }
      if (crewName) {
        const crew = db.prepare('SELECT * FROM crews WHERE name=? AND archived=0').get(crewName);
        if (!crew) throw bad(`crew "${crewName}" not found (create crews first, or leave the crew column empty)`);
        moveMember(personId, crew.id, actorId);
      }
      if (created) { result.created++; result.credentials.push(created); }
    } else if (type === 'crews') {
      const name = str(row.name || row.crew_name || row.crew, 100);
      if (!name) throw bad('name is empty');
      let crew = db.prepare('SELECT * FROM crews WHERE name=?').get(name);
      if (!crew) {
        const t = now();
        const id = db.prepare('INSERT INTO crews(name,created_at,updated_at) VALUES (?,?,?)').run(name, t, t).lastInsertRowid;
        crew = db.prepare('SELECT * FROM crews WHERE id=?').get(id);
        result.created++;
      } else result.updated++;
      if (crew.archived) throw bad(`crew "${name}" is archived`);
      const lookup = (u) => {
        const p = db.prepare("SELECT * FROM users WHERE username=? AND role!='admin'").get(u);
        if (!p) throw bad(`unknown username "${u}"`);
        return p;
      };
      const memberNames = str(row.members, 4000).split(/[;|]/).map(s => s.trim()).filter(Boolean);
      const memberIds = memberNames.map(u => lookup(u).id);
      const lu = str(row.leader_username, 32);
      if (lu) setCrewLeader(crew.id, lookup(lu).id, actorId);
      if (memberNames.length) for (const id of memberIds) moveMember(id, crew.id, actorId);
    } else if (type === 'fixtures') {
      const typeCol = str(row.type, 10).toUpperCase();
      const input = fixtureInput({
        name: row.name || row.fixture_name || row.fixture, size: row.size || row.length || row.length_diameter_size || row.length_size,
        ind: row.ind !== undefined ? row.ind : typeCol === 'IND', run: row.run !== undefined ? row.run : typeCol === 'RUN',
        mounting_type: row.mounting_type || row.mounting,
        time_per_item: row.time_per_item_min ?? row.time_per_item,
      });
      const existing = db.prepare('SELECT * FROM fixtures WHERE name=? COLLATE NOCASE AND size=? COLLATE NOCASE').get(input.name, input.size);
      const t = now();
      if (existing) {
        const same = existing.ind === input.ind && existing.run === input.run && existing.mounting_type === input.mounting_type && existing.time_per_item === input.time_per_item;
        if (same) { result.skipped++; return; }
        db.prepare('UPDATE fixtures SET ind=?, run=?, mounting_type=?, time_per_item=?, updated_at=? WHERE id=?')
          .run(input.ind, input.run, input.mounting_type, input.time_per_item, t, existing.id);
        result.updated++;
      } else {
        db.prepare('INSERT INTO fixtures(name,size,ind,run,mounting_type,time_per_item,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
          .run(input.name, input.size, input.ind, input.run, input.mounting_type, input.time_per_item, t, t);
        result.created++;
      }
    } else if (type === 'jobs') {
      const items = str(row.fixtures, 4000).split(';').map(s => s.trim()).filter(Boolean).map(part => {
        const m = /^(.*?)\s*[x×*]\s*(\d+)\s*$/i.exec(part);
        const label = m ? m[1] : part;
        const qty = m ? Number(m[2]) : 1;
        const f = findFixture(label);
        if (!f) throw bad(`fixture "${label}" is not in the Fixture Library`);
        return { fixture_id: f.id, qty };
      });
      let worker_id = null, crew_id = null;
      const wu = str(row.worker_username || row.worker, 32);
      if (wu) {
        const w = db.prepare("SELECT id FROM users WHERE username=? AND role!='admin'").get(wu);
        if (!w) throw bad(`unknown worker username "${wu}"`);
        worker_id = w.id;
      }
      const cn = str(row.crew, 100);
      if (cn) {
        const c = db.prepare('SELECT id FROM crews WHERE name=?').get(cn);
        if (!c) throw bad(`unknown crew "${cn}"`);
        crew_id = c.id;
      }
      const input = jobInput({ name: row.name || row.job_name || row.name_of_the_job, so_number: row.so_number || row.so || row.sales_order || row.sales_order_number, description: row.description, items, worker_id, crew_id, planned_minutes: row.planned_minutes }, fixtureById);
      const dup = db.prepare('SELECT id FROM jobs WHERE name=? AND so_number=?').get(input.name, input.so_number);
      if (dup) { result.skipped++; return; }
      const id = saveJob(input, null);
      const status = str(row.status, 20).toLowerCase();
      if (status === 'done') setJobStatus(id, 'done');
      result.created++;
    } else throw new HttpError(404, 'Unknown import type');
  }

  function updatePerson(id, b, actorId) {
    const u = db.prepare("SELECT * FROM users WHERE id=? AND role!='admin'").get(id);
    if (!u) throw new HttpError(404, 'Worker not found');
    const name = b.name !== undefined ? str(b.name, 100) : u.name;
    if (!name) throw bad('Name is required');
    const role = b.role !== undefined ? validateRole(b.role) : u.role;
    const active = b.active !== undefined ? (truthy(b.active) ? 1 : 0) : u.active;
    db.prepare('UPDATE users SET name=?, role=?, active=?, updated_at=? WHERE id=?').run(name, role, active, now(), id);
    if (role !== 'leader') db.prepare('UPDATE crews SET leader_id=NULL WHERE leader_id=?').run(id);
    if (!active) {
      moveMember(id, null, actorId);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    }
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
  app.use(express.json({ limit: '10mb' }));
  app.use(express.text({ type: ['text/csv', 'text/plain'], limit: '10mb' }));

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
      if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
    });
    return out;
  }
  const COOKIE = 'wirecrew_session';
  app.use((req, res, next) => {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) {
      const s = db.prepare('SELECT * FROM sessions WHERE token=?').get(hashToken(token));
      if (s && s.expires_at > now()) {
        const u = db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(s.user_id);
        if (u) { req.user = u; req.sessionToken = token; }
      }
    }
    next();
  });
  function hashToken(t) { return crypto.createHash('sha256').update(t).digest('hex'); }
  function setSession(req, res, userId) {
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions(token,user_id,expires_at) VALUES (?,?,?)').run(hashToken(token), userId, now() + SESSION_DAYS * 86400000);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
    res.set('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${(secureCookie || req.secure) ? '; Secure' : ''}`);
  }
  const publicUser = (u) => ({ id: u.id, name: u.name, role: u.role, username: u.username, must_change_password: !!u.temp_password, crew: u.role === 'admin' ? null : crewOf(u.id) });

  const wrap = (fn) => (req, res) => {
    try {
      const out = fn(req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (e) {
      if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
      if (e && /UNIQUE constraint failed: crews.name/.test(e.message)) return res.status(400).json({ error: 'A crew with that name already exists' });
      if (e && /UNIQUE constraint failed: users.username/.test(e.message)) return res.status(400).json({ error: 'That username is already taken' });
      console.error(e);
      res.status(500).json({ error: 'Something went wrong on the server' });
    }
  };
  const auth = (req, res, next) => req.user ? next() : res.status(401).json({ error: 'Please sign in' });
  const admin = (req, res, next) => !req.user ? res.status(401).json({ error: 'Please sign in' })
    : req.user.role !== 'admin' ? res.status(403).json({ error: 'Admins only' }) : next();

  // --- login throttle (per IP + username) ---
  const attempts = new Map();
  function throttled(key) {
    const a = attempts.get(key);
    return a && a.count >= 8 && now() - a.first < 10 * 60000;
  }
  function failed(key) {
    const a = attempts.get(key);
    if (!a || now() - a.first > 10 * 60000) attempts.set(key, { count: 1, first: now() });
    else a.count++;
  }

  app.get('/api/health', (req, res) => {
    db.prepare('SELECT 1').get();
    res.json({ ok: true, app: 'WIRECREW', version: APP_VERSION });
  });

  app.post('/api/login', wrap((req, res) => {
    const username = str(req.body.username, 64);
    const password = String(req.body.password || '');
    const key = `${req.ip}|${username.toLowerCase()}`;
    if (throttled(key)) throw new HttpError(429, 'Too many attempts. Wait 10 minutes and try again.');
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(username);
    if (!u || !bcrypt.compareSync(password, u.password_hash)) { failed(key); throw new HttpError(401, 'Wrong username or password'); }
    if (!u.active) throw new HttpError(403, 'This account is deactivated. Ask your admin.');
    attempts.delete(key);
    setSession(req, res, u.id);
    return { user: publicUser(u) };
  }));
  app.post('/api/logout', wrap((req, res) => {
    if (req.sessionToken) db.prepare('DELETE FROM sessions WHERE token=?').run(hashToken(req.sessionToken));
    res.set('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    return { ok: true };
  }));
  app.get('/api/me', auth, wrap((req) => ({ user: publicUser(req.user), version: APP_VERSION })));

  // A person changes their own username / password.
  app.post('/api/me/credentials', auth, wrap((req, res) => {
    const u = req.user;
    if (!bcrypt.compareSync(String(req.body.current_password || ''), u.password_hash)) throw bad('Current password is wrong');
    const newUsername = str(req.body.new_username, 32);
    const newPassword = req.body.new_password ? String(req.body.new_password) : '';
    if (!newUsername && !newPassword) throw bad('Enter a new username or a new password');
    if (newUsername && newUsername.toLowerCase() !== u.username.toLowerCase()) {
      validateUsername(newUsername);
      if (usernameTaken(newUsername, u.id)) throw bad('That username is already taken');
    }
    if (newPassword) validatePassword(newPassword);
    db.prepare('UPDATE users SET username=?, password_hash=?, temp_password=?, updated_at=? WHERE id=?')
      .run(newUsername || u.username, newPassword ? bcrypt.hashSync(newPassword, 10) : u.password_hash,
        newPassword ? null : u.temp_password, now(), u.id);
    // sign out other devices when the password changes
    if (newPassword) db.prepare('DELETE FROM sessions WHERE user_id=? AND token!=?').run(u.id, hashToken(req.sessionToken));
    return { user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(u.id)) };
  }));

  // ---- workers ----
  app.get('/api/workers', admin, wrap(() => listWorkers()));
  app.post('/api/workers', admin, wrap((req) => {
    const c = tx(() => createPerson(req.body, req.user.id))();
    return { worker: listWorkers().find(w => w.id === c.id), credentials: { username: c.username, password: c.password } };
  }));
  app.put('/api/workers/:id', admin, wrap((req) => {
    tx(() => updatePerson(Number(req.params.id), req.body, req.user.id))();
    return listWorkers().find(w => w.id === Number(req.params.id));
  }));
  app.post('/api/workers/:id/credentials', admin, wrap((req) => {
    const id = Number(req.params.id);
    const u = db.prepare("SELECT * FROM users WHERE id=? AND role!='admin'").get(id);
    if (!u) throw new HttpError(404, 'Worker not found');
    const username = str(req.body.username, 32) || u.username;
    validateUsername(username);
    if (usernameTaken(username, id)) throw bad('That username is already taken');
    const password = req.body.password ? String(req.body.password) : (req.body.generate_password ? randomPassword() : null);
    if (password) validatePassword(password);
    db.prepare('UPDATE users SET username=?, password_hash=?, temp_password=?, updated_at=? WHERE id=?')
      .run(username, password ? bcrypt.hashSync(password, 10) : u.password_hash, password || u.temp_password, now(), id);
    if (password) db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    return { username, password: password || null };
  }));

  // ---- crews ----
  app.get('/api/crews', admin, wrap(() => listCrews()));
  const saveCrew = tx((b, id, actorId) => {
    const name = str(b.name, 100);
    if (!name) throw bad('Crew name is required');
    const t = now();
    let crewId = id;
    if (id) {
      const c = db.prepare('SELECT * FROM crews WHERE id=?').get(id);
      if (!c) throw new HttpError(404, 'Crew not found');
      db.prepare('UPDATE crews SET name=?, updated_at=? WHERE id=?').run(name, t, id);
      if (b.archived !== undefined) {
        const arch = truthy(b.archived);
        if (arch && !c.archived) {
          if (db.prepare('SELECT 1 FROM runs WHERE owner_crew_id=? AND ended_at IS NULL').get(id)) throw bad('Stop the crew\'s running timer first');
          for (const m of db.prepare('SELECT user_id FROM crew_members WHERE crew_id=?').all(id)) moveMember(m.user_id, null, actorId);
          db.prepare('UPDATE crews SET archived=1, leader_id=NULL WHERE id=?').run(id);
          return crewId;
        }
        if (!arch && c.archived) db.prepare('UPDATE crews SET archived=0 WHERE id=?').run(id);
      }
    } else {
      crewId = db.prepare('INSERT INTO crews(name,created_at,updated_at) VALUES (?,?,?)').run(name, t, t).lastInsertRowid;
    }
    const leaderId = optId(b.leader_id);
    const current = db.prepare('SELECT * FROM crews WHERE id=?').get(crewId);
    if (current.archived) return crewId;
    if (leaderId !== current.leader_id) setCrewLeader(crewId, leaderId, actorId);
    if (Array.isArray(b.member_ids)) setCrewMembers(crewId, b.member_ids.map(optId).filter(Boolean), actorId);
    return crewId;
  });
  app.post('/api/crews', admin, wrap((req) => { const id = saveCrew(req.body, null, req.user.id); return listCrews().find(c => c.id === id); }));
  app.put('/api/crews/:id', admin, wrap((req) => { const id = saveCrew(req.body, Number(req.params.id), req.user.id); return listCrews().find(c => c.id === id); }));

  // ---- fixtures ----
  app.get('/api/fixtures', auth, wrap(() => listFixtures()));
  app.post('/api/fixtures', admin, wrap((req) => {
    const f = fixtureInput(req.body);
    const t = now();
    const id = db.prepare('INSERT INTO fixtures(name,size,ind,run,mounting_type,time_per_item,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(f.name, f.size, f.ind, f.run, f.mounting_type, f.time_per_item, t, t).lastInsertRowid;
    return listFixtures().find(x => x.id === id);
  }));
  app.put('/api/fixtures/:id', admin, wrap((req) => {
    const id = Number(req.params.id);
    if (!fixtureById(id)) throw new HttpError(404, 'Fixture not found');
    const f = fixtureInput(req.body);
    db.prepare('UPDATE fixtures SET name=?, size=?, ind=?, run=?, mounting_type=?, time_per_item=?, updated_at=? WHERE id=?')
      .run(f.name, f.size, f.ind, f.run, f.mounting_type, f.time_per_item, now(), id);
    return listFixtures().find(x => x.id === id);
  }));

  // ---- jobs ----
  app.get('/api/jobs', admin, wrap(() => jobDetails()));
  app.get('/api/jobs/assignable-workers', admin, wrap(() =>
    db.prepare(`SELECT id, name, role, username FROM users WHERE role!='admin' AND active=1
                AND id NOT IN (SELECT user_id FROM crew_members) ORDER BY name COLLATE NOCASE`).all()));
  app.post('/api/jobs', admin, wrap((req) => getJob(saveJob(jobInput(req.body, fixtureById), null))));
  app.put('/api/jobs/:id', admin, wrap((req) => {
    const id = Number(req.params.id);
    saveJob(jobInput(req.body, fixtureById), id);
    if (req.body.status) setJobStatus(id, String(req.body.status));
    return getJob(id);
  }));
  app.post('/api/jobs/:id/status', admin, wrap((req) => {
    const id = Number(req.params.id);
    if (!getJob(id)) throw new HttpError(404, 'Job not found');
    setJobStatus(id, String(req.body.status));
    return getJob(id);
  }));

  // ---- rebalancing board ----
  app.get('/api/board', admin, wrap(() => boardData()));
  app.post('/api/board/move-worker', admin, wrap((req) => {
    tx(() => moveMember(Number(req.body.worker_id), optId(req.body.crew_id), req.user.id))();
    return boardData();
  }));
  app.post('/api/board/move-job', admin, wrap((req) => {
    const id = Number(req.body.job_id);
    const job = db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
    if (!job) throw new HttpError(404, 'Job not found');
    if (db.prepare('SELECT 1 FROM runs WHERE job_id=? AND ended_at IS NULL').get(id)) throw bad('Stop the running timer on this job before moving it');
    const crew_id = optId(req.body.crew_id);
    const worker_id = req.body.worker_id !== undefined ? optId(req.body.worker_id) : (crew_id ? null : job.worker_id);
    checkAssignment(worker_id, crew_id, null);
    db.prepare('UPDATE jobs SET crew_id=?, worker_id=?, updated_at=? WHERE id=?').run(crew_id, worker_id, now(), id);
    return boardData();
  }));

  // ---- timers & reports ----
  app.get('/api/timers', admin, wrap((req) => listRuns(String(req.query.status || 'all'), Math.min(1000, Number(req.query.limit) || 200))));
  app.get('/api/reports/rollups', admin, wrap((req) => rollups(Math.min(120, Math.max(1, Number(req.query.days) || 14)))));
  app.get('/api/tv', admin, wrap(() => {
    const jobs = jobDetails("j.status != 'done'");
    return { jobs, board: boardData(), running: listRuns('running'), updated_at: now() };
  }));
  app.get('/api/photos/:file', auth, (req, res) => {
    const file = path.basename(req.params.file);
    const run = db.prepare('SELECT * FROM runs WHERE photo=?').get(file);
    if (!run) return res.status(404).end();
    const job = db.prepare('SELECT * FROM jobs WHERE id=?').get(run.job_id);
    if (!canAccessJob(req.user, job)) return res.status(403).end();
    res.sendFile(path.join(photoDir, file));
  });

  // ---- full database backup (admin) ----
  app.get('/api/admin/backup', admin, async (req, res) => {
    const file = path.join(dataDir, `backup-${Date.now()}.db`);
    try {
      await db.backup(file);
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      res.download(file, `wirecrew-database-${stamp}.db`, () => fs.unlink(file, () => {}));
    } catch (e) {
      console.error(e);
      fs.unlink(file, () => {});
      if (!res.headersSent) res.status(500).json({ error: 'Backup failed' });
    }
  });

  // ---- CSV ----
  app.get('/api/export/:type', admin, wrap((req, res) => {
    const csv = exportCSV(req.params.type);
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
  app.get('/api/tablet', auth, wrap((req) => {
    const u = req.user;
    const crew = u.role === 'admin' ? null : crewOf(u.id);
    const members = crew ? db.prepare('SELECT u.id, u.name, u.role FROM crew_members m JOIN users u ON u.id=m.user_id WHERE m.crew_id=? ORDER BY u.name').all(crew.id) : [];
    const jobs = visibleJobs(u, false);
    const recentDone = visibleJobs(u, true).filter(j => j.status === 'done').slice(0, 10);
    return { user: publicUser(u), crew, members, jobs, recent_done: recentDone, server_time: now() };
  }));
  app.post('/api/tablet/start', auth, wrap((req) => {
    const runId = startRun(req.user, Number(req.body.job_item_id), req.body.at);
    return { run_id: runId };
  }));
  app.post('/api/tablet/stop', auth, wrap((req) => {
    const r = stopRun(req.user, Number(req.body.run_id), req.body);
    return { run: r, minutes_per_item: r.qty_completed > 0 ? round2((r.ended_at - r.started_at) / 60000 / r.qty_completed) : null };
  }));
  app.post('/api/tablet/items/:id/done', auth, wrap((req) => {
    const item = db.prepare('SELECT * FROM job_items WHERE id=?').get(Number(req.params.id));
    if (!item) throw new HttpError(404, 'Item not found');
    const job = db.prepare('SELECT * FROM jobs WHERE id=?').get(item.job_id);
    if (!canAccessJob(req.user, job)) throw new HttpError(403, 'This job is not assigned to you');
    const done = truthy(req.body.done);
    if (done && db.prepare('SELECT 1 FROM runs WHERE job_item_id=? AND ended_at IS NULL').get(item.id)) throw bad('Stop the timer first');
    db.prepare('UPDATE job_items SET done=? WHERE id=?').run(done ? 1 : 0, item.id);
    if (!done && job.status === 'done') setJobStatus(job.id, 'in_progress');
    return getJob(job.id);
  }));
  app.post('/api/tablet/jobs/:id/done', auth, wrap((req) => {
    const job = db.prepare('SELECT * FROM jobs WHERE id=?').get(Number(req.params.id));
    if (!canAccessJob(req.user, job)) throw new HttpError(403, 'This job is not assigned to you');
    setJobStatus(job.id, truthy(req.body.done ?? true) ? 'done' : 'in_progress');
    return getJob(job.id);
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // ---- static front end ----
  const pub = path.join(__dirname, '..', 'public');
  app.use(express.static(pub, { index: false, maxAge: '1h', setHeaders: (res, p) => { if (/\.(html|webmanifest)$/.test(p) || p.endsWith('sw.js')) res.set('Cache-Control', 'no-cache'); } }));
  app.get(['/', '/admin', '/tablet', '/tv', '/account', '/login'], (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(pub, 'index.html'));
  });

  app.locals.db = db;
  app.locals.bootstrapInfo = bootstrapInfo;
  app.locals.close = () => db.close();
  return app;
}

module.exports = { createApp, APP_VERSION, MOUNTING_TYPES };
