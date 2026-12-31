import {
  SettingsManager,
  createReadToolDefinition,
  createWriteToolDefinition,
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
  type SourceInfo,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { PiSquareConfig } from "../core/config.ts";
import { sanitizeDisplayLine, truncateCodePoints } from "../core/sanitize.ts";
import type { ParentAnchoredWrite } from "./auto-read.ts";
import { guardAnchoredRead, initializeAnchoredReadStore, transformAnchoredReadContent } from "./read-transform.ts";
import {
  withAnchoredReadGuidelines,
  withAnchoredReadTransform,
  type ReadContentGuard,
  type ReadContentTransform,
} from "./read-tool.ts";
import { PARENT_OWNER } from "./workspace-support.ts";

const OWN_SOURCE_PROBES = ["web_search", "todo"];
const MAX_DIAGNOSTIC_CHARS = 500;

type GenericDefinition = ToolDefinition<any, any, any>;

function safeDiagnostic(value: unknown): string {
  return truncateCodePoints(sanitizeDisplayLine(value), MAX_DIAGNOSTIC_CHARS);
}

function notifyWarning(ctx: ExtensionContext, message: string): void {
  const safe = safeDiagnostic(message);
  if (safe && ctx.hasUI) ctx.ui.notify(safe, "warning");
}

function settingsReadOptions(
  cwd: string,
  ctx: Pick<ExtensionContext, "isProjectTrusted">,
): { autoResizeImages?: boolean; diagnostics: string[] } {
  const settings = SettingsManager.create(cwd, getAgentDir(), {
    projectTrusted: ctx.isProjectTrusted(),
  });
  const errors = settings.drainErrors();
  if (errors.length > 0) {
    return {
      diagnostics: errors.map(({ scope, error }) => `Pi ${scope} settings invalid; anchored read override blocked: ${error.message}`),
    };
  }
  return { autoResizeImages: settings.getImageAutoResize(), diagnostics: [] };
}

function sourceKey(info: SourceInfo): string {
  return `${info.path}\u0000${info.source}\u0000${info.scope}\u0000${info.origin}`;
}

function ownSource(pi: ExtensionAPI): SourceInfo | undefined {
  const counts = new Map<string, { count: number; source: SourceInfo }>();
  for (const tool of pi.getAllTools()) {
    if (!OWN_SOURCE_PROBES.includes(tool.name)) continue;
    const key = sourceKey(tool.sourceInfo);
    const current = counts.get(key);
    counts.set(key, { count: (current?.count ?? 0) + 1, source: tool.sourceInfo });
  }
  return [...counts.values()].sort((left, right) => right.count - left.count)[0]?.source;
}

function sameSource(left: SourceInfo | undefined, right: SourceInfo | undefined): boolean {
  return Boolean(left && right && sourceKey(left) === sourceKey(right));
}

function sameNames(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((name, index) => name === right[index]);
}

/**
 * Registers the parent anchored read and write overrides without any custom
 * renderer: the factory definitions, or their anchored variants, keep Pi's
 * native rendering. Only `read` and `write` are ever re-registered; `ls`,
 * `edit`, and non-Windows `bash` stay Pi-owned. When anchored editing is
 * disabled or its complete surface is unavailable, the plain factories restore
 * Pi's factory-faithful definitions and the captured active-tool baseline.
 */
export default function registerParentBuiltins(
  pi: ExtensionAPI,
  config: () => PiSquareConfig,
  setAnchoredReadAvailable: (available: boolean) => void = () => {},
  parentAnchoredWrite?: ParentAnchoredWrite,
): void {
  let activeToolBaseline: readonly string[] | undefined;

  pi.on("session_start", async (_event, ctx) => {
    const active = [...pi.getActiveTools()];
    activeToolBaseline ??= active;
    setAnchoredReadAvailable(false);
    const diagnostics: string[] = [];

    const settings = settingsReadOptions(ctx.cwd, ctx);
    diagnostics.push(...settings.diagnostics);
    const anchoredEditingEnabled = config().anchoredEditing.enabled === true;
    let anchoredStoreReady = false;
    if (anchoredEditingEnabled) {
      try {
        await initializeAnchoredReadStore(ctx.cwd, ctx.sessionManager?.getSessionDir?.() ?? "");
        anchoredStoreReady = true;
      } catch (error) {
        diagnostics.push(`Anchored read store unavailable: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const registeredNames = new Set<string>();
    if (settings.autoResizeImages !== undefined) {
      const baseRead = createReadToolDefinition(ctx.cwd, { autoResizeImages: settings.autoResizeImages });
      const readContentTransform: ReadContentTransform | undefined = anchoredEditingEnabled && anchoredStoreReady
        ? (content, params, executionCwd, sessionDir, signal) =>
          transformAnchoredReadContent(content, params, executionCwd, PARENT_OWNER, { sessionDir }, signal)
        : undefined;
      const readContentGuard: ReadContentGuard | undefined = anchoredEditingEnabled && anchoredStoreReady
        ? (params, executionCwd) => guardAnchoredRead(params, executionCwd)
        : undefined;
      const readDefinition: GenericDefinition = readContentTransform
        ? withAnchoredReadGuidelines(withAnchoredReadTransform(baseRead, ctx.cwd, readContentTransform, readContentGuard))
        : baseRead;
      pi.registerTool(readDefinition);
      registeredNames.add("read");
    }

    let anchoredWriteActive = false;
    const baseWrite = createWriteToolDefinition(ctx.cwd);
    const writeDefinition: GenericDefinition = anchoredEditingEnabled && parentAnchoredWrite
      ? (() => {
        const writeSession = parentAnchoredWrite.attachSession(
          ctx.cwd,
          ctx.sessionManager?.getSessionDir?.() ?? "",
          () => anchoredWriteActive,
        );
        return writeSession.wrapDefinition(createWriteToolDefinition(ctx.cwd, {
          operations: writeSession.operations,
        }));
      })()
      : baseWrite;
    pi.registerTool(writeDefinition);
    registeredNames.add("write");

    const owner = ownSource(pi);
    const winners = new Map(pi.getAllTools().map((tool) => [tool.name, tool.sourceInfo]));
    const losing = [...registeredNames].filter((name) => !sameSource(winners.get(name), owner));
    const anchoredReadAvailable = anchoredEditingEnabled
      && anchoredStoreReady
      && registeredNames.has("read")
      && !losing.includes("read");
    // The write's anchored behavior requires the complete anchored surface:
    // the anchor store initialized, the read available, and the write
    // ownership won. Anything less selects the plain native write.
    anchoredWriteActive = anchoredStoreReady && anchoredReadAvailable && !losing.includes("write");
    const restoredActive = anchoredReadAvailable
      ? activeToolBaseline.filter((name) => name !== "edit")
      : [...activeToolBaseline];
    if (!sameNames(restoredActive, pi.getActiveTools())) pi.setActiveTools([...restoredActive]);
    setAnchoredReadAvailable(anchoredReadAvailable);
    for (const message of diagnostics) notifyWarning(ctx, message);
    if (losing.length > 0) {
      notifyWarning(ctx, `Built-in ownership conflict: ${losing.join(", ")}; reload after removing the earlier owner`);
    }
  });
}
