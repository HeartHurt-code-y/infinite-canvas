/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import * as v from "valibot";
import { canvasMcpInfoSchema } from "../../lib/backend";

const loopbackMcpUrlArb = fc
  .stringMatching(/^[a-zA-Z0-9]{32,64}$/)
  .map((token) => `http://127.0.0.1:47823/mcp/${token}`);

const canvasMcpInfoArb = fc.record({
  running: fc.boolean(),
  url: fc.option(loopbackMcpUrlArb, { nil: null }),
  command: fc.option(fc.string({ maxLength: 80 }), { nil: null }),
  error: fc.option(fc.string({ maxLength: 80 }), { nil: null }),
});

describe("Codex 接入前端属性测试（fast-check）与 IPC 跨端契约（valibot）", () => {
  test("IPC 跨端序列化契约：任意合法 Rust camelCase CanvasMcpInfo payload 经 valibot 双向往返无损", () => {
    fc.assert(
      fc.property(canvasMcpInfoArb, (payload) => {
        const wire = JSON.parse(JSON.stringify(payload)) as unknown;
        const parsed = v.parse(canvasMcpInfoSchema, wire);
        expect(parsed).toEqual(payload);
      }),
      { numRuns: 200 },
    );
  });

  test("IPC 跨端契约：Rust 运行态 command=null 与不可用态样本均可无损解析", () => {
    const runningWire = JSON.parse(
      '{"running":true,"url":"http://127.0.0.1:47823/mcp/0123456789abcdef0123456789abcdef","command":null,"error":null}',
    ) as unknown;
    expect(v.parse(canvasMcpInfoSchema, runningWire)).toEqual({
      running: true,
      url: "http://127.0.0.1:47823/mcp/0123456789abcdef0123456789abcdef",
      command: null,
      error: null,
    });

    const downWire = JSON.parse(
      '{"running":false,"url":null,"command":null,"error":"监听 127.0.0.1:47823 失败"}',
    ) as unknown;
    expect(v.parse(canvasMcpInfoSchema, downWire)).toEqual({
      running: false,
      url: null,
      command: null,
      error: "监听 127.0.0.1:47823 失败",
    });
  });

  test("IPC 跨端反向契约：缺字段或字段类型错误必须被 canvasMcpInfoSchema 拒绝", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.record({ url: fc.constant(null), command: fc.constant(null), error: fc.constant(null) }),
          fc.record({
            running: fc.string(),
            url: fc.constant(null),
            command: fc.constant(null),
            error: fc.constant(null),
          }),
          fc.record({
            running: fc.boolean(),
            url: fc.integer(),
            command: fc.constant(null),
            error: fc.constant(null),
          }),
          fc.record({
            running: fc.boolean(),
            url: fc.constant(null),
            command: fc.boolean(),
            error: fc.constant(null),
          }),
          fc.record({
            running: fc.boolean(),
            url: fc.constant(null),
            command: fc.constant(null),
            error: fc.integer(),
          }),
        ),
        (badPayload) => {
          expect(v.safeParse(canvasMcpInfoSchema, badPayload).success).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });
});
