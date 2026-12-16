# pipeline_demo.s - a short program that shows every pipeline mechanism.
# Step it one cycle at a time and watch the pipeline view:
#   * EX/MEM and MEM/WB forwarding   (addi then addi then add)
#   * a load-use interlock           (lw followed by a dependent add)
#   * branch mispredicts and the BTB learning a loop
    .equ EXIT, 0x10000004

    .text
    .globl _start
_start:
    la   s0, buf
    li   a0, 10
    addi a1, a0, 5          # a0 forwarded from EX/MEM
    add  a2, a1, a0         # a1 from EX/MEM, a0 from MEM/WB
    sw   a2, 0(s0)
    lw   a3, 0(s0)
    add  a4, a3, a1         # load-use: one bubble, then forwarded from MEM/WB
    li   t0, 3
loop:
    addi t0, t0, -1
    bnez t0, loop           # 1st: BTB miss (mispredict), 2nd: predicted, exit: mispredict
    li   t1, 40             # a4 = 25 + 15
    bne  a4, t1, fail
    li   a0, 1
    j    finish
fail:
    li   a0, 3
finish:
    li   t6, EXIT
    sw   a0, 0(t6)
1:  j    1b

    .data
buf: .word 0
