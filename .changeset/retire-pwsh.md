---
"@odradekk/pi-square": major
---

Retire the Windows `pwsh` tool and `src/shell/` platform shell guards (ADR-0026). pi-square no longer registers `pwsh`, removes `bash` from the active tool set on Windows, blocks cross-platform shell calls, or exposes bounded shell streaming output. Shell tools now belong to Pi on every platform, and `src/notifications/` sound playback is unchanged.
