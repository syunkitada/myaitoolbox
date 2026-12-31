package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os/exec"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type tailscaleService struct {
	Name     string   `json:"Name"`
	Hostname string   `json:"Hostname"`
	Ports    []string `json:"Ports"`
}

func resolvePublicBaseURL(serviceName, override string) (string, error) {
	if strings.TrimSpace(override) != "" {
		return normalizePublicBaseURL(override)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	output, err := exec.CommandContext(ctx, "tailscale", "service", "list", "--json").Output()
	if err != nil {
		return "", fmt.Errorf("tailscale service list --json: %w", err)
	}

	var services []tailscaleService
	if err := json.Unmarshal(output, &services); err != nil {
		return "", fmt.Errorf("parse Tailscale service list: %w", err)
	}

	var matched *tailscaleService
	for i := range services {
		if services[i].Name != serviceName {
			continue
		}
		if matched != nil {
			return "", fmt.Errorf("Tailscale service %q appeared more than once", serviceName)
		}
		matched = &services[i]
	}
	if matched == nil {
		return "", fmt.Errorf("Tailscale service %q is not visible", serviceName)
	}

	hostname := strings.TrimSuffix(strings.TrimSpace(matched.Hostname), ".")
	if hostname == "" {
		return "", fmt.Errorf("Tailscale service %q has no hostname", serviceName)
	}

	scheme := ""
	for _, port := range matched.Ports {
		if port == "tcp:443" {
			scheme = "https"
			break
		}
		if port == "tcp:80" {
			scheme = "http"
		}
	}
	if scheme == "" {
		return "", fmt.Errorf("Tailscale service %q has no HTTP or HTTPS endpoint", serviceName)
	}

	return normalizePublicBaseURL(scheme + "://" + hostname)
}

func normalizePublicBaseURL(raw string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("invalid public base URL %q", raw)
	}
	parsed.Path = strings.TrimRight(parsed.Path, "/")
	parsed.RawPath = ""
	return strings.TrimRight(parsed.String(), "/"), nil
}

func publicURL(baseURL, path string) string {
	if baseURL == "" {
		return path
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	return baseURL + path
}

func slackMessageWebUIURL(baseURL, channelID, timestamp string) string {
	return webUIURL(baseURL, "/channel/"+url.PathEscape(channelID)+"?message="+url.QueryEscape(timestamp))
}

func webUIURL(baseURL, route string) string {
	if !strings.HasPrefix(route, "/") {
		route = "/" + route
	}
	return publicURL(baseURL, "/#"+route)
}

func mcpServiceURLContent(baseURL string, output any) *mcp.CallToolResult {
	if baseURL == "" {
		return nil
	}

	content := []mcp.Content{}
	if output != nil {
		encoded, err := json.Marshal(output)
		if err != nil {
			return nil
		}
		content = append(content, &mcp.TextContent{Text: string(encoded)})
	}
	content = append(content, &mcp.TextContent{Text: "Web UI URL: " + publicURL(baseURL, "/")})
	return &mcp.CallToolResult{Content: content}
}
