import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export function getAgentPath(...segments: string[]): string {
  return join(getAgentDir(), ...segments);
}
