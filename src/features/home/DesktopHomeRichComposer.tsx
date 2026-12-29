import { Editor, Node as TipTapNode, type JSONContent } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import StarterKit from "@tiptap/starter-kit";
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { createPortal } from "react-dom";
import { FileText, Film, Image as ImageIcon, MessageSquare, Music } from "lucide-react";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { ErrorAlert } from "../../components/ErrorAlert";
import { ImeInput } from "../../components/ImeTextField";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import {
  backendErrorMessage,
  isDesktopRuntime,
  listCanvasHistoryMedia,
  localBase64AssetClient,
  toMediaSrc,
  type MediaLibraryKind,
  type PromptReferenceInput,
} from "../../lib/backend";
import * as v from "valibot";
import { invokeDesktop } from "../../lib/ipc";
import { toast } from "../../lib/toast";
import { updateCreateArchive, useCreateArchive } from "../create/createArchive";
import type { CustomAgentSkill } from "../create/createAgentModel";
import { loadLibTvSkillCatalog, type MarketSkill } from "../create/createSkillMarketData";
import { useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { DIRECTOR_ROLES, loadDirectorRoles } from "../workspace/directorRoleCatalog";
import type { DirectorSkill } from "../workspace/directorSkills";
import { TvDirectorSkillPicker } from "../workspace/TvDirectorSkillPicker";
import { HomeSkillEditorDialog, type HomeSkillEditorMode } from "./HomeSkillEditorDialog";
import {
  ComposerAddIcon,
  ComposerArrowUpIcon,
  HomeCloseIcon,
  HomeSearchIcon,
  PresetBurstIcon,
  PresetFeishuIcon,
  PresetFolderIcon,
  PresetGlobeIcon,
} from "./DesktopHomeIcons";
import {
  COMPUTER_USE_SELECTOR,
  DESKTOP_PLUGIN_CATALOG,
  DESKTOP_SLASH_SHORTCUTS,
  findDesktopPlugin,
  formatDesktopPluginMentionText,
  isDesktopPluginEnabled,
  localAppMenuTooltip,
  localAppPrefillText,
  type DesktopPluginBrandIcon,
  type DesktopPluginDefinition,
  type DesktopPluginPreferenceMap,
  type HomeComposerAttachment,
  type HomeComposerPluginMention,
  type HomeComposerSubmitPayload,
} from "./DesktopHomePluginCatalog";
import {
  ComposerAssetLibraryMenuIcon,
  ComposerManagePluginsMenuIcon,
  ComposerSkillMenuIcon,
  ComposerUploadMenuIcon,
  DesktopPluginIcon,
  preloadDesktopPluginIcons,
  SlashMoreDotsIcon,
  SlashSkillRowIcon,
} from "./DesktopHomePluginIcons";
import { ensureUploadConsent } from "../../lib/uploadConsent";
import { isChatDocumentFileName, stageChatDocument } from "./desktopLocalBridge";
import { type DesktopHomePreset, type DesktopHomePresetIconKind, useDesktopHomePresets } from "./homePresets";

const HOME_COMPOSER_PLACEHOLDER = "说出你的创意，或者从下方按钮开始创作";
const HOME_INLINE_TAG_NAME = "homeInlineTag";
const MAX_ATTACHMENTS_PER_KIND = 20;

const SUPPORTED_EXTENSIONS: Readonly<
  Record<string, { readonly kind: HomeComposerAttachment["kind"]; readonly mimeType: string }>
> = {
  png: { kind: "image", mimeType: "image/png" },
  jpg: { kind: "image", mimeType: "image/jpeg" },
  jpeg: { kind: "image", mimeType: "image/jpeg" },
  webp: { kind: "image", mimeType: "image/webp" },
  gif: { kind: "image", mimeType: "image/gif" },
  bmp: { kind: "image", mimeType: "image/bmp" },
  mp4: { kind: "video", mimeType: "video/mp4" },
  mov: { kind: "video", mimeType: "video/quicktime" },
  webm: { kind: "video", mimeType: "video/webm" },
  mkv: { kind: "video", mimeType: "video/x-matroska" },
  avi: { kind: "video", mimeType: "video/x-msvideo" },
  mp3: { kind: "audio", mimeType: "audio/mpeg" },
  wav: { kind: "audio", mimeType: "audio/wav" },
  m4a: { kind: "audio", mimeType: "audio/mp4" },
  aac: { kind: "audio", mimeType: "audio/aac" },
  ogg: { kind: "audio", mimeType: "audio/ogg" },
  flac: { kind: "audio", mimeType: "audio/flac" },
  pdf: { kind: "document", mimeType: "application/pdf" },
  txt: { kind: "document", mimeType: "text/plain" },
  md: { kind: "document", mimeType: "text/markdown" },
  markdown: { kind: "document", mimeType: "text/markdown" },
  json: { kind: "document", mimeType: "application/json" },
  csv: { kind: "document", mimeType: "text/csv" },
  srt: { kind: "document", mimeType: "text/plain" },
  doc: { kind: "document", mimeType: "application/msword" },
  docx: { kind: "document", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  xls: { kind: "document", mimeType: "application/vnd.ms-excel" },
  xlsx: { kind: "document", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  pptx: { kind: "document", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  rtf: { kind: "document", mimeType: "application/rtf" },
};

type HomeInlineTagData =
  | {
      readonly tagKind: "desktopPlugin";
      readonly id: string;
      readonly selector: string;
      readonly label: string;
      readonly displayLabel?: string | undefined;
      readonly localApp?: boolean | undefined;
      readonly brandIcon?: DesktopPluginBrandIcon | undefined;
      readonly monogram?: string | undefined;
      readonly tileColor?: string | undefined;
      readonly tileTextColor?: string | undefined;
    }
  | {
      readonly tagKind: "skill";
      readonly id: string;
      readonly label: string;
      readonly skill: DirectorSkill;
    }
  | {
      readonly tagKind: "image" | "video" | "audio" | "document";
      readonly id: string;
      readonly label: string;
      readonly attachment: HomeComposerAttachment;
    };

interface SlashQueryState {
  readonly start: number;
  readonly end: number;
  readonly query: string;
  readonly rect: { readonly top: number; readonly bottom: number; readonly left: number };
}

interface SlashRowItem {
  readonly id: string;
  readonly group: "shortcuts" | "skills" | "plugins";
  readonly label: string;
  readonly badge?: string;
  readonly tooltip?: string;
  readonly brandIcon?: DesktopPluginBrandIcon;
  readonly isToggleSkills?: boolean;
  readonly isSkillAssistant?: boolean;
  readonly onSelect: () => void;
}

interface HoverPreviewState {
  readonly kind: "image" | "video";
  readonly url: string;
  readonly label: string;
  readonly rect: { readonly top: number; readonly left: number; readonly width: number };
}

export interface DesktopHomeRichComposerHandle {
  readonly focus: () => void;
  readonly insertPluginBySelector: (selector: string, promptText?: string) => void;
  readonly insertSkill: (skill: DirectorSkill) => void;
}

interface DesktopHomeRichComposerProps {
  readonly disabled?: boolean;
  readonly submitting?: boolean;
  readonly computerUseReady?: boolean;
  readonly pluginPrefs: DesktopPluginPreferenceMap;
  readonly onSubmit: (payload: HomeComposerSubmitPayload) => Promise<void>;
  readonly onManagePlugins: () => void;
  readonly onStartSkillAssistant?: (prompt?: string, editSkill?: CustomAgentSkill) => void;
}

function PresetIcon({ kind }: { readonly kind: DesktopHomePresetIconKind }) {
  switch (kind) {
    case "folder":
      return <PresetFolderIcon size={18} />;
    case "globe":
      return <PresetGlobeIcon size={18} />;
    case "feishu":
      return <PresetFeishuIcon size={18} />;
    case "burst":
      return <PresetBurstIcon size={18} />;
  }
}

function inferExtensionKind(fileNameOrPath: string): { readonly kind: HomeComposerAttachment["kind"]; readonly mimeType: string } {
  const ext = fileNameOrPath.split(".").pop()?.toLowerCase() ?? "";
  return SUPPORTED_EXTENSIONS[ext] ?? { kind: "document", mimeType: "application/octet-stream" };
}

function collapseSingleLineText(text: string): string {
  return text.replace(/[\r\n]+/g, " ");
}

function pluginSvgMarkup(brandIcon?: DesktopPluginBrandIcon, monogram = "PL", tileColor = "#262626", tileTextColor = "#fff"): string {
  switch (brandIcon) {
    case "PluginComputerUse":
      return `<svg viewBox="0 0 18 18" width="16" height="16" fill="none"><rect width="18" height="18" rx="4" fill="#1B7BFF"/><path fill="#fff" d="M6.4 4.7a.78.78 0 0 0-1 .99l1.79 5.18c.24.68 1.19.71 1.47.04l.82-2a.26.26 0 0 1 .14-.14l2-.82c.67-.28.64-1.23-.04-1.47z"/></svg>`;
    case "PluginBlender":
      return `<svg viewBox="0 0 18 18" width="16" height="16" fill="none"><circle cx="10.2" cy="9.6" r="4.3" fill="#EA7600"/><circle cx="10.2" cy="9.6" r="2.1" fill="#fff"/><circle cx="10.2" cy="9.6" r="1.1" fill="#265787"/></svg>`;
    case "PluginDavinci":
      return `<svg viewBox="0 0 18 18" width="16" height="16" fill="none"><circle cx="9" cy="9" r="7.4" fill="#2A2A2A"/><circle cx="9" cy="6.1" r="2.5" fill="#009BD8"/><circle cx="11.5" cy="10.5" r="2.5" fill="#FF3044"/><circle cx="6.5" cy="10.5" r="2.5" fill="#FCFF7C"/></svg>`;
    case "PluginAfterEffects":
      return `<svg viewBox="0 0 18 18" width="16" height="16" fill="none"><rect width="18" height="18" rx="4" fill="#00005B"/><text x="9" y="12.5" text-anchor="middle" fill="#99F" font-size="8.5" font-weight="700" font-family="sans-serif">Ae</text></svg>`;
    case "PluginComfyui":
      return `<svg viewBox="0 0 18 18" width="16" height="16" fill="none"><rect width="18" height="18" rx="4" fill="#172DD7"/><path fill="#F0FF41" d="M5.5 13.5 7 8.5h4.5l-1 2.2H8l-.7 2.8H5.5zm2-6.5L8.6 3.8h4.2l-.9 2.2H9.6l-.5 1z"/></svg>`;
    case "PluginFeishu":
      return `<svg viewBox="0 0 18 18" width="16" height="16" fill="none"><rect width="18" height="18" rx="4" fill="#fff"/><path fill="#00D6B9" d="M4.2 3.8h5.8c.4 0 .7.2.9.6l1.3 2.5-3.4 2.8z"/><path fill="#3370FF" d="M3 6.2c2.5 2.4 5.7 3.8 9.7 3.7-1.6 3-4.6 4.4-7.8 3.6A2.2 2.2 0 0 1 3 11.4z"/></svg>`;
    case "PluginBaidu":
      return `<svg viewBox="0 0 18 18" width="16" height="16" fill="none"><rect width="18" height="18" rx="4" fill="#fff"/><circle cx="9" cy="6.6" r="2.4" fill="#06A7FF"/><circle cx="6" cy="11" r="2.2" fill="#06A7FF"/><circle cx="12" cy="11" r="2.2" fill="#FF436A"/></svg>`;
    case "PluginGithub":
      return `<svg viewBox="0 0 18 18" width="16" height="16" fill="none"><rect width="18" height="18" rx="9" fill="#0B0F15"/><path fill="#fff" fill-rule="evenodd" d="M9 3.2a5.8 5.8 0 0 0-1.83 11.3c.29.05.4-.13.4-.28v-1c-1.62.35-1.96-.78-1.96-.78-.26-.67-.65-.85-.65-.85-.53-.36.04-.35.04-.35.58.04.89.6.89.6.52.89 1.36.63 1.7.48.05-.37.2-.63.36-.78-1.29-.15-2.65-.65-2.65-2.88 0-.64.23-1.16.6-1.57-.06-.15-.26-.74.06-1.54 0 0 .49-.16 1.6.6a5.5 5.5 0 0 1 2.9 0c1.11-.76 1.6-.6 1.6-.6.32.8.12 1.4.06 1.54.37.41.6.93.6 1.57 0 2.24-1.36 2.73-2.66 2.88.21.18.4.54.4 1.08v1.6c0 .15.1.33.4.28A5.8 5.8 0 0 0 9 3.2"/></svg>`;
    case "PluginNotion":
      return `<svg viewBox="0 0 18 18" width="16" height="16" fill="none"><rect x="1.5" y="1.5" width="15" height="15" rx="3.2" fill="#fff" stroke="#000" stroke-width="1.1"/><path fill="#000" d="M6 5.2h1.45l3.6 5.5V5.2H12v7.6h-1.4L7 7.3v5.5H6z"/></svg>`;
    case "PluginOpencli":
      return `<svg viewBox="0 0 18 18" width="16" height="16" fill="none"><rect width="17" height="17" x="0.5" y="0.5" rx="3.5" fill="#181818" stroke="rgba(255,255,255,0.2)"/><path stroke="#fff" stroke-linecap="round" stroke-width="1.3" d="m7.9 13 2.2-8M12 7l1.5 2-1.5 2M6 7 4.5 9 6 11"/></svg>`;
    case "PluginBrowser":
      return `<svg viewBox="0 0 18 18" width="16" height="16" fill="none"><rect width="18" height="18" rx="4" fill="#1F6FEB"/><rect width="12" height="10" x="3" y="4" rx="2" fill="#fff"/><path fill="#BAE0FF" d="M3 6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1H3z"/></svg>`;
    case "PluginChrome":
      return `<svg viewBox="0 0 18 18" width="16" height="16" fill="none"><rect width="18" height="18" rx="4" fill="#fff"/><circle cx="9" cy="9" r="6" fill="#EA4335"/><circle cx="9" cy="9" r="3" fill="#fff"/><circle cx="9" cy="9" r="2.1" fill="#1A73E8"/></svg>`;
    default:
      return `<span style="display:inline-flex;width:16px;height:16px;align-items:center;justify-content:center;border-radius:4px;background:${tileColor};color:${tileTextColor};font-size:9px;font-weight:600;">${monogram.slice(0, 2)}</span>`;
  }
}

function escapeHtmlAttr(value: string): string {
  return value.replace(/[&<>"']/g, (ch) =>
    ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === '"' ? "&quot;" : "&#39;",
  );
}

function createHomeInlineTagExtension(options: {
  readonly onHoverPreview: (state: HoverPreviewState | null) => void;
}) {
  return TipTapNode.create({
    name: HOME_INLINE_TAG_NAME,
    priority: 1000,
    group: "inline",
    inline: true,
    atom: true,
    selectable: true,
    draggable: true,

    addAttributes() {
      return {
        data: { default: null, rendered: false },
      };
    },

    renderText({ node }) {
      const data = node.attrs["data"] as HomeInlineTagData | null;
      if (!data) return "";
      if (data.tagKind === "desktopPlugin") {
        return formatDesktopPluginMentionText(data.label);
      }
      return data.label;
    },

    addNodeView() {
      return ({ node, editor, getPos }) => {
        const data = node.attrs["data"] as HomeInlineTagData | null;
        const dom = document.createElement("span");
        dom.contentEditable = "false";

        if (!data) {
          return { dom };
        }

        const isPlugin = data.tagKind === "desktopPlugin";
        dom.className = isPlugin
          ? "desktop-home-tag desktop-home-tag--plugin"
          : data.tagKind === "skill"
            ? "desktop-home-tag desktop-home-tag--skill"
            : "desktop-home-tag desktop-home-tag--media";
        dom.dataset["inlineTagKind"] = data.tagKind;

        const lead = document.createElement("span");
        lead.className = isPlugin ? "desktop-home-tag__plugin-icon" : "desktop-home-tag__lead";
        lead.setAttribute("aria-hidden", "true");

        if (data.tagKind === "desktopPlugin") {
          lead.innerHTML = pluginSvgMarkup(data.brandIcon, data.monogram, data.tileColor, data.tileTextColor);
        } else if (data.tagKind === "skill") {
          lead.innerHTML = `<svg viewBox="0 0 18 18" width="14" height="14" fill="none"><path fill="currentColor" fill-opacity="0.72" d="M14.438 2.25c1.127 0 2.062.935 2.062 2.063v1.125c0 1.139-.924 2.062-2.062 2.062H13.5v6.189a2.06 2.06 0 0 1-2.061 2.061H4.337a2.09 2.09 0 0 1-2.087-2.087v-.35c0-1.14.924-2.063 2.063-2.063H4.5V4.31a2.06 2.06 0 0 1 2.063-2.06z"/></svg>`;
        } else if (data.tagKind === "image" && data.attachment.previewUrl) {
          const img = document.createElement("img");
          img.src = data.attachment.previewUrl;
          img.alt = "";
          img.className = "desktop-home-tag__thumb";
          lead.appendChild(img);
        } else if (data.tagKind === "video" && data.attachment.previewUrl) {
          const vid = document.createElement("video");
          vid.src = data.attachment.previewUrl;
          vid.muted = true;
          vid.playsInline = true;
          vid.preload = "metadata";
          vid.className = "desktop-home-tag__thumb";
          lead.appendChild(vid);
        } else {
          const glyph =
            data.tagKind === "image"
              ? "IMG"
              : data.tagKind === "video"
                ? "VID"
                : data.tagKind === "audio"
                  ? "AUD"
                  : "DOC";
          lead.innerHTML = `<span class="desktop-home-tag__badge">${glyph}</span>`;
        }

        const textSpan = document.createElement("span");
        textSpan.className = "desktop-home-tag__label";
        textSpan.textContent = isPlugin ? (data.displayLabel ?? data.label) : data.label;

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "desktop-home-tag__remove";
        removeBtn.setAttribute("aria-label", `移除 ${escapeHtmlAttr(textSpan.textContent ?? "")}`);
        removeBtn.innerHTML = `<svg viewBox="0 0 12 12" width="10" height="10" fill="none" aria-hidden="true"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;
        removeBtn.addEventListener("mousedown", (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
        removeBtn.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          options.onHoverPreview(null);
          const pos = typeof getPos === "function" ? getPos() : undefined;
          if (typeof pos === "number") {
            editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
          }
        });

        dom.appendChild(lead);
        dom.appendChild(textSpan);
        dom.appendChild(removeBtn);

        if ((data.tagKind === "image" || data.tagKind === "video") && data.attachment.previewUrl) {
          const previewUrl = data.attachment.previewUrl;
          const previewKind = data.tagKind;
          const previewLabel = data.label;
          dom.addEventListener("mouseenter", () => {
            const rect = dom.getBoundingClientRect();
            options.onHoverPreview({
              kind: previewKind,
              url: previewUrl,
              label: previewLabel,
              rect: { top: rect.top, left: rect.left, width: rect.width },
            });
          });
          dom.addEventListener("mouseleave", () => {
            options.onHoverPreview(null);
          });
        }

        return {
          dom,
          stopEvent: (event) => event.target instanceof Element && !!event.target.closest("button"),
          ignoreMutation: () => true,
        };
      };
    },
  });
}

function detectSlashQuery(editor: Editor): SlashQueryState | null {
  if (editor.view.composing || !editor.state.selection.empty) return null;
  const { $head, head } = editor.state.selection;
  const prefix = $head.parent.textBetween(0, $head.parentOffset, "", "\ufffc");
  const slashIdx = prefix.lastIndexOf("/");
  if (slashIdx < 0) return null;
  const before = slashIdx > 0 ? prefix[slashIdx - 1] : "";
  // Do not trigger inside URLs or paths like https:// or foo/bar
  if (before && !/[\s\ufffc]/u.test(before)) return null;
  const query = prefix.slice(slashIdx + 1);
  if (query.length > 48 || /[\s\r\n\ufffc]/u.test(query)) return null;
  try {
    const coords = editor.view.coordsAtPos(head);
    return {
      start: head - (prefix.length - slashIdx),
      end: head,
      query,
      rect: { top: coords.top, bottom: coords.bottom, left: coords.left },
    };
  } catch {
    return null;
  }
}

function serializeComposerDoc(editor: Editor): {
  readonly prompt: string;
  readonly attachments: readonly HomeComposerAttachment[];
  readonly skill: DirectorSkill | null;
  readonly plugins: readonly HomeComposerPluginMention[];
  readonly isEmpty: boolean;
} {
  let prompt = "";
  const attachments: HomeComposerAttachment[] = [];
  const plugins: HomeComposerPluginMention[] = [];
  let skill: DirectorSkill | null = null;
  let hasAnyContent = false;

  editor.state.doc.descendants((node) => {
    if (node.type.name === HOME_INLINE_TAG_NAME) {
      const data = node.attrs["data"] as HomeInlineTagData | null;
      if (!data) return false;
      hasAnyContent = true;
      if (data.tagKind === "desktopPlugin") {
        const mentionText = formatDesktopPluginMentionText(data.label);
        if (mentionText) {
          const needSpace = prompt.length > 0 && !/\s$/u.test(prompt);
          prompt += `${needSpace ? " " : ""}${mentionText} `;
        }
        plugins.push({
          selector: data.selector,
          label: data.label,
          ...(data.localApp !== undefined ? { localApp: data.localApp } : {}),
          ...(data.displayLabel ? { displayLabel: data.displayLabel } : {}),
          ...(data.brandIcon ? { brandIcon: data.brandIcon } : {}),
          ...(data.monogram ? { monogram: data.monogram } : {}),
          ...(data.tileColor ? { tileColor: data.tileColor } : {}),
          ...(data.tileTextColor ? { tileTextColor: data.tileTextColor } : {}),
        });
      } else if (data.tagKind === "skill") {
        skill = data.skill;
      } else {
        attachments.push(data.attachment);
      }
      return false;
    }
    if (node.isText && node.text) {
      if (node.text.trim().length > 0) hasAnyContent = true;
      prompt += node.text;
    }
    return true;
  });

  return {
    prompt: prompt.replace(/\s+/g, " ").trim(),
    attachments,
    skill,
    plugins,
    isEmpty: !hasAnyContent,
  };
}

interface HomeAssetLibraryModalItem {
  readonly id: string;
  readonly name: string;
  readonly kind: MediaLibraryKind;
  readonly previewUrl: string;
  readonly localPath?: string;
  readonly reference: PromptReferenceInput;
  readonly sourceLabel: string;
}

function HomeAssetPickerModal({
  open,
  onClose,
  onConfirm,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (items: readonly HomeComposerAttachment[]) => void;
}) {
  const titleId = useId();
  const [filter, setFilter] = useState<"all" | MediaLibraryKind>("all");
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<readonly HomeAssetLibraryModalItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const { ref: dialogRef, containerProps: dialogContainerProps } = useModalFocusTrap({
    active: open,
    onEscape: onClose,
  });

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError(null);
    setSelectedIds([]);
    if (!isDesktopRuntime()) {
      setItems([]);
      setLoading(false);
      return;
    }
    void Promise.all([
      localBase64AssetClient.listAssets({ pageSize: 80 }),
      listCanvasHistoryMedia(null, 1, 80)
        .then((page) => page.items)
        .catch(() => []),
    ])
      .then(([localPage, historyItems]) => {
        if (!alive) return;
        const combined: HomeAssetLibraryModalItem[] = [
          ...localPage.items.map((item) => ({
            id: `local:${item.id}`,
            name: item.name,
            kind: item.mediaType,
            previewUrl: item.previewUrl,
            sourceLabel: "本地素材",
            reference: {
              displayName: item.name,
              target: {
                kind: "local_base64_asset" as const,
                assetId: item.id,
                mediaType: item.mediaType,
              },
            },
          })),
          ...historyItems.map((item) => {
            const name = item.displayName || item.finalPath.split(/[\\/]/).pop() || "生成产物";
            return {
              id: `history:${item.taskId}:${item.resultIndex}`,
              name,
              kind: item.mediaType,
              previewUrl: toMediaSrc(item.finalPath),
              localPath: item.finalPath,
              sourceLabel: "生成历史",
              reference: {
                displayName: name,
                target: {
                  kind: "local_result" as const,
                  generationTaskId: item.taskId,
                  resultIndex: item.resultIndex,
                  mediaType: item.mediaType,
                },
              },
            };
          }),
        ];
        setItems(combined);
      })
      .catch((failure) => {
        if (alive) setError(failure);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open]);

  if (!open) return null;

  const query = search.trim().toLocaleLowerCase();
  const visible = items.filter((item) => {
    if (filter !== "all" && item.kind !== filter) return false;
    if (query && !item.name.toLocaleLowerCase().includes(query)) return false;
    return true;
  });

  const selectedSet = new Set(selectedIds);
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((entry) => entry !== id) : prev.length >= 20 ? prev : [...prev, id],
    );
  };

  const handleConfirm = () => {
    const picked = items
      .filter((item) => selectedSet.has(item.id))
      .map(
        (item): HomeComposerAttachment => ({
          id: item.id,
          kind: item.kind,
          label: item.name,
          previewUrl: item.previewUrl,
          reference: item.reference,
          ...(item.localPath ? { localPath: item.localPath } : {}),
        }),
      );
    if (picked.length > 0) onConfirm(picked);
    onClose();
  };

  return createPortal(
    <div
      className="desktop-home-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        {...dialogContainerProps}
        className="desktop-home-modal desktop-home-asset-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="desktop-home-modal__header">
          <h2 id={titleId}>从资产库添加</h2>
          <button type="button" className="desktop-home-modal__close" aria-label="关闭" onClick={onClose}>
            <HomeCloseIcon size={11} />
          </button>
        </header>

        <div className="desktop-home-asset-modal__toolbar">
          <div className="desktop-home__pills" role="group" aria-label="筛选资产类型">
            {(
              [
                ["all", "全部"],
                ["image", "图片"],
                ["video", "视频"],
                ["audio", "音频"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className="desktop-home__pill"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="desktop-home__search">
            <HomeSearchIcon size={14} />
            <ImeInput
              type="search"
              className="desktop-home__search-input"
              placeholder="搜索资产"
              aria-label="搜索资产"
              value={search}
              onValueChange={setSearch}
            />
          </div>
        </div>

        <div className="desktop-home-asset-modal__body">
          {error != null ? (
            <ErrorAlert error={error} label="读取资产列表失败" />
          ) : loading ? (
            <div className="desktop-home__empty" role="status">正在读取资产…</div>
          ) : visible.length === 0 ? (
            <div className="desktop-home__empty">
              {query ? "未找到匹配的资产" : "暂无可选资产，可先点击「上传文件」导入本地素材"}
            </div>
          ) : (
            <div className="desktop-home-asset-modal__grid">
              {visible.map((item) => {
                const selected = selectedSet.has(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="desktop-home-asset-modal__card"
                    aria-pressed={selected}
                    onClick={() => toggleSelect(item.id)}
                  >
                    <span className="desktop-home-asset-modal__thumb">
                      {item.kind === "image" ? (
                        <img src={item.previewUrl} alt={item.name} loading="lazy" />
                      ) : item.kind === "video" ? (
                        <video src={item.previewUrl} muted playsInline preload="metadata" />
                      ) : (
                        <Music size={24} aria-hidden="true" />
                      )}
                      {selected ? <span className="desktop-home-asset-modal__check" aria-hidden="true">✓</span> : null}
                    </span>
                    <span className="desktop-home-asset-modal__name" title={item.name}>
                      {item.name}
                    </span>
                    <span className="desktop-home-asset-modal__source">{item.sourceLabel}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <footer className="desktop-home-modal__footer">
          <span className="desktop-home-modal__count">已选 {selectedIds.length} 项</span>
          <div className="desktop-home-modal__actions">
            <button type="button" className="desktop-home__action-btn" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="desktop-home-modal__primary"
              disabled={selectedIds.length === 0}
              onClick={handleConfirm}
            >
              添加到输入框
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

export const DesktopHomeRichComposer = forwardRef<DesktopHomeRichComposerHandle, DesktopHomeRichComposerProps>(
  function DesktopHomeRichComposer(
    { disabled = false, submitting = false, computerUseReady = true, pluginPrefs, onSubmit, onManagePlugins, onStartSkillAssistant },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement>(null);
    const editorRef = useRef<Editor | null>(null);
    const addButtonRef = useRef<HTMLButtonElement>(null);
    const slashMenuRef = useRef<HTMLDivElement>(null);
    const addMenuId = useId();

    const [hasContent, setHasContent] = useState(false);
    const [dragOver, setDragOver] = useState(false);
    const [activePresetId, setActivePresetId] = useState<string | undefined>(undefined);
    const [addMenuOpen, setAddMenuOpen] = useState(false);
    const [assetModalOpen, setAssetModalOpen] = useState(false);
    const [skillModalOpen, setSkillModalOpen] = useState(false);
    const [skillEditorMode, setSkillEditorMode] = useState<HomeSkillEditorMode | null>(null);
    const [hoverPreview, setHoverPreview] = useState<HoverPreviewState | null>(null);

    const [slashState, setSlashState] = useState<SlashQueryState | null>(null);
    const [slashSelectedIndex, setSlashSelectedIndex] = useState(0);
    const [slashSkillsExpanded, setSlashSkillsExpanded] = useState(false);
    const [marketSkills, setMarketSkills] = useState<readonly MarketSkill[]>([]);

    const { ref: addMenuRef } = useFloatingLayerAnchor<HTMLDivElement>({
      open: addMenuOpen,
      anchorRef: addButtonRef,
      align: "center",
      minWidth: 200,
      maxWidth: 200,
      preferAbove: false,
      fitContent: true,
      maxHeight: Infinity,
      gap: 6,
      margin: 12,
    });

    const closeAddMenu = useCallback(() => {
      setAddMenuOpen(false);
      addButtonRef.current?.focus({ preventScroll: true });
    }, []);

    const { archive } = useCreateArchive();
    const customRoles = useMemo(() => loadDirectorRoles(), []);
    const allRoles = useMemo(() => [...DIRECTOR_ROLES, ...customRoles], [customRoles]);

    const { ref: skillModalRef, containerProps: skillModalContainerProps } = useModalFocusTrap({
      active: skillModalOpen,
      onEscape: () => setSkillModalOpen(false),
    });

    useEffect(preloadDesktopPluginIcons, []);

    useEffect(() => {
      const controller = new AbortController();
      void loadLibTvSkillCatalog(controller.signal)
        .then((catalog) => {
          if (!controller.signal.aborted) setMarketSkills(catalog.skills);
        })
        .catch(() => {
          // Optional catalog; custom & preset roles still work offline.
        });
      return () => controller.abort();
    }, []);

    const allSkills = useMemo<readonly DirectorSkill[]>(() => {
      const map = new Map<string, DirectorSkill>();
      for (const item of archive.agentSkills) {
        if (item.enabled) map.set(item.id, { ...item, source: "library" });
      }
      for (const role of allRoles) {
        if (!map.has(role.id)) map.set(role.id, { ...role, source: "role" });
      }
      for (const item of marketSkills) {
        if (!map.has(item.id)) map.set(item.id, { ...item, source: "catalog" });
      }
      return [...map.values()];
    }, [archive.agentSkills, allRoles, marketSkills]);
    const installedSkillIds = useMemo(
      () => new Set(archive.agentSkills.map((skill) => skill.id)),
      [archive.agentSkills],
    );

    const countAttachmentsByKind = useCallback((editor: Editor, kind: HomeComposerAttachment["kind"]) => {
      let count = 0;
      editor.state.doc.descendants((node) => {
        if (node.type.name === HOME_INLINE_TAG_NAME) {
          const data = node.attrs["data"] as HomeInlineTagData | null;
          if (data && data.tagKind === kind) count += 1;
        }
        return true;
      });
      return count;
    }, []);

    const insertAttachments = useCallback(
      (items: readonly HomeComposerAttachment[]) => {
        const editor = editorRef.current;
        if (!editor || items.length === 0) return;
        const nodes: JSONContent[] = [];
        const skippedKinds = new Set<string>();
        const counts = {
          image: countAttachmentsByKind(editor, "image"),
          video: countAttachmentsByKind(editor, "video"),
          audio: countAttachmentsByKind(editor, "audio"),
          document: countAttachmentsByKind(editor, "document"),
        };
        for (const item of items) {
          if (counts[item.kind] >= MAX_ATTACHMENTS_PER_KIND) {
            skippedKinds.add(item.kind);
            continue;
          }
          counts[item.kind] += 1;
          const tagData: HomeInlineTagData = {
            tagKind: item.kind,
            id: item.id,
            label: item.label,
            attachment: item,
          };
          nodes.push({ type: HOME_INLINE_TAG_NAME, attrs: { data: tagData } }, { type: "text", text: " " });
        }
        if (skippedKinds.size > 0) {
          toast.warning(`每种类型最多添加 ${MAX_ATTACHMENTS_PER_KIND} 个附件`);
        }
        if (nodes.length > 0) {
          editor.chain().focus().insertContent(nodes).run();
        }
      },
      [countAttachmentsByKind],
    );

    const insertSkillTag = useCallback((skill: DirectorSkill, replaceRange?: { from: number; to: number }) => {
      const editor = editorRef.current;
      if (!editor) return;
      // Remove any previously inserted skill tag so only one active skill is attached.
      const tr = editor.state.tr;
      const deletions: Array<{ from: number; to: number }> = [];
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === HOME_INLINE_TAG_NAME) {
          const data = node.attrs["data"] as HomeInlineTagData | null;
          if (data?.tagKind === "skill") {
            deletions.push({ from: pos, to: pos + node.nodeSize });
          }
        }
        return true;
      });
      for (const range of deletions.reverse()) {
        tr.delete(range.from, range.to);
      }
      if (deletions.length > 0) {
        editor.view.dispatch(tr);
      }

      const tagData: HomeInlineTagData = {
        tagKind: "skill",
        id: `skill:${skill.id}`,
        label: skill.name,
        skill,
      };
      const chain = editor.chain().focus();
      if (replaceRange) {
        const docMax = editor.state.doc.content.size;
        const from = Math.max(0, Math.min(replaceRange.from, docMax));
        const to = Math.max(from, Math.min(replaceRange.to, docMax));
        chain.deleteRange({ from, to });
      }
      chain.insertContent([{ type: HOME_INLINE_TAG_NAME, attrs: { data: tagData } }, { type: "text", text: " " }]).run();
    }, []);

    const insertPluginTag = useCallback(
      (
        plugin: Pick<
          DesktopPluginDefinition,
          "selector" | "label" | "localApp" | "brandIcon" | "monogram" | "tileColor" | "tileTextColor"
        >,
        replaceRange?: { from: number; to: number },
        promptText?: string,
      ) => {
        const editor = editorRef.current;
        if (!editor) return;

        // Check if editor will be empty after removing any slash trigger range
        const plainBefore = serializeComposerDoc(editor);
        const queryLen = replaceRange ? replaceRange.to - replaceRange.from : 0;
        const effectivelyEmpty =
          plainBefore.attachments.length === 0 &&
          plainBefore.plugins.length === 0 &&
          plainBefore.skill === null &&
          plainBefore.prompt.length <= queryLen;

        const hasCustomPrompt = typeof promptText === "string" && promptText.trim().length > 0;
        const isLocalAppPrefill = plugin.localApp && effectivelyEmpty && !hasCustomPrompt;
        const tagData: HomeInlineTagData = isLocalAppPrefill
          ? {
              tagKind: "desktopPlugin",
              id: `plugin:${COMPUTER_USE_SELECTOR}:${plugin.selector}:${Date.now()}`,
              selector: COMPUTER_USE_SELECTOR,
              label: "操作电脑",
              displayLabel: plugin.label,
              localApp: true,
              brandIcon: plugin.brandIcon,
              monogram: plugin.monogram,
              tileColor: plugin.tileColor,
              tileTextColor: plugin.tileTextColor,
            }
          : {
              tagKind: "desktopPlugin",
              id: `plugin:${plugin.selector}:${Date.now()}`,
              selector: plugin.selector,
              label: plugin.label,
              localApp: plugin.localApp,
              brandIcon: plugin.brandIcon,
              monogram: plugin.monogram,
              tileColor: plugin.tileColor,
              tileTextColor: plugin.tileTextColor,
            };

        const chain = editor.chain().focus();
        if (replaceRange) {
          const docMax = editor.state.doc.content.size;
          const from = Math.max(0, Math.min(replaceRange.from, docMax));
          const to = Math.max(from, Math.min(replaceRange.to, docMax));
          chain.deleteRange({ from, to });
        }
        const trailingText = hasCustomPrompt
          ? ` ${promptText.trim()}`
          : isLocalAppPrefill
            ? ` ${localAppPrefillText(plugin.label)}`
            : " ";
        const nodes: JSONContent[] = [
          { type: HOME_INLINE_TAG_NAME, attrs: { data: tagData } },
          { type: "text", text: trailingText },
        ];
        chain.insertContent(nodes).run();
      },
      [],
    );

    const handlePickLocalFiles = useCallback(async () => {
      if (disabled || submitting) return;
      if (!isDesktopRuntime()) {
        toast.info("本地文件附件需在桌面端选择");
        return;
      }
      try {
        const [{ open }, { stat }] = await Promise.all([
          import("@tauri-apps/plugin-dialog"),
          import("@tauri-apps/plugin-fs"),
        ]);
        const selection = await open({
          multiple: true,
          title: "上传文件",
          filters: [
            {
              name: "图片 / 视频 / 音频 / 剧本与文档",
              extensions: Object.keys(SUPPORTED_EXTENSIONS),
            },
          ],
        });
        if (!selection) return;
        const paths = Array.isArray(selection) ? selection : [selection];
        const attachments = await Promise.all(
          paths.map(async (localPath): Promise<HomeComposerAttachment | null> => {
            const name = localPath.split(/[\\/]/).pop() || localPath;
            const { kind, mimeType } = inferExtensionKind(localPath);
            let byteSize: number | undefined;
            try {
              const info = await stat(localPath);
              if (!info.isFile) return null;
              byteSize = info.size;
            } catch {
              // Keep path even if metadata stat fails on special paths.
            }
            return {
              id: `file:${localPath}`,
              kind,
              label: name,
              localPath,
              mimeType,
              ...(byteSize !== undefined ? { byteSize } : {}),
              ...(kind === "image" || kind === "video" ? { previewUrl: toMediaSrc(localPath) } : {}),
            };
          }),
        );
        const valid = attachments.filter((item): item is HomeComposerAttachment => item != null);
        if (valid.length > 0) insertAttachments(valid);
      } catch (failure) {
        toast.error("选择文件失败", { description: backendErrorMessage(failure) });
      }
    }, [disabled, insertAttachments, submitting]);

    const submitPayload = useCallback(
      async (payload: HomeComposerSubmitPayload) => {
        await onSubmit(payload);
        editorRef.current?.commands.clearContent(true);
        setHasContent(false);
        setActivePresetId(undefined);
        setSlashState(null);
      },
      [onSubmit],
    );

    const handleSubmitInternal = useCallback(async () => {
      const editor = editorRef.current;
      if (!editor || disabled || submitting) return;
      const snapshot = serializeComposerDoc(editor);
      if (snapshot.isEmpty) return;

      const computerUseWelcome = snapshot.plugins.some(
        (plugin) => plugin.selector === COMPUTER_USE_SELECTOR || plugin.localApp === true,
      );
      const localFilePaths = snapshot.attachments
        .map((item) => item.localPath)
        .filter((value): value is string => typeof value === "string" && value.length > 0);

      const payload: HomeComposerSubmitPayload = {
        prompt: snapshot.prompt,
        attachments: snapshot.attachments,
        localFilePaths,
        skill: snapshot.skill,
        plugins: snapshot.plugins,
        autoSend: true,
        computerUseWelcome,
        ...(activePresetId ? { presetId: activePresetId } : {}),
      };

      if (isDesktopRuntime() && payload.localFilePaths.length > 0) {
        const files = snapshot.attachments
          .filter((item) => typeof item.localPath === "string" && item.localPath.length > 0)
          .map((item) => ({
            displayName: item.label,
            ...(typeof item.localPath === "string" && item.localPath.length > 0 ? { localPath: item.localPath } : {}),
          }));
        const allowed = await ensureUploadConsent({ files });
        if (!allowed) return;
      }
      await submitPayload(payload);
    }, [activePresetId, disabled, submitPayload, submitting]);

    const slashItems = useMemo<readonly SlashRowItem[]>(() => {
      if (!slashState) return [];
      const q = slashState.query.trim().toLocaleLowerCase();
      const range = { from: slashState.start, to: slashState.end };
      const rows: SlashRowItem[] = [];

      // 1. 快捷操作 (computer-use + browser + chrome)
      for (const shortcut of DESKTOP_SLASH_SHORTCUTS) {
        if (shortcut.selector === COMPUTER_USE_SELECTOR && !isDesktopPluginEnabled(shortcut.selector, pluginPrefs)) {
          continue;
        }
        if (
          q &&
          !shortcut.label.toLocaleLowerCase().includes(q) &&
          !shortcut.insertLabel.toLocaleLowerCase().includes(q) &&
          !shortcut.description.toLocaleLowerCase().includes(q)
        ) {
          continue;
        }
        rows.push({
          id: shortcut.id,
          group: "shortcuts",
          label: shortcut.label,
          ...(shortcut.badge ? { badge: shortcut.badge } : {}),
          tooltip: shortcut.description,
          brandIcon: shortcut.brandIcon,
          onSelect: () => {
            insertPluginTag(
              {
                selector: shortcut.selector,
                label: shortcut.insertLabel,
                localApp: false,
                brandIcon: shortcut.brandIcon,
                monogram: shortcut.label.slice(0, 2),
                tileColor: "#1F6FEB",
                tileTextColor: "#FFFFFF",
              },
              range,
            );
            setSlashState(null);
          },
        });
      }

      // 2. 技能 (pinned 技能助手 + top 2 + expand toggle when query empty)
      const assistantKeywords = ["技能助手", "创建技能", "skill", "assistant"];
      if (
        onStartSkillAssistant &&
        (!q || assistantKeywords.some((kw) => kw.includes(q) || q.includes("技能助手")))
      ) {
        rows.push({
          id: "__slash_skill_assistant__",
          group: "skills",
          label: "技能助手",
          badge: "AI",
          tooltip: "与 Agent 对话创建、更新或自测技能",
          isSkillAssistant: true,
          onSelect: () => {
            setSlashState(null);
            const editor = editorRef.current;
            if (editor) {
              const docMax = editor.state.doc.content.size;
              editor.chain().deleteRange({ from: Math.max(0, range.from), to: Math.min(range.to, docMax) }).run();
            }
            onStartSkillAssistant();
          },
        });
      }
      const matchedSkills = allSkills.filter((skill) => {
        if (!q) return true;
        const slug = skill.source === "catalog" ? skill.slug : undefined;
        return (
          skill.name.toLocaleLowerCase().includes(q) ||
          (skill.description ?? "").toLocaleLowerCase().includes(q) ||
          (slug ? ("/" + slug).toLocaleLowerCase().includes(q) : false)
        );
      });
      const canCollapseSkills = !q && matchedSkills.length > 2;
      const shownSkills = canCollapseSkills && !slashSkillsExpanded ? matchedSkills.slice(0, 2) : matchedSkills.slice(0, 24);
      for (const skill of shownSkills) {
        rows.push({
          id: `skill:${skill.id}`,
          group: "skills",
          label: skill.name,
          ...(skill.description ? { tooltip: skill.description } : {}),
          onSelect: () => {
            insertSkillTag(skill, range);
            setSlashState(null);
          },
        });
      }
      if (canCollapseSkills) {
        rows.push({
          id: "__slash_toggle_skills__",
          group: "skills",
          label: slashSkillsExpanded ? "收起技能" : "查看所有技能",
          isToggleSkills: true,
          onSelect: () => {
            setSlashSkillsExpanded((prev) => !prev);
          },
        });
      }

      // 3. 插件 (software + plugin entries)
      // `@hidden` 项不在插件页展示开关，保持菜单可见；其余项与插件页启停状态同步。
      const menuPlugins = DESKTOP_PLUGIN_CATALOG.filter(
        (item) =>
          item.showInComposerMenu !== false &&
          item.group !== "computer-use" &&
          (item.selector.endsWith("@hidden") || isDesktopPluginEnabled(item.selector, pluginPrefs)),
      );
      for (const plugin of menuPlugins) {
        if (
          q &&
          !plugin.label.toLocaleLowerCase().includes(q) &&
          !plugin.selector.toLocaleLowerCase().includes(q) &&
          !plugin.description.toLocaleLowerCase().includes(q)
        ) {
          continue;
        }
        rows.push({
          id: `plugin:${plugin.selector}`,
          group: "plugins",
          label: plugin.label,
          brandIcon: plugin.brandIcon,
          tooltip: plugin.localApp ? localAppMenuTooltip(plugin.label, computerUseReady) : plugin.description,
          onSelect: () => {
            insertPluginTag(plugin, range);
            setSlashState(null);
          },
        });
      }

      return rows;
    }, [allSkills, computerUseReady, insertPluginTag, insertSkillTag, onStartSkillAssistant, pluginPrefs, slashSkillsExpanded, slashState]);

    useEffect(() => {
      setSlashSelectedIndex(0);
    }, [slashState?.query]);

    const slashStateRef = useRef(slashState);
    slashStateRef.current = slashState;
    const slashItemsRef = useRef(slashItems);
    slashItemsRef.current = slashItems;
    const slashIndexRef = useRef(slashSelectedIndex);
    slashIndexRef.current = slashSelectedIndex;
    const submitRef = useRef(handleSubmitInternal);
    submitRef.current = handleSubmitInternal;
    const insertAttachmentsRef = useRef(insertAttachments);
    insertAttachmentsRef.current = insertAttachments;

    const handlePastedOrDroppedFiles = useCallback(async (fileList: FileList | readonly File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;
      const resolved: HomeComposerAttachment[] = [];
      for (const file of files.slice(0, 20)) {
        const nativePath = (file as File & { readonly path?: string }).path;
        if (typeof nativePath === "string" && nativePath.trim().length > 0) {
          const { kind, mimeType } = inferExtensionKind(nativePath);
          resolved.push({
            id: `file:${nativePath}`,
            kind,
            label: file.name || nativePath.split(/[\\/]/).pop() || "附件",
            localPath: nativePath,
            mimeType: file.type || mimeType,
            byteSize: file.size,
            ...(kind === "image" || kind === "video" ? { previewUrl: toMediaSrc(nativePath) } : {}),
          });
          continue;
        }
        if (isDesktopRuntime()) {
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const ext = file.name.includes(".")
              ? file.name.split(".").pop()?.toLowerCase() ?? "bin"
              : file.type === "image/png"
                ? "png"
                : file.type === "image/jpeg"
                  ? "jpg"
                  : file.type === "image/webp"
                    ? "webp"
                    : "bin";
            const savedPath = isChatDocumentFileName(file.name)
              ? (await stageChatDocument(file)).path
              : await invokeDesktop("desktop_agent_save_pasted_file", v.string(), {
                  fileName: file.name || `pasted-${Date.now()}.${ext}`,
                  bytes: Array.from(bytes),
                });
            const { kind, mimeType } = inferExtensionKind(savedPath);
            resolved.push({
              id: `file:${savedPath}`,
              kind,
              label: file.name || savedPath.split(/[\\/]/).pop() || "粘贴文件",
              localPath: savedPath,
              mimeType: file.type || mimeType,
              byteSize: file.size,
              ...(kind === "image" || kind === "video" ? { previewUrl: toMediaSrc(savedPath) } : {}),
            });
          } catch (failure) {
            toast.error("处理粘贴文件失败", { description: backendErrorMessage(failure) });
          }
        }
      }
      if (resolved.length > 0) {
        insertAttachmentsRef.current(resolved);
      }
    }, []);

    useLayoutEffect(() => {
      if (!hostRef.current) return;

      const inlineTagExtension = createHomeInlineTagExtension({
        onHoverPreview: setHoverPreview,
      });

      const editor = new Editor({
        element: hostRef.current,
        extensions: [
          StarterKit.configure({
            heading: false,
            blockquote: false,
            bulletList: false,
            orderedList: false,
            listItem: false,
            codeBlock: false,
            horizontalRule: false,
            bold: false,
            italic: false,
            strike: false,
            code: false,
            hardBreak: false,
            link: false,
            underline: false,
          }),
          Placeholder.configure({
            placeholder: HOME_COMPOSER_PLACEHOLDER,
            emptyEditorClass: "is-editor-empty",
          }),
          inlineTagExtension,
        ],
        editorProps: {
          attributes: {
            class: "desktop-home-rich-editor",
            role: "textbox",
            "aria-label": HOME_COMPOSER_PLACEHOLDER,
            "aria-multiline": "false",
          },
          transformPastedText(text) {
            return collapseSingleLineText(text);
          },
          handlePaste(_view, event) {
            const files = event.clipboardData?.files;
            if (files && files.length > 0) {
              event.preventDefault();
              void handlePastedOrDroppedFiles(files);
              return true;
            }
            return false;
          },
          handleKeyDown(_view, event) {
            if (event.isComposing || event.keyCode === 229) return false;
            const currentSlash = slashStateRef.current;
            const currentItems = slashItemsRef.current;
            if (currentSlash && currentItems.length > 0) {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSlashSelectedIndex((prev) => (prev + 1) % currentItems.length);
                return true;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setSlashSelectedIndex((prev) => (prev - 1 + currentItems.length) % currentItems.length);
                return true;
              }
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                const chosen = currentItems[Math.min(slashIndexRef.current, currentItems.length - 1)];
                chosen?.onSelect();
                return true;
              }
            }
            if (event.key === "Enter") {
              event.preventDefault();
              if (!event.shiftKey) {
                void submitRef.current();
              }
              return true;
            }
            return false;
          },
        },
        onUpdate({ editor: current }) {
          const snapshot = serializeComposerDoc(current);
          setHasContent(!snapshot.isEmpty);
          if (snapshot.isEmpty) setActivePresetId(undefined);
          setSlashState(detectSlashQuery(current));
        },
        onSelectionUpdate({ editor: current }) {
          setSlashState(detectSlashQuery(current));
        },
      });

      editorRef.current = editor;

      return () => {
        editor.destroy();
        editorRef.current = null;
      };
    }, [handlePastedOrDroppedFiles]);

    useEffect(() => {
      editorRef.current?.setEditable(!disabled && !submitting);
    }, [disabled, submitting]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => editorRef.current?.commands.focus("end"),
        insertPluginBySelector: (selector: string, promptText?: string) => {
          const plugin = findDesktopPlugin(selector);
          if (plugin) {
            insertPluginTag(plugin, undefined, promptText);
          } else {
            editorRef.current?.commands.focus("end");
          }
        },
        insertSkill: (skill: DirectorSkill) => {
          insertSkillTag(skill);
        },
      }),
      [insertPluginTag, insertSkillTag],
    );

    useLayoutEffect(() => {
      if (addMenuOpen) {
        addMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
      }
    }, [addMenuOpen, addMenuRef]);

    // Dismiss `+` menu or `/` menu on outside pointerdown
    useEffect(() => {
      if (!addMenuOpen && !slashState) return;
      const handlePointerDown = (event: PointerEvent) => {
        const target = event.target;
        if (!(target instanceof Node)) return;
        if (addMenuOpen && !addMenuRef.current?.contains(target) && !addButtonRef.current?.contains(target)) {
          setAddMenuOpen(false);
        }
        if (slashState && !slashMenuRef.current?.contains(target) && !hostRef.current?.contains(target)) {
          setSlashState(null);
        }
      };
      document.addEventListener("pointerdown", handlePointerDown, true);
      return () => document.removeEventListener("pointerdown", handlePointerDown, true);
    }, [addMenuOpen, addMenuRef, slashState]);

    useEscapeHandler(
      {
        canHandle: () => slashState !== null || addMenuOpen || skillModalOpen,
        handle: () => {
          if (skillModalOpen) setSkillModalOpen(false);
          else if (slashState) setSlashState(null);
          else if (addMenuOpen) closeAddMenu();
        },
      },
      slashState !== null || addMenuOpen || skillModalOpen,
    );

    const homePresets = useDesktopHomePresets();

    const handleApplyPreset = (preset: DesktopHomePreset) => {
      const editor = editorRef.current;
      if (!editor || disabled || submitting) return;
      const content: JSONContent[] = [];
      for (const part of preset.content) {
        if (part.type === "plugin") {
          const plugin = findDesktopPlugin(part.selector);
          if (plugin) {
            const tagData: HomeInlineTagData = {
              tagKind: "desktopPlugin",
              id: `plugin:${plugin.selector}:${Date.now()}`,
              selector: plugin.selector,
              label: plugin.label,
              localApp: plugin.localApp,
              brandIcon: plugin.brandIcon,
              monogram: plugin.monogram,
              tileColor: plugin.tileColor,
              tileTextColor: plugin.tileTextColor,
            };
            content.push({ type: HOME_INLINE_TAG_NAME, attrs: { data: tagData } }, { type: "text", text: " " });
          }
        } else if (part.text) {
          content.push({ type: "text", text: collapseSingleLineText(part.text) });
        }
      }
      editor.commands.setContent({ type: "doc", content: [{ type: "paragraph", content }] }, { emitUpdate: true });
      editor.commands.focus("end");
      setActivePresetId(preset.id);
      setSlashState(null);
    };

    const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDragOver(true);
    };

    const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      setDragOver(false);
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer.files || event.dataTransfer.files.length === 0) return;
      event.preventDefault();
      setDragOver(false);
      void handlePastedOrDroppedFiles(event.dataTransfer.files);
    };

    const isPluginVisible = (item: DesktopPluginDefinition) =>
      item.selector.endsWith("@hidden") || isDesktopPluginEnabled(item.selector, pluginPrefs);
    const computerUsePlugin = DESKTOP_PLUGIN_CATALOG.find(
      (item) => item.group === "computer-use" && isDesktopPluginEnabled(item.selector, pluginPrefs),
    );
    const softwarePlugins = DESKTOP_PLUGIN_CATALOG.filter(
      (item) => item.group === "software" && item.showInComposerMenu !== false && isPluginVisible(item),
    );
    const servicePlugins = DESKTOP_PLUGIN_CATALOG.filter(
      (item) => item.group === "plugin" && item.showInComposerMenu !== false && isPluginVisible(item),
    );

    const renderPluginMenuItem = (plugin: DesktopPluginDefinition) => (
      <button
        key={plugin.selector}
        type="button"
        role="menuitem"
        tabIndex={-1}
        className="desktop-home-composer-menu__item"
        data-tooltip={plugin.localApp ? localAppMenuTooltip(plugin.label, computerUseReady) : undefined}
        onClick={() => {
          closeAddMenu();
          insertPluginTag(plugin);
        }}
      >
        <span className="desktop-home-composer-menu__icon">
          <DesktopPluginIcon
            brandIcon={plugin.brandIcon}
            size={18}
            monogram={plugin.monogram}
            tileColor={plugin.tileColor}
            tileTextColor={plugin.tileTextColor}
          />
        </span>
        <span>{plugin.label}</span>
      </button>
    );

    const canSubmit = hasContent && !disabled && !submitting;

    // Group slash items for rendering with exact headers ("快捷操作", "技能", "插件")
    const slashGroups = useMemo(() => {
      const order: Array<{ readonly key: SlashRowItem["group"]; readonly title: string }> = [
        { key: "shortcuts", title: "快捷操作" },
        { key: "skills", title: "技能" },
        { key: "plugins", title: "插件" },
      ];
      return order
        .map((group) => ({
          ...group,
          items: slashItems.filter((item) => item.group === group.key),
        }))
        .filter((group) => group.items.length > 0);
    }, [slashItems]);

    const slashPositionStyle = useMemo(() => {
      if (!slashState) return undefined;
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = window.innerHeight;
      const width = 200;
      const preferredMaxHeight = 376;
      const spaceBelow = viewportHeight - slashState.rect.bottom - 14;
      const spaceAbove = slashState.rect.top - 14;
      const placeBelow = spaceBelow >= 220 || spaceBelow >= spaceAbove;
      const maxHeight = Math.max(120, Math.min(preferredMaxHeight, Math.floor(placeBelow ? spaceBelow : spaceAbove)));
      const left = Math.max(8, Math.min(slashState.rect.left, viewportWidth - width - 8));
      return placeBelow
        ? { top: slashState.rect.bottom + 6, left, maxHeight }
        : { bottom: viewportHeight - slashState.rect.top + 6, left, maxHeight };
    }, [slashState]);

    return (
      <div className="desktop-home__agent-inner">
        <div
          className={`desktop-home__composer${dragOver ? " is-drag-over" : ""}`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("button")) return;
            editorRef.current?.commands.focus();
          }}
        >
          <button
            ref={addButtonRef}
            type="button"
            className="desktop-home__composer-add"
            data-pc-add=""
            aria-label="添加附件"
            aria-haspopup="menu"
            aria-expanded={addMenuOpen}
            aria-controls={addMenuOpen ? addMenuId : undefined}
            data-tooltip="添加附件"
            disabled={disabled || submitting}
            onClick={(event) => {
              event.stopPropagation();
              setSlashState(null);
              setAddMenuOpen((prev) => !prev);
            }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" || event.nativeEvent.isComposing || event.keyCode === 229) return;
              event.preventDefault();
              setSlashState(null);
              setAddMenuOpen(true);
            }}
          >
            <ComposerAddIcon size={15} />
          </button>

          <div
            ref={hostRef}
            className="desktop-home__composer-editor-wrap"
            data-pc-editor=""
          />

          <button
            type="button"
            className="desktop-home__composer-send"
            data-pc-send=""
            aria-label="发送创意"
            disabled={!canSubmit}
            onClick={() => void handleSubmitInternal()}
          >
            {submitting ? <span className="desktop-home__send-spinner" aria-hidden="true" /> : <ComposerArrowUpIcon size={20} />}
          </button>
        </div>

        <div className="desktop-home__presets" data-desktop-home-preset-chips="">
          {homePresets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="desktop-home__preset-chip"
              data-desktop-home-preset-chip={preset.id}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => handleApplyPreset(preset)}
            >
              <span className="desktop-home__preset-icon">
                <PresetIcon kind={preset.icon} />
              </span>
              <span>{preset.label}</span>
            </button>
          ))}
        </div>

        {/* `+` 附件 / 技能 / 软件操作 / 插件 弹出菜单（portaled to document.body，对齐 module-843246 + module-190842） */}
        {addMenuOpen
          ? createPortal(
              <div
                ref={addMenuRef}
                id={addMenuId}
                className="desktop-home-composer-menu"
                role="menu"
                aria-label="添加附件与工具"
                data-composer-menu=""
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Tab") {
                    closeAddMenu();
                    return;
                  }
                  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;

                  event.preventDefault();
                  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
                  const current = items.findIndex((item) => item === document.activeElement);
                  const last = items.length - 1;
                  let next = 0;
                  if (event.key === "End") next = last;
                  if (event.key === "ArrowDown" && current < last) next = current + 1;
                  if (event.key === "ArrowUp") next = current > 0 ? current - 1 : last;
                  items[next]?.focus();
                }}
              >
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="desktop-home-composer-menu__item desktop-home-composer-menu__item--file"
                  onClick={() => {
                    closeAddMenu();
                    void handlePickLocalFiles();
                  }}
                >
                  <ComposerUploadMenuIcon size={18} className="desktop-home-composer-menu__file-icon" />
                  <span>上传文件</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  aria-haspopup="dialog"
                  className="desktop-home-composer-menu__item desktop-home-composer-menu__item--file"
                  onClick={() => {
                    closeAddMenu();
                    setAssetModalOpen(true);
                  }}
                >
                  <ComposerAssetLibraryMenuIcon size={18} className="desktop-home-composer-menu__file-icon" />
                  <span>从资产库添加</span>
                </button>

                <div role="presentation">
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    aria-haspopup="dialog"
                    className="desktop-home-composer-menu__item"
                    onClick={() => {
                      closeAddMenu();
                      setSkillModalOpen(true);
                    }}
                  >
                    <span className="desktop-home-composer-menu__icon">
                      <ComposerSkillMenuIcon size={20} />
                    </span>
                    <span>技能</span>
                  </button>

                  {computerUsePlugin && renderPluginMenuItem(computerUsePlugin)}

                  {softwarePlugins.length > 0 ? (
                    <>
                      <div className="desktop-home-composer-menu__divider" role="separator" />
                      <div role="group" aria-label="软件操作">
                        <div className="desktop-home-composer-menu__group-title" aria-hidden="true">软件操作</div>
                        {softwarePlugins.map(renderPluginMenuItem)}
                      </div>
                    </>
                  ) : null}
                  {servicePlugins.length > 0 ? (
                    <div role="group" aria-label="插件">
                      <div className="desktop-home-composer-menu__group-title desktop-home-composer-menu__group-title--spaced" aria-hidden="true">
                        插件
                      </div>
                      {servicePlugins.map(renderPluginMenuItem)}
                    </div>
                  ) : null}

                  <div className="desktop-home-composer-menu__divider" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className="desktop-home-composer-menu__item"
                    onClick={() => {
                      closeAddMenu();
                      onManagePlugins();
                    }}
                  >
                    <span className="desktop-home-composer-menu__icon">
                      <ComposerManagePluginsMenuIcon size={20} />
                    </span>
                    <span>管理插件</span>
                  </button>
                </div>
              </div>,
              document.body,
            )
          : null}

        {/* `/` 斜杠命令浮层（portaled to document.body，对齐 module-913779 + module-931790） */}
        {slashState && slashPositionStyle
          ? createPortal(
              <div
                ref={slashMenuRef}
                className="desktop-home-slash-menu"
                role="listbox"
                aria-label="快捷命令、技能与插件"
                style={{
                  position: "fixed",
                  ...slashPositionStyle,
                }}
              >
                {slashGroups.length === 0 ? (
                  <div className="desktop-home-slash-menu__empty">暂无匹配项</div>
                ) : (
                  slashGroups.map((group) => (
                    <div key={group.key} className="desktop-home-slash-menu__group" role="group" aria-label={group.title}>
                      <div className="desktop-home-slash-menu__group-title">{group.title}</div>
                      {group.items.map((item) => {
                        const globalIndex = slashItems.indexOf(item);
                        const active = globalIndex === slashSelectedIndex;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="option"
                            aria-selected={active}
                            data-selected={active ? "true" : undefined}
                            data-tooltip={item.tooltip}
                            className="desktop-home-slash-menu__row"
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseMove={() => setSlashSelectedIndex(globalIndex)}
                            onClick={() => item.onSelect()}
                          >
                            <span className="desktop-home-slash-menu__icon">
                              {item.brandIcon ? (
                                <DesktopPluginIcon brandIcon={item.brandIcon} size={18} />
                              ) : item.isSkillAssistant ? (
                                <MessageSquare size={16} aria-hidden="true" />
                              ) : item.isToggleSkills ? (
                                <SlashMoreDotsIcon size={18} />
                              ) : (
                                <SlashSkillRowIcon size={18} />
                              )}
                            </span>
                            <span className="desktop-home-slash-menu__label">{item.label}</span>
                            {item.badge ? <span className="desktop-home-slash-menu__badge">{item.badge}</span> : null}
                          </button>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>,
              document.body,
            )
          : null}

        {/* 悬停附件预览卡（图片 / 视频，对齐 module-150214） */}
        {hoverPreview
          ? createPortal(
              <div
                className="desktop-home-tag-preview"
                style={{
                  position: "fixed",
                  left: Math.max(12, Math.min(hoverPreview.rect.left, document.documentElement.clientWidth - 296)),
                  bottom: window.innerHeight - hoverPreview.rect.top + 8,
                }}
              >
                {hoverPreview.kind === "image" ? (
                  <img src={hoverPreview.url} alt={hoverPreview.label} />
                ) : (
                  <video src={hoverPreview.url} muted playsInline loop autoPlay preload="metadata" />
                )}
              </div>,
              document.body,
            )
          : null}

        {/* 从资产库添加弹窗 */}
        <HomeAssetPickerModal
          open={assetModalOpen}
          onClose={() => setAssetModalOpen(false)}
          onConfirm={insertAttachments}
        />

        {/* 技能选择器弹窗（复用现有 TvDirectorSkillPicker） */}
        {skillModalOpen
          ? createPortal(
              <div
                className="desktop-home-modal-backdrop"
                role="presentation"
                onMouseDown={(event) => {
                  if (event.target === event.currentTarget) setSkillModalOpen(false);
                }}
              >
                <div ref={skillModalRef} {...skillModalContainerProps} className="desktop-home-skill-modal">
                  <TvDirectorSkillPicker
                    roles={allRoles}
                    onClose={() => setSkillModalOpen(false)}
                    onCreate={() => {
                      setSkillModalOpen(false);
                      if (onStartSkillAssistant) onStartSkillAssistant();
                      else setSkillEditorMode({ kind: "create" });
                    }}
                    onImport={() => {
                      setSkillModalOpen(false);
                      setSkillEditorMode({ kind: "import" });
                    }}
                    onSelect={(skill) => {
                      setSkillModalOpen(false);
                      insertSkillTag(skill);
                    }}
                  />
                </div>
              </div>,
              document.body,
            )
          : null}

        {skillEditorMode ? (
          <HomeSkillEditorDialog
            mode={skillEditorMode}
            existingIds={installedSkillIds}
            onClose={() => setSkillEditorMode(null)}
            onEditInChat={onStartSkillAssistant ? (skill) => onStartSkillAssistant(undefined, skill) : undefined}
            onSave={async (saved, options) => {
              await updateCreateArchive((previous) => ({
                ...previous,
                agentSkills: [...previous.agentSkills.filter((item) => item.id !== saved.id), saved],
              }));
              toast.success("已保存到「我的技能」");
              if (options?.useAfterSave !== false && saved.enabled) {
                insertSkillTag({ ...saved, source: "library" });
              }
            }}
          />
        ) : null}
      </div>
    );
  },
);

export function HomeComposerMediaBadge({ kind }: { readonly kind: HomeComposerAttachment["kind"] }) {
  switch (kind) {
    case "image":
      return <ImageIcon size={13} aria-hidden="true" />;
    case "video":
      return <Film size={13} aria-hidden="true" />;
    case "audio":
      return <Music size={13} aria-hidden="true" />;
    default:
      return <FileText size={13} aria-hidden="true" />;
  }
}
