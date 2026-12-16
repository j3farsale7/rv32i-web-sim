# syntax.s - directed assembler test: odd but legal syntax that GNU as accepts
    .equ CONST, 21
    .section .text.init
    .globl _start
_start: la sp, stack_top; li a0, 0
    addi a0 , a0 ,  1          # spaces around commas
L1: L2: addi x1, x2, -1
    lw   a1, (sp)
    lw   a2, 0x10 ( sp )
    sw   a2, -4(sp)
    li   t0, 0x80000000
    li   t1, -1
    li   t2, 0xfffff800
    li   t3, 0x7ffff800
    li   t4, 'A'
    li   t5, (1 << 12) | 0x34
    li   t6, CONST * 2 - 1
    lui  a3, %hi(table)
    addi a3, a3, %lo(table)
    lw   a4, %lo(table)(a3)
    csrr a5, mhartid
    csrrs a6, 0xC00, zero
    fence
    beq  a0, a1, 1f
    bnez a0, L1
1:  jal  ra, func
    call func
    j    2f
    .align 3
2:  tail func
func:
    ret
    .section .rodata
table: .word 1, 2, 3, table, func
    .ascii "abc"
    .byte 0x41, '\n'
    .data
    .p2align 4
stack: .space 64
stack_top:
