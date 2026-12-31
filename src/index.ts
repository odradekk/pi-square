import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerAskUser from "./ask-user";
import registerAnchoredAutoRead, { createParentAnchoredWrite } from "./anchored-edit/auto-read";
import registerAnchoredReplace from "./anchored-edit/workspace-replace";
import registerAnchoredInsert from "./anchored-edit/workspace-insert";
import registerBanner from "./banner";
import { DEFAULT_CONFIG, loadConfig } from "./core/config";
import { emitDiagnostics } from "./core/diagnostics";
import registerDisplay, { DisplayController } from "./display";
import registerDisplayBuiltins from "./display/builtins";
import registerFooter from "./footer";
import registerNotifications from "./notifications";
import registerPromptManager from "./prompt-manager";
import registerShellTools from "./shell";
import registerTodo from "./todo";
import registerWebTools from "./web";

export default function piSquare(pi: ExtensionAPI): void {
  const display = new DisplayController(DEFAULT_CONFIG);

  pi.on("session_start", async (_event, ctx) => {
    const loaded = loadConfig(ctx.cwd);
    display.startSession(loaded.config, ctx);
    emitDiagnostics(ctx, loaded.diagnostics);
  });

  pi.on("session_shutdown", async () => {
    display.dispose();
  });

  registerDisplay(pi, display);
  let anchoredReadAvailable = false;
  // One parent anchored-write session is shared between the write definition
  // the display registration constructs and the appendix presentation
  // handlers (#264).
  const parentAnchoredWrite = createParentAnchoredWrite(() => display.config);
  registerDisplayBuiltins(
    pi,
    display,
    (available) => { anchoredReadAvailable = available; },
    // No module owns dynamic tool names right now; the slot is positional.
    [],
    parentAnchoredWrite,
  );
  registerAnchoredReplace(
    pi,
    () => display.config,
    () => display.runtime,
    () => anchoredReadAvailable,
  );
  registerAnchoredInsert(
    pi,
    () => display.config,
    () => display.runtime,
    () => anchoredReadAvailable,
  );
  registerAnchoredAutoRead(
    pi,
    () => display.config,
    () => anchoredReadAvailable,
    parentAnchoredWrite,
  );

  const notifications = registerNotifications(pi);
  registerAskUser(pi, notifications, () => display.runtime);
  registerTodo(pi, () => display.runtime);
  registerWebTools(pi, () => display.runtime);
  registerFooter(pi);
  registerShellTools(pi, {}, () => display.runtime);
  registerBanner(pi, () => display.config);
  registerPromptManager(pi);
}
