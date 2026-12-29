import { useEffect, useRef, useState } from "react";
import { Download, Plus, Search } from "lucide-react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { Icon } from "../../components/Icon";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { backendErrorMessage, pickLocalMediaFiles, toMediaSrc } from "../../lib/backend";
import { CreateSelect } from "./CreateSelect";
import { toolMediaSrc } from "./CreateToolPreview";
import { dramaDocuments, productionDefinitions } from "./shortDramaModel";
import { isRemakeReferenceKey, isRemakeWhiteKey, remakeReferenceKey, remakeReferenceLabels } from "./shortDramaRemakeReference";
import { formatStoryboardTime, ShortDramaVideoThumbnail } from "./ShortDramaShotPreview";
import type { CreateReference } from "./useCreateSession";
import type { DramaProject } from "./useShortDrama";

export const remakeMediaTabs = ["3D 导演台", "文本", "图片", "视频", "音频", "多轨编辑器"] as const;
export type RemakeMediaTab = (typeof remakeMediaTabs)[number];

type LibraryItem = { id: string; title: string; episode?: number; reference?: CreateReference; previewPath?: string; text?: string };
const mediaTabs = { image: "图片", video: "视频", audio: "音频" } as const;
const mediaKinds = { 图片: "image", 视频: "video", 音频: "audio" } as const;

export function collectRemakeLibrary(project: DramaProject) {
  const library: Record<RemakeMediaTab, LibraryItem[]> = { "3D 导演台": [], 文本: [], 图片: [], 视频: [], 音频: [], 多轨编辑器: [] };
  const mediaIds = new Set<string>();
  function add(item: LibraryItem & { reference: CreateReference }) {
    const type = mediaTabs[item.reference.mediaType as keyof typeof mediaTabs];
    const identity = item.reference.path || (item.reference.assetId && `${item.reference.providerConnectionId ?? ""}:${item.reference.assetId}`) || item.id;
    if (!type || mediaIds.has(identity)) return;
    mediaIds.add(identity);
    library[type].push(item);
  }

  const episodeByShot = new Map<string, number>();
  const referenceTitles = new Map<string, string>();
  for (const [number, plan] of Object.entries(project.episodePlans ?? {})) {
    for (const shot of productionDefinitions(plan, Number(number))) {
      episodeByShot.set(shot.id, Number(number));
      for (const [kind, label] of [["white", "白模"], ["motion", remakeReferenceLabels.motion]] as const) {
        const key = remakeReferenceKey(shot.id, kind);
        episodeByShot.set(key, Number(number));
        referenceTitles.set(key, `第${number}集｜${shot.name.replace(/\s+/g, "")}｜${label}`);
      }
    }
    library.文本.push({ id: `script:${number}`, title: `第 ${number} 集分镜脚本`, episode: Number(number), text: plan });
  }
  for (const [document, label] of dramaDocuments) {
    const value = project.docs[document];
    if (value?.trim()) library.文本.push({ id: `doc:${document}`, title: label, text: value });
  }
  for (const [id, item] of Object.entries(project.production ?? {})) {
    if (!item.reference) continue;
    const episode = episodeByShot.get(id);
    add({ id, title: referenceTitles.get(id) ?? item.reference.name, reference: item.reference,
      ...(episode !== undefined ? { episode } : {}), ...(item.referencePreviewPath ? { previewPath: item.referencePreviewPath } : {}) });
  }
  for (const [number, assets] of Object.entries(project.episodeScoreAssets ?? {})) {
    for (const score of assets) add({ id: score.path, title: score.name, episode: Number(number), reference: {
      kind: "local_file", name: score.name, mediaType: "audio", path: score.path,
    } });
  }
  for (const [index, asset] of [...project.references, ...project.libraryAssets ?? []].entries()) {
    add({ id: `import:${index}`, title: asset.name, reference: asset });
  }
  for (const episode of project.directorEpisodes ?? []) library["3D 导演台"].push({ id: `director:${episode}`, title: `第 ${episode} 集 · 3D 导演台`, episode });
  for (const [number, draft] of Object.entries(project.episodeTimelines ?? {})) {
    if (draft.clips?.length) library.多轨编辑器.push({ id: `timeline:${number}`, title: `第 ${number} 集 · 多轨编辑器`, episode: Number(number) });
  }
  const videoOrder = (id: string) => isRemakeWhiteKey(id) ? 0 : isRemakeReferenceKey(id) ? 1 : 2;
  library.视频.sort((left, right) => videoOrder(left.id) - videoOrder(right.id));
  return library;
}

function thumbnailSource(item: LibraryItem) {
  return item.previewPath ? toMediaSrc(item.previewPath) : item.reference ? toolMediaSrc(item.reference) : undefined;
}

function LibraryThumbnail({ item }: { item: LibraryItem }) {
  const src = thumbnailSource(item);
  const [duration, setDuration] = useState(0);
  if (src && item.reference?.mediaType === "video") return <>
    <ShortDramaVideoThumbnail src={src} path={item.previewPath ?? item.reference.path} onDuration={setDuration} />
    {duration > 0 && Number.isFinite(duration) && <small>{formatStoryboardTime(duration)}</small>}
  </>;
  if (src && item.reference?.mediaType === "image") return <img src={src} alt="" loading="lazy" />;
  return <Icon name={item.reference?.mediaType === "audio" ? "waveform" : "file-text"} />;
}

export function ShortDramaRemakeLibrary({ tab, items, episodes, onImport, onShare, onDirector, onTimeline }: {
  tab: RemakeMediaTab;
  items: readonly LibraryItem[];
  episodes: readonly number[];
  onImport: (assets: readonly CreateReference[]) => void;
  onShare: (asset: CreateReference) => void;
  onDirector: (episode: number) => Promise<void>;
  onTimeline: (episode: number) => void;
}) {
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [episode, setEpisode] = useState("");
  const [batch, setBatch] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<LibraryItem | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const kind = tab in mediaKinds ? mediaKinds[tab as keyof typeof mediaKinds] : undefined;
  const visible = items.filter(item => (!episode || item.episode === Number(episode)) && item.title.toLowerCase().includes(query.trim().toLowerCase()));
  const exportable = visible.filter(item => item.reference?.path || item.text !== undefined);
  const selected = exportable.filter(item => selection.includes(item.id));
  const playback = opened && thumbnailSource(opened);
  useEffect(() => { if (opened && !dialog.current?.open) dialog.current?.showModal(); }, [opened]);
  useEscapeHandler({ canHandle: () => Boolean(dialog.current?.open), handle: () => dialog.current?.close() });

  async function importFiles() {
    if (!kind || busy) return;
    setIssue(""); setBusy(true);
    try {
      const paths = await pickLocalMediaFiles([kind], { multiple: true });
      onImport(paths.map(path => ({ kind: "local_file", mediaType: kind, name: path.split(/[\\/]/).at(-1) || path, path })));
    } catch (error) { setIssue(backendErrorMessage(error)); }
    finally { setBusy(false); }
  }

  async function exportFiles() {
    if (!selected.length || busy) return;
    setIssue(""); setBusy(true);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const directory = await open({ title: "导出资产", directory: true });
      if (typeof directory !== "string") return;
      const { join } = await import("@tauri-apps/api/path");
      const { copyFile, exists, writeTextFile } = await import("@tauri-apps/plugin-fs");
      for (const item of selected) {
        const source = item.reference?.path;
        const extension = source?.match(/\.[a-z\d]{1,8}$/i)?.[0] ?? ".md";
        const base = item.title.replace(/\.[a-z\d]{1,8}$/i, "").replace(/[<>:"/\\|?*]/g, "_").trim() || "素材";
        let path = await join(directory, `${base}${extension}`);
        for (let suffix = 2; await exists(path); suffix++) path = await join(directory, `${base} (${suffix})${extension}`);
        if (source) await copyFile(source, path);
        else if (item.text !== undefined) await writeTextFile(path, item.text);
      }
      setBatch(false); setSelection([]);
    } catch (error) { setIssue(backendErrorMessage(error)); }
    finally { setBusy(false); }
  }

  function openDirector(value: number) {
    setIssue("");
    void onDirector(value).catch(error => setIssue(backendErrorMessage(error)));
  }

  return <>
    <div className="drama-remake-library__controls">
      {batch ? <>
        <button type="button" disabled={busy} onClick={() => { setBatch(false); setSelection([]); }}>取消</button>
        <button type="button" disabled={!exportable.length || busy} onClick={() => setSelection(exportable.map(item => item.id))}>全选</button>
        <button type="button" disabled={!selected.length || busy} onClick={() => void exportFiles()}>导出 {selected.length} 项</button>
      </> : <button type="button" disabled={!exportable.length} onClick={() => setBatch(true)}><Download size={14} />批量导出</button>}
      {searching ? <input type="search" autoFocus aria-label={`搜索${tab}`} placeholder={`搜索${tab}`} value={query}
        onChange={event => setQuery(event.target.value)} onKeyDown={event => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault(); setQuery(""); setSearching(false);
        }} />
        : <button type="button" aria-label={`搜索${tab}`} onClick={() => setSearching(true)}><Search size={16} /></button>}
      <CreateSelect ariaLabel="出现集数" value={episode} options={[{ value: "", label: "全集" }, ...episodes.map(number => ({ value: String(number), label: `第 ${number} 集` }))]}
        onChange={setEpisode} />
    </div>
    <div className="drama-remake-library__grid">
      {visible.map(item => <article key={item.id}>
        <button className="drama-remake-library__thumb" type="button" aria-label={item.title} onClick={() => {
          if (tab === "3D 导演台" && item.episode) openDirector(item.episode);
          else if (tab === "多轨编辑器" && item.episode) onTimeline(item.episode);
          else setOpened(item);
        }}><LibraryThumbnail item={item} /></button>
        <div><span data-tooltip={item.title}>{item.title}</span>
          {batch && <input aria-label={`选择 ${item.title}`} type="checkbox" checked={selection.includes(item.id)}
            disabled={busy || !exportable.includes(item)} onChange={event => {
              const checked = event.target.checked;
              setSelection(previous => checked ? [...previous, item.id] : previous.filter(id => id !== item.id));
            }} />}</div>
      </article>)}
      {!batch && (kind || tab === "3D 导演台" || tab === "多轨编辑器") && <article>
        <button type="button" className="drama-remake-library__thumb" aria-label={`新建${tab}`} disabled={busy || !kind && !episodes.length} onClick={() => {
          if (kind) void importFiles();
          else if (tab === "3D 导演台") openDirector(Number(episode) || episodes[0] || 1);
          else onTimeline(Number(episode) || episodes[0] || 1);
        }}><Plus size={20} /></button><div>新建{tab}</div>
      </article>}
    </div>
    {issue && <ErrorAlert error={issue} />}
    <dialog ref={dialog} className="short-drama-modal drama-remake-library__preview" aria-label="素材预览" onClose={() => setOpened(null)}>
      <header><h2>{opened?.title ?? "素材预览"}</h2><button type="button" aria-label="关闭" onClick={() => dialog.current?.close()}><Icon name="x" /></button></header>
      {opened?.text !== undefined && <pre>{opened.text}</pre>}
      {playback && opened?.reference?.mediaType === "video" && <video src={playback} controls autoPlay playsInline />}
      {playback && opened?.reference?.mediaType === "image" && <img src={playback} alt={opened.title} />}
      {playback && opened?.reference?.mediaType === "audio" && <audio src={playback} controls />}
      {opened && !opened.text && !playback && <p>当前素材没有可预览的文件。</p>}
      {opened?.reference ? <footer><button type="button" onClick={() => {
        if (!opened.reference) return;
        dialog.current?.close();
        onShare(opened.reference);
      }}>加入共享资产</button></footer> : null}
    </dialog>
  </>;
}
