// e2e.mjs - drives the real page in headless Chrome
//
// Serves web/ on a local port, loads the page, and checks the things a
// visitor does: step the pipeline demo cycle by cycle, run examples to PASS,
// see console output, set a breakpoint, see an assembler error, use a share
// link. Optionally saves a screenshot (--screenshot docs/screenshot.png).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { chromium } from 'playwright';
import { Report } from './lib/report.mjs';
import { ROOT } from './lib/run.mjs';

const WEB = join(ROOT, 'web');
const shotIdx = process.argv.indexOf('--screenshot');
const SHOT = shotIdx >= 0 ? process.argv[shotIdx + 1] : null;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.s': 'text/plain' };

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = join(WEB, path === '/' ? 'index.html' : path);
  if (!file.startsWith(WEB)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

const rep = new Report('end-to-end (headless browser)');
let browser;
try {
  browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
} catch {
  browser = await chromium.launch({ channel: 'chrome' });
}
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

const status = () => page.textContent('#status');
const waitStatus = (re, timeout = 20000) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('#status').textContent), re.source, { timeout });

try {
  await page.goto(url);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await waitStatus(/ready/);
  rep.ok(true, 'page loads the WebAssembly CPU and the default example');

  // ---- step the pipeline demo
  for (let i = 0; i < 9; i++) await page.click('#btn-step');
  const stages = await page.$$eval('#stages .stage', (els) => els.map((e) => e.textContent));
  rep.ok(stages.length === 5, 'five pipeline stages are shown');
  const cyc = await page.textContent('#cycle-label');
  rep.ok(cyc.trim() === 'cycle 9', 'nine steps advance nine cycles', cyc);
  const sawStall = await page.evaluate(() => /load-use|waits for load/.test(document.body.textContent));
  rep.ok(sawStall, 'load-use stall is reported around cycle 8-9');
  const rows = await page.$$eval('#diagram tbody tr', (r) => r.length);
  rep.ok(rows >= 5, 'pipeline diagram has rows', String(rows));
  // cycle 13: a mispredicted loop branch in EX flushes IF and ID
  for (let i = 0; i < 4; i++) await page.click('#btn-step');
  const flushText = await page.textContent('#stages');
  rep.ok(/mispredict, redirect to/.test(flushText) && /squashed/.test(flushText), 'branch mispredict and flush shown at cycle 13');
  if (SHOT) await page.screenshot({ path: SHOT, fullPage: false });

  // ---- run to PASS
  await page.click('#btn-run');
  await waitStatus(/PASS/);
  rep.ok(true, 'pipeline demo runs to PASS');
  const verify = await page.textContent('#verify');
  rep.ok(/match the reference ISS/.test(verify), 'lock-step indicator is green', verify);

  // ---- every example runs to PASS at maximum speed
  await page.selectOption('#speed', '0');
  for (const ex of ['hello', 'fibonacci', 'bubble_sort', 'sieve', 'crc32', 'branch_predictor']) {
    await page.selectOption('#example', ex);
    await waitStatus(/ready/);
    await page.click('#btn-run');
    await waitStatus(/PASS|FAIL|divergence|illegal/, 60000);
    const st = await status();
    rep.ok(/PASS/.test(st), `${ex} runs to PASS in the browser`, st);
  }
  const con = await page.textContent('#console');
  rep.ok(/mispredicts = \d+, cycles = \d+/.test(con), 'branch_predictor prints its measurements', con.slice(0, 120));

  // ---- fibonacci output
  await page.selectOption('#example', 'fibonacci');
  await waitStatus(/ready/);
  await page.click('#btn-run');
  await waitStatus(/PASS/, 60000);
  rep.ok((await page.textContent('#console')).includes('2584 4181'), 'fibonacci prints the sequence');

  // ---- breakpoint: click the gutter of the 'loop:' body line in hello.s
  await page.selectOption('#example', 'hello');
  await waitStatus(/ready/);
  const line = await page.evaluate(() => document.querySelector('#source').value.split('\n').findIndex((l) => /sb\s+t1, 0\(t0\)/.test(l)) + 1);
  await page.click(`#gutter div[data-line="${line}"]`);
  await page.selectOption('#speed', '100');
  await page.click('#btn-run');
  await waitStatus(/breakpoint/);
  rep.ok(true, 'breakpoint stops the run');
  await page.click('#btn-run');
  await waitStatus(/breakpoint/);
  const printed = await page.textContent('#console');
  rep.ok(printed === 'He', 'resuming stops at the next hit with two characters printed', JSON.stringify(printed));

  // ---- assembler error is reported with its line
  await page.fill('#source', '    .text\n_start:\n    addi a0, a0, 5000\n');
  await page.click('#btn-assemble');
  const err = await page.textContent('#errors');
  rep.ok(/line 3: immediate 5000 out of range/.test(err), 'assembler error shown with line number', err);

  // ---- share link round trip
  const prog = '    .text\n_start:\n    li t0, 0x10000004\n    li t1, 1\n    sw t1, 0(t0)\n1:  j 1b\n';
  await page.fill('#source', prog);
  await page.click('#btn-share');
  const shared = page.url();
  const p2 = await browser.newPage();
  await p2.goto(shared);
  await p2.waitForFunction(() => /ready/.test(document.querySelector('#status').textContent));
  rep.ok((await p2.inputValue('#source')) === prog, 'share link restores the program');
  await p2.close();

  // ---- random program button
  await page.click('#btn-random');
  await waitStatus(/ready/);
  await page.selectOption('#speed', '0');
  await page.click('#btn-run');
  await waitStatus(/PASS|divergence/, 60000);
  rep.ok(/PASS/.test(await status()), 'random program passes with the lock-step check');

  rep.ok(errors.length === 0, 'no JavaScript errors in the console', errors.join(' | '));
} catch (e) {
  rep.ok(false, 'end-to-end run', e.message.split('\n')[0]);
} finally {
  await browser.close();
  server.close();
}
rep.finish();
