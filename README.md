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

### Option A: Docker (recommended)

```bash
cp .env.example .env        # set ADMIN_PASSWORD and APP_TIMEZONE
docker compose up -d --build
```

Open `http://<server>:3000` and sign in with the admin username and password from `.env`. The database and photos are stored in the `wirecrew-data` Docker volume.

### Option B: plain Node.js (version 18 or newer)

```bash
npm ci --omit=dev
ADMIN_PASSWORD=change-me-now APP_TIMEZONE=America/Los_Angeles npm start
```

Data is stored in `./data` (or wherever `DATA_DIR` points).

> If you don't set `ADMIN_PASSWORD`, a random one is created on the first start and printed once in the server log.

### Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where the SQLite database and photos are stored |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / random | First admin account, used only when the database is empty |
| `APP_TIMEZONE` | server time zone | Time zone for daily and weekly rollups |
| `COOKIE_SECURE` | `0` | Set to `1` when serving over HTTPS |

### Going live on the internet

Put the app behind HTTPS, for example with Caddy, nginx, or your host's built-in TLS, and set `COOKIE_SECURE=1`. Any host that runs a Docker container with a persistent disk works, such as a small VPS, Render, Railway, or Fly.io. Mount the persistent disk at `/data`.

### Backups

* **In the app:** Dashboard → **⬇ Database backup** downloads a full copy of the database.
* **On the server:** copy `DATA_DIR` (the `wirecrew.db*` files and the `photos/` folder).
* **To restore:** stop the app, put `wirecrew.db` back into `DATA_DIR`, and start it again.

---

## Tests

```bash
npm install
npm test                                   # 26 API tests
npm start &                                # then, with Playwright + Chrome available:
BASE=http://localhost:3000 npm run test:ui # browser test: admin, leader, worker, offline, TV
```

## Project layout

```
server.js            entry point
src/app.js           API, roles, timers, rebalancing, reports, CSV
src/db.js            database schema (SQLite)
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
