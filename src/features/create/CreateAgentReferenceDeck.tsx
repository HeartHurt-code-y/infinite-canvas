import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/Icon";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { agentReferencePreview } from "./CreateAgentReferenceMenu";
import { CreateReferenceImage } from "./CreateReferenceImage";
import type { AgentReferenceOption } from "./createAgentPromptDraft";
import { useCreateFloatingLayerAnchor, useDismissOnOutside } from "./useFloatingLayerAnchor";

export function CreateAgentReferenceDeck({ options, onInsert, onMove, onReplace, onRemove, onUpload }: {
  readonly options: readonly AgentReferenceOption[];
  readonly onInsert: (option: AgentReferenceOption) => void;
  readonly onMove: (fromId: string, toId: string) => void;
  readonly onReplace: (resourceId: string, source: "file" | "library") => void;
  readonly onRemove: (resourceId: string) => void;
  readonly onUpload: () => void;
}) {
  const draggingId = useRef<string | null>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeIndex = options.findIndex(option => option.resourceId === activeId);
  const active = options[activeIndex];
  const open = active !== undefined;
  const close = useCallback(() => setActiveId(null), []);
  const { ref, layerId } = useCreateFloatingLayerAnchor<HTMLDivElement>({
    open, anchorRef, minWidth: 180, maxWidth: 220, maxHeight: 240, preferAbove: true, fitContent: true,
  });
  useDismissOnOutside(open, ref, anchorRef, close, layerId);
  useEscapeHandler({ canHandle: () => open, handle: () => { close(); anchorRef.current?.focus(); } }, open);
  useLayoutEffect(() => {
    if (open) ref.current?.querySelector("button")?.focus();
  }, [activeId, open, ref]);

  return <div className="create-agent-dock__references" data-populated={options.length > 0 || undefined}>
    {options.map(option => {
      const { reference, resourceId, label } = option;
      const src = agentReferencePreview(reference);
      return <div key={resourceId} className="create-agent-reference" draggable={options.length > 1}
        onDragStart={event => {
          draggingId.current = resourceId;
          close();
          event.dataTransfer.setData("application/x-infinite-canvas-agent-reference", "move");
          event.dataTransfer.effectAllowed = "move";
        }}
        onDragEnd={() => { draggingId.current = null; }}
        onDragOver={event => {
          if (!draggingId.current || draggingId.current === resourceId) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        }}
        onDrop={event => {
          const fromId = draggingId.current;
          if (!fromId || fromId === resourceId) return;
          event.preventDefault();
          event.stopPropagation();
          draggingId.current = null;
          onMove(fromId, resourceId);
        }}>
        <button type="button" className="create-agent-reference__insert"
          aria-label={`插入引用 ${label} ${reference.name}`}
          data-tooltip={`引用 ${label} · ${reference.name}`} onClick={() => onInsert(option)}>
          {src && reference.mediaType === "video" ? (
            <video className="create-agent-reference__media" src={src} preload="metadata" muted draggable={false} />
          ) : reference.mediaType === "image" ? (
            <CreateReferenceImage
              reference={reference}
              className="create-agent-reference__media"
              emptyClassName="create-agent-reference__media create-agent-reference__media--empty"
              iconSize="xs"
            />
          ) : (
            <span className="create-agent-reference__media create-agent-reference__media--empty" aria-hidden="true">
              <Icon name={reference.mediaType === "audio" ? "waveform" : "image-square"} size="xs" />
            </span>
          )}
        </button>
        <button type="button" className="create-agent-reference__remove"
          aria-label={`移除参考 ${reference.name}`} onClick={() => onRemove(resourceId)}>
          <Icon name="x" size="2xs" aria-hidden="true" />
        </button>
        <button type="button" className="create-agent-reference__actions"
          aria-label={`参考素材操作 ${reference.name}`} aria-haspopup="dialog"
          aria-expanded={activeId === resourceId} onClick={event => {
            anchorRef.current = event.currentTarget;
            setActiveId(previous => previous === resourceId ? null : resourceId);
          }}>
          <Icon name="dots-three-vertical" size="2xs" aria-hidden="true" />
        </button>
      </div>;
    })}
    <button type="button" className="create-agent-reference-upload" aria-label="上传参考" onClick={onUpload}>
      <Icon name="plus" size="sm" aria-hidden="true" />
    </button>
    {active && createPortal(<div ref={ref} className="create-agent-reference__action-list" role="dialog"
      aria-label={`参考素材操作 ${active.reference.name}`}>
      <button type="button" onClick={() => { close(); onReplace(active.resourceId, "file"); }}>用本地文件替换</button>
      <button type="button" onClick={() => { close(); onReplace(active.resourceId, "library"); }}>从素材库替换</button>
      {[-1, 1].map(direction => {
        const target = options[activeIndex + direction];
        return <button type="button" key={direction} disabled={!target} onClick={() => {
          if (target) onMove(active.resourceId, target.resourceId);
          close();
          anchorRef.current?.focus();
        }}>{direction < 0 ? "向左移动" : "向右移动"}</button>;
      })}
    </div>, document.body)}
  </div>;
}

