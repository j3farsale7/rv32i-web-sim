// Minimal bare-metal environment for the official riscv-tests (rv32ui).
// Replaces the "p" environment: no traps/CSR setup, results reported via
// the SoC's MMIO exit register (1 = pass, (TESTNUM<<1)|1 = fail).
#ifndef _ENV_RV32_PIPELINE_H
#define _ENV_RV32_PIPELINE_H

#define RVTEST_RV32U
#define RVTEST_RV64U RVTEST_RV32U
#define TESTNUM gp

#define RVTEST_CODE_BEGIN       \
        .section .text.init;    \
        .align 6;               \
        .globl _start;          \
_start:                         \
        li TESTNUM, 0;

#define RVTEST_CODE_END         \
1:      j 1b;

#define RVTEST_PASS             \
        li a0, 1;               \
        li t6, 0x10000004;      \
        sw a0, 0(t6);           \
1:      j 1b;

#define RVTEST_FAIL             \
        sll a0, TESTNUM, 1;     \
        or  a0, a0, 1;          \
        li t6, 0x10000004;      \
        sw a0, 0(t6);           \
1:      j 1b;

#define EXTRA_DATA
#define RVTEST_DATA_BEGIN EXTRA_DATA .align 4; .global begin_signature; begin_signature:
#define RVTEST_DATA_END   .align 4; .global end_signature; end_signature:

#endif
