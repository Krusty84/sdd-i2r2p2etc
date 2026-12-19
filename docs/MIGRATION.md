# MIGRATION.md

The guide for moving from the former Codex hook-based Idea2Go integration to
the agent-independent architecture with an external orchestrator.

## What changed

| Former architecture | New architecture |
|---|---|
| The agent is Codex CLI in an interactive chat | Any supported agent through CLI adapters: codex, opencode, deepseek-harness, qwen-code, zcode (+ mock for tests) |
| Commands `$idea2go-approve` / `$idea2go-reject` in the Codex chat | Commands `./idea2go approve` / `./idea2go reject` in the terminal |
| Codex hooks `UserPromptSubmit` and `PreToolUse` (`.codex/hooks.json`) | An external orchestrator: the isolated agent workspace and a single validated draft-write path |
| Skills `.agents/skills/idea2go-*` | Stage instructions `.agents/idea2go/instructions/*` delivered by the orchestrator to any agent |
| No launcher; work started with a new Codex session | The `./idea2go` launcher (`init`, `start`, `status`, `validate`, `approve`, `reject`, `agents`, `doctor`) |
| Model and reasoning were set in the project's `.codex/config.toml` | Agent parameters in `.agents/config.json` (no secrets) |

## Data compatibility

Existing projects keep working without data migration:

- `docs/{IDEA,REQUIREMENTS,TASKS}.md` — unchanged;
- `.agents/STATUS.json`, `.agents/TRACE.json`, `TRANSACTION.json`, the ID
  registries, approval digests, revisions — the format is unchanged;
- `.agents/config.json` — the former required keys `locale` and `webSearch`
  stay; the new `activeAgent` and `agents` are optional; the obsolete
  `agents.<id>.contextWindowTokens` key is removed when the configuration is
  read, so an older file keeps working unchanged;
- `Idea2Go-Validator` — works as before.

A new installation creates no `.codex/` and no `.agents/skills/`; in an
already installed project these can be removed by hand — the orchestrator
never reads them.

## Moving an existing project

1. Install the updated kit into a project that has no Idea2Go installation
   yet (the installer is create-only), or keep working in the existing
   project of the old installation: the data does not conflict, but the new
   CLI expects the installed layout
   `.agents/idea2go/{cli,core,orchestrator,adapters}`.
2. Choose an agent: `./idea2go agents detect` shows what is installed;
   `./idea2go agents use codex` (or opencode / deepseek-harness / qwen-code /
   zcode)
   records the choice in `.agents/config.json`.
3. Check the environment: `./idea2go doctor`.
4. Work the loop:
   1. `./idea2go start` — the interview and the draft of the current stage;
      the draft enters the project only after Idea2Go validation;
   2. review the document;
   3. `./idea2go approve` or `./idea2go reject`;
   4. to reopen — `./idea2go reject idea|requirements|tasks`.
5. Switch the agent at any moment: `./idea2go agents use <id>`. Documents,
   state, revisions, traceability, ID history, and prior approvals stay; the
   orchestrator opens a new native session and restores the context from
   Idea2Go data.

## Starting a new project

```sh
./install.sh --agent codex      # or opencode | deepseek-harness | qwen-code | zcode
cd <project>
./idea2go doctor
./idea2go start
```

Without arguments, `install.sh` asks for the language, the agent, the
parameters the agent supports, and the Internet-search policy.

## What is removed and what replaces it

| Removed | Replacement |
|---|---|
| `.codex/hooks.json`, Codex hook trust | Not needed: the orchestrator does not depend on hooks |
| The project's `.codex/config.toml` (written by the old installer) | Not installed; parameters live in `.agents/config.json` |
| `.agents/skills/idea2go-*` | `.agents/idea2go/instructions/*` |
| `$idea2go-*` chat commands | `./idea2go *` terminal commands |
| A `.agents/TRANSACTION.json` left after a crash | The same recovery mechanism; the next control command finishes the transaction |

## Migration constraints

- Installation is create-only: on a path conflict the installer refuses
  without changes; use a fresh directory or remove the old installation by
  hand after saving the documents.
- The role of the Idea2Go-Workspace VSCode extension was outside this
  refactoring; it reads the same STATUS/TRACE/documents but still sends
  decisions into the Codex chat the old way.
- Claude is not supported (see [AGENT_COMPATIBILITY.md](AGENT_COMPATIBILITY.md)).
