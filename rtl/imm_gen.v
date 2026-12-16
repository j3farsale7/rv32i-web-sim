`timescale 1ns/1ps
// ---------------------------------------------------------------------------
// imm_gen.v - sign-extended immediate for every RV32I instruction format
// ---------------------------------------------------------------------------
`include "defines.vh"
module imm_gen (
    /* verilator lint_off UNUSEDSIGNAL */   // opcode bits carry no immediate
    input  wire [31:0] instr,
    /* verilator lint_on UNUSEDSIGNAL */
    input  wire [2:0]  sel,
    output reg  [31:0] imm
);
    always @(*) begin
        case (sel)
            `IMM_I: imm = {{20{instr[31]}}, instr[31:20]};
            `IMM_S: imm = {{20{instr[31]}}, instr[31:25], instr[11:7]};
            `IMM_B: imm = {{19{instr[31]}}, instr[31], instr[7], instr[30:25], instr[11:8], 1'b0};
            `IMM_U: imm = {instr[31:12], 12'b0};
            `IMM_J: imm = {{11{instr[31]}}, instr[31], instr[19:12], instr[20], instr[30:21], 1'b0};
            default: imm = 32'b0;
        endcase
    end
endmodule
