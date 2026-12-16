# hello.s - print a string through the console port, then report PASS.
#
# Memory map of the simulated system:
#   0x0000_0000  64 KiB RAM (code and data)
#   0x1000_0000  console: store a byte to print it
#   0x1000_0004  exit: store 1 for PASS, (n << 1) | 1 for FAIL n
    .equ CONSOLE, 0x10000000
    .equ EXIT,    0x10000004

    .text
    .globl _start
_start:
    la   a0, msg
    li   t0, CONSOLE
loop:
    lbu  t1, 0(a0)          # next character
    beqz t1, done           # stop at the NUL terminator
    sb   t1, 0(t0)          # print it
    addi a0, a0, 1
    j    loop
done:
    li   t0, EXIT
    li   t1, 1              # 1 = PASS
    sw   t1, 0(t0)
1:  j    1b

    .section .rodata
msg: .asciz "Hello from a 5-stage RISC-V pipeline!\n"
