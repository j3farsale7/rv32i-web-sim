// mutation.mjs - "who tests the tests?"
//
// Injects one realistic bug at a time into a scratch copy of
//   * the RTL                 (rebuilt natively with Verilator)
//   * the assembler           (checked against GNU as)
//   * the disassembler        (checked against GNU objdump)
//   * the reference ISS       (checked in lock-step with the real CPU)
// and requires the test suite to detect every one. A surviving mutant
// would mean a hole in the verification.
//
//   node tests/mutation.mjs [--only rtl|asm|disasm|iss] [--report build/mutation.md]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, cpSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assemble, toWords } from '../web/js/assembler.js';
import { generateProgram } from '../web/js/progen.js';
import { Cpu } from '../web/js/cpu.js';
import { crossPrefix, gnuAssemble, gnuDisasm } from './lib/gnu.mjs';
import { randomAsmProgram } from './lib/asmgen.mjs';
import { randomWords } from './lib/wordgen.mjs';
import { buildRiscvTest, wordsToHex, ROOT } from './lib/run.mjs';

const cross = crossPrefix();
const argv = process.argv;
const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null;
const reportPath = argv.includes('--report') ? argv[argv.indexOf('--report') + 1] : null;
const golden = JSON.parse(readFileSync(join(ROOT, 'tests/golden_cycles.json'), 'utf8'));

// [name, file, original text, mutated text]
const RTL = [
  ['no EX/MEM forwarding (operand A)', 'forwarding_unit.v', 'mem_rd == ex_rs1)      fwd_a = `FWD_EXMEM;', 'mem_rd == ex_rs1)      fwd_a = `FWD_REG;'],
  ['no MEM/WB forwarding (operand B)', 'forwarding_unit.v', 'wb_rd == ex_rs2)    fwd_b = `FWD_MEMWB;', 'wb_rd == ex_rs2)    fwd_b = `FWD_REG;'],
  ['forwarding priority inverted', 'forwarding_unit.v', "if (mem_reg_write && mem_rd != 5'd0 && mem_rd == ex_rs1)",
    "if (mem_reg_write && mem_rd != 5'd0 && mem_rd == ex_rs1 && !(wb_reg_write && wb_rd == ex_rs1))"],
  ['x0 forwarded as a live value', 'forwarding_unit.v', "if (mem_reg_write && mem_rd != 5'd0 && mem_rd == ex_rs1)", 'if (mem_reg_write && mem_rd == ex_rs1)'],
  ['load-use interlock removed', 'hazard_unit.v', 'wire load_use = ex_valid && ex_mem_read', "wire load_use = 1'b0 && ex_mem_read"],
  ['interlock ignores rs2', 'hazard_unit.v', '(id_uses_rs2 && id_rs2 == ex_rd)', "1'b0"],
  ['no flush of IF/ID on mispredict', 'hazard_unit.v', 'assign flush_id = ex_mispredict;', "assign flush_id = 1'b0;"],
  ['no bubble into ID/EX on mispredict', 'hazard_unit.v', 'assign flush_ex = ex_mispredict | load_use;', 'assign flush_ex = load_use;'],
  ['register-file write-through bypass removed', 'regfile.v', '(we && wa == ra1)         ? wd    : regs[ra1]', 'regs[ra1]'],
  ['SRA behaves like SRL', 'alu.v', '`ALU_SRA:   y = $signed(a) >>> shamt;', '`ALU_SRA:   y = a >> shamt;'],
  ['BLT compares unsigned', 'branch_unit.v', '`F3_BLT:  taken = ($signed(a) <  $signed(b));', '`F3_BLT:  taken = (a < b);'],
  ['LH zero-extends', 'lsu.v', '3\'b001:  load_data = {{16{half_sel[15]}}, half_sel};', "3'b001:  load_data = {16'b0, half_sel};"],
  ['SB writes wrong byte lane', 'lsu.v', "wstrb = 4'b0001 << addr_lo;", "wstrb = 4'b0001;"],
  ['JALR does not clear bit 0', 'core.v', "(ex_rs1_val + idex_imm) & ~32'd1;", '(ex_rs1_val + idex_imm);'],
  ['mispredict check only on branches', 'core.v', 'assign ex_mispredict  = idex_valid && (ex_actual_next != idex_pred_next);',
    'assign ex_mispredict  = idex_valid && idex_is_branch && (ex_actual_next != idex_pred_next);'],
  ['predictor never predicts taken', 'branch_predictor.v', 'assign pred_taken  = (ENABLE != 0) && hit && ctr[l_idx][1];', "assign pred_taken  = 1'b0;"],
  ['predictor: stale target on BTB hit', 'branch_predictor.v', 'target[u_idx] <= upd_target;', 'if (!u_hit) target[u_idx] <= upd_target;'],
];

const ASM = [
  ['li: high part not rounded for negative low part', 'assembler.js', 'const hi = ((v - lo) >>> 12) & 0xFFFFF;', 'const hi = (v >>> 12) & 0xFFFFF;'],
  ['B-type: offset bit 11 dropped', 'assembler.js', '(((off >> 11) & 1) << 7) | OPC.BRANCH', 'OPC.BRANCH'],
  ['J-type: offset bits 19:12 misplaced', 'assembler.js', '(((off >> 12) & 0xFF) << 12)', '(((off >> 12) & 0x7F) << 12)'],
  ['S-type: immediate high bits shifted wrong', 'assembler.js', '((((imm >> 5) & 0x7F) << 25)', '((((imm >> 4) & 0x7F) << 25)'],
  ['local label 1b resolves to the oldest definition', 'assembler.js', "for (const l of cands) if (l.order < here) best = l;", "for (const l of cands) if (l.order < here) { best = l; break; }"],
  ['.asciz without terminating NUL', 'assembler.js', "if (st.op !== '.ascii') put8(p++, 0);", 'if (false) put8(p++, 0);'],
  ['sections ignore alignment', 'assembler.js', 'addr = Math.ceil(addr / align[s]) * align[s];', 'addr = addr;'],
  ['bgt does not swap its operands', 'assembler.js', "case 'bgt': need(3); return [encB(4, reg(o[1]), reg(o[0]), brOff(o[2]))];", "case 'bgt': need(3); return [encB(4, reg(o[0]), reg(o[1]), brOff(o[2]))];"],
  ['la uses %hi without rounding', 'assembler.js', 'return { hi: ((off - lo) >>> 12) & 0xFFFFF, lo };', 'return { hi: (off >>> 12) & 0xFFFFF, lo };'],
];

const DIS = [
  ['bgtz and bltz swapped', 'disasm.js', "if (n === 'blt' && rs1 === 0) return `bgtz ${r(rs2)},${t}`;", "if (n === 'blt' && rs1 === 0) return `bltz ${r(rs2)},${t}`;"],
  ['S-type immediate low bits wrong', 'disasm.js', '((w >>> 7) & 0x1F)', '((w >>> 8) & 0x1F)'],
  ['srai printed as srli', 'disasm.js', "if (f3 === 5 && f7 === 0x20) return `srai", "if (f3 === 5 && f7 === 0x20) return `srli"],
  ['J-type immediate bit 11 lost', 'disasm.js', '(((w >>> 20) & 1) << 11)', '0'],
  ['csrrc decoded as csrrs', 'disasm.js', "['', 'csrrw', 'csrrs', 'csrrc',", "['', 'csrrw', 'csrrs', 'csrrs',"],
];

const ISS = [
  ['SRA implemented as SRL', 'iss.js', 'else if (f7 === 0x20 && f3 === 5) wr = a >> sh;', 'else if (f7 === 0x20 && f3 === 5) wr = a >>> sh;'],
  ['BLTU compares signed', 'iss.js', 'case 6: t = (a >>> 0) < (b >>> 0); break;', 'case 6: t = a < b; break;'],
  ['LB zero-extends', 'iss.js', 'case 0: wr = ((word >>> sh) << 24) >> 24; break;', 'case 0: wr = (word >>> sh) & 0xFF; break;'],
  ['JALR keeps bit 0', 'iss.js', 'next = ((a + iImm) & ~1) >>> 0;', 'next = (a + iImm) >>> 0;'],
  ['AUIPC ignores the PC', 'iss.js', 'case 0x17: wr = (pc + (w & 0xFFFFF000)) | 0; break;', 'case 0x17: wr = w & 0xFFFFF000; break;'],
  ['x0 writable', 'iss.js', 'if (wr !== null && rd !== 0) this.x[rd] = wr;', 'if (wr !== null) this.x[rd] = wr;'],
  ['SLTIU compares signed', 'iss.js', 'case 3: wr = (a >>> 0) < (iImm >>> 0) ? 1 : 0; break;', 'case 3: wr = a < iImm ? 1 : 0; break;'],
];

// ------------------------------------------------------------ test inputs
const exDir = join(ROOT, 'web/examples');
const exampleSrc = readdirSync(exDir).filter((f) => f.endsWith('.s')).sort().map((f) => [f, readFileSync(join(exDir, f), 'utf8')]);
const programs = exampleSrc.map(([f, s]) => [f, toWords(assemble(s).bytes)]);
for (const t of readdirSync(join(ROOT, 'tests/riscv-tests/isa/rv32ui')).map((f) => f.replace(/\.S$/, '')).filter((t) => !['fence_i', 'ma_data'].includes(t)).sort())
  programs.push(['rv32ui-' + t, buildRiscvTest(t, cross).words]);
for (let s = 1; s <= 40; s++) programs.push([`random seed ${s}`, toWords(assemble(generateProgram(s)).bytes)]);

function patched(file, dir, from, to) {
  const p = join(dir, file);
  const src = readFileSync(p, 'utf8');
  if (!src.includes(from)) throw new Error(`mutation anchor not found in ${file}: ${from}`);
  writeFileSync(p, src.replace(from, to));
}

// ------------------------------------------------------------- detectors
// RTL: rebuild the native simulator from mutated RTL, run every program,
// check the trace against the ISS and the cycle counts against golden.
async function detectRtl(dir) {
  const { LockstepChecker } = await import('../web/js/lockstep.js');
  const exe = join(dir, 'cpusim');
  execFileSync('make', ['-s', '-C', ROOT, `B=${join(dir, 'b')}`, `RTL_DIR=${join(dir, 'rtl')}`, `NATIVE_OUT=${exe}`, 'native-mut'], { stdio: 'pipe' });
  for (const [name, words] of programs) {
    for (const bp of [true, false]) {
      writeFileSync(join(dir, 'p.hex'), wordsToHex(words));
      let out;
      try { out = execFileSync(exe, ['--quiet', '--max', '3000000', '--trace', join(dir, 't.txt'), ...(bp ? [] : ['--nobp']), join(dir, 'p.hex')]).toString(); }
      catch (e) { out = e.stdout.toString(); }
      const res = /RESULT: (\S+)/.exec(out)[1];
      if (res !== 'PASS') return `${name} (${res.toLowerCase()})`;
      const chk = new LockstepChecker(words);
      const recs = readFileSync(join(dir, 't.txt'), 'utf8').trim().split('\n').map((l) => {
        const f = l.split(' ');
        return { pc: parseInt(f[0], 16), instr: parseInt(f[1], 16), rd: +f[2], wdata: parseInt(f[3], 16), maddr: parseInt(f[4], 16), mwdata: parseInt(f[5], 16), wstrb: parseInt(f[6], 16) };
      });
      if (!chk.check(recs)) return `${name} (lock-step: ${chk.divergence.message})`;
      const g = golden[`${name}/${bp ? 'bp' : 'nobp'}`];
      const m = /cycles=(\d+)/.exec(out);
      if (g && +m[1] !== g.cycles) return `${name} (cycle count ${m[1]}, expected ${g.cycles})`;
    }
  }
  return null;
}

// Assembler: compare the mutated assembler with GNU as.
const asmInputs = [...exampleSrc, ...readdirSync(join(ROOT, 'tests/asm')).map((f) => [f, readFileSync(join(ROOT, 'tests/asm', f), 'utf8')])];
for (let s = 1; s <= 8; s++) asmInputs.push([`random syntax seed ${s}`, randomAsmProgram(s)]);
const asmGolden = asmInputs.map(([n, src]) => [n, src, gnuAssemble(src, cross).bytes]);
async function detectAsm(dir) {
  const { assemble: asm } = await import(pathToFileURL(join(dir, 'js/assembler.js')) + '?v=' + Math.random());
  for (const [n, src, gold] of asmGolden) {
    const a = asm(src);
    if (!a.ok) return `${n} (rejected: ${a.errors[0].message})`;
    const b = a.bytes.subarray(0, a.loadSize);
    if (b.length !== gold.length || b.some((x, i) => x !== gold[i])) return `${n} (differs from GNU as)`;
  }
  return null;
}

const disWords = randomWords(6000, 777);
const disGolden = gnuDisasm(disWords, cross).map((g) => g.replace(/\s*#.*$/, '').replace(/\s+/g, ' ').trim());
async function detectDis(dir) {
  const { disasm: dis } = await import(pathToFileURL(join(dir, 'js/disasm.js')) + '?v=' + Math.random());
  for (let i = 0; i < disWords.length; i++) {
    const g = disGolden[i];
    if (/^(pause|ntl\.|unimp|prefetch)/.test(g) || /^csr/.test(g)) {
      // CSR names outside the modelled set are printed differently on purpose
      const o = dis(disWords[i], i * 4);
      if (/^csr/.test(g) && o !== g && /0x[0-9a-f]+/.test(o) && o.split(' ')[0] === g.split(' ')[0]) continue;
      if (!/^csr/.test(g)) continue;
    }
    if (dis(disWords[i], i * 4) !== g) return `word ${disWords[i].toString(16)} (objdump: ${g})`;
  }
  return null;
}

const cpu = await Cpu.create();
async function detectIss(dir) {
  const { LockstepChecker } = await import(pathToFileURL(join(dir, 'js/lockstep.js')) + '?v=' + Math.random());
  for (const [name, words] of programs) {
    cpu.load(words, { predictor: true });
    const chk = new LockstepChecker(words);
    let st = 0;
    while (st === 0) {
      st = cpu.step(4096);
      if (!chk.check(cpu.drainRetired())) return `${name} (lock-step: ${chk.divergence.message})`;
      if (cpu.state()[0] > 3000000) break;
    }
  }
  return null;
}

// ------------------------------------------------------------------ run
const groups = [
  ['rtl', 'RTL', RTL, 'rtl', detectRtl],
  ['asm', 'assembler', ASM, 'js', detectAsm],
  ['disasm', 'disassembler', DIS, 'js', detectDis],
  ['iss', 'reference ISS', ISS, 'js', detectIss],
];
const rows = [];
let killed = 0, total = 0;
for (const [key, label, list, sub, detect] of groups) {
  if (only && only !== key) continue;
  // control run: the unmodified copy must pass, or a "kill" would mean nothing
  for (const [name, file, from, to] of [['(control: no bug injected)', null, null, null], ...list]) {
    const dir = mkdtempSync(join(tmpdir(), 'mut-'));
    try {
      if (sub === 'rtl') cpSync(join(ROOT, 'rtl'), join(dir, 'rtl'), { recursive: true });
      else { cpSync(join(ROOT, 'web/js'), join(dir, 'js'), { recursive: true }); mkdirSync(join(dir, 'build')); cpSync(join(ROOT, 'web/build'), join(dir, 'build'), { recursive: true }); }
      if (file === null) {
        const by = await detect(dir);
        if (by) { console.log(`${label}: control run failed (${by}); fix the test bench first`); process.exit(1); }
        console.log(`${label.padEnd(14)} control run without bugs passes`);
        continue;
      }
      patched(file, join(dir, sub), from, to);
      const by = await detect(dir);
      total++; if (by) killed++;
      rows.push([label, name, by]);
      console.log(`${label.padEnd(14)} ${name.padEnd(50)} ${by ? 'KILLED by ' + by : 'SURVIVED'}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
console.log(`mutation score: ${killed}/${total} injected bugs detected`);
if (reportPath) {
  let md = '| component | injected bug | detected by |\n|---|---|---|\n';
  for (const [l, n, by] of rows) md += `| ${l} | ${n} | ${by ?? '**not detected**'} |\n`;
  writeFileSync(reportPath, md);
}
process.exitCode = killed === total ? 0 : 1;
