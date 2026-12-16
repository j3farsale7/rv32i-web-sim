// ---------------------------------------------------------------------------
// tracker.js - follows each dynamic instruction through the pipeline
//
// The RTL only exposes what is in each stage now. To draw the classic
// pipeline diagram (one row per dynamic instruction, one column per cycle)
// instances are tracked from cycle to cycle using the same rules as the
// hardware:
//   * EX/MEM and MEM/WB always advance.
//   * load-use stall: IF and ID hold, a bubble enters EX.
//   * mispredict: the instructions in IF and ID are squashed, a bubble
//     enters EX and IF fetches from the corrected PC.
// The tracker cross-checks its model with the valid bits of the real
// pipeline and resynchronises if they ever disagree (or after a fast run).
// ---------------------------------------------------------------------------
import { S } from './cpu.js';

const STAGES = ['IF', 'ID', 'EX', 'MEM', 'WB'];
const PC_IDX = [S.IF_PC, S.ID_PC, S.EX_PC, S.MEM_PC, S.WB_PC];
const INS_IDX = [S.IF_INSTR, S.ID_INSTR, S.EX_INSTR, S.MEM_INSTR, S.WB_INSTR];
const VALID_IDX = [null, S.ID_VALID, S.EX_VALID, S.MEM_VALID, S.WB_VALID];

export class PipelineTracker {
  constructor(maxInstances = 400) {
    this.max = maxInstances;
    this.reset(null);
  }

  reset(state) {
    this.nextId = 0;
    this.inst = new Map();           // id -> { id, pc, instr, cells: Map(cycle -> label), squashed }
    this.slots = [null, null, null, null, null];
    this.cycles = [];
    this.mismatches = 0;
    if (state) this.resync(state);
  }

  _new(pc, instr) {
    const id = this.nextId++;
    this.inst.set(id, { id, pc, instr, cells: new Map(), squashed: false });
    if (this.inst.size > this.max) this.inst.delete(this.inst.keys().next().value);
    return id;
  }

  // Rebuild slots from the current state (no history).
  resync(state) {
    for (let k = 0; k < 5; k++) {
      const valid = k === 0 ? 1 : state[VALID_IDX[k]];
      this.slots[k] = valid ? this._new(state[PC_IDX[k]], state[INS_IDX[k]]) : null;
    }
    this._record(state, [false, false, false, false, false]);
  }

  // prev and next are consecutive cycle states.
  advance(prev, next) {
    const stall = prev[S.STALL], flush = prev[S.FLUSH];
    const [IF, ID, EX, MEM] = this.slots;
    const held = [false, false, false, false, false];
    const n = [null, null, null, EX, MEM];   // EX->MEM, MEM->WB always advance
    let squashed = [];
    if (flush) {
      squashed = [IF, ID].filter((x) => x !== null);
      n[2] = null;
      n[1] = null;
      n[0] = this._new(next[S.IF_PC], next[S.IF_INSTR]);
    } else if (stall) {
      n[2] = null;
      n[1] = ID; n[0] = IF;
      held[0] = held[1] = true;
    } else {
      n[2] = ID; n[1] = IF;
      n[0] = this._new(next[S.IF_PC], next[S.IF_INSTR]);
    }
    this.slots = n;
    const cyc = next[S.CYCLE];
    for (const id of squashed) {
      const r = this.inst.get(id);
      if (r) { r.squashed = true; r.cells.set(cyc, 'X'); }
    }
    // cross-check against the hardware valid bits and PCs
    let ok = true;
    for (let k = 1; k < 5; k++) {
      const v = next[VALID_IDX[k]];
      const id = this.slots[k];
      if (!!v !== (id !== null)) ok = false;
      else if (id !== null && this.inst.get(id) && this.inst.get(id).pc !== next[PC_IDX[k]]) ok = false;
    }
    if (!ok) { this.mismatches++; this.resync(next); return false; }
    this._record(next, held);
    return true;
  }

  _record(state, held) {
    const cyc = state[S.CYCLE];
    if (this.cycles[this.cycles.length - 1] !== cyc) this.cycles.push(cyc);
    if (this.cycles.length > 64) this.cycles.shift();
    this.slots.forEach((id, k) => {
      if (id === null) return;
      const r = this.inst.get(id);
      if (r) r.cells.set(cyc, held[k] ? 'S' : STAGES[k]);
    });
  }

  // Rows (instances) visible in the last `nCycles` cycles, at most `nRows`.
  window(nCycles = 16, nRows = 12) {
    const cycles = this.cycles.slice(-nCycles);
    const set = new Set(cycles);
    const rows = [];
    for (const r of this.inst.values()) {
      for (const c of r.cells.keys()) if (set.has(c)) { rows.push(r); break; }
    }
    return { cycles, rows: rows.slice(-nRows) };
  }
}
