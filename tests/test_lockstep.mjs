// test_lockstep.mjs - the WebAssembly CPU against the reference ISS
//
//  1. every example program (assembled by the browser assembler), with the
//     branch predictor on and off: must PASS with zero divergences
//  2. the official rv32ui riscv-tests (built with GNU cpp + as), same checks;
//     the preprocessed sources are also fed to the browser assembler and must
//     match GNU byte for byte
//  3. the native build and the WebAssembly build must produce identical
//     retirement traces and performance counters
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Cpu, STATUS_NAME } from '../web/js/cpu.js';
import { assemble, toWords } from '../web/js/assembler.js';
import { crossPrefix, haveGnu } from './lib/gnu.mjs';
import { Report } from './lib/report.mjs';
import { runLockstep, runNative, buildRiscvTest, ROOT } from './lib/run.mjs';

const cross = crossPrefix();
const rep = new Report('lock-step (wasm CPU vs ISS)');
const cpu = await Cpu.create();
let instrChecked = 0;

// Cycle counts of the examples are part of the specification: they were
// confirmed cycle-exact against the Icarus testbench (make crosscheck) and
// any change in pipeline timing must be deliberate (--update-golden).
const GOLDEN = join(ROOT, 'tests/golden_cycles.json');
const UPDATE = process.argv.includes('--update-golden');
const golden = existsSync(GOLDEN) && !UPDATE ? JSON.parse(readFileSync(GOLDEN, 'utf8')) : {};
const measured = {};

function check(name, words, expectConsole) {
  for (const predictor of [true, false]) {
    const tag = `${name} [predictor ${predictor ? 'on' : 'off'}]`;
    const r = runLockstep(cpu, words, { predictor, keepTrace: true });
    instrChecked += r.checked;
    if (!rep.ok(!r.divergence, tag + ' no divergence', r.divergence?.message)) continue;
    rep.ok(STATUS_NAME[r.status] === 'pass', tag + ' passes', `status ${STATUS_NAME[r.status]} exit=${r.exitCode}`);
    if (expectConsole) rep.ok(r.console.length > 0, tag + ' prints output');
    const key = `${name}/${predictor ? 'bp' : 'nobp'}`;
    measured[key] = { cycles: r.cycles, instret: r.instret, mispredicts: r.mispredicts, loadStalls: r.loadStalls };
    if (!UPDATE && golden[key]) rep.ok(JSON.stringify(golden[key]) === JSON.stringify(measured[key]), tag + ' cycle counts match golden', `${JSON.stringify(measured[key])} vs ${JSON.stringify(golden[key])}`);
    const n = runNative(words, { predictor });
    rep.ok(n.result === 'PASS', tag + ' native build passes', n.result);
    const sameTrace = n.trace.length === r.trace.length && n.trace.every((l, i) => l === r.trace[i]);
    rep.ok(sameTrace, tag + ' native and wasm traces identical', `${n.trace.length} vs ${r.trace.length} lines`);
    rep.ok(n.perf.includes(`cycles=${r.cycles} instret=${r.instret}`) && n.perf.includes(`mispredicts=${r.mispredicts}`),
      tag + ' native and wasm counters identical', n.perf);
  }
}

// 1. examples
const exDir = join(ROOT, 'web/examples');
const examples = readdirSync(exDir).filter((f) => f.endsWith('.s')).sort();
for (const f of examples) {
  const a = assemble(readFileSync(join(exDir, f), 'utf8'));
  if (!rep.ok(a.ok, `${f} assembles`, a.errors[0]?.message)) continue;
  check(f, toWords(a.bytes), f !== 'pipeline_demo.s');
}

// 2. riscv-tests
let nRt = 0;
if (haveGnu(cross)) {
  const skip = new Set(['fence_i', 'ma_data']);      // need self-modifying code / misaligned traps
  const tests = readdirSync(join(ROOT, 'tests/riscv-tests/isa/rv32ui')).map((f) => f.replace(/\.S$/, '')).filter((t) => !skip.has(t)).sort();
  for (const t of tests) {
    const { words, preprocessed } = buildRiscvTest(t, cross);
    const ours = assemble(preprocessed);
    const ow = toWords(ours.bytes.subarray(0, ours.loadSize));
    rep.ok(ours.ok && ow.length === words.length && ow.every((w, i) => w === words[i]),
      `rv32ui-${t} browser assembler matches GNU`, ours.ok ? `${ow.length} vs ${words.length} words` : ours.errors[0].message);
    check(`rv32ui-${t}`, words, false);
    nRt++;
  }
} else {
  console.log(`(GNU toolchain not found: riscv-tests skipped)`);
}

if (UPDATE) { writeFileSync(GOLDEN, JSON.stringify(measured, null, 1) + '\n'); console.log('wrote ' + GOLDEN); }
console.log(`${examples.length} examples + ${nRt} riscv-tests, each with predictor on and off; ${instrChecked} retired instructions checked against the ISS`);
rep.finish();
