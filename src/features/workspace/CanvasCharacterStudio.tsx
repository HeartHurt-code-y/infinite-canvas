import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Columns2, Eye, Redo2, ScanFace, Sparkles, Undo2, WandSparkles, X } from "lucide-react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { localBase64AssetClient, pickLocalMediaFiles, toMediaSrc } from "../../lib/backend";
import { saveSharedProductionAsset } from "../../lib/sharedProductionAssets";
import { saveVideoEditFrame } from "../../lib/videoLocalEdit";
import {
  approveBrandModelVersion, archiveBrandModel, listBrandModels, saveBrandModelVersion,
  selectBrandModelVersion, validateBrandModelVersion, type BrandModelProfile, type BrandModelSelection,
  type BrandModelVersion,
} from "../../lib/brandModels";
import { CanvasFeatureAssetPicker, type ListFeatureAssets } from "./CanvasFeatureAssetPicker";
import { CharacterMakeupControls, CharacterStylingControls } from "./CharacterStylingPanel";
import { EMPTY_STYLING, MAKEUP_CATEGORIES, STYLING_LABELS, characterStylingInstructions, findStylingTile, makeupTiles,
  type CharacterStyling, type MakeupCategory, type StylingKind } from "./characterStudioStyling";
import { rememberSavedAudioVoice, savedAudioVoices } from "./CanvasAudioLibrary";
import { CharacterVoicePicker } from "./CharacterVoicePicker";
import { CHARACTER_VOICES } from "./characterStudioVoices";
import { CHARACTER_BODY_CONTROLS, CHARACTER_FACE_CONTROLS, characterAdjustmentHasPreview, characterAdjustmentKey } from "./characterStudioControls";
import { CharacterMannequin, CharacterStudioPreview, renderCharacterMarks } from "./CharacterStudioPreview";
import type { CanvasFeatureTarget } from "./canvasFeatureCatalog";
import type { NodeModelSelection } from "./workspaceModel";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import {
  CHARACTER_BRAND, CHARACTER_FIELDS, CHARACTER_IMAGE_DRAFTS, CHARACTER_LIBRARY_QUERY_KEY, CHARACTER_MARKS,
  CHARACTER_REFERENCE_LIMIT, CHARACTER_REF_ROLES, EMPTY_CHARACTER_VISUAL,
  characterPrompt, characterReferenceVersion, characterSourceFromAsset, characterVersionInfo,
  encodeCharacterVersion, withCharacterSourcePaths,
  type CharacterAdjustment, type CharacterField, type CharacterImageDraft, type CharacterLook,
  type CharacterMark, type CharacterMediaSource, type CharacterVisual,
} from "./characterStudioModel";
import { CHARACTER_STUDIO_PRESETS, type CharacterStudioPreset } from "./characterStudioPresets";
import type { SquareCharacterEditor, SquareCharacterSource } from "./creationSquareCatalog";
import "./CanvasCharacterStudio.css";

const FILTERS = ["gender", "age", "region"] as const;
const EDIT_SECTIONS = [
  { label: "基本信息", icon: "asset-character", fields: ["gender", "age", "region", "era", "features", "body"] },
  { label: "脸部精修", icon: "character-studio-view-face", fields: [] },
  { label: "脸部 & 身体特征", icon: "character-design", fields: ["features"] },
  { label: "身材塑形", icon: "character-studio-view-body", fields: ["body"] },
  { label: "服装造型", icon: "character-related", fields: [] },
  { label: "音色音调", icon: "library-q4-voice", fields: [] },
] as const;
const FACE_SECTIONS = [
  { label: "皮肤", key: "complexion", icon: ScanFace },
  { label: "眉眼", key: "eyeSize", icon: Eye },
  { label: "鼻子", key: "noseWidth", icon: null },
  { label: "嘴唇", key: "lipWidth", icon: null },
  { label: "脸部", key: "faceWidth", icon: ScanFace },
  { label: "妆造", key: "makeup", icon: Sparkles },
] as const;

function carouselPosition(track: HTMLDivElement) {
  const [first, second] = track.querySelectorAll<HTMLElement>("button[data-slide]");
  return first && second ? Math.round(track.scrollLeft / (second.offsetLeft - first.offsetLeft)) : 0;
}

export interface CharacterStudioTarget extends CanvasFeatureTarget, CharacterMediaSource {}

export interface CharacterGenerationDraft {
  readonly kind: "image" | "audio";
  readonly name: string;
  readonly prompt: string;
  readonly sources: readonly CharacterMediaSource[];
  readonly imageModel?: NodeModelSelection;
}

export interface CharacterImageModelChoice extends NodeModelSelection {
  readonly label: string;
  readonly value: string;
  readonly textToImage: boolean;
  readonly imageToImage: boolean;
}

export interface CharacterCanvasSelection {
  readonly name: string;
  readonly description: string;
  readonly invariants: string;
  readonly sources: readonly CharacterMediaSource[];
  readonly voiceAssetId?: string | null;
  readonly voiceSource?: CharacterMediaSource;
}

function characterCanvasSelection(role: BrandModelSelection): CharacterCanvasSelection {
  return { name: role.name, description: role.description, invariants: role.invariants,
    voiceAssetId: characterVersionInfo(role.description).voiceAssetId,
    sources: role.references.map(reference => ({ label: `${role.name} · ${reference.label}`, path: reference.path })) };
}

interface CharacterEditorState {
  readonly profile?: BrandModelProfile;
  readonly name: string;
  readonly lookName: string;
  readonly description: string;
  readonly invariants: string;
  readonly look: CharacterLook;
  readonly visual: CharacterVisual;
  readonly styling: CharacterStyling;
  readonly references: readonly CharacterImageDraft[];
  readonly voiceAssetId: string | null;
  readonly voiceSource?: CharacterMediaSource | undefined;
}

type CharacterHistoryEntry = Pick<CharacterEditorState, "visual" | "references" | "look" | "styling"> & {
  previewId: string | null;
  rendered: Pick<CharacterEditorState, "look" | "styling">;
};
type CharacterCandidate = { reference: CharacterImageDraft; look: CharacterLook };
const STYLE_SKILLS = ["不使用技能", "妆造复刻", "人设定制造型"] as const;
const FACE_ADJUSTMENTS = new Set(CHARACTER_FACE_CONTROLS.flat().map(characterAdjustmentKey));
const BODY_ADJUSTMENTS = new Set(CHARACTER_BODY_CONTROLS.map(characterAdjustmentKey));

function newEditor(): CharacterEditorState {
  return { name: "未命名角色", lookName: "", description: "", invariants: "", look: {}, visual: EMPTY_CHARACTER_VISUAL,
    references: [], voiceAssetId: null, styling: EMPTY_STYLING };
}

function editorFromVersion(profile: BrandModelProfile, version: BrandModelVersion, copy: boolean): CharacterEditorState {
  const info = characterVersionInfo(version.description);
  return {
    ...info, ...(copy ? {} : { profile }), name: copy ? profile.name + " 副本" : profile.name,
    invariants: version.invariants,
    references: version.references.map((ref) => ({
      id: ref.id, role: ref.role, source: { label: ref.label, path: ref.path, src: toMediaSrc(ref.path) },
    })),
  };
}

function editorFromLibraryCard(item: SquareCharacterSource): CharacterEditorState | undefined {
  if ("source" in item) {
    return { ...newEditor(), name: item.name + " - 副本", description: item.name, look: item.look,
      references: [{ id: item.id, role: "full_body", source: item.source }] };
  }
  const version = characterReferenceVersion(item.versions, item.currentVersionId);
  return version ? editorFromVersion(item, version, false) : undefined;
}

export async function selectCharacterForCanvas(item: SquareCharacterSource): Promise<CharacterCanvasSelection> {
  if ("source" in item) {
    return { name: item.name, description: encodeCharacterVersion({ ...newEditor(), description: item.name, look: item.look }),
      invariants: "保持参考图中的角色身份与外观一致。", sources: [item.source] };
  }
  const version = characterReferenceVersion(item.versions, item.currentVersionId);
  if (!version) throw new Error(`角色「${item.name}」缺少可用版本。`);
  const checked = await validateBrandModelVersion({ profileId: item.id, versionId: version.id, expectedSignature: version.signature });
  return characterCanvasSelection(selectBrandModelVersion(item, checked));
}

function VoicePlayer({ assetId, preview }: { readonly assetId: string | null; readonly preview?: string | null | undefined }) {
  const voice = useQuery({
    queryKey: ["character-studio-voice", assetId],
    enabled: !!assetId && !preview,
    queryFn: () => localBase64AssetClient.refreshMedia({ assetId: assetId!, mediaType: "audio" }),
  });
  const src = preview || voice.data;
  return src ? <audio controls src={src} preload="metadata" /> :
    voice.error ? <ErrorAlert error={voice.error} hint="请重新选择角色音色参考。" /> :
    assetId ? <span role="status">正在读取音色…</span> : null;
}

export function CanvasCharacterStudio({
  open, targetName, onClose, onSuspend, getSources, listAssets, hasCloud, onUse, onDraft, onGenerate, imageModels, startAt,
}: {
  readonly open: boolean;
  readonly targetName: string | null;
  readonly onClose: () => void;
  readonly onSuspend: () => void;
  readonly getSources: (kind: "image" | "audio") => readonly CharacterStudioTarget[];
  readonly listAssets: ListFeatureAssets;
  readonly hasCloud: boolean;
  readonly onUse: (role: CharacterCanvasSelection) => Promise<void>;
  readonly onDraft: (draft: CharacterGenerationDraft) => Promise<void>;
  readonly onGenerate: (draft: CharacterGenerationDraft) => Promise<CharacterMediaSource>;
  readonly imageModels: readonly CharacterImageModelChoice[];
  readonly startAt?: SquareCharacterEditor | undefined;
}) {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: CHARACTER_LIBRARY_QUERY_KEY, queryFn: listBrandModels, enabled: open, retry: false });
  const [tab, setTab] = useState<"mine" | "official">("mine");
  const [layout, setLayout] = useState<"carousel" | "grid">("carousel");
  const [screen, setScreen] = useState<"library" | "create" | "detail" | "preset" | "editor">(
    startAt?.kind === "edit" ? "editor" : startAt?.kind === "create" ? "create" : "library");
  const [imageModel, setImageModel] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<CharacterLook>({});
  const [archived, setArchived] = useState(false);
  const [librarySelection, setLibrarySelection] = useState<string | null>(null);
  const [presetLimit, setPresetLimit] = useState(30);
  const [ageMenu, setAgeMenu] = useState(false);
  const [multiple, setMultiple] = useState(false);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [selection, setSelection] = useState<{ profileId: string; versionId: string } | null>(null);
  const [presetDetails, setPresetDetails] = useState<CharacterStudioPreset | null>(null);
  const [editor, setEditor] = useState<CharacterEditorState>(() =>
    (startAt?.kind === "edit" ? editorFromLibraryCard(startAt.item) : undefined) ?? newEditor());
  const [editSection, setEditSection] = useState(editor.references.length ? 1 : 0);
  const [faceSection, setFaceSection] = useState(0);
  const [previewMode, setPreviewMode] = useState<"body" | "face">(editor.references.length ? "face" : "body");
  const [mark, setMark] = useState<CharacterMark | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [carouselIndex, setCarouselIndex] = useState(0);
  const [createMenu, setCreateMenu] = useState(false);
  const [importMenu, setImportMenu] = useState(false);
  const [pickingLook, setPickingLook] = useState(false);
  const [generateAssets, setGenerateAssets] = useState(false);
  const [saveMenu, setSaveMenu] = useState<"save" | "canvas" | null>(null);
  const [undo, setUndo] = useState<readonly CharacterHistoryEntry[]>([]);
  const [redo, setRedo] = useState<readonly CharacterHistoryEntry[]>([]);
  const [candidate, setCandidate] = useState<CharacterCandidate | null>(null);
  const originalReferences = useRef(editor.references);
  const lastRendered = useRef<{ styling: CharacterStyling; look: CharacterLook }>(editor);
  const [comparing, setComparing] = useState(false);
  const [smartEdit, setSmartEdit] = useState(false);
  const [smartInstruction, setSmartInstruction] = useState("");
  const [voiceMode, setVoiceMode] = useState<"音色库" | "我的音色" | "AI 生成">("音色库");
  const [voiceResults, setVoiceResults] = useState<readonly CharacterMediaSource[]>([]);
  const [lookMode, setLookMode] = useState<"造型" | "服装" | "AI 生成">("造型");
  const [lastStylingKind, setLastStylingKind] = useState<StylingKind>("hair");
  const [lastMakeupCategory, setLastMakeupCategory] = useState<MakeupCategory | undefined>();
  const [lookReference, setLookReference] = useState<CharacterMediaSource | null>(null);
  const [lookPrompt, setLookPrompt] = useState("");
  const [styleMode, setStyleMode] = useState("人设定制造型");
  const [picker, setPicker] = useState<"image" | "audio" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [status, setStatus] = useState("");
  const [line, setLine] = useState("你好，很高兴认识你。");
  const busyRef = useRef(false);
  const rail = useRef<HTMLDivElement>(null);
  const carouselDrag = useRef<{ pointer: number; x: number; scroll: number; moved: boolean } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const trap = useModalFocusTrap({
    active: open,
    onEscape: () => {
      if (busyRef.current) return;
      if (picker) { setPicker(null); setPickingLook(false); }
      else if (saveMenu) setSaveMenu(null);
      else if (createMenu) { setCreateMenu(false); setImportMenu(false); }
      else if (ageMenu) setAgeMenu(false);
      else onClose();
    },
  });
  const profiles = query.data ?? [];
  const currentProfile = profiles.find((profile) => profile.id === selection?.profileId);
  const currentVersion = currentProfile?.versions.find((version) => version.id === selection?.versionId);
  const info = currentVersion ? characterVersionInfo(currentVersion.description) : null;
  const visible = profiles.filter((profile) => {
    if (profile.archived !== archived) return false;
    const version = characterReferenceVersion(profile.versions, profile.currentVersionId);
    const data = characterVersionInfo(version?.description ?? "");
    if (!FILTERS.every((key) => !filters[key] || data.look[key] === filters[key])) return false;
    return [profile.name, data.description, data.lookName, version?.invariants ?? "", ...Object.values(data.look)]
      .join(" ").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());
  });
  const hasFilters = search.trim().length > 0 || FILTERS.some(key => filters[key]);
  const visiblePresets = CHARACTER_STUDIO_PRESETS.filter(item => item.name.includes(search.trim()) && FILTERS.every(key => !filters[key] || item.look[key] === filters[key]));
  const shownPresets = layout === "grid" ? visiblePresets.slice(0, presetLimit) : visiblePresets;
  const libraryCards = tab === "official" ? shownPresets : visible;
  const showCreateCard = tab === "mine" && !archived && !hasFilters;
  const carouselCount = libraryCards.length + Number(showCreateCard);
  const activeSlide = Math.min(carouselIndex, Math.max(0, carouselCount - 1));
  const selectedCard = layout === "carousel" ? libraryCards[activeSlide - Number(showCreateCard)]
    : libraryCards.find(item => item.id === librarySelection) ?? (tab === "official" ? shownPresets[0] : undefined);
  const preview = currentVersion?.references.find((ref) => ref.role === "front") ?? currentVersion?.references[0];
  const editorPreview = editor.references.find(ref => ref.id === previewId) ?? editor.references[0];
  const faceControl = FACE_SECTIONS[faceSection] ?? FACE_SECTIONS[0];
  const compareSrc = (originalReferences.current.find(ref => ref.id === editorPreview?.id) ??
    undo.find(entry => entry.references.some(ref => ref.id === editorPreview?.id))?.references.find(ref => ref.id === editorPreview?.id))?.source.src;
  const currentAdjustments = editSection === 3 ? BODY_ADJUSTMENTS : FACE_ADJUSTMENTS;
  const skinCleanup = editor.look.skinCleanup ?? "";
  const catchlight = editor.look.catchlight ?? "";
  const copyLook = editSection === 4 && lookMode === "AI 生成";
  const stylingKind = lookMode === "服装" ? "outfit" : lastStylingKind === "outfit" ? "hair" : lastStylingKind;
  const changedMakeup = JSON.stringify(editor.styling.makeup) !== JSON.stringify(lastRendered.current.styling.makeup);
  const changedPreset = editor.styling.presets[stylingKind] !== lastRendered.current.styling.presets[stylingKind];
  const colorField = stylingKind === "hair" ? "hairColor" : "lipColor";
  const stylingColor = stylingKind === "outfit" ? "" : editor.look[colorField] ?? "";
  const hasRetouch = Object.entries(editor.visual.adjustments).some(([key, amount]) => amount && currentAdjustments.has(key));
  const hasComparison = Boolean(editorPreview && (candidate || compareSrc && compareSrc !== editorPreview.source.src ||
    editor.visual.marks.length || hasRetouch));
  const canGenerateEdit = editSection === 1 ? hasRetouch || changedMakeup || Boolean(skinCleanup || catchlight || smartEdit && smartInstruction.trim())
    : editSection === 2 ? editor.visual.marks.length > 0
    : editSection === 3 ? hasRetouch || Boolean(editor.look.body?.trim())
    : copyLook ? Boolean(lookReference || lookPrompt.trim()) && (styleMode !== "妆造复刻" || !!lookReference)
    : changedPreset || Boolean(stylingColor && stylingColor !== lastRendered.current.look[colorField]);
  const go = (view: typeof screen) => { setScreen(view); setError(null); setStatus(""); setCreateMenu(false); setImportMenu(false); setAgeMenu(false); setSaveMenu(null); };
  const moveCarousel = (index: number) => {
    const track = rail.current;
    if (!track) return;
    const items = track.querySelectorAll<HTMLElement>("button[data-slide]");
    const item = items[Math.min(items.length - 1, Math.max(0, index))];
    if (item) track.scrollTo({
      left: item.offsetLeft + (item.offsetWidth - track.clientWidth) / 2,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  };
  const openDetail = (profile: BrandModelProfile, version = characterReferenceVersion(profile.versions, profile.currentVersionId)) => {
    if (!version) return;
    setSelection({ profileId: profile.id, versionId: version.id });
    go("detail");
  };
  const openEditor = (draft = newEditor(), sourcePicker: typeof picker = null) => {
    setEditor(draft);
    setEditSection(draft.references.length ? 1 : 0);
    setFaceSection(0);
    setPreviewMode(draft.references.length ? "face" : "body");
    setPreviewId(null);
    setMark(null);
    setLookMode("造型");
    setLastStylingKind("hair");
    setLastMakeupCategory(undefined);
    setLookReference(null);
    setLookPrompt("");
    setStyleMode("人设定制造型");
    setPickingLook(false);
    setGenerateAssets(false);
    setUndo([]);
    setRedo([]);
    setCandidate(null);
    originalReferences.current = draft.references;
    lastRendered.current = draft;
    setComparing(false);
    setSmartEdit(false);
    setSmartInstruction("");
    setVoiceMode(draft.voiceAssetId ? "我的音色" : "音色库");
    setVoiceResults([]);
    go("editor");
    setPicker(sourcePicker);
  };
  const run = async (action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true); setError(null); setStatus("");
    try { await action(); }
    catch (failure) { setError(failure); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const saveProfile = (profile: BrandModelProfile) => {
    queryClient.setQueryData<readonly BrandModelProfile[]>(CHARACTER_LIBRARY_QUERY_KEY, (before = []) =>
      [profile, ...before.filter((item) => item.id !== profile.id)]);
  };
  const generate = (request: CharacterGenerationDraft) => {
    const selected = request.kind === "image" ? imageModels.find(model => model.value === imageModel &&
      (request.sources.length ? model.imageToImage : model.textToImage)) : undefined;
    return onGenerate(selected ? { ...request, imageModel: { providerId: selected.providerId, modelDefinitionId: selected.modelDefinitionId } } : request);
  };
  const imageModelPicker = (withReference: boolean) => {
    const models = imageModels.filter(model => withReference ? model.imageToImage : model.textToImage);
    if (!models.length) return null;
    return <CanvasSelect ariaLabel="图片生成模型" value={models.some(model => model.value === imageModel) ? imageModel : ""}
      options={[{ label: "画布默认模型", value: "" }, ...models]} className="character-studio__model" disabled={busy} onChange={setImageModel} />;
  };
  const saveDraft = (addToCanvas: boolean, saveAsNew = false) => run(async () => {
    setSaveMenu(null);
    if (!editor.name.trim()) throw new Error("请填写角色名称。");
    if (!editor.references.length) throw new Error("请导入至少一张角色参考图。");
    const profileToUpdate = saveAsNew ? undefined : editor.profile;
    const name = saveAsNew && editor.profile?.name === editor.name.trim() ? editor.name.trim() + " - 副本" : editor.name.trim();
    let references = editor.references;
    if (generateAssets && !references.some(item => item.role === "three_quarter") && references.length < CHARACTER_REFERENCE_LIMIT) {
      const template = CHARACTER_IMAGE_DRAFTS[3];
      const source = await generate({ kind: "image", name: `${editor.name} · ${template.label}`,
        prompt: `${characterPrompt(editor.name, editor, editor.invariants)}\n${template.instruction}`, sources: [editorPreview!.source] });
      references = [...references, { id: crypto.randomUUID(), role: template.role, source }];
      setEditor(before => ({ ...before, references }));
    }
    let voiceAssetId = editor.voiceAssetId;
    if (editor.voiceSource) {
      voiceAssetId = await withCharacterSourcePaths([editor.voiceSource], async ([path]) => {
        const asset = await localBase64AssetClient.importAsset({ localPath: path!, name: editor.name + " · 音色" });
        rememberSavedAudioVoice(asset);
        return asset.id;
      });
    }
    const profile = await withCharacterSourcePaths(references.map(ref => ref.source), (paths) =>
      saveBrandModelVersion({
        ...(profileToUpdate ? { profileId: profileToUpdate.id, expectedCurrentVersionId: profileToUpdate.currentVersionId } : {}),
        brandName: editor.profile?.brandName ?? CHARACTER_BRAND, name,
        description: encodeCharacterVersion({ ...editor, description: editor.description.trim() || editor.name.trim(), voiceAssetId }),
        invariants: editor.invariants.trim() || "保持参考图中角色的五官、脸型、身材与辨识特征一致。",
        references: references.map((ref, index) => ({ role: ref.role, label: ref.source.label, sourcePath: paths[index]! })),
      }));
    saveProfile(profile);
    const version = profile.versions[0];
    if (!version) throw new Error("角色版本保存失败，请在角色库刷新。");
    openDetail(profile, version);
    const approved = await approveBrandModelVersion({ profileId: profile.id, versionId: version.id, expectedSignature: version.signature });
    saveProfile(approved);
    if (addToCanvas) {
      await onUse(characterCanvasSelection(selectBrandModelVersion(approved, version)));
      onClose();
    } else {
      go("library");
      setStatus("已保存角色。");
    }
  });
  const renderSaveButton = (addToCanvas: boolean) => {
    const menu = addToCanvas ? "canvas" : "save";
    const expanded = saveMenu === menu;
    const label = addToCanvas ? targetName ? "保存并应用到" + targetName : "保存并添加到画布" : "保存";
    return <div className="character-studio__save-action"
      onBlur={event => { if (expanded && !event.currentTarget.contains(event.relatedTarget)) setSaveMenu(null); }}>
      <button type="button" className={addToCanvas ? "character-studio__primary" : undefined}
        aria-expanded={editor.profile ? expanded : undefined} disabled={busy || !!candidate || !editorPreview}
        onClick={() => { if (editor.profile) setSaveMenu(expanded ? null : menu); else void saveDraft(addToCanvas); }}>{label}</button>
      {expanded ? <div className="character-studio__reference-popover" role="group" aria-label={label + "方式"}>
        <button type="button" onClick={() => { void saveDraft(addToCanvas); }}>更新当前角色</button>
        <button type="button" onClick={() => { void saveDraft(addToCanvas, true); }}>保存为新角色</button>
      </div> : null}
    </div>;
  };
  const apply = () => {
    if (!currentProfile || !currentVersion) return;
    void run(async () => {
      const checked = await validateBrandModelVersion({
        profileId: currentProfile.id, versionId: currentVersion.id, expectedSignature: currentVersion.signature,
      });
      await onUse(characterCanvasSelection(selectBrandModelVersion(currentProfile, checked)));
      onClose();
    });
  };
  const share = () => {
    if (!currentProfile || !currentVersion) return;
    void run(async () => {
      const checked = await validateBrandModelVersion({
        profileId: currentProfile.id, versionId: currentVersion.id, expectedSignature: currentVersion.signature,
      });
      const role = selectBrandModelVersion(currentProfile, checked);
      const image = role.references.find(reference => reference.role === preview?.role) ?? role.references[0];
      if (!image) throw new Error("当前角色版本缺少参考图。");
      await saveSharedProductionAsset({
        sourceKey: JSON.stringify(["character-studio", currentProfile.id, checked.id]),
        kind: "character",
        name: role.name,
        description: characterPrompt(role.name, characterVersionInfo(role.description), role.invariants),
        media: { target: { kind: "local_file", path: image.path, mediaType: "image" } },
      });
      setStatus("角色已加入共享资产。");
    });
  };
  const useLibraryCard = async (item: SquareCharacterSource) => onUse(await selectCharacterForCanvas(item));
  const editLibraryCard = (item: SquareCharacterSource) => {
    const draft = editorFromLibraryCard(item);
    if (draft) openEditor(draft);
  };
  const generateAgeVariant = (item: BrandModelProfile | CharacterStudioPreset, age: string) => void run(async () => {
    const version = "versions" in item ? characterReferenceVersion(item.versions, item.currentVersionId) : null;
    const base = "source" in item ? { ...newEditor(), description: item.name, look: item.look,
      references: [{ id: item.id, role: "full_body" as const, source: item.source }] } : version ? editorFromVersion(item, version, true) : null;
    const reference = base?.references.find(ref => ref.role === "full_body") ?? base?.references[0];
    if (!base || !reference) throw new Error("角色缺少可用参考图。");
    const draft = { ...base, name: `${item.name} · ${age}`, look: { ...base.look, age } };
    const source = await generate({ kind: "image", name: draft.name, sources: [reference.source],
      prompt: `${characterPrompt(draft.name, draft, draft.invariants)}\n将参考图角色改为${age}，相应调整外观年龄，保持五官辨识度、发色、服饰风格以及全身构图。` });
    openEditor({ ...draft, visual: EMPTY_CHARACTER_VISUAL, references: [{ id: crypto.randomUUID(), role: "full_body", source }] });
    setStatus("年龄版本已生成。");
  });
  const addPicked = (source: CharacterMediaSource, purpose?: CharacterImageDraft["role"]) => {
    if (picker === "image" && pickingLook) {
      setLookReference(source);
      setPickingLook(false);
    } else if (picker === "audio") {
      setEditor((before) => ({ ...before, voiceSource: source, voiceAssetId: null }));
    } else {
      const id = crypto.randomUUID();
      setEditor((before) => {
        if (before.references.length >= CHARACTER_REFERENCE_LIMIT) return before;
        const role = purpose ?? CHARACTER_REF_ROLES.find((item) => !before.references.some((ref) => ref.role === item.value))?.value ?? "detail";
        return { ...before, references: [...before.references, { id, role, source }] };
      });
      if (editor.references.length === 0) setPreviewId(id);
    }
    setPicker(null);
  };
  const referenceFromFile = async () => {
    const path = (await pickLocalMediaFiles(["image"], { multiple: false }))[0];
    return path ? { path, src: toMediaSrc(path), label: path.split(/[\\/]/).at(-1) || "角色参考" } : null;
  };
  const createCharacter = () => { setEditor(newEditor()); go("create"); };
  const setStylingPreset = (kind: StylingKind, id: string) => {
    setLastStylingKind(kind);
    setEditor(before => ({ ...before, look: { ...before.look, [kind]: "" },
      styling: { ...before.styling, presets: { ...before.styling.presets, [kind]: id } } }));
  };
  const historyEntry = (): CharacterHistoryEntry => ({ visual: editor.visual, look: editor.look, styling: editor.styling,
    references: editor.references, previewId, rendered: lastRendered.current });
  const commitImage = (reference: CharacterImageDraft, visual: CharacterVisual, look = editor.look) => {
    const previous = { ...historyEntry(), visual, look };
    setUndo(before => [...before.slice(-29), previous]);
    setRedo([]);
    setEditor(before => ({ ...before, visual, look, references: before.references.map(ref => ref.id === reference.id ? reference : ref) }));
    setPreviewId(reference.id);
    setComparing(false);
  };
  const resolveCandidate = (accept: boolean) => {
    if (!candidate) return;
    if (accept) {
      commitImage(candidate.reference, editor.visual, candidate.look);
      lastRendered.current = { styling: { ...lastRendered.current.styling, presets: editor.styling.presets }, look: candidate.look };
    }
    setCandidate(null);
    setComparing(false);
    setStatus(accept ? "已采用候选造型。" : "已丢弃候选造型。");
  };
  const generatePortrait = (creating: boolean) => void run(async () => {
    const base = editorPreview?.source;
    if (!creating && !editorPreview) throw new Error("请先选择角色参考图。");
    if (!creating && editSection === 2 && editorPreview) {
      if (!base?.src) throw new Error("无法读取当前参考图，请重新选择图片。");
      const image = await saveVideoEditFrame(await renderCharacterMarks(base.presetUrl ?? base.src, editor.visual.marks));
      commitImage({ ...editorPreview, source: { label: editor.name + " · 特征", path: image.path, src: toMediaSrc(image.path) } },
        { ...editor.visual, marks: [] });
      setMark(null);
      setStatus("角色特征已合成。");
      return;
    }
    const makeupCategory = !creating && editSection === 1 && changedMakeup
      ? lastMakeupCategory ?? MAKEUP_CATEGORIES.find(category => editor.styling.makeup[category]) : undefined;
    const selectedTile = makeupCategory ? makeupTiles(makeupCategory).find(tile => tile.id === editor.styling.makeup[makeupCategory]?.id)
      : !creating && editSection === 4 && !copyLook && changedPreset ? findStylingTile(stylingKind, editor.styling.presets[stylingKind]) : undefined;
    const styleReference = !creating && copyLook ? lookReference : selectedTile ? { label: selectedTile.name, presetUrl: selectedTile.url } : null;
    const activeVisual = editSection === 1 || editSection === 3 ? Object.fromEntries(
      Object.entries(editor.visual.adjustments).filter(([key]) => currentAdjustments.has(key))) : {};
    const activeStyling = { presets: {}, makeup: editSection === 1 && changedMakeup ? editor.styling.makeup : {} };
    const activeLook: CharacterLook = editSection === 1 ? { skinCleanup, catchlight }
      : editSection === 3 ? { body: editor.look.body ?? "" } : stylingColor && !copyLook ? { [colorField]: stylingColor } : {};
    const editDescription = editSection === 1 ? "仅调整以下指定的面部区域，保留发型、服装、肤色基调和背景。"
      : editSection === 3 ? "仅调整指定的身体比例，保持面部五官、服装、姿态和背景一致。"
      : copyLook && styleMode === "妆造复刻" ? "从第二张图复刻指定的妆造；未指定范围时可借鉴发型、妆容和服装。"
      : copyLook && styleMode === "人设定制造型" ? "根据下方人设或场景设计贴合场合的造型，保留现有角色的身份、姿势和拍摄背景。" : "";
    const prompt = creating
      ? [characterPrompt(editor.name, editor, editor.invariants), CHARACTER_IMAGE_DRAFTS[1].instruction].join("\n")
      : [characterPrompt(editor.name, { description: editDescription, look: activeLook,
        visual: { adjustments: activeVisual, marks: [] }, styling: activeStyling }, editor.invariants),
        "以第一张参考图为准，保留原角色身份、镜头构图和未指定的全部细节。",
        editorPreview?.role === "full_body" ? "保持从头到脚的完整全身照，鞋和双脚完整入画，不裁切。" : "",
        copyLook ? lookPrompt.trim() : "",
        editSection === 1 && smartEdit ? smartInstruction.trim() : "",
        styleReference ? `第二张图只提供${selectedTile ? `${makeupCategory ?? STYLING_LABELS[stylingKind]}「${selectedTile.name}」` : "发型、妆容或服装"}参考，忽略其中的人脸、身材、姿态和背景。` : "",
      ].filter(Boolean).join("\n");
    const source = await generate({ kind: "image", name: editor.name + (creating ? " · 全身" : " · 造型"), prompt,
      sources: [...(base ? [base] : []), ...(styleReference ? [styleReference] : [])] });
    const ref: CharacterImageDraft = { id: creating ? crypto.randomUUID() : editorPreview!.id,
      role: creating ? "full_body" : editorPreview!.role, source };
    if (creating) openEditor({ ...editor, references: [ref] });
    else if (editSection === 4) {
      setCandidate({ reference: ref, look: copyLook && lookPrompt.trim() ? { ...editor.look, styling: lookPrompt.trim() } : editor.look });
      setStatus("候选造型已生成。");
      return;
    } else {
      const look = editSection === 1 ? { ...editor.look, skinCleanup: "", catchlight: "" } : { ...editor.look, body: "" };
      commitImage(ref, { ...editor.visual, adjustments: Object.fromEntries(
        Object.entries(editor.visual.adjustments).filter(([key]) => !currentAdjustments.has(key))) }, look);
      lastRendered.current = { styling: editor.styling, look };
      setSmartInstruction("");
    }
    setStatus("角色图片已生成。");
  });
  const savePreview = (png: string) => void run(async () => {
    if (editor.references.length >= CHARACTER_REFERENCE_LIMIT) throw new Error("参考图已达到上限，请先移除一张。");
    const frame = await saveVideoEditFrame(png);
    addPicked({ path: frame.path, src: toMediaSrc(frame.path), label: "造型预览.png" }, "detail");
    setStatus("已将本地预览添加为参考图。");
  });
  const beginVisualEdit = () => {
    setUndo(before => [...before.slice(-29), historyEntry()]);
    setRedo([]);
  };
  const setVisual = (visual: CharacterVisual) => setEditor(before => ({ ...before, visual }));
  const changeVisual = (visual: CharacterVisual) => {
    beginVisualEdit();
    setVisual(visual);
  };
  const stepVisual = (forward: boolean) => {
    const stack = forward ? redo : undo;
    const next = stack.at(-1);
    if (!next) return;
    const [setHistory, setOpposite] = forward ? [setRedo, setUndo] : [setUndo, setRedo];
    setHistory(stack.slice(0, -1));
    setOpposite(before => [...before, historyEntry()]);
    const { previewId: restoredId, rendered, ...restored } = next;
    lastRendered.current = rendered;
    setEditor(before => ({ ...before, ...restored }));
    setPreviewId(restoredId);
    setComparing(false);
  };
  const adjustment = (label: string) => {
    const key: CharacterAdjustment = characterAdjustmentKey(label);
    const value = editor.visual.adjustments[key] ?? 0;
    return <label key={key} className="character-studio__slider">
      <span>{label}{!characterAdjustmentHasPreview(label) ? <i aria-label="生成后生效" data-tooltip="生成后生效">ⓘ</i> : null}<output>{value}</output></span>
      <input aria-label={label} type="range" min={faceSection === 0 && editSection === 1 ? 0 : -100} max={100} value={value} disabled={busy}
        onPointerDown={beginVisualEdit} onKeyDown={event => {
          if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(event.key)) beginVisualEdit();
        }} onChange={(event) => {
        const amount = event.currentTarget.valueAsNumber;
        setEditor(before => ({ ...before, visual: {
          ...before.visual, adjustments: { ...before.visual.adjustments, [key]: amount },
        } }));
      }} />
    </label>;
  };
  const lookField = (key: CharacterField) => {
    const field = CHARACTER_FIELDS[key];
    const change = (value: string) => setEditor(before => ({ ...before, look: { ...before.look, [key]: value } }));
    return field.options.length ? <label key={key}>{field.label}<CanvasSelect ariaLabel={field.label} value={editor.look[key] ?? ""}
      options={[{ value: "", label: "未指定" }, ...field.options.map(label => ({ label, value: label }))]} onChange={change} /></label>
      : <label key={key}>{field.label}<textarea value={editor.look[key] ?? ""} onChange={(event) => change(event.target.value)} /></label>;
  };
  const lookChoices = (key: CharacterField) => {
    const { label, options } = CHARACTER_FIELDS[key];
    const selected = editor.look[key] ?? "";
    return <div className="character-studio__choice-group" key={key} role="group" aria-label={label}>
      <h3>{label}</h3><div className="character-studio__feature-tiles">{["", ...options].map(value => (
        <button type="button" key={value} disabled={busy} aria-pressed={value === selected} onClick={() =>
          setEditor(before => ({ ...before, look: { ...before.look, [key]: value } }))}>{value || "无"}</button>
      ))}</div>
    </div>;
  };
  const imageDraft = (template: typeof CHARACTER_IMAGE_DRAFTS[number], fromDetail: boolean) => {
    const name = fromDetail ? currentProfile?.name ?? "" : editor.name;
    const data = fromDetail ? info : editor;
    if (!data || !data.description.trim()) { setError(new Error("请先描述角色的外观与造型。")); return; }
    void run(async () => {
      const source = await generate({
        kind: "image", name: (name.trim() || "新角色") + " · " + template.label,
        prompt: characterPrompt(name.trim() || "新角色", data, fromDetail ? currentVersion?.invariants ?? "" : editor.invariants)
          + "\n" + template.instruction,
        sources: fromDetail ? (currentVersion?.references.slice(0, 2).map((ref) => ({ label: ref.label, path: ref.path })) ?? [])
          : editor.references.slice(0, 2).map((ref) => ref.source),
      });
      const draft = fromDetail && currentProfile && currentVersion ? editorFromVersion(currentProfile, currentVersion, false) : editor;
      const id = crypto.randomUUID();
      openEditor({ ...draft, references: [{ id, role: template.role, source }, ...draft.references.filter(item => item.role !== template.role)].slice(0, CHARACTER_REFERENCE_LIMIT) });
      setPreviewId(id);
      setStatus(`${template.label}已生成，保存后更新角色资产。`);
    });
  };
  const audioDraft = (fromDetail: boolean) => {
    const assetId = fromDetail ? info?.voiceAssetId : editor.voiceAssetId;
    const source = fromDetail ? undefined : editor.voiceSource;
    const recorded: CharacterMediaSource | undefined = assetId
      ? { label: "角色音色参考", target: { kind: "local_base64_asset", mediaType: "audio", assetId } } : undefined;
    if (!line.trim()) { setError(new Error("请先填写试听台词。")); return; }
    void run(async () => {
      await onDraft({
        kind: "audio", name: (fromDetail ? currentProfile?.name : editor.name.trim()) || "角色音色",
        prompt: line.trim(), sources: source ? [source] : recorded ? [recorded] : [],
      });
      onSuspend();
    });
  };
  const toolbar = (
    <div className="character-studio__toolbar">
      {FILTERS.map((key) => <CanvasSelect key={key} ariaLabel={CHARACTER_FIELDS[key].label}
        value={filters[key] ?? ""} options={[{ value: "", label: CHARACTER_FIELDS[key].label },
          ...CHARACTER_FIELDS[key].options.map((label) => ({ value: label, label }))]}
        onChange={(value) => setFilters(before => ({ ...before, [key]: value }))}
        chevronIcon={<LibTVMediaIcon name="icon-chevron-down-small" size={12} />} />)}
      {searchOpen ? <input ref={searchRef} type="search" placeholder="搜索角色名称、描述" aria-label="搜索角色"
        value={search} onChange={(event) => setSearch(event.target.value)} /> :
        <button type="button" aria-label="搜索角色" data-tooltip="搜索角色" onClick={() => {
          setSearchOpen(true); window.requestAnimationFrame(() => searchRef.current?.focus());
        }}><LibTVMediaIcon name="icon-search" size={18} /></button>}
      <div className="character-studio__view-controls">
        {tab === "mine" ? <button type="button" aria-pressed={archived} aria-label="已归档角色" data-tooltip="已归档角色"
          onClick={() => setArchived(value => !value)}><LibTVMediaIcon name="icon-filter" size={17} /></button>
          : null}
        <button type="button" aria-pressed={multiple} aria-label="多选" data-tooltip="多选" onClick={() => { setMultiple(!multiple); setPicked([]); }}>
          <LibTVMediaIcon name="icon-filter" size={17} /></button>
        <div role="group" aria-label="角色显示方式">
          <button type="button" aria-label="画廊视图" aria-pressed={layout === "carousel"} onClick={() => setLayout("carousel")}>
            <LibTVMediaIcon name="character-layout-carousel" size={18} /></button>
          <button type="button" aria-label="宫格视图" aria-pressed={layout === "grid"} onClick={() => setLayout("grid")}>
            <LibTVMediaIcon name="character-layout-grid" size={18} /></button>
        </div>
      </div>
    </div>
  );
  const voiceFields = (fromDetail: boolean) => (
    <div className="character-studio__voice">
      <VoicePlayer assetId={fromDetail ? info?.voiceAssetId ?? null : editor.voiceAssetId}
        preview={fromDetail ? undefined : editor.voiceSource?.src} />
      {!fromDetail ? <div className="character-studio__face-categories" role="group" aria-label="音色来源">
        {(["音色库", "我的音色", "AI 生成"] as const).map(mode => <button key={mode} type="button" disabled={busy}
          aria-pressed={voiceMode === mode} onClick={() => setVoiceMode(mode)}>{mode}</button>)}
      </div> : null}
      {!fromDetail && voiceMode !== "AI 生成" ? <CharacterVoicePicker key={voiceMode} name={voiceMode}
        items={voiceMode === "我的音色" ? savedAudioVoices() : CHARACTER_VOICES} disabled={busy}
        selected={voiceMode === "我的音色" ? editor.voiceAssetId ?? undefined : CHARACTER_VOICES.find(voice => voice.previewUrl === editor.voiceSource?.sampleUrl)?.id}
        onSelect={item => setEditor(before => ({ ...before, voiceAssetId: item.assetId ?? null,
          voiceSource: item.assetId || !item.previewUrl ? undefined : { label: item.name, src: item.previewUrl, sampleUrl: item.previewUrl },
          look: { ...before.look, voice: item.name } }))} /> : null}
      {!fromDetail && voiceMode === "我的音色" ? <div className="character-studio__actions">
        <button type="button" onClick={() => setPicker("audio")}><LibTVMediaIcon name="library-q4-voice" size={16} />
          {editor.voiceSource?.label || (editor.voiceAssetId ? "更换音色参考" : "选择音色参考")}</button>
        {editor.voiceAssetId || editor.voiceSource ? <button type="button" onClick={() => setEditor(before => ({
          ...before, voiceAssetId: null, voiceSource: undefined,
        }))}>移除音色参考</button> : null}
      </div> : null}
      {!fromDetail && voiceMode === "AI 生成" ? <>
        {lookField("voice")}
        <button type="button" disabled={busy} onClick={() => void run(async () => {
          const voicePrompt = editor.look.voice?.trim() || [editor.look.gender, editor.look.age, editor.description,
            "普通话发音清晰，语速自然，情绪克制，音质清晰且稳定。"].filter(Boolean).join("，");
          const voiceSource = await onGenerate({ kind: "audio", name: editor.name + " · 音色", prompt: voicePrompt, sources: [] });
          setEditor(before => ({ ...before, voiceSource, voiceAssetId: null }));
          setVoiceResults(before => [voiceSource, ...before]);
          setStatus("音色已生成，可以试听并随角色保存。");
        })}>生成音色</button>
        <h3>生成历史</h3>
        <ul className="character-studio__voices" aria-label="生成历史">
          {voiceResults.map((source, index) => <li key={source.path ?? index}><button type="button" disabled={busy}
            aria-pressed={source === editor.voiceSource} onClick={() => setEditor(before => ({ ...before, voiceSource: source, voiceAssetId: null }))}>
            {source.label} {voiceResults.length - index}</button></li>)}
        </ul>
      </> : null}
      <label>试听台词<input value={line} onChange={(event) => setLine(event.target.value)} /></label>
      <button type="button" onClick={() => audioDraft(fromDetail)}>创建音频试听节点</button>
    </div>
  );
  if (!open) return null;
  return createPortal(
    <div className="character-studio-scrim" onPointerDown={(event) => {
      if (event.target === event.currentTarget && !busy) onClose();
    }}>
      <section ref={trap.ref} {...trap.containerProps} className="character-studio" role="dialog"
        aria-modal="true" aria-label="角色造型室" tabIndex={-1}>
        <header className="character-studio__header">
          {screen === "library" ? <div className="character-studio__tabs" role="group" aria-label="角色库">
            {(["mine", "official"] as const).map(value => <button key={value} type="button" aria-pressed={tab === value} onClick={() => {
              setTab(value); setCarouselIndex(0); setLibrarySelection(null); setPicked([]); setPresetLimit(30); setAgeMenu(false);
              if (rail.current) rail.current.scrollLeft = 0;
            }}>{value === "mine" ? "我的角色库" : "官方角色库"}</button>)}
          </div> : <div className="character-studio__heading">
            <button type="button" disabled={busy} aria-label="返回" onClick={() => {
              if (picker) { setPicker(null); setPickingLook(false); return; }
              go(screen === "editor" && editor.profile ? "detail" : "library");
            }}><LibTVMediaIcon name="icon-chevron-left" size={17} /></button>
            {screen === "detail" ? <h2>{currentProfile?.name}</h2> : screen === "preset" ? <h2>{presetDetails?.name}</h2> : null}
          </div>}
          <button type="button" className="character-studio__close" aria-label="关闭角色造型室" disabled={busy} onClick={onClose}>
            <LibTVMediaIcon name="close" size={18} /></button>
        </header>
        {error ? <div className="character-studio__error"><ErrorAlert error={error} /></div> : null}
        {status ? <p className="character-studio__status" role="status">{status}</p> : null}
        {busy ? <p className="character-studio__status" role="status">正在处理角色素材…</p> : null}
        {screen === "library" ? <>
          {toolbar}
          {query.isPending ? <p className="character-studio__status" role="status">正在读取本机角色…</p> : null}
          {query.error ? <div className="character-studio__error"><ErrorAlert error={query.error} />
            <button type="button" onClick={() => { void query.refetch(); }}>重新读取角色库</button></div> : null}
          <div ref={rail} className="character-studio__gallery" data-layout={layout}
            onPointerDown={(event) => {
              carouselDrag.current = null;
              if (layout !== "carousel" || event.button !== 0 || event.pointerType === "touch") return;
              carouselDrag.current = {
                pointer: event.pointerId, x: event.clientX, scroll: event.currentTarget.scrollLeft, moved: false,
              };
            }} onPointerMove={(event) => {
              const drag = carouselDrag.current;
              if (!drag || drag.pointer !== event.pointerId) return;
              if ((event.buttons & 1) === 0) {
                if (!drag.moved) carouselDrag.current = null;
                return;
              }
              const distance = event.clientX - drag.x;
              if (!drag.moved && Math.abs(distance) < 8) return;
              const track = event.currentTarget;
              if (!drag.moved) {
                drag.moved = true;
                track.setPointerCapture(event.pointerId);
                track.dataset["dragging"] = "true";
              }
              track.scrollLeft = drag.scroll - distance;
            }} onLostPointerCapture={(event) => {
              delete event.currentTarget.dataset["dragging"];
              moveCarousel(carouselPosition(event.currentTarget));
            }} onClickCapture={(event) => {
              const moved = carouselDrag.current?.moved;
              carouselDrag.current = null;
              if (moved && event.detail > 0) event.stopPropagation();
            }} onDragStart={(event) => event.preventDefault()}
            onScroll={(event) => {
              if (layout === "carousel") setCarouselIndex(carouselPosition(event.currentTarget));
            }} onKeyDown={(event) => {
              if (layout !== "carousel" || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
              event.preventDefault();
              moveCarousel(activeSlide + (event.key === "ArrowLeft" ? -1 : 1));
            }}>
            {showCreateCard ? <button className="character-studio__new-card" type="button" data-slide
              data-active={layout === "carousel" && activeSlide === 0} aria-label="创建新角色" onClick={() => setCreateMenu(value => !value)}>
              <CharacterMannequin /><span>创建新角色</span>
            </button> : null}
            {libraryCards.map((card, index) => {
              const version = "versions" in card ? characterReferenceVersion(card.versions, card.currentVersionId) : undefined;
              const cover = version?.references.find((ref) => ref.role === "full_body") ?? version?.references[0];
              const src = "source" in card ? card.source.src : cover ? toMediaSrc(cover.path) : null;
              const selected = selectedCard?.id === card.id;
              return <button className="character-studio__card" key={card.id} type="button" data-slide
                data-active={layout === "carousel" && index + Number(showCreateCard) === activeSlide}
                aria-pressed={multiple ? picked.includes(card.id) : selected}
                onClick={() => {
                  setAgeMenu(false);
                  if (multiple) setPicked(items => items.includes(card.id) ? items.filter(id => id !== card.id) : [...items, card.id]);
                  if (layout === "carousel") moveCarousel(index + Number(showCreateCard));
                  else setLibrarySelection(card.id);
                }}>
                {src ? <img src={src} alt="" loading="lazy" /> : <LibTVMediaIcon name="asset-character" size={64} />}
                <span>{card.name}</span>
              </button>;
            })}
            {layout === "grid" && tab === "official" && shownPresets.length < visiblePresets.length ?
              <button type="button" className="character-studio__load-more" onClick={() => setPresetLimit(value => value + 30)}>加载更多</button> : null}
            {!libraryCards.length && (hasFilters || archived) ? <p className="character-studio__status">没有匹配的角色</p> : null}
          </div>
          {layout === "carousel" && carouselCount > 1 ? <><div className="character-studio__arrows">
            <button type="button" aria-label="向前浏览" disabled={activeSlide === 0} onClick={() => moveCarousel(activeSlide - 1)}>
              <LibTVMediaIcon name="icon-chevron-left" size={14} /></button>
            <button type="button" aria-label="向后浏览" disabled={activeSlide >= carouselCount - 1} onClick={() => moveCarousel(activeSlide + 1)}>
              <LibTVMediaIcon name="icon-chevron-right-small" size={14} /></button>
          </div><input className="character-studio__scrollbar" type="range" aria-label="浏览角色"
            min={0} max={carouselCount - 1} value={activeSlide}
            onChange={(event) => moveCarousel(event.currentTarget.valueAsNumber)} /></> : null}
          <footer className="character-studio__footer character-studio__library-footer">
            <div className="character-studio__reference-menu">
              {createMenu ? <div className="character-studio__reference-popover" role="group" aria-label="创建方式">
                <button type="button" onClick={createCharacter}><LibTVMediaIcon name="character-create" size={18} />生成新角色</button>
                <button type="button" aria-expanded={importMenu} onClick={() => setImportMenu(value => !value)}>
                  <LibTVMediaIcon name="character-import" size={18} />导入已有角色</button>
                {importMenu ? <>
                  <button type="button" onClick={() => void run(async () => {
                    const source = await referenceFromFile();
                    if (source) openEditor({ ...newEditor(), references: [{ id: crypto.randomUUID(), role: "front", source }] });
                  })}>从本地上传</button>
                  <button type="button" onClick={() => openEditor(newEditor(), "image")}>从我的资产选择</button>
                </> : null}
              </div> : null}
              <button type="button" aria-expanded={createMenu} onClick={() => setCreateMenu(value => !value)}>
                <LibTVMediaIcon name="character-create" size={19} />创建新角色</button>
            </div>
            {multiple ? <button type="button" className="character-studio__library-action" disabled={!picked.length || busy} onClick={() => void run(async () => {
              for (const id of picked) {
                const item = (tab === "official" ? CHARACTER_STUDIO_PRESETS : profiles).find(card => card.id === id);
                if (!item) throw new Error("所选角色已移除，请重新选择。");
                await useLibraryCard(item);
                setPicked(before => before.filter(value => value !== id));
              }
              onClose();
            })}>添加到画布{picked.length ? ` (${picked.length})` : ""}</button> : selectedCard ?
              <div className="character-studio__library-action">
                <button type="button" disabled={busy} onClick={() => {
                  if ("source" in selectedCard) { setPresetDetails(selectedCard); go("preset"); }
                  else openDetail(selectedCard);
                }}>查看角色资产</button>
                <div className="character-studio__reference-menu">
                  <button type="button" aria-label="生成其他年龄版本" data-tooltip="生成其他年龄版本" aria-expanded={ageMenu}
                    disabled={busy || ("versions" in selectedCard && selectedCard.archived)} onClick={() => setAgeMenu(value => !value)}><Sparkles size={16} /></button>
                  {ageMenu ? <div className="character-studio__reference-popover" role="group" aria-label="目标年龄段">
                    {CHARACTER_FIELDS.age.options.map(age => <button key={age} type="button" disabled={busy}
                      onClick={() => generateAgeVariant(selectedCard, age)}>{age}</button>)}
                  </div> : null}
                </div>
                <button type="button" disabled={busy || ("versions" in selectedCard && selectedCard.archived)} onClick={() => void run(async () => {
                  await useLibraryCard(selectedCard); onClose();
                })}>添加到画布</button>
                <button type="button" className="character-studio__primary" disabled={busy || ("versions" in selectedCard && selectedCard.archived)}
                  onClick={() => editLibraryCard(selectedCard)}>编辑角色</button>
              </div> : null}
          </footer>
        </> : null}
        {screen === "preset" && presetDetails ? <>
          <main className="character-studio__creation-stage"><img src={presetDetails.source.src} alt={presetDetails.name} /></main>
          <footer className="character-studio__footer">
            <button type="button" disabled={busy} onClick={() => void run(async () => { await useLibraryCard(presetDetails); onClose(); })}>添加到画布</button>
            <button type="button" className="character-studio__primary" disabled={busy} onClick={() => editLibraryCard(presetDetails)}>编辑角色</button>
          </footer>
        </> : null}
        {screen === "create" ? <>
          {!picker ? <><div className="character-studio__creation-stage"><h2>创建你的新角色</h2>
            {editorPreview?.source.src ? <img src={editorPreview.source.src} alt="角色参考图" /> : <CharacterMannequin />}</div>
          <div className="character-studio__composer-area">
          <div className="character-studio__composer-model">{imageModelPicker(Boolean(editorPreview))}</div>
          <footer className="character-studio__composer">
            <div className="character-studio__reference-menu">
              <button type="button" aria-label="选择参考图" aria-expanded={createMenu} data-tooltip="选择参考图"
                onClick={() => setCreateMenu(value => !value)}><LibTVMediaIcon name="character-asset-import" size={20} /></button>
              {createMenu ? <div className="character-studio__reference-popover">
                <button type="button" disabled={busy} onClick={() => void run(async () => {
                  const source = await referenceFromFile();
                  if (!source) return;
                  setEditor(before => ({ ...before, references: [{ id: crypto.randomUUID(), role: "front", source }] }));
                  setCreateMenu(false);
                })}><LibTVMediaIcon name="character-import" size={18} />从本地上传</button>
                <button type="button" onClick={() => { setCreateMenu(false); setPicker("image"); }}>
                  <LibTVMediaIcon name="asset-character" size={18} />从我的资产选择</button>
              </div> : null}
            </div>
            <textarea aria-label="描述你的角色特征" placeholder="描述你的角色特征" rows={1} disabled={busy}
              value={editor.description} onChange={(event) => setEditor(before => ({ ...before, description: event.target.value }))} />
            <button type="button" aria-label="生成角色" data-tooltip="生成角色" className="character-studio__primary"
              disabled={busy || (!editor.description.trim() && !editorPreview)} onClick={() => generatePortrait(true)}>
              <LibTVMediaIcon name="character-create" size={18} />
            </button>
          </footer>
          </div></> : null}
        </> : null}
        {screen === "detail" && currentProfile && currentVersion && info ? (
          <>
            <div className="character-studio__detail">
              <div className="character-studio__portrait">{preview ? <img src={toMediaSrc(preview.path)} alt={currentProfile.name} /> : null}</div>
              <div className="character-studio__details">
                <CanvasSelect ariaLabel="角色版本" value={currentVersion.id}
                  options={currentProfile.versions.map(version => ({
                    value: version.id, label: `版本 ${version.version} · ${version.status === "approved" ? "已批准" : "草稿"}`,
                  }))} onChange={(versionId) => setSelection({ profileId: currentProfile.id, versionId })} />
                {info.lookName ? <h3>{info.lookName}</h3> : null}
                <p>{info.description}</p><p>{currentVersion.invariants}</p>
                <div className="character-studio__tags">{[...Object.values(info.look), ...characterStylingInstructions(info.styling)]
                  .map((value, index) => <span key={index}>{value}</span>)}</div>
                <div className="character-studio__refs">{currentVersion.references.map((ref) => (
                  <figure key={ref.id}><img src={toMediaSrc(ref.path)} alt={ref.label} loading="lazy" />
                    <figcaption>{CHARACTER_REF_ROLES.find(item => item.value === ref.role)?.label}</figcaption></figure>
                ))}</div>
                {!currentProfile.archived ? <>
                  <h3>生成角色资产</h3>
                  <div className="character-studio__actions">{CHARACTER_IMAGE_DRAFTS.map(template =>
                    <button key={template.id} type="button" disabled={busy} onClick={() => imageDraft(template, true)}>{template.label}</button>)}</div>
                  {voiceFields(true)}
                </> : null}
              </div>
            </div>
            <footer className="character-studio__footer">
              <button type="button" disabled={busy} onClick={() => void run(async () => {
                const updated = await archiveBrandModel({ profileId: currentProfile.id, archived: !currentProfile.archived });
                saveProfile(updated);
                setStatus(updated.archived ? "角色已归档。" : "角色已恢复。");
              })}>{currentProfile.archived ? "恢复角色" : "归档角色"}</button>
              {!currentProfile.archived ? <>
                <button type="button" disabled={busy} onClick={() => openEditor(editorFromVersion(currentProfile, currentVersion, true))}>另存为新角色</button>
                <button type="button" disabled={busy} onClick={() => openEditor(editorFromVersion(currentProfile, currentVersion, false))}>编辑为新版本</button>
                {currentVersion.status === "approved" ? <button type="button" disabled={busy} onClick={share}>加入共享资产</button> : null}
                {currentVersion.status === "draft" ? <button type="button" className="character-studio__primary" disabled={busy}
                  onClick={() => void run(async () => {
                    saveProfile(await approveBrandModelVersion({
                      profileId: currentProfile.id, versionId: currentVersion.id, expectedSignature: currentVersion.signature,
                    }));
                    setStatus("当前版本已批准。");
                  })}>批准这个版本</button> :
                  <button type="button" className="character-studio__primary" disabled={busy} onClick={apply}>
                    {targetName ? "应用到" + targetName : "添加到画布"}</button>}
              </> : null}
            </footer>
          </>
        ) : null}
        {(screen === "editor" || screen === "create") && picker ? (
          <div className="character-studio__picker">
            <CanvasFeatureAssetPicker key={picker} kind={picker} targets={getSources(picker)} titleId={titleId}
              listAssets={listAssets} hasCloud={hasCloud} onBack={() => { setPicker(null); setPickingLook(false); }}
              onChoose={(key) => {
                const source = getSources(picker).find(item => item.key === key);
                if (source) addPicked({ ...source, src: source.previewSrc });
                else setError(new Error("画布素材已变化，请重新选择。"));
              }}
              onChooseAsset={(asset) => addPicked(characterSourceFromAsset(asset))}
              onChooseFile={async (path, signal) => {
                const selected = path ?? (await pickLocalMediaFiles([picker], { multiple: false }))[0];
                if (selected && !signal.aborted) addPicked({
                  path: selected, src: toMediaSrc(selected), label: selected.split(/[\\/]/).at(-1) || "角色参考",
                });
              }} />
          </div>
        ) : null}
        {screen === "editor" && !picker ? <>
          <div className="character-studio__editor">
            <nav className="character-studio__sections" aria-label="角色造型设置">
              <input className="character-studio__name" aria-label="角色名称" value={editor.name} disabled={busy}
                onChange={(event) => setEditor(before => ({ ...before, name: event.target.value }))} />
              <button className="character-studio__identity" type="button" aria-label="基本信息" aria-pressed={editSection === 0}
                disabled={busy || !!candidate} onClick={() => setEditSection(0)}>{[...FILTERS, "era" as const].map(key => editor.look[key]).filter(Boolean).join(" · ") || "基本信息"}</button>
              {EDIT_SECTIONS.slice(1).map((item, offset) => <button key={item.label} type="button" disabled={busy || !!candidate} aria-pressed={editSection === offset + 1}
                onClick={() => {
                  const index = offset + 1;
                  setEditSection(index);
                  setMark(null);
                  if (index === 1 || index === 2) setPreviewMode("face");
                  if (index === 3 || index === 4) setPreviewMode("body");
                }}><LibTVMediaIcon name={item.icon} size={18} />{item.label}</button>)}
              <div className="character-studio__visual-history" role="group" aria-label="预览历史">
                <button type="button" aria-label="撤销" data-tooltip="撤销" disabled={busy || !!candidate || !undo.length} onClick={() => stepVisual(false)}><Undo2 size={16} /></button>
                <button type="button" aria-label="恢复" data-tooltip="恢复" disabled={busy || !!candidate || !redo.length} onClick={() => stepVisual(true)}><Redo2 size={16} /></button>
                <button type="button" aria-label="按住对比" data-tooltip="按住对比" disabled={busy || !hasComparison}
                  onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); setComparing(true); }}
                  onPointerUp={() => setComparing(false)} onLostPointerCapture={() => setComparing(false)} onBlur={() => setComparing(false)}
                  onKeyDown={event => { if (event.key === " " || event.key === "Enter") { event.preventDefault(); setComparing(true); } }}
                  onKeyUp={() => setComparing(false)}><Columns2 size={16} /></button>
              </div>
            </nav>
            <section className="character-studio__editor-media">
              <CharacterStudioPreview key={editorPreview?.id ?? "empty"} src={editorPreview?.source.src}
                compareSrc={candidate ? editorPreview?.source.src : compareSrc} candidateSrc={candidate?.reference.source.src}
                fullBody={editorPreview?.role === "full_body"}
                visual={editor.visual} mode={previewMode} mark={mark} onChange={changeVisual}
                onPick={() => setPicker("image")} onSavePreview={savePreview} disabled={busy} comparing={comparing} />
              <div className="character-studio__preview-mode" role="group" aria-label="预览模式">
                <button type="button" aria-label="半身" aria-pressed={previewMode === "face"} data-tooltip="半身"
                  onClick={() => setPreviewMode("face")}><LibTVMediaIcon name="character-studio-view-face" size={18} /></button>
                <button type="button" aria-label="全身" aria-pressed={previewMode === "body"} data-tooltip="全身"
                  onClick={() => setPreviewMode("body")}><LibTVMediaIcon name="character-studio-view-body" size={18} /></button>
              </div>
              {candidate ? <div className="character-studio__candidate" role="group" aria-label="候选造型">
                <img src={candidate.reference.source.src ?? ""} alt="" />
                <div>
                  <button type="button" className="character-studio__primary" onClick={() => resolveCandidate(true)}><Check size={16} />采用候选造型</button>
                  <button type="button" onClick={() => resolveCandidate(false)}><X size={16} />丢弃候选造型</button>
                </div>
              </div> : null}
              <div className="character-studio__refs">
                {editor.references.map((ref) => <figure key={ref.id}>
                  <button type="button" className="character-studio__reference-thumb" aria-label={"预览 " + ref.source.label}
                    aria-pressed={editorPreview?.id === ref.id} disabled={busy || !!candidate} onClick={() => { setPreviewId(ref.id); setComparing(false); }}>
                    {ref.source.src ? <img src={ref.source.src} alt="" /> : <LibTVMediaIcon name="asset-character" size={32} />}
                  </button>
                  <CanvasSelect ariaLabel={ref.source.label + "用途"} value={ref.role} options={CHARACTER_REF_ROLES} disabled={busy || !!candidate}
                    onChange={(role) => setEditor(before => ({ ...before, references: before.references.map(item =>
                      item.id === ref.id ? { ...item, role: role as CharacterImageDraft["role"] } : item) }))} />
                  <button type="button" disabled={busy || !!candidate} aria-label={"移除参考 " + ref.source.label} onClick={() => setEditor(before => ({
                    ...before, references: before.references.filter(item => item.id !== ref.id),
                  }))}><LibTVMediaIcon name="close" size={12} /></button>
                </figure>)}
              </div>
              <button type="button" disabled={busy || !!candidate || editor.references.length >= CHARACTER_REFERENCE_LIMIT} onClick={() => setPicker("image")}>
                <LibTVMediaIcon name="character-import" size={16} />添加参考图</button>
            </section>
            <section className="character-studio__editor-fields" inert={busy || !!candidate}>
              {editSection === 0 ? <>
                <label>造型名称<input value={editor.lookName} onChange={(event) => setEditor(before => ({ ...before, lookName: event.target.value }))} /></label>
                <label>外观描述<textarea value={editor.description} onChange={(event) => setEditor(before => ({ ...before, description: event.target.value }))} /></label>
                <label>保持一致的身份特征<textarea value={editor.invariants} onChange={(event) => setEditor(before => ({ ...before, invariants: event.target.value }))} /></label>
              </> : null}
              {editSection === 1 ? <>
                <div className="character-studio__face-categories character-studio__face-tabs" role="group" aria-label="脸部调整类别">
                  {FACE_SECTIONS.map((section, index) => <button key={section.key} type="button" aria-pressed={faceSection === index}
                    aria-label={section.label} data-tooltip={section.label} onClick={() => setFaceSection(index)}>
                    {section.icon ? <section.icon size={15} /> : null}
                    {!section.icon || index === faceSection ? <span>{section.label}</span> : null}</button>)}
                </div>
                {faceControl.key === "makeup" ? <>
                  <CharacterMakeupControls styling={editor.styling} disabled={busy}
                    onChange={(makeup, category) => {
                      setLastMakeupCategory(category);
                      setEditor(before => ({ ...before, styling: { ...before.styling, makeup } }));
                    }} />
                </> : <>
                  {CHARACTER_FACE_CONTROLS[faceSection]?.map(adjustment)}
                  {faceSection === 0 ? <label className="character-studio__switch">祛斑祛痘<input type="checkbox" role="switch"
                    checked={Boolean(editor.look.skinCleanup)} onChange={event => {
                      const skinCleanup = event.currentTarget.checked ? "去除痘痘与色斑，保留角色辨识特征" : "";
                      setEditor(before => ({ ...before, look: { ...before.look, skinCleanup } }));
                    }} /></label> : null}
                  {faceSection === 1 ? lookChoices("catchlight") : null}
                  <button type="button" onClick={() => changeVisual({ ...editor.visual, adjustments: {
                    ...editor.visual.adjustments, ...Object.fromEntries((CHARACTER_FACE_CONTROLS[faceSection] ?? []).map(label => [characterAdjustmentKey(label), 0])),
                  } })}>重置当前调整</button>
                </>}
              </> : null}
              {editSection === 2 ? <>
                <h3>纹身 &amp; 疤痕</h3><div className="character-studio__feature-tiles">
                  {(Object.keys(CHARACTER_MARKS) as CharacterMark[]).map(key =>
                    <button key={key} type="button" disabled={!editorPreview || busy} aria-pressed={mark === key}
                      onClick={() => setMark(mark === key ? null : key)}>
                      <span className="character-studio__feature-sample" data-mark={key} />{CHARACTER_MARKS[key]}
                    </button>)}
                </div>
                <button type="button" disabled={!editor.visual.marks.length || busy} onClick={() =>
                  changeVisual({ ...editor.visual, marks: editor.visual.marks.slice(0, -1) })}>
                  <LibTVMediaIcon name="character-studio-undo" size={16} />撤销上一个特征
                </button>
              </> : null}
              {editSection === 3 ? CHARACTER_BODY_CONTROLS.map(adjustment) : null}
              {EDIT_SECTIONS[editSection]?.fields.map(lookField)}
              {editSection === 4 ? <>
                <div className="character-studio__face-categories" role="group" aria-label="服装造型方式">
                  {(["造型", "服装", "AI 生成"] as const).map(mode => <button key={mode} type="button"
                    aria-pressed={lookMode === mode} onClick={() => setLookMode(mode)}>{mode}</button>)}
                </div>
                {lookMode !== "AI 生成" ? <CharacterStylingControls key={lookMode} gender={editor.look.gender ?? ""}
                  styling={editor.styling} hairColor={editor.look.hairColor ?? ""} lipColor={editor.look.lipColor ?? ""}
                  disabled={busy} outfit={lookMode === "服装"} onPreset={setStylingPreset}
                  onColor={(field, value) => setEditor(before => ({ ...before, look: { ...before.look, [field]: value } }))} /> : null}
                {lookMode === "AI 生成" ? <>
                  <textarea value={lookPrompt} onChange={event => setLookPrompt(event.target.value)}
                    aria-label="描述或上传参考图，复刻发型 / 妆造 / 服装" placeholder="描述或上传参考图，复刻发型 / 妆造 / 服装" />
                  {lookReference?.src ? <img className="character-studio__styling-reference" src={lookReference.src} alt={lookReference.label} /> : null}
                  <button type="button" onClick={() => void run(async () => {
                    const source = await referenceFromFile();
                    if (source) setLookReference(source);
                  })}>上传造型参考图</button>
                  <button type="button" onClick={() => { setPickingLook(true); setPicker("image"); }}>选择参考图</button>
                  {lookReference ? <button type="button" onClick={() => setLookReference(null)}>移除造型参考图</button> : null}
                  <CanvasSelect ariaLabel="造型技能" value={styleMode} options={STYLE_SKILLS
                    .map(value => ({ value, label: value }))} onChange={setStyleMode} />
                </> : null}
              </> : null}
              {editSection === 5 ? voiceFields(false) : null}
              {editSection === 1 && smartEdit ? <textarea aria-label="智能调整描述" placeholder="描述希望如何调整脸部"
                value={smartInstruction} disabled={busy} onChange={event => setSmartInstruction(event.target.value)} /> : null}
              {editSection > 0 && editSection < 5 ? <div className="character-studio__confirm">
                <button type="button" disabled={busy || !!candidate || !editorPreview || !canGenerateEdit}
                  onClick={() => generatePortrait(false)}><Sparkles size={15} />确认生成</button>
                {editSection === 1 ? <button type="button" aria-label="智能调整" data-tooltip="智能调整" aria-pressed={smartEdit}
                  disabled={busy} onClick={() => setSmartEdit(value => !value)}><WandSparkles size={17} /></button> : null}
              </div> : null}
              {editSection > 0 && editSection < 5 && editSection !== 2 && editorPreview ? imageModelPicker(true) : null}
            </section>
          </div>
          <footer className="character-studio__footer character-studio__editor-footer">
            <label><input type="checkbox" checked={generateAssets} disabled={busy || !!candidate}
              onChange={event => setGenerateAssets(event.target.checked)} />保存时生成角色资产</label>
            {renderSaveButton(false)}
            {renderSaveButton(true)}
          </footer>
        </> : null}
      </section>
    </div>, document.body,
  );
}
