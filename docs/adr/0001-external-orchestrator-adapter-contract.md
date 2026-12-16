# ADR-0001: Drive AI agents through an external orchestrator and an adapter contract

**Status:** Accepted
**Date:** 2026-12-16
**Record Type:** Agent-Session
**Evidence:** Agent Session

## Context

Idea2Go used Codex CLI project hooks (`UserPromptSubmit`, `PreToolUse`) and agent skills. Workflow decisions ran inside the Codex chat. New requirements add OpenCode, DeepSeek Harness, and ZCode, ask for new agents without business-logic changes, and forbid Claude support. Hook interfaces differ per agent, so a hook-based design is not portable.

## Decision

Idea2Go drives agents with a local external orchestrator. Per stage, the orchestrator prepares an isolated workspace, sends one rendered message per turn, and saves a validated draft into the project. Each agent ships one adapter directory: a manifest and `adapter.mjs`. A trusted registry loads adapters from the installed kit only. Adapters start the agent CLI headless through `Bun.spawn` and return results checked against JSON schemas. Workflow state changes only through the user commands `idea2go approve` and `idea2go reject`. A draft is detected from workspace file bytes; agent text is never a command.

## Rationale

The engine (state machine, validation, traceability, transactions) had no Codex dependency. Only the integration layer needed a replacement. The contract keeps each agent-specific CLI fact inside one adapter. Verified capabilities of each CLI (JSONL events, session resume, permission modes) made the `Bun.spawn` transport sufficient. Hooks, MCP, and ACP were not necessary.

## Alternatives

Keep per-agent hooks. Rejected: hook APIs differ between agents. Interpret agent replies as commands. Rejected: unsafe; file bytes prove a draft, text does not.

## Consequences

Isolation is limited to what each agent's own permission mechanism gives; Idea2Go does not claim guaranteed filesystem control. Agents without session resume get a full context replay from Idea2Go data. The ZCode headless output has no stable schema; its adapter reports `structuredOutput: false`. The `$idea2go-*` chat syntax and the installed `.codex/` files are removed.

## Implementation

`core/` holds the agent-independent engine. `orchestrator/` owns sessions, stage context, the `Bun.spawn` transport, and the only draft-save path. `adapters/{codex,opencode,deepseek-harness,zcode,mock}` implement the contract. `cli/` provides `init`, `start`, `status`, `validate`, `approve`, `reject`, `agents`, and `doctor`. The installer writes the `idea2go` launcher and no agent files. 386 tests pass without paid APIs.

## Related Symbols

| Symbol | File | Type | Lines |
|---|---|---|---|
| `Orchestrator` | `orchestrator/orchestrator.mjs` | class | [orchestrator/orchestrator.mjs:45](../../orchestrator/orchestrator.mjs#L45) |
| `AgentAdapter` | `adapters/contract.mjs` | class | [adapters/contract.mjs:91](../../adapters/contract.mjs#L91) |
| `createRegistry` | `adapters/registry.mjs` | function | [adapters/registry.mjs:30](../../adapters/registry.mjs#L30) |
| `spawnProcess` | `orchestrator/transport/process.mjs` | function | [orchestrator/transport/process.mjs:61](../../orchestrator/transport/process.mjs#L61) |

## Implementation Commit

- https://github.com/Krusty84/sdd-i2r2p2etc/commit/bb21ba4c6a8320d17dbac35a3ad901db36d9d941
