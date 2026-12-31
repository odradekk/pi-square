import { existsSync, readFileSync } from "node:fs";
import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";
import { diagnostic, type DiagnosticMessage } from "./diagnostics";
import { getAgentPath, getProjectPath } from "./paths";

const AnchoredEditingSchema = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
  autoRead: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });

const AgentConfigLayerSchema = Type.Object({
  version: Type.Optional(Type.Literal(2)),
  anchoredEditing: Type.Optional(AnchoredEditingSchema),
}, { additionalProperties: false });

const ProjectConfigLayerSchema = Type.Object({
  version: Type.Optional(Type.Literal(2)),
}, { additionalProperties: false });

type AgentConfigLayer = Static<typeof AgentConfigLayerSchema>;
type ProjectConfigLayer = Static<typeof ProjectConfigLayerSchema>;

interface AnchoredEditingConfig {
  enabled: boolean;
  autoRead: boolean;
}

export interface PiSquareConfig {
  version: 2;
  anchoredEditing: AnchoredEditingConfig;
}

export const DEFAULT_CONFIG: Readonly<PiSquareConfig> = Object.freeze({
  version: 2,
  anchoredEditing: Object.freeze({ enabled: true, autoRead: true }),
});

function readLayer<T extends TSchema>(
  path: string,
  schema: T,
): { value?: Static<T>; diagnostics: DiagnosticMessage[] } {
  if (!existsSync(path)) return { diagnostics: [] };
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return {
      diagnostics: [diagnostic("warning", `pi-square config ignored at ${path}: ${error instanceof Error ? error.message : String(error)}`)],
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

export function loadConfig(cwd: string): { config: PiSquareConfig; diagnostics: DiagnosticMessage[]; sources: string[] } {
  const agentPath = getAgentPath("config", "pi-square.json");
  const projectPath = getProjectPath(cwd, "config", "pi-square.json");
  let config = structuredClone(DEFAULT_CONFIG) as PiSquareConfig;
  const diagnostics: DiagnosticMessage[] = [];
  const sources: string[] = [];

  const agentLayer = readLayer(agentPath, AgentConfigLayerSchema);
  diagnostics.push(...agentLayer.diagnostics);
  if (agentLayer.value) {
    const layer: AgentConfigLayer = agentLayer.value;
    config = {
      version: 2,
      anchoredEditing: {
        enabled: layer.anchoredEditing?.enabled ?? config.anchoredEditing.enabled,
        autoRead: layer.anchoredEditing?.autoRead ?? config.anchoredEditing.autoRead,
      },
    };
    sources.push(agentPath);
  }

  const projectLayer = readLayer(projectPath, ProjectConfigLayerSchema);
  diagnostics.push(...projectLayer.diagnostics);
  if (projectLayer.value) {
    const layer: ProjectConfigLayer = projectLayer.value;
    config = { ...config, version: layer.version ?? 2 };
    sources.push(projectPath);
  }

  return { config, diagnostics, sources };
}
