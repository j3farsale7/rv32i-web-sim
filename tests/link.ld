/* Same layout as the CPU repository: code at 0, then rodata, data, bss */
OUTPUT_ARCH("riscv")
ENTRY(_start)
MEMORY { RAM (rwx) : ORIGIN = 0x00000000, LENGTH = 64K }
SECTIONS {
  .text : { *(.text*) } > RAM
  .rodata : { *(.rodata*) } > RAM
  .data : { *(.data*) } > RAM
  .bss (NOLOAD) : { *(.bss*) } > RAM
  /DISCARD/ : { *(.riscv.attributes) *(.comment) *(.note*) }
}
