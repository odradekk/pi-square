---
"@odradekk/pi-square": major
---

Retire the experimental Shadow Minds feature completely (#149). The `/shadow` manager and `/shadow <request>` Config Guide command, the `submit_shadow_result` tool, the `shadowMinds` configuration section, packaged reference assets, tests, and current documentation are removed with no alias, compatibility path, or separate retirement warning; a configuration that still contains `shadowMinds` is now rejected as an ordinary unknown field by the strict Config V2 schema.

Every Shadow-specific cross-module integration is removed: registration, core configuration schema/types/defaults/merge logic, the Shadow-safe child tool catalog exports, and the `submit_shadow_result` timeline identity allowlist entry. Generic shared foundations that Shadow Minds used are not refactored by this change; in the same release the Subagents retirement (ADR-0019) removes those left without a consumer — the strict YAML-subset reader, the delivery core, the child-session executor, the package-path helpers, and the input-surface marker — while the safe-write primitives keep their remaining callers.

User-owned data on disk is not touched: existing `~/.pi/agent/shadow-minds` and `.pi/shadow-minds` definition directories and `<sessionDir>/.pi-square-shadow` result partitions are left as-is, with no cleanup, migration, or reading code added. ADR-0011 is retained as a superseded historical record and no longer ships in the package; ADR-0018 records this retirement, while historical ADRs and `CHANGELOG.md` keep their accepted statements unchanged.
