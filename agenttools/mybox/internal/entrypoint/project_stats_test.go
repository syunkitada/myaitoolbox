package entrypoint

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func writeProjectStats(t *testing.T, app *App, jsonText, markdown string) {
	t.Helper()
	statsDir := filepath.Join(app.Project.Path, "_project")
	require.NoError(t, os.MkdirAll(statsDir, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(statsDir, "stats.json"), []byte(jsonText), 0o644))
	if markdown != "" {
		require.NoError(t, os.WriteFile(filepath.Join(statsDir, "stats.md"), []byte(markdown), 0o644))
	}
}

func TestProjectStatsAPIReadsMetricsAndMarkdown(t *testing.T) {
	s, app := newTestServer(t)
	writeProjectStats(t, app, `{"version":1,"updated_at":"2027-01-01T12:00:00+09:00","metrics":[{"id":"count","type":"number","label":"Open","value":12,"unit":"items","show_in_sidebar":true},{"id":"build","type":"message","value":"Passed","color":"green","show_in_sidebar":false}]}`, "# Build\n\nAll checks passed.")

	rec := do(t, s, http.MethodGet, "/api/project/stats", nil, "X-Project", "test")
	require.Equal(t, http.StatusOK, rec.Code)
	got := decode[projectStatsResponse](t, rec)
	assert.Equal(t, 1, got.Version)
	assert.Equal(t, time.Date(2027, 1, 1, 3, 0, 0, 0, time.UTC), got.UpdatedAt)
	require.Len(t, got.Metrics, 2)
	assert.Equal(t, "number", got.Metrics[0].Type)
	assert.JSONEq(t, `12`, string(got.Metrics[0].Value))
	assert.Equal(t, "message", got.Metrics[1].Type)
	assert.Equal(t, "# Build\n\nAll checks passed.", got.Markdown)
}

func TestProjectStatsAPIRejectsInvalidSchema(t *testing.T) {
	cases := map[string]string{
		"missing required field":   `{"version":1,"updated_at":"2027-01-01T12:00:00Z","metrics":[{"id":"a","type":"number","value":1}]}`,
		"duplicate ids":            `{"version":1,"updated_at":"2027-01-01T12:00:00Z","metrics":[{"id":"a","type":"number","value":1,"show_in_sidebar":true},{"id":"a","type":"message","value":"ok","show_in_sidebar":true}]}`,
		"invalid type value":       `{"version":1,"updated_at":"2027-01-01T12:00:00Z","metrics":[{"id":"a","type":"number","value":"one","show_in_sidebar":true}]}`,
		"unsupported color":        `{"version":1,"updated_at":"2027-01-01T12:00:00Z","metrics":[{"id":"a","type":"message","value":"bad","color":"blue","show_in_sidebar":true}]}`,
		"field not valid for type": `{"version":1,"updated_at":"2027-01-01T12:00:00Z","metrics":[{"id":"a","type":"number","value":1,"color":"green","show_in_sidebar":true}]}`,
	}
	for name, data := range cases {
		t.Run(name, func(t *testing.T) {
			s, app := newTestServer(t)
			writeProjectStats(t, app, data, "")
			rec := do(t, s, http.MethodGet, "/api/project/stats", nil, "X-Project", "test")
			assert.Equal(t, http.StatusBadRequest, rec.Code)
		})
	}
}

func TestProjectStatsAPIMissingAndOversizedFiles(t *testing.T) {
	s, app := newTestServer(t)
	rec := do(t, s, http.MethodGet, "/api/project/stats", nil, "X-Project", "test")
	assert.Equal(t, http.StatusNotFound, rec.Code)

	writeProjectStats(t, app, strings.Repeat(" ", maxProjectStatsJSONSize+1), "")
	rec = do(t, s, http.MethodGet, "/api/project/stats", nil, "X-Project", "test")
	assert.Equal(t, http.StatusRequestEntityTooLarge, rec.Code)
}

func TestProjectStatsAPIIgnoresLegacyStatsDirectory(t *testing.T) {
	s, app := newTestServer(t)
	legacyDir := filepath.Join(app.Project.Path, "_stats")
	require.NoError(t, os.MkdirAll(legacyDir, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(legacyDir, "stats.json"), []byte(`{"version":1,"updated_at":"2027-01-01T12:00:00Z","metrics":[]}`), 0o644))

	rec := do(t, s, http.MethodGet, "/api/project/stats", nil, "X-Project", "test")
	assert.Equal(t, http.StatusNotFound, rec.Code)
}

func TestProjectStatsAPIRejectsExternalSymlink(t *testing.T) {
	s, app := newTestServer(t)
	outside := filepath.Join(t.TempDir(), "stats.json")
	require.NoError(t, os.WriteFile(outside, []byte(`{"version":1,"updated_at":"2027-01-01T12:00:00Z","metrics":[]}`), 0o644))
	statsDir := filepath.Join(app.Project.Path, "_project")
	require.NoError(t, os.MkdirAll(statsDir, 0o755))
	require.NoError(t, os.Symlink(outside, filepath.Join(statsDir, "stats.json")))
	rec := do(t, s, http.MethodGet, "/api/project/stats", nil, "X-Project", "test")
	assert.Equal(t, http.StatusBadRequest, rec.Code)
}

func TestProjectStatsAPIRejectsOversizedMarkdown(t *testing.T) {
	s, app := newTestServer(t)
	writeProjectStats(t, app, `{"version":1,"updated_at":"2027-01-01T12:00:00Z","metrics":[]}`, strings.Repeat("x", maxProjectStatsMDSize+1))
	rec := do(t, s, http.MethodGet, "/api/project/stats", nil, "X-Project", "test")
	assert.Equal(t, http.StatusRequestEntityTooLarge, rec.Code, fmt.Sprintf("body: %s", rec.Body.String()))
}
