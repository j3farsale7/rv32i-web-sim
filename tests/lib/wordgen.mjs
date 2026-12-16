// wordgen.mjs - random valid RV32I/Zicsr instruction words for every format
import { rng } from './report.mjs';

export function randomWords(count, seed) {
  const R = rng(seed);
  const f = (bits) => R.u32() & ((1 << bits) - 1);
  const words = [];
  const gens = [
    () => (f(20) << 12) | (f(5) << 7) | 0x37,                                   // LUI
    () => (f(20) << 12) | (f(5) << 7) | 0x17,                                   // AUIPC
    () => (f(20) << 12) | (f(5) << 7) | 0x6F,                                   // JAL
    () => (f(12) << 20) | (f(5) << 15) | (f(5) << 7) | 0x67,                    // JALR
    () => (f(7) << 25) | (f(10) << 15) | (R.pick([0, 1, 4, 5, 6, 7]) << 12) | (f(5) << 7) | 0x63,
    () => (f(17) << 15) | (R.pick([0, 1, 2, 4, 5]) << 12) | (f(5) << 7) | 0x03,
    () => (f(7) << 25) | (f(10) << 15) | (R.pick([0, 1, 2]) << 12) | (f(5) << 7) | 0x23,
    () => (f(17) << 15) | (R.pick([0, 2, 3, 4, 6, 7]) << 12) | (f(5) << 7) | 0x13,
    () => (R.pick([0, 0x20]) << 25) | (f(10) << 15) | (5 << 12) | (f(5) << 7) | 0x13,
    () => (f(10) << 15) | (1 << 12) | (f(5) << 7) | 0x13,
    () => { const k = R.int(0, 9); const t = [[0, 0], [0x20, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0x20, 5], [0, 6], [0, 7]][k];
            return (t[0] << 25) | (f(10) << 15) | (t[1] << 12) | (f(5) << 7) | 0x33; },
    () => (f(8) << 20) | 0x0F,                                                  // FENCE
    () => R.pick([0x00000073, 0x00100073]),
    () => { const csr = R.chance(0.5) ? R.pick([0xC00, 0xC01, 0xC02, 0xC80, 0xC81, 0xC82, 0xB00, 0x300, 0x341, 0xF14, 0xC03]) : f(12);
            return (csr << 20) | (f(5) << 15) | (R.pick([1, 2, 3, 5, 6, 7]) << 12) | (f(5) << 7) | 0x73; },
    // zero-register heavy variants so the alias paths are covered
    () => (f(12) << 20) | (0 << 15) | (0 << 12) | (f(5) << 7) | 0x13,
    () => (f(7) << 25) | (f(5) << 20) | (0 << 15) | (R.pick([0, 1, 4, 5]) << 12) | (f(5) << 7) | 0x63,
    () => (f(7) << 25) | (0 << 20) | (f(5) << 15) | (R.pick([0, 1, 4, 5]) << 12) | (f(5) << 7) | 0x63,
  ];
  for (let i = 0; i < count; i++) words.push(R.pick(gens)() >>> 0);
  return words;
}
