# ADR-0008: One directory flock mechanism with a project lock and a run turn lock

**Status:** Accepted
**Date:** 2026-12-19
**Record Type:** Retrospective
**Evidence:** Git History

## Context

ADR-0002 records the project lock for one decision. Sessions add more writers: `.agents/sessions.json` and the turns of one stage that use one workspace. Before commit ea01170, a turn read the session state once. Each `saveSessions()` call wrote that snapshot back.

## Decision

All interprocess locks are one mechanism: a non-blocking `flock` on a directory descriptor, `withDirectoryLock()`. A busy directory throws `LockConflictError`. The kernel releases the lock when the descriptor closes, when the process exits, and when the process dies. The project lock on `.agents` is held for one short state operation: a STATUS read, one session read-modify-write, a decision commit, a draft save. The run turn lock on `.agents/runs/<runId>` is held for the whole turn, including the agent request. Session state changes only through `updateSessions()`: read, modify, and write inside one exclusive project lock. A mutator always sees the state that the last writer committed.

## Rationale

The comments in `orchestrator/sessions.mjs` give the reasons. Concurrent processes serialize instead of overwriting each other. A stale snapshot can never be written back. Concurrent turns of the same stage contend on the run turn lock instead of interleaving workspace writes and history updates of the same run. The kernel releases the lock when the owning process dies, so a crash never blocks the next turn.

## Alternatives

Not recorded.

## Consequences

A second turn of the same stage stops with `IDEA2GO-STATE-005` and names the busy workspace. Brief contention on the project lock is retried up to 40 times with a delay of 10 to 24 ms. A persistent conflict reports `IDEA2GO-STATE-004`. `updateSessions()` must not run while the process holds the project lock. `flock` is per descriptor, so the nested call always conflicts.

## Implementation

Commit ea01170 added `withDirectoryLock()` and `LockConflictError` to `core/storage/transaction.mjs`. `withProjectLock()` now calls `withDirectoryLock()`. The commit added `updateSessions()` and `withRunTurnLock()` to `orchestrator/sessions.mjs`. `Orchestrator.turn()` reserves the run under the project lock and runs the turn inside `withRunTurnLock()`. `tests/integration/concurrent-sessions.test.mjs` starts independent processes from `tests/fixtures/sessions-worker.mjs`: locked updates, an update from an old snapshot, and a killed lock owner.

## Related Symbols

| Symbol | File | Type | Lines |
|---|---|---|---|
| `withDirectoryLock` | `core/storage/transaction.mjs` | function | [core/storage/transaction.mjs:42](../../core/storage/transaction.mjs#L42) |
| `LockConflictError` | `core/storage/transaction.mjs` | class | [core/storage/transaction.mjs:34](../../core/storage/transaction.mjs#L34) |
| `updateSessions` | `orchestrator/sessions.mjs` | function | [orchestrator/sessions.mjs:81](../../orchestrator/sessions.mjs#L81) |
| `withRunTurnLock` | `orchestrator/sessions.mjs` | function | [orchestrator/sessions.mjs:108](../../orchestrator/sessions.mjs#L108) |

## Implementation Commit

- https://github.com/Krusty84/sdd-i2r2p2etc/commit/ea01170e9c8c3a0b860b9499a46100678f144323
