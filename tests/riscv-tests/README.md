Vendored from https://github.com/riscv-software-src/riscv-tests @ 77a23fc (BSD-3-Clause, see LICENSE).
Only the rv32ui sources are used (rv32ui includes some files from rv64ui). The standard environment
header is replaced by env/riscv_test.h, which reports results through the SoC's exit register.
