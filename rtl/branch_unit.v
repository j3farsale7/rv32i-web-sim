`timescale 1ns/1ps
// ---------------------------------------------------------------------------
// branch_unit.v - branch condition evaluation (EX stage)
// ---------------------------------------------------------------------------
`include "defines.vh"
module branch_unit (
    input  wire [2:0]  funct3,
    input  wire [31:0] a,
    input  wire [31:0] b,
    output reg         taken
);
    always @(*) begin
        case (funct3)
            `F3_BEQ:  taken = (a == b);
            `F3_BNE:  taken = (a != b);
            `F3_BLT:  taken = ($signed(a) <  $signed(b));
            `F3_BGE:  taken = ($signed(a) >= $signed(b));
            `F3_BLTU: taken = (a <  b);
            `F3_BGEU: taken = (a >= b);
            default:  taken = 1'b0;
        endcase
    end
endmodule
