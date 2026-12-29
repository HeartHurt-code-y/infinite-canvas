import { invoke } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { exists, readTextFile, rename, writeTextFile } from "@tauri-apps/plugin-fs";
import { useEffect, useRef, useState } from "react";
import { ImeInput, ImeTextarea } from "../../components/ImeTextField";
import { backendErrorMessage, existingAssetClient, tosStagingClient } from "../../lib/backend";
import { stagingImportReachedLibrary } from "../workspace/workspaceModel";
import { referenceTargetOf, type CreateReference } from "./useCreateSession";
import type { CreateCloudAssetProvider } from "./useCreateAssets";

export interface SeedreamSubject {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly description: string;
  readonly references: readonly CreateReference[];
}

const categories = ["角色", "场景", "道具", "产品", "风格", "其他"];
const listFile = async () => join(await appDataDir(), "create-seedream-subjects.json");

export async function readSeedreamSubjects(): Promise<SeedreamSubject[]> {
  const path = await listFile();
  if (!await exists(path)) return [];
  const entries: unknown = JSON.parse(await readTextFile(path));
  if (!Array.isArray(entries)) throw new Error("主体库文件格式无效。");
  return entries;
}

export async function saveSeedreamSubject(subject: SeedreamSubject): Promise<SeedreamSubject[]> {
  const subjects = await readSeedreamSubjects();
  const next = [...subjects.filter(item => item.id !== subject.id), subject];
  await writeSeedreamSubjects(next);
  return next;
}

async function writeSeedreamSubjects(subjects: readonly SeedreamSubject[]): Promise<void> {
  const path = await listFile();
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  await writeTextFile(temporary, JSON.stringify(subjects));
  await rename(temporary, path);
}

const jimengCategories = new Map([
  ["character", "角色"], ["scene", "场景"], ["prop", "道具"], ["product", "产品"],
  ["style", "风格"], ["other", "其他"],
]);

async function importSubjectSnapshot(raw: string) {
  if (raw.length > 5_000_000) throw new Error("主体快照过大。");
  let snapshot;
  try { snapshot = JSON.parse(raw); } catch { throw new Error("请粘贴完整的主体快照。"); }
  if (snapshot?.source !== "jimeng-subjects" || snapshot.version !== 1
    || !Array.isArray(snapshot.subjects) || snapshot.subjects.length > 1000) {
    throw new Error("主体快照的格式无效。");
  }
  const subjects = new Map((await readSeedreamSubjects()).map(subject => [subject.id, subject]));
  const downloads = new Map<string, string>();
  const failures: string[] = [];
  let count = 0;
  const seen = new Set<string>();
  for (const row of snapshot.subjects) {
    if (!row || typeof row.id !== "string" || !/^\d{1,24}$/.test(row.id)
      || typeof row.name !== "string" || !row.name.trim() || !Array.isArray(row.images)) {
      failures.push("快照包含无效的主体条目");
      continue;
    }
    const id = `jimeng:${row.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const name = row.name.trim().slice(0, 100);
    try {
      const images: string[] = [...new Set<string>(row.images.filter(
        (value: unknown): value is string => typeof value === "string" && value.length <= 8192,
      ))].slice(0, 10);
      if (images.length === 0) throw new Error("没有可用于图片生成的参考图");
      const references: CreateReference[] = [];
      for (const [index, url] of images.entries()) {
        let path = downloads.get(url);
        if (!path) {
          path = await invoke<string>("cache_jimeng_subject_image", { url });
          downloads.set(url, path);
        }
        references.push({ kind: "local_file", path, mediaType: "image", name: `${name} · ${index + 1}` });
      }
      subjects.set(id, { id, name, category: jimengCategories.get(row.category) ?? "",
        description: typeof row.description === "string" ? row.description.slice(0, 300) : "", references });
      count += 1;
    } catch (error) {
      failures.push(`${name} · ${backendErrorMessage(error)}`);
    }
  }
  const next = [...subjects.values()];
  if (count) await writeSeedreamSubjects(next);
  return { subjects: next, count, failures };
}

export function newSeedreamSubject(): SeedreamSubject {
  return { id: crypto.randomUUID(), name: "", category: "", description: "", references: [] };
}

export function CreateSeedreamSubjectLibrary({ subjects, onClose, onEdit, onImport }: {
  subjects: readonly SeedreamSubject[];
  onClose: () => void;
  onEdit: (subject?: SeedreamSubject) => void;
  onImport: (subjects: SeedreamSubject[]) => void;
}) {
  const [category, setCategory] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [snapshot, setSnapshot] = useState("");
  const [busy, setBusy] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const [failures, setFailures] = useState<readonly string[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const visible = subjects.filter(subject => !category || subject.category === category);
  async function importSnapshot() {
    if (busy || !snapshot.trim()) return;
    setBusy(true);
    setImportMessage("");
    setFailures([]);
    try {
      const result = await importSubjectSnapshot(snapshot);
      onImport(result.subjects);
      setCategory("");
      setImportMessage(`已导入 ${result.count} 个主体`);
      setFailures(result.failures);
      if (!result.failures.length) setSnapshot("");
    } catch (error) {
      setFailures([backendErrorMessage(error)]);
    } finally {
      setBusy(false);
    }
  }
  return <dialog ref={dialog} className="seedream55-subject-editor" aria-label="主体"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header>
      <h2>主体</h2>
      <button type="button" className="create-param-button" onClick={onClose} disabled={busy}>关闭</button>
    </header>
    <div className="seedream55-subject-filters" role="group" aria-label="类型">
      {["", ...categories].map(item => <button key={item} type="button"
        className="create-param-button" aria-pressed={item === category}
        onClick={() => setCategory(item)}>{item || "全部"}</button>)}
    </div>
    {visible.length === 0 && <p>{category ? "这个类型还没有主体" : "你还没有创建过主体"}</p>}
    <ul>{visible.map(subject => <li key={subject.id}>
      <div>
        <strong>{subject.name}</strong>
        <small>{subject.category || "未分类"} · {subject.references.length} 张参考图
          {subject.id.startsWith("jimeng:") ? " · 外部导入"
            : subject.references.some(reference => reference.kind === "asset") && " · 云端素材"}</small>
      </div>
      <button type="button" className="create-param-button" disabled={busy} onClick={() => onEdit(subject)}
        aria-label={`编辑主体 ${subject.name}`}>编辑</button>
    </li>)}</ul>
    <div className="seedream55-subject-editor__actions">
      <button type="button" className="create-param-button" disabled={busy} onClick={() => onEdit()}>＋ 新建主体</button>
      <button type="button" className="create-param-button" disabled={busy} aria-expanded={importOpen}
        onClick={() => setImportOpen(value => !value)}>导入主体快照</button>
    </div>
    {importOpen && <section className="seedream55-subject-import" aria-label="导入主体快照">
      <label>主体快照<ImeTextarea value={snapshot} disabled={busy} onValueChange={setSnapshot}
        placeholder="粘贴已保存的主体快照 JSON" /></label>
      <button type="button" className="create-param-button" disabled={busy || !snapshot.trim()}
        onClick={() => void importSnapshot()}>{busy ? "正在下载参考图…" : "导入主体"}</button>
      {importMessage && <p role="status">{importMessage}</p>}
      {failures.length > 0 && <div role="alert">{failures.slice(0, 5).map((failure, index) =>
        <p key={index}>{failure}</p>)}
        {failures.length > 5 && <p>还有 {failures.length - 5} 条主体未导入</p>}
      </div>}
    </section>}
  </dialog>;
}

export function CreateSeedreamSubjectEditor({
  subject, pickingAssets, cloudProvider, cloudProviders, onCloudProviderChange, onChange, onAssets, onUploaded, onSaved, onClose,
}: {
  subject: SeedreamSubject;
  pickingAssets: boolean;
  cloudProvider: CreateCloudAssetProvider | null;
  cloudProviders: readonly CreateCloudAssetProvider[];
  onCloudProviderChange: (id: string) => void;
  onChange: (subject: SeedreamSubject) => void;
  onAssets: () => void;
  onUploaded: () => void;
  onSaved: (subjects: SeedreamSubject[]) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saved = useRef(false);
  const uploads = useRef(new Map<string, string>());
  useEffect(() => {
    const layer = dialog.current;
    if (pickingAssets) layer?.close();
    else if (layer && !layer.open) layer.showModal();
  }, [pickingAssets]);

  async function chooseFiles() {
    try {
      const selection = await open({ multiple: true, filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }] });
      const paths = Array.isArray(selection) ? selection : selection ? [selection] : [];
      const existing = new Set(subject.references.map(reference => reference.path));
      const added = paths.filter(path => !existing.has(path)).map(path => ({
        kind: "local_file" as const, mediaType: "image" as const, path, name: path.split(/[\\/]/).at(-1) ?? path,
      }));
      if (subject.references.length + added.length > 10) throw new Error("主体最多可添加 10 张参考图。");
      onChange({ ...subject, references: [...subject.references, ...added] });
      setError(null);
    } catch (failure) {
      setError(backendErrorMessage(failure));
    }
  }

  async function cloudReference(reference: CreateReference, providerId: string): Promise<CreateReference> {
    if (reference.kind === "local_base64_asset" && reference.assetId) {
      const { assetId } = await existingAssetClient.saveToLibrary({
        source: { kind: "local_base64", assetId: reference.assetId, mediaType: "image" },
        destination: "cloud", targetProviderConnectionId: providerId, name: reference.name,
      });
      return { kind: "asset", name: reference.name, mediaType: "image", assetId, providerConnectionId: providerId };
    }
    if (reference.kind !== "local_file" || !reference.path) return reference;
    const key = `${providerId}:${reference.path}`;
    let jobId = uploads.current.get(key);
    if (!jobId) {
      jobId = await tosStagingClient.startUpload({
        localPath: reference.path, purpose: "asset_import", mediaType: "image",
        import: { providerConnectionId: providerId, name: reference.name },
      });
      uploads.current.set(key, jobId);
    }
    for (let attempt = 0; attempt < 40; attempt++) {
      const job = await tosStagingClient.getJob(jobId);
      if (job.assetId && stagingImportReachedLibrary(job)) {
        return { kind: "asset", name: reference.name, mediaType: "image",
          assetId: job.assetId, providerConnectionId: providerId };
      }
      if (["failed", "interrupted", "cleaned"].includes(job.status)) {
        throw new Error(job.error ? backendErrorMessage(job.error) : "参考图未能入库，请查看素材上传记录。");
      }
      await new Promise<void>(resolve => window.setTimeout(resolve, 1500));
    }
    throw new Error("参考图仍在入库。稍后再点上传参考图可继续查询原上传任务。");
  }

  async function save(toCloud = false) {
    if (saved.current || busy || !subject.name.trim() || !subject.references.length) return;
    saved.current = true;
    setBusy(true);
    setError(null);
    try {
      let draft = { ...subject, name: subject.name.trim(), description: subject.description.trim() };
      if (toCloud && cloudProvider) {
        const results = await Promise.allSettled(subject.references.map(reference => cloudReference(reference, cloudProvider.id)));
        const references = subject.references.map((reference, index) => {
          const result = results[index];
          return result?.status === "fulfilled" ? result.value : reference;
        });
        draft = { ...draft, references };
        onChange(draft);
        if (references.some((reference, index) => reference !== subject.references[index])) onUploaded();
        const firstFailure = results.find(result => result.status === "rejected");
        if (firstFailure) throw firstFailure.reason;
      }
      onSaved(await saveSeedreamSubject(draft));
    } catch (failure) {
      setError(backendErrorMessage(failure));
    } finally {
      setBusy(false);
      saved.current = false;
    }
  }

  return <dialog ref={dialog} className="seedream55-subject-editor" aria-label="设置主体"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header>
      <h2>设置主体</h2>
      <button type="button" className="create-param-button" onClick={onClose} disabled={busy}>关闭</button>
    </header>
    <label>名称 <ImeInput value={subject.name} maxLength={20} placeholder="请输入名称" disabled={busy}
      onValueChange={name => onChange({ ...subject, name })} /></label>
    <label>类型 <select disabled={busy} value={subject.category} onChange={event => onChange({ ...subject, category: event.currentTarget.value })}>
      <option value="">选择类型</option>
      {categories.map(category => <option key={category}>{category}</option>)}
    </select></label>
    <div>参考主体
      <div className="seedream55-subject-editor__actions">
        <button type="button" className="create-param-button" disabled={busy} onClick={() => void chooseFiles()}>从本地添加</button>
        <button type="button" className="create-param-button" disabled={busy || subject.references.length >= 10}
          onClick={onAssets}>从素材库选图</button>
      </div>
      <ul>{subject.references.map((reference, index) => <li key={JSON.stringify(referenceTargetOf(reference))}>
        {reference.name}{reference.kind === "asset" ? " · 云端" : ""}
        <button type="button" className="create-param-button" aria-label={`移除 ${reference.name}`}
          disabled={busy}
          onClick={() => onChange({ ...subject, references: subject.references.filter((_, i) => i !== index) })}>×</button>
      </li>)}</ul>
    </div>
    <label>描述 <ImeTextarea value={subject.description} maxLength={300} placeholder="请输入描述" disabled={busy}
      onValueChange={description => onChange({ ...subject, description })} /></label>
    {cloudProviders.length > 0 && <label>云端素材库
      <select disabled={busy} value={cloudProvider?.id ?? ""} onChange={event => onCloudProviderChange(event.currentTarget.value)}>
        {cloudProviders.map(provider => <option key={provider.id} value={provider.id}>{provider.displayName}</option>)}
      </select>
    </label>}
    {error && <p role="alert">{error}</p>}
    <div className="seedream55-subject-editor__actions">
      <button type="button" className="create-param-button" disabled={busy || !subject.name.trim() || !subject.references.length}
        onClick={() => void save()}>{busy ? "正在保存…" : "保存"}</button>
      {cloudProvider && subject.references.some(reference => reference.kind === "local_file" || reference.kind === "local_base64_asset") &&
        <button type="button" className="create-param-button" disabled={busy || !subject.name.trim()}
          data-tooltip={`把本地参考图上传到 ${cloudProvider.displayName}`}
          onClick={() => void save(true)}>上传参考图并保存</button>}
    </div>
  </dialog>;
}
