# ADR-0009: The dialogue history is never truncated and is durable at each turn

**Status:** Accepted
**Date:** 2026-12-19
**Record Type:** Retrospective
**Evidence:** Git History

## Context

Before commit 3fdd7d0, `recordTurn()` removed the oldest transcript entries above `MAX_TRANSCRIPT_ENTRIES = 40`. The orchestrator did not save the session state between the user input and the agent reply.

## Decision

The transcript of a run has no size limit. `recordTurn()` never truncates it. A user message that repeats the previous unanswered user message replaces that entry. The orchestrator saves the session state two times in each turn: after it records the user input and before the agent request, and immediately after it records the reply. `saveSessions()` removes a stale temporary file, writes a 0600 temporary file, fsyncs it, renames it over `.agents/sessions.json`, and fsyncs the directory.

## Rationale

The code comments give the reasons. The input is durable before the agent runs, so a termination during the agent request never loses it. A retry of one input must not duplicate the history. A crash between the temporary write and the rename leaves a stale file that would fail each later save. The reason for no size limit: Not recorded.

## Alternatives

Not recorded.

## Consequences

`.agents/sessions.json` grows with the dialogue. The orchestrator has no compaction. ADR-0010 uses the complete transcript to restore a session. A retry keeps one entry with the time of the retry.

## Implementation

Commit 3fdd7d0 removed `MAX_TRANSCRIPT_ENTRIES` and changed `recordTurn()` in `orchestrator/sessions.mjs`. It added the two `saveSessions()` calls to `Orchestrator.turn()`. `tests/unit/sessions.test.mjs` checks an interview of more than 100 messages, the replaced retry, and the stale temporary file. `tests/integration/history-persistence.test.mjs` checks that a termination during the agent request does not lose the user input. Commit ea01170 moved each `saveSessions()` call into the locked `updateSessions()` (ADR-0008).

## Related Symbols

| Symbol | File | Type | Lines |
|---|---|---|---|
| `recordTurn` | `orchestrator/sessions.mjs` | function | [orchestrator/sessions.mjs:174](../../orchestrator/sessions.mjs#L174) |
| `saveSessions` | `orchestrator/sessions.mjs` | function | [orchestrator/sessions.mjs:118](../../orchestrator/sessions.mjs#L118) |

## Implementation Commit

- https://github.com/Krusty84/sdd-i2r2p2etc/commit/3fdd7d04243a9b4c06f6e323ea01b56bf6d323fd
