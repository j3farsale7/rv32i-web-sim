// ---------------------------------------------------------------------------
// cpu_sim.cpp - C API around the Verilator model of the RV32I SoC
//
// The same file is compiled two ways:
//   * with Emscripten into web/build/cpu.wasm (what the website runs)
//   * with g++ into build/native/cpusim (used by the test suite for fast
//     mutation runs and to prove the WebAssembly build behaves identically)
//
// Two models are linked in: Vsoc_bp (BTB + BHT branch predictor) and
// Vsoc_nobp (static predict-not-taken), so the page can switch between them.
//
// Every cycle the harness samples the pipeline (after combinational settle,
// before the rising edge) into a flat uint32 array that JavaScript reads
// straight out of linear memory. Retirements and console bytes are queued in
// ring buffers so a fast "run" can still be checked against the ISS.
// ---------------------------------------------------------------------------
#include <cstdint>
#include <cstring>
#include <memory>
#include "verilated.h"
#include "Vsoc_bp.h"
#include "Vsoc_bp___024root.h"
#include "Vsoc_nobp.h"
#include "Vsoc_nobp___024root.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define API extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define API extern "C"
#endif

// Verilator wants this symbol when the model uses $time.
double sc_time_stamp() { return 0; }

// ---------------------------------------------------------------- layout
// Indices into the state array. Mirrored in web/js/cpu.js (keep in sync).
enum {
    S_CYCLE = 0, S_INSTRET = 1,
    S_IF_PC = 2, S_IF_INSTR = 3, S_IF_PRED_TAKEN = 4, S_IF_PRED_NEXT = 5,
    S_ID_VALID = 6, S_ID_PC = 7, S_ID_INSTR = 8,
    S_EX_VALID = 9, S_EX_PC = 10, S_EX_INSTR = 11,
    S_MEM_VALID = 12, S_MEM_PC = 13, S_MEM_INSTR = 14,
    S_WB_VALID = 15, S_WB_PC = 16, S_WB_INSTR = 17,
    S_STALL = 18, S_FLUSH = 19, S_FWD_A = 20, S_FWD_B = 21, S_EX_NEXT = 22,
    S_RET_VALID = 23, S_RET_RD = 24, S_RET_WDATA = 25,
    S_RET_WSTRB = 26, S_RET_MADDR = 27, S_RET_MWDATA = 28, S_RET_ILLEGAL = 29,
    S_LOAD_STALLS = 30, S_BRANCHES = 31, S_MISPREDICTS = 32,
    S_MMIO_WE = 33, S_MMIO_ADDR = 34, S_MMIO_WDATA = 35,
    S_STATUS = 36, S_EXIT_CODE = 37,
    S_REGS = 40,                 // x0..x31
    S_LEN = 72
};

// Simulation status (S_STATUS)
enum { ST_RUNNING = 0, ST_PASS = 1, ST_FAIL = 2, ST_ILLEGAL = 3, ST_BREAK = 4 };

static const int MEM_WORDS = 16384;
static const int RET_CAP   = 1 << 16;     // retirement ring entries
static const int CON_CAP   = 1 << 14;     // console ring bytes
static const int MAX_BP    = 16;

struct Retire { uint32_t pc, instr, rd, wdata, maddr, mwdata, wstrb, cycle; };

static uint32_t g_state[S_LEN];
static Retire   g_ret[RET_CAP];
static uint32_t g_ret_head = 0, g_ret_tail = 0;   // tail = next write
static uint8_t  g_con[CON_CAP];
static uint32_t g_con_head = 0, g_con_tail = 0;
static uint32_t g_image[MEM_WORDS];               // program image, reloaded on reset
static uint32_t g_bp[MAX_BP];
static int      g_nbp = 0;
static int      g_use_bp = 1;
static int      g_exit_pending = 0;               // exit store seen, finish next cycle

static std::unique_ptr<VerilatedContext> g_ctx;
static std::unique_ptr<Vsoc_bp>   g_m_bp;
static std::unique_ptr<Vsoc_nobp> g_m_nobp;

// ------------------------------------------------------ model helpers
// The two models have identical structure, so one template serves both.
template <class M> static void model_tick(M* m) {
    m->clk = 1; m->eval();
    m->clk = 0; m->eval();
}

template <class M> static void model_reset(M* m) {
    auto* r = m->rootp;
    for (int i = 0; i < MEM_WORDS; i++) r->soc__DOT__mem[i] = g_image[i];
    for (int i = 0; i < 31; i++) r->soc__DOT__u_core__DOT__u_rf__DOT__regs[i] = 0;
    m->clk = 0; m->rst = 1; m->eval();
    for (int i = 0; i < 3; i++) model_tick(m);      // same as tb_soc.v
    m->rst = 0; m->eval();
}

template <class M> static void model_sample(M* m) {
    auto* r = m->rootp;
    uint32_t* s = g_state;
    s[S_CYCLE]         = (uint32_t)r->soc__DOT__u_core__DOT__perf_cycles;
    s[S_INSTRET]       = (uint32_t)r->soc__DOT__u_core__DOT__perf_instret;
    s[S_IF_PC]         = r->soc__DOT__u_core__DOT__pc;
    s[S_IF_INSTR]      = r->soc__DOT__mem[(r->soc__DOT__u_core__DOT__pc >> 2) & (MEM_WORDS - 1)];
    s[S_IF_PRED_TAKEN] = r->soc__DOT__u_core__DOT__bp_taken;
    s[S_IF_PRED_NEXT]  = r->soc__DOT__u_core__DOT__pred_next;
    s[S_ID_VALID]      = r->soc__DOT__u_core__DOT__ifid_valid;
    s[S_ID_PC]         = r->soc__DOT__u_core__DOT__ifid_pc;
    s[S_ID_INSTR]      = r->soc__DOT__u_core__DOT__ifid_instr;
    s[S_EX_VALID]      = r->soc__DOT__u_core__DOT__idex_valid;
    s[S_EX_PC]         = r->soc__DOT__u_core__DOT__idex_pc;
    s[S_EX_INSTR]      = r->soc__DOT__u_core__DOT__idex_instr;
    s[S_MEM_VALID]     = r->soc__DOT__u_core__DOT__exmem_valid;
    s[S_MEM_PC]        = r->soc__DOT__u_core__DOT__exmem_pc;
    s[S_MEM_INSTR]     = r->soc__DOT__u_core__DOT__exmem_instr;
    s[S_WB_VALID]      = r->soc__DOT__u_core__DOT__memwb_valid;
    s[S_WB_PC]         = r->soc__DOT__u_core__DOT__memwb_pc;
    s[S_WB_INSTR]      = r->soc__DOT__u_core__DOT__memwb_instr;
    s[S_STALL]         = r->soc__DOT__u_core__DOT__stall_if;
    s[S_FLUSH]         = r->soc__DOT__u_core__DOT__ex_mispredict;
    s[S_FWD_A]         = r->soc__DOT__u_core__DOT__fwd_a;
    s[S_FWD_B]         = r->soc__DOT__u_core__DOT__fwd_b;
    s[S_EX_NEXT]       = r->soc__DOT__u_core__DOT__ex_actual_next;
    s[S_RET_VALID]     = r->soc__DOT__u_core__DOT__rvfi_valid;
    s[S_RET_RD]        = r->soc__DOT__u_core__DOT__rvfi_rd;
    s[S_RET_WDATA]     = r->soc__DOT__u_core__DOT__rvfi_rd_wdata;
    s[S_RET_WSTRB]     = r->soc__DOT__u_core__DOT__rvfi_mem_wstrb;
    s[S_RET_MADDR]     = r->soc__DOT__u_core__DOT__rvfi_mem_addr;
    s[S_RET_MWDATA]    = r->soc__DOT__u_core__DOT__rvfi_mem_wdata;
    s[S_RET_ILLEGAL]   = r->soc__DOT__u_core__DOT__rvfi_illegal;
    s[S_LOAD_STALLS]   = r->soc__DOT__u_core__DOT__perf_load_stalls;
    s[S_BRANCHES]      = r->soc__DOT__u_core__DOT__perf_branches;
    s[S_MISPREDICTS]   = r->soc__DOT__u_core__DOT__perf_mispredicts;
    s[S_MMIO_WE]       = m->mmio_we;
    s[S_MMIO_ADDR]     = m->mmio_addr;
    s[S_MMIO_WDATA]    = m->mmio_wdata;
    s[S_REGS] = 0;
    for (int i = 1; i < 32; i++) s[S_REGS + i] = r->soc__DOT__u_core__DOT__u_rf__DOT__regs[i - 1];
}

template <class M> static uint32_t* model_mem(M* m) { return &m->rootp->soc__DOT__mem[0]; }

#define WITH_MODEL(EXPR) do { if (g_use_bp) { auto* m = g_m_bp.get(); EXPR; } \
                              else         { auto* m = g_m_nobp.get(); EXPR; } } while (0)

// ------------------------------------------------- per-cycle bookkeeping
// Called after model_sample(): consumes this cycle's retirement and MMIO
// write exactly the way tb_soc.v does at the rising edge.
static void observe_cycle() {
    uint32_t* s = g_state;
    if (s[S_RET_VALID]) {
        if (s[S_RET_ILLEGAL]) { s[S_STATUS] = ST_ILLEGAL; return; }
        Retire& e = g_ret[g_ret_tail % RET_CAP];
        e.pc = s[S_WB_PC]; e.instr = s[S_WB_INSTR];
        e.rd = s[S_RET_RD]; e.wdata = s[S_RET_WDATA];
        uint32_t st = s[S_RET_WSTRB];
        uint32_t mask = 0;
        for (int b = 0; b < 4; b++) if (st & (1u << b)) mask |= 0xFFu << (8 * b);
        e.maddr  = st ? s[S_RET_MADDR] : 0;
        e.mwdata = s[S_RET_MWDATA] & mask;
        e.wstrb  = st;
        e.cycle  = s[S_CYCLE];
        g_ret_tail++;
        if (g_ret_tail - g_ret_head > RET_CAP) g_ret_head = g_ret_tail - RET_CAP;
    }
    if (s[S_MMIO_WE]) {
        if (s[S_MMIO_ADDR] == 0x10000000u) {
            g_con[g_con_tail % CON_CAP] = (uint8_t)s[S_MMIO_WDATA];
            g_con_tail++;
            if (g_con_tail - g_con_head > CON_CAP) g_con_head = g_con_tail - CON_CAP;
        } else if (s[S_MMIO_ADDR] == 0x10000004u) {
            s[S_EXIT_CODE] = s[S_MMIO_WDATA];
            g_exit_pending = 1;
        }
    }
}

// ================================================================== API
API void sim_init() {
    if (g_ctx) return;
    g_ctx.reset(new VerilatedContext);
    g_m_bp.reset(new Vsoc_bp(g_ctx.get()));
    g_m_nobp.reset(new Vsoc_nobp(g_ctx.get()));
    for (int i = 0; i < MEM_WORDS; i++) g_image[i] = 0x00000013u;   // NOP fill, as in tb
}

API void sim_select_predictor(int enable) { g_use_bp = enable ? 1 : 0; }

API int sim_mem_words() { return MEM_WORDS; }

// Program image: clear to NOPs, then write words; applied on sim_reset().
API void sim_clear_image() { for (int i = 0; i < MEM_WORDS; i++) g_image[i] = 0x00000013u; }
API void sim_set_image_word(uint32_t idx, uint32_t v) { if (idx < (uint32_t)MEM_WORDS) g_image[idx] = v; }

API void sim_reset() {
    memset(g_state, 0, sizeof g_state);
    g_ret_head = g_ret_tail = 0;
    g_con_head = g_con_tail = 0;
    g_exit_pending = 0;
    WITH_MODEL(model_reset(m); model_sample(m));
}

// Run up to n cycles. Returns the status (0 = still running).
// Stops early on exit, illegal instruction, or a breakpoint (an instruction
// at a breakpoint PC retiring).
API int sim_step(uint32_t n) {
    uint32_t* s = g_state;
    if (s[S_STATUS] != ST_RUNNING && s[S_STATUS] != ST_BREAK) return s[S_STATUS];
    s[S_STATUS] = ST_RUNNING;
    for (uint32_t i = 0; i < n; i++) {
        observe_cycle();
        if (s[S_STATUS] == ST_ILLEGAL) return ST_ILLEGAL;
        int hit = 0;
        if (g_nbp && s[S_RET_VALID])
            for (int k = 0; k < g_nbp; k++) if (g_bp[k] == s[S_WB_PC]) hit = 1;
        int finishing = g_exit_pending;
        WITH_MODEL(model_tick(m); model_sample(m));
        if (finishing) {
            // tb_soc.v waits one more edge after the exit store, then stops.
            observe_cycle();
            WITH_MODEL(model_tick(m); model_sample(m));
            g_exit_pending = 0;
            s[S_STATUS] = (s[S_EXIT_CODE] == 1) ? ST_PASS : ST_FAIL;
            return s[S_STATUS];
        }
        if (hit) { s[S_STATUS] = ST_BREAK; return ST_BREAK; }
    }
    return s[S_STATUS];
}

API uint32_t* sim_state() { return g_state; }
API int sim_state_len() { return S_LEN; }

API uint32_t* sim_mem() { uint32_t* p = nullptr; WITH_MODEL(p = model_mem(m)); return p; }

// Retirement queue: entries [head, tail) as 8 uint32 each.
API uint32_t sim_retire_count() { return g_ret_tail - g_ret_head; }
API Retire*  sim_retire_ptr(uint32_t i) { return &g_ret[(g_ret_head + i) % RET_CAP]; }
API void     sim_retire_drop(uint32_t n) { g_ret_head += n; if (g_ret_head > g_ret_tail) g_ret_head = g_ret_tail; }

API uint32_t sim_console_count() { return g_con_tail - g_con_head; }
API int      sim_console_byte(uint32_t i) { return g_con[(g_con_head + i) % CON_CAP]; }
API void     sim_console_drop(uint32_t n) { g_con_head += n; if (g_con_head > g_con_tail) g_con_head = g_con_tail; }

API void sim_clear_breakpoints() { g_nbp = 0; }
API void sim_add_breakpoint(uint32_t pc) { if (g_nbp < MAX_BP) g_bp[g_nbp++] = pc; }
