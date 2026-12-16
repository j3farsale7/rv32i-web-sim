# sieve.s - Sieve of Eratosthenes up to 1000 using a byte array, then count
# the primes (there are 168 below 1000) and print them.
    .equ CONSOLE, 0x10000000
    .equ EXIT,    0x10000004
    .equ LIMIT, 1000

    .text
    .globl _start
_start:
    li   sp, 0x10000
    la   s0, flags          # flags[i] = 1 means "i is composite"
    li   s1, 2              # p
sieve:
    mv   t0, s1             # p*p without a multiplier: add p, p times
    li   t1, 0
    mv   t2, s1
1:  add  t1, t1, t0
    addi t2, t2, -1
    bnez t2, 1b
    li   t3, LIMIT
    bge  t1, t3, count      # p*p >= LIMIT: done
    add  t4, s0, s1
    lbu  t5, 0(t4)
    bnez t5, nextp          # p already marked composite
    li   t6, 1
mark:
    add  t4, s0, t1
    sb   t6, 0(t4)
    add  t1, t1, s1         # next multiple
    blt  t1, t3, mark
nextp:
    addi s1, s1, 1
    j    sieve

count:
    li   s1, 2
    li   s2, 0              # number of primes
    li   s3, 0              # last prime found
loop:
    add  t4, s0, s1
    lbu  t5, 0(t4)
    bnez t5, skip
    addi s2, s2, 1
    mv   s3, s1
    mv   a0, s1
    call print_dec
    li   a0, ' '
    call putc
skip:
    addi s1, s1, 1
    li   t3, LIMIT
    blt  s1, t3, loop

    li   a0, '\n'
    call putc
    li   t0, 168
    bne  s2, t0, fail
    li   t0, 997
    bne  s3, t0, fail
    li   a0, 1
    j    finish
fail:
    li   a0, 3
finish:
    li   t0, EXIT
    sw   a0, 0(t0)
1:  j    1b

putc:
    li   t0, CONSOLE
    sb   a0, 0(t0)
    ret

# print_dec(a0 = unsigned value)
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
    .p2align 2
pow10: .word 1000000000, 100000000, 10000000, 1000000, 100000, 10000, 1000, 100, 10, 1, 0
    .bss
flags: .space LIMIT
