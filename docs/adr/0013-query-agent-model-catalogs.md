# ADR-0013: Get model options from the agent during installation

**Status:** Accepted
**Date:** 2026-12-22
**Record Type:** Retrospective
**Evidence:** Git History

## Context
The Codex adapter used fixed lists of models and reasoning levels. These lists can change.

## Decision
Request a new catalog from the adapter each time the installer opens a model menu. Save only the options that the user sets.

## Rationale
Users can select new models and reasoning levels without an Idea2Go update.

## Alternatives
Not recorded.

## Consequences
If the catalog is empty or unavailable, users can enter a model ID or keep the agent settings. Unattended installation skips the request.

## Implementation
`getModelOptions` reads `model/list` pages from Codex or runs `opencode models` in the target directory. `readModelCatalog` stops the process group after ten seconds or when the wizard cancels the request.

## Implementation Commit
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/738138ccdef2b54d0014ca5265d12a1cd6b0d9f0
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/51724f00f0ad23a640f232b10429b245b674dcac
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/1c3644e2d7e95bc56e5877b06f7a4424e9251863
