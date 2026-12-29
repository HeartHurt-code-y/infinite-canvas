/*
 * 生成页左侧栏（对应原站的 `aside.sidebar`）。
 *
 * 实测规格：宽 240px、底色 #171717、内边距 14px 12px 12px、纵向 flex、gap 32px；
 * 主导航项高 36px、圆角 8px、内边距 0 8px、图标 24px + 文案 14px/22px 字重 500；
 * 分区标题（对话 / 画布）13px/20px、字重 400、色 rgba(255,255,255,.6)、圆角 6px。
 *
 */
import { useEffect, useState } from "react";
import appLogo from "../../assets/app-logo.png";
import type { CanvasDocumentSummary } from "../../lib/backend";
import { ErrorAlert } from "../../components/ErrorAlert";
import { Icon } from "../../components/Icon";
import { canvasDocumentRepository } from "../canvas/canvasDocumentRepository";
import { JimengIcon, type JimengIconName } from "./JimengIcon";
import { CREATE_NAV_ITEMS } from "./createPageModel";
import { conversationLabel, DEFAULT_CREATE_CONVERSATION_ID, type CreateConversation, type CreateConversations } from "./createConversations";

/**
 * 导航项 → 图标。
 *
 * 用原站原生的路径（`jimengIcons.ts`，从原站活体 DOM 抽取），
 * 不用项目通用的 Phosphor —— 形状不同一眼就看得出来。
 */
const NAV_ICONS: Record<string, JimengIconName> = {
  create: "navCreate",
  skills: "navExplore",
  tools: "navTools",
  asset: "navAsset",
};

export type CreatePage = "home" | "create" | "skills" | "tools" | "assets" | "boards" | "shortDrama" | "motion" | "marketing";

export interface CreateSidebarProps {
  /** 侧栏是否收起（收起后只留图标条）。 */
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly conversations: CreateConversations;
  readonly changesDisabled: boolean;
  readonly conversationError: { readonly label: string; readonly error: unknown } | null;
  readonly onNewConversation: () => void;
  readonly onSelectConversation: (id: string) => void;
  readonly onUpdateConversation: (id: string, change: Partial<Pick<CreateConversation, "title" | "pinned">>) => Promise<boolean>;
  readonly onDeleteConversation: (id: string) => Promise<boolean>;
  readonly onRestoreConversation: (id: string) => Promise<boolean>;
  readonly onNewCanvas: () => void;
  readonly onOpenCanvas: (id: string) => void;
  /** 打开资产和主体页面。 */
  readonly onOpenAssets: () => void;
  readonly onOpenHistory: () => void;
  readonly historyActive: boolean;
  readonly page: CreatePage;
  readonly onPageChange: (page: CreatePage) => void;
  readonly seedreamActive: boolean;
  readonly onOpenSeedream: () => void;
}

export function CreateSidebar({
  collapsed,
  onToggleCollapsed,
  conversations,
  changesDisabled,
  conversationError,
  onNewConversation,
  onSelectConversation,
  onUpdateConversation,
  onDeleteConversation,
  onRestoreConversation,
  onNewCanvas,
  onOpenCanvas,
  onOpenAssets,
  onOpenHistory,
  historyActive,
  page,
  onPageChange,
  seedreamActive,
  onOpenSeedream,
}: CreateSidebarProps) {
  /*
   * 「对话」「画布」是两个可折叠的分区（多级树的第二层）。
   *
   * 主导航始终提供全部画布，下面的两个分区用于切换最近的对话和画布。
   */
  const [sections, setSections] = useState({ chat: true, canvas: true });
  const [recentBoards, setRecentBoards] = useState<readonly CanvasDocumentSummary[]>([]);
  const [showMoreChats, setShowMoreChats] = useState(false);
  const [actionsId, setActionsId] = useState<string>();
  const [renamingId, setRenamingId] = useState<string>();
  const [draftName, setDraftName] = useState("");
  const [deleteId, setDeleteId] = useState<string>();
  const [trashOpen, setTrashOpen] = useState(false);
  const visibleConversations = conversations.items.filter(item => item.deletedAt === null);
  const deletedConversations = conversations.items.filter(item => item.deletedAt !== null);
  const orderedConversations = [
    ...visibleConversations.filter(item => item.pinned),
    ...visibleConversations.filter(item => !item.pinned),
  ];
  const shownConversations = showMoreChats ? orderedConversations : orderedConversations.slice(0, 5);
  const activeConversation = orderedConversations.find(item => item.id === conversations.active);
  if (!showMoreChats && activeConversation && !shownConversations.includes(activeConversation)) {
    shownConversations.push(activeConversation);
  }
  const toggleSection = (key: "chat" | "canvas"): void => {
    setSections((previous) => ({ ...previous, [key]: !previous[key] }));
  };
  useEffect(() => {
    if (collapsed || !sections.canvas) return;
    let request = 0;
    function refresh() {
      const sequence = ++request;
      void canvasDocumentRepository.list().then(items => {
        if (sequence === request) setRecentBoards([...items].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5));
      }).catch(() => {});
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => { request++; window.removeEventListener("focus", refresh); };
  }, [collapsed, sections.canvas, page]);

  return (
    <aside
      className="create-sidebar"
      aria-label="主导航"
      data-collapsed={collapsed ? "true" : "false"}
    >
      <div className="create-sidebar__header">
        <button type="button" className="create-sidebar__brand" aria-label="去首页" onClick={() => onPageChange("home")}>
          <img src={appLogo} alt="" className="create-sidebar__logo" width={40} height={40} />
          <span className="create-sidebar__wordmark">无限画布</span>
        </button>
        <button
          type="button"
          className="create-sidebar__toggle"
          aria-label={collapsed ? "展开侧边栏" : "收起侧边栏"}
          aria-expanded={!collapsed}
          onClick={onToggleCollapsed}
        >
          <JimengIcon name="sidebarCollapse" />
        </button>
      </div>

      <div className="create-sidebar__content">
        <nav className="create-sidebar__nav" aria-label="主功能">
          {CREATE_NAV_ITEMS.map((item) => {
            const icon = NAV_ICONS[item.id] ?? "navCreate";
            const destination = item.id;
            const active = !seedreamActive && (destination === "asset" ? page === "assets" && !historyActive
              : destination === "create" ? page === "home" || page === "create" : destination === page);
            const onClick = destination === "asset" ? onOpenAssets : () => onPageChange(destination === "create" ? "home" : destination);
            return (
              <button
                key={item.id}
                type="button"
                className="create-sidebar__nav-item"
                aria-label={item.label}
                data-nav-item={destination}
                aria-current={active ? "page" : undefined}
                data-enabled="true"
                onClick={onClick}
              >
                {destination === "boards" ? <Icon name="bounding-box" className="create-sidebar__nav-icon" aria-hidden="true" />
                  : <JimengIcon name={icon} className="create-sidebar__nav-icon" />}
                <span className="create-sidebar__nav-label">{item.label}</span>
              </button>
            );
          })}
          <button type="button" className="create-sidebar__nav-item" aria-label="生成历史"
            aria-current={historyActive ? "page" : undefined} onClick={onOpenHistory}>
            <Icon name="clock" className="create-sidebar__nav-icon" aria-hidden="true" />
            <span className="create-sidebar__nav-label">生成历史</span>
          </button>
        </nav>

        <div className="seedream55-nav">
          <button type="button" className="create-sidebar__nav-item" aria-label="Seedream 5.5"
            aria-current={seedreamActive ? "page" : undefined} onClick={onOpenSeedream}>
            <JimengIcon name="creationTypeImage" className="create-sidebar__nav-icon" />
            <span className="create-sidebar__nav-label">Seedream 5.5</span>
          </button>
        </div>

        <nav className="create-short-drama-nav" aria-label="工作室">
          <button type="button" className="create-sidebar__nav-item" aria-label="短剧工作室"
            aria-current={page === "shortDrama" ? "page" : undefined} onClick={() => onPageChange("shortDrama")}>
            <JimengIcon name="navShortDrama" className="create-sidebar__nav-icon" />
            <span className="create-sidebar__nav-label">短剧工作室</span>
          </button>
          <button type="button" className="create-sidebar__nav-item" aria-label="动效工作室"
            aria-current={page === "motion" ? "page" : undefined} onClick={() => onPageChange("motion")}>
            <JimengIcon name="navMotionStudio" className="create-sidebar__nav-icon" />
            <span className="create-sidebar__nav-label">动效工作室</span>
          </button>
          <button type="button" className="create-sidebar__nav-item" aria-label="营销工作室"
            aria-current={page === "marketing" ? "page" : undefined} onClick={() => onPageChange("marketing")}>
            <JimengIcon name="navMarketingStudio" className="create-sidebar__nav-icon" />
            <span className="create-sidebar__nav-label">营销工作室</span>
          </button>
        </nav>

        <div className="create-sidebar__projects">
          <div className="create-sidebar__section-row">
            <button type="button" className="create-sidebar__section" aria-expanded={sections.chat}
              onClick={() => toggleSection("chat")}>对话</button>
            <div className="create-sidebar__section-actions">
              <button type="button" aria-label="新建对话" data-tooltip="新建对话" disabled={changesDisabled}
                onClick={onNewConversation}><JimengIcon name="newChat" /></button>
            </div>
          </div>
          {sections.chat ? (
            <div className="create-sidebar__conversations">
              <button type="button" className="create-sidebar__conversation"
                aria-current={page === "create" && !seedreamActive && conversations.active === DEFAULT_CREATE_CONVERSATION_ID ? "page" : undefined}
                onClick={() => onSelectConversation(DEFAULT_CREATE_CONVERSATION_ID)}>
                <span className="create-sidebar__conversation-thumb" aria-hidden="true">
                  <JimengIcon name="defaultConversation" size="100%" />
                </span>
                <span className="create-sidebar__conversation-name">默认创作</span>
              </button>
              {shownConversations.map(item => {
                const title = conversationLabel(item);
                const active = page === "create" && !seedreamActive && conversations.active === item.id;
                return <div key={item.id} className="create-sidebar__conversation-entry">
                  {renamingId === item.id ? <form aria-label="重命名对话" onSubmit={event => {
                    event.preventDefault();
                    const name = draftName.trim();
                    if (name) void onUpdateConversation(item.id, { title: name }).then(saved => {
                      if (saved) setRenamingId(undefined);
                    });
                  }}>
                    <input aria-label="对话名称" autoFocus value={draftName} maxLength={80}
                      onChange={event => setDraftName(event.currentTarget.value)}
                      onKeyDown={event => {
                        if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                          event.stopPropagation();
                          setRenamingId(undefined);
                        }
                      }} />
                    <div className="create-sidebar__conversation-actions">
                      <button type="submit" disabled={changesDisabled || !draftName.trim()}>保存</button>
                      <button type="button" onClick={() => setRenamingId(undefined)}>取消</button>
                    </div>
                  </form> : <>
                    <div className="create-sidebar__conversation-row" data-active={active}>
                      <button type="button" className="create-sidebar__conversation"
                        aria-current={active ? "page" : undefined} disabled={changesDisabled && !active}
                        onClick={() => onSelectConversation(item.id)}>
                        <span className="create-sidebar__conversation-thumb" aria-hidden="true">
                          <JimengIcon name="newChat" size="0.875rem" />
                        </span>
                        <span className="create-sidebar__conversation-name">{title}</span>
                        {item.pinned && <small className="create-sidebar__conversation-pin">置顶</small>}
                      </button>
                      <button type="button" className="create-sidebar__conversation-more" aria-label={`${title}的更多操作`}
                        aria-expanded={actionsId === item.id} onClick={() => setActionsId(actionsId === item.id ? undefined : item.id)}>
                        <Icon name="dots-three-vertical" size="sm" />
                      </button>
                    </div>
                    {actionsId === item.id && <div className="create-sidebar__conversation-actions">
                      <button type="button" disabled={changesDisabled} onClick={() => {
                        void onUpdateConversation(item.id, { pinned: !item.pinned }).then(saved => {
                          if (saved) setActionsId(undefined);
                        });
                      }}>{item.pinned ? "取消置顶" : "置顶"}</button>
                      <button type="button" onClick={() => {
                        setDraftName(item.title ?? "");
                        setRenamingId(item.id);
                        setActionsId(undefined);
                      }}>重命名</button>
                      <button type="button" disabled={changesDisabled} onClick={() => {
                        setDeleteId(item.id);
                        setActionsId(undefined);
                      }}>删除</button>
                    </div>}
                    {deleteId === item.id && <div role="group" aria-label={`删除 ${title}`} className="create-sidebar__conversation-actions">
                      <button type="button" disabled={changesDisabled} onClick={() => {
                        void onDeleteConversation(item.id).then(saved => { if (saved) setDeleteId(undefined); });
                      }}>确认删除</button>
                      <button type="button" onClick={() => setDeleteId(undefined)}>取消</button>
                    </div>}
                  </>}
                </div>;
              })}
              {(showMoreChats || orderedConversations.length > shownConversations.length) && <button type="button" className="create-sidebar__sub-action"
                aria-expanded={showMoreChats} onClick={() => setShowMoreChats(value => !value)}>
                {showMoreChats ? "收起对话" : "更多对话"}
              </button>}
              {deletedConversations.length > 0 && <>
                <button type="button" className="create-sidebar__sub-action" aria-expanded={trashOpen}
                  onClick={() => setTrashOpen(!trashOpen)}>已删除对话</button>
                {trashOpen && deletedConversations.map(item => <div className="create-sidebar__conversation-actions create-sidebar__conversation-restore" key={item.id}>
                  <span className="create-sidebar__conversation-name" title={conversationLabel(item)}>{conversationLabel(item)}</span>
                  <button type="button" disabled={changesDisabled} onClick={() => void onRestoreConversation(item.id)}>恢复</button>
                </div>)}
              </>}
              {conversationError && <ErrorAlert label={conversationError.label} error={conversationError.error} />}
            </div>
          ) : null}

        </div>
        <div className="create-sidebar__projects">
          <div className="create-sidebar__section-row">
            <button type="button" className="create-sidebar__section" aria-expanded={sections.canvas}
              onClick={() => toggleSection("canvas")}>最近画布</button>
            {sections.canvas && <div className="create-sidebar__section-actions">
              <button type="button" aria-label="新建画布" data-tooltip="新建画布" onClick={onNewCanvas}>
                <JimengIcon name="canvasNew" />
              </button>
            </div>}
          </div>
          {sections.canvas && recentBoards.length > 0 && <div className="create-sidebar__conversations">
            {recentBoards.map(board => <button key={board.id} type="button" className="create-sidebar__conversation"
              title={board.title} onClick={() => onOpenCanvas(board.id)}>
              <span className="create-sidebar__conversation-thumb" aria-hidden="true"><Icon name="bounding-box" size="xs" /></span>
              <span className="create-sidebar__conversation-name">{board.title}</span>
            </button>)}
          </div>}
        </div>
      </div>
    </aside>
  );
}
