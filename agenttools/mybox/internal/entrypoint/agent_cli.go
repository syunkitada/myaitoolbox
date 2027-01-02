package entrypoint

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/spf13/cobra"
	"github.com/syunkitada/myaitoolbox/mybox/internal/infrastructure/config"
)

const agentPromptMaxBytes = 10 << 20

func newAgentCommand(project *string) *cobra.Command {
	serverURL := strings.TrimSpace(os.Getenv("MYBOX_SERVER_URL"))
	if serverURL == "" {
		serverURL = "http://127.0.0.1:8080"
	}
	cmd := &cobra.Command{Use: "agent", Short: "Manage Codex sessions and scheduled prompts"}
	cmd.PersistentFlags().StringVar(&serverURL, "server-url", serverURL, "local mybox serve URL (default: MYBOX_SERVER_URL or http://127.0.0.1:8080)")
	cmd.AddCommand(newAgentStartCommand(project, &serverURL))
	cmd.AddCommand(newAgentListCommand(project, &serverURL))
	cmd.AddCommand(newAgentReadCommand(project, &serverURL))
	cmd.AddCommand(newAgentSendCommand(project, &serverURL))
	cmd.AddCommand(newAgentRespondCommand(project, &serverURL))
	cmd.AddCommand(newAgentStopCommand(project, &serverURL))
	cmd.AddCommand(newAgentDeleteCommand(project, &serverURL))
	cmd.AddCommand(newAgentCronCommand(project, &serverURL))
	return cmd
}

func newAgentStartCommand(project, serverURL *string) *cobra.Command {
	var promptFile string
	cmd := &cobra.Command{
		Use:   "start",
		Short: "Start a new Codex session",
		RunE: func(cmd *cobra.Command, _ []string) error {
			prompt, err := readAgentPrompt(promptFile)
			if err != nil {
				return err
			}
			return requestAgentJSON(cmd, *serverURL, *project, http.MethodPost, "/api/agent/start", map[string]string{"prompt": prompt})
		},
	}
	cmd.Flags().StringVar(&promptFile, "prompt-file", "", "read the prompt from a file")
	_ = cmd.MarkFlagRequired("prompt-file")
	return cmd
}

func newAgentListCommand(project, serverURL *string) *cobra.Command {
	var session string
	var limit int
	cmd := &cobra.Command{
		Use:   "list",
		Short: "List Codex sessions and their status",
		RunE: func(cmd *cobra.Command, _ []string) error {
			query := url.Values{}
			if session != "" {
				query.Set("session", session)
			}
			if cmd.Flags().Changed("limit") {
				query.Set("limit", fmt.Sprint(limit))
			}
			return requestAgentJSON(cmd, *serverURL, *project, http.MethodGet, "/api/agent/sessions?"+query.Encode(), nil)
		},
	}
	cmd.Flags().StringVar(&session, "session", "", "show one session")
	cmd.Flags().IntVar(&limit, "limit", 100, "maximum number of sessions to return (1-100)")
	return cmd
}

func newAgentReadCommand(project, serverURL *string) *cobra.Command {
	var cursor string
	var limit int
	cmd := &cobra.Command{
		Use:   "read <session_id>",
		Short: "Read a Codex conversation and pending requests",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			query := url.Values{}
			if cursor != "" {
				query.Set("cursor", cursor)
			}
			if cmd.Flags().Changed("limit") {
				query.Set("limit", fmt.Sprint(limit))
			}
			path := "/api/agent/sessions/" + url.PathEscape(args[0])
			if encoded := query.Encode(); encoded != "" {
				path += "?" + encoded
			}
			return requestAgentJSON(cmd, *serverURL, *project, http.MethodGet, path, nil)
		},
	}
	cmd.Flags().StringVar(&cursor, "cursor", "", "conversation pagination cursor")
	cmd.Flags().IntVar(&limit, "limit", 50, "maximum number of turns to return (1-50)")
	return cmd
}

func newAgentSendCommand(project, serverURL *string) *cobra.Command {
	var text string
	cmd := &cobra.Command{
		Use:   "send <session_id>",
		Short: "Send text to a Codex session",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if strings.TrimSpace(text) == "" {
				return errors.New("--text must not be empty")
			}
			path := "/api/agent/sessions/" + url.PathEscape(args[0]) + "/send"
			return requestAgentJSON(cmd, *serverURL, *project, http.MethodPost, path, map[string]string{"text": text})
		},
	}
	cmd.Flags().StringVar(&text, "text", "", "text to send to the session")
	_ = cmd.MarkFlagRequired("text")
	return cmd
}

func newAgentRespondCommand(project, serverURL *string) *cobra.Command {
	var requestID, decision, answersJSON string
	cmd := &cobra.Command{
		Use:   "respond <session_id>",
		Short: "Respond to a pending approval or input request",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if strings.TrimSpace(requestID) == "" {
				return errors.New("--request-id is required")
			}
			if (decision == "") == (answersJSON == "") {
				return errors.New("specify exactly one of --decision or --answers-json")
			}
			body := map[string]any{"request_id": requestID}
			if decision != "" {
				body["decision"] = decision
			} else {
				if !json.Valid([]byte(answersJSON)) {
					return errors.New("--answers-json must contain valid JSON")
				}
				var object map[string]json.RawMessage
				if err := json.Unmarshal([]byte(answersJSON), &object); err != nil || len(object) == 0 {
					return errors.New("--answers-json must be a non-empty JSON object")
				}
				body["answers"] = json.RawMessage(answersJSON)
			}
			path := "/api/agent/sessions/" + url.PathEscape(args[0]) + "/respond"
			return requestAgentJSON(cmd, *serverURL, *project, http.MethodPost, path, body)
		},
	}
	cmd.Flags().StringVar(&requestID, "request-id", "", "pending request ID returned by agent read")
	cmd.Flags().StringVar(&decision, "decision", "", "approval decision returned by agent read")
	cmd.Flags().StringVar(&answersJSON, "answers-json", "", "answers object for a Codex input request")
	return cmd
}

func newAgentStopCommand(project, serverURL *string) *cobra.Command {
	return &cobra.Command{
		Use:   "stop <session_id>",
		Short: "Interrupt the active Codex turn",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			path := "/api/agent/sessions/" + url.PathEscape(args[0]) + "/stop"
			return requestAgentJSON(cmd, *serverURL, *project, http.MethodPost, path, map[string]bool{})
		},
	}
}

func newAgentDeleteCommand(project, serverURL *string) *cobra.Command {
	var yes bool
	cmd := &cobra.Command{
		Use:   "delete <session_id>",
		Short: "Delete a Codex session and its descendants",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if !yes {
				ok, err := confirmAgentDelete(cmd, "Delete session "+args[0]+" and all descendant sessions? [y/N] ")
				if err != nil {
					return err
				}
				if !ok {
					return errors.New("delete cancelled")
				}
			}
			path := "/api/agent/sessions/" + url.PathEscape(args[0])
			return requestAgentJSON(cmd, *serverURL, *project, http.MethodDelete, path, nil)
		},
	}
	cmd.Flags().BoolVar(&yes, "yes", false, "skip the confirmation prompt")
	return cmd
}

func newAgentCronCommand(project, serverURL *string) *cobra.Command {
	cmd := &cobra.Command{Use: "cron", Short: "Manage scheduled Codex sessions"}
	cmd.AddCommand(newAgentCronEnableCommand(true))
	cmd.AddCommand(newAgentCronEnableCommand(false))
	cmd.AddCommand(newAgentCronCreateCommand(project, serverURL))
	cmd.AddCommand(newAgentCronListCommand(project, serverURL))
	cmd.AddCommand(newAgentCronRunsCommand(project, serverURL))
	cmd.AddCommand(newAgentCronDeleteCommand(project, serverURL))
	return cmd
}

func newAgentCronEnableCommand(enabled bool) *cobra.Command {
	verb := "disable"
	if enabled {
		verb = "enable"
	}
	return &cobra.Command{
		Use:   verb,
		Short: "Enable or disable the global agent cron scheduler",
		RunE: func(cmd *cobra.Command, _ []string) error {
			if err := config.NewStore().SetAgentCronEnabled(cmd.Context(), enabled); err != nil {
				return err
			}
			return writeJSON(cmd, map[string]bool{"enabled": enabled})
		},
	}
}

func newAgentCronCreateCommand(project, serverURL *string) *cobra.Command {
	var name, promptFile, expression, timezone string
	cmd := &cobra.Command{
		Use:   "create",
		Short: "Create a scheduled Codex session",
		RunE: func(cmd *cobra.Command, _ []string) error {
			prompt, err := readAgentPrompt(promptFile)
			if err != nil {
				return err
			}
			body := map[string]string{"name": name, "prompt": prompt, "cron": expression}
			if timezone != "" {
				body["timezone"] = timezone
			}
			return requestAgentJSON(cmd, *serverURL, *project, http.MethodPost, "/api/agent/crons", body)
		},
	}
	cmd.Flags().StringVar(&name, "name", "", "required cron name")
	cmd.Flags().StringVar(&promptFile, "prompt-file", "", "read the cron prompt from a file")
	cmd.Flags().StringVar(&expression, "cron", "", "five-field cron expression")
	cmd.Flags().StringVar(&timezone, "timezone", "", "IANA timezone (default: system timezone of mybox serve)")
	_ = cmd.MarkFlagRequired("name")
	_ = cmd.MarkFlagRequired("prompt-file")
	_ = cmd.MarkFlagRequired("cron")
	return cmd
}

func newAgentCronListCommand(project, serverURL *string) *cobra.Command {
	return &cobra.Command{
		Use:   "list",
		Short: "List cron definitions",
		RunE: func(cmd *cobra.Command, _ []string) error {
			return requestAgentJSON(cmd, *serverURL, *project, http.MethodGet, "/api/agent/crons", nil)
		},
	}
}

func newAgentCronRunsCommand(project, serverURL *string) *cobra.Command {
	var limit int
	cmd := &cobra.Command{
		Use:   "runs [name]",
		Short: "List cron run history",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			query := url.Values{}
			if len(args) == 1 {
				query.Set("name", args[0])
			}
			if cmd.Flags().Changed("limit") {
				query.Set("limit", fmt.Sprint(limit))
			}
			return requestAgentJSON(cmd, *serverURL, *project, http.MethodGet, "/api/agent/crons/runs?"+query.Encode(), nil)
		},
	}
	cmd.Flags().IntVar(&limit, "limit", 100, "maximum number of runs to return (1-1000)")
	return cmd
}

func newAgentCronDeleteCommand(project, serverURL *string) *cobra.Command {
	var yes bool
	cmd := &cobra.Command{
		Use:   "delete <name>",
		Short: "Delete a cron definition",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if !yes {
				ok, err := confirmAgentDelete(cmd, "Delete cron "+args[0]+"? [y/N] ")
				if err != nil {
					return err
				}
				if !ok {
					return errors.New("delete cancelled")
				}
			}
			path := "/api/agent/crons/" + url.PathEscape(args[0])
			return requestAgentJSON(cmd, *serverURL, *project, http.MethodDelete, path, nil)
		},
	}
	cmd.Flags().BoolVar(&yes, "yes", false, "skip the confirmation prompt")
	return cmd
}

func readAgentPrompt(path string) (string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	if len(data) > agentPromptMaxBytes {
		return "", fmt.Errorf("prompt file exceeds the 10 MiB limit")
	}
	if strings.TrimSpace(string(data)) == "" {
		return "", errors.New("prompt file must not be empty")
	}
	return string(data), nil
}

func confirmAgentDelete(cmd *cobra.Command, prompt string) (bool, error) {
	stat, err := os.Stdin.Stat()
	if err != nil || stat.Mode()&os.ModeCharDevice == 0 {
		return false, errors.New("refusing deletion from non-interactive input; pass --yes to confirm")
	}
	if _, err := fmt.Fprint(cmd.ErrOrStderr(), prompt); err != nil {
		return false, err
	}
	answer, err := bufio.NewReader(os.Stdin).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return false, err
	}
	return strings.EqualFold(strings.TrimSpace(answer), "y") || strings.EqualFold(strings.TrimSpace(answer), "yes"), nil
}

func requestAgentJSON(cmd *cobra.Command, serverURL, project, method, path string, body any) error {
	base, err := parseAgentServerURL(serverURL)
	if err != nil {
		return err
	}
	endpoint := strings.TrimRight(base, "/") + path
	var bodyReader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		bodyReader = bytes.NewReader(data)
	}
	request, err := http.NewRequestWithContext(cmd.Context(), method, endpoint, bodyReader)
	if err != nil {
		return err
	}
	request.Header.Set("Accept", "application/json")
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if strings.TrimSpace(project) != "" {
		request.Header.Set("X-Project", project)
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Timeout:   60 * time.Second,
		Transport: transport,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("cannot reach mybox serve at %s; run `mybox serve` or check --server-url: %w", base, err)
	}
	defer func() { _ = response.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(response.Body, maxJSONBodySize+1))
	if err != nil {
		return err
	}
	if len(data) > maxJSONBodySize {
		return errors.New("mybox serve response exceeds the 16 MiB limit")
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var payload struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(data, &payload) == nil && payload.Error != "" {
			return errors.New(payload.Error)
		}
		return fmt.Errorf("mybox serve returned HTTP %d", response.StatusCode)
	}
	var payload any
	if err := json.Unmarshal(data, &payload); err != nil {
		return fmt.Errorf("mybox serve returned invalid JSON: %w", err)
	}
	return writeJSON(cmd, payload)
}

func parseAgentServerURL(value string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(value))
	if err != nil || parsed.Scheme != "http" || parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", errors.New("--server-url must be an http URL")
	}
	host := strings.Trim(parsed.Hostname(), "[]")
	if !strings.EqualFold(host, "localhost") {
		ip := net.ParseIP(host)
		if ip == nil || !ip.IsLoopback() {
			return "", errors.New("agent commands may connect only to a loopback mybox serve URL")
		}
	}
	return strings.TrimRight(value, "/"), nil
}
