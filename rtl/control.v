`timescale 1ns/1ps
// ---------------------------------------------------------------------------
// control.v - main decoder (ID stage)
//
// Turns a 32-bit instruction into the control word carried down the
// pipeline. Also reports which source registers are *really* used, so the
// hazard unit never stalls on a bogus dependency (e.g. the rs2 field of an
// I-type instruction is part of the immediate).
// ---------------------------------------------------------------------------
`include "defines.vh"
module control (
    /* verilator lint_off UNUSEDSIGNAL */   // register fields are decoded elsewhere
    input  wire [31:0] instr,
    /* verilator lint_on UNUSEDSIGNAL */
    output reg  [3:0]  alu_op,
    output reg  [1:0]  a_sel,      // ALU operand A source
    output reg         b_imm,      // ALU operand B = immediate
    output reg  [2:0]  imm_sel,
    output reg         reg_write,
    output reg         mem_read,
    output reg         mem_write,
    output reg  [1:0]  wb_sel,
    output reg         is_branch,
    output reg         is_jal,
    output reg         is_jalr,
    output reg         uses_rs1,
    output reg         uses_rs2,
    output reg         illegal
);
    wire [6:0] opcode = instr[6:0];
    wire [2:0] funct3 = instr[14:12];
    wire [6:0] funct7 = instr[31:25];

    // ALU op for OP / OP-IMM. For OP-IMM, bit 30 only selects SRA vs SRL
    // (ADDI with imm[10]=1 must stay an ADD).
    reg [3:0] arith_op;
    always @(*) begin
        case (funct3)
            3'b000: arith_op = (opcode == `OP_REG && funct7[5]) ? `ALU_SUB : `ALU_ADD;
            3'b001: arith_op = `ALU_SLL;
            3'b010: arith_op = `ALU_SLT;
            3'b011: arith_op = `ALU_SLTU;
            3'b100: arith_op = `ALU_XOR;
            3'b101: arith_op = funct7[5] ? `ALU_SRA : `ALU_SRL;
            3'b110: arith_op = `ALU_OR;
            default: arith_op = `ALU_AND;
        endcase
    end

    always @(*) begin
        // safe defaults = bubble
        alu_op    = `ALU_ADD;
        a_sel     = `A_RS1;
        b_imm     = 1'b0;
        imm_sel   = `IMM_I;
        reg_write = 1'b0;
        mem_read  = 1'b0;
        mem_write = 1'b0;
        wb_sel    = `WB_ALU;
        is_branch = 1'b0;
        is_jal    = 1'b0;
        is_jalr   = 1'b0;
        uses_rs1  = 1'b0;
        uses_rs2  = 1'b0;
        illegal   = 1'b0;

        case (opcode)
            `OP_LUI: begin
                alu_op = `ALU_PASSB; b_imm = 1'b1; imm_sel = `IMM_U; reg_write = 1'b1;
            end
            `OP_AUIPC: begin
                a_sel = `A_PC; b_imm = 1'b1; imm_sel = `IMM_U; reg_write = 1'b1;
            end
            `OP_JAL: begin
                is_jal = 1'b1; imm_sel = `IMM_J; reg_write = 1'b1; wb_sel = `WB_PC4;
            end
            `OP_JALR: begin
                is_jalr = 1'b1; imm_sel = `IMM_I; reg_write = 1'b1; wb_sel = `WB_PC4;
                uses_rs1 = 1'b1;
                illegal  = (funct3 != 3'b000);
            end
            `OP_BRANCH: begin
                is_branch = 1'b1; imm_sel = `IMM_B; uses_rs1 = 1'b1; uses_rs2 = 1'b1;
                illegal   = (funct3 == 3'b010) || (funct3 == 3'b011);
            end
            `OP_LOAD: begin
                b_imm = 1'b1; imm_sel = `IMM_I; reg_write = 1'b1; mem_read = 1'b1;
                wb_sel = `WB_MEM; uses_rs1 = 1'b1;
                illegal = (funct3 == 3'b011) || (funct3 == 3'b110) || (funct3 == 3'b111);
            end
            `OP_STORE: begin
                b_imm = 1'b1; imm_sel = `IMM_S; mem_write = 1'b1;
                uses_rs1 = 1'b1; uses_rs2 = 1'b1;
                illegal = (funct3 > 3'b010);
            end
            `OP_IMM: begin
                alu_op = arith_op; b_imm = 1'b1; imm_sel = `IMM_I; reg_write = 1'b1;
                uses_rs1 = 1'b1;
                illegal = (funct3 == 3'b001 && funct7 != 7'b0) ||
                          (funct3 == 3'b101 && (funct7 & 7'b1011111) != 7'b0);
            end
            `OP_REG: begin
                alu_op = arith_op; reg_write = 1'b1; uses_rs1 = 1'b1; uses_rs2 = 1'b1;
                illegal = (funct7 != 7'b0) &&
                          !(funct7 == 7'b0100000 && (funct3 == 3'b000 || funct3 == 3'b101));
            end
            `OP_FENCE: begin
                // FENCE / FENCE.I: in-order, single-issue core with no caches -> NOP
            end
            `OP_SYSTEM: begin
                if (funct3 != 3'b000 && funct3 != 3'b100) begin
                    // Zicsr subset: read-only performance counters
                    reg_write = 1'b1;
                    wb_sel    = `WB_CSR;
                    uses_rs1  = ~funct3[2];
                end
                // ECALL / EBREAK: treated as NOP (no privileged architecture)
            end
            default: illegal = 1'b1;
        endcase
    end
endmodule
