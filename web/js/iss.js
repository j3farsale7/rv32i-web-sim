// ---------------------------------------------------------------------------
// iss.js - reference instruction-set simulator (RV32I + read-only Zicsr)
//
// Written from the ISA specification, independently of the RTL, and used as
// the golden model: the page and the tests step it in lock-step with the
// WebAssembly CPU and compare every retired instruction.
//
// Same platform as the SoC: 64 KiB RAM at 0 (aliased within the low 256 MiB),
// console byte at 0x1000_0000, exit code at 0x1000_0004 (1 = pass,
// (n << 1) | 1 = fail test n). ECALL, EBREAK and FENCE are no-ops (no
// privileged architecture). CSR reads return the performance counters;
// those values depend on timing, so like Spike co-simulation the value the
// RTL observed is passed in and adopted. Every other CSR reads as 0.
// ---------------------------------------------------------------------------

export class IllegalInstruction extends Error {}
export class MisalignedAccess extends Error {}

const COUNTER_CSRS = new Set([0xC00, 0xC01, 0xC02, 0xC03, 0xC04, 0xC05, 0xC80, 0xC81, 0xC82,
  0xB00, 0xB02, 0xB03, 0xB04, 0xB05, 0xB80, 0xB82]);

export class ISS {
  constructor(memBytes = 65536) {
    this.mem = new Uint8Array(memBytes);
    this.mask = memBytes - 1;
    this.x = new Int32Array(32);
    this.pc = 0;
    this.instret = 0;
    this.exitCode = null;
    this.console = [];
  }

  // `words` is the image as 32-bit words; the rest of RAM holds NOPs like
  // the SoC testbench.
  load(words) {
    const dv = new DataView(this.mem.buffer);
    for (let a = 0; a < this.mem.length; a += 4) dv.setUint32(a, 0x00000013, true);
    words.forEach((w, i) => dv.setUint32(4 * i, w >>> 0, true));
    this.x.fill(0);
    this.pc = 0;
    this.instret = 0;
    this.exitCode = null;
    this.console = [];
  }

  inRam(a) { return (a >>> 28) === 0; }
  rd8(a) { return this.inRam(a) ? this.mem[a & this.mask] : 0; }
  rd32(a) {
    if (!this.inRam(a)) return 0;
    const b = a & this.mask & ~3;
    return (this.mem[b] | (this.mem[b + 1] << 8) | (this.mem[b + 2] << 16) | (this.mem[b + 3] << 24)) >>> 0;
  }

  static isCounterCsr(csr) { return COUNTER_CSRS.has(csr); }

  // Execute one instruction. `csrValue` (optional) is the counter value the
  // DUT read. Returns the retirement record in the same shape as the DUT's.
  step(csrValue) {
    const pc = this.pc >>> 0;
    const w = this.rd32(pc);
    const op = w & 0x7F, rd = (w >>> 7) & 31, f3 = (w >>> 12) & 7;
    const rs1 = (w >>> 15) & 31, rs2 = (w >>> 20) & 31, f7 = w >>> 25;
    const a = this.x[rs1], b = this.x[rs2];
    const iImm = w >> 20;
    const sImm = ((w >> 25) << 5) | ((w >>> 7) & 31);
    const bImm = (((w >> 31) << 12) | (((w >>> 7) & 1) << 11) | (((w >>> 25) & 63) << 5) | (((w >>> 8) & 15) << 1));
    const jImm = (((w >> 31) << 20) | (((w >>> 12) & 255) << 12) | (((w >>> 20) & 1) << 11) | (((w >>> 21) & 1023) << 1));
    let next = (pc + 4) >>> 0;
    let wr = null;                        // value written to rd
    let st = null;                        // { addr, data, strb }
    const ill = () => { throw new IllegalInstruction(`illegal instruction ${w.toString(16).padStart(8, '0')} at pc ${pc.toString(16).padStart(8, '0')}`); };

    switch (op) {
      case 0x37: wr = w & 0xFFFFF000; break;
      case 0x17: wr = (pc + (w & 0xFFFFF000)) | 0; break;
      case 0x6F: wr = pc + 4; next = (pc + jImm) >>> 0; break;
      case 0x67: if (f3) ill(); wr = pc + 4; next = ((a + iImm) & ~1) >>> 0; break;
      case 0x63: {
        let t;
        switch (f3) {
          case 0: t = a === b; break;
          case 1: t = a !== b; break;
          case 4: t = a < b; break;
          case 5: t = a >= b; break;
          case 6: t = (a >>> 0) < (b >>> 0); break;
          case 7: t = (a >>> 0) >= (b >>> 0); break;
          default: ill();
        }
        if (t) next = (pc + bImm) >>> 0;
        break;
      }
      case 0x03: {
        const ad = (a + iImm) >>> 0;
        const word = this.rd32(ad), sh = 8 * (ad & 3);
        switch (f3) {
          case 0: wr = ((word >>> sh) << 24) >> 24; break;
          case 4: wr = (word >>> sh) & 0xFF; break;
          case 1: if (ad & 1) throw new MisalignedAccess(`misaligned lh at ${ad.toString(16)} (pc ${pc.toString(16)})`);
            wr = ((word >>> sh) << 16) >> 16; break;
          case 5: if (ad & 1) throw new MisalignedAccess(`misaligned lhu at ${ad.toString(16)} (pc ${pc.toString(16)})`);
            wr = (word >>> sh) & 0xFFFF; break;
          case 2: if (ad & 3) throw new MisalignedAccess(`misaligned lw at ${ad.toString(16)} (pc ${pc.toString(16)})`);
            wr = word | 0; break;
          default: ill();
        }
        break;
      }
      case 0x23: {
        const ad = (a + sImm) >>> 0, off = ad & 3;
        let size;
        if (f3 === 0) size = 1;
        else if (f3 === 1) { size = 2; if (ad & 1) throw new MisalignedAccess(`misaligned sh at ${ad.toString(16)} (pc ${pc.toString(16)})`); }
        else if (f3 === 2) { size = 4; if (ad & 3) throw new MisalignedAccess(`misaligned sw at ${ad.toString(16)} (pc ${pc.toString(16)})`); }
        else ill();
        const strb = ((1 << size) - 1) << off;
        const data = (b << (8 * off)) >>> 0;
        let mask = 0;
        for (let k = 0; k < 4; k++) if (strb & (1 << k)) mask |= 0xFF << (8 * k);
        st = { addr: (ad & ~3) >>> 0, data: (data & mask) >>> 0, strb };
        if (this.inRam(ad)) {
          const base = ad & this.mask & ~3;
          for (let k = 0; k < 4; k++) if (strb & (1 << k)) this.mem[base + k] = (data >>> (8 * k)) & 0xFF;
        } else if (st.addr === 0x10000000) {
          this.console.push(data & 0xFF);
        } else if (st.addr === 0x10000004) {
          this.exitCode = data >>> 0;
        }
        break;
      }
      case 0x13: {
        const sh = rs2;
        switch (f3) {
          case 0: wr = (a + iImm) | 0; break;
          case 2: wr = a < iImm ? 1 : 0; break;
          case 3: wr = (a >>> 0) < (iImm >>> 0) ? 1 : 0; break;
          case 4: wr = a ^ iImm; break;
          case 6: wr = a | iImm; break;
          case 7: wr = a & iImm; break;
          case 1: if (f7) ill(); wr = a << sh; break;
          case 5:
            if (f7 === 0) wr = a >>> sh;
            else if (f7 === 0x20) wr = a >> sh;
            else ill();
            break;
        }
        break;
      }
      case 0x33: {
        const sh = b & 31;
        if (f7 === 0) {
          wr = [(a + b) | 0, a << sh, a < b ? 1 : 0, (a >>> 0) < (b >>> 0) ? 1 : 0, a ^ b, a >>> sh, a | b, a & b][f3];
        } else if (f7 === 0x20 && f3 === 0) wr = (a - b) | 0;
        else if (f7 === 0x20 && f3 === 5) wr = a >> sh;
        else ill();
        break;
      }
      case 0x0F: break;                              // FENCE: no-op
      case 0x73: {
        if (f3 === 0) break;                         // ECALL / EBREAK: no-op
        if (f3 === 4) ill();
        const csr = w >>> 20;
        wr = COUNTER_CSRS.has(csr) ? (csrValue ?? 0) | 0 : 0;
        break;
      }
      default: ill();
    }

    if (wr !== null && rd !== 0) this.x[rd] = wr;
    this.pc = next;
    this.instret++;
    const writes = wr !== null && rd !== 0;
    return {
      pc, instr: w,
      rd: writes ? rd : 0,
      wdata: writes ? wr >>> 0 : 0,
      maddr: st ? st.addr : 0,
      mwdata: st ? st.data : 0,
      wstrb: st ? st.strb : 0,
    };
  }
}

// Fields compared between DUT and ISS for every retired instruction.
export const RETIRE_FIELDS = ['pc', 'instr', 'rd', 'wdata', 'maddr', 'mwdata', 'wstrb'];

export function sameRetire(a, b) {
  return RETIRE_FIELDS.every((k) => (a[k] >>> 0) === (b[k] >>> 0));
}
