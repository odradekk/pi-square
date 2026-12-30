import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export interface WorkspaceBoundaryOptions {
  /** Retains callers that historically rejected a name beginning with "..". */
  rejectDoubleDotPrefix?: boolean;
}

export interface ResolvedWorkspacePath {
  workspaceRoot: string;
  absolutePath: string;
  isInsideWorkspace: boolean;
}

export function isWithinWorkspace(
  workspaceRoot: string,
  candidate: string,
  { rejectDoubleDotPrefix = false }: WorkspaceBoundaryOptions = {},
): boolean {
  const path = relative(workspaceRoot, candidate);
  return path === "" || (
    !path.startsWith(`..${sep}`)
    && path !== ".."
    && !isAbsolute(path)
    && (!rejectDoubleDotPrefix || !path.startsWith(".."))
  );
}

export function resolveWorkspacePath(
  cwd: string,
  requestedPath: string,
  options: WorkspaceBoundaryOptions = {},
): ResolvedWorkspacePath {
  const workspaceRoot = realpathSync(cwd);
  const absolutePath = realpathSync(resolve(workspaceRoot, requestedPath));
  return {
    workspaceRoot,
    absolutePath,
    isInsideWorkspace: isWithinWorkspace(workspaceRoot, absolutePath, options),
  };
}

export function getAgentPath(...segments: string[]): string {
  return join(getAgentDir(), ...segments);
}

export function getProjectPath(cwd: string, ...segments: string[]): string {
  return join(cwd, ".pi", ...segments);
}
