import {
  getAgentCompletionNotification,
  isDesktopRuntime,
  notifyTaskEvent,
  type AgentCompletionNotification,
} from "./backend";
import { toast } from "./toast";

export const AGENT_NOTIFICATION_OPTIONS: readonly {
  readonly value: AgentCompletionNotification;
  readonly label: string;
}[] = [
  { value: "inApp", label: "仅应用内通知" },
  { value: "system", label: "系统通知" },
  { value: "off", label: "关闭" },
];

export function isAgentCompletionNotification(value: string): value is AgentCompletionNotification {
  return value === "inApp" || value === "system" || value === "off";
}

export function notifyAgentCompletion(
  body: string,
  mode: AgentCompletionNotification = getAgentCompletionNotification(),
  title = "创作Agent",
): void {
  if (mode === "off") return;
  if (mode === "inApp") {
    toast.success(body, { duration: 4000 });
    return;
  }
  if (isDesktopRuntime()) {
    notifyTaskEvent("agent", title, body);
    return;
  }
  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    try {
      new Notification(title, { body });
    } catch {
      // 浏览器可能限制通知弹窗。
    }
  }
}
