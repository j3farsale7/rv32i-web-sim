# bench_crc.s - long-running workload for simulation speed measurements:
# bitwise CRC-32 over the whole 64 KiB RAM, 4 passes (about 16 M cycles).
    .equ EXIT, 0x10000004
    .text
    .globl _start
_start:
    li   s1, 4               # passes
    li   t3, 0xEDB88320
pass:
    li   a0, 0               # address
    li   a1, 0x10000         # bytes
    li   t0, -1
1:  lbu  t1, 0(a0)
    xor  t0, t0, t1
    li   t2, 8
2:  andi t4, t0, 1
    srli t0, t0, 1
    beqz t4, 3f
    xor  t0, t0, t3
3:  addi t2, t2, -1
    bnez t2, 2b
    addi a0, a0, 1
    addi a1, a1, -1
    bnez a1, 1b
    addi s1, s1, -1
    bnez s1, pass
    li   t0, EXIT
    li   t1, 1
    sw   t1, 0(t0)
4:  j    4b
