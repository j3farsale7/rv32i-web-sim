`timescale 1ns/1ps
// ---------------------------------------------------------------------------
// hazard_unit.v - pipeline interlock and flush control
//
//  * Load-use hazard: a load in EX whose rd is consumed by the instruction
//    in ID cannot be forwarded in time (data appears at the end of MEM), so
//    PC and IF/ID are frozen for one cycle and a bubble is injected into
//    ID/EX. After the stall the value is forwarded from MEM/WB.
//
//  * Control hazard: branches/jumps resolve in EX. If the actual next PC
//    differs from the one the front end predicted, the two younger
//    instructions (in IF and ID) are squashed and the PC is redirected.
//
//  The two cases are mutually exclusive: an instruction in EX is either a
//  load or a control-transfer, never both.
// ---------------------------------------------------------------------------
module hazard_unit (
    // ID stage
    input  wire [4:0] id_rs1,
    input  wire [4:0] id_rs2,
    input  wire       id_uses_rs1,
    input  wire       id_uses_rs2,
    // EX stage
    input  wire       ex_valid,
    input  wire       ex_mem_read,
    input  wire [4:0] ex_rd,
    input  wire       ex_mispredict,
    // controls
    output wire       stall_if,
    output wire       stall_id,
    output wire       flush_id,    // squash IF/ID
    output wire       flush_ex     // squash ID/EX (bubble)
);
    wire load_use = ex_valid && ex_mem_read && (ex_rd != 5'd0) &&
                    ((id_uses_rs1 && id_rs1 == ex_rd) ||
                     (id_uses_rs2 && id_rs2 == ex_rd));

    assign stall_if = load_use;
    assign stall_id = load_use;
    assign flush_id = ex_mispredict;
    assign flush_ex = ex_mispredict | load_use;
endmodule
