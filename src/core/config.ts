import { existsSync, readFileSync } from "node:fs";
import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";
import {
  DEFAULT_DISPLAY_MOTION,
  DISPLAY_DIFF_COLLAPSED_LINES_MAX,
  DISPLAY_DIFF_COLLAPSED_LINES_MIN,
  DISPLAY_DIFF_SPLIT_MIN_WIDTH_MAX,
  DISPLAY_DIFF_SPLIT_MIN_WIDTH_MIN,
  DISPLAY_EXPANDED_MAX_LINES_MAX,
  DISPLAY_EXPANDED_MAX_LINES_MIN,
  DISPLAY_PREVIEW_LINES_MAX,
  DISPLAY_PREVIEW_LINES_MIN,
  DISPLAY_TOOL_NAME_REGEX,
  DISPLAY_TOOLS_MAX,
  type DisplayLayerConfig,
  type DisplayMotion,
} from "../display/types";
import { diagnostic, type DiagnosticMessage } from "./diagnostics";
import { getAgentPath, getProjectPath } from "./paths";

// ── Display schemas (shared by agent and project layers) ────────────

const DisplayOverlaySchema = Type.Object({
  resultMode: Type.Optional(Type.Union([
    Type.Literal("hidden"),
    Type.Literal("summary"),
    Type.Literal("preview"),
  ])),
  previewLines: Type.Optional(Type.Integer({
    minimum: DISPLAY_PREVIEW_LINES_MIN,
    maximum: DISPLAY_PREVIEW_LINES_MAX,
  })),
  expandedMaxLines: Type.Optional(Type.Integer({
    minimum: DISPLAY_EXPANDED_MAX_LINES_MIN,
    maximum: DISPLAY_EXPANDED_MAX_LINES_MAX,
  })),
  showMetadata: Type.Optional(Type.Boolean()),
  showDuration: Type.Optional(Type.Boolean()),
  wordWrap: Type.Optional(Type.Boolean()),
  diffView: Type.Optional(Type.Union([
    Type.Literal("auto"),
    Type.Literal("split"),
    Type.Literal("unified"),
  ])),
  diffSplitMinWidth: Type.Optional(Type.Integer({
    minimum: DISPLAY_DIFF_SPLIT_MIN_WIDTH_MIN,
    maximum: DISPLAY_DIFF_SPLIT_MIN_WIDTH_MAX,
  })),
  diffCollapsedLines: Type.Optional(Type.Integer({
    minimum: DISPLAY_DIFF_COLLAPSED_LINES_MIN,
    maximum: DISPLAY_DIFF_COLLAPSED_LINES_MAX,
  })),
}, { additionalProperties: false });

const DisplayFamiliesSchema = Type.Object({
  filesystem: Type.Optional(DisplayOverlaySchema),
  execution: Type.Optional(DisplayOverlaySchema),
  remote: Type.Optional(DisplayOverlaySchema),
  workflow: Type.Optional(DisplayOverlaySchema),
}, { additionalProperties: false });

const DisplayLayerPartSchema = Type.Object({
  motion: Type.Optional(Type.Union([
    Type.Literal("full"),
    Type.Literal("reduced"),
    Type.Literal("off"),
  ])),
  defaults: Type.Optional(DisplayOverlaySchema),
  families: Type.Optional(DisplayFamiliesSchema),
  tools: Type.Optional(Type.Record(Type.String(), DisplayOverlaySchema)),
}, { additionalProperties: false });

const CommonLayerProperties = {
  version: Type.Optional(Type.Literal(2)),
  footer: Type.Optional(Type.Object({
    mode: Type.Optional(Type.Union([Type.Literal("enhanced"), Type.Literal("native")])),
  }, { additionalProperties: false })),
  banner: Type.Optional(Type.Object({
    enabled: Type.Optional(Type.Boolean()),
  }, { additionalProperties: false })),
  display: Type.Optional(DisplayLayerPartSchema),
};

const AnchoredEditingSchema = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
  autoRead: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });

const AgentConfigLayerSchema = Type.Object({
  ...CommonLayerProperties,
  anchoredEditing: Type.Optional(AnchoredEditingSchema),
}, { additionalProperties: false });

const ProjectConfigLayerSchema = Type.Object({
  ...CommonLayerProperties,
}, { additionalProperties: false });

type AgentConfigLayer = Static<typeof AgentConfigLayerSchema>;
type ProjectConfigLayer = Static<typeof ProjectConfigLayerSchema>;
type CommonConfigLayer = Pick<AgentConfigLayer, "version" | "footer" | "banner">;

export interface AnchoredEditingConfig {
  enabled: boolean;
  autoRead: boolean;
}

// ── Display effective config ────────────────────────────────────────

export interface DisplayLayerSource {
  readonly path: string;
  readonly config: DisplayLayerConfig;
}

export interface DisplayEffectiveConfig {
  readonly motion: DisplayMotion;
  readonly agent?: DisplayLayerSource;
  readonly project?: DisplayLayerSource;
}

export interface PiSquareConfig {
  version: 2;
  banner: {
    enabled: boolean;
  };
  anchoredEditing: AnchoredEditingConfig;
  display: DisplayEffectiveConfig;
}

export const DEFAULT_CONFIG: Readonly<PiSquareConfig> = Object.freeze({
  version: 2,
  banner: Object.freeze({ enabled: true }),
  anchoredEditing: Object.freeze({ enabled: true, autoRead: true }),
  display: Object.freeze({ motion: DEFAULT_DISPLAY_MOTION }) as DisplayEffectiveConfig,
});

function readLayer<T extends TSchema>(
  path: string,
  schema: T,
): { value?: Static<T>; diagnostics: DiagnosticMessage[]; unreadable?: boolean } {
  if (!existsSync(path)) return { diagnostics: [] };
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return {
      diagnostics: [diagnostic("warning", `pi-square config ignored at ${path}: ${error instanceof Error ? error.message : String(error)}`)],
      unreadable: true,
    };
  }
  if (
    value
    && typeof value === "object"
    && !Array.isArray(value)
    && ((value as { version?: unknown }).version === 1 || Object.hasOwn(value, "statusline"))
  ) {
    return {
      diagnostics: [diagnostic(
        "warning",
        `pi-square config ignored at ${path}: configuration V1 and the former statusline settings are no longer supported; remove statusline and set version to 2`,
      )],
    };
  }
  if (!Value.Check(schema, value)) {
    const first = [...Value.Errors(schema, value)][0];
    const errorPath = first ? String((first as any).path ?? (first as any).instancePath ?? "/") : "/";
    const detail = first ? `${errorPath}: ${first.message}` : "schema validation failed";
    return { diagnostics: [diagnostic("warning", `pi-square config ignored at ${path}: ${detail}`)] };
  }
  return { value: value as Static<T>, diagnostics: [] };
}

function semanticDisplayError(layer: { display?: DisplayLayerConfig }): string | undefined {
  const display = layer.display;
  if (!display?.tools) return undefined;
  const names = Object.keys(display.tools);
  if (names.length > DISPLAY_TOOLS_MAX) {
    return `display.tools exceeds the maximum of ${DISPLAY_TOOLS_MAX} entries (got ${names.length})`;
  }
  for (const name of names) {
    if (!DISPLAY_TOOL_NAME_REGEX.test(name)) {
      return `display.tools key '${name.slice(0, 64)}' does not match the required tool name pattern`;
    }
  }
  return undefined;
}

function mergeCommonLayer(base: PiSquareConfig, layer: CommonConfigLayer | undefined): PiSquareConfig {
  if (!layer) return base;
  return {
    ...base,
    version: 2,
    banner: { enabled: layer.banner?.enabled ?? base.banner.enabled },
  };
}

function mergeDisplay(
  agentDisplay: DisplayLayerConfig | undefined,
  agentPath: string,
  projectDisplay: DisplayLayerConfig | undefined,
  projectPath: string,
): DisplayEffectiveConfig {
  const motion = projectDisplay?.motion ?? agentDisplay?.motion ?? DEFAULT_DISPLAY_MOTION;
  return {
    motion,
    ...(agentDisplay ? { agent: { path: agentPath, config: agentDisplay } } : {}),
    ...(projectDisplay ? { project: { path: projectPath, config: projectDisplay } } : {}),
  };
}

const FOOTER_MODE_DEPRECATED =
  "footer.mode is deprecated and has no effect; use the display section and /display manager";

function footerModeDiagnostic(path: string): DiagnosticMessage {
  return diagnostic("warning", `pi-square config at ${path}: ${FOOTER_MODE_DEPRECATED}`);
}

export function loadConfig(cwd: string): { config: PiSquareConfig; diagnostics: DiagnosticMessage[]; sources: string[] } {
  const agentPath = getAgentPath("config", "pi-square.json");
  const projectPath = getProjectPath(cwd, "config", "pi-square.json");
  let config = structuredClone(DEFAULT_CONFIG) as PiSquareConfig;
  const diagnostics: DiagnosticMessage[] = [];
  const sources: string[] = [];

  let agentDisplay: DisplayLayerConfig | undefined;
  let projectDisplay: DisplayLayerConfig | undefined;

  const agentLayer = readLayer(agentPath, AgentConfigLayerSchema);
  diagnostics.push(...agentLayer.diagnostics);
  if (agentLayer.value) {
    const displayError = semanticDisplayError(agentLayer.value);
    if (displayError) {
      diagnostics.push(diagnostic("warning", `pi-square config ignored at ${agentPath}: ${displayError}`));
    } else {
      if (agentLayer.value.footer?.mode !== undefined) {
        diagnostics.push(footerModeDiagnostic(agentPath));
      }
      config = mergeCommonLayer(config, agentLayer.value);
      config = {
        ...config,
        anchoredEditing: {
          enabled: agentLayer.value.anchoredEditing?.enabled ?? config.anchoredEditing.enabled,
          autoRead: agentLayer.value.anchoredEditing?.autoRead ?? config.anchoredEditing.autoRead,
        },
      };
      agentDisplay = agentLayer.value.display;
      sources.push(agentPath);
    }
  }

  const projectLayer = readLayer(projectPath, ProjectConfigLayerSchema);
  diagnostics.push(...projectLayer.diagnostics);
  if (projectLayer.value) {
    const displayError = semanticDisplayError(projectLayer.value);
    if (displayError) {
      diagnostics.push(diagnostic("warning", `pi-square config ignored at ${projectPath}: ${displayError}`));
    } else {
      if (projectLayer.value.footer?.mode !== undefined) {
        diagnostics.push(footerModeDiagnostic(projectPath));
      }
      config = mergeCommonLayer(config, projectLayer.value as ProjectConfigLayer);
      projectDisplay = projectLayer.value.display;
      sources.push(projectPath);
    }
  }

  config = { ...config, display: mergeDisplay(agentDisplay, agentPath, projectDisplay, projectPath) };
  return { config, diagnostics, sources };
}

/** Validate a complete config layer candidate using the same schema and semantic rules as loadConfig. */
export function validateConfigLayer(value: unknown, scope: "agent" | "project"): string | undefined {
  const schema = scope === "agent" ? AgentConfigLayerSchema : ProjectConfigLayerSchema;
  if (!Value.Check(schema, value)) {
    const first = [...Value.Errors(schema, value)][0];
    if (!first) return "schema validation failed";
    const errorPath = String((first as any).path ?? (first as any).instancePath ?? "/");
    return `${errorPath}: ${first.message}`;
  }
  const displayError = semanticDisplayError(value as { display?: DisplayLayerConfig });
  if (displayError) return displayError;
  return undefined;
}
