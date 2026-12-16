// ---------------------------------------------------------------------------
// lockstep.js - compares every instruction the CPU retires with the ISS
//
// Used by the page (live "verified" indicator) and by the test suite.
// ---------------------------------------------------------------------------
import { ISS, RETIRE_FIELDS } from './iss.js';

export class LockstepChecker {
  constructor(words, memBytes = 65536) {
    this.iss = new ISS(memBytes);
    this.iss.load(words);
    this.checked = 0;
    this.divergence = null;           // first mismatch, kept for display
  }

  // Feed DUT retirements in order. Returns false at the first mismatch.
  check(retired) {
    if (this.divergence) return false;
    for (const dut of retired) {
      const w = dut.instr >>> 0;
      const isCsr = (w & 0x7F) === 0x73 && ((w >>> 12) & 7) !== 0;
      const csrValue = isCsr && ISS.isCounterCsr(w >>> 20) ? dut.wdata : undefined;
      let ref;
      try {
        ref = this.iss.step(csrValue);
      } catch (e) {
        this.divergence = { index: this.checked, dut, ref: null, fields: [], message: e.message };
        return false;
      }
      const bad = RETIRE_FIELDS.filter((k) => (dut[k] >>> 0) !== (ref[k] >>> 0));
      if (bad.length) {
        this.divergence = { index: this.checked, dut, ref, fields: bad, message: `mismatch in ${bad.join(', ')}` };
        return false;
      }
      this.checked++;
    }
    return true;
  }
}

export function formatRetire(r) {
  const h = (v, n = 8) => (v >>> 0).toString(16).padStart(n, '0');
  return `${h(r.pc)} ${h(r.instr)} ${String(r.rd).padStart(2, '0')} ${h(r.wdata)} ${h(r.maddr)} ${h(r.mwdata)} ${(r.wstrb >>> 0).toString(16)}`;
}
