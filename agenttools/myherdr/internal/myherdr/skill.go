package myherdr

import (
	"bytes"
	"embed"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
)

//go:embed SKILL.md
var skillFiles embed.FS

var skillDirectories = map[string]string{
	"codex":       filepath.Join(".agents", "skills"),
	"claude-code": filepath.Join(".claude", "skills"),
	"opencode":    filepath.Join(".config", "opencode", "skills"),
}

const installedSkillName = "myherdr"

func SkillContent(output io.Writer) error {
	content, err := skillFiles.ReadFile("SKILL.md")
	if err != nil {
		return fmt.Errorf("read embedded myherdr skill: %w", err)
	}
	if _, err := output.Write(content); err != nil {
		return fmt.Errorf("write myherdr skill: %w", err)
	}
	return nil
}

func SkillAgents() []string {
	agents := make([]string, 0, len(skillDirectories))
	for agent := range skillDirectories {
		agents = append(agents, agent)
	}
	sort.Strings(agents)
	return agents
}

func InstallSkill(agent string, force bool) (string, error) {
	target, err := skillTarget(agent)
	if err != nil {
		return "", err
	}
	content, err := skillFiles.ReadFile("SKILL.md")
	if err != nil {
		return "", fmt.Errorf("read embedded myherdr skill: %w", err)
	}
	if err := ensureRealDirectory(filepath.Dir(target)); err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return "", fmt.Errorf("create skill directory: %w", err)
	}
	if err := ensureRealDirectory(filepath.Dir(target)); err != nil {
		return "", err
	}

	info, err := os.Lstat(target)
	if err == nil {
		if !info.Mode().IsRegular() {
			return "", fmt.Errorf("skill target %s is not a regular file", target)
		}
		previous, readErr := os.ReadFile(target)
		if readErr != nil {
			return "", fmt.Errorf("read existing skill %s: %w", target, readErr)
		}
		if bytes.Equal(previous, content) {
			return target, nil
		}
		if !force {
			return "", fmt.Errorf("skill %s already exists with different content; use --force to replace it", target)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("inspect skill target %s: %w", target, err)
	}
	if err := atomicWrite(target, content, 0o644); err != nil {
		return "", err
	}
	return target, nil
}

func UninstallSkill(agent string, force bool) (string, bool, error) {
	target, err := skillTarget(agent)
	if err != nil {
		return "", false, err
	}
	info, err := os.Lstat(target)
	if errors.Is(err, os.ErrNotExist) {
		return target, false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("inspect skill target %s: %w", target, err)
	}
	if !info.Mode().IsRegular() {
		return "", false, fmt.Errorf("skill target %s is not a regular file", target)
	}
	content, err := os.ReadFile(target)
	if err != nil {
		return "", false, fmt.Errorf("read skill target %s: %w", target, err)
	}
	embedded, err := skillFiles.ReadFile("SKILL.md")
	if err != nil {
		return "", false, fmt.Errorf("read embedded myherdr skill: %w", err)
	}
	if !bytes.Equal(content, embedded) && !force {
		return "", false, fmt.Errorf("skill %s has been customized; use --force to remove it", target)
	}
	if err := os.Remove(target); err != nil {
		return "", false, fmt.Errorf("remove skill %s: %w", target, err)
	}
	return target, true, nil
}

func skillTarget(agent string) (string, error) {
	relative, ok := skillDirectories[agent]
	if !ok {
		return "", fmt.Errorf("unsupported agent %q; supported agents: %v", agent, SkillAgents())
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve user home directory: %w", err)
	}
	return filepath.Join(home, relative, installedSkillName, "SKILL.md"), nil
}

func ensureRealDirectory(path string) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("inspect skill directory %s: %w", path, err)
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return fmt.Errorf("skill directory %s must be a real directory", path)
	}
	return nil
}

func atomicWrite(path string, content []byte, mode os.FileMode) error {
	directory := filepath.Dir(path)
	temporary, err := os.CreateTemp(directory, ".myherdr-skill-*")
	if err != nil {
		return fmt.Errorf("create temporary skill file: %w", err)
	}
	temporaryPath := temporary.Name()
	defer func() {
		_ = os.Remove(temporaryPath)
	}()
	if err := temporary.Chmod(mode); err != nil {
		_ = temporary.Close()
		return fmt.Errorf("set skill file permissions: %w", err)
	}
	if _, err := temporary.Write(content); err != nil {
		_ = temporary.Close()
		return fmt.Errorf("write skill file: %w", err)
	}
	if err := temporary.Sync(); err != nil {
		_ = temporary.Close()
		return fmt.Errorf("sync skill file: %w", err)
	}
	if err := temporary.Close(); err != nil {
		return fmt.Errorf("close temporary skill file: %w", err)
	}
	if err := os.Rename(temporaryPath, path); err != nil {
		return fmt.Errorf("install skill file: %w", err)
	}
	return nil
}
