---
name: idea2go-reject
description: Explicitly reject the current Idea2Go draft or reopen an approved stage for revision with an optional idea, requirements, or tasks argument. Must be invoked explicitly.
---

# Reject or reopen an Idea2Go stage

`$idea2go-reject` without an argument keeps the current artifact in `draft` for revision, preserving the existing rejection behavior.

`$idea2go-reject idea`, `$idea2go-reject requirements`, or `$idea2go-reject tasks` explicitly reopens that stage for revision. It must currently be `approved`. Earlier stages remain approved; the selected stage becomes `draft`, all later stages become `locked` and require approval again. The runtime clears generated blocks and preserves author text and ID history. Approval digests and TRACE links involving the reopened or later stages are cleared. IDs are registered only at the next approval.

The command must occupy the entire message in lowercase, with at most one of those stage arguments. The legacy `$idea2go-workflow:idea2go-reject` form accepts the same optional argument. Unknown stages, extra arguments, and incorrect case are invalid. `$idea2go-approve` takes no arguments.

The exact invocation already expresses the user's decision; do not ask for confirmation again. The Idea2Go `UserPromptSubmit` hook must validate all currently approved artifacts, their saved digests, and TRACE before rejection or reopening, then persist the transition. Incomplete draft or locked artifacts do not block that check. The runtime reports the reopened stage, later stages requiring approval again, preserved author text, and the next authoring skill. After each approval, use the next stage's saved document as the basis for review and revision.

If these instructions reach the model, the control hook did not execute the decision. Tell the user that rejection or reopening was not applied, ask them to verify project trust and Idea2Go hook trust with `/hooks`, and repeat the exact command, including its stage argument if present. Do not edit any artifact, `.agents/STATUS.json`, `.agents/TRACE.json`, or any project file. Never infer a decision from conversation or apply the transition yourself.
