package myherdr

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"unicode"
)

const resourcePrefix = "my-"

type resourceKind string

const (
	workspaceKind resourceKind = "workspace"
	tabKind       resourceKind = "tab"
	paneKind      resourceKind = "pane"
)

type resourceSpec struct {
	listCommand string
	collection  string
	idField     string
}

func (kind resourceKind) spec() resourceSpec {
	switch kind {
	case workspaceKind:
		return resourceSpec{listCommand: "workspace", collection: "workspaces", idField: "workspace_id"}
	case tabKind:
		return resourceSpec{listCommand: "tab", collection: "tabs", idField: "tab_id"}
	default:
		return resourceSpec{listCommand: "pane", collection: "panes", idField: "pane_id"}
	}
}

type resource struct {
	ID          string
	WorkspaceID string
	TabID       string
}

func normalizeLabel(label string) (string, error) {
	if label == "" || strings.TrimSpace(label) != label {
		return "", errors.New("name must not be empty or have leading/trailing whitespace")
	}
	if label == resourcePrefix {
		return "", errors.New("name must include text after the my- prefix")
	}
	for _, r := range label {
		if unicode.IsControl(r) {
			return "", errors.New("name must not contain control characters")
		}
	}
	if strings.HasPrefix(label, resourcePrefix) {
		return label, nil
	}
	return resourcePrefix + label, nil
}

func generatedLabel(parent, suffix string) (string, error) {
	base := strings.TrimPrefix(parent, resourcePrefix)
	return normalizeLabel(base + "-" + suffix)
}

func (h *Herdr) listResources(ctx context.Context, kind resourceKind, workspaceID string) (map[string]any, map[string]any, []map[string]any, error) {
	spec := kind.spec()
	args := []string{spec.listCommand, "list"}
	if workspaceID != "" && kind != workspaceKind {
		args = append(args, "--workspace", workspaceID)
	}
	data, err := h.Capture(ctx, args...)
	if err != nil {
		return nil, nil, nil, err
	}
	envelope, result, err := decodeResponse(data)
	if err != nil {
		return nil, nil, nil, err
	}
	value, ok := result[spec.collection].([]any)
	if !ok {
		return nil, nil, nil, fmt.Errorf("Herdr %s list response has no %q array", kind, spec.collection)
	}
	items := make([]map[string]any, 0, len(value))
	seenIDs := make(map[string]struct{}, len(value))
	for _, raw := range value {
		item, ok := raw.(map[string]any)
		if !ok {
			return nil, nil, nil, fmt.Errorf("Herdr %s list response contains an invalid resource", kind)
		}
		id := stringField(item, spec.idField)
		if id == "" {
			return nil, nil, nil, fmt.Errorf("Herdr %s list response contains a resource without its identifier", kind)
		}
		if _, exists := seenIDs[id]; exists {
			return nil, nil, nil, fmt.Errorf("Herdr %s list response contains a duplicate resource identifier", kind)
		}
		seenIDs[id] = struct{}{}
		if kind == tabKind && stringField(item, "workspace_id") == "" {
			return nil, nil, nil, errors.New("Herdr tab list response is missing parent information")
		}
		if kind == paneKind {
			if stringField(item, "workspace_id") == "" || stringField(item, "tab_id") == "" {
				return nil, nil, nil, errors.New("Herdr pane list response is missing parent information")
			}
		}
		items = append(items, item)
	}
	return envelope, result, items, nil
}

func (h *Herdr) listFiltered(ctx context.Context, kind resourceKind, workspaceID string, output io.Writer) error {
	envelope, result, items, err := h.listResources(ctx, kind, workspaceID)
	if err != nil {
		return err
	}
	filtered := make([]any, 0, len(items))
	for _, item := range items {
		label, ok := item["label"].(string)
		if ok && strings.HasPrefix(label, resourcePrefix) {
			filtered = append(filtered, item)
		}
	}
	result[kind.spec().collection] = filtered
	hideInternalFields(envelope)
	return writeJSON(output, envelope)
}

func (h *Herdr) resolve(ctx context.Context, kind resourceKind, name, workspaceID string) (resource, error) {
	internalName, err := normalizeLabel(name)
	if err != nil {
		return resource{}, err
	}
	_, _, items, err := h.listResources(ctx, kind, workspaceID)
	if err != nil {
		return resource{}, err
	}
	matches := make([]resource, 0, 1)
	for _, item := range items {
		label, _ := item["label"].(string)
		if label != internalName {
			continue
		}
		id, _ := item[kind.spec().idField].(string)
		if id == "" {
			return resource{}, fmt.Errorf("Herdr %s %q has no identifier", kind, displayLabel(name))
		}
		matches = append(matches, resource{
			ID:          id,
			WorkspaceID: stringField(item, "workspace_id"),
			TabID:       stringField(item, "tab_id"),
		})
	}
	if len(matches) == 0 {
		return resource{}, fmt.Errorf("no AI-accessible %s named %q", kind, displayLabel(internalName))
	}
	if len(matches) > 1 {
		return resource{}, fmt.Errorf("%s name %q is ambiguous; rename the resources so names are unique in this Herdr session", kind, displayLabel(internalName))
	}
	return matches[0], nil
}

func stringField(item map[string]any, field string) string {
	value, _ := item[field].(string)
	return value
}

func (h *Herdr) ensureLabelAvailable(ctx context.Context, kind resourceKind, label, exceptID string) error {
	_, _, items, err := h.listResources(ctx, kind, "")
	if err != nil {
		return err
	}
	for _, item := range items {
		if stringField(item, "label") == label && stringField(item, kind.spec().idField) != exceptID {
			return fmt.Errorf("%s name %q already exists", kind, displayLabel(label))
		}
	}
	return nil
}

func (h *Herdr) WorkspaceList(ctx context.Context, output io.Writer) error {
	return h.listFiltered(ctx, workspaceKind, "", output)
}

func (h *Herdr) TabList(ctx context.Context, workspaceName string, output io.Writer) error {
	workspaceID := ""
	if workspaceName != "" {
		workspace, err := h.resolve(ctx, workspaceKind, workspaceName, "")
		if err != nil {
			return err
		}
		workspaceID = workspace.ID
	}
	return h.listFiltered(ctx, tabKind, workspaceID, output)
}

func (h *Herdr) PaneList(ctx context.Context, workspaceName string, output io.Writer) error {
	workspaceID := ""
	if workspaceName != "" {
		workspace, err := h.resolve(ctx, workspaceKind, workspaceName, "")
		if err != nil {
			return err
		}
		workspaceID = workspace.ID
	}
	return h.listFiltered(ctx, paneKind, workspaceID, output)
}

func (h *Herdr) WorkspaceCreate(ctx context.Context, output io.Writer, label, cwd string, env []string, focus string, tabName, paneName string) error {
	workspaceLabel, err := normalizeLabel(label)
	if err != nil {
		return err
	}
	tabLabel := ""
	if tabName == "" {
		tabLabel, err = generatedLabel(workspaceLabel, "tab")
	} else {
		tabLabel, err = normalizeLabel(tabName)
	}
	if err != nil {
		return fmt.Errorf("initial tab name: %w", err)
	}
	paneLabel := ""
	if paneName == "" {
		paneLabel, err = generatedLabel(workspaceLabel, "pane")
	} else {
		paneLabel, err = normalizeLabel(paneName)
	}
	if err != nil {
		return fmt.Errorf("initial pane name: %w", err)
	}
	for _, pair := range []struct {
		kind  resourceKind
		label string
	}{{workspaceKind, workspaceLabel}, {tabKind, tabLabel}, {paneKind, paneLabel}} {
		if err := h.ensureLabelAvailable(ctx, pair.kind, pair.label, ""); err != nil {
			return err
		}
	}
	beforeWorkspaces, err := h.resourceIDSet(ctx, workspaceKind, "")
	if err != nil {
		return err
	}
	args := []string{"workspace", "create", "--label", workspaceLabel}
	args = appendCreateOptions(args, cwd, env, focus)
	data, err := h.Capture(ctx, args...)
	if err != nil {
		return err
	}
	envelope, result, err := decodeResponse(data)
	if err != nil {
		return h.rollbackWorkspaceAfterResponseFailure(ctx, "", workspaceLabel, beforeWorkspaces, err)
	}
	workspaceID, workspaceErr := nestedID(result, "workspace", "workspace_id")
	tabID, tabErr := nestedID(result, "tab", "tab_id")
	paneID, paneErr := nestedID(result, "root_pane", "pane_id")
	if workspaceErr != nil || tabErr != nil || paneErr != nil {
		return h.rollbackWorkspaceAfterResponseFailure(ctx, workspaceID, workspaceLabel, beforeWorkspaces,
			errors.New("Herdr response did not include all created resource references"))
	}
	if err := h.CaptureRename(ctx, tabKind, tabID, tabLabel); err != nil {
		return h.rollbackCreation(ctx, workspaceKind, workspaceID, "workspace", err)
	}
	if err := h.CaptureRename(ctx, paneKind, paneID, paneLabel); err != nil {
		return h.rollbackCreation(ctx, workspaceKind, workspaceID, "workspace", err)
	}
	setNestedLabel(result, "workspace", workspaceLabel)
	setNestedLabel(result, "tab", tabLabel)
	setNestedLabel(result, "root_pane", paneLabel)
	hideInternalFields(envelope)
	return writeJSON(output, envelope)
}

func (h *Herdr) TabCreate(ctx context.Context, output io.Writer, workspaceName, label, cwd string, env []string, focus, paneName string) error {
	tabLabel, err := normalizeLabel(label)
	if err != nil {
		return err
	}
	workspaceID := ""
	if workspaceName != "" {
		workspace, err := h.resolve(ctx, workspaceKind, workspaceName, "")
		if err != nil {
			return err
		}
		workspaceID = workspace.ID
	}
	paneLabel := ""
	if paneName == "" {
		paneLabel, err = generatedLabel(tabLabel, "pane")
	} else {
		paneLabel, err = normalizeLabel(paneName)
	}
	if err != nil {
		return fmt.Errorf("root pane name: %w", err)
	}
	if err := h.ensureLabelAvailable(ctx, tabKind, tabLabel, ""); err != nil {
		return err
	}
	if err := h.ensureLabelAvailable(ctx, paneKind, paneLabel, ""); err != nil {
		return err
	}
	beforeTabs, err := h.resourceIDSet(ctx, tabKind, "")
	if err != nil {
		return err
	}
	args := []string{"tab", "create", "--label", tabLabel}
	if workspaceID != "" {
		args = append(args, "--workspace", workspaceID)
	}
	args = appendCreateOptions(args, cwd, env, focus)
	data, err := h.Capture(ctx, args...)
	if err != nil {
		return err
	}
	envelope, result, err := decodeResponse(data)
	if err != nil {
		return h.rollbackTabAfterResponseFailure(ctx, "", tabLabel, beforeTabs, err)
	}
	tabID, tabErr := nestedID(result, "tab", "tab_id")
	paneID, paneErr := nestedID(result, "root_pane", "pane_id")
	if tabErr != nil || paneErr != nil {
		return h.rollbackTabAfterResponseFailure(ctx, tabID, tabLabel, beforeTabs,
			errors.New("Herdr response did not include all created resource references"))
	}
	if err := h.CaptureRename(ctx, paneKind, paneID, paneLabel); err != nil {
		return h.rollbackCreation(ctx, tabKind, tabID, "tab", err)
	}
	setNestedLabel(result, "tab", tabLabel)
	setNestedLabel(result, "root_pane", paneLabel)
	hideInternalFields(envelope)
	return writeJSON(output, envelope)
}

func appendCreateOptions(args []string, cwd string, env []string, focus string) []string {
	if cwd != "" {
		args = append(args, "--cwd", cwd)
	}
	for _, value := range env {
		args = append(args, "--env", value)
	}
	if focus != "" {
		args = append(args, focus)
	}
	return args
}

func nestedID(result map[string]any, objectName, idField string) (string, error) {
	object, ok := result[objectName].(map[string]any)
	if !ok {
		return "", fmt.Errorf("missing %s object", objectName)
	}
	id := stringField(object, idField)
	if id == "" {
		return "", fmt.Errorf("missing resource reference for %s", objectName)
	}
	return id, nil
}

func setNestedLabel(result map[string]any, objectName, label string) {
	if object, ok := result[objectName].(map[string]any); ok {
		object["label"] = label
	}
}

func (h *Herdr) CaptureRename(ctx context.Context, kind resourceKind, id, label string) error {
	if kind == workspaceKind {
		_, err := h.Capture(ctx, "workspace", "rename", id, label)
		return err
	}
	if kind == tabKind {
		_, err := h.Capture(ctx, "tab", "rename", id, label)
		return err
	}
	_, err := h.Capture(ctx, "pane", "rename", id, label)
	return err
}

func (h *Herdr) rollbackCreation(ctx context.Context, kind resourceKind, id, noun string, cause error) error {
	_, cleanupErr := h.Capture(ctx, string(kind), "close", id)
	if cleanupErr != nil {
		return fmt.Errorf("could not finalize the created %s name or clean it up (cleanup failed: %v): %v", noun, cleanupErr, cause)
	}
	return fmt.Errorf("could not finalize the created %s name; the partial resource was closed: %v", noun, cause)
}

func (h *Herdr) resourceIDSet(ctx context.Context, kind resourceKind, workspaceID string) (map[string]struct{}, error) {
	_, _, items, err := h.listResources(ctx, kind, workspaceID)
	if err != nil {
		return nil, err
	}
	ids := make(map[string]struct{}, len(items))
	for _, item := range items {
		ids[stringField(item, kind.spec().idField)] = struct{}{}
	}
	return ids, nil
}

func (h *Herdr) findNewResourceByLabel(ctx context.Context, kind resourceKind, label string, before map[string]struct{}) (map[string]any, error) {
	_, _, items, err := h.listResources(ctx, kind, "")
	if err != nil {
		return nil, err
	}
	matches := make([]map[string]any, 0, 1)
	for _, item := range items {
		id := stringField(item, kind.spec().idField)
		if _, existed := before[id]; existed {
			continue
		}
		if stringField(item, "label") == label {
			matches = append(matches, item)
		}
	}
	if len(matches) != 1 {
		return nil, fmt.Errorf("expected one newly created %s named %q, found %d", kind, displayLabel(label), len(matches))
	}
	return matches[0], nil
}

func (h *Herdr) rollbackWorkspaceAfterResponseFailure(ctx context.Context, workspaceID, label string, before map[string]struct{}, cause error) error {
	if workspaceID == "" {
		created, err := h.findNewResourceByLabel(ctx, workspaceKind, label, before)
		if err != nil {
			return fmt.Errorf("Herdr created a workspace but its response could not be processed (%v); cleanup could not identify the workspace, so it may remain: %w", cause, err)
		}
		workspaceID = stringField(created, "workspace_id")
	} else {
		if _, existed := before[workspaceID]; existed {
			return fmt.Errorf("Herdr create response referred to a pre-existing workspace; response could not be processed (%v), and cleanup was skipped", cause)
		}
		created, err := h.findByID(ctx, workspaceKind, workspaceID)
		if err != nil {
			return fmt.Errorf("Herdr created workspace %q but its response could not be processed (%v); cleanup could not verify it, so it may remain: %v", displayLabel(label), cause, err)
		}
		if actualLabel := stringField(created, "label"); actualLabel != label {
			return fmt.Errorf("Herdr created workspace %q but its response could not be processed (%v); cleanup was skipped because its current name is %q, so it may remain", displayLabel(label), cause, displayLabel(actualLabel))
		}
	}
	tabs, panes, err := h.workspaceResources(ctx, workspaceID)
	if err != nil {
		return fmt.Errorf("Herdr created workspace %q but its response could not be processed (%v); cleanup was skipped because descendants could not be verified, so it may remain: %w", displayLabel(label), cause, err)
	}
	if len(tabs) != 1 || len(panes) != 1 {
		return fmt.Errorf("Herdr created workspace %q but its response could not be processed (%v); cleanup was skipped because it now has %d tabs and %d panes, so it may remain", displayLabel(label), cause, len(tabs), len(panes))
	}
	if _, err := h.Capture(ctx, "workspace", "close", workspaceID); err != nil {
		return fmt.Errorf("Herdr created workspace %q but its response could not be processed (%v); cleanup failed, so it may remain: %w", displayLabel(label), cause, err)
	}
	return fmt.Errorf("Herdr created workspace %q but its response could not be processed (%v); the partial workspace was closed", displayLabel(label), cause)
}

func (h *Herdr) rollbackTabAfterResponseFailure(ctx context.Context, tabID, label string, before map[string]struct{}, cause error) error {
	var created map[string]any
	var err error
	if tabID == "" {
		created, err = h.findNewResourceByLabel(ctx, tabKind, label, before)
	} else if _, existed := before[tabID]; existed {
		err = errors.New("response referred to a pre-existing tab")
	} else {
		created, err = h.findByID(ctx, tabKind, tabID)
	}
	if err != nil {
		return fmt.Errorf("Herdr created tab %q but its response could not be processed (%v); cleanup could not identify it, so it may remain: %w", displayLabel(label), cause, err)
	}
	tabID = stringField(created, "tab_id")
	if stringField(created, "label") != label {
		return fmt.Errorf("Herdr created tab %q but its response could not be processed (%v); cleanup was skipped because its name changed, so it may remain", displayLabel(label), cause)
	}
	workspaceID := stringField(created, "workspace_id")
	tabs, panes, err := h.workspaceResources(ctx, workspaceID)
	if err != nil {
		return fmt.Errorf("Herdr created tab %q but its response could not be processed (%v); cleanup was skipped because descendants could not be verified, so it may remain: %w", displayLabel(label), cause, err)
	}
	currentTab, ok := itemByID(tabs, tabKind, tabID)
	if !ok || !hasPrefix(currentTab) {
		return fmt.Errorf("Herdr created tab %q but its response could not be processed (%v); cleanup was skipped because the tab is no longer AI-accessible", displayLabel(label), cause)
	}
	childCount := 0
	for _, pane := range panes {
		if stringField(pane, "tab_id") == tabID {
			childCount++
		}
	}
	if childCount != 1 {
		return fmt.Errorf("Herdr created tab %q but its response could not be processed (%v); cleanup was skipped because it now has %d panes, so it may remain", displayLabel(label), cause, childCount)
	}
	if len(tabs) == 1 {
		workspace, err := h.findByID(ctx, workspaceKind, workspaceID)
		if err != nil || !hasPrefix(workspace) {
			return fmt.Errorf("Herdr created tab %q but its response could not be processed (%v); cleanup was skipped because closing it would also close a user-only workspace", displayLabel(label), cause)
		}
	}
	if _, err := h.Capture(ctx, "tab", "close", tabID); err != nil {
		return fmt.Errorf("Herdr created tab %q but its response could not be processed (%v); cleanup failed, so it may remain: %w", displayLabel(label), cause, err)
	}
	return fmt.Errorf("Herdr created tab %q but its response could not be processed (%v); the partial tab was closed", displayLabel(label), cause)
}

func (h *Herdr) rollbackPaneAfterResponseFailure(ctx context.Context, paneID, label string, source resource, before map[string]struct{}, cause error) error {
	var created map[string]any
	if paneID != "" {
		if _, existed := before[paneID]; existed {
			return fmt.Errorf("Herdr split response referred to a pre-existing pane; response could not be processed (%v), and cleanup was skipped", cause)
		}
		var err error
		created, err = h.findByID(ctx, paneKind, paneID)
		if err != nil {
			return fmt.Errorf("Herdr created pane %q but its response could not be processed (%v); cleanup could not verify it, so it may remain: %w", displayLabel(label), cause, err)
		}
	} else {
		_, _, panes, err := h.listResources(ctx, paneKind, source.WorkspaceID)
		if err != nil {
			return fmt.Errorf("Herdr created pane %q but its response could not be processed (%v); cleanup could not inspect panes, so it may remain: %w", displayLabel(label), cause, err)
		}
		matches := make([]map[string]any, 0, 1)
		for _, candidate := range panes {
			if stringField(candidate, "tab_id") != source.TabID {
				continue
			}
			if _, existed := before[stringField(candidate, "pane_id")]; existed {
				continue
			}
			matches = append(matches, candidate)
		}
		if len(matches) != 1 {
			return fmt.Errorf("Herdr created pane %q but its response could not be processed (%v); cleanup found %d possible new panes, so it may remain", displayLabel(label), cause, len(matches))
		}
		created = matches[0]
		paneID = stringField(created, "pane_id")
	}
	if stringField(created, "workspace_id") != source.WorkspaceID || stringField(created, "tab_id") != source.TabID {
		return fmt.Errorf("Herdr created pane %q but its response could not be processed (%v); cleanup was skipped because it is outside the source tab", displayLabel(label), cause)
	}
	tabs, panes, err := h.workspaceResources(ctx, source.WorkspaceID)
	if err != nil {
		return fmt.Errorf("Herdr created pane %q but its response could not be processed (%v); cleanup was skipped because descendants could not be verified, so it may remain: %w", displayLabel(label), cause, err)
	}
	if _, ok := itemByID(panes, paneKind, paneID); !ok {
		return fmt.Errorf("Herdr created pane %q but its response could not be processed (%v); the pane is no longer present", displayLabel(label), cause)
	}
	childCount := 0
	for _, pane := range panes {
		if stringField(pane, "tab_id") == source.TabID {
			childCount++
		}
	}
	if childCount == 1 {
		tab, ok := itemByID(tabs, tabKind, source.TabID)
		if !ok || !hasPrefix(tab) {
			return fmt.Errorf("Herdr created pane %q but its response could not be processed (%v); cleanup was skipped because closing it would also close a user-only tab", displayLabel(label), cause)
		}
		if len(tabs) == 1 {
			workspace, err := h.findByID(ctx, workspaceKind, source.WorkspaceID)
			if err != nil || !hasPrefix(workspace) {
				return fmt.Errorf("Herdr created pane %q but its response could not be processed (%v); cleanup was skipped because closing it would also close a user-only workspace", displayLabel(label), cause)
			}
		}
	}
	if _, err := h.Capture(ctx, "pane", "close", paneID); err != nil {
		return fmt.Errorf("Herdr created pane %q but its response could not be processed (%v); cleanup failed, so it may remain: %w", displayLabel(label), cause, err)
	}
	return fmt.Errorf("Herdr created pane %q but its response could not be processed (%v); the partial pane was closed", displayLabel(label), cause)
}

func (h *Herdr) PaneSplit(ctx context.Context, output io.Writer, sourceName, newName, direction string, ratio float64, ratioSet bool, cwd string, env []string, rightClick, focus string) error {
	source, err := h.resolve(ctx, paneKind, sourceName, "")
	if err != nil {
		return err
	}
	newLabel, err := normalizeLabel(newName)
	if err != nil {
		return err
	}
	if err := h.ensureLabelAvailable(ctx, paneKind, newLabel, ""); err != nil {
		return err
	}
	beforePanes, err := h.resourceIDSet(ctx, paneKind, source.WorkspaceID)
	if err != nil {
		return err
	}
	args := []string{"pane", "split", source.ID, "--direction", direction}
	if ratioSet {
		args = append(args, "--ratio", fmt.Sprintf("%g", ratio))
	}
	if cwd != "" {
		args = append(args, "--cwd", cwd)
	}
	for _, value := range env {
		args = append(args, "--env", value)
	}
	if rightClick != "" {
		args = append(args, "--right-click", rightClick)
	}
	if focus != "" {
		args = append(args, focus)
	}
	data, err := h.Capture(ctx, args...)
	if err != nil {
		return err
	}
	envelope, result, err := decodeResponse(data)
	if err != nil {
		return h.rollbackPaneAfterResponseFailure(ctx, "", newLabel, source, beforePanes, err)
	}
	paneID, err := nestedID(result, "pane", "pane_id")
	if err != nil {
		return h.rollbackPaneAfterResponseFailure(ctx, "", newLabel, source, beforePanes, err)
	}
	if err := h.CaptureRename(ctx, paneKind, paneID, newLabel); err != nil {
		return h.rollbackCreation(ctx, paneKind, paneID, "pane", err)
	}
	setNestedLabel(result, "pane", newLabel)
	hideInternalFields(envelope)
	return writeJSON(output, envelope)
}

func (h *Herdr) Rename(ctx context.Context, kind resourceKind, name, newName, workspaceName string) error {
	workspaceID := ""
	if workspaceName != "" {
		workspace, err := h.resolve(ctx, workspaceKind, workspaceName, "")
		if err != nil {
			return err
		}
		workspaceID = workspace.ID
	}
	current, err := h.resolve(ctx, kind, name, workspaceID)
	if err != nil {
		return err
	}
	newLabel, err := normalizeLabel(newName)
	if err != nil {
		return err
	}
	if err := h.ensureLabelAvailable(ctx, kind, newLabel, current.ID); err != nil {
		return err
	}
	return h.ExecWithHiddenLabels(ctx, string(kind), "rename", current.ID, newLabel)
}

func (h *Herdr) FocusPane(ctx context.Context, name string) error {
	pane, err := h.resolve(ctx, paneKind, name, "")
	if err != nil {
		return err
	}
	if pane.WorkspaceID == "" || pane.TabID == "" {
		return errors.New("Herdr pane response is missing parent information")
	}
	if _, err := h.Capture(ctx, "workspace", "focus", pane.WorkspaceID); err != nil {
		return err
	}
	if _, err := h.Capture(ctx, "tab", "focus", pane.TabID); err != nil {
		return err
	}
	output, err := h.Capture(ctx, "pane", "zoom", pane.ID, "--on")
	if err != nil {
		return err
	}
	return writeHerdrOutput(h.stdout, output)
}

func (h *Herdr) CloseWorkspace(ctx context.Context, name string) error {
	workspace, err := h.resolve(ctx, workspaceKind, name, "")
	if err != nil {
		return err
	}
	tabs, panes, err := h.workspaceResources(ctx, workspace.ID)
	if err != nil {
		return err
	}
	knownTabs := make(map[string]struct{}, len(tabs))
	for _, tab := range tabs {
		if !hasPrefix(tab) {
			return errors.New("refusing to close workspace because it contains a user-only tab")
		}
		knownTabs[stringField(tab, "tab_id")] = struct{}{}
	}
	for _, pane := range panes {
		if _, exists := knownTabs[stringField(pane, "tab_id")]; !exists {
			return errors.New("refusing to close workspace because Herdr returned a pane with an unknown parent tab")
		}
		if !hasPrefix(pane) {
			return errors.New("refusing to close workspace because it contains a user-only pane")
		}
	}
	currentWorkspace, err := h.findByID(ctx, workspaceKind, workspace.ID)
	if err != nil {
		return err
	}
	if !hasPrefix(currentWorkspace) {
		return fmt.Errorf("AI-accessible workspace %q no longer exists", displayLabel(name))
	}
	return h.ExecWithHiddenLabels(ctx, "workspace", "close", workspace.ID)
}

func (h *Herdr) CloseTab(ctx context.Context, name, workspaceName string) error {
	workspaceID := ""
	if workspaceName != "" {
		workspace, err := h.resolve(ctx, workspaceKind, workspaceName, "")
		if err != nil {
			return err
		}
		workspaceID = workspace.ID
	}
	tabResource, err := h.resolve(ctx, tabKind, name, workspaceID)
	if err != nil {
		return err
	}
	if tabResource.WorkspaceID == "" {
		return errors.New("Herdr tab response is missing parent information")
	}
	tabs, panes, err := h.workspaceResources(ctx, tabResource.WorkspaceID)
	if err != nil {
		return err
	}
	currentTab, ok := itemByID(tabs, tabKind, tabResource.ID)
	if !ok || !hasPrefix(currentTab) {
		return fmt.Errorf("AI-accessible tab %q no longer exists", displayLabel(name))
	}
	for _, pane := range panes {
		if stringField(pane, "tab_id") == tabResource.ID && !hasPrefix(pane) {
			return errors.New("refusing to close tab because it contains a user-only pane")
		}
	}
	if len(tabs) == 1 {
		workspace, err := h.findByID(ctx, workspaceKind, tabResource.WorkspaceID)
		if err != nil {
			return err
		}
		if !hasPrefix(workspace) {
			return errors.New("refusing to close the last tab because that would close a user-only workspace")
		}
	}
	return h.ExecWithHiddenLabels(ctx, "tab", "close", tabResource.ID)
}

func (h *Herdr) ClosePane(ctx context.Context, name string) error {
	pane, err := h.resolve(ctx, paneKind, name, "")
	if err != nil {
		return err
	}
	if pane.WorkspaceID == "" || pane.TabID == "" {
		return errors.New("Herdr pane response is missing parent information")
	}
	tabs, panes, err := h.workspaceResources(ctx, pane.WorkspaceID)
	if err != nil {
		return err
	}
	paneItem, ok := itemByID(panes, paneKind, pane.ID)
	if !ok || !hasPrefix(paneItem) {
		return fmt.Errorf("AI-accessible pane %q no longer exists", displayLabel(name))
	}
	tabPaneCount := 0
	for _, candidate := range panes {
		if stringField(candidate, "tab_id") != pane.TabID {
			continue
		}
		tabPaneCount++
	}
	if tabPaneCount == 1 {
		tab, exists := itemByID(tabs, tabKind, pane.TabID)
		if !exists {
			return errors.New("refusing to close pane because Herdr returned an unknown parent tab")
		}
		if !hasPrefix(tab) {
			return errors.New("refusing to close the last pane because that would close a user-only tab")
		}
		if len(tabs) == 1 {
			workspace, err := h.findByID(ctx, workspaceKind, pane.WorkspaceID)
			if err != nil {
				return err
			}
			if !hasPrefix(workspace) {
				return errors.New("refusing to close the last pane because that would close a user-only workspace")
			}
		}
	}
	return h.ExecWithHiddenLabels(ctx, "pane", "close", pane.ID)
}

func (h *Herdr) workspaceResources(ctx context.Context, workspaceID string) ([]map[string]any, []map[string]any, error) {
	_, _, tabs, err := h.listResources(ctx, tabKind, workspaceID)
	if err != nil {
		return nil, nil, err
	}
	tabIDs := make(map[string]struct{}, len(tabs))
	for _, tab := range tabs {
		if stringField(tab, "workspace_id") != workspaceID {
			return nil, nil, errors.New("Herdr returned a tab from an unexpected workspace")
		}
		tabIDs[stringField(tab, "tab_id")] = struct{}{}
	}
	_, _, panes, err := h.listResources(ctx, paneKind, workspaceID)
	if err != nil {
		return nil, nil, err
	}
	for _, pane := range panes {
		if stringField(pane, "workspace_id") != workspaceID {
			return nil, nil, errors.New("Herdr returned a pane from an unexpected workspace")
		}
		if _, exists := tabIDs[stringField(pane, "tab_id")]; !exists {
			return nil, nil, errors.New("Herdr returned a pane with an unknown parent tab")
		}
	}
	return tabs, panes, nil
}

func itemByID(items []map[string]any, kind resourceKind, id string) (map[string]any, bool) {
	for _, item := range items {
		if stringField(item, kind.spec().idField) == id {
			return item, true
		}
	}
	return nil, false
}

func (h *Herdr) findByID(ctx context.Context, kind resourceKind, id string) (map[string]any, error) {
	_, _, items, err := h.listResources(ctx, kind, "")
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		if stringField(item, kind.spec().idField) == id {
			return item, nil
		}
	}
	return nil, fmt.Errorf("Herdr %s no longer exists", kind)
}

func hasPrefix(item map[string]any) bool {
	label, ok := item["label"].(string)
	return ok && strings.HasPrefix(label, resourcePrefix)
}
