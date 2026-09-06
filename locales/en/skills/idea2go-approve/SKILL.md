---
name: idea2go-approve
description: Explicitly approve the current Idea2Go stage after reviewing its draft artifact. Applies to any Idea2Go stage and must be invoked explicitly.
---

# Approve the current Idea2Go stage

This invocation expresses the user's explicit decision to approve the artifact for the current stage.

The Idea2Go `UserPromptSubmit` hook must intercept `$idea2go-approve`, validate the current draft, persist its identifiers and traceability, freeze it, and unlock the next stage. Do not edit the artifact, `.agents/STATUS.json`, `.agents/TRACE.json`, or any project file.

If these instructions reach the model, the control hook did not execute the decision. Tell the user that approval was not applied, ask them to verify project trust and Idea2Go hook trust with `/hooks`, and invoke `$idea2go-approve` again. Never infer approval from conversation.
