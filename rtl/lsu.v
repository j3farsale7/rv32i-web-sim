`timescale 1ns/1ps
// ---------------------------------------------------------------------------
// lsu.v - load/store alignment unit (MEM stage)
//
// Stores: replicate the byte/half into the correct lanes and build a byte
//         strobe. Loads: pick the addressed lanes and sign/zero extend.
// Accesses are assumed naturally aligned (misaligned traps are not
// implemented; the C toolchain never emits them for rv32i/ilp32).
// ---------------------------------------------------------------------------
module lsu (
    input  wire [2:0]  funct3,
    input  wire [1:0]  addr_lo,
    input  wire [31:0] store_data,
    input  wire        mem_write,
    output reg  [31:0] wdata,
    output reg  [3:0]  wstrb,
    input  wire [31:0] rdata,
    output reg  [31:0] load_data
);
    always @(*) begin
        case (funct3[1:0])
            2'b00: begin wdata = {4{store_data[7:0]}};  wstrb = 4'b0001 << addr_lo; end
            2'b01: begin wdata = {2{store_data[15:0]}}; wstrb = addr_lo[1] ? 4'b1100 : 4'b0011; end
            default: begin wdata = store_data;          wstrb = 4'b1111; end
        endcase
        if (!mem_write) wstrb = 4'b0000;
    end

    reg  [7:0]  byte_sel;
    always @(*) begin
        case (addr_lo)
            2'd0: byte_sel = rdata[7:0];
            2'd1: byte_sel = rdata[15:8];
            2'd2: byte_sel = rdata[23:16];
            default: byte_sel = rdata[31:24];
        endcase
    end
    wire [15:0] half_sel = addr_lo[1] ? rdata[31:16] : rdata[15:0];

    always @(*) begin
        case (funct3)
            3'b000:  load_data = {{24{byte_sel[7]}}, byte_sel};    // LB
            3'b001:  load_data = {{16{half_sel[15]}}, half_sel};   // LH
            3'b100:  load_data = {24'b0, byte_sel};                // LBU
            3'b101:  load_data = {16'b0, half_sel};                // LHU
            default: load_data = rdata;                            // LW
        endcase
    end
endmodule
