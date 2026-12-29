import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function ScriptReviewDialog({ title, onClose, children, actions }: {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly actions: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(<dialog ref={ref} className="canvas-script-editor canvas-script-batch-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="canvas-script-batch-dialog__header">
      <h3 id={titleId}>{title}</h3>
      <button type="button" onClick={onClose}>关闭</button>
    </header>
    <div className="canvas-script-batch-dialog__body">{children}</div>
    <footer className="canvas-script-batch-dialog__footer">
      <button type="button" onClick={onClose}>取消</button>
      {actions}
    </footer>
  </dialog>, document.body);
}
