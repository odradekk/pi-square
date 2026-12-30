/**
 * Exhaustive display catalog for every model-callable tool.
 *
 * Each built-in Pi tool and every pi-square extension tool has exactly one
 * entry with a fixed family.
 * Platform shell ownership is recorded for bash (non-Windows) and pwsh (Windows).
 */

import {
  DISPLAY_FAMILIES,
  DISPLAY_TOOL_NAME_REGEX,
  type DisplayFamily,
} from "./types";

export interface DisplayToolCatalogEntry {
  readonly name: string;
  /** Canonical sentence-case operational title. */
  readonly title: string;
  readonly family: DisplayFamily;
  /** Platform-exclusive shell ownership. */
  readonly platformShell?: "non-windows" | "windows";
  readonly description: string;
}

export const DISPLAY_CATALOG: readonly DisplayToolCatalogEntry[] = Object.freeze(([
  // ── filesystem ──────────────────────────────────────────────────
  {
    name: "read",
    title: "Read",
    family: "filesystem",
    description: "Read file contents or image attachments",
  },
  {
    name: "ls",
    title: "List",
    family: "filesystem",
    description: "List directory contents",
  },
  {
    name: "edit",
    title: "Edit",
    family: "filesystem",
    description: "Edit a file using targeted text replacement",
  },
  {
    name: "replace",
    title: "Replace",
    family: "filesystem",
    description: "Replace an anchored range in a workspace file",
  },
  {
    name: "insert",
    title: "Insert",
    family: "filesystem",
    description: "Insert lines before or after an anchored line in a workspace file",
  },
  {
    name: "write",
    title: "Write",
    family: "filesystem",
    description: "Write content to a file",
  },
  {
    name: "find",
    title: "Find",
    family: "filesystem",
    description: "Find files and directories by pattern",
  },
  // ── search ──────────────────────────────────────────────────────
  {
    name: "grep",
    title: "Grep",
    family: "search",
    description: "Search file contents using literal or regex patterns",
  },
  // ── execution ───────────────────────────────────────────────────
  {
    name: "bash",
    title: "Bash",
    family: "execution",
    platformShell: "non-windows",
    description: "Execute bash commands on non-Windows platforms",
  },
  {
    name: "pwsh",
    title: "PowerShell",
    family: "execution",
    platformShell: "windows",
    description: "Execute PowerShell commands on Windows",
  },
  // ── remote ──────────────────────────────────────────────────────
  {
    name: "web_search",
    title: "Web search",
    family: "remote",
    description: "Search the web using Jina",
  },
  {
    name: "web_fetch",
    title: "Web fetch",
    family: "remote",
    description: "Retrieve readable content from URLs",
  },
  {
    name: "library_search",
    title: "Library search",
    family: "remote",
    description: "Search library documentation via Context7",
  },
  {
    name: "library_docs",
    title: "Library docs",
    family: "remote",
    description: "Retrieve library documentation via Context7",
  },
  {
    name: "ssh",
    title: "SSH",
    family: "remote",
    description: "Execute commands on persistent SSH shells",
  },
  // ── workflow ────────────────────────────────────────────────────
  {
    name: "todo",
    title: "Tasks",
    family: "workflow",
    description: "Manage a bounded session task list",
  },
  {
    name: "ask",
    title: "Questions",
    family: "workflow",
    description: "Present interactive questions to the user",
  },
] satisfies readonly DisplayToolCatalogEntry[]).map((entry) => Object.freeze(entry)));

// ── Lookup helpers ───────────────────────────────────────────────────

const CATALOG_BY_NAME: ReadonlyMap<string, DisplayToolCatalogEntry> = new Map(
  DISPLAY_CATALOG.map((entry) => [entry.name, entry]),
);

export function getCatalogEntry(name: string): DisplayToolCatalogEntry | undefined {
  return CATALOG_BY_NAME.get(name);
}

export function catalogFamilyFor(name: string): DisplayFamily | undefined {
  return CATALOG_BY_NAME.get(name)?.family;
}

export function catalogToolNames(): readonly string[] {
  return DISPLAY_CATALOG.map((entry) => entry.name);
}

export function catalogNamesByFamily(): ReadonlyMap<DisplayFamily, readonly string[]> {
  const map = new Map<DisplayFamily, string[]>();
  for (const family of DISPLAY_FAMILIES) map.set(family, []);
  for (const entry of DISPLAY_CATALOG) {
    map.get(entry.family)!.push(entry.name);
  }
  return map;
}

// ── Validation ───────────────────────────────────────────────────────

/**
 * Verify catalog invariants: unique names, one known family per tool,
 * every family populated, and every name matches the tool-name pattern.
 * Returns a list of error strings (empty when valid).
 */
export function validateCatalog(): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const entry of DISPLAY_CATALOG) {
    if (seen.has(entry.name)) {
      errors.push(`duplicate catalog tool name '${entry.name}'`);
    }
    seen.add(entry.name);

    if (!DISPLAY_FAMILIES.includes(entry.family)) {
      errors.push(`tool '${entry.name}' has unknown family '${entry.family}'`);
    }
    if (!DISPLAY_TOOL_NAME_REGEX.test(entry.name)) {
      errors.push(`catalog tool name '${entry.name}' does not match the required pattern`);
    }
  }

  const familiesInUse = new Set(DISPLAY_CATALOG.map((e) => e.family));
  for (const family of DISPLAY_FAMILIES) {
    if (!familiesInUse.has(family)) {
      errors.push(`family '${family}' has no catalog entries`);
    }
  }

  return errors;
}
