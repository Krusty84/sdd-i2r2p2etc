# ADR-0003: Forbid full-access agent modes and deny control commands in bypass mode

**Status:** Accepted
**Date:** 2026-12-16
**Record Type:** Retrospective
**Evidence:** Git History

## Context

Idea2Go starts an agent CLI in headless mode. The ZCode option `-p` has the default mode `yolo`. Only the user starts a control decision (`approve`, `reject`, `reopen`). The documentation states that Idea2Go never weakens security automatically.

## Decision

Idea2Go does not start an agent in a full-access mode. Each adapter sets the restrictive mode of its agent CLI itself. The Codex adapter rejects a `sandbox` value that matches `full-access`, `yolo`, `bypass`, or `danger` (`IDEA2GO-SECURITY-001`). The ZCode adapter accepts only the modes `edit` and `build`. `executeControlCommand` refuses `permissionMode: "bypassPermissions"` (`IDEA2GO-SECURITY-001`) before it gets the project lock. Thus this mode cannot recover a transaction.

## Rationale

`docs/SECURITY_MODEL.md` names the least-privilege principle. The ZCode adapter comment gives one reason: `-p` defaults to `yolo`, thus Idea2Go sets the mode at each start. The reason to deny control commands in bypass mode: Not recorded.

## Alternatives

Not recorded.

## Consequences

In bypass mode, `executeControlCommand` does not recover a pending transaction. The documentation confirms no filesystem isolation for ZCode; `--mode edit` is its only set restriction. Idea2Go does not promise filesystem isolation for an agent without its own sandbox.

## Implementation

`assertNoFullAccess` is in `adapters/cli-shared.mjs`; the Codex adapter calls it in `validateConfig()` and `startSession()`. `ALLOWED_MODES` in the ZCode adapter is `edit` and `build`; a different value gives `IDEA2GO-AGENT-004`, not `IDEA2GO-SECURITY-001`. The Codex adapter sets `--sandbox workspace-write` and `approval_policy="never"`. The OpenCode adapter does not pass `--auto`. The DeepSeek Harness adapter sets `--permission-mode workspace-write`. Tests are in `tests/contract/adapter-contract.test.mjs`, `tests/unit/controller.test.mjs`, and `tests/unit/transaction.test.mjs`. Commit 0c7bb9e added the bypass check for the Codex hook. Commit bb21ba4 added the adapter check and `docs/SECURITY_MODEL.md`.

## Related Symbols

| Symbol | File | Type | Lines |
|---|---|---|---|
| `assertNoFullAccess` | `adapters/cli-shared.mjs` | function | [adapters/cli-shared.mjs:55](../../adapters/cli-shared.mjs#L55) |
| `CodexAdapter.validateConfig` | `adapters/codex/adapter.mjs` | method | [adapters/codex/adapter.mjs:79](../../adapters/codex/adapter.mjs#L79) |
| `ZCodeAdapter.validateConfig` | `adapters/zcode/adapter.mjs` | method | [adapters/zcode/adapter.mjs:82](../../adapters/zcode/adapter.mjs#L82) |
| `ALLOWED_MODES` | `adapters/zcode/adapter.mjs` | constant | [adapters/zcode/adapter.mjs:18](../../adapters/zcode/adapter.mjs#L18) |
| `executeControlCommand` | `core/workflow/controller.mjs` | function | [core/workflow/controller.mjs:52](../../core/workflow/controller.mjs#L52) |

## Implementation Commit

- https://github.com/Krusty84/sdd-i2r2p2etc/commit/0c7bb9eb29c4c44ac790a29842890a411c71dd48
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/bb21ba4c6a8320d17dbac35a3ad901db36d9d941
