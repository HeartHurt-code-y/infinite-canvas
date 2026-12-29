import * as v from "valibot";

import { invokeDesktop } from "../../lib/ipc";

const computerWindowSchema = v.object({
  id: v.number(),
  title: v.string(),
  process: v.string(),
  pid: v.number(),
  x: v.number(),
  y: v.number(),
  width: v.number(),
  height: v.number(),
  foreground: v.boolean(),
});

const computerUseResultSchema = v.object({
  ok: v.boolean(),
  path: v.optional(v.string()),
  width: v.optional(v.number()),
  height: v.optional(v.number()),
  windows: v.optional(v.array(computerWindowSchema)),
  elements: v.optional(v.array(v.object({
    name: v.string(),
    automationId: v.string(),
    controlType: v.string(),
    className: v.string(),
    enabled: v.boolean(),
    offscreen: v.boolean(),
    x: v.number(),
    y: v.number(),
    width: v.number(),
    height: v.number(),
    depth: v.number(),
  }))),
  focused: v.optional(v.boolean()),
  matched: v.optional(v.unknown()),
  pattern: v.optional(v.string()),
  error: v.optional(v.string()),
});

export type ComputerUseResult = v.InferOutput<typeof computerUseResultSchema>;
export type ComputerWindowInfo = v.InferOutput<typeof computerWindowSchema>;

export function computerUseAction(
  action: string,
  args?: Record<string, unknown>,
): Promise<ComputerUseResult> {
  return invokeDesktop("desktop_computer_use", computerUseResultSchema, {
    action,
    ...(args ? { args } : {}),
  });
}
