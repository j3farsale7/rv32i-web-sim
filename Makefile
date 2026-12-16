# ---------------------------------------------------------------------------
# rv32i-web-sim - build, test and site flow
#
#   make wasm        Verilate the RTL and compile it to web/build/cpu.{js,wasm}
#   make native      same C++ built natively (build/native/cpusim)
#   make serve       build and serve the site on http://localhost:8000
#   make run PROG=web/examples/hello.s [NOBP=1]
#                    assemble a program and run it on the native simulator
#   make test        full test suite (assembler, disassembler, lock-step, random)
#   make mutation    inject bugs into RTL, assembler and disassembler; all must be caught
#   make e2e         drive the real page in headless Chrome
#   make bench       simulation speed and CPI tables (build/bench.md)
#   make figures     regenerate docs/*.svg and docs/screenshot.png from real runs
#   make crosscheck CPU_REPO=../rv32i-pipeline-cpu
#                    cycle-exact comparison against the Icarus testbench
#   make site        assemble the deployable site in dist/
#   make lint        Verilator -Wall lint of the RTL
# ---------------------------------------------------------------------------
B        := build
RTL_DIR  ?= rtl
RTL      := $(sort $(wildcard $(RTL_DIR)/*.v))
NATIVE_OUT ?= $(B)/native/cpusim
VINC     := $(shell verilator --getenv VERILATOR_ROOT 2>/dev/null)/include
VFLAGS   := --cc --public-flat-rw -I$(RTL_DIR) -Wall -Wno-fatal --top-module soc -O3
VSRC     := verilated.cpp verilated_threads.cpp
CROSS    ?= riscv64-unknown-elf-
NODE     ?= node
SEEDS    ?= 2000
CXXFLAGS := -O2 -std=c++17 -I$(VINC) -I$(VINC)/vltstd -Wno-unused-variable
EMFLAGS  := -O2 -std=c++17 -DVL_IGNORE_UNKNOWN_ARCH -include cstdint -include type_traits -I$(VINC) -I$(VINC)/vltstd -Wno-unused-variable \
            -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createCpuModule \
            -sALLOW_MEMORY_GROWTH=1 -sENVIRONMENT=web,node \
            -sEXPORTED_RUNTIME_METHODS=HEAPU32,HEAPU8

.PHONY: all wasm native native-mut test test-asm test-disasm test-lockstep test-random test-tracker \
        run mutation e2e screenshot bench figures crosscheck site serve lint check-rtl clean
all: wasm native

# ------------------------------------------------------------ Verilator
# Two models from the same RTL: with and without the branch predictor.
$(B)/vl_bp/Vsoc_bp.h: $(RTL)
	@mkdir -p $(@D)
	verilator $(VFLAGS) --prefix Vsoc_bp -Mdir $(@D) $(RTL) 2> $(B)/vl_bp.log || (cat $(B)/vl_bp.log; false)

$(B)/vl_nobp/Vsoc_nobp.h: $(RTL)
	@mkdir -p $(@D)
	verilator $(VFLAGS) --prefix Vsoc_nobp -GBP_ENABLE=0 -Mdir $(@D) $(RTL) 2> $(B)/vl_nobp.log || (cat $(B)/vl_nobp.log; false)

VMODELS := $(B)/vl_bp/Vsoc_bp.h $(B)/vl_nobp/Vsoc_nobp.h
VCPP     = $(wildcard $(B)/vl_bp/*.cpp) $(wildcard $(B)/vl_nobp/*.cpp) $(addprefix $(VINC)/,$(VSRC))

# --------------------------------------------------------------- native
native: $(NATIVE_OUT)
native-mut: $(NATIVE_OUT)        # used by tests/mutation.mjs with a mutated RTL_DIR
$(NATIVE_OUT): $(VMODELS) sim/cpu_sim.cpp sim/native_main.cpp
	@mkdir -p $(@D)
	$(CXX) $(CXXFLAGS) -I$(B)/vl_bp -I$(B)/vl_nobp -o $@ sim/cpu_sim.cpp sim/native_main.cpp $(VCPP) -lpthread

# ----------------------------------------------------------------- wasm
wasm: web/build/cpu.js
web/build/cpu.js: $(VMODELS) sim/cpu_sim.cpp
	@mkdir -p $(@D)
	em++ $(EMFLAGS) -I$(B)/vl_bp -I$(B)/vl_nobp -o $@ sim/cpu_sim.cpp $(VCPP)

# ------------------------------------------------- command-line runs
PROG ?= web/examples/hello.s
run: native
	@mkdir -p $(B)
	$(NODE) scripts/asm.mjs $(PROG) -o $(B)/prog.hex
	$(B)/native/cpusim $(if $(NOBP),--nobp,) --trace $(B)/prog.trace $(B)/prog.hex

# ---------------------------------------------------------------- tests
test: test-asm test-disasm test-lockstep test-random test-tracker

test-asm:
	$(NODE) tests/test_assembler.mjs --cross $(CROSS)

test-disasm:
	$(NODE) tests/test_disasm.mjs --cross $(CROSS)

test-lockstep: wasm native
	$(NODE) tests/test_lockstep.mjs --cross $(CROSS)

test-tracker: wasm
	$(NODE) tests/test_tracker.mjs

test-random: wasm
	$(NODE) tests/test_random.mjs --seeds $(SEEDS)

mutation: wasm native
	$(NODE) tests/mutation.mjs --cross $(CROSS) --report $(B)/mutation.md

e2e: wasm
	$(NODE) tests/e2e.mjs

screenshot: wasm
	$(NODE) tests/e2e.mjs --screenshot docs/screenshot.png

bench: wasm native
	$(NODE) scripts/bench.mjs --out $(B)/bench.md --json $(B)/bench.json

figures: bench screenshot
	$(NODE) scripts/figures.mjs --bench $(B)/bench.json --out docs

CPU_REPO ?= ../rv32i-pipeline-cpu
crosscheck: native
	$(NODE) tests/crosscheck_icarus.mjs --cpu-repo $(CPU_REPO)

# ----------------------------------------------------------------- site
site: wasm
	rm -rf dist && mkdir -p dist
	cp -r web/index.html web/style.css web/js web/examples web/build dist/
	touch dist/.nojekyll

serve: wasm
	@echo "Open http://localhost:8000"
	cd web && python3 -m http.server 8000

lint:
	verilator --lint-only -Wall -Irtl $(RTL) --top-module soc

check-rtl:
	cd rtl && sha256sum -c SHA256SUMS

clean:
	rm -rf $(B) web/build dist
