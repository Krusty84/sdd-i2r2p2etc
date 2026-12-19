# ADR-0006: Secure workspace file loops handle short reads and writes

**Status:** Accepted
**Date:** 2026-12-19
**Record Type:** Agent-Session
**Evidence:** Agent Session

## Context

`core/storage/secure-fs.mjs` is the single path for orchestrator reads and writes of agent workspace files. In Bun 1.4.0, `read()` and `write()` from `node:fs/promises` return the byte count as a number. The read loop expected an object with `bytesRead`, got `undefined`, and stopped after one call with `total` as `NaN`. It decoded the full `Buffer.allocUnsafe()` buffer. The write loop passed a string with the file position as the third argument. After a short write, the next call repeated the full content. A count of `0` caused an infinite loop. The existing tests did not show these defects.

## Decision

Both loops accept a number or an object with `bytesRead` or `bytesWritten`. `secureReadFile()` reads until the buffer is full or `read()` returns `0`. It decodes only the bytes it read. `secureWriteFile()` converts the content to a UTF-8 `Buffer` before the loop. Each call writes only the remaining bytes at an explicit file position. If `write()` returns `0`, the function throws `violation()` before `rename`. The sequence `fsync`, `rename`, `fsync` does not change.

## Rationale

Bun returns a number. The Node.js contract is an object. `violation()` is also the error for the two other failed steps of `secureWriteFile()`: temporary file creation and publish.

## Alternatives

- Accept only a number. Rejected: the code breaks if Bun adopts the Node.js object.
- Throw a plain `Error` for `0` written bytes. Rejected: the chat loop in `cli/idea2go.mjs` prints a plain `Error` without a code.

## Consequences

A short read no longer adds uninitialized bytes. A short write no longer repeats content. If the file ends early, `secureReadFile()` returns only the bytes it read. A write that reports `0` bytes fails, and the target keeps its previous content. The temporary file stays. The next write removes it.

## Implementation

`tests/unit/secure-fs.test.mjs` has six new tests. They throttle `read()` and `write()` in a child process through `mock.module`. Before the fix, five tests failed: reads returned a prefix and uninitialized bytes, the file held `abcabcabcabc`, and the `0`-byte write did not stop. After the fix, `bun run test` passed 450 tests with 0 failures.

## Related Symbols

| Symbol | File | Type | Lines |
|---|---|---|---|
| `secureReadFile` | `core/storage/secure-fs.mjs` | function | [core/storage/secure-fs.mjs:183](../../core/storage/secure-fs.mjs#L183) |
| `secureWriteFile` | `core/storage/secure-fs.mjs` | function | [core/storage/secure-fs.mjs:231](../../core/storage/secure-fs.mjs#L231) |
| `violation` | `core/storage/secure-fs.mjs` | function | [core/storage/secure-fs.mjs:40](../../core/storage/secure-fs.mjs#L40) |
| `throttled` | `tests/unit/secure-fs.test.mjs` | function | [tests/unit/secure-fs.test.mjs:246](../../tests/unit/secure-fs.test.mjs#L246) |

## Implementation Commit

- https://github.com/Krusty84/sdd-i2r2p2etc/commit/01abfa377f55f5b220de26c12c9c841fbdb441e8
