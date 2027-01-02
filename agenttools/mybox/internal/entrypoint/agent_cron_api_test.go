package entrypoint

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/syunkitada/myaitoolbox/mybox/internal/application"
	"github.com/syunkitada/myaitoolbox/mybox/internal/domain"
	"github.com/syunkitada/myaitoolbox/mybox/internal/infrastructure/agentcron"
	configinfra "github.com/syunkitada/myaitoolbox/mybox/internal/infrastructure/config"
)

func TestAgentCronCrossProjectAPI(t *testing.T) {
	root := t.TempDir()
	alphaRoot := filepath.Join(root, "alpha")
	betaRoot := filepath.Join(root, "beta")
	require.NoError(t, os.MkdirAll(alphaRoot, 0o755))
	require.NoError(t, os.MkdirAll(betaRoot, 0o755))
	t.Setenv("MYBOX_CONFIG", filepath.Join(root, "config.yaml"))
	t.Setenv("XDG_STATE_HOME", filepath.Join(root, "state"))
	cfg := &domain.Config{DefaultProject: "alpha", AgentCronEnabled: false, AgentCronEnabledSet: true, Projects: []domain.Project{{Name: "alpha", Path: alphaRoot}, {Name: "beta", Path: betaRoot}}}
	require.NoError(t, configinfra.NewStore().Save(context.Background(), cfg))
	require.NoError(t, agentcron.NewStore(alphaRoot, "alpha").Create(context.Background(), agentcron.Definition{Name: "daily", Expression: "0 2 * * *", Timezone: "UTC", Prompt: "private prompt"}))
	require.NoError(t, agentcron.NewStore(betaRoot, "beta").Create(context.Background(), agentcron.Definition{Name: "weekly", Expression: "0 3 * * 1", Timezone: "Asia/Tokyo", Prompt: "second prompt"}))

	s, _ := newTestServer(t)
	s.projects = application.NewProjectUseCase(configinfra.NewStore())
	rec := do(t, s, http.MethodGet, "/api/agent/crons/all", nil)
	require.Equal(t, http.StatusOK, rec.Code)
	var list struct {
		Enabled bool `json:"enabled"`
		Crons   []struct {
			Project string `json:"project"`
			Name    string `json:"name"`
		} `json:"crons"`
		Errors map[string]string `json:"project_errors"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &list))
	require.False(t, list.Enabled)
	require.Len(t, list.Crons, 2)
	require.Empty(t, list.Errors)
	require.NotContains(t, rec.Body.String(), "private prompt")

	detail := do(t, s, http.MethodGet, "/api/agent/crons/detail?project=alpha&name=daily", nil)
	require.Equal(t, http.StatusOK, detail.Code)
	var response struct {
		Prompt string            `json:"prompt"`
		Runs   []json.RawMessage `json:"runs"`
	}
	require.NoError(t, json.Unmarshal(detail.Body.Bytes(), &response))
	require.Equal(t, "private prompt", response.Prompt)
	require.NotNil(t, response.Runs)
	require.Empty(t, response.Runs)

	require.Equal(t, http.StatusBadRequest, do(t, s, http.MethodGet, "/api/agent/crons/detail?project=alpha", nil).Code)
	require.Equal(t, http.StatusNotFound, do(t, s, http.MethodGet, "/api/agent/crons/detail?project=missing&name=daily", nil).Code)
	require.Equal(t, http.StatusNotFound, do(t, s, http.MethodGet, "/api/agent/crons/detail?project=alpha&name=missing", nil).Code)
	require.True(t, strings.Contains(rec.Body.String(), `"project":"alpha"`))
}
