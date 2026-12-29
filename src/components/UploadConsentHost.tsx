import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { backendErrorMessage } from "../lib/backend";
import { formatRawBackendError, frontendLog } from "../lib/ipc";
import { toast } from "../lib/toast";
import {
  getActiveUploadConsentPrompt,
  resolveActiveUploadConsent,
  subscribeUploadConsentPrompt,
  type UploadConsentDecision,
} from "../lib/uploadConsent";
import { useModalFocusTrap } from "./useModalFocusTrap";
import "./UploadConsentHost.css";

/** 全局上传授权弹窗：拦截所有把本地文件发送给模型服务的请求。 */
export function UploadConsentHost() {
  const request = useSyncExternalStore(
    subscribeUploadConsentPrompt,
    getActiveUploadConsentPrompt,
    () => null,
  );
  const titleId = useId();
  const [busy, setBusy] = useState<UploadConsentDecision | null>(null);

  useEffect(() => {
    setBusy(null);
  }, [request?.id]);

  const decide = async (decision: UploadConsentDecision) => {
    if (!request || busy) return;
    setBusy(decision);
    try {
      const result = await resolveActiveUploadConsent(decision);
      if (result.error !== undefined) {
        frontendLog("error", `[upload-consent] 保存授权失败：${formatRawBackendError(result.error)}`);
        toast.error("保存上传授权失败", { description: backendErrorMessage(result.error) });
      }
    } finally {
      setBusy(null);
    }
  };

  const { ref: dialogRef, containerProps } = useModalFocusTrap({
    active: request !== null,
    onEscape: () => {
      if (!busy) void decide("deny");
    },
  });

  if (!request) return null;

  return createPortal(
    <div className="upload-consent-backdrop" role="presentation">
      <div
        ref={dialogRef}
        {...containerProps}
        className="upload-consent-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="upload-consent-dialog__header">
          <h2 id={titleId}>允许上传本地文件？</h2>
          <button
            type="button"
            className="upload-consent-dialog__close"
            aria-label="取消上传"
            disabled={busy !== null}
            onClick={() => {
              void decide("deny");
            }}
          >
            ×
          </button>
        </header>
        <div className="upload-consent-dialog__body">
          <p>
            本次操作包含 {request.files.length} 个本地文件。继续后，它们可能被读取并发送给当前配置的模型服务商以完成创作。
          </p>
          <ul className="upload-consent-dialog__files">
            {request.files.map((file, index) => (
              <li key={`${index}-${file.localPath ?? file.displayName}`}>{file.displayName}</li>
            ))}
          </ul>
          <p className="upload-consent-dialog__hint">
            可随时在「设置 → 操作电脑 → 自动允许上传本地文件」中关闭全局自动上传；项目级授权可在同一处清除。
          </p>
        </div>
        <footer className="upload-consent-dialog__footer">
          <button
            type="button"
            className="upload-consent-dialog__secondary"
            disabled={busy !== null}
            onClick={() => {
              void decide("deny");
            }}
          >
            取消
          </button>
          <div className="upload-consent-dialog__actions">
            <button
              type="button"
              className="upload-consent-dialog__secondary"
              disabled={busy !== null}
              onClick={() => {
                void decide("once");
              }}
            >
              {busy === "once" ? "处理中…" : "仅本次允许"}
            </button>
            {request.projectId ? (
              <button
                type="button"
                className="upload-consent-dialog__secondary"
                disabled={busy !== null}
                onClick={() => {
                  void decide("project");
                }}
              >
                {busy === "project" ? "保存中…" : "本项目始终允许"}
              </button>
            ) : null}
            <button
              type="button"
              className="upload-consent-dialog__primary"
              disabled={busy !== null}
              onClick={() => {
                void decide("global");
              }}
            >
              {busy === "global" ? "保存中…" : "始终允许"}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
