import { useRef, useState } from "react";
import {
  backendErrorMessage,
  inferMediaKindFromName,
  LOCAL_ASSET_UNGROUPED_GROUP_ID,
  localBase64AssetClient,
  pickLocalMediaFiles,
  tosStagingClient,
} from "../../lib/backend";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { stagingImportReachedLibrary, type AssetItem } from "../workspace/workspaceModel";
import { referenceFromAsset, type CreateAssetCategoryId } from "./createPageModel";
import { saveCreateResult } from "./CreateToolResultActions";
import { referenceTargetOf } from "./useCreateSession";

export async function downloadCreateAsset(asset: AssetItem) {
  const prepared = await prepareCanvasMediaSource(referenceTargetOf(referenceFromAsset(asset)));
  try { await saveCreateResult(prepared.path, asset.name); }
  finally { await prepared.release(); }
}

export function useCreateAssetUpload() {
  const [uploadState, setUploadState] = useState<{ busy: boolean; message: string; error?: boolean }>();
  const active = useRef(false);

  async function importLocalFiles(
    category: CreateAssetCategoryId, groupId: string | null, onComplete: () => void,
  ) {
    if (active.current) return;
    active.current = true;
    setUploadState({ busy: true, message: "正在导入素材…" });
    try {
      const paths = await pickLocalMediaFiles(category === "all" ? ["image", "video", "audio"] : [category], { multiple: true });
      const targetGroupId = groupId === LOCAL_ASSET_UNGROUPED_GROUP_ID ? null : groupId;
      const results = await Promise.allSettled(
        paths.map(localPath => localBase64AssetClient.importAsset({ localPath, groupId: targetGroupId })),
      );
      const imported = results.filter(result => result.status === "fulfilled").length;
      if (imported > 0) onComplete();
      const failure = results.find(result => result.status === "rejected");
      setUploadState(paths.length === 0 ? undefined : failure
        ? { busy: false, message: `已导入 ${imported} 个。 ${backendErrorMessage(failure.reason)}`, error: true }
        : { busy: false, message: `已导入 ${imported} 个素材。` });
    } catch (error) {
      setUploadState({ busy: false, message: backendErrorMessage(error), error: true });
    } finally {
      active.current = false;
    }
  }

  async function uploadCloudFile(
    providerConnectionId: string, category: CreateAssetCategoryId, groupId: string | null, onComplete: () => void,
  ) {
    if (active.current) return;
    active.current = true;
    setUploadState({ busy: true, message: "选择要入库的素材…" });
    try {
      const [localPath] = await pickLocalMediaFiles(category === "all" ? ["image", "video", "audio"] : [category], { multiple: false });
      if (!localPath) { setUploadState(undefined); return; }
      const name = localPath.split(/[\\/]/).at(-1) ?? "素材";
      const mediaType = inferMediaKindFromName(name);
      if (!mediaType) throw new Error("请选择图片、视频或音频文件。");
      setUploadState({ busy: true, message: `正在上传 ${name}…` });
      const id = await tosStagingClient.startUpload({
        localPath, purpose: "asset_import", mediaType, import: { providerConnectionId, name, groupId },
      });
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        const job = await tosStagingClient.getJob(id);
        if (stagingImportReachedLibrary(job)) {
          onComplete();
          setUploadState({ busy: false, message: `${name} 已入库。` });
          return;
        }
        if (job.status === "failed" || job.status === "interrupted" || job.status === "cleaned") {
          throw new Error(job.error ? backendErrorMessage(job.error) : "上传未完成，请查看素材上传记录。");
        }
        await new Promise(resolve => window.setTimeout(resolve, 1600));
      }
      onComplete();
      setUploadState({ busy: false, message: "素材仍在云端处理中。可稍后刷新素材列表或查看上传记录。" });
    } catch (error) {
      setUploadState({ busy: false, message: backendErrorMessage(error), error: true });
    } finally {
      active.current = false;
    }
  }

  return { uploadState, importLocalFiles, uploadCloudFile };
}
