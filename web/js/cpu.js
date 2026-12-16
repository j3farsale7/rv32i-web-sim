// ---------------------------------------------------------------------------
// cpu.js - JavaScript wrapper around the Verilated CPU compiled to WebAssembly
//
// Works in the browser and in Node (the tests use the exact same module the
// page loads). State indices mirror sim/cpu_sim.cpp.
// ---------------------------------------------------------------------------
import createCpuModule from '../build/cpu.js';

export const S = {
  CYCLE: 0, INSTRET: 1,
  IF_PC: 2, IF_INSTR: 3, IF_PRED_TAKEN: 4, IF_PRED_NEXT: 5,
  ID_VALID: 6, ID_PC: 7, ID_INSTR: 8,
  EX_VALID: 9, EX_PC: 10, EX_INSTR: 11,
  MEM_VALID: 12, MEM_PC: 13, MEM_INSTR: 14,
  WB_VALID: 15, WB_PC: 16, WB_INSTR: 17,
  STALL: 18, FLUSH: 19, FWD_A: 20, FWD_B: 21, EX_NEXT: 22,
  RET_VALID: 23, RET_RD: 24, RET_WDATA: 25, RET_WSTRB: 26, RET_MADDR: 27, RET_MWDATA: 28, RET_ILLEGAL: 29,
  LOAD_STALLS: 30, BRANCHES: 31, MISPREDICTS: 32,
  MMIO_WE: 33, MMIO_ADDR: 34, MMIO_WDATA: 35,
  STATUS: 36, EXIT_CODE: 37,
  REGS: 40, LEN: 72,
};

export const STATUS = { RUNNING: 0, PASS: 1, FAIL: 2, ILLEGAL: 3, BREAK: 4 };
export const STATUS_NAME = ['running', 'pass', 'fail', 'illegal instruction', 'breakpoint'];

export class Cpu {
  static async create(moduleOverrides = {}) {
    const m = await createCpuModule(moduleOverrides);
    m._sim_init();
    return new Cpu(m);
  }

  constructor(m) {
    this.m = m;
    this.memWords = m._sim_mem_words();
    this.predictor = true;
    this.image = new Uint32Array(0);
  }

  // Load a program image (Uint32Array of words) and reset.
  load(words, { predictor = this.predictor } = {}) {
    this.image = Uint32Array.from(words);
    this.predictor = predictor;
    const m = this.m;
    m._sim_select_predictor(predictor ? 1 : 0);
    m._sim_clear_image();
    for (let i = 0; i < words.length; i++) m._sim_set_image_word(i, words[i] >>> 0);
    this.reset();
  }

  reset() { this.m._sim_reset(); }

  // Advance up to n cycles; returns the status code.
  step(n = 1) { return this.m._sim_step(n >>> 0); }

  // Snapshot of the per-cycle state as a plain Uint32Array copy.
  state() {
    const p = this.m._sim_state() >>> 2;
    return this.m.HEAPU32.slice(p, p + S.LEN);
  }

  // Live view into RAM (valid until the next call that may grow memory).
  memory() {
    const p = this.m._sim_mem() >>> 2;
    return this.m.HEAPU32.subarray(p, p + this.memWords);
  }

  // Remove and return queued retirements.
  drainRetired() {
    const m = this.m, n = m._sim_retire_count(), out = new Array(n);
    for (let i = 0; i < n; i++) {
      const p = m._sim_retire_ptr(i) >>> 2, h = m.HEAPU32;
      out[i] = { pc: h[p], instr: h[p + 1], rd: h[p + 2], wdata: h[p + 3], maddr: h[p + 4], mwdata: h[p + 5], wstrb: h[p + 6], cycle: h[p + 7] };
    }
    m._sim_retire_drop(n);
    return out;
  }

  drainConsole() {
    const m = this.m, n = m._sim_console_count();
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(m._sim_console_byte(i));
    m._sim_console_drop(n);
    return s;
  }

  setBreakpoints(pcs) {
    this.m._sim_clear_breakpoints();
    for (const pc of pcs) this.m._sim_add_breakpoint(pc >>> 0);
  }
}
