# fibonacci.s - recursive fib(n) with a real call stack, then an iterative
# version as a cross-check. Prints the first 20 Fibonacci numbers.
    .equ CONSOLE, 0x10000000
    .equ EXIT,    0x10000004

    .text
    .globl _start
_start:
    li   sp, 0x10000        # stack grows down from the top of RAM
    li   s0, 0              # n
    li   s1, 20
next:
    mv   a0, s0
    call fib_rec            # a0 = fib(n), recursive
    mv   s2, a0
    mv   a0, s0
    call fib_iter           # a0 = fib(n), iterative
    bne  a0, s2, fail       # the two versions must agree
    mv   a0, s2
    call print_dec
    li   a0, ' '
    call putc
    addi s0, s0, 1
    blt  s0, s1, next
    li   a0, '\n'
    call putc
    li   t0, 4181           # fib(19)
    bne  s2, t0, fail
    li   a0, 1
    j    finish
fail:
    li   a0, 3
finish:
    li   t0, EXIT
    sw   a0, 0(t0)
1:  j    1b

# fib_rec(a0 = n) -> a0. Classic two-call recursion.
fib_rec:
    li   t0, 2
    blt  a0, t0, 2f         # fib(0) = 0, fib(1) = 1
    addi sp, sp, -12
    sw   ra, 8(sp)
    sw   s0, 4(sp)
    sw   s1, 0(sp)
    mv   s0, a0
    addi a0, a0, -1
    call fib_rec
    mv   s1, a0             # fib(n-1)
    addi a0, s0, -2
    call fib_rec
    add  a0, a0, s1         # fib(n-1) + fib(n-2)
    lw   s1, 0(sp)
    lw   s0, 4(sp)
    lw   ra, 8(sp)
    addi sp, sp, 12
2:  ret

# fib_iter(a0 = n) -> a0
fib_iter:
    li   t0, 0
    li   t1, 1
1:  beqz a0, 2f
    add  t2, t0, t1
    mv   t0, t1
    mv   t1, t2
    addi a0, a0, -1
    j    1b
2:  mv   a0, t0
    ret

# putc(a0 = character)
putc:
    li   t0, CONSOLE
    sb   a0, 0(t0)
    ret

# print_dec(a0 = unsigned value). No divide instruction in RV32I, so each
# digit is found by subtracting powers of ten.
print_dec:
    li   t0, CONSOLE
    la   t1, pow10
    li   t3, 0              # becomes non-zero once a digit has been printed
1:  lw   t2, 0(t1)
    beqz t2, 4f
    li   t4, 0
2:  bltu a0, t2, 3f
    sub  a0, a0, t2
    addi t4, t4, 1
    j    2b
3:  addi t1, t1, 4
    or   t3, t3, t4
    beqz t3, 1b             # skip leading zeros
    addi t4, t4, '0'
    sb   t4, 0(t0)
    j    1b
4:  bnez t3, 5f
    li   t4, '0'            # the value was zero
    sb   t4, 0(t0)
5:  ret

    .section .rodata
    .p2align 2
pow10: .word 1000000000, 100000000, 10000000, 1000000, 100000, 10000, 1000, 100, 10, 1, 0
