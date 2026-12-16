# ADR-0005: Remove schema version fields from all state and kit files

**Status:** Accepted
**Date:** 2026-12-16
**Record Type:** Retrospective
**Evidence:** Git History

## Context

Before commit 22944e4, `STATUS.json`, `TRACE.json`, `workflow.json`, the project configuration, and the distribution manifest had a `schemaVersion` field. The transaction journal had a `version` field. Commit 65de8ee set the state format to version 2. The code rejected version 1 with a migration error.

## Decision

Remove all version fields. STATUS, TRACE, the workflow, and the project configuration have no `schemaVersion` field. The transaction journal has no `version` field; it has exactly four keys: `id`, `revision`, `nextRevision`, `files`. `validateDistributionManifest` accepts an object that contains only a `files` array. The code has no migration check for version 1.

## Rationale

The commit message gives one reason: to make installation and validation simple. More reasons: Not recorded.

## Alternatives

Not recorded.

## Consequences

The installer does not detect version 1 state. Installation is create-only (ADR-0004), thus the installer does not update an old project in place. Risks: Not recorded.

## Implementation

Commit 22944e4 removed the field from the schemas, the default state files, `workflow.json`, the stores, the controller, the installer, `update-manifest.mjs`, the Idea2Go-Workspace extension, the tests, and the documentation. The same commit removed the migration errors for version 1 and for documents without version 2 markers. Commit bb21ba4 moved `validateDistributionManifest` to `distribution.mjs`. Apart from this ADR, no tracked file contains `schemaVersion`.

## Related Symbols

| Symbol | File | Type | Lines |
|---|---|---|---|
| `validateDistributionManifest` | `distribution.mjs` | function | [distribution.mjs:38](../../distribution.mjs#L38) |
| `decodeJournal` | `core/storage/transaction.mjs` | function | [core/storage/transaction.mjs:78](../../core/storage/transaction.mjs#L78) |
| `readStatus` | `core/storage/status-store.mjs` | function | [core/storage/status-store.mjs:135](../../core/storage/status-store.mjs#L135) |

## Implementation Commit

- https://github.com/Krusty84/sdd-i2r2p2etc/commit/22944e40989c8b4460e6374ebdf3c3b69b59525c
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/bb21ba4c6a8320d17dbac35a3ad901db36d9d941
