/// <reference types="bun" />
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import * as v from "valibot";
import {
  agentSkillInstructionLimit,
  customAgentSkillSchema,
  isAgentSkillNameAllowed,
  type CustomAgentSkill,
} from "../create/createAgentModel";
import { importedSkillDraft } from "../create/createSkillPackages";
import { readDirectorDrafts, writeDirectorDrafts } from "../workspace/directorDraft";
import { buildSkillFromDraft, sanitizeSkillDraftName } from "../workspace/directorSkills";
import { directorSkillDraftSchema, parseDirectorReply } from "../workspace/tvDirector";
import {
  buildLocalSkillIndex,
  hasLibtvSkillContent,
  importedSkillPackageSchema,
  libtvSkillBriefInstructions,
  localCatalogSchema,
  queryLocalSkillPage,
  skillPackageContentsSchema,
  stripMarkdownFrontmatter,
  type LibtvSkillDetail,
} from "./libtvSkillMarket";

const safeNameArb = fc
  .stringMatching(/^[\u4e00-\u9fa5A-Za-z0-9-]{1,20}$/)
  .filter((s) => s.replace(/^-+|-+$/g, "").length > 0);
const safeDescArb = fc
  .stringMatching(/^[\u4e00-\u9fa5A-Za-z0-9 ,.;:()-]{1,120}$/)
  .filter((s) => s.trim().length > 0);
const safeBodyArb = fc
  .stringMatching(/^[\u4e00-\u9fa5A-Za-z0-9 ,.;:()\-\n]{1,240}$/)
  .map((s) => s.trim())
  .filter((s) => s.length > 0 && !s.startsWith("---"));

const uuidV4Arb = fc.uuid({ version: 4 });

const sharedSamples = JSON.parse(
  readFileSync(resolve(process.cwd(), "shared/skill-package-contract-samples.json"), "utf8"),
) as {
  importedPackages: unknown[];
  packageContents: unknown[];
  invalidImportedPackages: unknown[];
  invalidPackageContents: unknown[];
  frontmatterCases: Array<{ name: string; description: string; body: string }>;
  frontmatterStripCases: Array<{ input: string; hasFrontmatter: boolean; expectedBody: string }>;
};

const rawCatalog = JSON.parse(
  readFileSync(resolve(process.cwd(), "public/create-libtv-skills/catalog.json"), "utf8"),
) as unknown;

describe("技能全链路属性测试（fast-check）与 IPC 跨端共享契约校验（valibot）", () => {
  test("共享契约样本互喂：valibot 与 Rust serde_json 使用同一份边界 JSON", () => {
    for (const sample of sharedSamples.importedPackages) {
      const parsed = v.parse(importedSkillPackageSchema, sample);
      expect(parsed).toEqual(sample as v.InferOutput<typeof importedSkillPackageSchema>);
    }
    for (const bad of sharedSamples.invalidImportedPackages) {
      expect(v.safeParse(importedSkillPackageSchema, bad).success).toBe(false);
    }
    for (const sample of sharedSamples.packageContents) {
      const parsed = v.parse(skillPackageContentsSchema, sample);
      expect(parsed).toEqual(sample as v.InferOutput<typeof skillPackageContentsSchema>);
    }
    for (const bad of sharedSamples.invalidPackageContents) {
      expect(v.safeParse(skillPackageContentsSchema, bad).success).toBe(false);
    }
    for (const item of sharedSamples.frontmatterStripCases) {
      expect(stripMarkdownFrontmatter(item.input)).toBe(item.expectedBody);
    }
    for (const item of sharedSamples.frontmatterCases) {
      const md = `---\nname: ${JSON.stringify(item.name)}\ndescription: ${JSON.stringify(item.description)}\n---\n\n${item.body}`;
      const draft = importedSkillDraft({
        packageId: "11111111-2222-4333-8444-555555555555",
        fileName: "shared.zip",
        definition: md,
      });
      expect(draft.name).toBe(item.name);
      // 既有边界（src/features/create/createSkillPackages.ts 未改）：frontmatterValue 仅剥外层引号，不反转义 `\"`。
      expect(draft.description).toBe(item.description.replace(/"/g, '\\"'));
      expect(draft.instructions).toBe(item.body);
      expect(v.safeParse(customAgentSkillSchema, draft).success).toBe(true);
    }
  });

  test("IPC 跨端契约随机往返与反向拒绝", () => {
    fc.assert(
      fc.property(uuidV4Arb, safeNameArb, safeBodyArb, (packageId, fileName, definition) => {
        const wire = JSON.parse(JSON.stringify({ packageId, fileName: `${fileName}.zip`, definition })) as unknown;
        expect(v.parse(importedSkillPackageSchema, wire)).toEqual({
          packageId,
          fileName: `${fileName}.zip`,
          definition,
        });
      }),
      { numRuns: 150 },
    );
    fc.assert(
      fc.property(
        fc.oneof(
          fc.record({ packageId: fc.constant("not-a-uuid"), fileName: fc.string(), definition: fc.string() }),
          fc.record({ package_id: uuidV4Arb, fileName: fc.string(), definition: fc.string() }),
          fc.record({ packageId: uuidV4Arb, fileName: fc.integer(), definition: fc.string() }),
          fc.record({ packageId: uuidV4Arb, fileName: fc.string() }),
        ),
        (bad) => {
          expect(v.safeParse(importedSkillPackageSchema, bad).success).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });

  test("stripMarkdownFrontmatter：仅剥离真 YAML frontmatter、保留伪分隔线且幂等", () => {
    fc.assert(
      fc.property(safeNameArb, safeDescArb, safeBodyArb, (name, description, body) => {
        const withFm = `\uFEFF---\r\nname: ${name}\r\ndescription: ${description}\r\n---\r\n\r\n${body}`;
        const stripped = stripMarkdownFrontmatter(withFm);
        expect(stripped).toBe(body.replace(/\r\n?/g, "\n"));
        expect(stripMarkdownFrontmatter(stripped)).toBe(stripped);

        const pseudoRule = `---\n${description.replace(/:/g, "：")}\n---\n\n${body}`;
        expect(stripMarkdownFrontmatter(pseudoRule)).toBe(pseudoRule);
      }),
      { numRuns: 120 },
    );
  });

  test("importedSkillDraft：YAML 往返、编码文件名、多行块标量与既有纯短横线边界固化", () => {
    fc.assert(
      fc.property(uuidV4Arb, safeNameArb, safeDescArb, safeBodyArb, (packageId, name, description, body) => {
        const md = `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}`;
        const draft = importedSkillDraft({ packageId, fileName: "skill.zip", definition: md });
        expect(draft.packageId).toBe(packageId);
        expect(draft.description).toBe(description);
        expect(draft.instructions).toBe(body);
        expect(v.safeParse(customAgentSkillSchema, draft).success).toBe(true);
      }),
      { numRuns: 120 },
    );

    // URL 编码中文文件名 + YAML `|` 多行描述
    const multiLine = importedSkillDraft({
      packageId: "11111111-2222-4333-8444-555555555555",
      fileName: "%E5%88%86%E9%95%9C%E6%8A%80%E8%83%BD.md",
      definition: "---\ndescription: |\n  第一行\n  第二行\n---\n\n正文",
    });
    expect(multiLine.name).toBe("分镜技能");
    expect(multiLine.description).toBe("第一行\n第二行");

    // 既有边界（src/features/create/createSkillPackages.ts 未改）：纯 '-' 名称剥离后为空，不通过 schema
    const dashOnly = importedSkillDraft({
      packageId: "11111111-2222-4333-8444-555555555555",
      fileName: "a.md",
      definition: "---\nname: ---\ndescription: ok\n---\n\n正文",
    });
    expect(dashOnly.name).toBe("");
    expect(v.safeParse(customAgentSkillSchema, dashOnly).success).toBe(false);
  });

  test("buildSkillFromDraft：更新保留 id/packageId，另存丢弃 packageId 且截断并保持合法", () => {
    fc.assert(
      fc.property(uuidV4Arb, uuidV4Arb, safeNameArb, safeDescArb, safeBodyArb, (skillId, pkgId, name, desc, body) => {
        const existing: CustomAgentSkill = {
          id: skillId,
          packageId: pkgId,
          name,
          description: desc,
          instructions: body,
          enabled: true,
        };
        const updated = buildSkillFromDraft(
          { name, description: desc, instructions: body, targetId: skillId },
          [existing],
          null,
          false,
        );
        expect(updated.id).toBe(skillId);
        expect(updated.packageId).toBe(pkgId);
        expect(v.safeParse(customAgentSkillSchema, updated).success).toBe(true);

        const copy = buildSkillFromDraft(
          { name: `${name}!!!很长很长的附加名称后缀测试边界`, description: desc, instructions: body, targetId: skillId },
          [existing],
          skillId,
          true,
        );
        expect(copy.id).not.toBe(skillId);
        expect(copy.packageId).toBeUndefined();
        expect(copy.name.length).toBeLessThanOrEqual(30);
        expect(isAgentSkillNameAllowed(copy.id, copy.name)).toBe(true);
        expect(v.safeParse(customAgentSkillSchema, copy).success).toBe(true);

        expect(sanitizeSkillDraftName("libtv 中文 空格", `libtv:${skillId.replaceAll("-", "")}`)).toBe("libtv 中文 空格");
      }),
      { numRuns: 100 },
    );
  });

  test("queryLocalSkillPage：真实目录分页并集无漏无重、多词 AND 语义及无效分类为空", () => {
    const index = buildLocalSkillIndex(v.parse(localCatalogSchema, rawCatalog));
    fc.assert(
      fc.property(
        fc.constantFrom(4008, 4000, 4004, 4007),
        fc.integer({ min: 1, max: 50 }),
        (categoryId, pageSize) => {
          const seen = new Set<string>();
          let page = 1;
          let expectedTotal = -1;
          while (true) {
            const res = queryLocalSkillPage(index, { page, pageSize, categoryId });
            expectedTotal = res.total;
            for (const item of res.items) {
              expect(seen.has(item.templateUuid)).toBe(false);
              seen.add(item.templateUuid);
            }
            if (!res.hasMore) break;
            page += 1;
          }
          expect(seen.size).toBe(expectedTotal);
        },
      ),
      { numRuns: 24 },
    );
    expect(queryLocalSkillPage(index, { page: 1, pageSize: 20, categoryId: 999999 }).items).toEqual([]);
    const single = queryLocalSkillPage(index, { page: 1, pageSize: 2000, query: "电影" });
    const multi = queryLocalSkillPage(index, { page: 1, pageSize: 2000, query: "电影 镜头" });
    expect(multi.total).toBeLessThanOrEqual(single.total);
    expect(multi.total).toBeGreaterThan(0);
  });

  test("customAgentSkillSchema 与 parseDirectorReply / directorSkillDraftSchema / directorDraft", () => {
    fc.assert(
      fc.property(uuidV4Arb, safeNameArb, safeDescArb, safeBodyArb, (id, name, description, instructions) => {
        expect(isAgentSkillNameAllowed(id, name)).toBe(true);
        expect(v.safeParse(customAgentSkillSchema, { id, name, description, instructions, enabled: true }).success).toBe(true);
        const libtvId = `libtv:${id.replaceAll("-", "")}`;
        expect(agentSkillInstructionLimit({ id: libtvId })).toBe(100_000);
        expect(agentSkillInstructionLimit({ id })).toBe(20_000);
        expect(isAgentSkillNameAllowed(libtvId, "带 空格 / 符号")).toBe(true);
        expect(isAgentSkillNameAllowed(libtvId, "bad\u0007ctrl")).toBe(false);

        const payload = JSON.stringify({
          reply: instructions,
          nodes: [{ id: "draft1", kind: "image", name: "测试图", prompt: "一张海边日落" }],
          links: [],
          run: ["draft1"],
          skillDraft: { name, description, instructions },
        });
        const skillPlan = parseDirectorReply(payload, {}, false, [], true);
        expect(skillPlan.nodes).toEqual([]);
        expect(skillPlan.links).toEqual([]);
        expect(skillPlan.run).toBeUndefined();
        expect(skillPlan.skillDraft).toEqual({
          name: name.trim(),
          description: description.trim(),
          instructions: instructions.trim(),
        });
        const normalPlan = parseDirectorReply(payload, {}, false, [], false);
        expect(normalPlan.skillDraft).toBeUndefined();
        expect(normalPlan.nodes.length).toBe(1);
      }),
      { numRuns: 100 },
    );
    expect(v.safeParse(directorSkillDraftSchema, { name: "", description: "d", instructions: "i" }).success).toBe(false);
    expect(v.safeParse(directorSkillDraftSchema, { name: "a".repeat(31), description: "d", instructions: "i" }).success).toBe(false);
    expect(v.safeParse(directorSkillDraftSchema, { name: "a", description: "d".repeat(501), instructions: "i" }).success).toBe(false);
    expect(v.safeParse(directorSkillDraftSchema, { name: "a", description: "d", instructions: "" }).success).toBe(false);

    const store = new Map<string, string>();
    const prevStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, val: string) => { store.set(k, val); },
        removeItem: (k: string) => { store.delete(k); },
      },
    });
    try {
      store.set(
        "k",
        JSON.stringify({
          version: 1,
          drafts: {
            t1: {
              message: ["hi"],
              attachments: [],
              chosenMedia: [],
              selectedSkill: null,
              scriptDraft: null,
              intent: "omni",
              roleCreation: false,
              useCanvas: false,
              optimizingShots: false,
              chosenModel: "",
              chosenScriptModel: "",
            },
          },
        }),
      );
      const readLegacy = readDirectorDrafts("k", new Set(["t1"]));
      expect(readLegacy["t1"]?.skillCreation).toBeUndefined();
      writeDirectorDrafts("k", { t1: { ...readLegacy["t1"]!, skillCreation: true } });
      expect(readDirectorDrafts("k", new Set(["t1"]))["t1"]?.skillCreation).toBe(true);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: prevStorage });
    }
  });

  test("hasLibtvSkillContent 与 libtvSkillBriefInstructions 边界属性", () => {
    fc.assert(
      fc.property(safeNameArb, safeDescArb, safeBodyArb, (name, description, scenario) => {
        const hidden: LibtvSkillDetail = {
          templateUuid: "abc",
          skillUuid: "abc",
          skillKey: "abc",
          name,
          description,
          resultType: 1,
          showMarkdown: false,
          useScenario: scenario,
          markdownContent: "should be ignored",
          skillFiles: [{ path: "SKILL.md", content: "should be ignored" }],
        };
        expect(hasLibtvSkillContent(hidden)).toBe(false);
        const brief = libtvSkillBriefInstructions(hidden);
        expect(brief).toContain(name.trim());
        expect(brief).toContain(description.trim());
        expect(brief).toContain(scenario.trim());
      }),
      { numRuns: 80 },
    );
  });

  test("内置 public/create-libtv-skills/catalog.json 与全部磁盘资产完整性校验（1,029 项）", () => {
    const baseDir = resolve(process.cwd(), "public/create-libtv-skills");
    const parsed = rawCatalog as {
      groups: Array<{ id: string; label: string; skillIds: string[] }>;
      skills: Array<{
        id: string;
        showMarkdown?: boolean;
        cover: string | null;
        definition: string | null;
        primary?: string;
        examples?: Array<{ kind: string; path: string }>;
      }>;
    };
    const ids = new Set<string>();
    const checkedPaths = new Set<string>();
    const assertAssetExists = (relPath: string | null | undefined) => {
      if (!relPath || checkedPaths.has(relPath)) return;
      checkedPaths.add(relPath);
      const abs = resolve(baseDir, relPath);
      expect(existsSync(abs)).toBe(true);
      expect(statSync(abs).size).toBeGreaterThan(0);
    };
    for (const skill of parsed.skills) {
      expect(ids.has(skill.id)).toBe(false);
      ids.add(skill.id);
      expect(skill.showMarkdown).not.toBe(false);
      expect((skill.examples ?? []).some((e) => e.kind === "video")).toBe(false);
      assertAssetExists(skill.cover);
      assertAssetExists(skill.definition);
      assertAssetExists(skill.primary);
      for (const ex of skill.examples ?? []) assertAssetExists(ex.path);
    }
    expect(parsed.skills.length).toBe(1029);
    for (const group of parsed.groups) {
      for (const id of group.skillIds) expect(ids.has(id)).toBe(true);
    }
    const groupCounts = new Map(parsed.groups.map((g) => [g.id, g.skillIds.length]));
    expect(groupCounts.get("4008")).toBe(113);
    expect(groupCounts.get("4004")).toBe(5);
    expect(groupCounts.get("4007")).toBe(922);
  });
});
