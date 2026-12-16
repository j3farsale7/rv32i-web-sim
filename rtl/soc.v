`timescale 1ns/1ps
// ---------------------------------------------------------------------------
// soc.v - minimal system around the core
//
//  Memory map
//    0x0000_0000 - (4*MEM_WORDS-1)   unified dual-port RAM (code + data)
//    0x1000_0000                     MMIO: console TX  (write a byte)
//    0x1000_0004                     MMIO: sim exit    (write code; 1 = PASS)
//
//  The RAM has a fetch port and a load/store port (true dual-port, so
//  stores are visible to later fetches). Both ports read combinationally
//  and write on the rising edge, i.e. it behaves like an ideal 1-cycle TCM.
// ---------------------------------------------------------------------------
module soc #(
    parameter MEM_WORDS  = 16384,          // 64 KiB
    parameter BP_ENABLE  = 1,
    parameter BP_ENTRIES = 64
) (
    input  wire        clk,
    input  wire        rst,
    // MMIO write strobe to the testbench
    output wire        mmio_we,
    output wire [31:0] mmio_addr,
    output wire [31:0] mmio_wdata
);
    localparam AW = $clog2(MEM_WORDS);

    /* verilator lint_off UNUSEDSIGNAL */   // RAM decodes only the bits it needs
    wire [31:0] imem_addr, imem_rdata;
    wire [31:0] dmem_addr, dmem_wdata, dmem_rdata;
    wire [3:0]  dmem_wstrb;
    wire        dmem_re;                     // RAM reads have no side effects
    /* verilator lint_on UNUSEDSIGNAL */

    // Trace/perf ports are observed hierarchically by the testbench.
    /* verilator lint_off PINCONNECTEMPTY */
    core #(.BP_ENABLE(BP_ENABLE), .BP_ENTRIES(BP_ENTRIES)) u_core (
        .clk(clk), .rst(rst),
        .imem_addr(imem_addr), .imem_rdata(imem_rdata),
        .dmem_addr(dmem_addr), .dmem_wdata(dmem_wdata), .dmem_wstrb(dmem_wstrb),
        .dmem_re(dmem_re), .dmem_rdata(dmem_rdata),
        .rvfi_valid(), .rvfi_pc(), .rvfi_instr(), .rvfi_rd(), .rvfi_rd_wdata(),
        .rvfi_mem_addr(), .rvfi_mem_wdata(), .rvfi_mem_wstrb(), .rvfi_illegal(),
        .perf_cycles(), .perf_instret(), .perf_load_stalls(),
        .perf_branches(), .perf_mispredicts()
    );
    /* verilator lint_on PINCONNECTEMPTY */

    // --------------------------------------------------------------- RAM
    reg [31:0] mem [0:MEM_WORDS-1];

    wire is_ram  = (dmem_addr[31:28] == 4'h0);
    wire is_mmio = (dmem_addr[31:28] == 4'h1);

    assign imem_rdata = mem[imem_addr[AW+1:2]];
    assign dmem_rdata = is_ram ? mem[dmem_addr[AW+1:2]] : 32'b0;

    always @(posedge clk) begin
        if (is_ram) begin
            if (dmem_wstrb[0]) mem[dmem_addr[AW+1:2]][7:0]   <= dmem_wdata[7:0];
            if (dmem_wstrb[1]) mem[dmem_addr[AW+1:2]][15:8]  <= dmem_wdata[15:8];
            if (dmem_wstrb[2]) mem[dmem_addr[AW+1:2]][23:16] <= dmem_wdata[23:16];
            if (dmem_wstrb[3]) mem[dmem_addr[AW+1:2]][31:24] <= dmem_wdata[31:24];
        end
    end

    // -------------------------------------------------------------- MMIO
    assign mmio_we    = is_mmio && (dmem_wstrb != 4'b0);
    assign mmio_addr  = dmem_addr;
    assign mmio_wdata = dmem_wdata;
endmodule
