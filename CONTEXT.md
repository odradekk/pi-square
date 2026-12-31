# pi-square

This context defines the language of the pi-square extension package: the tools that it gives to a Pi session, and the hash-anchored editing model that it owns.

## Language

### Anchored editing

**Anchor**:
The stable, unique three-character prefix that anchored `read` adds to a text line so later edits can target that observed line. An anchor belongs to the exact content version it was served for.
_Avoid_: marker, tag, pointer

**Served row**:
An anchored line row that was returned to an owner for a specific content checksum and remains eligible for authorization until that version changes. Rows served for any other version authorize nothing.
_Avoid_: cached line, known hash

**Survivor transition**:
The single publication step in which the acting owner's own successful `replace` or `insert` carries observed anchors that stayed outside the edit interval and kept their bytes and hash identity into the new content version. Consumed rows, inserts, whole-file writes, other owners, and external changes never produce a survivor transition.
_Avoid_: anchor carry-over, hash intersection

**Operation boundary**:
The per-target boundary that resolves one canonical target and holds queue participation, cross-process exclusion, disk observation, filesystem mutation, and the anchored store transaction together. Reads, inserts, replaces, and anchored writes all pass through it.
_Avoid_: anchor manager, lock wrapper

**Owner partition**:
The owner-scoped region of an anchored store. Parent-session operations use the `parent` owner, and served rows or snapshots are never shared across owners or stores.
_Avoid_: shared cache, global store

**Empty-file anchor**:
The synthetic `HASH│` anchor row returned for reading an existing empty file. `insert` may initialize that file through the synthetic anchor without carrying it into the installed content.
_Avoid_: sentinel line, blank anchor

**Native path authority**:
Pi 0.84.2's path resolution for built-in tools, including absolute, `~`, cwd-relative, `../`, and symlink-resolved targets. Anchored parent tools accept the same paths without an added workspace-containment refusal.
_Avoid_: workspace jail, sandboxed path

### Tooling

**Extension tool**:
A model-callable tool that pi-square registers in a session. It is not a Pi built-in, although anchored editing supplies a replacement definition for Pi's `read` and `write` built-ins through Pi's public factories.
_Avoid_: custom tool, plugin, native tool

**Retired tool**:
A tool, command, module, asset, or configuration section that a major release deletes completely, including its code, dependencies, tests, and documented rules. A retired name stays invalid rather than becoming an alias.
_Avoid_: deprecated tool, disabled tool, legacy tool
