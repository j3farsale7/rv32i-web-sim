# bubble_sort.s - sort 16 words in place, then check the result is ordered
# and that the checksum (sum of all elements) did not change.
    .equ CONSOLE, 0x10000000
    .equ EXIT,    0x10000004
    .equ N, 16

    .text
    .globl _start
_start:
    la   s0, array
    call checksum
    mv   s3, a0             # checksum before sorting

    li   s1, N - 1          # outer loop: passes left
outer:
    li   t0, 0              # swapped flag
    mv   t1, s0             # pointer
    mv   t2, s1             # inner count
inner:
    lw   t3, 0(t1)
    lw   t4, 4(t1)          # load-use hazard on the compare below
    ble  t3, t4, noswap     # signed compare
    sw   t4, 0(t1)
    sw   t3, 4(t1)
    li   t0, 1
noswap:
    addi t1, t1, 4
    addi t2, t2, -1
    bnez t2, inner
    beqz t0, sorted         # no swaps: done early
    addi s1, s1, -1
    bnez s1, outer
sorted:
    # verify order
    mv   t1, s0
    li   t2, N - 1
check:
    lw   t3, 0(t1)
    lw   t4, 4(t1)
    bgt  t3, t4, fail
    addi t1, t1, 4
    addi t2, t2, -1
    bnez t2, check
    call checksum
    bne  a0, s3, fail

    la   a0, ok_msg
    call puts
    li   a0, 1
    j    finish
fail:
    li   a0, 3
finish:
    li   t0, EXIT
    sw   a0, 0(t0)
1:  j    1b

# checksum() -> a0 = sum of the array
checksum:
    mv   t1, s0
    li   t2, N
    li   a0, 0
1:  lw   t3, 0(t1)
    add  a0, a0, t3
    addi t1, t1, 4
    addi t2, t2, -1
    bnez t2, 1b
    ret

# puts(a0 = string)
puts:
    li   t0, CONSOLE
1:  lbu  t1, 0(a0)
    beqz t1, 2f
    sb   t1, 0(t0)
    addi a0, a0, 1
    j    1b
2:  ret

    .data
    .p2align 2             # words must be 4-byte aligned
array: .word 42, -7, 1000, 3, 3, 0, -2048, 77, 12, 9, 65535, -1, 8, 21, 5, 600
    .section .rodata
ok_msg: .asciz "sorted 16 words, order and checksum verified\n"
