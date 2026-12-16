// test_assembler.mjs - the browser assembler must match GNU as + ld byte for byte
//
//  1. every example program shipped with the site and tests/asm/*.s
//  2. random programs that exercise every instruction, pseudo-instruction
//     and directive with random operands (reproducible seeds)
//  3. invalid programs: both assemblers must reject them
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble } from '../web/js/assembler.js';
import { randomAsmProgram as randomProgram } from './lib/asmgen.mjs';
import { generateProgram } from '../web/js/progen.js';
import { gnuAssemble, crossPrefix, haveGnu } from './lib/gnu.mjs';
import { Report } from './lib/report.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const cross = crossPrefix();
const argSeeds = process.argv.indexOf('--seeds');
const SEEDS = argSeeds >= 0 ? +process.argv[argSeeds + 1] : 40;
const rep = new Report('assembler vs GNU as');

if (!haveGnu(cross)) { console.error(`GNU toolchain '${cross}as' not found`); process.exit(2); }

function hexdiff(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return `first difference at byte 0x${i.toString(16)} (ours ${a[i]}, gnu ${b[i]}), sizes ${a.length}/${b.length}`;
  return '';
}

function compare(name, src) {
  const ours = assemble(src);
  const gnu = gnuAssemble(src, cross);
  if (gnu.error) return rep.ok(false, name, 'GNU as rejected it: ' + gnu.error.split('\n')[1]);
  if (!ours.ok) return rep.ok(false, name, `line ${ours.errors[0].line}: ${ours.errors[0].message}`);
  const mine = ours.bytes.subarray(0, ours.loadSize);
  const d = hexdiff(mine, gnu.bytes);
  return rep.ok(d === '', name, d);
}

// ----------------------------------------------------- 1. directed files
const files = [
  ...readdirSync(join(ROOT, 'web/examples')).filter((f) => f.endsWith('.s')).map((f) => join(ROOT, 'web/examples', f)),
  ...readdirSync(join(ROOT, 'tests/asm')).filter((f) => f.endsWith('.s')).map((f) => join(ROOT, 'tests/asm', f)),
];
for (const f of files) compare(f.slice(ROOT.length + 1), readFileSync(f, 'utf8'));
const nDirected = files.length;

// ------------------------------------------------------ 2. random programs
const dumpIdx = process.argv.indexOf('--dump');
if (dumpIdx >= 0) { process.stdout.write(randomProgram(+process.argv[dumpIdx + 1])); process.exit(0); }
for (let s = 1; s <= SEEDS; s++) compare(`random program seed ${s}`, randomProgram(s));
// the executable random programs used by test_random.mjs
for (let s = 1; s <= 20; s++) compare(`progen seed ${s}`, generateProgram(s));

// -------------------------------------------- 3. both must reject these
const bad = [
  'addi a0, a0, 2048', 'addi a0, a0, -2049', 'slli a0, a0, 32', 'lui a0, 0x100000',
  'add a0, a1', 'add a0, a1, q9', 'frobnicate a0', 'lw a0, 4(a9)', 'beq a0, a1, nowhere',
  'csrrwi a0, cycle, 32', 'li a0', '.bogus 3',
  'x: nop\nx: nop', 'la zero, _start', 'beq a0, a1, far\n.space 5000\nfar: nop',
];
let nBad = 0;
for (const b of bad) {
  const src = `    .text\n_start:\n${b}\n`;
  const ours = assemble(src);
  const gnu = gnuAssemble(src, cross);
  // GNU relaxes a far conditional branch into a branch + jal; we report it
  // as an error instead (documented limitation), so only check ours there.
  if (b.includes('far')) rep.ok(!ours.ok, `reject '${b.split('\n')[0]}...'`);
  else rep.ok(!ours.ok && !!gnu.error, `reject '${b}'`, `ours ok=${ours.ok}, gnu error=${!!gnu.error}`);
  nBad++;
}

console.log(`checked ${nDirected} source files, ${SEEDS} random syntax programs + 20 executable random programs (~${SEEDS * 260} lines), ${nBad} invalid inputs`);
rep.finish();
