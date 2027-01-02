package main

import (
	"fmt"
	"io"
	"os"
	"time"

	"github.com/syunkitada/myaitoolbox/mycodex-token-collector/codextokenusage"
)

func main() {
	if err := run(os.Stdin, time.Now()); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(input io.Reader, now time.Time) error {
	record, err := codextokenusage.ParseHook(input, now)
	if err != nil {
		return err
	}
	if record == nil {
		return nil
	}
	root, err := codextokenusage.DefaultRoot()
	if err != nil {
		return err
	}
	if err := codextokenusage.NewStore(root).Append(*record); err != nil {
		return fmt.Errorf("record Codex token usage: %w", err)
	}
	return nil
}
