// figures.mjs - regenerate the SVG figures in docs/ from a real benchmark run
//
//   node scripts/figures.mjs --bench build/bench.json --out docs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const bench = JSON.parse(readFileSync(arg('--bench', 'build/bench.json'), 'utf8'));
const OUT = arg('--out', 'docs');
mkdirSync(OUT, { recursive: true });

const C = {
  surface: '#ffffff', text: '#191919', text2: '#666666', grid: '#e6e6e6', axis: '#bdbdbd',
  s1: '#257de0', s2: '#f47230', box: '#f5f7fa', boxLine: '#9aa5b1', accent: '#257de0',
};
const FONT = 'font-family="Helvetica, Arial, sans-serif"';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

// Bar with only the data end rounded (4 px), anchored to the baseline.
function hbar(x, y, w, h, fill) {
  const r = Math.min(4, w / 2, h / 2);
  if (w <= 0) return '';
  return `<path d="M${x},${y} h${w - r} a${r},${r} 0 0 1 ${r},${r} v${h - 2 * r} a${r},${r} 0 0 1 -${r},${r} h-${w - r} z" fill="${fill}"/>`;
}

// ------------------------------------------------------ CPI grouped bars
function cpiChart() {
  const rows = [...bench.examples].sort((a, b) => b.bp.instret - a.bp.instret);
  const W = 760, left = 150, right = 70, top = 74, rowH = 42, barH = 14, gap = 2;
  const H = top + rows.length * rowH + 44;
  const max = 1.8, plotW = W - left - right;
  const x = (v) => left + (v / max) * plotW;
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" ${FONT}>`;
  s += `<rect width="${W}" height="${H}" fill="${C.surface}"/>`;
  s += `<text x="20" y="28" font-size="16" font-weight="700" fill="${C.text}">Cycles per instruction of the example programs</text>`;
  s += `<text x="20" y="48" font-size="12" fill="${C.text2}">Measured on the WebAssembly build. Lower is better; the ideal for this pipeline is 1.0.</text>`;
  // legend
  s += `<rect x="${left}" y="58" width="10" height="10" rx="2" fill="${C.s1}"/><text x="${left + 16}" y="67" font-size="12" fill="${C.text}">BTB + 2-bit predictor</text>`;
  s += `<rect x="${left + 170}" y="58" width="10" height="10" rx="2" fill="${C.s2}"/><text x="${left + 186}" y="67" font-size="12" fill="${C.text}">static not-taken</text>`;
  const plotBottom = top + rows.length * rowH;
  for (const t of [0, 0.5, 1, 1.5]) {
    s += `<line x1="${x(t)}" y1="${top}" x2="${x(t)}" y2="${plotBottom}" stroke="${t === 0 ? C.axis : C.grid}" stroke-width="1"/>`;
    s += `<text x="${x(t)}" y="${plotBottom + 16}" font-size="11" fill="${C.text2}" text-anchor="middle">${t.toFixed(1)}</text>`;
  }
  s += `<line x1="${x(1)}" y1="${top}" x2="${x(1)}" y2="${plotBottom}" stroke="${C.text2}" stroke-width="1" stroke-dasharray="3 3"/>`;
  s += `<text x="${(left + W - right) / 2}" y="${plotBottom + 34}" font-size="12" fill="${C.text2}" text-anchor="middle">CPI</text>`;
  rows.forEach((r, i) => {
    const y0 = top + i * rowH + (rowH - 2 * barH - gap) / 2;
    s += `<text x="${left - 10}" y="${y0 + barH + 4}" font-size="12" fill="${C.text}" text-anchor="end">${esc(r.name)}</text>`;
    s += hbar(left, y0, x(r.bp.cpi) - left, barH, C.s1);
    s += hbar(left, y0 + barH + gap, x(r.nobp.cpi) - left, barH, C.s2);
    s += `<text x="${x(r.bp.cpi) + 6}" y="${y0 + barH - 3}" font-size="11" fill="${C.text}">${r.bp.cpi.toFixed(2)}</text>`;
    s += `<text x="${x(r.nobp.cpi) + 6}" y="${y0 + 2 * barH + gap - 3}" font-size="11" fill="${C.text2}">${r.nobp.cpi.toFixed(2)}</text>`;
  });
  return s + '</svg>\n';
}

// ----------------------------------------------------- simulation speed
function speedChart() {
  const rows = bench.speed;
  const W = 760, left = 220, right = 90, top = 62, rowH = 34, barH = 18;
  const H = top + rows.length * rowH + 40;
  const max = Math.ceil(Math.max(...rows.map((r) => r.rate)) / 1e6) * 1e6;
  const plotW = W - left - right;
  const x = (v) => left + (v / max) * plotW;
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" ${FONT}>`;
  s += `<rect width="${W}" height="${H}" fill="${C.surface}"/>`;
  s += `<text x="20" y="28" font-size="16" font-weight="700" fill="${C.text}">Simulation speed of the Verilated CPU</text>`;
  s += `<text x="20" y="48" font-size="12" fill="${C.text2}">Million clock cycles per second on bench_crc.s (${(rows[0].cycles / 1e6).toFixed(1)} M cycles), best of 3 runs. Higher is better.</text>`;
  const plotBottom = top + rows.length * rowH;
  for (let t = 0; t <= max; t += 1e6) {
    s += `<line x1="${x(t)}" y1="${top}" x2="${x(t)}" y2="${plotBottom}" stroke="${t === 0 ? C.axis : C.grid}"/>`;
    s += `<text x="${x(t)}" y="${plotBottom + 16}" font-size="11" fill="${C.text2}" text-anchor="middle">${t / 1e6}</text>`;
  }
  rows.forEach((r, i) => {
    const y0 = top + i * rowH + (rowH - barH) / 2;
    s += `<text x="${left - 10}" y="${y0 + barH - 5}" font-size="12" fill="${C.text}" text-anchor="end">${esc(r.name)}</text>`;
    s += hbar(left, y0, x(r.rate) - left, barH, C.s1);
    s += `<text x="${x(r.rate) + 6}" y="${y0 + barH - 5}" font-size="12" fill="${C.text}">${(r.rate / 1e6).toFixed(2)} M</text>`;
  });
  return s + '</svg>\n';
}

// ---------------------------------------------------- architecture figure
function architecture() {
  const W = 980, H = 560;
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" ${FONT}>`;
  s += `<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${C.text2}"/></marker></defs>`;
  s += `<rect width="${W}" height="${H}" fill="${C.surface}"/>`;
  const box = (x, y, w, h, title, sub = '', hl = false) => {
    let b = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${hl ? '#eaf3fd' : C.box}" stroke="${hl ? C.accent : C.boxLine}" stroke-width="${hl ? 1.6 : 1}"/>`;
    b += `<text x="${x + w / 2}" y="${y + (sub ? h / 2 - 3 : h / 2 + 5)}" font-size="13" font-weight="700" fill="${C.text}" text-anchor="middle">${esc(title)}</text>`;
    if (sub) sub.split('|').forEach((l, k) => { b += `<text x="${x + w / 2}" y="${y + h / 2 + 14 + k * 14}" font-size="11" fill="${C.text2}" text-anchor="middle">${esc(l)}</text>`; });
    return b;
  };
  const arrow = (x1, y1, x2, y2, label = '', dy = -6) => {
    let a = `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${C.text2}" stroke-width="1.4" marker-end="url(#ah)"/>`;
    if (label) a += `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 + dy}" font-size="10.5" fill="${C.text2}" text-anchor="middle">${esc(label)}</text>`;
    return a;
  };
  const group = (x, y, w, h, title) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="none" stroke="${C.grid}" stroke-width="1.5"/>` +
    `<text x="${x + 14}" y="${y + 22}" font-size="12" font-weight="700" fill="${C.text2}">${esc(title)}</text>`;

  s += `<text x="20" y="30" font-size="17" font-weight="700" fill="${C.text}">rv32i-web-sim architecture</text>`;

  // build flow
  s += group(20, 46, 940, 128, 'BUILD (make wasm)');
  s += box(40, 82, 150, 70, 'Verilog RTL', 'rtl/*.v|5-stage RV32I core');
  s += box(240, 82, 150, 70, 'Verilator', '--cc --public-flat-rw|2 models: BP on / off');
  s += box(440, 82, 160, 70, 'C++ model + API', 'sim/cpu_sim.cpp|per-cycle state, queues');
  s += box(650, 82, 130, 70, 'Emscripten', 'em++ -O2');
  s += box(820, 82, 120, 70, 'cpu.wasm', `${Math.round(bench.wasm.bytes / 1024)} KiB, ${Math.round(bench.wasm.gzip / 1024)} KiB gzip`, true);
  s += arrow(190, 117, 238, 117) + arrow(390, 117, 438, 117) + arrow(600, 117, 648, 117) + arrow(780, 117, 818, 117);

  // browser
  s += group(20, 194, 940, 346, 'BROWSER (web/)');
  s += box(40, 236, 160, 64, 'Editor', 'assembly source,|breakpoints, share link');
  s += box(250, 236, 170, 64, 'Assembler', 'assembler.js|GNU as compatible');
  s += box(480, 236, 210, 64, 'WebAssembly CPU', 'Verilated RTL, one call per|clock edge or run of cycles', true);
  s += box(750, 236, 190, 64, 'Pipeline view', 'stages, hazards, forwarding|disasm.js');
  s += arrow(200, 268, 248, 268) + arrow(420, 268, 478, 268, 'image');
  s += arrow(690, 268, 748, 268, 'state');

  s += box(750, 326, 190, 64, 'Pipeline diagram', 'tracker.js follows each|instruction cycle by cycle');
  s += box(750, 416, 190, 92, 'Registers and memory', 'console, performance|counters (CPI, stalls,|mispredicts)');
  s += `<line x1="720" y1="268" x2="720" y2="462" stroke="${C.text2}" stroke-width="1.4"/>`;
  s += arrow(720, 358, 748, 358) + arrow(720, 462, 748, 462);

  s += box(480, 356, 210, 64, 'Lock-step checker', 'lockstep.js: compares every|retired instruction', true);
  s += box(480, 452, 210, 64, 'Reference ISS', 'iss.js, written from the|ISA spec, independent of RTL');
  s += arrow(585, 300, 585, 354, 'retirements', 0) ;
  s += arrow(585, 452, 585, 422, 'expected', 0);
  s += box(40, 356, 380, 160, '', '');
  s += `<text x="56" y="382" font-size="12" font-weight="700" fill="${C.text}">Checked in CI (Node + GNU toolchain + Icarus)</text>`;
  const lines = [
    'assembler vs GNU as, byte for byte',
    'disassembler vs GNU objdump on random words',
    'CPU vs ISS: examples, riscv-tests, random programs',
    'native vs WebAssembly: identical traces',
    'Verilator vs Icarus testbench: cycle exact',
    'bug injection in RTL, assembler, disassembler, ISS',
    'headless-browser end-to-end test of the page',
  ];
  lines.forEach((l, k) => { s += `<text x="64" y="${404 + k * 16}" font-size="11.5" fill="${C.text2}">- ${esc(l)}</text>`; });
  return s + '</svg>\n';
}

writeFileSync(join(OUT, 'cpi.svg'), cpiChart());
writeFileSync(join(OUT, 'speed.svg'), speedChart());
writeFileSync(join(OUT, 'architecture.svg'), architecture());
console.log(`wrote ${OUT}/cpi.svg, ${OUT}/speed.svg, ${OUT}/architecture.svg`);
