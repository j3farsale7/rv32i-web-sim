// crosscheck_icarus.mjs - cycle-exact comparison with the CPU repository
//
// Runs every example and riscv-test on two completely different simulators
// of the same RTL: the Icarus Verilog testbench of rv32i-pipeline-cpu and
// the Verilator model used here (native build of the same C++ that becomes
// the WebAssembly module). Retirement traces and performance counters must
// be identical, with the branch predictor on and off.
//
//   node tests/crosscheck_icarus.mjs --cpu-repo ../rv32i-pipeline-cpu
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assemble, toWords } from '../web/js/assembler.js';
import { crossPrefix } from './lib/gnu.mjs';
import { Report } from './lib/report.mjs';
import { runNative, buildRiscvTest, wordsToHex, ROOT } from './lib/run.mjs';

const i = process.argv.indexOf('--cpu-repo');
const REPO = resolve(i >= 0 ? process.argv[i + 1] : join(ROOT, '..', 'rv32i-pipeline-cpu'));
const cross = crossPrefix();
const rep = new Report('cross-check vs Icarus testbench');
const d = mkdtempSync(join(tmpdir(), 'xchk-'));

// Build the two Icarus simulations straight from the CPU repository.
const rtl = readdirSync(join(REPO, 'rtl')).filter((f) => f.endsWith('.v')).map((f) => join(REPO, 'rtl', f));
for (const [name, bp] of [['bp', 1], ['nobp', 0]])
  execFileSync('iverilog', ['-g2012', '-I' + join(REPO, 'rtl'), `-Ptb_soc.BP_ENABLE=${bp}`, '-o', join(d, name + '.vvp'), ...rtl, join(REPO, 'tb/tb_soc.v')]);

function icarus(words, bp) {
  writeFileSync(join(d, 'p.hex'), wordsToHex(words));
  const out = execFileSync('vvp', ['-n', join(d, bp ? 'bp.vvp' : 'nobp.vvp'), `+HEX=${join(d, 'p.hex')}`, `+TRACE=${join(d, 't.txt')}`, '+QUIET']).toString();
  return {
    perf: /PERF (.*)/.exec(out)[1].trim(),
    result: /RESULT: (\S+)/.exec(out)[1],
    trace: readFileSync(join(d, 't.txt'), 'utf8').trim().split('\n'),
  };
}

const progs = [];
for (const f of readdirSync(join(ROOT, 'web/examples')).filter((f) => f.endsWith('.s')).sort())
  progs.push([f, toWords(assemble(readFileSync(join(ROOT, 'web/examples', f), 'utf8')).bytes)]);
for (const t of readdirSync(join(ROOT, 'tests/riscv-tests/isa/rv32ui')).map((f) => f.replace(/\.S$/, '')).filter((t) => !['fence_i', 'ma_data'].includes(t)).sort())
  progs.push(['rv32ui-' + t, buildRiscvTest(t, cross).words]);

let cycles = 0;
for (const [name, words] of progs) {
  for (const bp of [true, false]) {
    const a = icarus(words, bp), b = runNative(words, { predictor: bp });
    const tag = `${name} [predictor ${bp ? 'on' : 'off'}]`;
    rep.ok(a.result === 'PASS' && b.result === 'PASS', tag + ' both PASS', `${a.result} / ${b.result}`);
    rep.ok(a.perf === b.perf.trim(), tag + ' identical counters', `icarus: ${a.perf} | verilator: ${b.perf}`);
    rep.ok(a.trace.length === b.trace.length && a.trace.every((l, k) => l === b.trace[k]), tag + ' identical retirement trace');
    cycles += +/cycles=(\d+)/.exec(a.perf)[1];
  }
}
rmSync(d, { recursive: true, force: true });
console.log(`${progs.length} programs x 2 predictor settings, ${cycles} cycles compared`);
rep.finish();
