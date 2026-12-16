# branch_predictor.s - the program measures itself with the performance
# counters (hpmcounter3 = mispredicts, mcycle, minstret) for two loops:
#   A: a regular counted loop (the BTB + 2-bit counter learns it)
#   B: a branch that alternates taken / not taken (2-bit counters struggle)
# Toggle "branch predictor" in the toolbar and compare the printed numbers.
    .equ CONSOLE, 0x10000000
    .equ EXIT,    0x10000004

    .text
    .globl _start
_start:
    li   sp, 0x10000
    # ---------------------------------------------------- loop A
    csrr s0, hpmcounter3
    csrr s1, cycle
    li   t0, 100
1:  addi t0, t0, -1
    bnez t0, 1b
    csrr s2, hpmcounter3
    csrr s3, cycle
    la   a0, msg_a
    sub  a1, s2, s0
    sub  a2, s3, s1
    call report
    # ---------------------------------------------------- loop B
    csrr s0, hpmcounter3
    csrr s1, cycle
    li   t0, 100
    li   t1, 0
2:  xori t1, t1, 1          # t1 = 1, 0, 1, 0, ...
    beqz t1, 3f             # alternates every iteration
    nop
3:  addi t0, t0, -1
    bnez t0, 2b
    csrr s2, hpmcounter3
    csrr s3, cycle
    la   a0, msg_b
    sub  a1, s2, s0
    sub  a2, s3, s1
    call report

    li   t0, EXIT
    li   t1, 1
    sw   t1, 0(t0)
1:  j    1b

# report(a0 = label, a1 = mispredicts, a2 = cycles)
report:
    addi sp, sp, -16
    sw   ra, 12(sp)
    sw   a1, 8(sp)
    sw   a2, 4(sp)
    call puts
    lw   a0, 8(sp)
    call print_dec
    la   a0, msg_cyc
    call puts
    lw   a0, 4(sp)
    call print_dec
    li   a0, '\n'
    call putc
    lw   ra, 12(sp)
    addi sp, sp, 16
    ret

putc:
    li   t0, CONSOLE
    sb   a0, 0(t0)
    ret

puts:
    li   t0, CONSOLE
1:  lbu  t1, 0(a0)
    beqz t1, 2f
    sb   t1, 0(t0)
    addi a0, a0, 1
    j    1b
2:  ret

print_dec:
    li   t0, CONSOLE
    la   t1, pow10
    li   t3, 0
1:  lw   t2, 0(t1)
    beqz t2, 4f
    li   t4, 0
2:  bltu a0, t2, 3f
    sub  a0, a0, t2
    addi t4, t4, 1
    j    2b
3:  addi t1, t1, 4
    or   t3, t3, t4
    beqz t3, 1b
    addi t4, t4, '0'
    sb   t4, 0(t0)
    j    1b
4:  bnez t3, 5f
    li   t4, '0'
    sb   t4, 0(t0)
5:  ret

    .section .rodata
msg_a:   .asciz "loop A (counted):     mispredicts = "
msg_b:   .asciz "loop B (alternating): mispredicts = "
msg_cyc: .asciz ", cycles = "
    .p2align 2
pow10: .word 1000000000, 100000000, 10000000, 1000000, 100000, 10000, 1000, 100, 10, 1, 0
