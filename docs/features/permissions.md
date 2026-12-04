# Permission System

AgentOS gates destructive tool calls behind an interactive permission prompt. Before any `edit`, `write_file`, or `bash` invocation executes, the user must explicitly approve it.

---

## How it works

When the agent decides to call a tool that requires permission, the engine emits a `permission_request` stream chunk instead of executing immediately. The CLI intercepts this and renders the `PermissionPrompt` component (`packages/cli/src/ui/PermissionPrompt.tsx`), blocking further output until the user decides.

**Data flow:**

```
Agent chooses tool call
        │
        ▼
Does tool require permission?
        │
  Yes ──┤
        ▼
Emit permission_request chunk
        │
        ▼
CLI renders PermissionPrompt
        │
        ▼
User responds: allow / remember / always / deny
        │
        ▼
Permission callback resolves
        │
  allow / remember / always ──► tool executes, result returned to agent
  deny                      ──► tool returns error "denied by user"
```

---

## The permission prompt

```
⚠ Permission Required

✎ edit

  - old line being removed
  + new line being added
    unchanged context line

 Notes
 Shell command: can read/write files, install packages, or start processes.
 Remember this stores only this exact command for the current session.
 Always tool skips every future bash prompt until you quit aos.

 Allow once [y/1]   Remember this [m/2]   Always tool [a/3]   Deny [n/4]

← → select  ·  Enter confirm  ·  Esc deny
```

The prompt shows:
- The tool icon (`❯` for bash, `✎` for edit, `◉` for write_file, `⚙` for others)
- The tool name
- A diff-style preview of what will happen (red lines = removed, green lines = added)
- Safety notes and memory scope
- Four action buttons

---

## The three decisions

| Decision | Shortcut | Effect |
|---|---|---|
| **Allow once** | `y` or `1` or Enter | Tool runs once. Next invocation asks again. |
| **Remember this** | `m` or `2` | Tool runs and this exact request is added to the session allow-list. For `bash`, the exact command must match. For file changes, the path and payload must match. |
| **Always tool** | `a` or `3` | Tool runs and the whole tool is added to the session allow-list. All subsequent calls to this tool in this session are approved silently. |
| **Deny** | `n` or `4` or Escape | Tool does not run. The agent receives an error and may try a different approach. |

---

## Navigation

- **Left/Right arrows** — move selection between the four options
- **Enter** — confirm the currently selected option
- **y** — always Allow once
- **m** — Remember this exact request
- **a** — Always allow this tool
- **n** — always Deny
- **1 / 2 / 3 / 4** — number shortcuts for each option
- **Escape** — Deny (same as `n`)

---

## Session cache

`Remember this` and `Always tool` decisions are cached for the lifetime of the process. If you grant `Remember this` to `bash`, only that exact command skips the prompt later in the same session. If you grant `Always tool` to `bash`, every subsequent bash invocation in that session skips the prompt. The cache is in-memory only — it resets when you quit `aos`.

---

## Which tools require permission

Tools that require permission are those with destructive or system-level side effects:

| Tool | Icon | Requires permission |
|---|---|---|
| `bash` | `❯` | Yes |
| `edit` | `✎` | Yes |
| `write_file` | `◉` | Yes |
| `web_fetch` | — | No |
| `read_file` | — | No |

MCP tool calls go through the same permission system — the tool name and a preview of the input are shown to the user.

---

## File access restrictions

In addition to the per-call permission system, the `write_file` and `read_file` tools are path-jailed. The `ALLOWED_DIRS` environment variable controls which directories they can access:

```bash
# .env
ALLOWED_DIRS=/home/user/projects:/tmp
```

If `ALLOWED_DIRS` is empty, access is restricted to the current working directory. Attempts to access paths outside the allowed list are rejected before the permission prompt is even shown.
