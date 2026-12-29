import * as v from "valibot";

import { invokeDesktop } from "../../lib/ipc";

const chromeTabSchema = v.object({
  id: v.string(),
  title: v.string(),
  url: v.string(),
});

const chromeBridgeResultSchema = v.object({
  ok: v.boolean(),
  available: v.optional(v.boolean()),
  mode: v.optional(v.string()),
  owned: v.optional(v.boolean()),
  port: v.optional(v.number()),
  version: v.optional(v.unknown()),
  hint: v.optional(v.string()),
  executable: v.optional(v.nullable(v.string())),
  tabCount: v.optional(v.number()),
  tabs: v.optional(v.array(chromeTabSchema)),
  target: v.optional(v.object({
    id: v.optional(v.nullable(v.string())),
    url: v.optional(v.nullable(v.string())),
    title: v.optional(v.nullable(v.string())),
  })),
  detail: v.optional(v.string()),
  id: v.optional(v.nullable(v.string())),
  path: v.optional(v.string()),
  bytes: v.optional(v.number()),
  value: v.optional(v.unknown()),
  description: v.optional(v.unknown()),
  exceptionDetails: v.optional(v.unknown()),
  result: v.optional(v.unknown()),
  x: v.optional(v.number()),
  y: v.optional(v.number()),
  button: v.optional(v.string()),
  typedChars: v.optional(v.number()),
  keys: v.optional(v.string()),
});

export type ChromeBridgeResult = v.InferOutput<typeof chromeBridgeResultSchema>;

export function chromeBridgeAction(
  action: string,
  args?: Record<string, unknown>,
): Promise<ChromeBridgeResult> {
  return invokeDesktop("desktop_chrome_bridge", chromeBridgeResultSchema, {
    action,
    ...(args ? { args } : {}),
  });
}

export const chromeExtensionInstallSchema = v.object({
  ok: v.boolean(),
  extensionId: v.string(),
  extensionPath: v.string(),
  manifestPath: v.string(),
  launcherPath: v.string(),
  registered: v.array(v.string()),
  instructions: v.string(),
});

export type ChromeExtensionInstallResult = v.InferOutput<typeof chromeExtensionInstallSchema>;

export function installChromeExtension(): Promise<ChromeExtensionInstallResult> {
  return invokeDesktop("desktop_chrome_extension_install", chromeExtensionInstallSchema);
}
