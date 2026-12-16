// asmgen.mjs - random assembly programs covering every instruction,
// pseudo-instruction and directive (syntax coverage, not meant to run)
import { ABI_NAMES, CSR_NAMES } from '../../web/js/assembler.js';
import { rng } from './report.mjs';

const R3 = ['add', 'sub', 'sll', 'slt', 'sltu', 'xor', 'srl', 'sra', 'or', 'and'];
const I3 = ['addi', 'slti', 'sltiu', 'xori', 'ori', 'andi'];
const SH = ['slli', 'srli', 'srai'];
const LD = ['lb', 'lh', 'lw', 'lbu', 'lhu'];
const STO = ['sb', 'sh', 'sw'];
const BR = ['beq', 'bne', 'blt', 'bge', 'bltu', 'bgeu', 'bgt', 'ble', 'bgtu', 'bleu'];
const BRZ = ['beqz', 'bnez', 'blez', 'bgez', 'bltz', 'bgtz'];
const P2 = ['mv', 'not', 'neg', 'seqz', 'snez', 'sltz', 'sgtz'];
const CSRR = ['csrrw', 'csrrs', 'csrrc'];
const CSRI = ['csrrwi', 'csrrsi', 'csrrci'];
const CSRP = ['csrw', 'csrs', 'csrc'];
const CSRPI = ['csrwi', 'csrsi', 'csrci'];
const RD = ['rdcycle', 'rdcycleh', 'rdtime', 'rdtimeh', 'rdinstret', 'rdinstreth'];
const csrNames = Object.keys(CSR_NAMES);

export function randomAsmProgram(seed) {
  const r = rng(seed);
  const reg = () => (r.chance(0.5) ? 'x' + r.int(0, 31) : r.pick([...ABI_NAMES, 'fp']));
  const num = (lo, hi) => {
    const v = r.int(0, hi - lo) + lo;
    const f = r.int(0, 3);
    if (f === 0 && v >= 0) return '0x' + v.toString(16);
    if (f === 1 && v < 0) return '-0x' + (-v).toString(16);
    return String(v);
  };
  const i12 = () => num(-2048, 2047);
  const csr = () => (r.chance(0.6) ? r.pick(csrNames) : num(0, 4095));
  const lines = ['    .text', '    .globl _start', '_start:'];
  const labels = [];
  const N = 250;
  for (let i = 0; i < N; i++) if (r.chance(0.08)) labels.push(`L${i}`);
  labels.push('_start');
  const lab = () => r.pick(labels);
  let local = 0;
  for (let i = 0; i < N; i++) {
    if (labels.includes(`L${i}`)) lines.push(`L${i}:`);
    if (r.chance(0.03)) { lines.push('1:'); local++; }
    const k = r.int(0, 21);
    let s;
    switch (k) {
      case 0: s = `${r.pick(R3)} ${reg()}, ${reg()}, ${reg()}`; break;
      case 1: s = `${r.pick(I3)} ${reg()}, ${reg()}, ${i12()}`; break;
      case 2: s = `${r.pick(SH)} ${reg()}, ${reg()}, ${num(0, 31)}`; break;
      case 3: s = `${r.pick(LD)} ${reg()}, ${r.chance(0.2) ? '' : i12()}(${reg()})`; break;
      case 4: s = `${r.pick(STO)} ${reg()}, ${i12()}(${reg()})`; break;
      case 5: s = `${r.pick(BR)} ${reg()}, ${reg()}, ${lab()}`; break;
      case 6: s = `${r.pick(BRZ)} ${reg()}, ${lab()}`; break;
      case 7: s = `lui ${reg()}, ${num(0, 0xFFFFF)}`; break;
      case 8: s = `auipc ${reg()}, ${num(0, 0xFFFFF)}`; break;
      case 9: s = r.pick([`jal ${lab()}`, `jal ${reg()}, ${lab()}`, `j ${lab()}`]); break;
      case 10: s = r.pick([`jalr ${reg()}`, `jalr ${reg()}, ${i12()}(${reg()})`, `jr ${reg()}`, 'ret']); break;
      case 11: {
        const v = r.pick([r.int(-2048, 2047), r.u32() | 0, (r.u32() & 0xFFFFF000) | 0, r.u32() >>> 0]);
        s = `li ${reg()}, ${r.chance(0.5) ? v : '0x' + (v >>> 0).toString(16)}`; break;
      }
      case 12: s = `la ${r.pick(['a0', 'x5', 's11', 'ra'])}, ${r.pick([lab(), 'buf', 'msg', 'tbl'])}`; break;
      case 13: s = `${r.pick(P2)} ${reg()}, ${reg()}`; break;
      case 14: s = `${r.pick(CSRR)} ${reg()}, ${csr()}, ${reg()}`; break;
      case 15: s = `${r.pick(CSRI)} ${reg()}, ${csr()}, ${num(0, 31)}`; break;
      case 16: s = r.pick([`csrr ${reg()}, ${csr()}`, `${r.pick(CSRP)} ${csr()}, ${reg()}`, `${r.pick(CSRPI)} ${csr()}, ${num(0, 31)}`]); break;
      case 17: s = `${r.pick(RD)} ${reg()}`; break;
      case 18: s = r.pick(['nop', 'ecall', 'ebreak', 'fence', 'fence rw, rw', 'fence iorw, ow', 'fence r, w']); break;
      case 19: s = local ? `${r.pick(['beqz a0,', 'j', 'bnez t1,'])} 1b` : 'nop'; break;
      case 20: s = r.pick([`call ${lab()}`, `tail ${lab()}`]); break;
      case 21: s = `addi ${reg()}, ${reg()}, %lo(${r.pick(['buf', 'msg', '0x12345fff'])})`; break;
    }
    lines.push('    ' + s + (r.chance(0.1) ? '   # comment' : ''));
  }
  lines.push('1:  j 1b');
  lines.push('    .section .rodata');
  lines.push('msg: .asciz "hello\\n\\tworld", "x"');
  lines.push('    .string "a\\"b"');
  lines.push('    .p2align 2');
  lines.push(`tbl: .word ${r.u32() >>> 0}, -1, msg, buf+4, 0b1011`);
  lines.push('    .data');
  lines.push(`    .byte ${r.int(0, 255)}, -1, 'A'`);
  lines.push(`    .half ${r.int(0, 65535)}, 0x7fff`);
  lines.push('    .align 3');
  lines.push(`buf: .space 16`);
  lines.push(`    .zero ${r.int(1, 9)}`);
  lines.push('    .balign 4');
  lines.push(`    .word ${r.int(0, 1000)} * 4 + (1 << 8)`);
  lines.push('    .equ K, 3 + 4*2');
  lines.push('    .word K');
  return lines.join('\n') + '\n';
}
