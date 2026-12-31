import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerAskUser from "./ask-user";
import registerAnchoredAutoRead, { createParentAnchoredWrite } from "./anchored-edit/auto-read";
import registerAnchoredReplace from "./anchored-edit/workspace-replace";
import registerAnchoredInsert from "./anchored-edit/workspace-insert";
import registerParentBuiltins from "./anchored-edit/parent-builtins";
import { DEFAULT_CONFIG, loadConfig, type PiSquareConfig } from "./core/config";
import { emitDiagnostics } from "./core/diagnostics";
import registerNotifications from "./notifications";
import registerShellTools from "./shell";
import registerTodo from "./todo";
import registerWebTools from "./web";

export default function piSquare(pi: ExtensionAPI): void {
  let config: PiSquareConfig = structuredClone(DEFAULT_CONFIG);

  pi.on("session_start", async (_event, ctx) => {
    const loaded = loadConfig(ctx.cwd);
    config = loaded.config;
    emitDiagnostics(ctx, loaded.diagnostics);
  });

  let anchoredReadAvailable = false;
  // One parent anchored-write session is shared between the write definition
  // the parent built-in registration constructs and the appendix presentation
  // handlers (#264).
  const parentAnchoredWrite = createParentAnchoredWrite(() => config);
  registerParentBuiltins(
    pi,
    () => config,
    (available) => { anchoredReadAvailable = available; },
    parentAnchoredWrite,
  );
  registerAnchoredReplace(
    pi,
    () => config,
    () => anchoredReadAvailable,
  );
  registerAnchoredInsert(
    pi,
    () => config,
    () => anchoredReadAvailable,
  );
  registerAnchoredAutoRead(
    pi,
    () => config,
    () => anchoredReadAvailable,
    parentAnchoredWrite,
  );

  const notifications = registerNotifications(pi);
  registerAskUser(pi, notifications);
  registerTodo(pi);
  registerWebTools(pi);
  registerShellTools(pi, {});
}
