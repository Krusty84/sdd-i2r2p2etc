# ADR-0011: Qwen Code runs only inside a verified filesystem sandbox

**Status:** Accepted
**Date:** 2026-12-19
**Record Type:** Retrospective
**Evidence:** Git History

## Context

Commit f6b32a6 added the Qwen Code adapter under the contract of ADR-0001. The adapter starts the CLI with `--approval-mode auto-edit`. `adapters/qwen-code/README.md` states that `auto-edit` approves a write to any path of the OS user. The permission mode alone does not confine writes.

## Decision

The Qwen Code adapter starts a turn only inside a filesystem sandbox. On macOS the adapter sets `--sandbox sandbox-exec`. On Linux the adapter accepts only the tool execution sandbox from the user or system settings. Before each turn it runs `qwen sandbox --verify`. The turn starts only when the CLI reports `Filesystem: workspace-write` and `PASS host-writable outside file denied`. All other results give `IDEA2GO-SECURITY-001`. The first output line (`system/init`) reports the effective permission mode, the registered tools, and the MCP servers. A turn that disagrees with the adapter policy stops before the model runs. `launcher.mjs` starts the CLI as the leader of a new process group and sends a stop signal to the whole group.

## Rationale

`adapters/qwen-code/README.md` states that the sandbox is mandatory, because `auto-edit` approves a write to any path of the OS user. The adapter comment states that Qwen Code starts again inside the sandbox. A signal to the CLI process alone leaves the sandboxed agent running. `docs/SECURITY_MODEL.md` states that the least-privilege policy of ADR-0003 needs three more controls for Qwen Code: the tool list, the environment pins, and the removal of workspace configuration.

## Alternatives

Not recorded.

## Consequences

Qwen Code starts no turn without a sandbox. Internet search is not available, because the mandatory `--safe-mode` removes the `web_search` tool. Reads are not confined. No model turn ran on Linux in the tests of version 0.30.3.

## Implementation

Commit f6b32a6 added `adapters/qwen-code/`, the fake CLI `tests/fixtures/fake-qwen.mjs`, and the tests `tests/contract/qwen-code-adapter.test.mjs` and `tests/integration/qwen-code-agent.test.mjs`. Commit 7a2b77e added the Qwen Code rules to `docs/SECURITY_MODEL.md`, `docs/AGENT_COMPATIBILITY.md`, and `docs/ARCHITECTURE.md`. The fake CLI cannot show the filesystem sandbox. The tests show that the adapter demands the sandbox and stops a turn without it. Commit 6084730 added the rule that a missing or non-boolean `is_error` is a malformed result (`IDEA2GO-AGENT-003`), never a success.

## Related Symbols

| Symbol | File | Type | Lines |
|---|---|---|---|
| `QwenCodeAdapter` | `adapters/qwen-code/adapter.mjs` | class | [adapters/qwen-code/adapter.mjs:207](../../adapters/qwen-code/adapter.mjs#L207) |
| `postureFailure` | `adapters/qwen-code/adapter.mjs` | function | [adapters/qwen-code/adapter.mjs:138](../../adapters/qwen-code/adapter.mjs#L138) |
| `killGroup` | `adapters/qwen-code/launcher.mjs` | constant | [adapters/qwen-code/launcher.mjs:20](../../adapters/qwen-code/launcher.mjs#L20) |

## Implementation Commit

- https://github.com/Krusty84/sdd-i2r2p2etc/commit/f6b32a6315dae521c250285db611b45c373bb0ce
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/7a2b77ef169f06b0b68a78c66eefb9f5b3306866
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/608473010e1266853f1ab104bd8b49bdfd13e0b8
