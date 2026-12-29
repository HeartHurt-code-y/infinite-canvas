import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CanvasSelect } from "../../components/CanvasSelect";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import {
  AGENT_NOTIFICATION_OPTIONS,
  isAgentCompletionNotification,
} from "../../lib/agentNotification";
import type { AgentCompletionNotification } from "../../lib/backend";
import { LibTVMediaIcon } from "./LibTVMediaIcon";

export function TvDirectorScreenplaySettings({ automatic, notification, onClose, onSave }: {
  readonly automatic: boolean;
  readonly notification?: AgentCompletionNotification | undefined;
  readonly onClose: () => void;
  readonly onSave: (automatic: boolean, notification: AgentCompletionNotification | undefined) => void;
}) {
  const id = useId();
  const close = useRef<HTMLButtonElement>(null);
  const trap = useModalFocusTrap({ active: true, initialFocusRef: close, onEscape: onClose });
  const [enabled, setEnabled] = useState(automatic);
  const [completion, setCompletion] = useState(notification);
  return createPortal(
    <div className="tv-screenplay-settings-backdrop" onPointerDown={event => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="tv-screenplay-settings" ref={trap.ref} {...trap.containerProps} role="dialog" aria-modal="true" aria-labelledby={id}>
        <header><h2 id={id}>TV Director 全局设置</h2>
          <button type="button" ref={close} aria-label="关闭" onClick={onClose}><LibTVMediaIcon name="close" size={16} /></button>
        </header>
        <div className="tv-screenplay-settings__row">
          <div><p>自动生成图片/视频/音频/剧本</p><small>开启后无需逐次确认，直接提交生成任务</small></div>
          <button className="tv-screenplay-settings__switch" type="button" role="switch" aria-label="自动生成图片/视频/音频/剧本"
            aria-checked={enabled} onClick={() => setEnabled(!enabled)} />
        </div>
        {completion !== undefined ? <div className="tv-screenplay-settings__row">
          <div><p>完成通知</p><small>创作Agent回复完成后，按所选方式提醒</small></div>
          <CanvasSelect ariaLabel="完成通知" value={completion} options={AGENT_NOTIFICATION_OPTIONS}
            onChange={value => { if (isAgentCompletionNotification(value)) setCompletion(value); }} />
        </div> : null}
        <footer>
          <button type="button" onClick={onClose}>取消</button>
          <button type="button" onClick={() => onSave(enabled, completion)}>完成</button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
