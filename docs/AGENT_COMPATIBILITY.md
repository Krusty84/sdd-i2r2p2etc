# AGENT_COMPATIBILITY.md

The capability matrix of the supported agents and the confirmed facts about
their CLIs. All values are verified against official documentation, source
code, or locally installed CLIs (2026-12). Unconfirmed parameters are never
used by the adapters.

## Capability matrix

| Capability | Codex CLI | OpenCode | DeepSeek Harness | ZCode |
|---|---|---|---|---|
| headless | ✅ `codex exec` | ✅ `opencode run` | ✅ `dsh headless` | ✅ `-p` |
| structuredOutput | ✅ `--json` (JSONL) | ✅ `--format json` (JSONL) | ✅ `--json` (NDJSON) | ❌ no stable schema |
| streaming | ✅ live events | ✅ live events | ✅ live events | ❌ |
| sessionResume | ✅ `exec resume <id>` | ✅ `--session <id>` | ✅ `--session-id <id>` | ❌ |
| modelSelection | ✅ `-m` | ✅ `--model provider/model` | ❌ no CLI flag | ❌ no CLI flag |
| reasoningEffort | ✅ `-c model_reasoning_effort` | ❌ | ❌ | ❌ |
| toolRestrictions | ✅ `-s workspace-write` | ✅ `permissions` in opencode.json | ✅ `--permission-mode` | ✅ `--mode edit/build` |
| internetSearch | ❌ not controllable from the exec CLI | ✅ webfetch/websearch policies | ❌ | ❌ |
| attachments | ✅ `-i` | ✅ `--file` | ❌ | ✅ `--attach` |

`mock` is the test agent shipped with the kit; its capabilities are described
in [HOW_TO_ADD_A_NEW_AGENT.md](HOW_TO_ADD_A_NEW_AGENT.md).

## Confirmed details per agent

### Codex CLI (verified on 0.172.0; openai/codex sources, developers.openai.com/codex docs)

- Turn: `codex exec --json --skip-git-repo-check -C <workspace> -s workspace-write -c approval_policy="never" [-m M] [-c model_reasoning_effort="E"] -` (message on stdin).
- JSONL events: `thread.started` (`thread_id`), `turn.started`, `item.started|updated|completed` (`item.type`: `agent_message` holds the final text, `command_execution`, `reasoning`, `file_change`, …), `turn.completed` (`usage`), `turn.failed` (`error`), `error` (`message`).
- Resume: `codex exec resume <thread-id> -`; the id is the `thread_id` from `thread.started`.
- Exit codes: 0 — turn completed; 1 — turn failure / fatal error; 2 — argument error. Resume takes no `-s/-C`: the root and sandbox are recorded in the thread.
- Headless mode never asks for approvals: the CLI itself denies approval requests (`approval_policy=never` is the exec default).
- `--dangerously-bypass-approvals-and-sandbox`, `--approve-for-me`, and `danger-full-access` are never used by the adapter (Idea2Go security policy).

### OpenCode (verified on v2.0.32; sst/opencode sources)

- Turn: `opencode run --format json [--session <id>] [--model provider/model]`; the message goes through stdin (`run` reads non-TTY stdin and merges it with arguments).
- JSONL: every line carries `sessionID`; types are `step_start`, `text` (`part.text`), `tool_use`, `step_finish`, `error`. There is no final summary object.
- `--session <id>` continues a session; an unknown id silently creates a new session with that id — therefore the adapter's `resumeSession` first verifies the id through `opencode session list --format json`.
- Permissions: the `permissions` array in `opencode.json`; without `--auto`, every ask request is auto-denied and the run continues — which is exactly least privilege. `--auto` (and its hidden aliases) is never used by the adapter.
- The adapter writes an `opencode.json` into the isolated workspace: `edit` allowed, `shell` denied, webfetch/websearch follow the stage policy.
- Exit codes: 0 — success (including denied ask requests), 1 — error, 130 — SIGINT.

### DeepSeek Harness (github.com/deepseek-ai/deepseek-harness; `dsh`, DeepSeek's official open-source harness)

- Turn: `dsh headless --json --permission-mode workspace-write --approval-policy never [--session-id <id>] -` (message on stdin, cwd = workspace; resume requires the same cwd and preset).
- NDJSON: `session` (`sessionId`), `status` (`turn_start|step_start|step_end|turn_end`), `thinking`, `text`, `tool_call`, `tool_result`, and the final `final` (`sessionId`, `reason.kind`, `text`). Success = exit 0 AND `reason.kind === "completed"`.
- Headless strings are bounded by dsh itself (8 KB per string, 32 KB per event): long drafts travel through the workspace file, never through chat text.
- Model choice from the headless CLI is unavailable (profile/UI settings) → `modelSelection: false`; `getModelOptions()` returns `null`.
- Profiles and configuration live in `$DSH_HOME/profiles/<name>` (default `~/.dsh`). Idea2Go does not change dsh global settings.

### ZCode (Z.ai; verified locally: ZCode.app 0.18.4, the `zcode.cjs` CLI bundled with the app)

- Turn: `zcode.cjs -p <message> --mode edit --cwd <workspace> --json`.
- `-p` defaults to yolo mode — Idea2Go always passes `--mode` explicitly (`edit`; `yolo` is forbidden by the contract).
- `-p --json` output has no documented schema: `structuredOutput: false`; the adapter extracts text defensively (JSON/JSONL/raw-text fallback).
- The confirmed build has no native headless session resume (`--resume`/`-c` belong to interactive sessions) → `sessionResume: false`; the orchestrator restores context from Idea2Go data in every message.
- No model selection from the CLI → `modelSelection: false`.
- Detection: PATH → the bundled path `/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs`.
- There is no official public documentation of the headless CLI; everything above was verified locally through `--help` and binary behavior. Re-verify the adapter when the ZCode build changes.

## Behavior when a capability is missing

- No `sessionResume` → the orchestrator sends the instructions, the approved
  documents, the ID registry, and the prior dialogue in every message, and
  opens a new session for each turn.
- No `modelSelection` / `reasoningEffort` → the installer does not ask for
  these parameters; their absence is stated here and in the
  `idea2go agents detect` output.
- No `structuredOutput` → the adapter parses conservatively and reports a
  failure honestly; safety does not depend on it: the draft is read from the
  workspace, not from reply text.
- Agent unavailable (`detect()` = false) → `idea2go start` refuses with a
  clear error; `idea2go doctor` marks the line FAIL. A missing agent is
  never installed without user consent.

## Forbidden agent

Claude is not supported: no adapter, configuration, instructions, tests, or
dependencies are created; `adapters/claude` is absent from the kit, and the
registry rejects the id as unknown.
