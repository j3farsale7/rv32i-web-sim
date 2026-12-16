`timescale 1ns/1ps
// ---------------------------------------------------------------------------
// branch_predictor.v - direct-mapped BTB + 2-bit saturating counter BHT
//
//  Lookup (IF, combinational): if the fetch PC hits in the BTB and its
//  counter is in a "taken" state (2'b1x), the predicted next PC is the
//  stored target; otherwise PC+4.
//
//  Update (EX, clocked): every resolved branch/JAL/JALR trains the table.
//    - taken      -> allocate/refresh entry, counter++ (saturating).
//                    New branch entries start weakly-taken, jumps start
//                    strongly-taken.
//    - not taken  -> counter-- if the PC currently owns the entry.
//
//  With ENABLE = 0 the predictor always says "not taken", which gives the
//  baseline static predict-not-taken pipeline used for comparison.
// ---------------------------------------------------------------------------
module branch_predictor #(
    parameter ENABLE  = 1,
    parameter ENTRIES = 64           // must be a power of two
) (
    input  wire        clk,
    input  wire        rst,
    // lookup
    /* verilator lint_off UNUSEDSIGNAL */   // PCs are word aligned
    input  wire [31:0] if_pc,
    output wire        pred_taken,
    output wire [31:0] pred_target,
    // update
    input  wire        upd_valid,    // a branch or jump resolved in EX
    input  wire        upd_is_jump,
    input  wire [31:0] upd_pc,
    /* verilator lint_on UNUSEDSIGNAL */
    input  wire        upd_taken,
    input  wire [31:0] upd_target
);
    localparam IDXW = $clog2(ENTRIES);
    localparam TAGW = 30 - IDXW;

    reg            valid  [0:ENTRIES-1];
    reg [TAGW-1:0] tag    [0:ENTRIES-1];
    reg [31:0]     target [0:ENTRIES-1];
    reg [1:0]      ctr    [0:ENTRIES-1];

    wire [IDXW-1:0] l_idx = if_pc[IDXW+1:2];
    wire [TAGW-1:0] l_tag = if_pc[31:IDXW+2];
    wire            hit   = valid[l_idx] && (tag[l_idx] == l_tag);

    assign pred_taken  = (ENABLE != 0) && hit && ctr[l_idx][1];
    assign pred_target = target[l_idx];

    wire [IDXW-1:0] u_idx = upd_pc[IDXW+1:2];
    wire [TAGW-1:0] u_tag = upd_pc[31:IDXW+2];
    wire            u_hit = valid[u_idx] && (tag[u_idx] == u_tag);

    integer i;
    always @(posedge clk) begin
        if (rst) begin
            for (i = 0; i < ENTRIES; i = i + 1) begin
                valid[i]  <= 1'b0;
                tag[i]    <= {TAGW{1'b0}};
                target[i] <= 32'b0;
                ctr[i]    <= 2'b01;
            end
        end else if (upd_valid) begin
            if (upd_taken) begin
                valid[u_idx]  <= 1'b1;
                tag[u_idx]    <= u_tag;
                target[u_idx] <= upd_target;
                if (!u_hit)
                    ctr[u_idx] <= upd_is_jump ? 2'b11 : 2'b10;
                else if (ctr[u_idx] != 2'b11)
                    ctr[u_idx] <= ctr[u_idx] + 2'b01;
            end else if (u_hit && ctr[u_idx] != 2'b00) begin
                ctr[u_idx] <= ctr[u_idx] - 2'b01;
            end
        end
    end
endmodule
