# WIRECREW by Picasso Lighting

**Assemble the Crew. Power the Wire.**

Version 2.0.0. A web app for running shop-floor crews. The admin sets up people, crews, fixtures and jobs. Leaders and workers run timers on a tablet. The app works out the time per item from real history.

---

## What's inside

### Three roles

| Role | Sees | Can do |
|---|---|---|
| **Admin** | Everything: Dashboard, Tablet (all jobs), TV Board | Creates workers, crews, fixtures and jobs. Assigns login details. Rebalances crews live. Exports and imports CSV. Downloads database backups. |
| **Leader** | Tablet layout only, and only the jobs assigned to **their crew** | Starts and stops timers for the crew, enters the quantity finished, adds notes and a photo, marks items and jobs done. |
| **Worker** | Tablet layout only, and only the jobs assigned to **them individually** | Same timer controls, for their own jobs. |

When the admin adds a person, the app creates a random username and password and ties them to that person. The admin sees the starting password in the Master Worker Pool until the person picks their own under **My Account**, where they can change both the username and the password. The admin can also reset a person's login at any time with **Login…**.

### Admin dashboard modules (all foldable, all with a CLEAR button)

1. **MASTER WORKER POOL**: add people (name and role), edit name, role and active status, manage login details, and fold the saved worker list. CSV export and import.
2. **CREATE NEW CREW**: name, leader and members. Each crew folds on its own. Crews can be archived and restored, and nothing is deleted. CSV export and import.
3. **FIXTURE LIBRARY**: fixture name, length, diameter or size, IND or RUN, mounting type (Pendant, Surface Mount, Wall Mount, Recessed), and an optional time per item. Each fixture shows its **current time per item from past history**. The saved list folds. CSV export and import.
4. **CREATE NEW JOB**: name, SO#, description, and several fixtures with a quantity for each. Pick a worker (only people not in a crew are listed) and/or a crew, plus an optional planned time (an estimate from the fixtures is shown). Job history keeps every job. CSV export and import.
5. **LIVE TEAM REBALANCING BOARD**: drag people between crews and the Worker Pool, or use the small menu on each name on touch screens. Jobs can be moved between crews the same way. It refreshes every 5 seconds and shows who is on a running timer and the remaining work per person.
6. **RUNNING & COMPLETED TIMERS**: every timer run, with the people counted on it, minutes, quantity, minutes per item, notes and photos. CSV export.
7. **TIME PER ITEM & ROLLUPS**: minutes per item by fixture and by person, plus daily and weekly rollups for each person. CSV export.

There's also a **TV Board** (`/tv`): a large-screen timeline of planned against completed time for each job and crew, with a scrolling ticker of remaining and finished work.

### The timer math

* Minutes per item = session minutes ÷ quantity completed (from the initial spec).
* While a crew timer runs, the time counts for **every person in the crew**.
* If someone is moved to another crew mid-run, their time so far stays with the old crew, and from the moment of the move it counts for the new crew.
* Planned time for a job = the planned time you enter, or else the sum of (quantity × the fixture's time per item, or its history average).
* Remaining = planned − logged.

### Data is kept

Workers, crews, fixtures and jobs are **never deleted** by the app. There are no delete buttons or delete API routes. People can be *deactivated* and crews *archived*, and both can be undone.

### Offline tablets

If a tablet loses Wi-Fi, START and STOP keep working. Actions are saved on the tablet with their real times and sent to the server when the connection is back.

---

## Run it

WIRECREW stores everything (including photos) in **PostgreSQL**.
- With `DATABASE_URL` set, it uses that Postgres server (Neon, Vercel Postgres, Supabase, your own...).
- Without it, it runs an **embedded Postgres** saved in `DATA_DIR/pg`, which is handy on a laptop or a single server.

### Option A: Vercel + Neon (the live setup)

1. Push this folder to a GitHub repository.
2. In Vercel, go to **Add New → Project**, import the repository, and keep the defaults. `vercel.json` already configures everything.
3. In the Vercel project, go to **Storage → Create / Connect Database → Neon (Postgres)** and connect it to the project. This adds `DATABASE_URL` automatically.
4. In **Settings → Environment Variables**, add:
   - `ADMIN_PASSWORD`: your first admin password. It's used once, when the database is empty.
   - `APP_TIMEZONE`: `America/New_York`.
5. **Redeploy.** Open the site and sign in as `admin` with your password, then change it under My Account.

Every push to the GitHub repository redeploys automatically. The tables are created on the first request.

### Option B: Docker

```bash
cp .env.example .env        # set ADMIN_PASSWORD (and DATABASE_URL to use an external Postgres)
docker compose up -d --build
```

### Option C: plain Node.js (version 18 or newer)

```bash
npm ci --omit=dev
ADMIN_PASSWORD=change-me-now APP_TIMEZONE=America/New_York npm start
```

> If you don't set `ADMIN_PASSWORD`, a random one is created on the first start and printed once in the server log.

### Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` (or `POSTGRES_URL`) | none | Postgres connection string. If it's missing, the embedded Postgres is used. |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / random | First admin account, used only when the database is empty |
| `APP_TIMEZONE` | server time zone | Time zone for daily and weekly rollups |
| `PORT` | `3000` | HTTP port (Docker / Node only) |
| `DATA_DIR` | `./data` | Where the embedded database lives (only used without `DATABASE_URL`) |
| `COOKIE_SECURE` | auto | Secure cookies turn on automatically over HTTPS. Set to `1` to force them. |

### Backups

* **In the app:** Dashboard → **⬇ Full data backup** downloads every record as a JSON file. The CSV exports in each module also work as backups.
* **Neon:** point-in-time restore is built in (see Neon's console).

## Tests

```bash
npm install
npm test                                   # 26 API tests (embedded Postgres)
TEST_DATABASE_URL=postgres://... npm test  # same tests on a real Postgres server
npm start &                                # then, with Playwright + Chrome available:
BASE=http://localhost:3000 npm run test:ui # browser test: admin, leader, worker, offline, TV
```

## Project layout

```
server.js            entry point
src/app.js           API, roles, timers, rebalancing, reports, CSV
src/db.js            database layer + schema (Postgres / embedded Postgres)
api/index.js         Vercel serverless entry
vercel.json          Vercel configuration
src/csv.js           CSV reader/writer
public/              front end (no build step)
  js/admin.js        admin dashboard modules
  js/tablet.js       tablet layout + offline queue
  js/tv.js           TV board
test/                API tests and the browser test
```

## CSV formats

Every export can be imported again. The column names are:

* **Workers:** `name, role (Leader/Worker), username, initial_password, crew`. A blank username or password gets a random one, and the new logins are shown after the import.
* **Crews:** `name, leader_username, members` (usernames separated by `;`).
* **Fixtures:** `name, size, type (IND/RUN), mounting_type, time_per_item_min`.
* **Jobs:** `name, so_number, description, fixtures, worker_username, crew, planned_minutes, status`. Write fixtures like `Linear Pendant (4ft) x 10; Wall Sconce x 5`.

Rows that already exist are matched and skipped or updated, never doubled. Rows with problems are listed and the rest still import.
