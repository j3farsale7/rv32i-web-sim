// ---------------------------------------------------------------------------
// disasm.js - RV32I + Zicsr disassembler
//
// Output follows GNU objdump's default style (aliases such as li, mv, j,
// ret, beqz, csrr, rdcycle) so the test suite can compare it against
// riscv64-unknown-elf-objdump on random instruction words.
// ---------------------------------------------------------------------------
import { ABI_NAMES, CSR_NAMES } from './assembler.js';

const CSR_BY_NUM = Object.fromEntries(Object.entries(CSR_NAMES).map(([k, v]) => [v, k]));
const r = (i) => ABI_NAMES[i];
const hex = (v) => '0x' + (v >>> 0).toString(16);
const sext = (v, bits) => (v << (32 - bits)) >> (32 - bits);

export function immI(w) { return w >> 20; }
export function immS(w) { return ((w >> 25) << 5) | ((w >>> 7) & 0x1F); }
export function immB(w) {
  return sext(((w >>> 31) << 12) | (((w >>> 7) & 1) << 11) | (((w >>> 25) & 0x3F) << 5) | (((w >>> 8) & 0xF) << 1), 13);
}
export function immJ(w) {
  return sext(((w >>> 31) << 20) | (((w >>> 12) & 0xFF) << 12) | (((w >>> 20) & 1) << 11) | (((w >>> 21) & 0x3FF) << 1), 21);
}

const csrName = (n) => CSR_BY_NUM[n] ?? hex(n);

// Returns "mnemonic operands" or null if the word is not a valid RV32I/Zicsr
// instruction. `pc` is used to print absolute branch/jump targets.
export function disasm(w, pc = 0) {
  w >>>= 0;
  const op = w & 0x7F, rd = (w >>> 7) & 0x1F, f3 = (w >>> 12) & 7;
  const rs1 = (w >>> 15) & 0x1F, rs2 = (w >>> 20) & 0x1F, f7 = w >>> 25;
  switch (op) {
    case 0x37: return `lui ${r(rd)},${hex(w >>> 12)}`;
    case 0x17: return `auipc ${r(rd)},${hex(w >>> 12)}`;
    case 0x6F: {
      const t = hex(pc + immJ(w));
      if (rd === 0) return `j ${t}`;
      if (rd === 1) return `jal ${t}`;
      return `jal ${r(rd)},${t}`;
    }
    case 0x67: {
      if (f3 !== 0) return null;
      const im = immI(w);
      if (rd === 0 && rs1 === 1 && im === 0) return 'ret';
      if (rd === 0) return im === 0 ? `jr ${r(rs1)}` : `jr ${im}(${r(rs1)})`;
      if (rd === 1) return im === 0 ? `jalr ${r(rs1)}` : `jalr ${im}(${r(rs1)})`;
      return `jalr ${r(rd)},${im}(${r(rs1)})`;
    }
    case 0x63: {
      const t = hex(pc + immB(w));
      const names = ['beq', 'bne', null, null, 'blt', 'bge', 'bltu', 'bgeu'];
      const n = names[f3];
      if (!n) return null;
      // objdump's alias priority when both registers are x0: bltz, blez
      if (n === 'blt' && rs2 === 0) return `bltz ${r(rs1)},${t}`;
      if (n === 'blt' && rs1 === 0) return `bgtz ${r(rs2)},${t}`;
      if (n === 'bge' && rs1 === 0) return `blez ${r(rs2)},${t}`;
      if (rs2 === 0) {
        const z = { beq: 'beqz', bne: 'bnez', blt: 'bltz', bge: 'bgez' }[n];
        if (z) return `${z} ${r(rs1)},${t}`;
      }
      return `${n} ${r(rs1)},${r(rs2)},${t}`;
    }
    case 0x03: {
      const n = ['lb', 'lh', 'lw', null, 'lbu', 'lhu', null, null][f3];
      return n ? `${n} ${r(rd)},${immI(w)}(${r(rs1)})` : null;
    }
    case 0x23: {
      const n = ['sb', 'sh', 'sw', null, null, null, null, null][f3];
      return n ? `${n} ${r(rs2)},${immS(w)}(${r(rs1)})` : null;
    }
    case 0x13: {
      const im = immI(w);
      if (f3 === 1 || f3 === 5) {
        const sh = rs2;
        if (f3 === 1 && f7 === 0) return `slli ${r(rd)},${r(rs1)},${hex(sh)}`;
        if (f3 === 5 && f7 === 0) return `srli ${r(rd)},${r(rs1)},${hex(sh)}`;
        if (f3 === 5 && f7 === 0x20) return `srai ${r(rd)},${r(rs1)},${hex(sh)}`;
        return null;
      }
      if (f3 === 0) {
        if (rd === 0 && rs1 === 0 && im === 0) return 'nop';
        if (rs1 === 0) return `li ${r(rd)},${im}`;
        if (im === 0) return `mv ${r(rd)},${r(rs1)}`;
        return `addi ${r(rd)},${r(rs1)},${im}`;
      }
      if (f3 === 3 && im === 1) return `seqz ${r(rd)},${r(rs1)}`;
      if (f3 === 4 && im === -1) return `not ${r(rd)},${r(rs1)}`;
      const n = [null, null, 'slti', 'sltiu', 'xori', null, 'ori', 'andi'][f3];
      return `${n} ${r(rd)},${r(rs1)},${im}`;
    }
    case 0x33: {
      let n = null;
      if (f7 === 0) n = ['add', 'sll', 'slt', 'sltu', 'xor', 'srl', 'or', 'and'][f3];
      else if (f7 === 0x20) n = { 0: 'sub', 5: 'sra' }[f3] ?? null;
      if (!n) return null;
      if (n === 'sub' && rs1 === 0) return `neg ${r(rd)},${r(rs2)}`;
      if (n === 'sltu' && rs1 === 0) return `snez ${r(rd)},${r(rs2)}`;
      if (n === 'slt' && rs2 === 0) return `sltz ${r(rd)},${r(rs1)}`;
      if (n === 'slt' && rs1 === 0) return `sgtz ${r(rd)},${r(rs2)}`;
      return `${n} ${r(rd)},${r(rs1)},${r(rs2)}`;
    }
    case 0x0F: {
      if (f3 !== 0) return null;
      const set = (b) => (b & 8 ? 'i' : '') + (b & 4 ? 'o' : '') + (b & 2 ? 'r' : '') + (b & 1 ? 'w' : '');
      const pred = (w >>> 24) & 0xF, succ = (w >>> 20) & 0xF;
      if (pred === 0xF && succ === 0xF) return 'fence';
      return `fence ${set(pred) || 'unknown'},${set(succ) || 'unknown'}`;
    }
    case 0x73: {
      if (f3 === 0) {
        if (w === 0x00000073) return 'ecall';
        if (w === 0x00100073) return 'ebreak';
        return null;
      }
      if (f3 === 4) return null;
      const csr = w >>> 20, cn = csrName(csr);
      const isImm = f3 >= 5, src = isImm ? String(rs1) : r(rs1);
      const base = ['', 'csrrw', 'csrrs', 'csrrc', '', 'csrrwi', 'csrrsi', 'csrrci'][f3];
      if (f3 === 2 && rs1 === 0) {
        const rdc = { 0xC00: 'rdcycle', 0xC01: 'rdtime', 0xC02: 'rdinstret', 0xC80: 'rdcycleh', 0xC81: 'rdtimeh', 0xC82: 'rdinstreth' }[csr];
        if (rdc) return `${rdc} ${r(rd)}`;
        return `csrr ${r(rd)},${cn}`;
      }
      if (rd === 0) {
        const p = { 1: 'csrw', 2: 'csrs', 3: 'csrc', 5: 'csrwi', 6: 'csrsi', 7: 'csrci' }[f3];
        return `${p} ${cn},${src}`;
      }
      return `${base} ${r(rd)},${cn},${src}`;
    }
    default:
      return null;
  }
}
