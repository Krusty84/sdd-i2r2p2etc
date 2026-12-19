# ADR-0007: The orchestrator applies the workspace boundary to its own file access

**Status:** Accepted
**Date:** 2026-12-19
**Record Type:** Retrospective
**Evidence:** Git History

## Context

Each stage has a working directory, `.agents/runs/<runId>/workspace`. The agent process runs in it concurrently and can plant symbolic links, hard links, and special files at any time. Before commit ea01170, the orchestrator read workspace files with `readFile` and wrote them with `mkdir` and `writeFile`. `docs/SECURITY_MODEL.md` said: Idea2Go does not claim guaranteed write control.

## Decision

All orchestrator reads of and writes into a workspace go through `core/storage/secure-fs.mjs`. The mechanism verifies that the target path stays inside the working directory. It opens each parent directory with `openat(O_NOFOLLOW)` and keeps the descriptor. It reads only regular files without hard links. A write creates a fresh 0600 temporary file, fsyncs it, and renames it into place. The mechanism refuses special files. A violation aborts the turn with `IDEA2GO-SECURITY-002`. The boundary constrains only the orchestrator's own file access. Idea2Go does not claim confinement of the agent process.

## Rationale

The module header gives the reasons. To resolve a path after its validation opens a TOCTOU window. A substitution in that window can redirect the access. A held descriptor pins the verified location. A rename never writes through a symbolic link or into another inode. A special file can block or redirect the orchestrator input and output. A hard link shares its inode with names outside the working directory.

## Alternatives

Resolve a path after its validation. Rejected: the TOCTOU window lets a substitution redirect the access.

## Consequences

A symbolic link in the target path or in a parent directory, a hard link, or a special file aborts the turn. Nothing outside the working directory changes. The mechanism needs the Bun FFI bindings for `openat`, `mkdirat`, `renameat`, and `unlinkat` on macOS or Linux. This changes the statement of ADR-0001 for the orchestrator: it enforces the boundary for its own file access.

## Implementation

Commit ea01170 added `core/storage/secure-fs.mjs` with `secureReadFile()` and `secureWriteFile()`. `writeWorkspaceFile()` and `readWorkspaceDraft()` in `orchestrator/context.mjs` use them. `tests/unit/secure-fs.test.mjs` checks each refusal and attacks the mechanism with a concurrent substitution loop. `tests/integration/workspace-isolation.test.mjs` checks that a planted substitute aborts the next turn. ADR-0006 records the byte-count handling of the two loops.

## Related Symbols

| Symbol | File | Type | Lines |
|---|---|---|---|
| `secureReadFile` | `core/storage/secure-fs.mjs` | function | [core/storage/secure-fs.mjs:183](../../core/storage/secure-fs.mjs#L183) |
| `secureWriteFile` | `core/storage/secure-fs.mjs` | function | [core/storage/secure-fs.mjs:231](../../core/storage/secure-fs.mjs#L231) |
| `writeWorkspaceFile` | `orchestrator/context.mjs` | function | [orchestrator/context.mjs:41](../../orchestrator/context.mjs#L41) |
| `readWorkspaceDraft` | `orchestrator/context.mjs` | function | [orchestrator/context.mjs:94](../../orchestrator/context.mjs#L94) |

## Implementation Commit

- https://github.com/Krusty84/sdd-i2r2p2etc/commit/ea01170e9c8c3a0b860b9499a46100678f144323
