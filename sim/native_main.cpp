// ---------------------------------------------------------------------------
// native_main.cpp - command-line front end for cpu_sim.cpp (native build)
//
//   cpusim [--nobp] [--max N] [--trace FILE] [--quiet] program.hex
//
// Output format matches the Icarus testbench of the CPU repository
// (PERF / RESULT lines, retirement trace columns) so results can be compared
// line for line.
// ---------------------------------------------------------------------------
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

extern "C" {
void      sim_init();
void      sim_select_predictor(int);
void      sim_clear_image();
void      sim_set_image_word(uint32_t, uint32_t);
void      sim_reset();
int       sim_step(uint32_t);
uint32_t* sim_state();
uint32_t  sim_retire_count();
uint32_t* sim_retire_ptr(uint32_t);
void      sim_retire_drop(uint32_t);
uint32_t  sim_console_count();
int       sim_console_byte(uint32_t);
void      sim_console_drop(uint32_t);
}

static void drain(FILE* tf, bool quiet) {
    uint32_t n = sim_retire_count();
    for (uint32_t i = 0; i < n && tf; i++) {
        uint32_t* e = sim_retire_ptr(i);
        fprintf(tf, "%08x %08x %02u %08x %08x %08x %x\n",
                e[0], e[1], e[2], e[3], e[4], e[5], e[6]);
    }
    sim_retire_drop(n);
    uint32_t c = sim_console_count();
    for (uint32_t i = 0; i < c; i++) if (!quiet) putchar(sim_console_byte(i));
    sim_console_drop(c);
}

int main(int argc, char** argv) {
    bool bp = true, quiet = false;
    unsigned long maxc = 2000000;
    const char* hex = nullptr;
    const char* trace = nullptr;
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--nobp")) bp = false;
        else if (!strcmp(argv[i], "--quiet")) quiet = true;
        else if (!strcmp(argv[i], "--max") && i + 1 < argc) maxc = strtoul(argv[++i], nullptr, 0);
        else if (!strcmp(argv[i], "--trace") && i + 1 < argc) trace = argv[++i];
        else hex = argv[i];
    }
    if (!hex) { fprintf(stderr, "usage: cpusim [--nobp] [--max N] [--trace F] [--quiet] prog.hex\n"); return 2; }

    sim_init();
    sim_select_predictor(bp);
    sim_clear_image();
    FILE* hf = fopen(hex, "r");
    if (!hf) { perror(hex); return 2; }
    char line[256];
    uint32_t idx = 0;
    while (fgets(line, sizeof line, hf)) {
        char* p = line;
        while (*p == ' ' || *p == '\t') p++;
        if (*p == '@') { idx = strtoul(p + 1, nullptr, 16); continue; }
        if (*p == '\n' || *p == 0 || *p == '/') continue;
        sim_set_image_word(idx++, (uint32_t)strtoul(p, nullptr, 16));
    }
    fclose(hf);
    sim_reset();

    FILE* tf = trace ? fopen(trace, "w") : nullptr;
    int st = 0;
    uint32_t* s = sim_state();
    while (true) {
        st = sim_step(4096);
        drain(tf, quiet);
        if (st != 0) break;
        if (s[0] >= maxc) break;
    }
    if (tf) fclose(tf);

    uint32_t cyc = s[0], ins = s[1];
    printf("\nPERF cycles=%u instret=%u cpi=%.3f load_stalls=%u branches=%u mispredicts=%u\n",
           cyc, ins, ins ? (double)cyc / ins : 0.0, s[30], s[31], s[32]);
    const char* res = st == 1 ? "PASS" : st == 2 ? "FAIL" : st == 3 ? "ILLEGAL" : "TIMEOUT";
    unsigned code = st == 2 ? (s[37] >> 1) : 0;
    printf("RESULT: %s code=%u\n", res, code);
    return st == 1 ? 0 : 1;
}
