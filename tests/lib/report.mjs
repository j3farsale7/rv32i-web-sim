// report.mjs - tiny pass/fail bookkeeping shared by the test scripts
export class Report {
  constructor(name) { this.name = name; this.pass = 0; this.fail = 0; this.lines = []; }
  ok(cond, what, detail = '') {
    if (cond) this.pass++;
    else { this.fail++; this.lines.push(`  FAIL ${what}${detail ? ': ' + detail : ''}`); }
    return cond;
  }
  finish() {
    for (const l of this.lines.slice(0, 40)) console.log(l);
    if (this.lines.length > 40) console.log(`  ... ${this.lines.length - 40} more`);
    console.log(`${this.name}: ${this.pass} passed, ${this.fail} failed`);
    process.exitCode = this.fail ? 1 : (process.exitCode ?? 0);
    return this.fail === 0;
  }
}

// Deterministic PRNG (xorshift32) so every random test is reproducible.
export function rng(seed) {
  let s = (seed >>> 0) || 0x9e3779b9;
  const next = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
  next();
  return {
    u32: next,
    int: (lo, hi) => lo + (next() % (hi - lo + 1)),
    pick: (arr) => arr[next() % arr.length],
    chance: (p) => next() / 4294967296 < p,
  };
}
