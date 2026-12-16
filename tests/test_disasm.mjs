// test_disasm.mjs - the browser disassembler must agree with GNU objdump
//
// Random instruction words are built for every RV32I/Zicsr format with
// random register, immediate and CSR fields, then disassembled by both.
// Branch/jump targets are compared as absolute addresses. A short list of
// encodings that objdump names after other extensions (pause, ntl.*, unimp)
// is skipped and counted separately.
import { disasm } from '../web/js/disasm.js';
import { gnuDisasm, crossPrefix, haveGnu } from './lib/gnu.mjs';
import { Report } from './lib/report.mjs';
import { randomWords } from './lib/wordgen.mjs';

const cross = crossPrefix();
const ci = process.argv.indexOf('--count');
const COUNT = ci >= 0 ? +process.argv[ci + 1] : 30000;
const rep = new Report('disassembler vs GNU objdump');
if (!haveGnu(cross)) { console.error(`GNU toolchain '${cross}objdump' not found`); process.exit(2); }

const words = randomWords(COUNT, 12345);

const gnu = gnuDisasm(words, cross);
rep.ok(gnu.length === words.length, 'objdump returned one line per word', `${gnu.length} vs ${words.length}`);

// objdump uses names from extensions we do not model for these encodings
const GNU_ONLY = /^(pause|ntl\.|unimp|prefetch|\.insn|c\.)/;
let skipped = 0, compared = 0, csrSkipped = 0;
const norm = (s) => s.replace(/\s*#.*$/, '').replace(/\s+/g, ' ').trim();
for (let i = 0; i < words.length; i++) {
  const g = norm(gnu[i] ?? '');
  if (GNU_ONLY.test(g)) { skipped++; continue; }
  const ours = disasm(words[i], i * 4);
  // objdump knows hundreds of CSR names (supervisor, vector, debug...).
  // We name only the CSRs this core implements and print the rest as hex.
  if (ours && ours !== g && /0x[0-9a-f]{1,3}(,|$)/.test(ours) && ours.split(/[ ,]/)[0] === g.split(/[ ,]/)[0] && /^csr/.test(g)) {
    csrSkipped++; continue;
  }
  compared++;
  rep.ok(ours === g, `word ${words[i].toString(16).padStart(8, '0')} at 0x${(i * 4).toString(16)}`, `ours '${ours}', objdump '${g}'`);
}
console.log(`compared ${compared} random instruction words; skipped ${skipped} that objdump names after other extensions and ${csrSkipped} that use CSRs outside the modelled set`);
rep.finish();
