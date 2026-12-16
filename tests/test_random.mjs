// test_random.mjs - constrained-random differential test
//
// Each seed produces a new program (web/js/progen.js). It is assembled by
// the browser assembler, run on the WebAssembly CPU, and every retired
// instruction is compared with the ISS. Even seeds run with the branch
// predictor on, odd seeds with it off. Prints a reproducible summary.
import { Cpu, STATUS_NAME } from '../web/js/cpu.js';
import { assemble, toWords } from '../web/js/assembler.js';
import { generateProgram } from '../web/js/progen.js';
import { Report } from './lib/report.mjs';
import { runLockstep } from './lib/run.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? +process.argv[i + 1] : d; };
const SEEDS = arg('--seeds', 200), FIRST = arg('--first', 1), LEN = arg('--len', 300);
const rep = new Report('random differential test');
const cpu = await Cpu.create();
let instr = 0, cycles = 0, stalls = 0, mispred = 0;
const t0 = Date.now();
for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
  const src = generateProgram(seed, { length: LEN });
  const a = assemble(src);
  if (!rep.ok(a.ok, `seed ${seed} assembles`, a.errors[0] && `line ${a.errors[0].line}: ${a.errors[0].message}`)) continue;
  const r = runLockstep(cpu, toWords(a.bytes), { predictor: seed % 2 === 0, maxCycles: 200000 });
  rep.ok(!r.divergence && STATUS_NAME[r.status] === 'pass', `seed ${seed}`,
    r.divergence ? `${r.divergence.message} after ${r.divergence.index} instructions` : STATUS_NAME[r.status]);
  instr += r.checked; cycles += r.cycles; stalls += r.loadStalls; mispred += r.mispredicts;
}
const secs = (Date.now() - t0) / 1000;
console.log(`${SEEDS} random programs: ${instr} instructions, ${cycles} cycles, ${stalls} load-use stalls, ${mispred} mispredicts checked in ${secs.toFixed(1)} s`);
rep.finish();
