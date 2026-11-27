'use strict';
// End-to-end browser test. Usage: BASE=http://localhost:3456 node test/ui.e2e.js
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:3456';
const SHOTS = process.env.SHOTS || '/tmp/wirecrew-shots';
fs.mkdirSync(SHOTS, { recursive: true });

const errors = [];
const step = (m) => console.log('•', m);
function watch(page, label) {
  page.on('pageerror', e => errors.push(`[${label}] pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`[${label}] console: ${m.text()}`); });
}
const expect = (cond, msg) => { if (!cond) throw new Error('ASSERT: ' + msg); };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const page = await ctx.newPage();
  watch(page, 'admin');

  step('login page');
  await page.goto(BASE + '/');
  await page.waitForSelector('#login-form');
  expect((await page.textContent('.login-card')).includes('Assemble the Crew. Power the Wire.'), 'tagline');
  await page.screenshot({ path: `${SHOTS}/01-login.png` });
  await page.fill('[name=username]', 'admin');
  await page.fill('[name=password]', 'wrong');
  await page.click('button[type=submit]');
  await page.waitForSelector('.toast.err');
  await page.fill('[name=password]', 'admin-pass-1');
  await page.click('button[type=submit]');
  await page.waitForSelector('#mod-workers');
  expect(page.url().endsWith('/admin'), 'admin lands on dashboard');
  const text = await page.textContent('body');
  expect(!/\bWC\b/.test(text), 'no WC abbreviation');
  for (const t of ['MASTER WORKER POOL', 'CREATE NEW CREW', 'FIXTURE LIBRARY', 'CREATE NEW JOB', 'LIVE TEAM REBALANCING & JOB PROGRESS BOARD', 'RUNNING & COMPLETED TIMERS', 'TIME PER ITEM & ROLLUPS']) expect(text.includes(t), `module ${t}`);
  const clears = await page.$$eval('[data-clear]', els => els.map(e => e.dataset.clear));
  expect(clears.length >= 5, 'CLEAR in every module');

  step('add workers');
  const people = [['Maria Lopez', 'leader'], ['Tom Hill', 'worker'], ['Ana Ruiz', 'worker'], ['Sam Solo', 'worker'], ['Leo Grant', 'leader']];
  const creds = {};
  for (const [name, role] of people) {
    await page.fill('#w-form [name=name]', name);
    await page.selectOption('#w-form [name=role]', role);
    await page.click('#w-form button[type=submit]');
    await page.waitForFunction((n) => document.querySelector('#w-cred')?.textContent.includes(n), name);
    const cells = await page.$$eval('#w-cred td.mono', els => els.map(e => e.textContent));
    creds[name] = { username: cells[0], password: cells[1] };
  }
  await page.waitForFunction(() => document.querySelectorAll('#w-list tbody tr').length === 5);
  await page.screenshot({ path: `${SHOTS}/02-workers.png`, fullPage: false });

  step('edit a worker inline');
  await page.click('#w-list tr:has-text("Ana Ruiz") [data-act=edit]');
  await page.fill('#w-list tr.editing [data-f=name]', 'Ana Ruiz-Diaz');
  await page.click('#w-list tr.editing [data-act=save]');
  await page.waitForSelector('#w-list td:has-text("Ana Ruiz-Diaz")');

  step('fold the saved worker list and the module');
  await page.click('#sub-workers-list > .sub-head');
  expect(await page.$eval('#sub-workers-list', e => e.classList.contains('folded')), 'sub folds');
  await page.click('#sub-workers-list > .sub-head');
  await page.click('#mod-workers > .mod-head h2');
  expect(await page.$eval('#mod-workers', e => e.classList.contains('folded')), 'module folds');
  await page.click('#mod-workers > .mod-head h2');

  step('CLEAR the worker module');
  await page.fill('#w-form [name=name]', 'half typed');
  await page.fill('#w-search', 'zzz');
  await page.click('[data-clear=workers]');
  expect(await page.inputValue('#w-form [name=name]') === '', 'form cleared');
  expect(await page.inputValue('#w-search') === '', 'search cleared');

  step('create crew');
  await page.fill('#c-form [name=name]', 'Crew A');
  await page.waitForFunction(() => document.querySelectorAll('#c-leader option').length > 1);
  await page.selectOption('#c-leader', { label: 'Maria Lopez' });
  await page.check('#c-members label:has-text("Tom Hill") input');
  await page.check('#c-members label:has-text("Ana Ruiz-Diaz") input');
  await page.click('#c-submit');
  await page.waitForSelector('#c-list .crew-card');
  await page.fill('#c-form [name=name]', 'Crew B');
  await page.selectOption('#c-leader', { label: 'Leo Grant' });
  await page.click('#c-submit');
  await page.waitForFunction(() => document.querySelectorAll('#c-list .crew-card').length === 2);
  step('fold crew individually');
  const card = page.locator('#c-list .crew-card').first();
  const wasFolded = await card.evaluate(e => e.classList.contains('folded'));
  await card.locator('.sub-head > span').first().click();
  expect(await card.evaluate(e => e.classList.contains('folded')) !== wasFolded, 'crew toggles');

  step('fixtures');
  const fixtures = [['Linear Pendant', '4ft', 'ind', 'Pendant', '12'], ['Round Downlight', '6in', 'run', 'Recessed', ''], ['Wall Sconce', '12in', 'ind', 'Wall Mount', '8']];
  for (const [n, s, t, m, tp] of fixtures) {
    await page.fill('#f-form [name=name]', n);
    await page.fill('#f-form [name=size]', s);
    await page.check(`#f-form [name=${t}]`);
    await page.selectOption('#f-form [name=mounting_type]', m);
    await page.fill('#f-form [name=time_per_item]', tp);
    await page.click('#f-submit');
    await page.waitForSelector(`#f-list td:has-text("${n}")`);
  }
  // IND / RUN exclusive
  await page.check('#f-form [name=ind]');
  await page.check('#f-form [name=run]');
  expect(!(await page.isChecked('#f-form [name=ind]')), 'IND/RUN exclusive');
  await page.click('[data-clear=fixtures]');

  step('create job with multiple fixtures');
  await page.fill('#j-form [name=name]', 'Lobby Lights');
  await page.fill('#j-form [name=so_number]', 'SO-1001');
  await page.fill('#j-form [name=description]', 'Main lobby install');
  await page.click('#j-multi-btn');
  await page.check('#j-fix-options label:has-text("Linear Pendant") input');
  await page.check('#j-fix-options label:has-text("Wall Sconce") input');
  await page.click('#j-form [name=name]'); // close panel
  await page.fill('#j-lines tr:has-text("Linear Pendant") [data-f=qty]', '10');
  await page.fill('#j-lines tr:has-text("Wall Sconce") [data-f=qty]', '5');
  expect((await page.getAttribute('#j-plan', 'placeholder')).includes('2h 40m'), 'plan estimate 10*12+5*8=160');
  const workerOpts = await page.$$eval('#j-worker option', os => os.map(o => o.textContent));
  expect(workerOpts.some(o => o.includes('Sam Solo')) && !workerOpts.some(o => o.includes('Tom Hill')), 'only crewless workers offered');
  await page.selectOption('#j-crew', { label: 'Crew A (lead: Maria Lopez)' });
  await page.click('#j-submit');
  await page.waitForSelector('#j-list td:has-text("Lobby Lights")');
  // individual job
  await page.fill('#j-form [name=name]', 'Solo Build');
  await page.fill('#j-form [name=so_number]', 'SO-1002');
  await page.click('#j-multi-btn');
  await page.check('#j-fix-options label:has-text("Round Downlight") input');
  await page.click('#j-form [name=name]');
  await page.fill('#j-lines [data-f=qty]', '3');
  await page.selectOption('#j-worker', { label: 'Sam Solo (Worker)' });
  await page.fill('#j-form [name=planned_minutes]', '30');
  await page.click('#j-submit');
  await page.waitForSelector('#j-list td:has-text("Solo Build")');
  await page.screenshot({ path: `${SHOTS}/03-jobs.png`, fullPage: true });

  step('rebalancing board: dropdown move + drag and drop');
  await page.click('#mod-board > .mod-head h2').catch(() => {});
  if (await page.$eval('#mod-board', e => e.classList.contains('folded'))) await page.click('#mod-board > .mod-head h2');
  await page.waitForSelector('#board .col[data-crew="pool"]');
  await page.selectOption('#board .person:has-text("Sam Solo") select', { label: 'Crew B' });
  await page.waitForFunction(() => [...document.querySelectorAll('#board .col:not(.pool) .person')].some(p => p.textContent.includes('Sam Solo')));
  await page.waitForTimeout(800); // let the post-move refresh settle
  const src = page.locator('#board .person:has-text("Sam Solo")');
  const dst = page.locator('#board .col.pool');
  if (process.env.DEBUG_DND) {
    page.on('console', m => console.log('  console:', m.text()));
    await page.evaluate(() => { for (const ev of ['dragstart', 'drop', 'dragend']) document.addEventListener(ev, e => console.log(ev, e.target.className, document.activeElement?.tagName), true); });
    console.log(await src.boundingBox(), await dst.boundingBox());
  }
  await src.dragTo(dst);
  await page.waitForFunction(() => [...document.querySelectorAll('#board .col.pool .person')].some(p => p.textContent.includes('Sam Solo')));
  await page.locator('#mod-board').screenshot({ path: `${SHOTS}/04-board.png` });

  step('CSV export downloads');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#mod-fixtures [data-export=fixtures]')]);
  const csvPath = `${SHOTS}/fixtures.csv`;
  await dl.saveAs(csvPath);
  expect(fs.readFileSync(csvPath, 'utf8').includes('Linear Pendant'), 'csv content');
  step('CSV import via file chooser');
  fs.writeFileSync(`${SHOTS}/import-fixtures.csv`, 'name,size,type,mounting_type,time_per_item_min\nTrack Head,3in,IND,Surface Mount,4\n');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#mod-fixtures [data-import=fixtures]')]);
  await chooser.setFiles(`${SHOTS}/import-fixtures.csv`);
  await page.waitForSelector('#f-list td:has-text("Track Head")');

  step('leader tablet');
  const lctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true });
  const lp = await lctx.newPage();
  watch(lp, 'leader');
  await lp.goto(BASE + '/');
  await lp.fill('[name=username]', creds['Maria Lopez'].username);
  await lp.fill('[name=password]', creds['Maria Lopez'].password);
  await lp.click('button[type=submit]');
  const LP = '.fx-card:has-text("Linear Pendant")', WS = '.fx-card:has-text("Wall Sconce")';
  await lp.waitForSelector(`${LP} [data-start-item]`);
  expect(lp.url().endsWith('/tablet'), 'leader on tablet');
  const ljobs = await lp.$$eval('#t-job option', os => os.map(o => o.textContent));
  expect(ljobs.length === 1 && ljobs[0].includes('Lobby Lights'), 'leader sees only crew jobs: ' + ljobs);
  expect(!(await lp.textContent('.nav')).includes('Dashboard'), 'no admin nav');
  await lp.goto(BASE + '/admin');
  await lp.waitForSelector(`${LP} [data-start-item]`);
  expect(lp.url().endsWith('/tablet'), 'leader redirected away from admin');
  expect((await lp.textContent('body')).includes('password your admin set'), 'change-password banner');

  step('tablet: two fixtures of one job run at the same time');
  await lp.click(`${LP} [data-start-item]`);
  await lp.waitForSelector(`${LP} [data-stop-item]:not([disabled])`);
  await lp.click(`${WS} [data-start-item]`);
  await lp.waitForSelector(`${WS} [data-stop-item]:not([disabled])`);
  await lp.waitForTimeout(2200);
  const clocks = await lp.$$eval('.fx-card.running .fx-clock', cs => cs.map(c => c.textContent));
  expect(clocks.length === 2 && clocks.every(c => c !== '00:00:00'), 'both clocks tick ' + clocks);
  await lp.screenshot({ path: `${SHOTS}/05-tablet-running.png`, fullPage: true });
  await lp.click(`${WS} [data-stop-item]`);
  await lp.waitForSelector('#stop-form');
  await lp.fill('#stop-form [name=qty]', '1');
  await lp.click('#stop-form button[type=submit]');
  await lp.waitForSelector(`${WS} [data-start-item]:not([disabled])`);
  expect(await lp.$(`${LP}.running`), 'other fixture keeps running');
  await lp.click(`${LP} [data-stop-item]`);
  await lp.waitForSelector('#stop-form');
  await lp.click('#stop-form [data-d="1"]');
  await lp.fill('#stop-form [name=notes]', 'first two');
  await lp.screenshot({ path: `${SHOTS}/06-tablet-stop.png` });
  await lp.click('#stop-form button[type=submit]');
  await lp.waitForSelector(`${LP} [data-start-item]:not([disabled])`);
  expect((await lp.textContent(`${LP} .fx-qty`)).includes('2/10'), 'qty saved');

  step('tablet: job notes and fixture comments');
  await lp.fill('#t-job-notes', 'Use the north entrance');
  await lp.click('[data-save-notes]');
  await lp.waitForFunction(() => document.querySelector('#t-job-notes')?.value === 'Use the north entrance' && document.body.textContent.includes('Saved by'));
  await lp.fill(`${WS} [data-comment]`, 'Two sconces have scratched trims');
  await lp.click(`${WS} [data-save-comment]`);
  await lp.waitForFunction(() => [...document.querySelectorAll('.fx-card')].some(c => c.textContent.includes('Wall Sconce') && c.textContent.includes('Saved by')));
  await lp.screenshot({ path: `${SHOTS}/05b-tablet-notes.png`, fullPage: true });

  step('tablet: pause, resume, reset with history');
  await lp.click(`${WS} [data-start-item]`);
  await lp.waitForSelector(`${WS} [data-pause-item]`);
  await lp.waitForTimeout(1200);
  await lp.click(`${WS} [data-pause-item]`);
  await lp.waitForSelector(`${WS}.paused`);
  const pzClock = await lp.textContent(`${WS} .fx-clock`);
  await lp.waitForTimeout(1500);
  expect(pzClock === await lp.textContent(`${WS} .fx-clock`) && pzClock !== '00:00:00', 'paused clock frozen at ' + pzClock);
  await lp.click(`${WS} [data-start-item]`); // RESUME
  await lp.waitForSelector(`${WS}.running`);
  await lp.waitForTimeout(1100);
  await lp.click(`${WS} [data-reset-item]`);
  await lp.click('.modal button:has-text("Reset")');
  await lp.waitForSelector(`${WS}:not(.running):not(.paused)`);
  expect((await lp.textContent(`${WS} .fx-clock`)) === '00:00:00', 'clock reset');
  await lp.click('.job-history summary');
  await lp.waitForSelector('.hist li.ev-reset');
  expect((await lp.textContent('.hist li.ev-reset')).includes('Maria Lopez'), 'reset logged with name');
  await lp.screenshot({ path: `${SHOTS}/05c-tablet-history.png`, fullPage: true });

  step('offline start/stop then sync');
  await lctx.setOffline(true);
  await lp.click(`${LP} [data-start-item]`);
  await lp.waitForSelector('#offline:not([hidden])');
  await lp.waitForSelector(`${LP} [data-stop-item]:not([disabled])`);
  await lp.waitForTimeout(1200);
  await lp.click(`${LP} [data-stop-item]`);
  await lp.waitForSelector('#stop-form');
  await lp.fill('#stop-form [name=qty]', '3');
  await lp.click('#stop-form button[type=submit]');
  const q = await lp.evaluate(() => JSON.parse(localStorage.getItem('wirecrew.queue')).length);
  expect(q === 2, 'two queued actions, got ' + q);
  await lctx.setOffline(false);
  await lp.evaluate(() => window.dispatchEvent(new Event('online')));
  await lp.waitForFunction(() => JSON.parse(localStorage.getItem('wirecrew.queue') || '[]').length === 0, null, { timeout: 10000 });
  await lp.waitForFunction(() => [...document.querySelectorAll('.fx-card')].some(c => c.textContent.includes('Linear Pendant') && c.querySelector('.fx-qty').textContent.includes('5/10')), null, { timeout: 10000 });

  step('leader changes own password');
  await lp.click('a[href="/account"]');
  await lp.fill('#acct [name=new_password]', 'maria-new-1');
  await lp.fill('#acct [name=repeat]', 'maria-new-1');
  await lp.fill('#acct [name=current_password]', creds['Maria Lopez'].password);
  await lp.click('#acct button[type=submit]');
  await lp.waitForSelector('.toast:not(.err)');
  await lp.waitForFunction(() => !document.body.textContent.includes('password your admin set'));

  step('worker tablet sees only own job');
  const wctx = await browser.newContext({ viewport: { width: 820, height: 1180 } });
  const wp = await wctx.newPage();
  watch(wp, 'worker');
  await wp.goto(BASE + '/');
  await wp.fill('[name=username]', creds['Sam Solo'].username);
  await wp.fill('[name=password]', creds['Sam Solo'].password);
  await wp.click('button[type=submit]');
  await wp.waitForSelector('[data-start-item]');
  const wj = await wp.$$eval('#t-job option', os => os.map(o => o.textContent));
  expect(wj.length === 1 && wj[0].includes('Solo Build'), 'worker sees own job only');
  await wp.screenshot({ path: `${SHOTS}/07-worker-tablet.png` });
  const tw = new (require('events'))();
  // crew worker without individual jobs
  const w2 = await wctx.newPage();
  await w2.goto(BASE + '/');
  await w2.click('#logout').catch(() => {});

  step('admin sees history, timers, rollups, TV');
  await page.reload();
  await page.waitForSelector('#mod-workers');
  const fxText = await page.textContent('#f-list');
  expect(/Linear Pendant[\s\S]*5 made/.test(fxText), 'history time per item shown');
  if (await page.$eval('#mod-timers', e => e.classList.contains('folded'))) await page.click('#mod-timers > .mod-head h2');
  await page.waitForSelector('#t-list table');
  if (await page.$eval('#mod-reports', e => e.classList.contains('folded'))) await page.click('#mod-reports > .mod-head h2');
  await page.waitForSelector('#r-body table');
  await page.screenshot({ path: `${SHOTS}/08-admin-full.png`, fullPage: true });
  await page.click('a[href="/tv"]');
  await page.waitForSelector('.gantt-row');
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SHOTS}/09-tv.png` });

  step('mobile layout smoke');
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mp = await mctx.newPage();
  watch(mp, 'mobile');
  await mp.goto(BASE + '/');
  await mp.fill('[name=username]', 'admin');
  await mp.fill('[name=password]', 'admin-pass-1');
  await mp.click('button[type=submit]');
  await mp.waitForSelector('#mod-workers');
  await mp.screenshot({ path: `${SHOTS}/10-mobile.png` });

  await browser.close();
  if (errors.length) { console.error('Browser errors:\n' + errors.join('\n')); process.exit(1); }
  console.log('UI E2E PASSED');
})().catch(async (e) => { console.error(e); if (errors.length) console.error(errors.join('\n')); process.exit(1); });
