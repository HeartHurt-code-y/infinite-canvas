import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { Icon } from "../../components/Icon";
import { ImeInput } from "../../components/ImeTextField";
import { backendErrorMessage } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { toast } from "../../lib/toast";
import { ASSET_CLOUD_STATUS_LABELS, type AssetItem } from "../workspace/workspaceModel";
import { downloadCreateAsset, useCreateAssetUpload } from "./createAssetActions";
import { canReferenceCreateAsset, CREATE_ASSET_CATEGORIES, referenceFromAsset } from "./createPageModel";
import { CreateReferenceImage } from "./CreateReferenceImage";
import { useCreateAssets, type CreateAssetProviders } from "./useCreateAssets";
import type { CreateReference } from "./useCreateSession";

export function CreateCloudAssetCollection({ providers, revision, onUploaded, onOpenSettings, onReference, onCreateSubject }: {
  readonly providers: CreateAssetProviders;
  readonly revision: number;
  readonly onUploaded: () => void;
  readonly onOpenSettings: () => void;
  readonly onReference: (reference: CreateReference) => void;
  readonly onCreateSubject: (asset: AssetItem) => void;
}) {
  const { cloudProvider, cloudProviders } = providers;
  const library = useCreateAssets({
    enabled: true, cloudProviderId: cloudProvider?.id ?? null, revision, initialSource: "cloud",
  });
  const { uploadState, uploadCloudFile } = useCreateAssetUpload();

  return (
    <section className="create-collection create-cloud-assets" aria-label="云端素材库">
      {cloudProvider ? <>
        <div className="create-collection__toolbar">
          <div role="group" aria-label="素材类型">
            {CREATE_ASSET_CATEGORIES.map(({ id, label }) => (
              <button key={id} type="button" aria-pressed={library.category === id}
                onClick={() => library.setCategory(id)}>{label}</button>
            ))}
          </div>
          <CanvasSelect ariaLabel="云端素材库连接" value={cloudProvider.id}
            options={cloudProviders.map(provider => ({ value: provider.id, label: provider.displayName }))}
            onChange={providers.setCloudProvider} />
          <CanvasSelect ariaLabel="素材分组" value={library.groupId ?? ""}
            options={[{ value: "", label: "供应商默认范围" }, ...library.groups.map(group => ({ value: group.id, label: group.name }))]}
            onChange={id => library.setGroupId(id || null)} />
          <button type="button" onClick={library.reload} aria-label="刷新云端素材">刷新</button>
          <button type="button" disabled={library.loading || uploadState?.busy}
            onClick={() => void uploadCloudFile(cloudProvider.id, library.category, library.groupId, onUploaded)}>
            <Icon name="plus" size="sm" aria-hidden="true" />上传素材
          </button>
          <label className="create-collection__search">
            <Icon name="magnifying-glass" size="sm" aria-hidden="true" />
            <ImeInput type="search" aria-label="搜索云端素材" placeholder="搜索云端素材"
              value={library.query} onValueChange={library.setQuery} />
          </label>
        </div>
        {uploadState && (uploadState.error
          ? <ErrorAlert error={uploadState.message} label="上传云端素材失败" />
          : <p role="status">{uploadState.message}</p>)}
        {library.error != null ? <ErrorAlert error={library.error} label="无法读取云端素材"
          action={<button type="button" className="create-param-button" onClick={onOpenSettings}>素材库设置</button>} />
          : library.loading ? <p role="status">正在读取云端素材…</p>
          : <>
            {library.groupsError != null && <ErrorAlert error={library.groupsError} label="无法读取素材分组" />}
            {library.assets.length === 0 ? <p>{library.query.trim() || library.groupId || library.category !== "all"
              ? "没有匹配的云端素材。" : "这个云端素材库暂无素材。"}</p>
              : <div className="create-collection__grid">
                  {library.assets.map(asset => (
                    <CloudAssetCard key={`${asset.providerConnectionId}:${asset.id}`} asset={asset}
                      onReference={onReference} onCreateSubject={onCreateSubject} />
                  ))}
                </div>}
          </>}
        {(library.page > 1 || library.hasMore) && (
          <div className="create-collection__toolbar" aria-label="云端素材分页">
            <button type="button" disabled={library.page === 1} onClick={() => library.setPage(library.page - 1)}>上一页</button>
            <span>第 {library.page} 页</span>
            <button type="button" disabled={!library.hasMore} onClick={() => library.setPage(library.page + 1)}>下一页</button>
          </div>
        )}
      </> : providers.loading ? <p role="status">正在读取素材库连接…</p>
        : providers.error != null ? <ErrorAlert error={providers.error} label="无法读取素材库连接"
            action={<button type="button" className="create-param-button" onClick={providers.reload}>重试</button>} />
        : <>
          <p>在设置中启用支持云端素材库的供应商，并配置素材库凭据。</p>
          <button type="button" className="create-param-button" onClick={onOpenSettings}>素材库设置</button>
        </>}
    </section>
  );
}

function CloudAssetCard({ asset, onReference, onCreateSubject }: {
  readonly asset: AssetItem;
  readonly onReference: (reference: CreateReference) => void;
  readonly onCreateSubject: (asset: AssetItem) => void;
}) {
  const ready = canReferenceCreateAsset(asset);
  const reference = referenceFromAsset(asset);
  const src = ready ? toMediaProxyUrl(asset.previewUrl, { assetId: asset.id }) : null;
  const poster = asset.coverUrl ? toMediaProxyUrl(asset.coverUrl) : null;
  const status = asset.cloudStatus ?? "unknown";

  return (
    <article>
      <div className="create-collection__asset-media">
        {ready && asset.kind === "image" ? <CreateReferenceImage reference={reference} />
          : src && asset.kind === "video" ? <video src={src} controls poster={poster ?? undefined}
              preload="none" aria-label={asset.name} />
          : src && asset.kind === "audio" ? <audio src={src} controls preload="none" aria-label={asset.name} />
          : <Icon name={asset.kind === "video" ? "video-camera" : asset.kind === "audio" ? "music-notes" : "image-square"}
              size="lg" aria-hidden="true" />}
      </div>
      <h2>{asset.name}</h2>
      {ready ? <div className="create-collection__toolbar">
        <button type="button" onClick={() => onReference(reference)}>用作参考</button>
        {asset.kind === "image" && <button type="button" onClick={() => onCreateSubject(asset)}>创建主体</button>}
        <button type="button" onClick={() => void downloadCreateAsset(asset).catch(error =>
          toast.error("无法下载素材", { description: backendErrorMessage(error) }))}>下载</button>
      </div> : <p className="create-collection__asset-status">{ASSET_CLOUD_STATUS_LABELS[status]}</p>}
    </article>
  );
}
