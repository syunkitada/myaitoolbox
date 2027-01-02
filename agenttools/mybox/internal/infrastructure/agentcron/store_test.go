package agentcron

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestRunArchiveStatePersists(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	store := NewStore(t.TempDir(), "project")
	archivedAt := time.Now().UTC()
	run := Run{
		ID: "run-1", Name: "daily", ScheduledAt: archivedAt.Add(-time.Minute), Status: "completed",
		StartedAt: archivedAt.Add(-time.Minute), FinishedAt: timePointer(archivedAt.Add(-time.Second)),
		SessionID: stringPointer("thread-1"), ArchivedAt: &archivedAt,
	}
	require.NoError(t, store.SaveRun(run))

	got, err := store.FindRun("daily", "run-1")
	require.NoError(t, err)
	require.Equal(t, &archivedAt, got.ArchivedAt)
	require.Nil(t, got.ArchiveError)
	archivedRuns, err := store.ListArchivedSessionsSince(context.Background(), archivedAt.Add(-time.Minute))
	require.NoError(t, err)
	require.Len(t, archivedRuns, 1)
	require.Equal(t, "thread-1", *archivedRuns[0].SessionID)
	archivedRuns, err = store.ListArchivedSessionsSince(context.Background(), archivedAt.Add(time.Minute))
	require.NoError(t, err)
	require.Empty(t, archivedRuns)

	archiveError := "temporary app-server failure"
	got.ArchivedAt = nil
	got.ArchiveError = &archiveError
	require.NoError(t, store.SaveRun(got))
	list, err := store.ListRuns(context.Background(), "daily", 0)
	require.NoError(t, err)
	require.Len(t, list, 1)
	require.Nil(t, list[0].ArchivedAt)
	require.Equal(t, archiveError, *list[0].ArchiveError)
}

func timePointer(value time.Time) *time.Time { return &value }
func stringPointer(value string) *string     { return &value }
