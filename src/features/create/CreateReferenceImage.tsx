import { convertFileSrc } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon, type IconName, type IconSize } from "../../components/Icon";
import { generationClient, isDesktopRuntime, refreshMediaUrlWithStagingFallback, toMediaSrc } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import type { CreateReference } from "./useCreateSession";

/**
 * 解析创作参考素材的初始预览地址（同步路径）：
 * - `local_file` 走本机文件协议；
 * - `local_base64_asset` 缺 `previewUrl` 时直接走 `localbase64` 协议（如「重新编辑」还原）；
 * - `asset` 统一走 `assetproxy`（即使缺 `previewUrl` 也能按 `assetId` 走本地代理/触发续签）；
 * - `local_result` 如有本地路径优先使用，缺失时由组件异步回查任务落盘路径。
 */
export function resolveCreateReferenceSrc(reference: CreateReference | undefined): string | null {
  if (!reference) return null;
  if (reference.kind === "local_file") {
    return reference.path ? toMediaSrc(reference.path) : (reference.previewUrl ?? null);
  }
  if (reference.kind === "local_base64_asset") {
    if (reference.previewUrl) return reference.previewUrl;
    if (reference.assetId && isDesktopRuntime()) return convertFileSrc(reference.assetId, "localbase64");
    return null;
  }
  if (reference.kind === "asset") {
    return toMediaProxyUrl(reference.previewUrl, { assetId: reference.assetId ?? null });
  }
  if (reference.path) return toMediaSrc(reference.path);
  return reference.previewUrl ?? null;
}

export function CreateReferenceImage({ reference, fallback = "image-square", className, emptyClassName, iconSize = "lg" }: {
  readonly reference: CreateReference | undefined;
  readonly fallback?: IconName;
  readonly className?: string;
  readonly emptyClassName?: string;
  readonly iconSize?: IconSize;
}) {
  // A different reference (including a new preview from the list) gets its own retry.
  const key = JSON.stringify([reference?.kind, reference?.providerConnectionId, reference?.assetId,
    reference?.path, reference?.previewUrl, reference?.generationTaskId, reference?.resultIndex]);
  return <ReferenceImage key={key} reference={reference} fallback={fallback} className={className}
    emptyClassName={emptyClassName} iconSize={iconSize} />;
}

function ReferenceImage({ reference, fallback, className, emptyClassName, iconSize }: {
  readonly reference: CreateReference | undefined;
  readonly fallback: IconName;
  readonly className?: string | undefined;
  readonly emptyClassName?: string | undefined;
  readonly iconSize: IconSize;
}) {
  const [renewed, setRenewed] = useState<string | null>();
  const attempted = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const assetId = reference?.assetId;
  const initial = resolveCreateReferenceSrc(reference);
  const src = renewed === undefined ? initial : renewed;

  const recover = useCallback(() => {
    if (renewed !== undefined || !reference || !assetId) {
      setRenewed(null);
      return;
    }
    if (attempted.current) return;
    attempted.current = true;
    const source = reference.kind === "asset" ? "cloud" : "local";
    void refreshMediaUrlWithStagingFallback(
      { id: assetId, source, providerConnectionId: reference.providerConnectionId }, "image", reference.previewUrl,
    ).then(url => {
      if (!mounted.current) return;
      if (!url) {
        setRenewed(null);
        return;
      }
      if (reference.kind === "local_base64_asset"
        && (/^(?:localbase64|data):/i.test(url) || /^https?:\/\/localbase64\.localhost\//i.test(url))) {
        setRenewed(url);
        return;
      }
      setRenewed(toMediaProxyUrl(url, { assetId }));
    });
  }, [assetId, reference, renewed]);

  // 「重新编辑」还原的 local_result 只有 taskId + resultIndex，异步回查落盘路径以显示缩略图。
  useEffect(() => {
    if (initial !== null || renewed !== undefined) return;
    if (reference?.kind === "local_result" && reference.generationTaskId && reference.resultIndex !== undefined) {
      let cancelled = false;
      const targetIndex = reference.resultIndex;
      void generationClient.getProgress(reference.generationTaskId).then(detail => {
        if (cancelled) return;
        const matched = detail.results.find(item => item.resultIndex === targetIndex) ?? detail.results[targetIndex];
        setRenewed(matched?.finalPath ? toMediaSrc(matched.finalPath) : null);
      }, () => {
        if (!cancelled) setRenewed(null);
      });
      return () => { cancelled = true; };
    }
    if (assetId && !attempted.current) {
      recover();
    }
    return undefined;
  }, [assetId, initial, recover, reference?.generationTaskId, reference?.kind, reference?.resultIndex, renewed]);

  if (src) {
    return <img key={renewed === undefined ? "initial" : "renewed"} className={className} src={src} alt=""
      loading="lazy" draggable={false} onError={recover} />;
  }
  const icon = <Icon name={fallback} size={iconSize} aria-hidden="true" />;
  return emptyClassName ? <span className={emptyClassName} aria-hidden="true">{icon}</span> : icon;
}
