---
"@odradekk/pi-square": patch
---

Fix subagent result reporting and history handling (#413). Pi now records rejected tool calls and failed waits as errors without losing successful siblings' answers. Empty replies no longer reuse progress text or a previous task's answer. Cancellation and saved history agree even when a child finishes at the same time.

The manager refuses to delete active runs. Deleting an inactive run ends any wait for it immediately, regardless of ID order, without stopping other children.

Child history now follows Pi's agent directory (`PI_CODING_AGENT_DIR`, default `~/.pi/agent`). The old `PI_AGENT_DIR` override and installation path no longer select a separate history root. No files are moved or deleted. To reopen earlier V4 history, select the original agent directory and parent session.
