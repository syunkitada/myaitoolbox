package myherdr

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
)

type HerdrExitError struct {
	code int
}

func (e *HerdrExitError) Error() string {
	return fmt.Sprintf("herdr exited with status %d", e.code)
}

func (e *HerdrExitError) ExitCode() int {
	return e.code
}

type Herdr struct {
	binary  string
	session string
	machine string
	stdin   io.Reader
	stdout  io.Writer
	stderr  io.Writer
}

func NewHerdr(session, machine string, stdin io.Reader, stdout, stderr io.Writer) (*Herdr, error) {
	binary := strings.TrimSpace(os.Getenv("MYHERDR_HERDR_BIN"))
	if binary == "" {
		var err error
		binary, err = exec.LookPath("herdr")
		if err != nil {
			return nil, errors.New("Herdr CLI was not found on PATH; install Herdr or set MYHERDR_HERDR_BIN")
		}
	}
	return &Herdr{
		binary: binary, session: session, machine: machine,
		stdin: stdin, stdout: stdout, stderr: stderr,
	}, nil
}

func (h *Herdr) Exec(ctx context.Context, args ...string) error {
	command := exec.CommandContext(ctx, h.binary, h.commandArgs(args...)...)
	command.Stdin = h.stdin
	command.Stdout = h.stdout
	command.Stderr = h.stderr
	if err := command.Run(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			return &HerdrExitError{code: exitErr.ExitCode()}
		}
		return fmt.Errorf("run Herdr CLI: %w", err)
	}
	return nil
}

func (h *Herdr) ExecWithHiddenLabels(ctx context.Context, args ...string) error {
	data, err := h.Capture(ctx, args...)
	if err != nil {
		return err
	}
	return writeHerdrOutput(h.stdout, data)
}

func (h *Herdr) Capture(ctx context.Context, args ...string) ([]byte, error) {
	var output bytes.Buffer
	command := exec.CommandContext(ctx, h.binary, h.commandArgs(args...)...)
	command.Stdin = h.stdin
	command.Stdout = &output
	command.Stderr = h.stderr
	if err := command.Run(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			return nil, &HerdrExitError{code: exitErr.ExitCode()}
		}
		return nil, fmt.Errorf("run Herdr CLI: %w", err)
	}
	return output.Bytes(), nil
}

func (h *Herdr) commandArgs(args ...string) []string {
	global := make([]string, 0, len(args)+4)
	if h.session != "" {
		global = append(global, "--session", h.session)
	}
	if h.machine != "" {
		global = append(global, "--machine", h.machine)
	}
	return append(global, args...)
}

func decodeResponse(data []byte) (map[string]any, map[string]any, error) {
	var envelope map[string]any
	if err := json.Unmarshal(data, &envelope); err != nil {
		return nil, nil, fmt.Errorf("decode Herdr JSON response: %w", err)
	}
	result, ok := envelope["result"].(map[string]any)
	if !ok {
		return nil, nil, errors.New("Herdr JSON response has no result object")
	}
	return envelope, result, nil
}

func writeJSON(output io.Writer, value any) error {
	encoder := json.NewEncoder(output)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(value); err != nil {
		return fmt.Errorf("write JSON response: %w", err)
	}
	return nil
}

func writeHerdrOutput(output io.Writer, data []byte) error {
	var value any
	if err := json.Unmarshal(data, &value); err != nil {
		if _, writeErr := output.Write(data); writeErr != nil {
			return fmt.Errorf("write Herdr output: %w", writeErr)
		}
		return nil
	}
	hideInternalFields(value)
	return writeJSON(output, value)
}

func hideInternalFields(value any) {
	switch value := value.(type) {
	case map[string]any:
		for key, raw := range value {
			if isIdentifierField(key) {
				delete(value, key)
				continue
			}
			if label, ok := raw.(string); ok && (key == "label" || strings.HasSuffix(key, "_label")) {
				value[key] = displayLabel(label)
				continue
			}
			hideInternalFields(raw)
		}
	case []any:
		for _, item := range value {
			hideInternalFields(item)
		}
	}
}

func isIdentifierField(field string) bool {
	lower := strings.ToLower(field)
	if lower == "id" || lower == "ids" || strings.HasSuffix(lower, "_id") || strings.HasSuffix(lower, "_ids") {
		return true
	}
	return strings.HasSuffix(field, "Id") || strings.HasSuffix(field, "Ids") || strings.HasSuffix(field, "ID") || strings.HasSuffix(field, "IDs")
}

func displayLabel(label string) string {
	return strings.TrimPrefix(label, resourcePrefix)
}
