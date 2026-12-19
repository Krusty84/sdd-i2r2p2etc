# ADR-0010: Restore a session through workspace files and let the agent manage the context window

**Status:** Accepted
**Date:** 2026-12-19
**Record Type:** Retrospective
**Evidence:** Git History

## Context

When an agent cannot resume its native session, the orchestrator opens a new session and restores the stage context. Commits fa6425c and 13f33dc added a context budget: adapter-declared context windows, token estimation, a dialogue window, and a rejection before the turn (`IDEA2GO-AGENT-007`).

## Decision

A restored session gets its context through workspace files, not through the request. The orchestrator writes the complete stored dialogue to `prior-dialogue.md` in the workspace. The request has the flag `context.restore`. A restored request also has `context.restoreFiles`: `AGENTS.md`, the approved upstream documents, the stage artifact when the workspace has a draft, and `prior-dialogue.md` when the stage has prior dialogue. The agent message carries a short instruction with this file list. The request has no field for dialogue. The agent manages its own context window. Idea2Go has no context budget and no token estimation. An overflow error from an agent propagates to the CLI unchanged.

## Rationale

The plan file of commit d4be469 gives two reasons. The budget mechanism makes the orchestrator depend on LLM specifications it cannot know reliably. It truncates restored dialogue.

## Alternatives

Embed a window of the prior dialogue in the request and size it from the context window that the adapter reports (commits fa6425c and 13f33dc). Rejected: see Rationale. Commit d4be469 removed `getContextWindow()`, `contextWindowTokens`, `estimateTokens()`, `dialogueWindow()`, `priorDialogue`, and `IDEA2GO-AGENT-007`.

## Consequences

Each restored turn writes `prior-dialogue.md` again. `docs/ARCHITECTURE.md` states that the stored history is never embedded in a request. A configuration with the obsolete key `agents.<id>.contextWindowTokens` stays valid. `readProjectConfig()` removes the key when it reads the configuration. This decision changes the statement of ADR-0001 that agents without session resume get a full context replay from Idea2Go data. ADR-0009 records the complete transcript.

## Implementation

Commit d4be469 removed the budget code. It added `context.restoreFiles` to `schemas/agent/request.schema.json` and the restore instruction to `renderAgentMessage()` in `orchestrator/context.mjs`. `tests/integration/context-restoration.test.mjs` checks a history of 1,000 messages and that the agent message contains no embedded history.

## Related Symbols

| Symbol | File | Type | Lines |
|---|---|---|---|
| `renderAgentMessage` | `orchestrator/context.mjs` | function | [orchestrator/context.mjs:125](../../orchestrator/context.mjs#L125) |
| `writeDialogueArchive` | `orchestrator/context.mjs` | function | [orchestrator/context.mjs:110](../../orchestrator/context.mjs#L110) |
| `DIALOGUE_ARCHIVE` | `orchestrator/context.mjs` | constant | [orchestrator/context.mjs:108](../../orchestrator/context.mjs#L108) |
| `readProjectConfig` | `core/storage/status-store.mjs` | function | [core/storage/status-store.mjs:150](../../core/storage/status-store.mjs#L150) |

## Implementation Commit

- https://github.com/Krusty84/sdd-i2r2p2etc/commit/d4be4693bc3c8d14f285fddd6bc5f3490762cda0
