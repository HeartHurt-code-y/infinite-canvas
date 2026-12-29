import { useId, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import type { AssetLibrarySource } from "./workspaceModel";

export type AssetLibraryView = "saved" | "uploads" | "history";

const VIEWS = [
  { id: "history", label: "生成历史", icon: "library-q4-history" },
  { id: "saved", label: "我保存的", icon: "library-q4-saved" },
  { id: "uploads", label: "我上传的", icon: "library-q4-upload" },
] as const;

export function CanvasAssetLibraryDialog({ view, projectOnly, source, onViewChange, onScopeChange, onSourceChange, onClose, inline, header, children }: {
  readonly view: AssetLibraryView;
  readonly projectOnly: boolean;
  readonly source: AssetLibrarySource;
  readonly onViewChange: (view: AssetLibraryView) => void;
  readonly onScopeChange: (projectOnly: boolean) => void;
  readonly onSourceChange: (source: AssetLibrarySource) => void;
  readonly onClose: () => void;
  readonly inline?: boolean | undefined;
  readonly header?: ReactNode;
  readonly children: ReactNode;
}) {
  const titleId = useId();
  const { ref, containerProps } = useModalFocusTrap({ active: !inline, onEscape: onClose });
  const panel = (
    <section ref={inline ? undefined : ref} {...(inline ? {} : containerProps)}
      className={inline ? "canvas-asset-library canvas-asset-library--inline" : "canvas-asset-library"}
      role={inline ? undefined : "dialog"} aria-modal={inline ? undefined : true}
      aria-label={inline ? "浏览资产库" : undefined} aria-labelledby={inline ? undefined : titleId}>
      <nav className="canvas-asset-library__sources" role={inline ? "tablist" : undefined} aria-label={inline ? "资产库" : "资产来源"}>
        {!inline ? <h2 id={titleId}>资产库</h2> : null}
        {VIEWS.map(({ id, label, icon }, index) => <button key={id} id={titleId + id} type="button"
          role={inline ? "tab" : undefined} tabIndex={inline && view !== id ? -1 : undefined}
          aria-pressed={inline ? undefined : view === id} aria-selected={inline ? view === id : undefined}
          aria-controls={inline ? titleId + "panel" : undefined}
          onKeyDown={inline ? (event) => {
            const offset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            if (!offset) return;
            const next = VIEWS[(index + offset + VIEWS.length) % VIEWS.length];
            if (!next) return;
            event.preventDefault();
            onViewChange(next.id);
            document.getElementById(titleId + next.id)?.focus();
          } : undefined} onClick={() => onViewChange(id)}>
          <span className="canvas-asset-library__source-icon"><LibTVMediaIcon name={icon} /></span>
          <span className="canvas-asset-library__source-label">{label}</span>
        </button>)}
      </nav>
      <div className="canvas-asset-library__main" role={inline ? "tabpanel" : undefined}
        id={inline ? titleId + "panel" : undefined} aria-labelledby={inline ? titleId + view : undefined}>
        {header ?? <header className="canvas-asset-library__header">
          {view !== "saved" ? <div className="canvas-asset-library__scope" role="group"
            aria-label={view === "history" ? "生成历史范围" : "上传素材范围"}>
            <button type="button" aria-pressed={projectOnly} onClick={() => onScopeChange(true)}>本项目</button>
            <button type="button" aria-pressed={!projectOnly} onClick={() => onScopeChange(false)}>全部项目</button>
          </div> : <div className="canvas-asset-library__scope" role="group" aria-label="收藏资产来源">
            <button type="button" aria-pressed={source === "local"} onClick={() => onSourceChange("local")}>个人资产</button>
            <button type="button" aria-pressed={source === "cloud"} onClick={() => onSourceChange("cloud")}>云端素材库</button>
          </div>}
          {!inline ? <button type="button" className="canvas-asset-library__close" aria-label="关闭资产库" onClick={onClose}>
            <LibTVMediaIcon name="library-q4-close" />
          </button> : null}
        </header>}
        {children}
      </div>
    </section>
  );
  return inline ? panel : createPortal(<div className="canvas-asset-library__backdrop" onClick={event => {
    if (event.target === event.currentTarget) onClose();
  }}>{panel}</div>, document.body);
}
