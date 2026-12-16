// ---------------------------------------------------------------------------
// rv32i_defines.vh - shared constants for the RV32I 5-stage pipeline
// ---------------------------------------------------------------------------
`ifndef RV32I_DEFINES_VH
`define RV32I_DEFINES_VH

// Major opcodes (instr[6:0])
`define OP_LUI     7'b0110111
`define OP_AUIPC   7'b0010111
`define OP_JAL     7'b1101111
`define OP_JALR    7'b1100111
`define OP_BRANCH  7'b1100011
`define OP_LOAD    7'b0000011
`define OP_STORE   7'b0100011
`define OP_IMM     7'b0010011
`define OP_REG     7'b0110011
`define OP_FENCE   7'b0001111
`define OP_SYSTEM  7'b1110011

// ALU operations
`define ALU_ADD    4'd0
`define ALU_SUB    4'd1
`define ALU_SLL    4'd2
`define ALU_SLT    4'd3
`define ALU_SLTU   4'd4
`define ALU_XOR    4'd5
`define ALU_SRL    4'd6
`define ALU_SRA    4'd7
`define ALU_OR     4'd8
`define ALU_AND    4'd9
`define ALU_PASSB  4'd10   // result = operand B (LUI)

// ALU operand A select
`define A_RS1      2'd0
`define A_PC       2'd1
`define A_ZERO     2'd2

// Write-back source select
`define WB_ALU     2'd0    // ALU result
`define WB_MEM     2'd1    // load data
`define WB_PC4     2'd2    // link address (JAL/JALR)
`define WB_CSR     2'd3    // CSR read data

// Forwarding mux select
`define FWD_REG    2'd0    // value read from register file in ID
`define FWD_EXMEM  2'd1    // ALU result sitting in EX/MEM
`define FWD_MEMWB  2'd2    // final write-back value in MEM/WB

// Branch funct3
`define F3_BEQ     3'b000
`define F3_BNE     3'b001
`define F3_BLT     3'b100
`define F3_BGE     3'b101
`define F3_BLTU    3'b110
`define F3_BGEU    3'b111

// Immediate formats
`define IMM_I      3'd0
`define IMM_S      3'd1
`define IMM_B      3'd2
`define IMM_U      3'd3
`define IMM_J      3'd4

// NOP = addi x0, x0, 0
`define NOP_INSTR  32'h0000_0013

`endif
