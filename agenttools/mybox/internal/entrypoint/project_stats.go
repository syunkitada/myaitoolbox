package entrypoint

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxProjectStatsJSONSize       = 128 << 10
	maxProjectStatsMDSize         = 256 << 10
	maxProjectStatsMetrics        = 50
	maxProjectStatsSidebarMetrics = 8
	maxProjectStatsIDRunes        = 64
	maxProjectStatsLabelRunes     = 80
	maxProjectStatsMessageRunes   = 280
	maxProjectStatsUnitRunes      = 16
)

type projectStatsFile struct {
	Version   *int                     `json:"version"`
	UpdatedAt *time.Time               `json:"updated_at"`
	Metrics   []projectStatsMetricFile `json:"metrics"`
}

type projectStatsMetricFile struct {
	ID            string          `json:"id"`
	Type          string          `json:"type"`
	Label         *string         `json:"label"`
	Value         json.RawMessage `json:"value"`
	Unit          *string         `json:"unit"`
	Color         *string         `json:"color"`
	ShowInSidebar *bool           `json:"show_in_sidebar"`
}

type projectStatsResponse struct {
	Version   int                          `json:"version"`
	UpdatedAt time.Time                    `json:"updated_at"`
	Metrics   []projectStatsMetricResponse `json:"metrics"`
	Markdown  string                       `json:"markdown"`
}

type projectStatsMetricResponse struct {
	ID            string          `json:"id"`
	Type          string          `json:"type"`
	Label         *string         `json:"label,omitempty"`
	Value         json.RawMessage `json:"value"`
	Unit          *string         `json:"unit,omitempty"`
	Color         *string         `json:"color,omitempty"`
	ShowInSidebar bool            `json:"show_in_sidebar"`
}

func readProjectStatsFile(projectRoot, name string, limit int64) ([]byte, bool, bool, error) {
	resolvedRoot, err := filepath.EvalSymlinks(projectRoot)
	if err != nil {
		return nil, false, false, err
	}
	path := filepath.Join(projectRoot, "_project", name)
	resolvedPath, err := filepath.EvalSymlinks(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, false, false, nil
		}
		return nil, false, false, err
	}
	rel, err := filepath.Rel(resolvedRoot, resolvedPath)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return nil, false, false, errors.New("project stats file resolves outside project")
	}
	info, err := os.Stat(resolvedPath)
	if err != nil {
		return nil, false, false, err
	}
	if !info.Mode().IsRegular() {
		return nil, false, false, errors.New("project stats path is not a regular file")
	}
	file, err := os.Open(resolvedPath)
	if err != nil {
		return nil, false, false, err
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return nil, false, false, err
	}
	if int64(len(data)) > limit {
		return nil, true, true, nil
	}
	return data, true, false, nil
}

func decodeProjectStats(data []byte) (*projectStatsFile, error) {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	var value projectStatsFile
	if err := decoder.Decode(&value); err != nil {
		return nil, err
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return nil, errors.New("multiple JSON values")
	}
	if value.Version == nil || *value.Version != 1 || value.UpdatedAt == nil || value.Metrics == nil {
		return nil, errors.New("missing required project stats fields or unsupported version")
	}
	if len(value.Metrics) > maxProjectStatsMetrics {
		return nil, errors.New("too many project stats metrics")
	}
	seen := make(map[string]struct{}, len(value.Metrics))
	sidebarCount := 0
	for i, metric := range value.Metrics {
		if metric.ID == "" || utf8.RuneCountInString(metric.ID) > maxProjectStatsIDRunes || metric.Type == "" || len(metric.Value) == 0 || metric.ShowInSidebar == nil {
			return nil, errors.New("metric is missing a required field")
		}
		if _, exists := seen[metric.ID]; exists {
			return nil, errors.New("metric ids must be unique")
		}
		seen[metric.ID] = struct{}{}
		if *metric.ShowInSidebar {
			sidebarCount++
			if sidebarCount > maxProjectStatsSidebarMetrics {
				return nil, errors.New("too many sidebar project stats metrics")
			}
		}
		if metric.Label != nil && utf8.RuneCountInString(*metric.Label) > maxProjectStatsLabelRunes {
			return nil, errors.New("metric label is too long")
		}
		switch metric.Type {
		case "number":
			var number json.Number
			if err := json.Unmarshal(metric.Value, &number); err != nil {
				return nil, errors.New("number metric value must be numeric")
			}
			if _, err := strconv.ParseFloat(number.String(), 64); err != nil {
				return nil, errors.New("number metric value is invalid")
			}
			if metric.Color != nil {
				return nil, errors.New("number metrics cannot have a color")
			}
			if metric.Unit != nil && utf8.RuneCountInString(*metric.Unit) > maxProjectStatsUnitRunes {
				return nil, errors.New("metric unit is too long")
			}
		case "message":
			var message string
			if err := json.Unmarshal(metric.Value, &message); err != nil || strings.TrimSpace(message) == "" {
				return nil, errors.New("message metric value must be a non-empty string")
			}
			if utf8.RuneCountInString(message) > maxProjectStatsMessageRunes {
				return nil, errors.New("metric message is too long")
			}
			if metric.Unit != nil {
				return nil, errors.New("message metrics cannot have a unit")
			}
			if metric.Color != nil && *metric.Color != "green" && *metric.Color != "orange" && *metric.Color != "red" {
				return nil, errors.New("unsupported message color")
			}
		default:
			return nil, errors.New("unsupported metric type")
		}
		value.Metrics[i] = metric
	}
	return &value, nil
}

func (s *Server) GetProjectStats(w http.ResponseWriter, r *http.Request) {
	app, err := s.getApp(r)
	if err != nil {
		writeError(w, err)
		return
	}
	data, exists, tooLarge, err := readProjectStatsFile(app.Project.Path, "stats.json", maxProjectStatsJSONSize)
	if err != nil {
		writeJSONResponse(w, http.StatusBadRequest, map[string]string{"error": "project stats JSON cannot be read safely"})
		return
	}
	if !exists {
		writeJSONResponse(w, http.StatusNotFound, map[string]string{"error": "project stats are not configured"})
		return
	}
	if tooLarge {
		writeJSONResponse(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "project stats JSON exceeds the supported size"})
		return
	}
	parsed, err := decodeProjectStats(data)
	if err != nil {
		writeJSONResponse(w, http.StatusBadRequest, map[string]string{"error": "project stats JSON is invalid"})
		return
	}
	markdown, exists, tooLarge, err := readProjectStatsFile(app.Project.Path, "stats.md", maxProjectStatsMDSize)
	if err != nil {
		writeJSONResponse(w, http.StatusBadRequest, map[string]string{"error": "project stats Markdown cannot be read safely"})
		return
	}
	if tooLarge {
		writeJSONResponse(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "project stats Markdown exceeds the supported size"})
		return
	}
	markdownText := ""
	if exists {
		if !utf8.Valid(markdown) {
			writeJSONResponse(w, http.StatusBadRequest, map[string]string{"error": "project stats Markdown is not valid UTF-8"})
			return
		}
		markdownText = string(markdown)
	}
	metrics := make([]projectStatsMetricResponse, 0, len(parsed.Metrics))
	for _, metric := range parsed.Metrics {
		metrics = append(metrics, projectStatsMetricResponse{
			ID: metric.ID, Type: metric.Type, Label: metric.Label, Value: metric.Value,
			Unit: metric.Unit, Color: metric.Color, ShowInSidebar: *metric.ShowInSidebar,
		})
	}
	writeJSONResponse(w, http.StatusOK, projectStatsResponse{
		Version: *parsed.Version, UpdatedAt: parsed.UpdatedAt.UTC(), Metrics: metrics, Markdown: markdownText,
	})
}
