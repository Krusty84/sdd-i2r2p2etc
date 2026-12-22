# ADR-0017: Keep the traceability report separate from the specification

**Status:** Accepted
**Date:** 2026-12-22
**Record Type:** Retrospective
**Evidence:** Git History

## Context
The same specification can have different results after changes to code or tests.

## Decision
For each valid invocation of `validate.mjs`, replace `traceability.html` with the current results. Include validation errors. Exclude the report from `MANIFEST.json`.

## Rationale
Recipients can read the report offline. Each check can update the report without changing the seven original files.

## Alternatives
Not recorded.

## Consequences
The package directory must permit writes. A specification check without an implementation scan removes previous source links. If a write fails, the validator warns that the previous report is stale.

## Implementation
`writeReport` writes a temporary file and renames it. The report groups source locations by file path. It rounds down the percentage of tasks with both links to one decimal place.

## Implementation Commit
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/bd9357b3043b26c1fb1b3184ab50de574d79d3fa
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/196c6ecb900d3a95e5813ec2a0f3e117be274b13
