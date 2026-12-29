import { useEffect, useId, useRef, type ReactNode } from "react";
import { useEscapeHandler } from "../../components/escapeArbiter";

export function MarketingDialog({ title, close, children, wide = false }: {
  title: string; close: () => void; children: ReactNode; wide?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  useEscapeHandler({ canHandle: () => dialog.current?.open === true, handle: close });
  return <dialog ref={dialog} className="marketing-dialog" data-wide={wide || undefined} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="marketing-dialog__body">
      <header><h2 id={titleId}>{title}</h2><button type="button" onClick={close} aria-label="关闭">×</button></header>
      {children}
    </div>
  </dialog>;
}
