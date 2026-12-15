---
name: myherdr
description: Use myherdr to inspect and operate Herdr workspaces, tabs, and panes that are explicitly marked for AI access.
---

# myherdr

Use the `myherdr` CLI for all Herdr workspace, tab, and pane operations. Do not call `herdr` directly; direct Herdr calls bypass myherdr's `my-` access checks.

## Resource access

- A resource is available only when its own Herdr name starts with the exact, case-sensitive prefix `my-`.
- The prefix is checked independently on workspaces, tabs, and panes. A `my-` workspace does not make its unprefixed tabs or panes available.
- Use names without the `my-` prefix when selecting resources in myherdr. myherdr adds the prefix internally and removes it from list and structured command output. Names with the prefix are also accepted when needed.
- Structured output omits resource ID fields. Always use the displayed names when operating on resources.
- A user can hand over an existing pane by renaming it in Herdr to `my-<name>` and telling you `<name>` to use through myherdr. Its parent workspace and tab do not need to be renamed.
- A `my-` pane is explicitly readable and operable by the AI. Pane output is passed through without secret redaction.

## Pane work

- Use `myherdr pane list` to find panes available to you. Use the displayed names; ID fields are omitted from structured output.
- Use `myherdr pane read <name>` to read output and `myherdr pane wait-output <name>` to wait for matching output. These accept Herdr's options and matching behavior.
- Use `myherdr pane send-text` for literal text without Enter. Use `myherdr pane send-keys <name> enter` to send Enter, or `myherdr pane run` to submit a command atomically.
- A successful `pane run` means Herdr accepted the input; it does not mean the command finished. Check with `pane wait-output` or `pane read`.
- Use `myherdr pane focus <name>` to present a pane to the user. The user may then interact with it and tell you to continue. There is no handoff or user-input wait command.
- `pane focus` zooms the selected pane. Use `myherdr pane zoom <name> --off` to restore the split layout.
- Never close a workspace, tab, or pane if that action would also close an unprefixed resource.
