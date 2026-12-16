# crc32.s - bitwise CRC-32 (IEEE 802.3, reflected, polynomial 0xEDB88320)
# of the string "123456789". The standard check value is 0xCBF43926.
    .equ CONSOLE, 0x10000000
    .equ EXIT,    0x10000004

    .text
    .globl _start
_start:
    li   sp, 0x10000
    la   a0, data
    li   a1, 9
    call crc32
    mv   s0, a0
    la   a0, label
    call puts
    mv   a0, s0
    call print_hex
    li   a0, '\n'
    call putc
    li   t0, 0xCBF43926
    bne  s0, t0, fail
    li   a0, 1
    j    finish
fail:
    li   a0, 3
finish:
    li   t0, EXIT
    sw   a0, 0(t0)
1:  j    1b

# crc32(a0 = buffer, a1 = length) -> a0
crc32:
    li   t0, -1             # crc = 0xFFFFFFFF
    li   t3, 0xEDB88320
1:  beqz a1, 4f
    lbu  t1, 0(a0)
    xor  t0, t0, t1
    li   t2, 8
2:  andi t4, t0, 1          # data-dependent branch: hard to predict
    srli t0, t0, 1
    beqz t4, 3f
    xor  t0, t0, t3
3:  addi t2, t2, -1
    bnez t2, 2b
    addi a0, a0, 1
    addi a1, a1, -1
    j    1b
4:  not  a0, t0
    ret

# print_hex(a0) - eight hex digits
print_hex:
    li   t0, CONSOLE
    li   t1, 28
1:  srl  t2, a0, t1
    andi t2, t2, 15
    li   t3, 10
    blt  t2, t3, 2f
    addi t2, t2, 'a' - 10 - '0'
2:  addi t2, t2, '0'
    sb   t2, 0(t0)
    addi t1, t1, -4
    bgez t1, 1b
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

    .section .rodata
data:  .ascii "123456789"
label: .asciz "CRC-32(\"123456789\") = 0x"
