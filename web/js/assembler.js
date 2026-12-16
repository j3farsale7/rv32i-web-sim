// ---------------------------------------------------------------------------
// assembler.js - two-pass RV32I + Zicsr assembler (GNU as compatible subset)
//
// Produces a flat memory image for the SoC (code at 0x0, then rodata, data
// and bss, the same layout as the CPU repository's link.ld). The test suite
// checks the output byte for byte against riscv64-unknown-elf-as + ld.
//
// Supported
//   * all RV32I instructions, Zicsr (csrrw/s/c and immediate forms), fence,
//     ecall, ebreak
//   * pseudo-instructions: nop li la mv not neg seqz snez sltz sgtz beqz bnez
//     blez bgez bltz bgtz bgt ble bgtu bleu j jal(1 operand) jr jalr(1 op)
//     ret call tail lla fence.tso csrr csrw csrs csrc csrwi csrsi csrci rdcycle[h]
//     rdtime[h] rdinstret[h]
//   * directives: .text .data .bss .section .globl/.global .local
//     .type .size .option (ignored) .word .4byte .long .half .2byte .short
//     .byte .ascii .asciz .string .space .zero .align .p2align .balign
//     .equ .set .rept/.endr
//   * labels, numeric local labels (1: ... 1b / 1f), expressions with
//     + - * / % << >> & | ^ ~ and parentheses, %hi() and %lo()
// ---------------------------------------------------------------------------

export const ABI_NAMES = [
  'zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2', 's0', 's1',
  'a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7',
  's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11',
  't3', 't4', 't5', 't6',
];

const REGS = (() => {
  const m = new Map();
  for (let i = 0; i < 32; i++) { m.set('x' + i, i); m.set(ABI_NAMES[i], i); }
  m.set('fp', 8);
  return m;
})();

export const CSR_NAMES = {
  cycle: 0xC00, time: 0xC01, instret: 0xC02,
  hpmcounter3: 0xC03, hpmcounter4: 0xC04, hpmcounter5: 0xC05,
  cycleh: 0xC80, timeh: 0xC81, instreth: 0xC82,
  hpmcounter3h: 0xC83, hpmcounter4h: 0xC84, hpmcounter5h: 0xC85,
  mcycle: 0xB00, minstret: 0xB02,
  mhpmcounter3: 0xB03, mhpmcounter4: 0xB04, mhpmcounter5: 0xB05,
  mcycleh: 0xB80, minstreth: 0xB82,
  mstatus: 0x300, misa: 0x301, mie: 0x304, mtvec: 0x305,
  mscratch: 0x340, mepc: 0x341, mcause: 0x342, mtval: 0x343, mip: 0x344,
  mvendorid: 0xF11, marchid: 0xF12, mimpid: 0xF13, mhartid: 0xF14,
};

export class AsmError extends Error {
  constructor(msg, line) { super(msg); this.line = line; }
}

// ------------------------------------------------------------ encoders
const OPC = {
  LUI: 0x37, AUIPC: 0x17, JAL: 0x6F, JALR: 0x67, BRANCH: 0x63, LOAD: 0x03,
  STORE: 0x23, IMM: 0x13, REG: 0x33, FENCE: 0x0F, SYSTEM: 0x73,
};

const encR = (op, f3, f7, rd, rs1, rs2) =>
  ((f7 << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op) >>> 0;
const encI = (op, f3, rd, rs1, imm) =>
  (((imm & 0xFFF) << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op) >>> 0;
const encS = (op, f3, rs1, rs2, imm) =>
  ((((imm >> 5) & 0x7F) << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) |
   ((imm & 0x1F) << 7) | op) >>> 0;
const encB = (f3, rs1, rs2, off) =>
  ((((off >> 12) & 1) << 31) | (((off >> 5) & 0x3F) << 25) | (rs2 << 20) |
   (rs1 << 15) | (f3 << 12) | (((off >> 1) & 0xF) << 8) |
   (((off >> 11) & 1) << 7) | OPC.BRANCH) >>> 0;
const encU = (op, rd, imm20) => (((imm20 & 0xFFFFF) << 12) | (rd << 7) | op) >>> 0;
const encJ = (rd, off) =>
  ((((off >> 20) & 1) << 31) | (((off >> 1) & 0x3FF) << 21) |
   (((off >> 11) & 1) << 20) | (((off >> 12) & 0xFF) << 12) | (rd << 7) | OPC.JAL) >>> 0;

const R_OPS = {
  add: [0, 0x00], sub: [0, 0x20], sll: [1, 0x00], slt: [2, 0x00], sltu: [3, 0x00],
  xor: [4, 0x00], srl: [5, 0x00], sra: [5, 0x20], or: [6, 0x00], and: [7, 0x00],
};
const I_OPS = { addi: 0, slti: 2, sltiu: 3, xori: 4, ori: 6, andi: 7 };
const SH_OPS = { slli: [1, 0x00], srli: [5, 0x00], srai: [5, 0x20] };
const LOAD_OPS = { lb: 0, lh: 1, lw: 2, lbu: 4, lhu: 5 };
const STORE_OPS = { sb: 0, sh: 1, sw: 2 };
const BR_OPS = { beq: 0, bne: 1, blt: 4, bge: 5, bltu: 6, bgeu: 7 };
const CSR_OPS = { csrrw: 1, csrrs: 2, csrrc: 3, csrrwi: 5, csrrsi: 6, csrrci: 7 };

// ------------------------------------------------------- tokenizing helpers
function stripComment(line) {
  let out = '', q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      out += c;
      if (c === '\\' && i + 1 < line.length) { out += line[++i]; continue; }
      if (c === q) q = null;
      continue;
    }
    if (c === '"' || (c === "'" && i + 2 < line.length && line[i + 2] === "'")) { q = c; out += c; continue; }
    if (c === '#') break;
    out += c;
  }
  return out;
}

// Split operands on commas that are not inside quotes or parentheses.
function splitOperands(s) {
  const out = [];
  let cur = '', depth = 0, q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      cur += c;
      if (c === '\\') { cur += s[++i] ?? ''; continue; }
      if (c === q) q = null;
      continue;
    }
    if (c === '"') { q = c; cur += c; continue; }
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim() !== '' || out.length) out.push(cur.trim());
  return out;
}

function parseString(tok, line) {
  const m = /^"(.*)"$/s.exec(tok.trim());
  if (!m) throw new AsmError(`expected a string literal, got '${tok}'`, line);
  const s = m[1], bytes = [];
  for (let i = 0; i < s.length; i++) {
    let c = s[i];
    if (c !== '\\') { bytes.push(c.charCodeAt(0) & 0xFF); continue; }
    c = s[++i];
    const esc = { n: 10, t: 9, r: 13, '0': 0, '\\': 92, '"': 34, "'": 39, a: 7, b: 8, f: 12, v: 11 };
    if (c === 'x') {
      const h = /^[0-9a-fA-F]{1,2}/.exec(s.slice(i + 1))[0];
      bytes.push(parseInt(h, 16)); i += h.length;
    } else if (/[0-7]/.test(c)) {
      const o = /^[0-7]{1,3}/.exec(s.slice(i))[0];
      bytes.push(parseInt(o, 8) & 0xFF); i += o.length - 1;
    } else if (c in esc) bytes.push(esc[c]);
    else bytes.push(c.charCodeAt(0));
  }
  return bytes;
}

// --------------------------------------------------------- expressions
// Recursive-descent evaluator. `lookup(name)` returns a number or undefined.
function evalExpr(text, lookup, line, here) {
  const toks = [];
  const re = /\s*(0[xX][0-9a-fA-F]+|0[bB][01]+|\d+[bf]\b|\d+|'(?:\\.|[^'])'|%hi|%lo|[A-Za-z_.$][\w.$]*|<<|>>|[-+*/%&|^~()])/y;
  let pos = 0;
  text = text.trim();
  while (pos < text.length) {
    re.lastIndex = pos;
    const m = re.exec(text);
    if (!m) throw new AsmError(`bad expression '${text}'`, line);
    toks.push(m[1]);
    pos = re.lastIndex;
    while (pos < text.length && /\s/.test(text[pos])) pos++;
  }
  let i = 0;
  const peek = () => toks[i];
  const next = () => toks[i++];
  const prec = { '|': 1, '^': 2, '&': 3, '<<': 4, '>>': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };

  // Values are evaluated as 64-bit integers, like GNU as (the riscv-tests
  // rely on this), and truncated to 32 bits at the end.
  const W = (v) => BigInt.asIntN(64, v);
  const big = (n) => BigInt(n | 0);
  function primary() {
    const t = next();
    if (t === undefined) throw new AsmError(`incomplete expression '${text}'`, line);
    if (t === '(') { const v = binary(0); if (next() !== ')') throw new AsmError(`missing ')' in '${text}'`, line); return v; }
    if (t === '-') return W(-primary());
    if (t === '+') return primary();
    if (t === '~') return W(~primary());
    if (t === '%hi' || t === '%lo') {
      if (next() !== '(') throw new AsmError(`expected '(' after ${t}`, line);
      const v = Number(BigInt.asIntN(32, binary(0)));
      if (next() !== ')') throw new AsmError(`missing ')' after ${t}(`, line);
      const lo = ((v & 0xFFF) << 20) >> 20;
      return big(t === '%lo' ? lo : (((v - lo) >>> 12) & 0xFFFFF));
    }
    if (/^0[xX]/.test(t)) return W(BigInt(t));
    if (/^0[bB]/.test(t)) return W(BigInt(t));
    if (/^\d+[bf]$/.test(t)) {
      const v = lookup(t, here);
      if (v === undefined) throw new AsmError(`undefined local label '${t}'`, line);
      return big(v);
    }
    if (/^0[0-7]+$/.test(t)) return W(BigInt('0o' + t.slice(1)));
    if (/^\d+$/.test(t)) return W(BigInt(t));
    if (t[0] === "'") {
      const body = t.slice(1, -1);
      return big(body[0] === '\\' ? parseString('"' + body + '"', line)[0] : body.charCodeAt(0));
    }
    const v = lookup(t, here);
    if (v === undefined) throw new AsmError(`undefined symbol '${t}'`, line);
    return big(v);
  }
  function binary(minPrec) {
    let lhs = primary();
    for (;;) {
      const op = peek();
      const p = prec[op];
      if (p === undefined || p < minPrec) break;
      next();
      const rhs = binary(p + 1);
      switch (op) {
        case '+': lhs = lhs + rhs; break;
        case '-': lhs = lhs - rhs; break;
        case '*': lhs = lhs * rhs; break;
        case '/': if (rhs === 0n) throw new AsmError('division by zero', line); lhs = lhs / rhs; break;
        case '%': if (rhs === 0n) throw new AsmError('division by zero', line); lhs = lhs % rhs; break;
        case '<<': lhs = rhs >= 64n ? 0n : lhs << rhs; break;
        case '>>': lhs = lhs >> (rhs >= 64n ? 63n : rhs); break;
        case '&': lhs = lhs & rhs; break;
        case '|': lhs = lhs | rhs; break;
        case '^': lhs = lhs ^ rhs; break;
      }
      lhs = W(lhs);
    }
    return lhs;
  }
  const v = binary(0);
  if (i !== toks.length) throw new AsmError(`unexpected '${toks[i]}' in expression '${text}'`, line);
  return Number(BigInt.asIntN(32, v));
}

// ------------------------------------------------------------- assembler
const SECTIONS = ['text', 'rodata', 'data', 'bss'];

function sectionOf(name) {
  if (/^\.text/.test(name)) return 'text';
  if (/^\.rodata|^\.srodata/.test(name)) return 'rodata';
  if (/^\.s?bss/.test(name)) return 'bss';
  if (/^\.s?data/.test(name)) return 'data';
  return null;
}

// Expand .rept N / .endr blocks (nesting allowed). Returns [{text, line}].
function expandRept(rawLines, errors) {
  const out = [];
  const stack = [{ count: 1, body: out, line: 0 }];
  rawLines.forEach((text, i) => {
    const line = i + 1;
    const t = stripComment(text).trim();
    const m = /^\.rept\s+(.*)$/i.exec(t);
    if (m) {
      let count = 0;
      try { count = evalExpr(m[1], () => undefined, line); } catch (e) { errors.push(e); }
      stack.push({ count: Math.max(0, count), body: [], line });
      return;
    }
    if (/^\.endr\b/i.test(t)) {
      if (stack.length === 1) { errors.push(new AsmError('.endr without .rept', line)); return; }
      const blk = stack.pop();
      const dst = stack[stack.length - 1].body;
      for (let k = 0; k < blk.count; k++) dst.push(...blk.body);
      return;
    }
    stack[stack.length - 1].body.push({ text, line });
  });
  if (stack.length > 1) errors.push(new AsmError('.rept without .endr', stack[stack.length - 1].line));
  return out;
}

// Number of instructions a (pseudo-)instruction expands to.
function liParts(v) {
  const lo = (v << 20) >> 20;
  const hi = ((v - lo) >>> 12) & 0xFFFFF;
  return { lo, hi };
}

export function assemble(source, opts = {}) {
  const memBytes = opts.memBytes ?? 65536;
  const errors = [];
  const lines = expandRept(source.split(/\r?\n/), errors);

  // Pass 0: parse lines into statements.
  const stmts = [];
  lines.forEach(({ text: raw, line: lineNo }) => {
    let text = stripComment(raw);
    for (const part of text.split(';')) {
      let s = part.trim();
      // labels (possibly several on one line)
      for (;;) {
        const m = /^([A-Za-z_.$][\w.$]*|\d+)\s*:/.exec(s);
        if (!m) break;
        stmts.push({ kind: 'label', name: m[1], line: lineNo });
        s = s.slice(m[0].length).trim();
      }
      if (!s) continue;
      const m = /^(\S+)\s*(.*)$/s.exec(s);
      stmts.push({ kind: m[1][0] === '.' ? 'dir' : 'insn', op: m[1].toLowerCase(), args: m[2].trim(), line: lineNo });
    }
  });

  const symbols = new Map();          // name -> {sec, off} or {abs}
  const locals = [];                  // {name, sec, off, order}
  const consts = new Map();           // .equ values

  // Pass 1: sizes and label offsets per section.
  const size = { text: 0, rodata: 0, data: 0, bss: 0 };
  const align = { text: 1, rodata: 1, data: 1, bss: 1 };
  let sec = 'text';
  const constLookup = (n) => (consts.has(n) ? consts.get(n) : undefined);

  const sizeOf = (st) => {
    const op = st.op;
    if (op === 'li') {
      const ops = splitOperands(st.args);
      if (ops.length !== 2) throw new AsmError('li needs 2 operands', st.line);
      const v = evalExpr(ops[1], constLookup, st.line);
      const { lo, hi } = liParts(v);
      // GNU as keeps the trailing addi when rd is x0 (lui x0 alone is a hint)
      const rd0 = /^(x0|zero)$/i.test(ops[0].trim());
      return (hi !== 0 && (lo !== 0 || rd0)) ? 8 : 4;
    }
    if (op === 'la' || op === 'lla' || op === 'call' || op === 'tail') return 8;
    return 4;
  };

  stmts.forEach((st, order) => {
    try {
      st.order = order;
      if (st.kind === 'label') {
        if (/^\d+$/.test(st.name)) locals.push({ name: st.name, sec, off: size[sec], order });
        else {
          if (symbols.has(st.name) || consts.has(st.name)) throw new AsmError(`symbol '${st.name}' defined twice`, st.line);
          symbols.set(st.name, { sec, off: size[sec] });
        }
        return;
      }
      st.sec = sec;
      st.off = size[sec];
      if (st.kind === 'insn') {
        if (sec === 'bss') throw new AsmError('instructions are not allowed in .bss', st.line);
        if (size[sec] % 4) throw new AsmError('instruction is not word aligned (add .align 2)', st.line);
        align[sec] = Math.max(align[sec], 4);
        st.size = sizeOf(st);
        size[sec] += st.size;
        return;
      }
      const a = st.args;
      switch (st.op) {
        case '.text': case '.data': case '.bss':
          sec = st.op.slice(1); break;
        case '.section': {
          const s = sectionOf(splitOperands(a)[0]);
          if (!s) throw new AsmError(`unsupported section '${a}'`, st.line);
          sec = s; break;
        }
        case '.globl': case '.global': case '.local': case '.type': case '.size':
        case '.option': case '.file': case '.ident': case '.attribute':
          break;
        case '.equ': case '.set': {
          const [n, e] = splitOperands(a);
          if (symbols.has(n)) throw new AsmError(`symbol '${n}' defined twice`, st.line);
          consts.set(n, evalExpr(e, constLookup, st.line));
          break;
        }
        case '.word': case '.4byte': case '.long': size[sec] += 4 * splitOperands(a).length; break;
        case '.half': case '.2byte': case '.short': size[sec] += 2 * splitOperands(a).length; break;
        case '.byte': size[sec] += splitOperands(a).length; break;
        case '.ascii': case '.asciz': case '.string': {
          let n = 0;
          for (const s of splitOperands(a)) n += parseString(s, st.line).length + (st.op === '.ascii' ? 0 : 1);
          size[sec] += n; break;
        }
        case '.space': case '.zero': {
          const n = evalExpr(splitOperands(a)[0], constLookup, st.line);
          if (n < 0) throw new AsmError('negative size', st.line);
          size[sec] += n; break;
        }
        case '.align': case '.p2align': case '.balign': {
          let n = evalExpr(splitOperands(a)[0], constLookup, st.line);
          if (st.op === '.balign') {
            if (n & (n - 1)) throw new AsmError('.balign needs a power of two', st.line);
          } else {
            if (n < 0 || n > 12) throw new AsmError('alignment out of range', st.line);
            n = 1 << n;
          }
          st.alignTo = n;
          align[sec] = Math.max(align[sec], n);
          size[sec] = Math.ceil(size[sec] / n) * n;
          break;
        }
        default:
          throw new AsmError(`unknown directive '${st.op}'`, st.line);
      }
      st.end = size[sec];
    } catch (e) {
      if (e instanceof AsmError) errors.push(e); else throw e;
    }
  });

  // GNU as pads the code section with NOPs to a multiple of its alignment,
  // then the sections are laid out like link.ld: text, rodata, data, bss.
  const rawText = size.text;
  size.text = Math.ceil(size.text / align.text) * align.text;
  const base = {};
  let addr = 0;
  for (const s of SECTIONS) {
    addr = Math.ceil(addr / align[s]) * align[s];
    base[s] = addr;
    addr += size[s];
  }
  const imageEnd = base.bss;           // end of the loadable part (bss excluded)
  const total = addr;
  if (total > memBytes) errors.push(new AsmError(`program needs ${total} bytes, memory has ${memBytes}`, 0));

  const symAddr = (n) => {
    const s = symbols.get(n);
    if (s) return (base[s.sec] + s.off) | 0;
    if (consts.has(n)) return consts.get(n);
    return undefined;
  };
  const lookup = (n, here) => {
    const m = /^(\d+)([bf])$/.exec(n);
    if (m) {
      const cands = locals.filter((l) => l.name === m[1]);
      let best;
      if (m[2] === 'b') { for (const l of cands) if (l.order < here) best = l; }
      else { for (const l of cands) if (l.order > here) { best = l; break; } }
      return best ? (base[best.sec] + best.off) | 0 : undefined;
    }
    return symAddr(n);
  };

  // Pass 2: encode.
  const bytes = new Uint8Array(Math.max(total, 4));
  // Unused bytes inside the image default to zero; the SoC fills the rest
  // of RAM with NOPs. bss is zero-filled explicitly so programs can rely on it.
  const lineOfAddr = new Map();
  const put8 = (a, v) => { bytes[a] = v & 0xFF; };
  const put32 = (a, v) => { put8(a, v); put8(a + 1, v >> 8); put8(a + 2, v >> 16); put8(a + 3, v >> 24); };

  for (const st of stmts) {
    if (st.kind === 'label' || st.sec === undefined) continue;
    const pc = base[st.sec] + st.off;
    const ev = (e) => evalExpr(e, lookup, st.line, st.order);
    try {
      if (st.kind === 'insn') {
        const words = encodeInsn(st, pc, ev);
        if (words.length * 4 !== st.size) throw new AsmError('internal size mismatch', st.line);
        words.forEach((w, k) => { put32(pc + 4 * k, w); lineOfAddr.set(pc + 4 * k, st.line); });
        continue;
      }
      const ops = () => splitOperands(st.args);
      switch (st.op) {
        case '.word': case '.4byte': case '.long':
          ops().forEach((e, k) => put32(pc + 4 * k, ev(e))); break;
        case '.half': case '.2byte': case '.short':
          ops().forEach((e, k) => { const v = ev(e); put8(pc + 2 * k, v); put8(pc + 2 * k + 1, v >> 8); }); break;
        case '.byte':
          ops().forEach((e, k) => put8(pc + k, ev(e))); break;
        case '.ascii': case '.asciz': case '.string': {
          let p = pc;
          for (const s of ops()) {
            for (const b of parseString(s, st.line)) put8(p++, b);
            if (st.op !== '.ascii') put8(p++, 0);
          }
          break;
        }
        case '.space': case '.zero': {
          const o = ops();
          const fill = o.length > 1 ? ev(o[1]) : 0;
          for (let p = pc; p < base[st.sec] + st.end; p++) put8(p, fill);
          break;
        }
        case '.align': case '.p2align': case '.balign':
          // GNU as pads code with NOPs and data with zeros
          if (st.sec === 'text' && align.text >= 4) {
            for (let p = pc; p < base[st.sec] + st.end; p++) put8(p, 0);
            for (let p = Math.ceil(pc / 4) * 4; p + 4 <= base[st.sec] + st.end; p += 4) put32(p, 0x00000013);
          }
          break;
        default: break;
      }
    } catch (e) {
      if (e instanceof AsmError) errors.push(e); else throw e;
    }
  }

  for (let p = base.text + rawText; p + 4 <= base.text + size.text; p += 4) put32(p, 0x00000013);

  const symtab = {};
  for (const [n] of symbols) symtab[n] = symAddr(n) >>> 0;
  for (const [n, v] of consts) symtab[n] = v >>> 0;

  return {
    ok: errors.length === 0,
    errors: errors.sort((a, b) => a.line - b.line).map((e) => ({ line: e.line, message: e.message })),
    bytes: bytes.subarray(0, total),   // image including zeroed bss
    loadSize: imageEnd,                // what objcopy -O binary would emit
    end: total,
    sections: Object.fromEntries(SECTIONS.map((s) => [s, { base: base[s], size: size[s] }])),
    symbols: symtab,
    lineOfAddr,
  };
}

// Convert the byte image to 32-bit little-endian words.
export function toWords(bytes) {
  const n = Math.ceil(bytes.length / 4);
  const w = new Uint32Array(n);
  for (let i = 0; i < bytes.length; i++) w[i >> 2] |= bytes[i] << (8 * (i & 3));
  return w;
}

// ------------------------------------------------------- instruction encode
function encodeInsn(st, pc, ev) {
  const op = st.op, line = st.line;
  const o = st.args === '' ? [] : splitOperands(st.args);
  const need = (n) => { if (o.length !== n) throw new AsmError(`'${op}' expects ${n} operand${n === 1 ? '' : 's'}, got ${o.length}`, line); };
  const reg = (t) => {
    const r = REGS.get((t ?? '').trim().toLowerCase());
    if (r === undefined) throw new AsmError(`'${t}' is not a register`, line);
    return r;
  };
  const imm = (t, lo, hi, what = 'immediate') => {
    const v = ev(t);
    if (v < lo || v > hi) throw new AsmError(`${what} ${v} out of range [${lo}, ${hi}]`, line);
    return v;
  };
  const imm12 = (t) => imm(t, -2048, 2047);
  const memop = (t) => {
    const m = /^(.*)\(\s*([\w]+)\s*\)$/.exec(t.trim());
    if (!m) throw new AsmError(`expected offset(register), got '${t}'`, line);
    return { off: m[1].trim() === '' ? 0 : imm12(m[1]), base: reg(m[2]) };
  };
  const brOff = (t) => {
    const off = ev(t) - pc;
    if (off & 1) throw new AsmError('branch target is not 2-byte aligned', line);
    if (off < -4096 || off > 4094) throw new AsmError(`branch target out of range (${off} bytes)`, line);
    return off;
  };
  const jOff = (t) => {
    const off = ev(t) - pc;
    if (off & 1) throw new AsmError('jump target is not 2-byte aligned', line);
    if (off < -(1 << 20) || off > (1 << 20) - 2) throw new AsmError(`jump target out of range (${off} bytes)`, line);
    return off;
  };
  const csr = (t) => {
    const n = t.trim().toLowerCase();
    if (n in CSR_NAMES) return CSR_NAMES[n];
    return imm(t, 0, 4095, 'CSR number');
  };
  const pcrel = (target) => {
    const off = (ev(target) - pc) | 0;
    const lo = (off << 20) >> 20;
    return { hi: ((off - lo) >>> 12) & 0xFFFFF, lo };
  };

  if (op in R_OPS) {
    need(3);
    // Like GNU as, a register-register op with an immediate third operand
    // becomes the immediate form ("or a0, a0, 1" is "ori a0, a0, 1").
    if (!REGS.has(o[2].trim().toLowerCase())) {
      const alt = { add: 'addi', and: 'andi', or: 'ori', xor: 'xori', slt: 'slti', sltu: 'sltiu', sll: 'slli', srl: 'srli', sra: 'srai' }[op];
      if (alt) return encodeInsn({ ...st, op: alt }, pc, ev);
    }
    const [f3, f7] = R_OPS[op];
    return [encR(OPC.REG, f3, f7, reg(o[0]), reg(o[1]), reg(o[2]))];
  }
  if (op in I_OPS) { need(3); return [encI(OPC.IMM, I_OPS[op], reg(o[0]), reg(o[1]), imm12(o[2]))]; }
  if (op in SH_OPS) {
    need(3); const [f3, f7] = SH_OPS[op];
    return [encR(OPC.IMM, f3, f7, reg(o[0]), reg(o[1]), imm(o[2], 0, 31, 'shift amount'))];
  }
  if (op in LOAD_OPS) { need(2); const m = memop(o[1]); return [encI(OPC.LOAD, LOAD_OPS[op], reg(o[0]), m.base, m.off)]; }
  if (op in STORE_OPS) { need(2); const m = memop(o[1]); return [encS(OPC.STORE, STORE_OPS[op], m.base, reg(o[0]), m.off)]; }
  if (op in BR_OPS) { need(3); return [encB(BR_OPS[op], reg(o[0]), reg(o[1]), brOff(o[2]))]; }
  if (op in CSR_OPS) {
    need(3); const f3 = CSR_OPS[op];
    const src = f3 >= 5 ? imm(o[2], 0, 31, 'CSR immediate') : reg(o[2]);
    return [encI(OPC.SYSTEM, f3, reg(o[0]), src, csr(o[1]))];
  }

  switch (op) {
    case 'lui': need(2); return [encU(OPC.LUI, reg(o[0]), imm(o[1], 0, 0xFFFFF))];
    case 'auipc': need(2); return [encU(OPC.AUIPC, reg(o[0]), imm(o[1], 0, 0xFFFFF))];
    case 'jal':
      if (o.length === 1) return [encJ(1, jOff(o[0]))];
      need(2); return [encJ(reg(o[0]), jOff(o[1]))];
    case 'jalr':
      if (o.length === 1) {
        if (/\(/.test(o[0])) { const m = memop(o[0]); return [encI(OPC.JALR, 0, 1, m.base, m.off)]; }
        return [encI(OPC.JALR, 0, 1, reg(o[0]), 0)];
      }
      if (o.length === 2) {
        if (!/\(/.test(o[1])) return [encI(OPC.JALR, 0, 1, reg(o[0]), imm12(o[1]))];   // jalr rs, imm
        const m = memop(o[1]); return [encI(OPC.JALR, 0, reg(o[0]), m.base, m.off)];
      }
      need(3); return [encI(OPC.JALR, 0, reg(o[0]), reg(o[1]), imm12(o[2]))];
    case 'fence.tso': need(0); return [0x8330000F];
    case 'ecall': need(0); return [0x00000073];
    case 'ebreak': need(0); return [0x00100073];
    case 'fence': {
      if (o.length === 0) return [0x0FF0000F];
      need(2);
      const bits = (t) => {
        let v = 0;
        for (const c of t.trim().toLowerCase()) {
          const k = 'iorw'.indexOf(c);
          if (k < 0) throw new AsmError(`bad fence set '${t}'`, line);
          v |= 8 >> k;
        }
        return v;
      };
      return [((bits(o[0]) << 24) | (bits(o[1]) << 20) | OPC.FENCE) >>> 0];
    }
    // ---------------------------------------------------------- pseudos
    case 'nop': need(0); return [0x00000013];
    case 'li': {
      need(2);
      const rd = reg(o[0]);
      const v = ev(o[1]);
      const { lo, hi } = liParts(v);
      if (hi === 0) return [encI(OPC.IMM, 0, rd, 0, lo)];
      if (lo === 0 && rd !== 0) return [encU(OPC.LUI, rd, hi)];
      return [encU(OPC.LUI, rd, hi), encI(OPC.IMM, 0, rd, rd, lo)];
    }
    case 'la': case 'lla': {
      need(2); const rd = reg(o[0]);
      if (rd === 0) throw new AsmError(`'${op}' cannot target x0`, line); const p = pcrel(o[1]); return [encU(OPC.AUIPC, rd, p.hi), encI(OPC.IMM, 0, rd, rd, p.lo)]; }
    case 'call': { need(1); const p = pcrel(o[0]); return [encU(OPC.AUIPC, 1, p.hi), encI(OPC.JALR, 0, 1, 1, p.lo)]; }
    case 'tail': { need(1); const p = pcrel(o[0]); return [encU(OPC.AUIPC, 6, p.hi), encI(OPC.JALR, 0, 0, 6, p.lo)]; }
    case 'mv': need(2); return [encI(OPC.IMM, 0, reg(o[0]), reg(o[1]), 0)];
    case 'not': need(2); return [encI(OPC.IMM, 4, reg(o[0]), reg(o[1]), -1)];
    case 'neg': need(2); return [encR(OPC.REG, 0, 0x20, reg(o[0]), 0, reg(o[1]))];
    case 'seqz': need(2); return [encI(OPC.IMM, 3, reg(o[0]), reg(o[1]), 1)];
    case 'snez': need(2); return [encR(OPC.REG, 3, 0, reg(o[0]), 0, reg(o[1]))];
    case 'sltz': need(2); return [encR(OPC.REG, 2, 0, reg(o[0]), reg(o[1]), 0)];
    case 'sgtz': need(2); return [encR(OPC.REG, 2, 0, reg(o[0]), 0, reg(o[1]))];
    case 'beqz': need(2); return [encB(0, reg(o[0]), 0, brOff(o[1]))];
    case 'bnez': need(2); return [encB(1, reg(o[0]), 0, brOff(o[1]))];
    case 'blez': need(2); return [encB(5, 0, reg(o[0]), brOff(o[1]))];
    case 'bgez': need(2); return [encB(5, reg(o[0]), 0, brOff(o[1]))];
    case 'bltz': need(2); return [encB(4, reg(o[0]), 0, brOff(o[1]))];
    case 'bgtz': need(2); return [encB(4, 0, reg(o[0]), brOff(o[1]))];
    case 'bgt': need(3); return [encB(4, reg(o[1]), reg(o[0]), brOff(o[2]))];
    case 'ble': need(3); return [encB(5, reg(o[1]), reg(o[0]), brOff(o[2]))];
    case 'bgtu': need(3); return [encB(6, reg(o[1]), reg(o[0]), brOff(o[2]))];
    case 'bleu': need(3); return [encB(7, reg(o[1]), reg(o[0]), brOff(o[2]))];
    case 'j': need(1); return [encJ(0, jOff(o[0]))];
    case 'jr':
      if (o.length === 2) return [encI(OPC.JALR, 0, 0, reg(o[0]), imm12(o[1]))];
      need(1);
      if (/\(/.test(o[0])) { const m = memop(o[0]); return [encI(OPC.JALR, 0, 0, m.base, m.off)]; }
      return [encI(OPC.JALR, 0, 0, reg(o[0]), 0)];
    case 'ret': need(0); return [encI(OPC.JALR, 0, 0, 1, 0)];
    case 'csrr': need(2); return [encI(OPC.SYSTEM, 2, reg(o[0]), 0, csr(o[1]))];
    case 'csrw': need(2); return [encI(OPC.SYSTEM, 1, 0, reg(o[1]), csr(o[0]))];
    case 'csrs': need(2); return [encI(OPC.SYSTEM, 2, 0, reg(o[1]), csr(o[0]))];
    case 'csrc': need(2); return [encI(OPC.SYSTEM, 3, 0, reg(o[1]), csr(o[0]))];
    case 'csrwi': need(2); return [encI(OPC.SYSTEM, 5, 0, imm(o[1], 0, 31, 'CSR immediate'), csr(o[0]))];
    case 'csrsi': need(2); return [encI(OPC.SYSTEM, 6, 0, imm(o[1], 0, 31, 'CSR immediate'), csr(o[0]))];
    case 'csrci': need(2); return [encI(OPC.SYSTEM, 7, 0, imm(o[1], 0, 31, 'CSR immediate'), csr(o[0]))];
    case 'rdcycle': need(1); return [encI(OPC.SYSTEM, 2, reg(o[0]), 0, 0xC00)];
    case 'rdtime': need(1); return [encI(OPC.SYSTEM, 2, reg(o[0]), 0, 0xC01)];
    case 'rdinstret': need(1); return [encI(OPC.SYSTEM, 2, reg(o[0]), 0, 0xC02)];
    case 'rdcycleh': need(1); return [encI(OPC.SYSTEM, 2, reg(o[0]), 0, 0xC80)];
    case 'rdtimeh': need(1); return [encI(OPC.SYSTEM, 2, reg(o[0]), 0, 0xC81)];
    case 'rdinstreth': need(1); return [encI(OPC.SYSTEM, 2, reg(o[0]), 0, 0xC82)];
    default:
      throw new AsmError(`unknown instruction '${op}'`, line);
  }
}
