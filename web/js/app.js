// ---------------------------------------------------------------------------
// app.js - user interface: editor, controls, pipeline view, diagram, panels
// ---------------------------------------------------------------------------
import { Cpu, S, STATUS, STATUS_NAME } from './cpu.js';
import { assemble, toWords, ABI_NAMES } from './assembler.js';
import { disasm } from './disasm.js';
import { LockstepChecker } from './lockstep.js';
import { generateProgram } from './progen.js';
import { PipelineTracker } from './tracker.js';

const EXAMPLES = [
  ['pipeline_demo', 'Pipeline demo (forwarding, stall, mispredict)'],
  ['hello', 'Hello, world'],
  ['fibonacci', 'Fibonacci (recursion and stack)'],
  ['bubble_sort', 'Bubble sort with self-check'],
  ['sieve', 'Sieve of Eratosthenes'],
  ['crc32', 'CRC-32'],
  ['branch_predictor', 'Branch predictor experiment'],
];
const LS_KEY = 'rv32i-web-sim.source';
const $ = (id) => document.getElementById(id);
const hex8 = (v) => (v >>> 0).toString(16).padStart(8, '0');

const ui = {
  source: $('source'), gutter: $('gutter'), errors: $('errors'), status: $('status'),
  stages: $('stages'), events: $('events'), diagram: $('diagram'), stats: $('stats'),
  verify: $('verify'), console: $('console'), regs: $('regs'), memory: $('memory'),
  memAddr: $('mem-addr'), memJump: $('mem-jump'), example: $('example'), speed: $('speed'),
  predictor: $('predictor'), regDec: $('reg-dec'), cycleLabel: $('cycle-label'),
  btnRun: $('btn-run'), btnStep: $('btn-step'), btnStep10: $('btn-step10'), btnReset: $('btn-reset'),
};

const app = {
  cpu: null,
  prog: null,                // assembler result
  words: null,
  addrOfLine: new Map(),
  breakpoints: new Set(),    // source line numbers
  checker: null,
  tracker: new PipelineTracker(),
  state: null,
  prevRegs: new Uint32Array(32),
  hotWords: new Set(),
  running: false,
  status: STATUS.RUNNING,
  dirty: false,
  consoleText: '',
  speedSample: { t: 0, c: 0, rate: 0 },
  gutterLines: [],
  memFollow: true,
};

// ============================================================== editor
function renderGutter() {
  const n = ui.source.value.split('\n').length;
  if (app.gutterLines.length !== n) {
    ui.gutter.textContent = '';
    app.gutterLines = [];
    const frag = document.createDocumentFragment();
    for (let i = 1; i <= n; i++) {
      const d = document.createElement('div');
      d.dataset.line = i;
      d.textContent = i;
      frag.appendChild(d);
      app.gutterLines.push(d);
    }
    ui.gutter.appendChild(frag);
  }
  const errLines = new Set((app.prog?.errors ?? []).map((e) => e.line));
  app.gutterLines.forEach((d, i) => {
    d.classList.toggle('bp', app.breakpoints.has(i + 1));
    d.classList.toggle('err', errLines.has(i + 1));
  });
  ui.gutter.scrollTop = ui.source.scrollTop;
}

function renderLineTags() {
  for (const d of app.gutterLines) { const t = d.querySelector('.tag'); if (t) t.remove(); }
  if (!app.state || !app.prog) return;
  const s = app.state;
  const stagePcs = [
    ['EX', s[S.EX_VALID], s[S.EX_PC]], ['MEM', s[S.MEM_VALID], s[S.MEM_PC]], ['ID', s[S.ID_VALID], s[S.ID_PC]],
    ['WB', s[S.WB_VALID], s[S.WB_PC]], ['IF', 1, s[S.IF_PC]],
  ];
  const used = new Set();
  for (const [name, valid, pc] of stagePcs) {
    if (!valid) continue;
    const line = app.prog.lineOfAddr.get(pc);
    if (!line || used.has(line)) continue;
    used.add(line);
    const t = document.createElement('span');
    t.className = 'tag ' + name;
    t.textContent = name;
    app.gutterLines[line - 1]?.appendChild(t);
  }
}

function scrollToLine(line) {
  if (!line) return;
  const top = (line - 1) * 20;
  const ta = ui.source;
  if (top < ta.scrollTop + 20 || top > ta.scrollTop + ta.clientHeight - 60) ta.scrollTop = Math.max(0, top - ta.clientHeight / 3);
  ui.gutter.scrollTop = ta.scrollTop;
}

function renderErrors() {
  ui.errors.textContent = '';
  for (const e of app.prog?.errors ?? []) {
    const li = document.createElement('li');
    li.textContent = `line ${e.line}: ${e.message}`;
    li.onclick = () => selectLine(e.line);
    ui.errors.appendChild(li);
  }
}

function selectLine(line) {
  const lines = ui.source.value.split('\n');
  let pos = 0;
  for (let i = 0; i < line - 1; i++) pos += lines[i].length + 1;
  ui.source.focus();
  ui.source.setSelectionRange(pos, pos + (lines[line - 1]?.length ?? 0));
  scrollToLine(line);
}

// ========================================================== simulation
function setStatus(text, cls) {
  ui.status.textContent = text;
  ui.status.className = 'status ' + cls;
}

function assembleAndLoad() {
  stop();
  const src = ui.source.value;
  localStorage.setItem(LS_KEY, src);
  app.prog = assemble(src);
  renderErrors();
  renderGutter();
  if (!app.prog.ok) {
    app.words = null;
    setStatus(`${app.prog.errors.length} assembler error${app.prog.errors.length > 1 ? 's' : ''}`, 'error');
    enableControls(false);
    return;
  }
  app.words = toWords(app.prog.bytes);
  app.addrOfLine = new Map();
  for (const [addr, line] of app.prog.lineOfAddr) if (!app.addrOfLine.has(line)) app.addrOfLine.set(line, addr);
  app.dirty = false;
  fillMemJump();
  resetCpu();
}

function resetCpu() {
  if (!app.words) return;
  stop();
  app.cpu.load(app.words, { predictor: ui.predictor.checked });
  applyBreakpoints();
  app.checker = new LockstepChecker(app.words);
  app.consoleText = '';
  ui.console.textContent = '';
  app.status = STATUS.RUNNING;
  app.state = app.cpu.state();
  app.prevRegs = app.state.slice(S.REGS, S.REGS + 32);
  app.hotWords.clear();
  app.tracker.reset(app.state);
  app.speedSample = { t: performance.now(), c: 0, rate: 0 };
  enableControls(true);
  setStatus(`loaded ${app.prog.loadSize} bytes, ready`, 'idle');
  render(true);
}

function applyBreakpoints() {
  const pcs = [];
  for (const line of app.breakpoints) if (app.addrOfLine.has(line)) pcs.push(app.addrOfLine.get(line));
  app.cpu?.setBreakpoints(pcs);
}

// Advance n cycles. Small steps are taken one cycle at a time so the
// pipeline diagram sees every cycle; large ones run in chunks inside the
// WebAssembly module and only the last cycles are traced.
function advance(n) {
  if (!app.words || app.status === STATUS.PASS || app.status === STATUS.FAIL || app.status === STATUS.ILLEGAL) return;
  if (app.checker.divergence) return;
  app.prevRegs = app.state.slice(S.REGS, S.REGS + 32);
  app.hotWords.clear();
  const TRACE = 24;
  let st = STATUS.RUNNING;
  if (n > TRACE) {
    st = app.cpu.step(n - TRACE);
    consume();
    app.state = app.cpu.state();
    app.tracker.resync(app.state);
  }
  for (let i = 0; i < Math.min(n, TRACE) && st === STATUS.RUNNING; i++) {
    const prev = app.state;
    st = app.cpu.step(1);
    app.state = app.cpu.state();
    // the exit store takes two edges in one step, so the diagram stops there
    if (st === STATUS.RUNNING || st === STATUS.BREAK) app.tracker.advance(prev, app.state);
    consume();
  }
  app.status = st;
  if (st !== STATUS.RUNNING) finish(st);
}

// Drain retirements (check against ISS) and console bytes.
function consume() {
  const ret = app.cpu.drainRetired();
  for (const r of ret) if (r.wstrb) app.hotWords.add(r.maddr >>> 2);
  if (!app.checker.check(ret)) { stop(); }
  const out = app.cpu.drainConsole();
  if (out) { app.consoleText += out; if (app.consoleText.length > 20000) app.consoleText = app.consoleText.slice(-20000); }
}

function finish(st) {
  stop();
  if (st === STATUS.BREAK) setStatus(`breakpoint at ${hex8(app.state[S.WB_PC])}`, 'break');
}

function runFrame() {
  if (!app.running) return;
  const speed = +ui.speed.value;
  if (speed > 0) advance(speed);
  else {
    const t0 = performance.now();
    do { advance(50000); } while (app.running && app.status === STATUS.RUNNING && performance.now() - t0 < 14);
  }
  render(false);
  if (app.running) requestAnimationFrame(runFrame);
}

function start() {
  if (!app.words || app.running) return;
  if (app.status !== STATUS.RUNNING && app.status !== STATUS.BREAK) return;
  app.running = true;
  app.status = STATUS.RUNNING;
  app.speedSample = { t: performance.now(), c: app.state[S.CYCLE], rate: app.speedSample.rate };
  ui.btnRun.textContent = 'Pause';
  setStatus('running', 'running');
  requestAnimationFrame(runFrame);
}

function stop() {
  app.running = false;
  ui.btnRun.textContent = 'Run';
}

function enableControls(on) {
  for (const b of [ui.btnRun, ui.btnStep, ui.btnStep10, ui.btnReset]) b.disabled = !on;
}

// ============================================================ rendering
function render(scroll) {
  const s = app.state;
  if (!s) return;
  renderStages(s);
  renderDiagram();
  renderStats(s);
  renderRegs(s);
  renderMemory();
  renderLineTags();
  ui.console.textContent = app.consoleText;
  ui.console.scrollTop = ui.console.scrollHeight;
  ui.cycleLabel.textContent = `cycle ${s[S.CYCLE]}`;
  if (scroll && s[S.EX_VALID]) scrollToLine(app.prog.lineOfAddr.get(s[S.EX_PC]));
  renderStatus(s);
}

function renderStatus(s) {
  if (app.checker?.divergence) return setStatus('divergence from reference model', 'fail');
  if (app.dirty) return setStatus('source edited: assemble to reload', 'idle');
  switch (app.status) {
    case STATUS.PASS: return setStatus(`PASS after ${s[S.CYCLE]} cycles`, 'pass');
    case STATUS.FAIL: return setStatus(`FAIL, test ${s[S.EXIT_CODE] >>> 1}`, 'fail');
    case STATUS.ILLEGAL: return setStatus('illegal instruction retired', 'fail');
    case STATUS.BREAK: return setStatus(`breakpoint at ${hex8(s[S.WB_PC])}`, 'break');
    default:
      if (app.running) return setStatus('running', 'running');
      if (s[S.CYCLE] === 0) return setStatus(`loaded ${app.prog.loadSize} bytes, ready`, 'idle');
      return setStatus(`paused at cycle ${s[S.CYCLE]}`, 'idle');
  }
}

function insText(valid, pc, instr) {
  if (!valid) return null;
  return disasm(instr, pc) ?? `.word 0x${hex8(instr)}`;
}

const FWD = ['', 'EX/MEM', 'MEM/WB'];

function renderStages(s) {
  const stall = s[S.STALL], flush = s[S.FLUSH];
  const cells = [
    { n: 'IF', v: 1, pc: s[S.IF_PC], ins: s[S.IF_INSTR] },
    { n: 'ID', v: s[S.ID_VALID], pc: s[S.ID_PC], ins: s[S.ID_INSTR] },
    { n: 'EX', v: s[S.EX_VALID], pc: s[S.EX_PC], ins: s[S.EX_INSTR] },
    { n: 'MEM', v: s[S.MEM_VALID], pc: s[S.MEM_PC], ins: s[S.MEM_INSTR] },
    { n: 'WB', v: s[S.WB_VALID], pc: s[S.WB_PC], ins: s[S.WB_INSTR] },
  ];
  const notes = { IF: [], ID: [], EX: [], MEM: [], WB: [] };
  const cls = { IF: '', ID: '', EX: '', MEM: '', WB: '' };
  if (s[S.IF_PRED_TAKEN]) notes.IF.push(['info', `predict taken, next ${hex8(s[S.IF_PRED_NEXT])}`]);
  if (stall) {
    notes.IF.push(['warn', 'held (stall)']); notes.ID.push(['warn', 'waits for load in EX']);
    cls.IF = cls.ID = 'stalled';
  }
  if (flush) {
    notes.IF.push(['bad', 'squashed']); notes.ID.push(['bad', 'squashed']);
    notes.EX.push(['bad', `mispredict, redirect to ${hex8(s[S.EX_NEXT])}`]);
    cls.IF = cls.ID = 'flushed';
  }
  if (s[S.EX_VALID]) {
    if (s[S.FWD_A]) notes.EX.push(['ok', `rs1 forwarded from ${FWD[s[S.FWD_A]]}`]);
    if (s[S.FWD_B]) notes.EX.push(['ok', `rs2 forwarded from ${FWD[s[S.FWD_B]]}`]);
  }
  if (s[S.RET_VALID]) {
    if (s[S.RET_RD]) notes.WB.push(['ok', `${ABI_NAMES[s[S.RET_RD]]} = 0x${hex8(s[S.RET_WDATA])}`]);
    if (s[S.RET_WSTRB]) notes.WB.push(['info', `store [${hex8(s[S.RET_MADDR])}]`]);
  }
  ui.stages.innerHTML = cells.map((c) => {
    const t = insText(c.v, c.pc, c.ins);
    const body = t === null ? '<div class="ins">bubble</div>' : `<div class="pc">${hex8(c.pc)}</div><div class="ins">${escapeHtml(t)}</div>`;
    const ns = notes[c.n].map(([k, m]) => `<div class="note ${k}">${escapeHtml(m)}</div>`).join('');
    return `<div class="stage ${c.n} ${t === null ? 'bubble' : ''} ${cls[c.n]}"><div class="name">${c.n}</div>${body}${ns}</div>`;
  }).join('');
  const ev = [];
  if (stall) ev.push('load-use hazard: one bubble inserted into EX');
  if (flush) ev.push('branch/jump mispredicted in EX: IF and ID flushed, 2-cycle penalty');
  if (s[S.EX_VALID] && (s[S.FWD_A] || s[S.FWD_B])) ev.push('operand forwarding active');
  ui.events.innerHTML = ev.map((e) => `<span>${e}</span>`).join('');
}

function renderDiagram() {
  const { rows, cycles } = app.tracker.window(16, 12);
  if (!cycles.length) { ui.diagram.textContent = ''; return; }
  const now = cycles[cycles.length - 1];
  let h = '<table><thead><tr><th>instruction</th>' + cycles.map((c) => `<th${c === now ? ' class="now"' : ''}>${c}</th>`).join('') + '</tr></thead><tbody>';
  for (const r of rows) {
    const label = escapeHtml(`${hex8(r.pc).slice(4)} ${disasm(r.instr, r.pc) ?? '?'}`);
    h += `<tr class="${r.squashed ? 'squashed' : ''}"><td class="ins" title="${label}">${label}</td>`;
    for (const c of cycles) {
      const v = r.cells.get(c) ?? '';
      h += `<td class="${v ? 'c-' + v : ''}${c === now ? ' now' : ''}">${v}</td>`;
    }
    h += '</tr>';
  }
  ui.diagram.innerHTML = h + '</tbody></table>';
}

function renderStats(s) {
  const cyc = s[S.CYCLE], ins = s[S.INSTRET], br = s[S.BRANCHES], mp = s[S.MISPREDICTS];
  const now = performance.now();
  if (app.running && now - app.speedSample.t > 500) {
    app.speedSample.rate = (cyc - app.speedSample.c) / ((now - app.speedSample.t) / 1000);
    app.speedSample.t = now; app.speedSample.c = cyc;
  }
  const rows = [
    ['Cycles', cyc.toLocaleString()],
    ['Instructions retired', ins.toLocaleString()],
    ['CPI', ins ? (cyc / ins).toFixed(3) : '-'],
    ['Load-use stalls', s[S.LOAD_STALLS].toLocaleString()],
    ['Branches and jumps', br.toLocaleString()],
    ['Mispredicts', mp.toLocaleString()],
    ['Prediction accuracy', br ? ((1 - mp / br) * 100).toFixed(1) + ' %' : '-'],
    ['Simulation speed', app.speedSample.rate ? `${formatRate(app.speedSample.rate)} cycles/s` : '-'],
  ];
  ui.stats.innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  const chk = app.checker;
  if (!chk) return;
  if (chk.divergence) {
    const d = chk.divergence;
    const f = (r) => r ? `pc=${hex8(r.pc)} ins=${hex8(r.instr)} rd=${r.rd} val=${hex8(r.wdata)} st=${hex8(r.maddr)}/${hex8(r.mwdata)}/${r.wstrb}` : '-';
    ui.verify.className = 'verify bad';
    ui.verify.textContent = `Divergence after ${d.index} matching instructions: ${d.message}\nCPU: ${f(d.dut)}\nISS: ${f(d.ref)}`;
  } else {
    ui.verify.className = 'verify ok';
    ui.verify.textContent = `Lock-step check: ${chk.checked.toLocaleString()} retired instructions match the reference ISS`;
  }
}

function formatRate(r) {
  if (r > 1e6) return (r / 1e6).toFixed(2) + ' M';
  if (r > 1e3) return (r / 1e3).toFixed(1) + ' k';
  return r.toFixed(0);
}

function renderRegs(s) {
  const dec = ui.regDec.checked;
  let h = '';
  for (let i = 0; i < 32; i++) {
    const v = s[S.REGS + i];
    const changed = v !== app.prevRegs[i];
    const val = dec ? String(v | 0) : hex8(v);
    h += `<div class="reg${changed ? ' changed' : ''}"><span class="rn">x${i} ${ABI_NAMES[i]}</span><span>${val}</span></div>`;
  }
  ui.regs.innerHTML = h;
}

function parseAddr(t) {
  const v = Number(t.trim());
  return Number.isFinite(v) ? (v >>> 0) & 0xFFF0 : 0;
}

function renderMemory() {
  if (!app.cpu || !app.words) return;
  const mem = app.cpu.memory();
  const base = parseAddr(ui.memAddr.value);
  const pcw = app.state[S.IF_PC] >>> 2;
  let h = '';
  for (let row = 0; row < 16; row++) {
    const a = (base + row * 16) & 0xFFFF;
    let line = `<span class="addr">${hex8(a)}</span> `;
    let ascii = '';
    for (let k = 0; k < 4; k++) {
      const wi = ((a >>> 2) + k) & (mem.length - 1);
      const w = mem[wi];
      const c = app.hotWords.has(wi) ? 'hot' : (wi === pcw ? 'pcw' : '');
      line += ` <span class="${c}">${hex8(w)}</span>`;
      for (let b = 0; b < 4; b++) { const ch = (w >>> (8 * b)) & 0xFF; ascii += ch >= 32 && ch < 127 ? String.fromCharCode(ch) : '.'; }
    }
    h += line + '  ' + escapeHtml(ascii) + '\n';
  }
  ui.memory.innerHTML = h;
}

function fillMemJump() {
  const secs = app.prog.sections;
  const opts = [['code', 0], ['rodata', secs.rodata.base], ['data', secs.data.base], ['bss', secs.bss.base], ['stack top', 0xFF00]];
  ui.memJump.innerHTML = '<option value="">jump to...</option>' + opts.map(([n, a]) => `<option value="${a}">${n} (0x${a.toString(16)})</option>`).join('');
  const d = secs.data.size ? secs.data.base : secs.rodata.size ? secs.rodata.base : 0;
  ui.memAddr.value = '0x' + (d & 0xFFF0).toString(16);
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// ============================================================== loading
async function loadExample(name) {
  const res = await fetch(`examples/${name}.s`);
  ui.source.value = await res.text();
  app.breakpoints.clear();
  assembleAndLoad();
}

function encodeShare(src) {
  const bytes = new TextEncoder().encode(src);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeShare(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

// ================================================================ wiring
function wire() {
  ui.example.innerHTML = EXAMPLES.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  ui.example.onchange = () => loadExample(ui.example.value);
  $('btn-random').onclick = () => {
    const seed = (Math.random() * 1e9) | 0;
    ui.source.value = generateProgram(seed, { length: 120 });
    app.breakpoints.clear();
    assembleAndLoad();
  };
  $('btn-assemble').onclick = assembleAndLoad;
  ui.btnReset.onclick = resetCpu;
  ui.btnStep.onclick = () => { stop(); advance(1); render(true); };
  ui.btnStep10.onclick = () => { stop(); advance(10); render(true); };
  ui.btnRun.onclick = () => (app.running ? (stop(), render(true)) : start());
  ui.predictor.onchange = resetCpu;
  ui.regDec.onchange = () => app.state && renderRegs(app.state);
  ui.memAddr.onchange = renderMemory;
  ui.memJump.onchange = () => { if (ui.memJump.value !== '') { ui.memAddr.value = '0x' + (+ui.memJump.value).toString(16); renderMemory(); } ui.memJump.value = ''; };
  $('btn-clear').onclick = () => { app.consoleText = ''; ui.console.textContent = ''; };
  $('btn-share').onclick = async () => {
    const url = location.origin + location.pathname + '#code=' + encodeShare(ui.source.value);
    history.replaceState(null, '', url);
    try { await navigator.clipboard.writeText(url); setStatus('link copied to clipboard', 'idle'); } catch { setStatus('link is in the address bar', 'idle'); }
  };
  ui.source.addEventListener('input', () => {
    app.dirty = true;
    localStorage.setItem(LS_KEY, ui.source.value);
    renderGutter();
    if (app.state) renderStatus(app.state);
  });
  ui.source.addEventListener('scroll', () => { ui.gutter.scrollTop = ui.source.scrollTop; });
  ui.source.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const { selectionStart: a, selectionEnd: b, value } = ui.source;
      ui.source.value = value.slice(0, a) + '    ' + value.slice(b);
      ui.source.selectionStart = ui.source.selectionEnd = a + 4;
      ui.source.dispatchEvent(new Event('input'));
    }
  });
  ui.gutter.addEventListener('click', (e) => {
    const line = +e.target.closest('div[data-line]')?.dataset.line;
    if (!line) return;
    if (app.breakpoints.has(line)) app.breakpoints.delete(line); else app.breakpoints.add(line);
    applyBreakpoints();
    renderGutter();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); assembleAndLoad(); return; }
    if (e.target === ui.source || e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === ' ') { e.preventDefault(); ui.btnRun.click(); }
    else if (e.key === 's' || e.key === 'ArrowRight') { e.preventDefault(); ui.btnStep.click(); }
    else if (e.key === 'r') { e.preventDefault(); ui.btnReset.click(); }
  });
}

async function main() {
  wire();
  enableControls(false);
  try {
    app.cpu = await Cpu.create();
  } catch (err) {
    setStatus('could not load the WebAssembly CPU', 'error');
    console.error(err);
    return;
  }
  const m = /#code=([\w-]+)/.exec(location.hash);
  const saved = localStorage.getItem(LS_KEY);
  if (m) { ui.source.value = decodeShare(m[1]); assembleAndLoad(); }
  else if (saved) { ui.source.value = saved; assembleAndLoad(); }
  else { ui.example.value = 'pipeline_demo'; await loadExample('pipeline_demo'); }
  window.__sim = app;                  // handle for the end-to-end test
}

main();
