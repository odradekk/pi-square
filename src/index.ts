import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerAskUser from "./ask-user";
import registerNotifications from "./notifications";
import registerShellTools from "./shell";
import registerTodo from "./todo";
import registerWebTools from "./web";

export default function piSquare(pi: ExtensionAPI): void {
  const notifications = registerNotifications(pi);
  registerAskUser(pi, notifications);
  registerTodo(pi);
  registerWebTools(pi);
  registerShellTools(pi, {});
}
