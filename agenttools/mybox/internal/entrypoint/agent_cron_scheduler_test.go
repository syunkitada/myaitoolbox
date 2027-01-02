package entrypoint

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"github.com/syunkitada/myaitoolbox/mybox/internal/infrastructure/agentcron"
)

func TestFinishedAgentCronRunArchivesSessionAndRetriesFailure(t *testing.T) {
	server, app := newTestServer(t)
	archiveCalls := filepath.Join(t.TempDir(), "archive-calls.txt")
	installCronArchiveFakeCodexAppServer(t, server, app.Project.Path, archiveCalls)
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	store := agentcron.NewStore(app.Project.Path, app.Project.Name)
	sessionID := "thread-cron-1"
	run := agentcron.Run{
		ID: "run-1", Name: "daily", ScheduledAt: time.Now().UTC().Add(-time.Minute), Status: "running",
		SessionID: &sessionID, StartedAt: time.Now().UTC().Add(-time.Minute),
	}
	require.NoError(t, store.SaveRun(run))
	runID := run.ID
	require.NoError(t, store.SaveState(run.Name, agentcron.State{ActiveRunID: &runID}))

	scheduler := newAgentCronScheduler(server)
	key := agentCronRunKey{project: app.Project.Name, name: run.Name, id: run.ID}
	scheduler.activeRuns[key] = struct{}{}
	scheduler.finishCronRunLocked(*app.Project, store, run, "completed", nil)

	failed, err := store.FindRun(run.Name, run.ID)
	require.NoError(t, err)
	require.NotNil(t, failed.FinishedAt)
	require.Nil(t, failed.ArchivedAt)
	require.NotNil(t, failed.ArchiveError)
	require.Contains(t, *failed.ArchiveError, "temporary archive failure")
	require.NotNil(t, failed.ArchiveAttemptedAt)
	_, stillPending := scheduler.activeRuns[key]
	require.True(t, stillPending)
	state, err := store.LoadState(run.Name)
	require.NoError(t, err)
	require.Nil(t, state.ActiveRunID)

	oldAttempt := time.Now().UTC().Add(-2 * agentCronArchiveRetryInterval)
	failed.ArchiveAttemptedAt = &oldAttempt
	require.NoError(t, store.SaveRun(failed))
	scheduler.finishCronRunLocked(*app.Project, store, failed, failed.Status, failed.FailureReason)

	archived, err := store.FindRun(run.Name, run.ID)
	require.NoError(t, err)
	require.NotNil(t, archived.ArchivedAt)
	require.Nil(t, archived.ArchiveError)
	_, stillPending = scheduler.activeRuns[key]
	require.False(t, stillPending)
	calls, err := os.ReadFile(archiveCalls)
	require.NoError(t, err)
	require.Equal(t, "thread-cron-1\nthread-cron-1\n", string(calls))
}

func installCronArchiveFakeCodexAppServer(t *testing.T, server *Server, projectDir, archiveCalls string) {
	t.Helper()
	server.codexAppServer.stdioTransport = true
	binDir := t.TempDir()
	script := `#!/bin/sh
if [ "$1" = "app-server" ] && [ "$2" = "daemon" ]; then exit 0; fi
while IFS= read -r line; do
  request_id=$(printf '%s\n' "$line" | sed -E 's/.*"id":([0-9]+).*/\1/')
  case "$line" in
    *'"method":"initialize"'*) printf '{"id":%s,"result":{}}\n' "$request_id" ;;
    *'"method":"thread/list"'*) printf '{"id":%s,"result":{"data":[],"nextCursor":null}}\n' "$request_id" ;;
    *'"method":"thread/archive"'*)
      thread_id=$(printf '%s\n' "$line" | sed -E 's/.*"threadId":"([^"]+)".*/\1/')
      printf '%s\n' "$thread_id" >> "$MYBOX_TEST_ARCHIVE_CALLS"
      if [ ! -e "$MYBOX_TEST_ARCHIVE_CALLS.failed-once" ]; then
        touch "$MYBOX_TEST_ARCHIVE_CALLS.failed-once"
        printf '{"id":%s,"error":{"code":-32000,"message":"temporary archive failure"}}\n' "$request_id"
      else
        printf '{"id":%s,"result":{}}\n' "$request_id"
      fi
      ;;
  esac
done
`
	codexPath := filepath.Join(binDir, "codex")
	require.NoError(t, os.WriteFile(codexPath, []byte(script), 0o700))
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("MYBOX_TEST_ARCHIVE_CALLS", archiveCalls)
}
