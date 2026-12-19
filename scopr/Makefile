VICE_BIN ?= /Applications/vice-arm64-gtk3-3.10/bin
PETCAT ?= $(if $(wildcard $(VICE_BIN)/petcat),$(VICE_BIN)/petcat,petcat)
C1541 ?= $(if $(wildcard $(VICE_BIN)/c1541),$(VICE_BIN)/c1541,c1541)
NET_LIB ?= net-lib.prg

.PHONY: all disk
all: disk
disk: build/scopr-term.d64

build/scopr-term.prg: c64/scopr-term.bas Makefile
	mkdir -p build
	@set -e; staged=$$(mktemp -d build/.scopr-basic.XXXXXX); trap 'rm -rf "$$staged"' EXIT; \
		python3 -c 'from pathlib import Path; import sys, uuid; print(Path(sys.argv[1]).read_text().replace("00000000-0000-0000-0000-000000000000", str(uuid.uuid4())))' "$<" > "$$staged/scopr-term.bas"; \
		$(PETCAT) -w2 -f -o "$$staged/scopr-term.prg" -- "$$staged/scopr-term.bas"; \
		mv "$$staged/scopr-term.prg" "$@"

build/scopr-term.d64: build/scopr-term.prg $(NET_LIB)
	$(C1541) -format "scopr terminal,01" d64 $@ \
		-write build/scopr-term.prg scopr-term -write "$(NET_LIB)" net-lib.prg
