import { resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/**
 * Canonical persistence root for subagent run artifacts, anchored to Pi's
 * resolved agent directory (PI_CODING_AGENT_DIR or the SDK default) rather
 * than any project cwd.
 */
export function subagentsStateRoot(): string {
  return resolve(getAgentDir(), "state", "subagents");
}
