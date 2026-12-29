import { useId, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import "./CanvasToolDialog.css";

export function CanvasToolDialog({ title, busy = false, wide = false, onClose, children }: {
  readonly title: string;
  readonly busy?: boolean;
  readonly wide?: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const titleId = useId();
  const { ref, containerProps } = useModalFocusTrap({ active: true, onEscape: () => { if (!busy) onClose(); } });
  return createPortal(<div className="canvas-tool-backdrop">
    <section ref={ref} {...containerProps} className="canvas-tool-dialog" data-wide={wide || undefined}
      role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy || undefined}>
      <header className="canvas-tool-dialog__header">
        <h2 id={titleId}>{title}</h2>
        <button type="button" aria-label={"关闭" + title} disabled={busy} onClick={onClose}><X size={18} aria-hidden /></button>
      </header>
      <div className="canvas-tool-dialog__body">{children}</div>
    </section>
  </div>, document.body);
}
