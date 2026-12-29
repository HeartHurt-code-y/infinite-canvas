/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import * as v from "valibot";
import { generalSettingsSchema } from "../../lib/backendSchemas";
import {
  checkBrowserUrlPolicy,
  matchesSiteRule,
  normalizeAppIdentifier,
  shouldConfirmBrowserSite,
} from "../workspace/desktopAgentEngine";

const domainLabelArb = fc
  .stringMatching(/^[a-z0-9]{1,10}$/)
  .filter((label) => label.length > 0);

const hostnameArb = fc
  .tuple(domainLabelArb, domainLabelArb, fc.constantFrom("com", "org", "cn", "io", "dev"))
  .map(([a, b, tld]) => `${a}-${b}.${tld}`);

describe("操作电脑前端属性测试（fast-check）与 IPC 跨端契约（valibot）", () => {
  test("matchesSiteRule：精确匹配自身与任意子域名，不误匹配后缀碰瓷域名", () => {
    fc.assert(
      fc.property(hostnameArb, domainLabelArb, (baseHost, subLabel) => {
        expect(matchesSiteRule(baseHost, baseHost)).toBe(true);
        expect(matchesSiteRule(baseHost.toUpperCase(), `https://${baseHost}/path`)).toBe(true);
        expect(matchesSiteRule(`${subLabel}.${baseHost}`, baseHost)).toBe(true);
        expect(matchesSiteRule(`${subLabel}.${baseHost}`, `*.${baseHost}`)).toBe(true);
        // 后缀碰瓷（evil-<host>）不得匹配 <host>
        expect(matchesSiteRule(`evil${baseHost}`, baseHost)).toBe(false);
        expect(matchesSiteRule(baseHost, "")).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  test("checkBrowserUrlPolicy：黑名单优先于白名单，空白名单默认放行未拉黑站点", () => {
    fc.assert(
      fc.property(
        hostnameArb,
        fc.array(hostnameArb, { maxLength: 5 }),
        fc.array(hostnameArb, { maxLength: 5 }),
        (targetHost, allowed, blocked) => {
          const url = `https://${targetHost}/page`;
          const inBlocked = blocked.some((rule) => matchesSiteRule(targetHost, rule));
          const inAllowed = allowed.some((rule) => matchesSiteRule(targetHost, rule));
          const verdict = checkBrowserUrlPolicy(url, allowed, blocked);

          if (inBlocked) {
            expect(verdict).not.toBeNull();
            expect(verdict).toContain("禁止访问");
          } else if (allowed.length > 0 && !inAllowed) {
            expect(verdict).not.toBeNull();
            expect(verdict).toContain("允许访问");
          } else {
            expect(verdict).toBeNull();
          }
        },
      ),
      { numRuns: 250 },
    );
  });

  test("shouldConfirmBrowserSite：开启允许所有网站访问免确认，关闭时仅已获准站点免确认", () => {
    fc.assert(
      fc.property(
        hostnameArb,
        fc.boolean(),
        fc.array(hostnameArb, { maxLength: 5 }),
        fc.boolean(),
        (targetHost, allowAllSites, allowedSites, confirmBeforeRun) => {
          const url = `https://${targetHost}/page`;
          const alreadyAllowed = allowedSites.some((rule) => matchesSiteRule(targetHost, rule));
          const needsConfirm = shouldConfirmBrowserSite(
            url,
            allowAllSites,
            allowedSites,
            confirmBeforeRun,
          );
          expect(needsConfirm).toBe(confirmBeforeRun && !allowAllSites && !alreadyAllowed);
        },
      ),
      { numRuns: 250 },
    );
  });

  test("normalizeAppIdentifier：对 Windows/Unix 路径及扩展名大小写规范化且保持幂等", () => {
    fc.assert(
      fc.property(
        fc.array(domainLabelArb, { minLength: 1, maxLength: 4 }),
        fc.constantFrom("\\", "/"),
        fc.constantFrom("", ".exe", ".EXE", ".app", ".cmd", ".bat"),
        (segments, sep, ext) => {
          const baseName = segments[segments.length - 1]!;
          const rawPath = `${segments.join(sep)}${ext}`;
          const first = normalizeAppIdentifier(rawPath);
          expect(first.id).toBe(rawPath.trim().toLocaleLowerCase());
          expect(first.name.toLocaleLowerCase()).toBe(baseName.toLocaleLowerCase());
          // 对规范化后的 id 再次规范化应保持 id 幂等
          expect(normalizeAppIdentifier(first.id).id).toBe(first.id);
        },
      ),
      { numRuns: 200 },
    );
  });

  test("IPC 跨端序列化契约：任意合法 Rust camelCase payload 经 valibot 解析双向无损", () => {
    const appRecordArb = fc.record({
      id: fc.string({ minLength: 1, maxLength: 32 }),
      name: fc.string({ minLength: 1, maxLength: 24 }),
      target: fc.string({ maxLength: 48 }),
      authorizedAt: fc.string({ maxLength: 32 }),
    });

    const settingsPayloadArb = fc.record({
      showInTray: fc.boolean(),
      launchAtLogin: fc.boolean(),
      keepAwake: fc.boolean(),
      autoDownloadUpdates: fc.boolean(),
      notifyGeneration: fc.boolean(),
      notifyExport: fc.boolean(),
      notifyDownload: fc.boolean(),
      highPerformanceCanvas: fc.boolean(),
      agentAutoGenerate: fc.boolean(),
      agentCompletionNotification: fc.constantFrom("inApp" as const, "system" as const, "off" as const),
      computerUseEnabled: fc.boolean(),
      computerAllowLocalFiles: fc.boolean(),
      computerAllowShellCommand: fc.boolean(),
      computerAllowOpenExternal: fc.boolean(),
      computerConfirmBeforeRun: fc.boolean(),
      computerAllowAnyApp: fc.boolean(),
      computerBrowserEnabled: fc.boolean(),
      computerBrowserAllowAllSites: fc.boolean(),
      computerBrowserAllowedSites: fc.array(hostnameArb, { maxLength: 6 }),
      computerBrowserBlockedSites: fc.array(hostnameArb, { maxLength: 6 }),
      computerAuthorizedApps: fc.array(appRecordArb, { maxLength: 6 }),
      cacheLimitMb: fc.integer({ min: 128, max: 102400 }),
      cacheDirectory: fc.option(fc.string({ minLength: 1, maxLength: 40 }), { nil: null }),
    });

    fc.assert(
      fc.property(settingsPayloadArb, (payload) => {
        const wire = JSON.parse(JSON.stringify(payload)) as unknown;
        const parsed = v.parse(generalSettingsSchema, wire);
        expect(parsed).toEqual(payload);
      }),
      { numRuns: 150 },
    );
  });

  test("IPC 跨端缺省兼容：旧版缺少 computer* 字段的 Rust JSON 落入与后端一致的安全默认值", () => {
    const legacy = {
      showInTray: true,
      launchAtLogin: false,
      keepAwake: false,
      autoDownloadUpdates: true,
      cacheLimitMb: 1024,
    };
    const parsed = v.parse(generalSettingsSchema, legacy);
    expect(parsed.computerUseEnabled).toBe(true);
    expect(parsed.computerAllowLocalFiles).toBe(true);
    expect(parsed.computerAllowShellCommand).toBe(true);
    expect(parsed.computerAllowOpenExternal).toBe(true);
    expect(parsed.computerConfirmBeforeRun).toBe(true);
    expect(parsed.computerAllowAnyApp).toBe(false);
    expect(parsed.computerBrowserEnabled).toBe(true);
    expect(parsed.computerBrowserAllowAllSites).toBe(false);
    expect(parsed.computerBrowserAllowedSites).toEqual([]);
    expect(parsed.computerBrowserBlockedSites).toEqual([]);
    expect(parsed.computerAuthorizedApps).toEqual([]);
  });
});
