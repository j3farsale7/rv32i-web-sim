`timescale 1ns/1ps
// ---------------------------------------------------------------------------
// forwarding_unit.v - operand bypass selection for the EX stage
//
// Priority: the youngest producer wins. EX/MEM (1 instruction older) is
// preferred over MEM/WB (2 instructions older). x0 is never forwarded.
// A load in EX/MEM is never a forwarding source here: the hazard unit has
// already stalled the consumer by one cycle, so by then the load sits in
// MEM/WB and its data is forwarded from there.
// ---------------------------------------------------------------------------
`include "defines.vh"
module forwarding_unit (
    input  wire [4:0] ex_rs1,
    input  wire [4:0] ex_rs2,
    input  wire       mem_reg_write,
    input  wire [4:0] mem_rd,
    input  wire       wb_reg_write,
    input  wire [4:0] wb_rd,
    output reg  [1:0] fwd_a,
    output reg  [1:0] fwd_b
);
    always @(*) begin
        if (mem_reg_write && mem_rd != 5'd0 && mem_rd == ex_rs1)      fwd_a = `FWD_EXMEM;
        else if (wb_reg_write && wb_rd != 5'd0 && wb_rd == ex_rs1)    fwd_a = `FWD_MEMWB;
        else                                                          fwd_a = `FWD_REG;

        if (mem_reg_write && mem_rd != 5'd0 && mem_rd == ex_rs2)      fwd_b = `FWD_EXMEM;
        else if (wb_reg_write && wb_rd != 5'd0 && wb_rd == ex_rs2)    fwd_b = `FWD_MEMWB;
        else                                                          fwd_b = `FWD_REG;
    end
endmodule
