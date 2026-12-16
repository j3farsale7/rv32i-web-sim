// ---------------------------------------------------------------------------
// progen.js - constrained-random RV32I program generator
//
// Produces assembly text that always terminates and reports PASS, while
// stressing the pipeline: back-to-back dependencies (forwarding), loads
// followed by their consumer (load-use stalls), forward branches, short
// counted loops (predictor training), jumps and calls, stores and loads of
// every width, CSR counter reads. Correctness is not encoded in the program:
// it comes from comparing every retired instruction with the ISS.
//
// Used by the test suite (thousands of seeds) and by the "Random program"
// button on the page.
// ---------------------------------------------------------------------------

function rng(seed) {
  let s = (seed >>> 0) || 0x9e3779b9;
  const next = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
  next();
  return {
    u32: next,
    int: (lo, hi) => lo + (next() % (hi - lo + 1)),
    pick: (a) => a[next() % a.length],
    chance: (p) => next() / 4294967296 < p,
  };
}

// Registers the generator may overwrite. Reserved: x0, s0 (data base),
// s1 (loop counter), ra (calls), t6 (exit address).
const DST = ['t0', 't1', 't2', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7',
  's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 't3', 't4', 't5', 'gp', 'tp', 'sp'];
const SRC = [...DST, 'zero', 's0', 's1', 'ra'];
const R_OPS = ['add', 'sub', 'sll', 'slt', 'sltu', 'xor', 'srl', 'sra', 'or', 'and'];
const I_OPS = ['addi', 'slti', 'sltiu', 'xori', 'ori', 'andi'];
const SH_OPS = ['slli', 'srli', 'srai'];
const BR_OPS = ['beq', 'bne', 'blt', 'bge', 'bltu', 'bgeu'];
const LOADS = [['lb', 1], ['lbu', 1], ['lh', 2], ['lhu', 2], ['lw', 4]];
const STORES = [['sb', 1], ['sh', 2], ['sw', 4]];
const CSRS = ['cycle', 'instret', 'hpmcounter3', 'hpmcounter4', 'hpmcounter5', 'cycleh', 'mcycle', 'minstret', 'mscratch'];

export function generateProgram(seed, { length = 300, bufBytes = 256 } = {}) {
  const r = rng(seed);
  const out = [];
  const emit = (s) => out.push('    ' + s);
  let label = 0;
  const recent = [];                          // recently written registers
  const dst = () => {
    const d = r.pick(DST);
    recent.unshift(d); if (recent.length > 3) recent.pop();
    return d;
  };
  // Prefer just-written registers to create forwarding and load-use hazards
  const src = () => (recent.length && r.chance(0.55) ? r.pick(recent) : r.pick(SRC));
  const imm12 = () => r.pick([r.int(-2048, 2047), r.int(-16, 16), 0, -1, 2047, -2048]);
  const memOff = (size) => r.int(0, bufBytes / size - 1) * size;

  out.push(`# random program, seed ${seed}`);
  out.push('    .text', '    .globl _start', '_start:');
  emit('la   s0, buf');
  emit('li   s1, 0');
  for (const d of DST) emit(`li   ${d}, ${r.chance(0.3) ? r.int(-50, 50) : r.u32() | 0}`);

  const simple = () => {
    const k = r.int(0, 9);
    if (k <= 2) emit(`${r.pick(R_OPS)} ${dst()}, ${src()}, ${src()}`);
    else if (k <= 4) emit(`${r.pick(I_OPS)} ${dst()}, ${src()}, ${imm12()}`);
    else if (k === 5) emit(`${r.pick(SH_OPS)} ${dst()}, ${src()}, ${r.int(0, 31)}`);
    else if (k === 6) emit(`${r.pick(['lui', 'auipc'])} ${dst()}, ${r.int(0, 0xFFFFF)}`);
    else if (k === 7) { const [op, sz] = r.pick(LOADS); emit(`${op} ${dst()}, ${memOff(sz)}(s0)`); }
    else if (k === 8) { const [op, sz] = r.pick(STORES); emit(`${op} ${src()}, ${memOff(sz)}(s0)`); }
    else {
      // load immediately followed by a consumer: guaranteed load-use stall
      const [op, sz] = r.pick(LOADS);
      const d = dst();
      emit(`${op} ${d}, ${memOff(sz)}(s0)`);
      emit(`${r.pick(R_OPS)} ${dst()}, ${d}, ${src()}`);
    }
  };

  let n = 0;
  while (n < length) {
    const k = r.int(0, 19);
    if (k < 12) { simple(); n++; continue; }
    if (k < 15) {                             // forward branch over 0-4 instructions
      const L = `F${label++}`;
      emit(`${r.pick(BR_OPS)} ${src()}, ${src()}, ${L}`);
      const m = r.int(0, 4);
      for (let i = 0; i < m; i++) simple();
      out.push(`${L}:`);
      n += m + 1; continue;
    }
    if (k < 17) {                             // counted loop: trains the predictor
      const L = `L${label++}`;
      const iters = r.int(1, 12);
      emit(`li   s1, ${iters}`);
      out.push(`${L}:`);
      const m = r.int(1, 5);
      for (let i = 0; i < m; i++) simple();
      if (r.chance(0.3)) {                    // data-dependent inner skip
        const S = `S${label++}`;
        emit(`andi t5, s1, ${r.int(1, 3)}`);
        emit(`beqz t5, ${S}`);
        simple();
        out.push(`${S}:`);
      }
      emit('addi s1, s1, -1');
      emit(`bnez s1, ${L}`);
      n += m + 3; continue;
    }
    if (k === 17) {                           // jump forward
      const L = `J${label++}`;
      const how = r.int(0, 2);
      if (how === 0) emit(`j    ${L}`);
      else if (how === 1) emit(`jal  ${L}`);
      else {
        // indirect jump; an odd offset checks that JALR clears bit 0
        emit(`la   t5, ${L}`);
        emit(`jalr ${r.pick(['zero', 'ra'])}, ${r.pick([0, 1])}(t5)`);
      }
      simple();
      out.push(`${L}:`);
      n += 2; continue;
    }
    if (k === 18) {                           // call a leaf function
      emit(r.pick(['call leaf', 'jal  leaf']));
      n++; continue;
    }
    emit(`csrr ${dst()}, ${r.pick(CSRS)}`);   // counter read
    n++;
  }

  emit('li   t6, 0x10000004');
  emit('li   t5, 1');
  emit('sw   t5, 0(t6)');
  out.push('1:  j    1b');
  out.push('', 'leaf:');
  for (let i = 0; i < 3; i++) emit(`${r.pick(R_OPS)} ${r.pick(['a0', 'a1', 't0'])}, ${r.pick(SRC)}, ${r.pick(SRC)}`);
  emit('ret');
  out.push('', '    .data', '    .p2align 2', 'buf:');
  for (let i = 0; i < bufBytes / 4; i++) if (i % 8 === 0) out.push('    .word ' + Array.from({ length: 8 }, () => r.u32() >>> 0).join(', '));
  return out.join('\n') + '\n';
}
