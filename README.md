# RV32I Pipeline Simulator in the Browser

[![CI](https://github.com/j3farsale7/rv32i-web-sim/actions/workflows/ci.yml/badge.svg)](https://github.com/j3farsale7/rv32i-web-sim/actions/workflows/ci.yml)

I started working on this project in January 2026 and pushed it to GitHub as a public repository in December 2026.

Write RISC-V assembly in a web page and watch a 5-stage pipelined RV32I CPU execute it one clock cycle at a time. The CPU is not a JavaScript model: it is the Verilog RTL of my [rv32i-pipeline-cpu](https://github.com/j3farsale7/rv32i-pipeline-cpu) project, translated to C++ by Verilator and compiled to WebAssembly with Emscripten. An independent instruction-set simulator runs next to it and checks every instruction the hardware retires.

**Live demo:** https://j3farsale7.github.io/rv32i-web-sim/ (deployed by CI from `main`)

![Screenshot of the simulator at cycle 13 of the pipeline demo: a mispredicted loop branch in EX squashes IF and ID while rs1 is forwarded from EX/MEM](docs/screenshot.png)

## Headline results

| What | Result |
|---|---|
| Simulator fidelity | Verilator WebAssembly build is **cycle exact** with the Icarus testbench of the CPU repository: identical retirement traces and counters on 48 programs x 2 predictor settings (1.23 M cycles) |
| Lock-step checking | 0 divergences in 931,661 retired instructions (examples + 41 official rv32ui riscv-tests) and 1.88 M instructions from 2,000 random programs |
| Assembler | Byte-identical to GNU `as` + `ld` on all examples, 41 preprocessed riscv-tests, 60 random programs (~10,000 lines) |
| Disassembler | Identical to GNU `objdump` on 29,920 random instruction words |
| Bug injection | **38 / 38** injected bugs detected (17 RTL, 9 assembler, 5 disassembler, 7 reference ISS) |
| Page | 22 / 22 end-to-end checks in headless Chromium |
| Speed in the browser | 2.67 M cycles/s WebAssembly, 2.00 M cycles/s with the lock-step check on (Node 22, same engine as Chrome) |
| Download size | 209 KiB WebAssembly (76 KiB gzip) + 13 KiB loader, no frameworks |

## What you can do on the page

* Write or load assembly (7 examples, or a new random test program) and assemble it in the browser. Errors are shown with their line numbers.
* Step one clock edge at a time, step 10, or run at 1 to 10,000 cycles per frame or at full speed.
* See each of the five stages with its PC and disassembled instruction, and what the hazard logic is doing: load-use stalls, branch mispredicts and flushes, which operands are being forwarded from EX/MEM or MEM/WB, and what the branch predictor predicts in IF.
* Follow a classic pipeline diagram (one row per dynamic instruction, one column per cycle) that marks stalls (S) and squashed instructions (X).
* See which source lines are in which stage, set breakpoints by clicking line numbers, inspect registers (changed values highlighted), memory (stores highlighted) and the console.
* Turn the branch predictor off and on and compare CPI and mispredict counts on the same program.
* Share a program as a link.
* Watch the lock-step indicator: if the CPU and the reference model ever disagree, the run stops and both records are shown side by side.

## Architecture

![Architecture: Verilog RTL is turned into C++ by Verilator, wrapped by a small C API and compiled to WebAssembly by Emscripten. In the browser the editor feeds the assembler, the image is loaded into the WebAssembly CPU, its per-cycle state drives the pipeline view, diagram and panels, and every retirement is compared with the reference ISS.](docs/architecture.svg)

### How it works

**From Verilog to WebAssembly.** `make wasm` runs Verilator twice on the unchanged RTL (`rtl/`, verified against the CPU repository with `make check-rtl`): once with the BTB + 2-bit branch predictor and once with `-GBP_ENABLE=0` (static predict-not-taken). Both C++ models are linked into one module so the page can switch between them without a reload. `--public-flat-rw` exposes the internal pipeline registers, so the wrapper can read them without adding a single debug port to the RTL.

**The C API** (`sim/cpu_sim.cpp`, under 250 lines) owns the models. After each rising edge it samples the design into a flat array of 72 words: the PC and instruction of every stage, valid bits, stall and flush signals, forwarding selects, branch prediction, the retirement port, performance counters, MMIO writes and the register file. JavaScript reads that array straight out of WebAssembly memory, so stepping costs one call. Retirements and console bytes go into ring buffers, which lets a fast run execute 50,000 cycles per call and still have every instruction checked. Reset, NOP-filled memory and the "exit store plus one more edge" end-of-test behaviour copy the Icarus testbench exactly, which is why cycle counts match it.

**Same C++, two targets.** The file is also compiled natively (`build/native/cpusim`). The test suite requires the native and WebAssembly builds to produce identical traces, which proves the Emscripten build changes nothing, and the native build makes bug injection fast.

**Assembler** (`web/js/assembler.js`). Two passes: sizes and labels first (pseudo-instructions like `li` change size with their value), then encoding. It supports all of RV32I and Zicsr, over 40 pseudo-instructions, numeric local labels, `%hi`/`%lo`, `.rept`, the usual data and alignment directives, and evaluates expressions in 64-bit like GNU `as` (the riscv-tests rely on that). The memory layout follows the CPU repository's linker script.

**Reference ISS** (`web/js/iss.js`). Written from the ISA specification and sharing no code with the RTL or the assembler. Counter CSRs (`cycle`, `instret`, `hpmcounter3..5`) depend on timing, so, as in Spike co-simulation, the value the CPU read is adopted; every other field is predicted independently and compared: PC, instruction, destination register and value, store address, data and byte mask.

**Pipeline tracker** (`web/js/tracker.js`). The hardware only shows what is in each stage right now. To draw the diagram, the tracker follows each dynamic instruction using the pipeline's own rules (EX/MEM and MEM/WB always advance; a load-use stall holds IF and ID and inserts a bubble; a mispredict squashes IF and ID) and checks its model against the real valid bits and PCs every cycle.

## Design decisions and trade-offs

* **Run the real RTL instead of a JavaScript model.** A hand-written visual model would be smaller and faster, but it would show what I think the pipeline does, not what the Verilog does. Verilating the RTL means the page and the hardware cannot drift apart. The cost is a 209 KiB module and about 2.7 M cycles/s instead of tens of millions, which is far more than an interactive page needs.
* **Read internal signals with `--public-flat-rw` instead of adding debug ports.** The RTL stays byte-identical to the CPU repository (checked in CI). The cost is that signal names in the wrapper follow Verilator's naming scheme, and the flag disables some Verilator optimisations; measured cost is small compared with the per-call overhead.
* **Two models in one module instead of a runtime parameter.** `BP_ENABLE` is a Verilog parameter that Verilator folds into the model. Linking both variants roughly doubles the module size but keeps the RTL unchanged and gives an instant on/off comparison.
* **Lock-step checking in the page, not only in tests.** It costs about 25 % speed, but every program a visitor writes is verified, and a visitor who finds a bug sees exactly where.
* **No framework, no bundler.** Plain ES modules, one CSS file. The same modules run in Node for the tests, so the code that ships is the code that is tested.
* **GNU compatibility as the assembler specification.** Rather than inventing a dialect, the assembler must match GNU `as` byte for byte, which gives an unambiguous, automatically checkable reference. Where matching GNU would need linker relaxation (a conditional branch beyond 4 KiB is silently rewritten by GNU), it reports an error instead.

## Verification

Everything below runs in CI on every push (`make test mutation e2e`), plus the optional Icarus cross-check.

| Layer | Reference | Inputs | Result |
|---|---|---|---|
| Assembler | GNU `as` + `ld` + `objcopy` | 7 examples, directed syntax file, 40 random syntax programs, 20 random executable programs, 41 preprocessed riscv-tests, 15 invalid programs (both must reject) | all byte-identical / all rejected |
| Disassembler | GNU `objdump` | 30,000 random valid instruction words of every format | 29,920 identical; 81 skipped because objdump names CSRs this core does not implement |
| CPU vs ISS | `iss.js` in lock-step | 7 examples + 41 rv32ui riscv-tests, predictor on and off | 931,661 instructions, 0 divergences, all PASS |
| CPU vs ISS, random | `iss.js` in lock-step | 2,000 constrained-random programs (forwarding chains, load-use pairs, loops, forward branches, odd-offset `jalr`, calls, CSR reads) | 1.88 M instructions, 104,577 stalls, 223,710 mispredicts, 0 divergences |
| WebAssembly vs native | the same C++ built with g++ | every program above | identical traces and counters |
| Cycle timing | golden cycle counts | every program, predictor on and off | match `tests/golden_cycles.json` |
| Verilator vs Icarus | the CPU repository's testbench | 48 programs x 2 predictor settings | cycle exact, identical traces (`make crosscheck`) |
| Diagram tracker | RTL valid bits and PCs | every example and 50 random programs, single-stepped (175 k cycles) | never disagrees |
| Page | headless Chromium | load, step, stall and flush display, 7 examples to PASS, breakpoints, error display, share link, random program | 22 / 22 |

### Bug injection

`make mutation` copies the design, injects one bug, and requires the tests to notice. A control run without a bug must pass first, so a "kill" cannot come from a broken bench.

| Component | Injected bug | Detected by |
|---|---|---|
| RTL | no EX/MEM forwarding (operand A) | branch_predictor.s (timeout) |
| RTL | no MEM/WB forwarding (operand B) | bubble_sort.s (self-check fails) |
| RTL | forwarding priority inverted | branch_predictor.s (lock-step) |
| RTL | x0 forwarded as a live value | fibonacci.s (lock-step) |
| RTL | load-use interlock removed | branch_predictor.s (timeout) |
| RTL | interlock ignores rs2 | bubble_sort.s (lock-step) |
| RTL | no flush of IF/ID on mispredict | branch_predictor.s (illegal instruction) |
| RTL | no bubble into ID/EX on mispredict | branch_predictor.s (illegal instruction) |
| RTL | register-file write-through bypass removed | branch_predictor.s (timeout) |
| RTL | SRA behaves like SRL | rv32ui-lui (self-check fails) |
| RTL | BLT compares unsigned | bubble_sort.s (self-check fails) |
| RTL | LH zero-extends | rv32ui-ld_st (self-check fails) |
| RTL | SB writes the wrong byte lane | sieve.s (self-check fails) |
| RTL | JALR does not clear bit 0 | random seed 3 (lock-step) |
| RTL | mispredict check only on branches | branch_predictor.s (lock-step) |
| RTL | predictor never predicts taken | branch_predictor.s (2927 cycles, expected 2152) |
| RTL | predictor keeps a stale target on BTB hit | branch_predictor.s (2148 cycles, expected 2152) |
| Assembler | `li` high part not rounded for a negative low part | crc32.s |
| Assembler | B-type offset bit 11 dropped | branch_predictor.s |
| Assembler | J-type offset bits 19:12 misplaced | branch_predictor.s |
| Assembler | S-type immediate high bits shifted | random syntax program |
| Assembler | `1b` resolves to the oldest definition | branch_predictor.s |
| Assembler | `.asciz` without terminating NUL | random syntax program |
| Assembler | sections ignore alignment | bubble_sort.s |
| Assembler | `bgt` does not swap its operands | bubble_sort.s |
| Assembler | `la` without %hi rounding | fibonacci.s |
| Disassembler | `bgtz` and `bltz` swapped | random words vs objdump |
| Disassembler | S-type immediate low bits wrong | random words vs objdump |
| Disassembler | `srai` printed as `srli` | random words vs objdump |
| Disassembler | J-type immediate bit 11 lost | random words vs objdump |
| Disassembler | `csrrc` decoded as `csrrs` | random words vs objdump |
| Reference ISS | SRA implemented as SRL | rv32ui-sra (lock-step) |
| Reference ISS | BLTU compares signed | rv32ui-bltu (lock-step) |
| Reference ISS | LB zero-extends | rv32ui-lb (lock-step) |
| Reference ISS | JALR keeps bit 0 | random program (lock-step) |
| Reference ISS | AUIPC ignores the PC | branch_predictor.s (lock-step) |
| Reference ISS | x0 writable | branch_predictor.s (lock-step) |
| Reference ISS | SLTIU compares signed | rv32ui-sltiu (lock-step) |

Two of these were found by the process itself: the first version of the random generator never produced a `jalr` to an odd address, so the "JALR keeps bit 0" ISS bug survived; the generator now emits odd-offset indirect jumps. The two predictor bugs are invisible to functional checks (the program still computes the right answer), which is why the examples' cycle counts are part of the test suite.

## Results

### Cycles per instruction

![CPI of each example with the branch predictor on and off](docs/cpi.svg)

| program | instructions | cycles (predictor on) | CPI on | CPI off | mispredicts on / off | load-use stalls |
|---|---:|---:|---:|---:|---:|---:|
| branch_predictor | 1,676 | 2,152 | 1.284 | 1.660 | 166 / 510 | 142 |
| bubble_sort | 1,351 | 1,687 | 1.249 | 1.527 | 68 / 256 | 198 |
| crc32 | 685 | 859 | 1.254 | 1.514 | 69 / 158 | 34 |
| fibonacci | 410,982 | 490,920 | 1.195 | 1.436 | 39,858 / 89,483 | 220 |
| hello | 199 | 246 | 1.236 | 1.608 | 3 / 40 | 39 |
| pipeline_demo | 22 | 33 | 1.500 | 1.500 | 4 / 4 | 1 |
| sieve | 38,940 | 45,904 | 1.179 | 1.608 | 2,043 / 10,398 | 2,876 |

The predictor removes 55 % to 92 % of mispredicts on loop-heavy code. Recursive `fibonacci` still mispredicts often because returns go through `jalr` to varying addresses and the BTB holds a single target per entry; a return-address stack is the natural next step (see the CPU repository). `pipeline_demo` is too short for the predictor to learn anything.

### Simulation speed

![Simulation speed of the native build, WebAssembly build and WebAssembly with lock-step checking](docs/speed.svg)

| build | cycles per second |
|---|---:|
| Native (g++ -O2) | 4.26 M |
| WebAssembly (Node 22) | 2.67 M |
| WebAssembly + lock-step ISS | 2.00 M |

Measured with `scripts/bench_crc.s` (CRC-32 over the full 64 KiB RAM, 16 M cycles), best of three runs, on the Linux machine used to build this release. WebAssembly runs at about 63 % of native speed. Numbers on your machine will differ; `make bench` prints them.

## Running it yourself

### 1. Install the tools

Everything is free and runs on a laptop. On Windows use WSL with Ubuntu 24.04 and run all commands inside it.

**Ubuntu 24.04 / WSL**

```bash
sudo apt-get update
sudo apt-get install -y git make g++ python3 verilator iverilog gcc-riscv64-unknown-elf
# Node.js 22 (any 20+ works)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
```

**macOS (Homebrew)**

```bash
brew install verilator icarus-verilog node git
brew tap riscv-software-src/riscv && brew install riscv-tools   # provides riscv64-unknown-elf-*
```

**Emscripten** (both systems), installed next to the project:

```bash
git clone --depth 1 https://github.com/emscripten-core/emsdk.git ~/emsdk
~/emsdk/emsdk install 7.0.3
~/emsdk/emsdk activate 7.0.3
source ~/emsdk/emsdk_env.sh        # run this in every new shell before 'make wasm'
```

The GNU RISC-V toolchain and Icarus are only needed for the tests that compare against them; the site itself needs only Verilator, a C++ compiler and Emscripten.

### 2. Build and open the page

```bash
git clone https://github.com/j3farsale7/rv32i-web-sim.git
cd rv32i-web-sim
source ~/emsdk/emsdk_env.sh
make wasm native        # under a minute: Verilator, g++ and em++
make serve              # then open http://localhost:8000 in a browser
```

The page must be served over HTTP (browsers do not load WebAssembly modules from `file://`). `make serve` uses Python's built-in server; any static server works.

### 3. Use it

1. The pipeline demo is loaded. Press **Step** (or `S`) and watch the five stage boxes. At cycle 3 the EX box says "rs1 forwarded from EX/MEM"; at cycle 8 the `add` in ID "waits for load in EX" and the diagram shows `S`; at cycle 13 the loop branch is mispredicted and IF and ID are marked "squashed".
2. Press **Run**. The status turns to `PASS after 33 cycles` and the right panel says `Lock-step check: 22 retired instructions match the reference ISS`.
3. Choose **Branch predictor experiment**, set Speed to Maximum and press Run. The console prints mispredicts and cycles for two loops. Untick **Branch predictor** (this reloads) and run again to see the static predictor:

   | | predictor on | predictor off |
   |---|---|---|
   | loop A (counted) | mispredicts = 2, cycles = 207 | mispredicts = 99, cycles = 401 |
   | loop B (alternating) | mispredicts = 101, cycles = 656 | mispredicts = 149, cycles = 752 |

   The 2-bit counter learns the loop-closing branch almost immediately. The branch inside loop B alternates taken / not-taken, which is the worst case for a 2-bit counter: it is wrong on every one of the 100 iterations, where static not-taken would be wrong only on the 50 taken ones. Loop B still runs faster overall only because the loop-closing branch is learned. A history-based predictor (gshare) would capture this pattern.
4. Click a line number to set a breakpoint (a red dot); Run stops each time that instruction retires.
5. Edit the program, press **Assemble & load** (Ctrl+Enter). Errors appear under the editor with line numbers.
6. **Random program** generates the same kind of program the tests use; run it at full speed and the lock-step counter climbs.

Programs talk to the outside world through memory-mapped I/O: store a byte to `0x10000000` to print it, store 1 to `0x10000004` to end with PASS (or `(n << 1) | 1` to report failure `n`). RAM is 64 KiB at address 0 and the stack usually starts at `0x10000`.

### 4. Run the tests

```bash
make test            # assembler, disassembler, lock-step, 2000 random programs, tracker (~20 s)
make mutation        # 38 injected bugs, RTL ones need a rebuild each (~10 min)
npm ci && npx playwright install chromium
make e2e             # drives the page in headless Chromium (a few seconds)
```

Real output of `make test` (abridged):

```
assembler vs GNU as: 83 passed, 0 failed
disassembler vs GNU objdump: 29920 passed, 0 failed
7 examples + 41 riscv-tests, each with predictor on and off; 931661 retired instructions checked against the ISS
lock-step (wasm CPU vs ISS): 636 passed, 0 failed
2000 random programs: 1880980 instructions, 2436977 cycles, 104577 load-use stalls, 223710 mispredicts checked in 3.8 s
random differential test: 4000 passed, 0 failed
pipeline tracker: 285 passed, 0 failed
```

Each line is `passed` checks and `failed` checks; any failure prints the program, the seed and the first mismatching field. A random-program failure is reproducible with `node tests/test_random.mjs --first <seed> --seeds 1`, and `node -e "import('./web/js/progen.js').then(m => console.log(m.generateProgram(<seed>)))"` prints its source.

### 5. Other commands

```bash
make run PROG=web/examples/hello.s          # assemble and run on the native simulator
make run PROG=web/examples/sieve.s NOBP=1   # same, predictor off
node scripts/asm.mjs web/examples/crc32.s --list   # listing: address, word, disassembly, source
make bench           # CPI and speed tables (build/bench.md)
make figures         # regenerate docs/*.svg and docs/screenshot.png from real runs
make crosscheck CPU_REPO=../rv32i-pipeline-cpu    # cycle-exact comparison with the Icarus testbench
make lint            # Verilator -Wall on the RTL
make site            # the deployable site in dist/
```

`make run PROG=web/examples/hello.s` prints:

```
Hello from a 5-stage RISC-V pipeline!

PERF cycles=246 instret=199 cpi=1.236 load_stalls=39 branches=78 mispredicts=3
RESULT: PASS code=0
```

and leaves the retirement trace in `build/prog.trace` (PC, instruction, rd, value, store address, store data, byte mask), the same format as the CPU repository, so the two can be diffed.

### 6. Extending it

* **New example:** add `web/examples/name.s` and a line in the `EXAMPLES` list at the top of `web/js/app.js`. The tests pick it up automatically; run `node tests/test_lockstep.mjs --update-golden` once to record its cycle counts.
* **Changing the CPU:** copy the new RTL into `rtl/`, regenerate `rtl/SHA256SUMS`, `make wasm native test`. If the timing changed on purpose, update the golden cycle counts and check the result with `make crosscheck`.
* **New instruction (for example the M extension):** the RTL, the assembler tables, the disassembler and the ISS each need it; the GNU comparisons and the lock-step test then tell you if any of the four disagree.

## Limitations and future work

* RV32I + read-only counter CSRs only, like the CPU: no M extension, no traps or interrupts, `ecall`/`ebreak` are no-ops, misaligned accesses are reported by the ISS as an error.
* Assembly only. Compiling C in the browser would need a RISC-V compiler in WebAssembly (for example clang); a good next step.
* The assembler reports conditional branches further than 4 KiB as errors instead of relaxing them like GNU does, and has no macros (`.macro`) or `.include`.
* At full speed the pipeline diagram shows only the last cycles of each frame; single-step for a complete picture.
* Future work: waveform view of selected signals, VCD export, C support via clang compiled to WebAssembly, and showing the predictor's BTB contents live.

## Repository layout

```
rtl/            Verilog RTL from rv32i-pipeline-cpu (unchanged, SHA256SUMS)
sim/            C API around the Verilated models + native command-line front end
web/            the site: index.html, style.css, js/ (assembler, disassembler, ISS,
                lock-step checker, pipeline tracker, random program generator, UI), examples/
tests/          test scripts, GNU and Icarus helpers, vendored rv32ui riscv-tests, golden cycle counts
scripts/        benchmark, figures, command-line assembler
docs/           figures produced by 'make figures' from real runs
```

## Licence

MIT, see [LICENSE](LICENSE). The riscv-tests in `tests/riscv-tests` are BSD-3-Clause (see their LICENSE file).
