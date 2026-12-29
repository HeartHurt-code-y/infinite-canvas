import { useRef, useState } from "react";
import { Icon, type IconName } from "../../components/Icon";
import { refreshMediaUrlWithStagingFallback, toMediaSrc } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import type { CreateReference } from "./useCreateSession";

export function CreateReferenceImage({ reference, fallback = "image-square" }: {
  readonly reference: CreateReference | undefined;
  readonly fallback?: IconName;
}) {
  // A different reference (including a new preview from the list) gets its own retry.
  const key = JSON.stringify([reference?.kind, reference?.providerConnectionId, reference?.assetId,
    reference?.path, reference?.previewUrl]);
  return <ReferenceImage key={key} reference={reference} fallback={fallback} />;
}

function ReferenceImage({ reference, fallback }: {
  readonly reference: CreateReference | undefined;
  readonly fallback: IconName;
}) {
  const [renewed, setRenewed] = useState<string | null>();
  const attempted = useRef(false);
  const assetId = reference?.assetId;
  const identity = { assetId: assetId ?? null };
  const initial = reference?.path
    ? toMediaSrc(reference.path)
    : toMediaProxyUrl(reference?.previewUrl, identity);
  const src = renewed === undefined ? initial : renewed;

  function recover() {
    if (renewed !== undefined || !reference || !assetId) {
      setRenewed(null);
      return;
    }
    if (attempted.current) return;
    attempted.current = true;
    const source = reference.kind === "asset" ? "cloud" : "local";
    void refreshMediaUrlWithStagingFallback(
      { id: assetId, source, providerConnectionId: reference.providerConnectionId }, "image", reference.previewUrl,
    ).then(url => setRenewed(url ? toMediaProxyUrl(url, identity) : null));
  }

  return src ? <img key={renewed === undefined ? "initial" : "renewed"} src={src} alt=""
    loading="lazy" draggable={false} onError={recover} /> : <Icon name={fallback} size="lg" aria-hidden="true" />;
}
