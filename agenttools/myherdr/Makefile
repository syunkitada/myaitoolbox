BINARY := myherdr

.PHONY: all build install clean

all: build

build:
	go build -o $(BINARY) ./cmd/myherdr

install:
	go install ./cmd/myherdr

clean:
	rm -f $(BINARY)
