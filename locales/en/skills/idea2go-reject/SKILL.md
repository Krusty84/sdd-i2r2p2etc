---
name: idea2go-reject
description: Explicitly reject the current Idea2Go stage after reviewing its draft artifact. Applies to any Idea2Go stage and must be invoked explicitly.
---

# Reject the current Idea2Go stage

This invocation expresses the user's explicit decision to reject the artifact for the current stage and keep it in `draft` for revision.

The Idea2Go `UserPromptSubmit` hook must intercept `$idea2go-reject` and persist the decision for the current stage. Do not edit the artifact, `.agents/STATUS.json`, `.agents/TRACE.json`, or any project file.

If these instructions reach the model, the control hook did not execute the decision. Tell the user that rejection was not applied, ask them to verify project trust and Idea2Go hook trust with `/hooks`, and invoke `$idea2go-reject` again. Never infer rejection from conversation.
