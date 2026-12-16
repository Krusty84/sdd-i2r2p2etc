# ADR-0002: Commit each decision through a checksummed journal with idempotent recovery

**Status:** Accepted
**Date:** 2026-12-16
**Record Type:** Retrospective
**Evidence:** Git History

## Context

One decision (`approve`, `reject`, `reopen`) rewrites a Markdown document, `TRACE.json`, and `STATUS.json`. STATUS and TRACE must keep the same revision. An interruption between these writes can break this rule. Before commit 65de8ee, Idea2Go had no transaction manager.

## Decision

`commitDecision` writes all files of one decision as one transaction. It takes an exclusive `flock` on the `.agents` directory. It publishes `.agents/TRANSACTION.json` first. For each file, the journal holds the original bytes, the SHA-256 before, and the SHA-256 after, with both revisions and a checksum. The writer then replaces each file through a synced temporary file and a rename: documents, TRACE, STATUS last. The new STATUS is the commit point. `recoverTransaction` runs under the same lock before each control command. It compares each file with the journal. If STATUS has its old content, the recovery restores the changed originals. If STATUS has its new content, the recovery verifies the committed files. The command that started the recovery is not executed. Unknown bytes or a damaged journal stop the recovery; the journal stays.

## Rationale

Commit 65de8ee gives two reasons: project changes must be atomic, and an interrupted transaction must keep data integrity. More reasons: Not recorded.

## Alternatives

Not recorded.

## Consequences

A pending transaction blocks the readers: `readProject` and the draft save path refuse while a journal is pending. The lock coordinates Idea2Go processes only; an external editor can still change files. Independent readers can see intermediate files. The transaction needs Bun 1.4+, macOS or Linux, and system `flock`. A damaged journal needs a manual analysis.

## Implementation

`core/storage/transaction.mjs` holds `withProjectLock`, `commitDecision`, and `recoverTransaction`. `executeControlCommand` calls the recovery first and adds TRACE and STATUS last to the changes. Commit 22944e4 removed the `version` field of the journal; the journal has exactly four keys. Commit bb21ba4 moved the module from `common/plugin/runtime/` to `core/storage/`. `tests/unit/transaction.test.mjs` stops the process with SIGKILL before and after each rename.

## Related Symbols

| Symbol | File | Type | Lines |
|---|---|---|---|
| `withProjectLock` | `core/storage/transaction.mjs` | function | [core/storage/transaction.mjs:23](../../core/storage/transaction.mjs#L23) |
| `decodeJournal` | `core/storage/transaction.mjs` | function | [core/storage/transaction.mjs:78](../../core/storage/transaction.mjs#L78) |
| `recoverTransaction` | `core/storage/transaction.mjs` | function | [core/storage/transaction.mjs:119](../../core/storage/transaction.mjs#L119) |
| `commitDecision` | `core/storage/transaction.mjs` | function | [core/storage/transaction.mjs:150](../../core/storage/transaction.mjs#L150) |
| `JOURNAL` | `core/storage/project-root.mjs` | constant | [core/storage/project-root.mjs:14](../../core/storage/project-root.mjs#L14) |
| `pendingTransaction` | `core/storage/project-root.mjs` | function | [core/storage/project-root.mjs:38](../../core/storage/project-root.mjs#L38) |
| `executeControlCommand` | `core/workflow/controller.mjs` | function | [core/workflow/controller.mjs:52](../../core/workflow/controller.mjs#L52) |

## Implementation Commit

- https://github.com/Krusty84/sdd-i2r2p2etc/commit/65de8eeed6b996d3db98e97bc84e90ba72ac8d1e
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/22944e40989c8b4460e6374ebdf3c3b69b59525c
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/bb21ba4c6a8320d17dbac35a3ad901db36d9d941
