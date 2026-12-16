`timescale 1ns/1ps
// ---------------------------------------------------------------------------
// core.v - RV32I 5-stage in-order pipeline
//
//      IF  ->  ID  ->  EX  ->  MEM  ->  WB
//
//  * Full forwarding  EX/MEM->EX and MEM/WB->EX, plus write-through
//    register file (WB->ID).
//  * 1-cycle interlock for load-use hazards.
//  * Branches and jumps resolve in EX. The front end uses a BTB + 2-bit BHT
//    (see branch_predictor.v); a misprediction costs 2 cycles.
//  * Read-only Zicsr counters: cycle/time/instret (+ high halves, m-mode
//    aliases) and hpmcounter3..5 = mispredicts / load-use stalls /
//    branches, so programs can measure themselves.
//  * Harvard memory interface: instruction port and data port, both
//    combinational-read, synchronous-write (modelled as tightly coupled RAM).
// ---------------------------------------------------------------------------
`include "defines.vh"
module core #(
    parameter RESET_PC   = 32'h0000_0000,
    parameter BP_ENABLE  = 1,
    parameter BP_ENTRIES = 64
) (
    input  wire        clk,
    input  wire        rst,

    // instruction memory
    output wire [31:0] imem_addr,
    input  wire [31:0] imem_rdata,

    // data memory
    output wire [31:0] dmem_addr,
    output wire [31:0] dmem_wdata,
    output wire [3:0]  dmem_wstrb,
    output wire        dmem_re,
    input  wire [31:0] dmem_rdata,

    // retirement / trace port (WB stage)
    output wire        rvfi_valid,
    output wire [31:0] rvfi_pc,
    output wire [31:0] rvfi_instr,
    output wire [4:0]  rvfi_rd,
    output wire [31:0] rvfi_rd_wdata,
    output wire [31:0] rvfi_mem_addr,
    output wire [31:0] rvfi_mem_wdata,
    output wire [3:0]  rvfi_mem_wstrb,
    output wire        rvfi_illegal,

    // performance counters
    output reg  [63:0] perf_cycles,
    output reg  [63:0] perf_instret,
    output reg  [31:0] perf_load_stalls,
    output reg  [31:0] perf_branches,
    output reg  [31:0] perf_mispredicts
);
    // =====================================================================
    // Pipeline control wires
    // =====================================================================
    wire stall_if, stall_id, flush_id, flush_ex;
    wire        ex_mispredict;
    wire [31:0] ex_actual_next;

    // =====================================================================
    // IF - instruction fetch
    // =====================================================================
    reg  [31:0] pc;
    wire        bp_taken;
    wire [31:0] bp_target;
    wire [31:0] pc_plus4  = pc + 32'd4;
    wire [31:0] pred_next = bp_taken ? bp_target : pc_plus4;

    // Branch predictor update signals (driven from EX below)
    wire        bp_upd_valid;
    wire        bp_upd_is_jump;
    wire [31:0] bp_upd_pc;
    wire        bp_upd_taken;
    wire [31:0] bp_upd_target;

    branch_predictor #(.ENABLE(BP_ENABLE), .ENTRIES(BP_ENTRIES)) u_bp (
        .clk(clk), .rst(rst),
        .if_pc(pc), .pred_taken(bp_taken), .pred_target(bp_target),
        .upd_valid(bp_upd_valid), .upd_is_jump(bp_upd_is_jump), .upd_pc(bp_upd_pc),
        .upd_taken(bp_upd_taken), .upd_target(bp_upd_target)
    );

    assign imem_addr = pc;

    always @(posedge clk) begin
        if (rst)                pc <= RESET_PC;
        else if (ex_mispredict) pc <= ex_actual_next;   // redirect wins
        else if (!stall_if)     pc <= pred_next;
    end

    // IF/ID pipeline register
    reg        ifid_valid;
    reg [31:0] ifid_pc, ifid_instr, ifid_pred_next;

    always @(posedge clk) begin
        if (rst || flush_id) begin
            ifid_valid     <= 1'b0;
            ifid_instr     <= `NOP_INSTR;
            ifid_pc        <= 32'b0;
            ifid_pred_next <= 32'b0;
        end else if (!stall_id) begin
            ifid_valid     <= 1'b1;
            ifid_instr     <= imem_rdata;
            ifid_pc        <= pc;
            ifid_pred_next <= pred_next;
        end
    end

    // =====================================================================
    // ID - decode / register read
    // =====================================================================
    wire [4:0] id_rs1 = ifid_instr[19:15];
    wire [4:0] id_rs2 = ifid_instr[24:20];
    wire [4:0] id_rd  = ifid_instr[11:7];

    wire [3:0] id_alu_op;
    wire [1:0] id_a_sel, id_wb_sel;
    wire [2:0] id_imm_sel;
    wire       id_b_imm, id_reg_write, id_mem_read, id_mem_write;
    wire       id_is_branch, id_is_jal, id_is_jalr;
    wire       id_uses_rs1, id_uses_rs2, id_illegal;

    control u_ctrl (
        .instr(ifid_instr),
        .alu_op(id_alu_op), .a_sel(id_a_sel), .b_imm(id_b_imm), .imm_sel(id_imm_sel),
        .reg_write(id_reg_write), .mem_read(id_mem_read), .mem_write(id_mem_write),
        .wb_sel(id_wb_sel), .is_branch(id_is_branch), .is_jal(id_is_jal),
        .is_jalr(id_is_jalr),
        .uses_rs1(id_uses_rs1), .uses_rs2(id_uses_rs2), .illegal(id_illegal)
    );

    wire [31:0] id_imm;
    imm_gen u_imm (.instr(ifid_instr), .sel(id_imm_sel), .imm(id_imm));

    wire        wb_we;
    wire [4:0]  wb_rd;
    wire [31:0] wb_data;
    wire [31:0] id_rs1_data, id_rs2_data;

    regfile u_rf (
        .clk(clk),
        .ra1(id_rs1), .ra2(id_rs2), .rd1(id_rs1_data), .rd2(id_rs2_data),
        .we(wb_we), .wa(wb_rd), .wd(wb_data)
    );

    // ID/EX pipeline register
    reg        idex_valid;
    reg [31:0] idex_pc, idex_instr, idex_pred_next, idex_imm, idex_rs1_data, idex_rs2_data;
    reg [4:0]  idex_rs1, idex_rs2, idex_rd;
    reg [3:0]  idex_alu_op;
    reg [1:0]  idex_a_sel, idex_wb_sel;
    reg        idex_b_imm, idex_reg_write, idex_mem_read, idex_mem_write;
    reg        idex_is_branch, idex_is_jal, idex_is_jalr, idex_illegal;

    wire       ex_mem_read_hz = idex_mem_read;

    hazard_unit u_hz (
        .id_rs1(id_rs1), .id_rs2(id_rs2),
        .id_uses_rs1(id_uses_rs1 & ifid_valid), .id_uses_rs2(id_uses_rs2 & ifid_valid),
        .ex_valid(idex_valid), .ex_mem_read(ex_mem_read_hz), .ex_rd(idex_rd),
        .ex_mispredict(ex_mispredict),
        .stall_if(stall_if), .stall_id(stall_id), .flush_id(flush_id), .flush_ex(flush_ex)
    );

    always @(posedge clk) begin
        if (rst || flush_ex) begin
            idex_valid     <= 1'b0;
            idex_instr     <= `NOP_INSTR;
            idex_pc        <= 32'b0;
            idex_pred_next <= 32'b0;
            idex_imm       <= 32'b0;
            idex_rs1_data  <= 32'b0;
            idex_rs2_data  <= 32'b0;
            idex_rs1       <= 5'b0;
            idex_rs2       <= 5'b0;
            idex_rd        <= 5'b0;
            idex_alu_op    <= `ALU_ADD;
            idex_a_sel     <= `A_RS1;
            idex_wb_sel    <= `WB_ALU;
            idex_b_imm     <= 1'b0;
            idex_reg_write <= 1'b0;
            idex_mem_read  <= 1'b0;
            idex_mem_write <= 1'b0;
            idex_is_branch <= 1'b0;
            idex_is_jal    <= 1'b0;
            idex_is_jalr   <= 1'b0;
            idex_illegal   <= 1'b0;
        end else begin
            idex_valid     <= ifid_valid;
            idex_instr     <= ifid_instr;
            idex_pc        <= ifid_pc;
            idex_pred_next <= ifid_pred_next;
            idex_imm       <= id_imm;
            idex_rs1_data  <= id_rs1_data;
            idex_rs2_data  <= id_rs2_data;
            idex_rs1       <= id_uses_rs1 ? id_rs1 : 5'd0;   // unused fields can never
            idex_rs2       <= id_uses_rs2 ? id_rs2 : 5'd0;   // trigger forwarding
            idex_rd        <= id_reg_write ? id_rd : 5'd0;
            idex_alu_op    <= id_alu_op;
            idex_a_sel     <= id_a_sel;
            idex_wb_sel    <= id_wb_sel;
            idex_b_imm     <= id_b_imm;
            idex_reg_write <= id_reg_write & ifid_valid;
            idex_mem_read  <= id_mem_read  & ifid_valid;
            idex_mem_write <= id_mem_write & ifid_valid;
            idex_is_branch <= id_is_branch & ifid_valid;
            idex_is_jal    <= id_is_jal    & ifid_valid;
            idex_is_jalr   <= id_is_jalr   & ifid_valid;
            idex_illegal   <= id_illegal   & ifid_valid;
        end
    end

    // =====================================================================
    // EX - execute / branch resolution
    // =====================================================================
    reg        exmem_valid, exmem_reg_write, exmem_mem_read, exmem_mem_write, exmem_illegal;
    reg [31:0] exmem_pc, exmem_instr, exmem_result, exmem_store_data;
    reg [4:0]  exmem_rd;
    reg [2:0]  exmem_funct3;
    reg [1:0]  exmem_wb_sel;

    reg        memwb_valid, memwb_reg_write, memwb_illegal;
    reg [31:0] memwb_pc, memwb_instr, memwb_wdata;
    reg [31:0] memwb_mem_addr, memwb_mem_wdata;
    reg [3:0]  memwb_mem_wstrb;
    reg [4:0]  memwb_rd;

    wire [1:0] fwd_a, fwd_b;
    forwarding_unit u_fwd (
        .ex_rs1(idex_rs1), .ex_rs2(idex_rs2),
        .mem_reg_write(exmem_reg_write), .mem_rd(exmem_rd),
        .wb_reg_write(memwb_reg_write),  .wb_rd(memwb_rd),
        .fwd_a(fwd_a), .fwd_b(fwd_b)
    );

    reg [31:0] ex_rs1_val, ex_rs2_val;
    always @(*) begin
        case (fwd_a)
            `FWD_EXMEM: ex_rs1_val = exmem_result;
            `FWD_MEMWB: ex_rs1_val = memwb_wdata;
            default:    ex_rs1_val = idex_rs1_data;
        endcase
        case (fwd_b)
            `FWD_EXMEM: ex_rs2_val = exmem_result;
            `FWD_MEMWB: ex_rs2_val = memwb_wdata;
            default:    ex_rs2_val = idex_rs2_data;
        endcase
    end

    wire [31:0] alu_a = (idex_a_sel == `A_PC)   ? idex_pc :
                        (idex_a_sel == `A_ZERO) ? 32'b0   : ex_rs1_val;
    wire [31:0] alu_b = idex_b_imm ? idex_imm : ex_rs2_val;
    wire [31:0] alu_y;
    alu u_alu (.op(idex_alu_op), .a(alu_a), .b(alu_b), .y(alu_y));

    wire br_cond;
    branch_unit u_br (.funct3(idex_instr[14:12]), .a(ex_rs1_val), .b(ex_rs2_val), .taken(br_cond));

    wire [31:0] ex_pc_plus4   = idex_pc + 32'd4;
    wire [31:0] ex_br_target  = idex_pc + idex_imm;                      // BRANCH, JAL
    wire [31:0] ex_jalr_target = (ex_rs1_val + idex_imm) & ~32'd1;       // JALR
    wire        ex_is_cti     = idex_is_branch | idex_is_jal | idex_is_jalr;
    wire        ex_taken      = idex_is_jal | idex_is_jalr | (idex_is_branch & br_cond);
    wire [31:0] ex_target     = idex_is_jalr ? ex_jalr_target : ex_br_target;

    assign ex_actual_next = ex_taken ? ex_target : ex_pc_plus4;
    // Any valid instruction whose real successor differs from what was
    // fetched after it is a misprediction (covers BTB aliasing too).
    assign ex_mispredict  = idex_valid && (ex_actual_next != idex_pred_next);

    assign bp_upd_valid   = idex_valid & ex_is_cti;
    assign bp_upd_is_jump = idex_is_jal | idex_is_jalr;
    assign bp_upd_pc      = idex_pc;
    assign bp_upd_taken   = ex_taken;
    assign bp_upd_target  = ex_target;

    // Zicsr read-only counters
    reg [31:0] csr_rdata;
    always @(*) begin
        case (idex_instr[31:20])
            12'hC00, 12'hC01, 12'hB00: csr_rdata = perf_cycles[31:0];
            12'hC80, 12'hC81, 12'hB80: csr_rdata = perf_cycles[63:32];
            12'hC02, 12'hB02:          csr_rdata = perf_instret[31:0];
            12'hC82, 12'hB82:          csr_rdata = perf_instret[63:32];
            12'hC03, 12'hB03:          csr_rdata = perf_mispredicts;    // hpmcounter3
            12'hC04, 12'hB04:          csr_rdata = perf_load_stalls;    // hpmcounter4
            12'hC05, 12'hB05:          csr_rdata = perf_branches;       // hpmcounter5
            default:                   csr_rdata = 32'b0;
        endcase
    end

    reg [31:0] ex_result;
    always @(*) begin
        case (idex_wb_sel)
            `WB_PC4: ex_result = ex_pc_plus4;
            `WB_CSR: ex_result = csr_rdata;
            default: ex_result = alu_y;
        endcase
    end

    // EX/MEM pipeline register (never stalled or flushed: older than any hazard)
    always @(posedge clk) begin
        if (rst) begin
            exmem_valid      <= 1'b0;
            exmem_reg_write  <= 1'b0;
            exmem_mem_read   <= 1'b0;
            exmem_mem_write  <= 1'b0;
            exmem_illegal    <= 1'b0;
            exmem_pc         <= 32'b0;
            exmem_instr      <= `NOP_INSTR;
            exmem_result     <= 32'b0;
            exmem_store_data <= 32'b0;
            exmem_rd         <= 5'b0;
            exmem_funct3     <= 3'b0;
            exmem_wb_sel     <= `WB_ALU;
        end else begin
            exmem_valid      <= idex_valid;
            exmem_reg_write  <= idex_reg_write;
            exmem_mem_read   <= idex_mem_read;
            exmem_mem_write  <= idex_mem_write;
            exmem_illegal    <= idex_illegal;
            exmem_pc         <= idex_pc;
            exmem_instr      <= idex_instr;
            exmem_result     <= ex_result;
            exmem_store_data <= ex_rs2_val;
            exmem_rd         <= idex_rd;
            exmem_funct3     <= idex_instr[14:12];
            exmem_wb_sel     <= idex_wb_sel;
        end
    end

    // =====================================================================
    // MEM - data memory access
    // =====================================================================
    wire [31:0] mem_load_data;
    lsu u_lsu (
        .funct3(exmem_funct3), .addr_lo(exmem_result[1:0]),
        .store_data(exmem_store_data), .mem_write(exmem_mem_write),
        .wdata(dmem_wdata), .wstrb(dmem_wstrb),
        .rdata(dmem_rdata), .load_data(mem_load_data)
    );

    assign dmem_addr = {exmem_result[31:2], 2'b00};
    assign dmem_re   = exmem_mem_read;

    wire [31:0] mem_wdata = (exmem_wb_sel == `WB_MEM) ? mem_load_data : exmem_result;

    always @(posedge clk) begin
        if (rst) begin
            memwb_valid     <= 1'b0;
            memwb_reg_write <= 1'b0;
            memwb_illegal   <= 1'b0;
            memwb_pc        <= 32'b0;
            memwb_instr     <= `NOP_INSTR;
            memwb_wdata     <= 32'b0;
            memwb_rd        <= 5'b0;
            memwb_mem_addr  <= 32'b0;
            memwb_mem_wdata <= 32'b0;
            memwb_mem_wstrb <= 4'b0;
        end else begin
            memwb_valid     <= exmem_valid;
            memwb_reg_write <= exmem_reg_write;
            memwb_illegal   <= exmem_illegal;
            memwb_pc        <= exmem_pc;
            memwb_instr     <= exmem_instr;
            memwb_wdata     <= mem_wdata;
            memwb_rd        <= exmem_rd;
            memwb_mem_addr  <= dmem_addr;
            memwb_mem_wdata <= dmem_wdata;
            memwb_mem_wstrb <= dmem_wstrb;
        end
    end

    // =====================================================================
    // WB - write back
    // =====================================================================
    assign wb_we   = memwb_reg_write;
    assign wb_rd   = memwb_rd;
    assign wb_data = memwb_wdata;

    // Retirement port
    assign rvfi_valid     = memwb_valid;
    assign rvfi_pc        = memwb_pc;
    assign rvfi_instr     = memwb_instr;
    assign rvfi_rd        = memwb_reg_write ? memwb_rd : 5'd0;
    assign rvfi_rd_wdata  = (memwb_reg_write && memwb_rd != 5'd0) ? memwb_wdata : 32'b0;
    assign rvfi_mem_addr  = memwb_mem_addr;
    assign rvfi_mem_wdata = memwb_mem_wdata;
    assign rvfi_mem_wstrb = memwb_mem_wstrb;
    assign rvfi_illegal   = memwb_illegal;

    // =====================================================================
    // Performance counters
    // =====================================================================
    always @(posedge clk) begin
        if (rst) begin
            perf_cycles      <= 64'b0;
            perf_instret     <= 64'b0;
            perf_load_stalls <= 32'b0;
            perf_branches    <= 32'b0;
            perf_mispredicts <= 32'b0;
        end else begin
            perf_cycles <= perf_cycles + 64'd1;
            if (memwb_valid)                perf_instret     <= perf_instret + 64'd1;
            if (stall_if)                   perf_load_stalls <= perf_load_stalls + 32'd1;
            if (idex_valid && ex_is_cti)    perf_branches    <= perf_branches + 32'd1;
            if (ex_mispredict)              perf_mispredicts <= perf_mispredicts + 32'd1;
        end
    end
endmodule
