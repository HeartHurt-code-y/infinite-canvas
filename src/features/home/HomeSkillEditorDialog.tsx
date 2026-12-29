import { Code2, Eye, FolderInput, FolderOpen, Link2, Upload, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "../../lib/toast";
import * as v from "valibot";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { ImeInput, ImeTextarea } from "../../components/ImeTextField";
import { MarkdownView } from "../../components/MarkdownView";
import { backendErrorMessage } from "../../lib/backend";
import { isDesktopRuntime } from "../../lib/ipc";
import {
  agentSkillInstructionLimit,
  customAgentSkillSchema,
  isAgentSkillNameAllowed,
  isLibTvSkillId,
  type CustomAgentSkill,
} from "../create/createAgentModel";
import {
  discardCreateSkillImport,
  importCreateSkillPackage,
  importedSkillDraft,
  readCreateSkillPackage,
  skillPackageDisplayPath,
} from "../create/createSkillPackages";
import { importLocalSkillDirectory, revealLocalSkillPackage } from "./libtvSkillMarket";
import "./HomeSkillEditorDialog.css";

export type HomeSkillEditorMode =
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly skill: CustomAgentSkill }
  | { readonly kind: "draft"; readonly skill: CustomAgentSkill }
  | { readonly kind: "import" };

interface HomeSkillEditorDialogProps {
  readonly mode: HomeSkillEditorMode;
  readonly existingIds: ReadonlySet<string>;
  readonly onSave: (skill: CustomAgentSkill, options?: { readonly useAfterSave?: boolean }) => Promise<void>;
  readonly onClose: () => void;
  readonly onEditInChat?: ((skill: CustomAgentSkill) => void) | undefined;
}

const FORMAT_BUTTONS = [
  ["加粗", "B", "**", "**"],
  ["斜体", "I", "*", "*"],
  ["列表", "☷", "\n- ", ""],
  ["引用", "❝", "\n> ", ""],
  ["代码", "</>", "\n```\n", "\n```\n"],
] as const;

function createEmptySkillDraft(): CustomAgentSkill {
  return { id: crypto.randomUUID(), name: "", description: "", instructions: "", enabled: true };
}

export function HomeSkillEditorDialog({
  mode,
  existingIds,
  onSave,
  onClose,
  onEditInChat,
}: HomeSkillEditorDialogProps) {
  const titleId = useId();
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const stagedPackageRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const [draft, setDraft] = useState<CustomAgentSkill | null>(() => {
    if (mode.kind === "edit" || mode.kind === "draft") return mode.skill;
    if (mode.kind === "create") return createEmptySkillDraft();
    return null;
  });
  const [importTab, setImportTab] = useState<"file" | "folder" | "url">("file");
  const [downloadUrl, setDownloadUrl] = useState("");
  const [packageFiles, setPackageFiles] = useState<readonly string[] | null>(null);
  const [viewMode, setViewMode] = useState<"edit" | "preview">("edit");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const pending = stagedPackageRef.current;
      stagedPackageRef.current = null;
      if (pending) void discardCreateSkillImport(pending).catch(() => undefined);
    };
  }, []);

  const packageId = draft?.packageId;
  const draftId = draft?.id;
  useEffect(() => {
    if (!packageId || !draftId) {
      setPackageFiles(null);
      return;
    }
    let alive = true;
    void readCreateSkillPackage(packageId)
      .then((contents) => {
        if (alive) {
          setPackageFiles(contents.files.map((file) => skillPackageDisplayPath(draftId, file.path)));
        }
      })
      .catch(() => {
        if (alive) setPackageFiles(null);
      });
    return () => {
      alive = false;
    };
  }, [packageId, draftId]);

  const releaseStaged = () => {
    const pending = stagedPackageRef.current;
    stagedPackageRef.current = null;
    if (pending) void discardCreateSkillImport(pending).catch(() => undefined);
  };

  useEscapeHandler(
    {
      canHandle: () => !busy,
      handle: onClose,
    },
    true,
  );

  const applyFormat = (before: string, after: string) => {
    const element = editorRef.current;
    if (!element || !draft) return;
    const start = element.selectionStart;
    const end = element.selectionEnd;
    const nextInstructions =
      draft.instructions.slice(0, start) +
      before +
      draft.instructions.slice(start, end) +
      after +
      draft.instructions.slice(end);
    if (nextInstructions.length > agentSkillInstructionLimit(draft)) return;
    setDraft({ ...draft, instructions: nextInstructions });
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(start + before.length, end + before.length);
    });
  };

  const handleImportFile = async () => {
    if (!isDesktopRuntime()) {
      toast.info("本地文件导入仅支持桌面端");
      return;
    }
    setBusy(true);
    setError("");
    let unclaimed: string | null = null;
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({
        title: "导入技能文件或 ZIP 包",
        multiple: false,
        filters: [{ name: "Markdown 或 ZIP 技能包", extensions: ["md", "zip"] }],
      });
      if (typeof picked !== "string") return;
      const imported = await importCreateSkillPackage({ kind: "file", path: picked });
      unclaimed = imported.packageId;
      const nextDraft = importedSkillDraft(imported);
      if (!mountedRef.current) return;
      releaseStaged();
      stagedPackageRef.current = unclaimed;
      unclaimed = null;
      setDraft(nextDraft);
      setViewMode("edit");
    } catch (reason) {
      if (mountedRef.current) setError(backendErrorMessage(reason));
    } finally {
      if (unclaimed) void discardCreateSkillImport(unclaimed).catch(() => undefined);
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleImportFolder = async () => {
    if (!isDesktopRuntime()) {
      toast.info("本地文件夹导入仅支持桌面端");
      return;
    }
    setBusy(true);
    setError("");
    let unclaimed: string | null = null;
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({
        title: "选择包含 SKILL.md 的技能文件夹",
        directory: true,
        multiple: false,
      });
      if (typeof picked !== "string") return;
      const imported = await importLocalSkillDirectory(picked);
      unclaimed = imported.packageId;
      const nextDraft = importedSkillDraft(imported);
      if (!mountedRef.current) return;
      releaseStaged();
      stagedPackageRef.current = unclaimed;
      unclaimed = null;
      setDraft(nextDraft);
      setViewMode("edit");
    } catch (reason) {
      if (mountedRef.current) setError(backendErrorMessage(reason));
    } finally {
      if (unclaimed) void discardCreateSkillImport(unclaimed).catch(() => undefined);
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleDownloadImport = async () => {
    const trimmed = downloadUrl.trim();
    if (!trimmed) return;
    if (!isDesktopRuntime()) {
      toast.info("直链下载仅支持桌面端");
      return;
    }
    setBusy(true);
    setError("");
    let unclaimed: string | null = null;
    try {
      const imported = await importCreateSkillPackage({ kind: "download", url: trimmed });
      unclaimed = imported.packageId;
      const nextDraft = importedSkillDraft(imported);
      if (!mountedRef.current) return;
      releaseStaged();
      stagedPackageRef.current = unclaimed;
      unclaimed = null;
      setDraft(nextDraft);
      setViewMode("edit");
    } catch (reason) {
      if (mountedRef.current) setError(backendErrorMessage(reason));
    } finally {
      if (unclaimed) void discardCreateSkillImport(unclaimed).catch(() => undefined);
      if (mountedRef.current) setBusy(false);
    }
  };

  const checked = draft ? v.safeParse(customAgentSkillSchema, draft) : null;
  const exists = draft ? existingIds.has(draft.id) : false;

  const handleSave = async (useAfterSave = false) => {
    if (!checked?.success) return;
    setBusy(true);
    setError("");
    const saved = checked.output;
    const claimed = stagedPackageRef.current === saved.packageId ? stagedPackageRef.current : null;
    if (claimed) stagedPackageRef.current = null;
    try {
      await onSave(saved, { useAfterSave });
      if (mountedRef.current) onClose();
    } catch (reason) {
      if (claimed && mountedRef.current) stagedPackageRef.current = claimed;
      if (mountedRef.current) setError(backendErrorMessage(reason));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const heading = draft
    ? exists
      ? "编辑技能"
      : "创建技能"
    : "导入技能";

  if (typeof document === "undefined") return null;

  return createPortal(
    <div className="home-skill-detail-layer">
      <button
        type="button"
        className="home-skill-detail-backdrop"
        aria-label="关闭弹窗"
        disabled={busy}
        onClick={onClose}
      />
      <section className="home-skill-editor" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="home-skill-editor__header">
          <h2 id={titleId}>{heading}</h2>
          <button type="button" className="home-skill-detail__close" aria-label="关闭弹窗" disabled={busy} onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        {!draft ? (
          <div className="home-skill-editor__import">
            <div className="home-skill-editor__import-tabs" role="tablist" aria-label="导入方式">
              <button
                type="button"
                role="tab"
                aria-selected={importTab === "file"}
                onClick={() => { setImportTab("file"); setError(""); }}
              >
                <Upload size={14} aria-hidden="true" />
                <span>.md / .zip 文件</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={importTab === "folder"}
                onClick={() => { setImportTab("folder"); setError(""); }}
              >
                <FolderInput size={14} aria-hidden="true" />
                <span>技能文件夹</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={importTab === "url"}
                onClick={() => { setImportTab("url"); setError(""); }}
              >
                <Link2 size={14} aria-hidden="true" />
                <span>HTTPS 直链</span>
              </button>
            </div>

            {importTab === "file" ? (
              <div className="home-skill-editor__import-panel">
                <p>选择单个 UTF-8 Markdown（`.md`）文件，或包含主 `SKILL.md` 及配套资源的 `.zip` 技能包。</p>
                <button type="button" className="home-skill-detail__add" disabled={busy} onClick={() => void handleImportFile()}>
                  {busy ? "正在读取…" : "选择文件"}
                </button>
              </div>
            ) : importTab === "folder" ? (
              <div className="home-skill-editor__import-panel">
                <p>选择包含主 `SKILL.md`（及可选 `references/`、`assets/` 子目录）的本地文件夹，系统会复制归档到本机技能库。</p>
                <button type="button" className="home-skill-detail__add" disabled={busy} onClick={() => void handleImportFolder()}>
                  {busy ? "正在导入…" : "选择文件夹"}
                </button>
              </div>
            ) : (
              <form
                className="home-skill-editor__import-panel"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleDownloadImport();
                }}
              >
                <p>输入指向 `.md` 文件或 `.zip` 技能包的 HTTPS 直链（或本机 HTTP 地址）。</p>
                <ImeInput
                  type="url"
                  required
                  value={downloadUrl}
                  onValueChange={setDownloadUrl}
                  placeholder="https://example.com/my-skill.zip"
                  aria-label="技能包直链"
                  disabled={busy}
                />
                <button type="submit" className="home-skill-detail__add" disabled={busy || !downloadUrl.trim()}>
                  {busy ? "正在下载…" : "下载并解析"}
                </button>
              </form>
            )}
          </div>
        ) : (
          <div className="home-skill-editor__body">
            <label className="home-skill-editor__field">
              <span className="home-skill-editor__label">
                <span>技能名称 <em>*</em></span>
                <small>{draft.name.length}/30</small>
              </span>
              <ImeInput
                required
                maxLength={30}
                value={draft.name}
                disabled={busy}
                placeholder={isLibTvSkillId(draft.id) ? "请输入技能名称" : "仅支持中英文、数字和短横线 -"}
                onValueChange={(name) => setDraft({ ...draft, name })}
              />
            </label>
            {draft.name && !isAgentSkillNameAllowed(draft.id, draft.name.trim()) ? (
              <p className="home-skill-editor__warn" role="status">技能名称含不支持的字符。</p>
            ) : null}

            <label className="home-skill-editor__field">
              <span className="home-skill-editor__label">
                <span>技能描述 <em>*</em></span>
                <small>{draft.description.length}/500</small>
              </span>
              <ImeTextarea
                required
                rows={2}
                maxLength={500}
                value={draft.description}
                disabled={busy}
                placeholder="简短描述这个技能的能力与适用场景"
                onValueChange={(description) => setDraft({ ...draft, description })}
              />
            </label>

            <div className="home-skill-editor__field">
              <div className="home-skill-editor__label">
                <span>技能内容（SKILL.md） <em>*</em></span>
                <small>{draft.instructions.length}/{agentSkillInstructionLimit(draft)}</small>
              </div>
              <div className="home-skill-editor__toolbar">
                <div className="home-skill-editor__formats">
                  {FORMAT_BUTTONS.map(([label, glyph, before, after]) => (
                    <button
                      key={label}
                      type="button"
                      aria-label={label}
                      data-tooltip={label}
                      disabled={busy || viewMode === "preview"}
                      onClick={() => applyFormat(before, after)}
                    >
                      {glyph}
                    </button>
                  ))}
                </div>
                <div className="home-skill-detail__mode-switch" role="group" aria-label="编辑与预览">
                  <button
                    type="button"
                    aria-label="编辑源码"
                    aria-pressed={viewMode === "edit"}
                    onClick={() => setViewMode("edit")}
                  >
                    <Code2 size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="预览 Markdown"
                    aria-pressed={viewMode === "preview"}
                    onClick={() => setViewMode("preview")}
                  >
                    <Eye size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
              {viewMode === "preview" ? (
                <div className="home-skill-editor__preview home-skill-detail__markdown">
                  <MarkdownView content={draft.instructions || "（暂无内容）"} />
                </div>
              ) : (
                <ImeTextarea
                  ref={editorRef}
                  required
                  className="home-skill-editor__textarea"
                  aria-label="技能内容"
                  maxLength={agentSkillInstructionLimit(draft)}
                  value={draft.instructions}
                  disabled={busy}
                  placeholder="编写该技能的工作流规则、输出结构、约束条件与参考文件路径…"
                  onValueChange={(instructions) => setDraft({ ...draft, instructions })}
                />
              )}
            </div>

            {draft.packageId && packageFiles ? (
              <details className="home-skill-editor__files">
                <summary>
                  <span>包内文件（{packageFiles.length}）</span>
                  {isDesktopRuntime() ? (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.preventDefault();
                        void revealLocalSkillPackage(draft.packageId!).catch((reason) => {
                          toast.error("无法打开技能目录", { description: backendErrorMessage(reason) });
                        });
                      }}
                    >
                      <FolderOpen size={13} aria-hidden="true" /> 打开目录
                    </button>
                  ) : null}
                </summary>
                <ul>
                  {packageFiles.map((filePath) => (
                    <li key={filePath}>{filePath}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        )}

        {error ? <p className="home-skill-editor__error" role="alert">{error}</p> : null}

        <footer className="home-skill-editor__footer">
          {draft && exists ? (
            <label className="home-skill-editor__toggle">
              <input
                type="checkbox"
                checked={draft.enabled}
                disabled={busy}
                onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
              />
              <span>启用该技能</span>
            </label>
          ) : <span />}
          <div className="home-skill-editor__footer-actions">
            {draft && exists && onEditInChat ? (
              <button
                type="button"
                className="home-skill-editor__btn"
                disabled={busy}
                onClick={() => {
                  onClose();
                  onEditInChat(draft);
                }}
              >
                在对话中编辑
              </button>
            ) : null}
            <button type="button" className="home-skill-editor__btn" disabled={busy} onClick={onClose}>
              取消
            </button>
            {draft ? (
              <>
                <button
                  type="button"
                  className="home-skill-editor__btn"
                  disabled={busy || !checked?.success}
                  onClick={() => void handleSave(false)}
                >
                  {busy ? "保存中…" : exists ? "保存" : "创建"}
                </button>
                <button
                  type="button"
                  className="home-skill-detail__add"
                  disabled={busy || !checked?.success || !draft.enabled}
                  onClick={() => void handleSave(true)}
                >
                  保存并使用
                </button>
              </>
            ) : null}
          </div>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
