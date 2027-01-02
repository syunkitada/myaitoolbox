package agentcron

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
	"golang.org/x/sys/unix"
)

func TestRuntimeDirUsesProjectNameAndMigratesLegacyState(t *testing.T) {
	stateHome := t.TempDir()
	t.Setenv("XDG_STATE_HOME", stateHome)
	projectName := "readable-project"
	root := filepath.Join(stateHome, "myaitoolbox", "mybox", "agent-cron")
	hash := sha256.Sum256([]byte(projectName))
	legacy := filepath.Join(root, hex.EncodeToString(hash[:]))
	require.NoError(t, os.MkdirAll(filepath.Join(legacy, "runs", "sample"), 0o755))
	legacyRun := filepath.Join(legacy, "runs", "sample", "run.yaml")
	require.NoError(t, os.WriteFile(legacyRun, []byte("status: completed\n"), 0o600))

	got := RuntimeDir(projectName)
	readable := filepath.Join(root, projectName)
	require.Equal(t, readable, got)
	data, err := os.ReadFile(filepath.Join(readable, "runs", "sample", "run.yaml"))
	require.NoError(t, err)
	require.Equal(t, "status: completed\n", string(data))
	target, err := os.Readlink(legacy)
	require.NoError(t, err)
	require.Equal(t, projectName, target)
}

func TestRuntimeDirDefersMigrationWhileLegacySchedulerIsLocked(t *testing.T) {
	stateHome := t.TempDir()
	t.Setenv("XDG_STATE_HOME", stateHome)
	projectName := "active-project"
	root := filepath.Join(stateHome, "myaitoolbox", "mybox", "agent-cron")
	hash := sha256.Sum256([]byte(projectName))
	legacy := filepath.Join(root, hex.EncodeToString(hash[:]))
	lockPath := filepath.Join(legacy, "locks", "scheduler.lock")
	require.NoError(t, os.MkdirAll(filepath.Dir(lockPath), 0o755))
	lock, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0o600)
	require.NoError(t, err)
	require.NoError(t, unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB))
	readable := filepath.Join(root, projectName)
	require.Equal(t, legacy, RuntimeDir(projectName))
	require.NoError(t, unix.Flock(int(lock.Fd()), unix.LOCK_UN))
	require.NoError(t, lock.Close())
	require.Equal(t, readable, RuntimeDir(projectName))
}
