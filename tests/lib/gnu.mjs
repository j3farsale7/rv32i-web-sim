// gnu.mjs - helpers that run the GNU RISC-V toolchain as the golden reference
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const LINK_LD = join(HERE, '..', 'link.ld');

export function crossPrefix(argv = process.argv) {
  const i = argv.indexOf('--cross');
  return i >= 0 ? argv[i + 1] : 'riscv64-unknown-elf-';
}

export function haveGnu(cross) {
  try { execFileSync(cross + 'as', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

// Assemble + link + objcopy. Returns { bytes } or { error }.
export function gnuAssemble(src, cross) {
  const d = mkdtempSync(join(tmpdir(), 'rvasm-'));
  try {
    writeFileSync(join(d, 'p.s'), src);
    const run = (cmd, args) => execFileSync(cross + cmd, args, { cwd: d, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      run('as', ['-march=rv32i_zicsr', '-mabi=ilp32', '-mno-relax', '-o', 'p.o', 'p.s']);
      run('ld', ['-m', 'elf32lriscv', '--no-warn-rwx-segments', '-T', LINK_LD, '-o', 'p.elf', 'p.o']);
      run('objcopy', ['-O', 'binary', 'p.elf', 'p.bin']);
    } catch (e) {
      return { error: (e.stderr || '').toString() };
    }
    const bytes = existsSync(join(d, 'p.bin')) ? new Uint8Array(readFileSync(join(d, 'p.bin'))) : new Uint8Array(0);
    return { bytes };
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}

// Disassemble raw 32-bit words with objdump. Returns one string per word.
export function gnuDisasm(words, cross, aliases = true) {
  const d = mkdtempSync(join(tmpdir(), 'rvdis-'));
  try {
    const buf = Buffer.alloc(words.length * 4);
    words.forEach((w, i) => buf.writeUInt32LE(w >>> 0, i * 4));
    writeFileSync(join(d, 'p.bin'), buf);
    const args = ['-D', '-b', 'binary', '-m', 'riscv:rv32', ...(aliases ? [] : ['-M', 'no-aliases']), 'p.bin'];
    const out = execFileSync(cross + 'objdump', args, { cwd: d, maxBuffer: 1 << 28 }).toString();
    const res = [];
    for (const line of out.split('\n')) {
      const m = /^\s*([0-9a-f]+):\s+([0-9a-f]{8})\s+(.*)$/.exec(line);
      if (m) res.push(m[3].replace(/\s+/, ' ').trim());
    }
    return res;
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}
