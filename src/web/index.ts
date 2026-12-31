import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createLibraryDocsToolDefinition } from "./tools/library-docs";
import { createLibrarySearchToolDefinition } from "./tools/library-search";
import { createWebFetchToolDefinition } from "./tools/web-fetch";
import { createWebImageSearchToolDefinition } from "./tools/web-image-search";
import { createWebSearchToolDefinition } from "./tools/web-search";

export default function webTools(pi: ExtensionAPI) {
  const definitions = [
    createWebSearchToolDefinition(),
    createWebImageSearchToolDefinition(),
    createWebFetchToolDefinition(),
    createLibrarySearchToolDefinition(),
    createLibraryDocsToolDefinition(),
  ];
  for (const definition of definitions) {
    pi.registerTool(definition as any);
  }
}
