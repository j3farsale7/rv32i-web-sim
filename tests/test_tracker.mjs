// test_tracker.mjs - the pipeline-diagram tracker must follow the hardware
//
// Single-steps every example and 50 random programs cycle by cycle. The
// tracker's model of which instruction sits in which stage must never
// disagree with the RTL's valid bits and PCs, and the instances it sees
// reach WB (not squashed) must be exactly the retired instructions, in order.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cpu, S, STATUS } from '../web/js/cpu.js';
import { assemble, toWords } from '../web/js/assembler.js';
import { generateProgram } from '../web/js/progen.js';
import { PipelineTracker } from '../web/js/tracker.js';
import { Report } from './lib/report.mjs';
import { ROOT } from './lib/run.mjs';

const rep = new Report('pipeline tracker');
const cpu = await Cpu.create();
const MAX = 20000;
let totalCycles = 0;

function check(name, src) {
  const a = assemble(src);
  if (!rep.ok(a.ok, name + ' assembles')) return;
  for (const predictor of [true, false]) {
    cpu.load(toWords(a.bytes), { predictor });
    const tr = new PipelineTracker(1e9);
    let st = cpu.state();
    tr.reset(st);
    const wbOrder = [];
    let lastWb = null, status = STATUS.RUNNING, cyc = 0;
    const retired = [];
    while (status === STATUS.RUNNING && cyc < MAX) {
      const prev = st;
      status = cpu.step(1);
      st = cpu.state();
      retired.push(...cpu.drainRetired().map((r) => r.pc));
      // the exit store finishes with two edges in one step (as in tb_soc.v)
      if (status !== STATUS.RUNNING) break;
      tr.advance(prev, st);
      const wb = tr.slots[4];
      if (wb !== null && wb !== lastWb) wbOrder.push(tr.inst.get(wb).pc);
      lastWb = wb;
      cyc++;
    }
    totalCycles += cyc;
    const tag = `${name} [predictor ${predictor ? 'on' : 'off'}]`;
    rep.ok(tr.mismatches === 0, tag + ' tracker never disagrees with the RTL', `${tr.mismatches} resyncs`);
    // the exit step retires up to two instructions the tracker does not see
    const n = Math.min(wbOrder.length, retired.length);
    rep.ok(n >= retired.length - 2 && wbOrder.slice(0, n).every((pc, i) => pc === retired[i]), tag + ' WB instances match retirements',
      `${wbOrder.length} WB instances, ${retired.length} retired`);
  }
}

const exDir = join(ROOT, 'web/examples');
for (const f of readdirSync(exDir).filter((f) => f.endsWith('.s')).sort()) check(f, readFileSync(join(exDir, f), 'utf8'));
for (let s = 1; s <= 50; s++) check(`random seed ${s}`, generateProgram(s, { length: 200 }));
console.log(`${totalCycles} cycles single-stepped`);
rep.finish();
