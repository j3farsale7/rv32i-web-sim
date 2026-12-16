// run.mjs - run a program image on the WebAssembly CPU with the lock-step ISS
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LockstepChecker, formatRetire } from '../../web/js/lockstep.js';
import { STATUS } from '../../web/js/cpu.js';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// Runs until exit or maxCycles. Returns a summary including the full trace
// (when keepTrace) so it can be compared with the native build.
export function runLockstep(cpu, words, { predictor = true, maxCycles = 2_000_000, keepTrace = false, chunk = 4096 } = {}) {
  cpu.load(words, { predictor });
  const chk = new LockstepChecker(words);
  const trace = [];
  let st = STATUS.RUNNING, out = '';
  while (st === STATUS.RUNNING) {
    st = cpu.step(chunk);
    const ret = cpu.drainRetired();
    if (keepTrace) for (const r of ret) trace.push(formatRetire(r));
    out += cpu.drainConsole();
    if (!chk.check(ret)) break;
    if (cpu.state()[0] >= maxCycles) break;
  }
  const s = cpu.state();
  return {
    status: st, exitCode: s[37], cycles: s[0], instret: s[1],
    loadStalls: s[30], branches: s[31], mispredicts: s[32],
    checked: chk.checked, divergence: chk.divergence, console: out, trace,
  };
}

export function wordsToHex(words) {
  return Array.from(words, (w) => (w >>> 0).toString(16).padStart(8, '0')).join('\n') + '\n';
}

// Same program on the native build: returns { trace, perf, result }.
export function runNative(words, { predictor = true } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'rvnat-'));
  try {
    writeFileSync(join(d, 'p.hex'), wordsToHex(words));
    const args = ['--quiet', '--trace', join(d, 't.txt'), ...(predictor ? [] : ['--nobp']), join(d, 'p.hex')];
    let out;
    try { out = execFileSync(join(ROOT, 'build/native/cpusim'), args).toString(); } catch (e) { out = e.stdout.toString(); }
    const trace = readFileSync(join(d, 't.txt'), 'utf8').trim().split('\n').filter(Boolean);
    const perf = /PERF (.*)/.exec(out)?.[1] ?? '';
    const result = /RESULT: (\S+)/.exec(out)?.[1] ?? '';
    return { trace, perf, result };
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}

// Build an rv32ui riscv-test with GNU cpp + as + ld. Returns { words, preprocessed }.
export function buildRiscvTest(name, cross) {
  const d = mkdtempSync(join(tmpdir(), 'rvt-'));
  try {
    const src = join(ROOT, 'tests/riscv-tests/isa/rv32ui', name + '.S');
    const inc = ['-I' + join(ROOT, 'tests/riscv-tests/env'), '-I' + join(ROOT, 'tests/riscv-tests/isa/macros/scalar')];
    const pre = execFileSync(cross + 'gcc', ['-E', '-P', '-march=rv32i_zicsr', '-mabi=ilp32', ...inc, src]).toString();
    writeFileSync(join(d, 'p.s'), pre);
    const run = (c, a) => execFileSync(cross + c, a, { cwd: d });
    run('as', ['-march=rv32i_zicsr', '-mabi=ilp32', '-mno-relax', '-o', 'p.o', 'p.s']);
    run('ld', ['-m', 'elf32lriscv', '--no-warn-rwx-segments', '-T', join(ROOT, 'tests/link.ld'), '-o', 'p.elf', 'p.o']);
    run('objcopy', ['-O', 'binary', 'p.elf', 'p.bin']);
    const b = readFileSync(join(d, 'p.bin'));
    const words = new Uint32Array(Math.ceil(b.length / 4));
    for (let i = 0; i < b.length; i++) words[i >> 2] |= b[i] << (8 * (i & 3));
    return { words, preprocessed: pre };
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}
