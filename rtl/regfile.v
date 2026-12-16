`timescale 1ns/1ps
// ---------------------------------------------------------------------------
// regfile.v - 32 x 32-bit register file, 2 async read ports, 1 sync write.
//
// Write-through bypass: a register written in WB during the same cycle it is
// read in ID returns the new value. This removes the classic "WB -> ID"
// hazard without needing a third forwarding path into EX.
// ---------------------------------------------------------------------------
module regfile (
    input  wire        clk,
    input  wire [4:0]  ra1,
    input  wire [4:0]  ra2,
    output wire [31:0] rd1,
    output wire [31:0] rd2,
    input  wire        we,
    input  wire [4:0]  wa,
    input  wire [31:0] wd
);
    reg [31:0] regs [1:31];

    integer i;
    initial for (i = 1; i < 32; i = i + 1) regs[i] = 32'b0;

    always @(posedge clk)
        if (we && wa != 5'd0) regs[wa] <= wd;

    assign rd1 = (ra1 == 5'd0)             ? 32'b0 :
                 (we && wa == ra1)         ? wd    : regs[ra1];
    assign rd2 = (ra2 == 5'd0)             ? 32'b0 :
                 (we && wa == ra2)         ? wd    : regs[ra2];
endmodule
