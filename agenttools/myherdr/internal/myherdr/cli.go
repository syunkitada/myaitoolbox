package myherdr

import (
	"context"
	"errors"
	"fmt"
	"io"

	"github.com/spf13/cobra"
)

func Run(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer) error {
	root := newRootCommand(stdin, stdout, stderr)
	root.SetArgs(args)
	return root.ExecuteContext(ctx)
}

func newRootCommand(stdin io.Reader, stdout, stderr io.Writer) *cobra.Command {
	root := &cobra.Command{
		Use:           "myherdr",
		Short:         "Operate only on AI-enabled Herdr resources",
		SilenceErrors: true,
		SilenceUsage:  true,
	}
	root.SetIn(stdin)
	root.SetOut(stdout)
	root.SetErr(stderr)
	root.PersistentFlags().String("session", "", "Herdr session name")
	root.PersistentFlags().String("machine", "", "Herdr saved machine label or ID")
	root.AddCommand(newSkillCommand())
	root.AddCommand(newWorkspaceCommand())
	root.AddCommand(newTabCommand())
	root.AddCommand(newPaneCommand())
	return root
}

func herdrFor(cmd *cobra.Command) (*Herdr, error) {
	root := cmd.Root()
	session, err := root.PersistentFlags().GetString("session")
	if err != nil {
		return nil, err
	}
	machine, err := root.PersistentFlags().GetString("machine")
	if err != nil {
		return nil, err
	}
	return NewHerdr(session, machine, cmd.InOrStdin(), cmd.OutOrStdout(), cmd.ErrOrStderr())
}

func newWorkspaceCommand() *cobra.Command {
	command := &cobra.Command{Use: "workspace", Short: "Manage AI-enabled workspaces", Args: cobra.NoArgs}
	command.AddCommand(&cobra.Command{
		Use:   "list",
		Short: "List AI-enabled workspaces",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			herdr, err := herdrFor(cmd)
			if err != nil {
				return err
			}
			return herdr.WorkspaceList(cmd.Context(), cmd.OutOrStdout())
		},
	})
	command.AddCommand(newWorkspaceCreateCommand())
	command.AddCommand(newRenameCommand("workspace", workspaceKind, false))
	command.AddCommand(&cobra.Command{
		Use:   "close <name>",
		Short: "Close an AI-enabled workspace and its AI-enabled descendants",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			herdr, err := herdrFor(cmd)
			if err != nil {
				return err
			}
			return herdr.CloseWorkspace(cmd.Context(), args[0])
		},
	})
	return command
}

func newWorkspaceCreateCommand() *cobra.Command {
	var label, cwd, tabLabel, paneLabel string
	var env []string
	var focus, noFocus bool
	command := &cobra.Command{
		Use:   "create --label <name>",
		Short: "Create an AI-enabled workspace, tab, and pane",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			focusArg, err := selectedFocus(cmd, focus, noFocus)
			if err != nil {
				return err
			}
			herdr, err := herdrFor(cmd)
			if err != nil {
				return err
			}
			return herdr.WorkspaceCreate(cmd.Context(), cmd.OutOrStdout(), label, cwd, env, focusArg, tabLabel, paneLabel)
		},
	}
	command.Flags().StringVar(&label, "label", "", "workspace name")
	command.Flags().StringVar(&cwd, "cwd", "", "initial working directory")
	command.Flags().StringArrayVar(&env, "env", nil, "environment variable for the initial shell (repeatable)")
	command.Flags().BoolVar(&focus, "focus", false, "focus the new workspace")
	command.Flags().BoolVar(&noFocus, "no-focus", false, "leave current focus unchanged")
	command.Flags().StringVar(&tabLabel, "tab-label", "", "initial tab name (default: workspace-name-tab)")
	command.Flags().StringVar(&paneLabel, "pane-label", "", "initial pane name (default: workspace-name-pane)")
	_ = command.MarkFlagRequired("label")
	return command
}

func newTabCommand() *cobra.Command {
	command := &cobra.Command{Use: "tab", Short: "Manage AI-enabled tabs", Args: cobra.NoArgs}
	command.AddCommand(newTabListCommand())
	command.AddCommand(newTabCreateCommand())
	command.AddCommand(newRenameCommand("tab", tabKind, true))
	command.AddCommand(newTabCloseCommand())
	return command
}

func newTabListCommand() *cobra.Command {
	var workspace string
	command := &cobra.Command{
		Use:   "list",
		Short: "List AI-enabled tabs",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			herdr, err := herdrFor(cmd)
			if err != nil {
				return err
			}
			return herdr.TabList(cmd.Context(), workspace, cmd.OutOrStdout())
		},
	}
	command.Flags().StringVar(&workspace, "workspace", "", "restrict to an AI-enabled workspace")
	return command
}

func newTabCreateCommand() *cobra.Command {
	var workspace, label, paneLabel, cwd string
	var env []string
	var focus, noFocus bool
	command := &cobra.Command{
		Use:   "create --label <name>",
		Short: "Create an AI-enabled tab and root pane",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			focusArg, err := selectedFocus(cmd, focus, noFocus)
			if err != nil {
				return err
			}
			herdr, err := herdrFor(cmd)
			if err != nil {
				return err
			}
			return herdr.TabCreate(cmd.Context(), cmd.OutOrStdout(), workspace, label, cwd, env, focusArg, paneLabel)
		},
	}
	command.Flags().StringVar(&workspace, "workspace", "", "target workspace name")
	command.Flags().StringVar(&label, "label", "", "tab name")
	command.Flags().StringVar(&cwd, "cwd", "", "working directory")
	command.Flags().StringArrayVar(&env, "env", nil, "environment variable for the root shell (repeatable)")
	command.Flags().BoolVar(&focus, "focus", false, "focus the new tab")
	command.Flags().BoolVar(&noFocus, "no-focus", false, "leave current focus unchanged")
	command.Flags().StringVar(&paneLabel, "pane-label", "", "root pane name (default: tab-name-pane)")
	_ = command.MarkFlagRequired("label")
	return command
}

func newTabCloseCommand() *cobra.Command {
	var workspace string
	command := &cobra.Command{
		Use:   "close <name>",
		Short: "Close an AI-enabled tab and its AI-enabled panes",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			herdr, err := herdrFor(cmd)
			if err != nil {
				return err
			}
			return herdr.CloseTab(cmd.Context(), args[0], workspace)
		},
	}
	command.Flags().StringVar(&workspace, "workspace", "", "restrict name resolution to an AI-enabled workspace")
	return command
}

func newPaneCommand() *cobra.Command {
	command := &cobra.Command{Use: "pane", Short: "Operate on AI-enabled panes", Args: cobra.NoArgs}
	command.AddCommand(newPaneListCommand())
	command.AddCommand(newPaneSplitCommand())
	command.AddCommand(newRenameCommand("pane", paneKind, false))
	command.AddCommand(newPaneSendTextCommand())
	command.AddCommand(newPaneSendKeysCommand())
	command.AddCommand(newPaneRunCommand())
	command.AddCommand(newPaneFocusCommand())
	command.AddCommand(newPaneZoomCommand())
	command.AddCommand(newPaneWaitOutputCommand())
	command.AddCommand(newPaneReadCommand())
	command.AddCommand(newPaneCloseCommand())
	return command
}

func newPaneListCommand() *cobra.Command {
	var workspace string
	command := &cobra.Command{
		Use:   "list",
		Short: "List AI-enabled panes",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			herdr, err := herdrFor(cmd)
			if err != nil {
				return err
			}
			return herdr.PaneList(cmd.Context(), workspace, cmd.OutOrStdout())
		},
	}
	command.Flags().StringVar(&workspace, "workspace", "", "restrict to an AI-enabled workspace")
	return command
}

func newPaneSplitCommand() *cobra.Command {
	var direction, label, cwd, rightClick string
	var ratio float64
	var env []string
	var focus, noFocus bool
	command := &cobra.Command{
		Use:   "split <source-pane-name> --direction <right|down> --new-label <name>",
		Short: "Split an AI-enabled pane and name the new pane",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			focusArg, err := selectedFocus(cmd, focus, noFocus)
			if err != nil {
				return err
			}
			herdr, err := herdrFor(cmd)
			if err != nil {
				return err
			}
			return herdr.PaneSplit(cmd.Context(), cmd.OutOrStdout(), args[0], label, direction, ratio, cmd.Flags().Changed("ratio"), cwd, env, rightClick, focusArg)
		},
	}
	command.Flags().StringVar(&direction, "direction", "", "split direction (right or down)")
	command.Flags().StringVar(&label, "new-label", "", "name for the new pane")
	command.Flags().Float64Var(&ratio, "ratio", 0, "split ratio")
	command.Flags().StringVar(&cwd, "cwd", "", "working directory for the new pane")
	command.Flags().StringArrayVar(&env, "env", nil, "environment variable for the new pane (repeatable)")
	command.Flags().StringVar(&rightClick, "right-click", "", "right-click behavior (herdr or pane)")
	command.Flags().BoolVar(&focus, "focus", false, "focus the new pane")
	command.Flags().BoolVar(&noFocus, "no-focus", false, "leave current focus unchanged")
	_ = command.MarkFlagRequired("direction")
	_ = command.MarkFlagRequired("new-label")
	return command
}

func newRenameCommand(kindName string, kind resourceKind, supportsWorkspace bool) *cobra.Command {
	var workspace string
	command := &cobra.Command{
		Use:   "rename <name> <new-name>",
		Short: "Rename an AI-enabled " + kindName,
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			herdr, err := herdrFor(cmd)
			if err != nil {
				return err
			}
			return herdr.Rename(cmd.Context(), kind, args[0], args[1], workspace)
		},
	}
	if supportsWorkspace {
		command.Flags().StringVar(&workspace, "workspace", "", "restrict name resolution to an AI-enabled workspace")
	}
	return command
}

func newPaneSendTextCommand() *cobra.Command {
	command := &cobra.Command{
		Use:   "send-text <name> <text>",
		Short: "Send literal text without Enter",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			herdr, paneID, err := resolvePane(cmd, args[0])
			if err != nil {
				return err
			}
			return herdr.ExecWithHiddenLabels(cmd.Context(), "pane", "send-text", paneID, args[1])
		},
	}
	command.Flags().SetInterspersed(false)
	return command
}

func newPaneSendKeysCommand() *cobra.Command {
	command := &cobra.Command{
		Use:   "send-keys <name> <key>...",
		Short: "Send one or more Herdr key names",
		Args:  cobra.MinimumNArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			herdr, paneID, err := resolvePane(cmd, args[0])
			if err != nil {
				return err
			}
			return herdr.ExecWithHiddenLabels(cmd.Context(), append([]string{"pane", "send-keys", paneID}, args[1:]...)...)
		},
	}
	command.Flags().SetInterspersed(false)
	return command
}

func newPaneRunCommand() *cobra.Command {
	command := &cobra.Command{
		Use:   "run <name> <command>",
		Short: "Submit a command and Enter to a pane",
		Args:  cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			herdr, paneID, err := resolvePane(cmd, args[0])
			if err != nil {
				return err
			}
			return herdr.ExecWithHiddenLabels(cmd.Context(), "pane", "run", paneID, args[1])
		},
	}
	command.Flags().SetInterspersed(false)
	return command
}

func newPaneFocusCommand() *cobra.Command {
	return &cobra.Command{
		Use:   "focus <name>",
		Short: "Present a pane by focusing its workspace and tab, then zooming it",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			herdr, err := herdrFor(cmd)
			if err != nil {
				return err
			}
			return herdr.FocusPane(cmd.Context(), args[0])
		},
	}
}

func newPaneZoomCommand() *cobra.Command {
	var toggle, on, off bool
	command := &cobra.Command{
		Use:   "zoom <name>",
		Short: "Set or toggle pane zoom using Herdr behavior",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			selected := 0
			option := ""
			for _, value := range []struct {
				name  string
				value bool
			}{
				{name: "toggle", value: toggle}, {name: "on", value: on}, {name: "off", value: off},
			} {
				if cmd.Flags().Changed(value.name) && value.value {
					selected++
					option = "--" + value.name
				}
			}
			if selected > 1 {
				return errors.New("choose only one of --toggle, --on, or --off")
			}
			herdr, paneID, err := resolvePane(cmd, args[0])
			if err != nil {
				return err
			}
			commandArgs := []string{"pane", "zoom", paneID}
			if option != "" {
				commandArgs = append(commandArgs, option)
			}
			return herdr.ExecWithHiddenLabels(cmd.Context(), commandArgs...)
		},
	}
	command.Flags().BoolVar(&toggle, "toggle", false, "toggle zoom")
	command.Flags().BoolVar(&on, "on", false, "enable zoom")
	command.Flags().BoolVar(&off, "off", false, "disable zoom")
	return command
}

func newPaneReadCommand() *cobra.Command {
	var source, format string
	var lines int
	var ansi, raw bool
	command := &cobra.Command{
		Use:   "read <name>",
		Short: "Read pane output using Herdr options",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			herdr, paneID, err := resolvePane(cmd, args[0])
			if err != nil {
				return err
			}
			herdrArgs := []string{"pane", "read", paneID}
			if cmd.Flags().Changed("source") {
				herdrArgs = append(herdrArgs, "--source", source)
			}
			if cmd.Flags().Changed("lines") {
				herdrArgs = append(herdrArgs, "--lines", fmt.Sprint(lines))
			}
			if cmd.Flags().Changed("format") {
				herdrArgs = append(herdrArgs, "--format", format)
			}
			if ansi {
				herdrArgs = append(herdrArgs, "--ansi")
			}
			if raw {
				herdrArgs = append(herdrArgs, "--raw")
			}
			return herdr.Exec(cmd.Context(), herdrArgs...)
		},
	}
	command.Flags().StringVar(&source, "source", "recent", "snapshot source")
	command.Flags().IntVar(&lines, "lines", 0, "number of rendered rows")
	command.Flags().StringVar(&format, "format", "text", "output format (text or ansi)")
	command.Flags().BoolVar(&ansi, "ansi", false, "preserve ANSI styling")
	command.Flags().BoolVar(&raw, "raw", false, "keep raw terminal output")
	return command
}

func newPaneWaitOutputCommand() *cobra.Command {
	var match, regex, source string
	var lines, timeout int
	var raw bool
	command := &cobra.Command{
		Use:   "wait-output <name>",
		Short: "Wait for output matching Herdr's rules",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			hasMatch := cmd.Flags().Changed("match")
			hasRegex := cmd.Flags().Changed("regex")
			if hasMatch == hasRegex {
				return errors.New("specify exactly one of --match or --regex")
			}
			herdr, paneID, err := resolvePane(cmd, args[0])
			if err != nil {
				return err
			}
			herdrArgs := []string{"pane", "wait-output", paneID}
			if hasMatch {
				herdrArgs = append(herdrArgs, "--match", match)
			} else {
				herdrArgs = append(herdrArgs, "--regex", regex)
			}
			if cmd.Flags().Changed("source") {
				herdrArgs = append(herdrArgs, "--source", source)
			}
			if cmd.Flags().Changed("lines") {
				herdrArgs = append(herdrArgs, "--lines", fmt.Sprint(lines))
			}
			if cmd.Flags().Changed("timeout") {
				herdrArgs = append(herdrArgs, "--timeout", fmt.Sprint(timeout))
			}
			if raw {
				herdrArgs = append(herdrArgs, "--raw")
			}
			return herdr.Exec(cmd.Context(), herdrArgs...)
		},
	}
	command.Flags().StringVar(&match, "match", "", "literal substring to find")
	command.Flags().StringVar(&regex, "regex", "", "Rust regular expression to find")
	command.Flags().StringVar(&source, "source", "recent", "snapshot source")
	command.Flags().IntVar(&lines, "lines", 0, "number of recent rows")
	command.Flags().IntVar(&timeout, "timeout", 0, "timeout in milliseconds")
	command.Flags().BoolVar(&raw, "raw", false, "match raw ANSI output")
	return command
}

func newPaneCloseCommand() *cobra.Command {
	return &cobra.Command{
		Use:   "close <name>",
		Short: "Close an AI-enabled pane without closing user-only resources",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			herdr, err := herdrFor(cmd)
			if err != nil {
				return err
			}
			return herdr.ClosePane(cmd.Context(), args[0])
		},
	}
}

func resolvePane(cmd *cobra.Command, name string) (*Herdr, string, error) {
	herdr, err := herdrFor(cmd)
	if err != nil {
		return nil, "", err
	}
	pane, err := herdr.resolve(cmd.Context(), paneKind, name, "")
	if err != nil {
		return nil, "", err
	}
	return herdr, pane.ID, nil
}

func selectedFocus(cmd *cobra.Command, focus, noFocus bool) (string, error) {
	focusChanged := cmd.Flags().Changed("focus")
	noFocusChanged := cmd.Flags().Changed("no-focus")
	if focusChanged && noFocusChanged {
		return "", errors.New("choose only one of --focus or --no-focus")
	}
	if focusChanged && focus {
		return "--focus", nil
	}
	if noFocusChanged && noFocus {
		return "--no-focus", nil
	}
	return "", nil
}

func newSkillCommand() *cobra.Command {
	command := &cobra.Command{
		Use:   "skill",
		Short: "Show and install the customized myherdr agent skill",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return SkillContent(cmd.OutOrStdout())
		},
	}
	command.AddCommand(&cobra.Command{
		Use:   "show",
		Short: "Print the myherdr skill",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return SkillContent(cmd.OutOrStdout())
		},
	})
	command.AddCommand(&cobra.Command{
		Use:   "agents",
		Short: "List supported agents",
		Args:  cobra.NoArgs,
		Run: func(cmd *cobra.Command, _ []string) {
			for _, agent := range SkillAgents() {
				_, _ = fmt.Fprintln(cmd.OutOrStdout(), agent)
			}
		},
	})
	command.AddCommand(newSkillInstallCommand())
	command.AddCommand(newSkillUninstallCommand())
	return command
}

func newSkillInstallCommand() *cobra.Command {
	var agent string
	var force bool
	command := &cobra.Command{
		Use:   "install --agent <agent>",
		Short: "Install the myherdr skill for one agent",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			path, err := InstallSkill(agent, force)
			if err != nil {
				return err
			}
			_, err = fmt.Fprintln(cmd.OutOrStdout(), path)
			return err
		},
	}
	command.Flags().StringVar(&agent, "agent", "", "target agent (codex, claude-code, opencode)")
	command.Flags().BoolVar(&force, "force", false, "replace an existing customized skill file")
	_ = command.MarkFlagRequired("agent")
	return command
}

func newSkillUninstallCommand() *cobra.Command {
	var agent string
	var force bool
	command := &cobra.Command{
		Use:   "uninstall --agent <agent>",
		Short: "Remove the myherdr skill for one agent",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			path, removed, err := UninstallSkill(agent, force)
			if err != nil {
				return err
			}
			if !removed {
				_, err = fmt.Fprintf(cmd.OutOrStdout(), "not installed: %s\n", path)
				return err
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(), "removed: %s\n", path)
			return err
		},
	}
	command.Flags().StringVar(&agent, "agent", "", "target agent (codex, claude-code, opencode)")
	command.Flags().BoolVar(&force, "force", false, "remove a customized skill file")
	_ = command.MarkFlagRequired("agent")
	return command
}
