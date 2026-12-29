import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { backendErrorMessage, liblibHistoryClient, liblibToolboxClient } from "../../lib/backend";
import { CANVAS_TOOLBOX_PRESETS, decodeTeamToolboxPreset, toolboxCover, type CanvasToolboxPreset } from "./canvasToolboxPresets";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import "./CanvasAllFeaturesDialog.css";

export function CanvasToolboxDialog({ onClose, onChoose, onOpenGroupPresets }: {
  readonly onClose: () => void;
  readonly onChoose: (preset: CanvasToolboxPreset) => Promise<boolean>;
  readonly onOpenGroupPresets: () => void;
}) {
  const titleId = useId();
  const [scope, setScope] = useState<"personal" | "team">("personal");
  const [teamId, setTeamId] = useState(() => localStorage.getItem("canvas-toolbox-team") ?? "");
  const [teamItems, setTeamItems] = useState<Awaited<ReturnType<typeof liblibToolboxClient.list>>["workflowList"]>([]);
  const [owner, setOwner] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const operation = useRef(false);
  const close = () => { if (!operation.current) onClose(); };
  const { ref, containerProps } = useModalFocusTrap({ active: true, onEscape: close });

  async function run(id: string, action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setPending(id);
    setIssue(null);
    try { await action(); }
    catch (error) { setIssue(backendErrorMessage(error)); }
    finally { operation.current = false; setPending(null); }
  }

  async function loadTeam(id: string, token: string) {
    await run("team", async () => {
      const team = Number(id);
      if (!Number.isSafeInteger(team) || team < 1) throw new Error("请输入有效的 LibTV 团队 ID。");
      setLoaded(false);
      setTeamItems([]);
      setOwner(null);
      if (token.trim()) await liblibHistoryClient.connect(token);
      const result = await liblibToolboxClient.list(team);
      setTeamItems(result.workflowList);
      setLoaded(true);
      try { localStorage.setItem("canvas-toolbox-team", String(team)); } catch { /* Team can still be used in this session. */ }
    });
  }

  async function choose(id: string, load: () => Promise<CanvasToolboxPreset>) {
    await run(id, async () => {
      if (await onChoose(await load())) onClose();
      else throw new Error("画布暂时无法应用这个工具箱。");
    });
  }

  const items = scope === "personal" ? CANVAS_TOOLBOX_PRESETS.map(preset => ({
    id: preset.id, name: preset.name, cover: toolboxCover(preset.id), load: async () => preset,
  })) : teamItems.filter(item => owner === null || item.ownerId === owner).map(item => ({
    id: item.uuid, name: item.name, cover: item.coverUrl ?? null, load: async () => {
      const reply = await liblibToolboxClient.detail(item.uuid);
      const { snapshotData } = "workflowDetail" in reply ? reply.workflowDetail : reply;
      return decodeTeamToolboxPreset(item.uuid, item.name, snapshotData);
    },
  }));
  const owners = [...new Set(teamItems.flatMap(item => item.ownerId == null ? [] : [item.ownerId]))];
  return createPortal(<div className="canvas-all-features-scrim" onClick={event => {
    if (event.target === event.currentTarget) close();
  }}>
    <section ref={ref} {...containerProps} className="canvas-all-features canvas-all-features--toolbox"
      role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header className="canvas-all-features__header">
        <h2 id={titleId}>工具箱</h2>
        <button type="button" className="canvas-all-features__close" aria-label="关闭工具箱" onClick={close} disabled={pending !== null}>
          <LibTVMediaIcon name="library-q4-close" size={16} />
        </button>
      </header>
      <div className="canvas-toolbox__scopes" aria-label="工具箱来源">
        <button type="button" disabled={pending !== null} onClick={onOpenGroupPresets}>我的节点组预设</button>
        <button type="button" aria-pressed={scope === "personal"} disabled={pending !== null} onClick={() => { setIssue(null); setScope("personal"); }}>我的工具箱</button>
        <button type="button" aria-pressed={scope === "team"} disabled={pending !== null} onClick={() => { setIssue(null); setScope("team"); }}>团队工具箱</button>
      </div>
      {scope === "team" ? <form className="canvas-toolbox__scopes" onSubmit={event => {
        event.preventDefault();
        const field = new FormData(event.currentTarget);
        const session = String(field.get("session") ?? "");
        event.currentTarget.reset();
        void loadTeam(teamId, session);
      }}>
        <input aria-label="LibTV 团队 ID" inputMode="numeric" placeholder="LibTV 团队 ID" value={teamId}
          onChange={event => { setTeamId(event.target.value); setLoaded(false); setTeamItems([]); setOwner(null); }} disabled={pending !== null} required />
        <input aria-label="LibTV 会话令牌" name="session" type="password" autoComplete="off" placeholder="LibTV 会话令牌（首次连接）" disabled={pending !== null} />
        <button type="submit" disabled={pending !== null}>{pending === "team" ? "正在读取…" : "读取团队工具箱"}</button>
      </form> : null}
      {scope === "team" && owners.length ? <div className="canvas-toolbox__scopes" aria-label="按成员筛选">
        <button type="button" aria-pressed={owner === null} onClick={() => setOwner(null)}>全部成员</button>
        {owners.map(id => <button type="button" key={id} aria-pressed={owner === id} onClick={() => setOwner(id)}>{id}</button>)}
      </div> : null}
      {issue ? <p className="canvas-toolbox__status" role="alert">{issue}</p> : null}
      {scope === "team" && loaded && !items.length ? <p className="canvas-toolbox__status" role="status">暂无工具箱</p> : null}
      <div className="canvas-toolbox__grid">
        {items.map(({ id, name, cover, load }) => {
          return <article key={id}>
            <button className="canvas-toolbox__cover" type="button" aria-label={`使用工具箱：${name}`}
              aria-busy={pending === id} disabled={pending !== null} onClick={() => void choose(id, load)}>
              {cover ? <img src={cover} alt="" loading="lazy" draggable={false} /> : null}
              <span className="canvas-toolbox__badge"><LibTVMediaIcon name="style-cube" size={14} /></span>
            </button>
            <div className="canvas-toolbox__caption" data-tooltip={name}>{pending === id ? "正在导入…" : name}</div>
          </article>;
        })}
      </div>
    </section>
  </div>, document.body);
}
