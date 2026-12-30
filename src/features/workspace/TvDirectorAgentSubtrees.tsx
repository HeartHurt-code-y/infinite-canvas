import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import {
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  FolderPlus,
  FolderOpen,
  Globe,
  Minimize2,
  Monitor,
  Plug,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import {
  backendErrorMessage,
  canvasMcpClient,
  isDesktopRuntime,
  type CanvasMcpInfo,
} from "../../lib/backend";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { toast } from "../../lib/toast";
import {
  DESKTOP_AGENT_HOT_PRESETS,
  type AgentClarificationQuestion,
  type AgentProjectPermissionRecord,
  type AgentQueuedCommandRecord,
} from "./agentLocalRuntime";
import type { DirectorSkill } from "./directorSkills";
import "./TvDirectorAgentSubtrees.css";

// ============================================================================
// 1. 运行中排队指令队列（对齐 LibTV ChatQueuedMessages + local_command_queue）
// ============================================================================

export function TvDirectorQueuedCommands({
  commands,
  onCancel,
  onPromoteSteer,
  onEdit,
}: {
  readonly commands: readonly AgentQueuedCommandRecord[];
  readonly onCancel: (commandId: string) => void;
  readonly onPromoteSteer: (commandId: string) => void;
  readonly onEdit: (commandId: string, nextText: string) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");

  if (commands.length === 0) return null;

  return (
    <section className="tv-director-queue" aria-label="排队等待执行的指令">
      <div className="tv-director-queue__head">
        <span>待执行队列 · {commands.length} 条</span>
        <small>当前轮次完成后将自动按序接续</small>
      </div>
      <ul className="tv-director-queue__list">
        {commands.map((cmd, index) => {
          const isEditing = editingId === cmd.commandId;
          return (
            <li key={cmd.commandId} className="tv-director-queue__item" data-origin={cmd.origin}>
              <span className="tv-director-queue__badge">
                {cmd.origin === "steer" ? "插话优先" : `#${index + 1}`}
              </span>
              {isEditing ? (
                <form
                  className="tv-director-queue__edit-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (editText.trim()) onEdit(cmd.commandId, editText.trim());
                    setEditingId(null);
                  }}
                >
                  <input
                    value={editText}
                    autoFocus
                    onChange={(event) => setEditText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setEditingId(null);
                    }}
                  />
                  <button type="submit" aria-label="保存修改">
                    <Check size={13} aria-hidden="true" />
                  </button>
                  <button type="button" aria-label="取消编辑" onClick={() => setEditingId(null)}>
                    <X size={13} aria-hidden="true" />
                  </button>
                </form>
              ) : (
                <>
                  <span className="tv-director-queue__text" title={cmd.displayContent}>
                    {cmd.displayContent}
                  </span>
                  <div className="tv-director-queue__actions">
                    {cmd.origin !== "steer" ? (
                      <button
                        type="button"
                        title="提升为优先插话"
                        aria-label="提升为优先插话"
                        onClick={() => onPromoteSteer(cmd.commandId)}
                      >
                        <Zap size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      title="编辑排队内容"
                      aria-label="编辑排队内容"
                      onClick={() => {
                        setEditingId(cmd.commandId);
                        setEditText(cmd.text);
                      }}
                    >
                      <Edit3 size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      title="取消此排队指令"
                      aria-label="取消此排队指令"
                      onClick={() => onCancel(cmd.commandId)}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                    </button>
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ============================================================================
// 2. 快捷 MCP 入口弹层（对齐 LibTV mcpQuickEntry*）
// ============================================================================

export function TvDirectorMcpQuickEntry({
  onClose,
}: {
  readonly onClose: () => void;
}) {
  const [info, setInfo] = useState<CanvasMcpInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const loadInfo = async () => {
    setLoading(true);
    setError(null);
    try {
      if (!isDesktopRuntime()) {
        setInfo({ running: false, url: null, error: "仅桌面端支持本地 MCP 服务" } as CanvasMcpInfo);
      } else {
        const next = await canvasMcpClient.info();
        setInfo(next);
      }
    } catch (failure) {
      setError(backendErrorMessage(failure));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInfo();
  }, []);

  const copyUrl = () => {
    if (!info?.url) return;
    void navigator.clipboard
      .writeText(info.url)
      .then(() => toast.success("已复制本地 MCP 地址"))
      .catch(() => toast.error("复制失败"));
  };

  const installCodex = async () => {
    setInstalling(true);
    try {
      await canvasMcpClient.installCodexPlugin();
      toast.success("已安装/更新 Codex MCP 插件");
    } catch (failure) {
      toast.error(backendErrorMessage(failure));
    } finally {
      setInstalling(false);
    }
  };

  const statusText = loading
    ? "检测中…"
    : error
      ? "读取失败"
      : info?.running
        ? "已连接"
        : "未启动";

  return (
    <div className="tv-director-mcp-popover" role="dialog" aria-label="快捷 MCP 服务管理">
      <div className="tv-director-mcp-popover__head">
        <div className="tv-director-mcp-popover__title">
          <Plug size={14} aria-hidden="true" />
          <strong>本地 MCP 服务</strong>
          <span
            className="tv-director-mcp-popover__status"
            data-state={loading ? "connecting" : info?.running ? "connected" : error ? "failed" : "disabled"}
          >
            {statusText}
          </span>
        </div>
        <div className="tv-director-mcp-popover__head-actions">
          <button type="button" aria-label="刷新 MCP 状态" onClick={() => void loadInfo()} disabled={loading}>
            <RefreshCw size={13} className={loading ? "is-spinning" : ""} aria-hidden="true" />
          </button>
          <button type="button" aria-label="关闭 MCP 面板" onClick={onClose}>
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      {error ? <p className="tv-director-mcp-popover__error">{error}</p> : null}
      {info?.error ? <p className="tv-director-mcp-popover__error">{info.error}</p> : null}

      <div className="tv-director-mcp-popover__body">
        <div className="tv-director-mcp-popover__item">
          <div>
            <strong>infinite-canvas-local</strong>
            <small>{info?.url ?? "等待本地画布 MCP 端口就绪"}</small>
          </div>
          {info?.url ? (
            <button type="button" onClick={copyUrl} aria-label="复制端点">
              <Copy size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <div className="tv-director-mcp-popover__item">
          <div>
            <strong>libtv-desktop-local（内置 14 工具）</strong>
            <small>文件读写/补丁 · FFmpeg 剪辑 · 镜头检测 · 字幕 · 灵感图</small>
          </div>
          <span className="tv-director-mcp-popover__status" data-state={isDesktopRuntime() ? "connected" : "disabled"}>
            {isDesktopRuntime() ? "就绪" : "仅桌面"}
          </span>
        </div>
      </div>

      {info?.running ? (
        <div className="tv-director-mcp-popover__footer">
          <button type="button" disabled={installing} onClick={() => void installCodex()}>
            {installing ? "正在配置…" : "一键配置 Codex 桌面插件"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

// ============================================================================
// 3. `/` 斜杠技能检索浮层（对齐 LibTV skillSlashSearch）
// ============================================================================

export function TvDirectorSlashSkillMenu({
  query,
  skills,
  activeIndex,
  onHover,
  onSelect,
  onClose,
  onImportLocal,
}: {
  readonly query: string;
  readonly skills: readonly DirectorSkill[];
  readonly activeIndex: number;
  readonly onHover: (index: number) => void;
  readonly onSelect: (skill: DirectorSkill) => void;
  readonly onClose: () => void;
  readonly onImportLocal?: (() => void) | undefined;
}) {
  return (
    <div className="tv-director-slash-menu" role="listbox" aria-label="斜杠检索 Skill">
      <div className="tv-director-slash-menu__head">
        <span>
          <Sparkles size={13} aria-hidden="true" /> 技能指令 {query ? `/${query}` : "/"}
        </span>
        <button type="button" aria-label="关闭技能列表" onClick={onClose}>
          <X size={12} aria-hidden="true" />
        </button>
      </div>
      {skills.length === 0 ? (
        <p className="tv-director-slash-menu__empty">未匹配到名称包含「{query}」的技能</p>
      ) : (
        <ul className="tv-director-slash-menu__list">
          {skills.map((skill, index) => (
            <li key={skill.id}>
              <button
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                className={index === activeIndex ? "is-active" : ""}
                onMouseEnter={() => onHover(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(skill)}
              >
                <strong>/{skill.name}</strong>
                {skill.description ? <small>{skill.description}</small> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="tv-director-slash-menu__foot">
        <span><kbd>↑ ↓</kbd> 切换</span>
        <span><kbd>Enter</kbd> 应用</span>
        <span><kbd>Esc</kbd> 关闭</span>
        {onImportLocal ? (
          <button
            type="button"
            className="tv-director-slash-menu__import"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onImportLocal}
          >
            <FolderPlus size={12} aria-hidden="true" /> 导入本机技能
          </button>
        ) : null}
      </div>
    </div>
  );
}

// ============================================================================
// 4. 可折叠思考链块（对齐 LibTV THINKING_* / REASONING_*）
// ============================================================================

export function TvDirectorReasoningBlock({
  reasoning,
  streaming = false,
}: {
  readonly reasoning: string;
  readonly streaming?: boolean;
}) {
  const [expanded, setExpanded] = useState(streaming);
  const trimmed = reasoning.trim();
  if (!trimmed) return null;

  return (
    <div className="tv-director-reasoning" data-streaming={streaming ? "true" : undefined}>
      <button
        type="button"
        className="tv-director-reasoning__toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <Brain size={13} aria-hidden="true" />
        <span>{streaming ? "正在深度思考…" : `思考过程 · ${trimmed.length} 字`}</span>
        <ChevronDown
          size={13}
          className={expanded ? "tv-director-reasoning__chevron is-open" : "tv-director-reasoning__chevron"}
          aria-hidden="true"
        />
      </button>
      {expanded ? <pre className="tv-director-reasoning__content">{trimmed}</pre> : null}
    </div>
  );
}

// ============================================================================
// 5. 多题交互问卷分页器（对齐 LibTV questionPager / yield）
// ============================================================================

export function TvDirectorQuestionPager({
  questions,
  onSubmit,
  onDismiss,
}: {
  readonly questions: readonly AgentClarificationQuestion[];
  readonly onSubmit: (formattedAnswer: string) => void;
  readonly onDismiss: () => void;
}) {
  const [page, setPage] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [customInputs, setCustomInputs] = useState<Record<string, string>>({});

  if (questions.length === 0) return null;
  const current = questions[Math.min(page, questions.length - 1)]!;
  const selected = answers[current.id] ?? [];
  const customValue = customInputs[current.id] ?? "";

  const toggleOption = (option: string) => {
    setAnswers((prev) => {
      const list = prev[current.id] ?? [];
      if (current.multiSelect) {
        const next = list.includes(option) ? list.filter((x) => x !== option) : [...list, option];
        return { ...prev, [current.id]: next };
      }
      return { ...prev, [current.id]: [option] };
    });
  };

  const canProceed =
    !current.required || selected.length > 0 || customValue.trim().length > 0;

  const submitAll = () => {
    const lines = questions.map((q, idx) => {
      const picked = answers[q.id] ?? [];
      const extra = customInputs[q.id]?.trim();
      const value = [...picked, ...(extra ? [extra] : [])].join("、") || "未指定";
      return `${idx + 1}. ${q.title}：${value}`;
    });
    onSubmit(`已补充需求确认：\n${lines.join("\n")}`);
  };

  return (
    <section className="tv-director-question-pager" aria-label="需求澄清问卷">
      <div className="tv-director-question-pager__head">
        <span>
          待确认问题 ({page + 1}/{questions.length})
          {current.required ? <em> *必答</em> : null}
        </span>
        <button type="button" aria-label="跳过问卷" onClick={onDismiss}>
          <X size={13} aria-hidden="true" />
        </button>
      </div>
      <strong className="tv-director-question-pager__title">{current.title}</strong>
      {current.description ? <small>{current.description}</small> : null}
      <div className="tv-director-question-pager__options">
        {current.options.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={selected.includes(option)}
            onClick={() => toggleOption(option)}
          >
            {option}
          </button>
        ))}
      </div>
      {current.allowCustom !== false ? (
        <input
          className="tv-director-question-pager__custom"
          placeholder="补充说明或自定义答案…"
          value={customValue}
          onChange={(event) =>
            setCustomInputs((prev) => ({ ...prev, [current.id]: event.target.value }))
          }
        />
      ) : null}
      <div className="tv-director-question-pager__footer">
        <button type="button" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
          <ChevronLeft size={13} aria-hidden="true" /> 上一题
        </button>
        {page < questions.length - 1 ? (
          <button
            type="button"
            className="is-primary"
            disabled={!canProceed}
            onClick={() => setPage((p) => Math.min(questions.length - 1, p + 1))}
          >
            下一题 <ChevronRight size={13} aria-hidden="true" />
          </button>
        ) : (
          <button type="button" className="is-primary" disabled={!canProceed} onClick={submitAll}>
            提交并继续执行
          </button>
        )}
      </div>
    </section>
  );
}

// ============================================================================
// 6. 桌面完全权限三项授权与用量预算弹窗（对齐 LibTV desktopPermissionFull*）
// ============================================================================

export function TvDirectorPermissionDialog({
  permission,
  onSave,
  onClose,
}: {
  readonly permission: AgentProjectPermissionRecord;
  readonly onSave: (next: {
    readonly policy: "ask" | "full_access";
    readonly allowFiles: boolean;
    readonly allowTerminal: boolean;
    readonly allowInternet: boolean;
    readonly budgetThreshold: number;
  }) => Promise<void>;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const trap = useModalFocusTrap({ active: true, onEscape: onClose });
  const [policy, setPolicy] = useState<"ask" | "full_access">(permission.policy);
  const [allowFiles, setAllowFiles] = useState(permission.allowFiles);
  const [allowTerminal, setAllowTerminal] = useState(permission.allowTerminal);
  const [allowInternet, setAllowInternet] = useState(permission.allowInternet);
  const [budgetThreshold, setBudgetThreshold] = useState(String(permission.budgetThreshold || ""));
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      const parsedBudget = Math.max(0, Math.round(Number(budgetThreshold) || 0));
      await onSave({ policy, allowFiles, allowTerminal, allowInternet, budgetThreshold: parsedBudget });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      className="tv-director-perm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={trap.ref}
        {...trap.containerProps}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="tv-director-perm-modal"
      >
        <header className="tv-director-perm-modal__head">
          <div className="tv-director-perm-modal__title">
            {policy === "full_access" ? (
              <ShieldAlert size={16} aria-hidden="true" />
            ) : (
              <ShieldCheck size={16} aria-hidden="true" />
            )}
            <h3 id={titleId}>项目 Agent 桌面权限与预算</h3>
          </div>
          <button type="button" aria-label="关闭" onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <p className="tv-director-perm-modal__intro">
          控制创作 Agent 在当前项目中的本机执行边界。开启完全授权前请确认以下三项能力范围：
        </p>

        <div className="tv-director-perm-modal__policy" role="radiogroup" aria-label="授权模式">
          <button
            type="button"
            role="radio"
            aria-checked={policy === "ask"}
            onClick={() => setPolicy("ask")}
          >
            <strong>逐次确认（推荐）</strong>
            <small>执行命令行、文件修改或外部应用前逐次弹出审批卡片</small>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={policy === "full_access"}
            onClick={() => setPolicy("full_access")}
          >
            <strong>项目完全授权</strong>
            <small>已勾选能力在本项目内自动放行，减少中断</small>
          </button>
        </div>

        <div className="tv-director-perm-modal__caps">
          <label>
            <input type="checkbox" checked={allowFiles} onChange={(e) => setAllowFiles(e.target.checked)} />
            <FolderOpen size={15} aria-hidden="true" />
            <div>
              <strong>本地文件与目录读写</strong>
              <small>读取剧本/媒体文件、执行安全原子补丁写入与镜头抽帧</small>
            </div>
          </label>
          <label>
            <input type="checkbox" checked={allowTerminal} onChange={(e) => setAllowTerminal(e.target.checked)} />
            <Terminal size={15} aria-hidden="true" />
            <div>
              <strong>终端命令与本地 CLI</strong>
              <small>运行 FFmpeg 批处理、飞书/GitHub CLI 及 Blender 脚本</small>
            </div>
          </label>
          <label>
            <input type="checkbox" checked={allowInternet} onChange={(e) => setAllowInternet(e.target.checked)} />
            <Globe size={15} aria-hidden="true" />
            <div>
              <strong>联网检索与外部访问</strong>
              <small>采集公共灵感参考图、调用远端 MCP 与打开外部网页</small>
            </div>
          </label>
        </div>

        <div className="tv-director-perm-modal__budget">
          <label htmlFor={`${titleId}-budget`}>本项目累计执行轮次/算力提醒阈值（0 表示关闭提醒）</label>
          <div className="tv-director-perm-modal__budget-row">
            <input
              id={`${titleId}-budget`}
              type="number"
              min={0}
              step={10}
              placeholder="例如 50"
              value={budgetThreshold}
              onChange={(e) => setBudgetThreshold(e.target.value)}
            />
            <span>当前累计：{permission.budgetSpent}</span>
          </div>
        </div>

        {policy === "full_access" ? (
          <p className="tv-director-perm-modal__risk" role="alert">
            风险提示：完全授权模式下，Agent 可直接读写项目相关本地文件并执行已允许的终端命令，请仅在受信任的工作区开启。
          </p>
        ) : null}

        <footer className="tv-director-perm-modal__foot">
          <button type="button" onClick={onClose}>取消</button>
          <button type="button" className="is-primary" disabled={saving} onClick={() => void handleSave()}>
            {saving ? "保存中…" : "确认保存策略"}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

// ============================================================================
// 7. 桌面端 5 大热门场景预设卡（对齐 LibTV agentPresets 85189）
// ============================================================================

export function TvDirectorDesktopHotPresets({
  onSelect,
}: {
  readonly onSelect: (preset: (typeof DESKTOP_AGENT_HOT_PRESETS)[number]) => void;
}) {
  return (
    <div className="tv-director-hot-presets" aria-label="桌面端热门创作预设">
      <div className="tv-director-hot-presets__label">桌面端快捷能力</div>
      <div className="tv-director-hot-presets__grid">
        {DESKTOP_AGENT_HOT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="tv-director-hot-presets__card"
            onClick={() => onSelect(preset)}
          >
            <span className="tv-director-hot-presets__tag">{preset.tag}</span>
            <strong>{preset.title}</strong>
          </button>
        ))}
      </div>
    </div>
  );
}

// ============================================================================
// 8. 上下文窗口用量条与一键压缩（对齐 LibTV contextWindowUsed / session-compact）
// ============================================================================

export function TvDirectorContextMeter({
  estimatedChars,
  turnCount,
  compacting,
  onCompact,
}: {
  readonly estimatedChars: number;
  readonly turnCount: number;
  readonly compacting: boolean;
  readonly onCompact: () => void;
}) {
  if (turnCount < 2) return null;
  // 按 ~120K 字符（约 60K–80K tokens）估算安全工作窗口占比
  const percent = Math.min(99, Math.max(1, Math.round((estimatedChars / 120_000) * 100)));
  const level = percent >= 85 ? "danger" : percent >= 65 ? "warn" : "normal";

  return (
    <div className="tv-director-context-meter" data-level={level} role="status" aria-label="上下文窗口用量">
      <div className="tv-director-context-meter__bar" aria-hidden="true">
        <span style={{ width: `${percent}%` }} />
      </div>
      <span className="tv-director-context-meter__text">
        {compacting ? "正在压缩上下文…" : `上下文已用 ${percent}% · ${turnCount} 轮`}
      </span>
      <button
        type="button"
        className="tv-director-context-meter__btn"
        disabled={compacting}
        onClick={onCompact}
      >
        <Minimize2 size={12} aria-hidden="true" />
        {compacting ? "压缩中" : "压缩上下文"}
      </button>
    </div>
  );
}

// ============================================================================
// 9. 流内 Computer Use / 浏览器运行预览条（对齐 LibTV computerUsePreview*）
// ============================================================================

export function TvDirectorComputerUseStrip({
  label,
  summary,
  running,
  previewImageUrl,
  onOpenPermissions,
}: {
  readonly label: string;
  readonly summary: string;
  readonly running: boolean;
  readonly previewImageUrl?: string | undefined;
  readonly onOpenPermissions: () => void;
}) {
  return (
    <div className="tv-director-cua-strip" data-running={running ? "true" : undefined} role="status">
      <div className="tv-director-cua-strip__head">
        <Monitor size={14} aria-hidden="true" />
        <strong>{label}</strong>
        <span className="tv-director-cua-strip__badge">{running ? "工作中" : "工作完成"}</span>
        <button type="button" className="tv-director-cua-strip__perm" onClick={onOpenPermissions}>
          权限设置
        </button>
      </div>
      <p className="tv-director-cua-strip__summary">{summary}</p>
      {previewImageUrl ? (
        <div className="tv-director-cua-strip__preview">
          <img src={previewImageUrl} alt={`${label} 实时画面`} loading="lazy" />
        </div>
      ) : null}
    </div>
  );
}
