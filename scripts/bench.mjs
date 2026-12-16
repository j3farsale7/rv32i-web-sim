// bench.mjs - measured results for the README
//
//  * CPI, stalls and mispredicts of every example, predictor on and off
//  * simulation speed of the native build, the WebAssembly build, and the
//    WebAssembly build with the lock-step ISS check enabled
//  * size of the WebAssembly module
//
//   node scripts/bench.mjs --out build/bench.md --json build/bench.json
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { Cpu } from '../web/js/cpu.js';
import { assemble, toWords } from '../web/js/assembler.js';
import { LockstepChecker } from '../web/js/lockstep.js';
import { runLockstep, wordsToHex, ROOT } from '../tests/lib/run.mjs';

const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const OUT = arg('--out', join(ROOT, 'build/bench.md'));
const JSON_OUT = arg('--json', join(ROOT, 'build/bench.json'));
const cpu = await Cpu.create();
const res = { examples: [], speed: [], wasm: {} };

// ------------------------------------------------------------ CPI table
const exDir = join(ROOT, 'web/examples');
for (const f of readdirSync(exDir).filter((f) => f.endsWith('.s')).sort()) {
  const words = toWords(assemble(readFileSync(join(exDir, f), 'utf8')).bytes);
  const row = { name: f.replace(/\.s$/, '') };
  for (const bp of [true, false]) {
    const r = runLockstep(cpu, words, { predictor: bp });
    row[bp ? 'bp' : 'nobp'] = { cycles: r.cycles, instret: r.instret, cpi: r.cycles / r.instret, stalls: r.loadStalls, branches: r.branches, mispredicts: r.mispredicts };
  }
  res.examples.push(row);
}

// ---------------------------------------------------------- speed table
const bench = toWords(assemble(readFileSync(join(ROOT, 'scripts/bench_crc.s'), 'utf8')).bytes);
function timeWasm(check) {
  let best = Infinity, cycles = 0;
  for (let rep = 0; rep < 3; rep++) {
    cpu.load(bench, { predictor: true });
    const chk = check ? new LockstepChecker(bench) : null;
    const t0 = performance.now();
    let st = 0;
    while (st === 0) { st = cpu.step(65536); const r = cpu.drainRetired(); if (chk) chk.check(r); }
    best = Math.min(best, performance.now() - t0);
    cycles = cpu.state()[0];
    if (chk && chk.divergence) throw new Error('divergence in benchmark');
  }
  return { cycles, seconds: best / 1000 };
}
function timeNative() {
  const tmp = join(ROOT, 'build/bench_crc.hex');
  writeFileSync(tmp, wordsToHex(bench));
  let best = Infinity, cycles = 0;
  for (let rep = 0; rep < 3; rep++) {
    const t0 = performance.now();
    const out = execFileSync(join(ROOT, 'build/native/cpusim'), ['--quiet', '--max', '100000000', tmp]).toString();
    best = Math.min(best, performance.now() - t0);
    cycles = +/cycles=(\d+)/.exec(out)[1];
  }
  return { cycles, seconds: best / 1000 };
}
const nat = timeNative(), w = timeWasm(false), wc = timeWasm(true);
res.speed = [
  { name: 'Native (g++ -O2)', ...nat },
  { name: 'WebAssembly (Node 22)', ...w },
  { name: 'WebAssembly + lock-step ISS', ...wc },
].map((r) => ({ ...r, rate: r.cycles / r.seconds }));

const wasmBytes = readFileSync(join(ROOT, 'web/build/cpu.wasm'));
res.wasm = { bytes: wasmBytes.length, gzip: gzipSync(wasmBytes, { level: 9 }).length, js: statSync(join(ROOT, 'web/build/cpu.js')).size };

// --------------------------------------------------------------- output
const f3 = (x) => x.toFixed(3);
let md = '### CPI of the example programs\n\n';
md += '| program | instructions | cycles (predictor on) | CPI on | CPI off | mispredicts on / off | load-use stalls |\n|---|---:|---:|---:|---:|---:|---:|\n';
for (const e of res.examples)
  md += `| ${e.name} | ${e.bp.instret.toLocaleString('en-US')} | ${e.bp.cycles.toLocaleString('en-US')} | ${f3(e.bp.cpi)} | ${f3(e.nobp.cpi)} | ${e.bp.mispredicts.toLocaleString('en-US')} / ${e.nobp.mispredicts.toLocaleString('en-US')} | ${e.bp.stalls.toLocaleString('en-US')} |\n`;
md += `\n### Simulation speed (bench_crc.s, ${(nat.cycles / 1e6).toFixed(2)} M cycles, best of 3)\n\n| build | cycles per second |\n|---|---:|\n`;
for (const s of res.speed) md += `| ${s.name} | ${(s.rate / 1e6).toFixed(2)} M |\n`;
md += `\nWebAssembly module: ${(res.wasm.bytes / 1024).toFixed(0)} KiB (${(res.wasm.gzip / 1024).toFixed(0)} KiB gzip), loader ${(res.wasm.js / 1024).toFixed(0)} KiB.\n`;
writeFileSync(OUT, md);
writeFileSync(JSON_OUT, JSON.stringify(res, null, 1));
console.log(md);
