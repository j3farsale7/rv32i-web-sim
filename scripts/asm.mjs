// asm.mjs - command-line front end for the browser assembler
//
//   node scripts/asm.mjs program.s -o program.hex [--list]
//
// Writes one 32-bit word per line (the $readmemh format used by the CPU
// repository's testbench and by build/native/cpusim). --list prints an
// address / word / disassembly / source listing.
import { readFileSync, writeFileSync } from 'node:fs';
import { assemble, toWords } from '../web/js/assembler.js';
import { disasm } from '../web/js/disasm.js';

const args = process.argv.slice(2);
const src = args.find((a) => !a.startsWith('-') && args[args.indexOf(a) - 1] !== '-o');
const out = args.includes('-o') ? args[args.indexOf('-o') + 1] : null;
if (!src) { console.error('usage: node scripts/asm.mjs program.s [-o program.hex] [--list]'); process.exit(2); }

const text = readFileSync(src, 'utf8');
const r = assemble(text);
if (!r.ok) {
  for (const e of r.errors) console.error(`${src}:${e.line}: error: ${e.message}`);
  process.exit(1);
}
const words = toWords(r.bytes);
if (out) writeFileSync(out, Array.from(words, (w) => (w >>> 0).toString(16).padStart(8, '0')).join('\n') + '\n');
if (args.includes('--list')) {
  const lines = text.split(/\r?\n/);
  for (const [addr, line] of [...r.lineOfAddr].sort((a, b) => a[0] - b[0])) {
    const w = words[addr >>> 2];
    console.log(`${addr.toString(16).padStart(8, '0')}  ${w.toString(16).padStart(8, '0')}  ${(disasm(w, addr) ?? '?').padEnd(28)} ${String(line).padStart(4)}: ${lines[line - 1].trim()}`);
  }
}
const s = r.sections;
console.error(`${src}: text ${s.text.size} B, rodata ${s.rodata.size} B, data ${s.data.size} B, bss ${s.bss.size} B${out ? ', wrote ' + out : ''}`);
