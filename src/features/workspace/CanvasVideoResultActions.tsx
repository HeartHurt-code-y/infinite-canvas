import { createContext, Fragment, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { MediaExportMenuLayer } from "../../components/MediaExportMenu";
import { backendErrorMessage, isDesktopRuntime, type MediaReferenceTarget } from "../../lib/backend";
import { exportSuccessToastMessage, type MediaExportSelection } from "../../lib/mediaExport";
import { toast } from "../../lib/toast";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { artifactFileName, validateArtifactName } from "./artifactNames";
import { exportArtifactWithResult } from "./desktopActions";
import { CanvasNodeActionsMenu } from "./CanvasNodeActionsMenu";
import { CanvasVideoFrameCaptureContext, CanvasVideoFrameCaptureMenu, CanvasVideoFrameToolbar } from "./CanvasVideoFrameCapture";
import { CanvasVideoFrameCropMenuItem } from "./CanvasVideoFrameCrop";
import { CanvasVideoSegmentTrimMenuItem } from "./CanvasVideoSegmentTrim";
import { CanvasVideoSubjectMenuItems } from "./CanvasVideoSubjectEdit";
import { CanvasVideoTransport } from "./CanvasVideoTransport";
import type { CanvasInlineFeatureRequest } from "./canvasFeatureCatalog";
import { LibTVMediaIcon, type LibTVMediaIconName } from "./LibTVMediaIcon";
import { CanvasSubtitleEraseMenuItems } from "./CanvasVideoSubtitleErase";
import { CanvasShotBreakdownButton } from "./CanvasShotBreakdown";
import { CanvasVideoDepthButton } from "./CanvasVideoDepth";
import { CanvasVideoUpscaleButton } from "./CanvasVideoUpscalePanel";
import { CanvasVideoMattingButton } from "./CanvasVideoMatting";
import { CanvasVideoContinuationMenuItem } from "./CanvasVideoContinuation";
import { CanvasVideoRetakeButton } from "./CanvasVideoRetake";
import { CanvasVideoSeparationMenu } from "./CanvasVideoSeparationMenu";
import { CanvasVideoOpeningButton } from "./CanvasVideoOpeningContext";
import { CanvasImageToolbarSettings, readToolbarTools } from "./CanvasImageToolbarSettings";
import type { OutputNodeData } from "./workspaceModel";

export { captureFrame, captureOpeningFilmstrip } from "./canvasVideoFrames";

export const CanvasVideoElementReplaceContext = createContext<((key: string) => void) | null>(null);
export const CanvasVideoReversePromptContext = createContext<((key: string) => void) | null>(null);

const videoToolbarKey = "canvas.video-toolbar.v1";
const videoToolbarChanged = "canvas:video-toolbar-changed";
const videoTools = [
  { label: "深度动作捕捉", icon: "feature-glyph-scan-man" }, { label: "高清", icon: "hd" },
  { label: "去字幕", icon: "feature-glyph-subtitle" }, { label: "片段重拍", icon: "segment-remake" },
  { label: "分离音视频", icon: "icon-video-voice" }, { label: "逐帧拉片", icon: "smart-breakdown" },
  { label: "元素替换", icon: "remix" }, { label: "创意片头", icon: "icon-storyboard-gen" },
  { label: "画面裁切", icon: "cut" }, { label: "智能续写", icon: "icon-video-gen" },
  { label: "主体消除", icon: "feature-glyph-remove" }, { label: "片段截取", icon: "icon-scissors" },
  { label: "提示词反推", icon: "prompt-optimize" },
  { label: "智能抠像", icon: "feature-glyph-matting" },
] as const satisfies readonly { label: string; icon: LibTVMediaIconName }[];
const defaultVideoTools = videoTools.slice(0, 6).map(tool => tool.label);

function VideoToolMenu({ label, icon, children }: { readonly label: string; readonly icon?: LibTVMediaIconName; readonly children: ReactNode }) {
  return <CanvasNodeActionsMenu label={label} tooltip={label} triggerClassName="canvas-video-frame-trigger" menuClassName="canvas-video-post-menu"
    icon={<>{icon ? <LibTVMediaIcon name={icon} size={16} /> : null}<span>{label}</span><LibTVMediaIcon name="feature-chevron" size={10} /></>}>
    {children}
  </CanvasNodeActionsMenu>;
}

export function CanvasVideoPostProductionToolbar({ nodeKey, reversePromptKey = nodeKey, children }: {
  readonly nodeKey: string;
  readonly reversePromptKey?: string;
  readonly children?: ReactNode;
}) {
  const replaceElement = useContext(CanvasVideoElementReplaceContext);
  const reversePrompt = useContext(CanvasVideoReversePromptContext);
  const [pinned, setPinned] = useState(() => readToolbarTools(videoTools, defaultVideoTools, videoToolbarKey));
  const [settings, setSettings] = useState(false);
  useEffect(() => {
    const update = (event: Event) => setPinned((event as CustomEvent<string[]>).detail);
    window.addEventListener(videoToolbarChanged, update);
    return () => window.removeEventListener(videoToolbarChanged, update);
  }, []);
  const actions: Record<(typeof videoTools)[number]["label"], ReactNode> = {
    深度动作捕捉: <CanvasVideoDepthButton nodeKey={nodeKey} showLabel />,
    高清: <CanvasVideoUpscaleButton nodeKey={nodeKey} showLabel />,
    去字幕: <VideoToolMenu label="去字幕" icon="feature-glyph-subtitle"><CanvasSubtitleEraseMenuItems nodeKey={nodeKey} /></VideoToolMenu>,
    片段重拍: <CanvasVideoRetakeButton nodeKey={nodeKey} showLabel />,
    分离音视频: <CanvasVideoSeparationMenu nodeKey={nodeKey} showLabel />,
    逐帧拉片: <CanvasShotBreakdownButton nodeKey={nodeKey} showLabel />,
    元素替换: <button type="button" disabled={!replaceElement} onClick={() => replaceElement?.(nodeKey)}><LibTVMediaIcon name="remix" size={16} />元素替换</button>,
    创意片头: <CanvasVideoOpeningButton nodeKey={nodeKey} showLabel />,
    画面裁切: <CanvasVideoFrameCropMenuItem nodeKey={nodeKey} />,
    智能续写: <CanvasVideoContinuationMenuItem nodeKey={nodeKey} />,
    主体消除: <VideoToolMenu label="主体消除" icon="feature-glyph-remove"><CanvasVideoSubjectMenuItems nodeKey={nodeKey} /></VideoToolMenu>,
    片段截取: <CanvasVideoSegmentTrimMenuItem nodeKey={nodeKey} />,
    智能抠像: <CanvasVideoMattingButton nodeKey={nodeKey} showLabel />,
    提示词反推: <button type="button" disabled={!reversePrompt} onClick={() => reversePrompt?.(reversePromptKey)}><LibTVMediaIcon name="prompt-optimize" size={16} />提示词反推</button>,
  };
  return <>
    <CanvasVideoFrameToolbar nodeKey={nodeKey}>
      {pinned.map(label => <Fragment key={label}>{actions[label as keyof typeof actions]}</Fragment>)}
      <VideoToolMenu label="更多">
        {videoTools.filter(tool => !pinned.includes(tool.label)).map(tool => <Fragment key={tool.label}>{actions[tool.label]}</Fragment>)}
        <button type="button" onClick={() => setSettings(true)}>自定义工具栏<LibTVMediaIcon name="nt-chevron-right-small" size={14} /></button>
      </VideoToolMenu>
      <CanvasVideoFrameCaptureMenu nodeKey={nodeKey} />
      {children}
    </CanvasVideoFrameToolbar>
    {settings ? <CanvasImageToolbarSettings cards={videoTools} value={pinned} defaults={defaultVideoTools} storageKey={videoToolbarKey}
      onSave={next => window.dispatchEvent(new CustomEvent(videoToolbarChanged, { detail: next }))} onClose={() => setSettings(false)} /> : null}
  </>;
}

export function CanvasVideoResultActions({ nodeKey, output, src, playerRef, onPreview, featureRequest }: {
  readonly featureRequest?: CanvasInlineFeatureRequest | undefined;
  readonly nodeKey: string;
  readonly output: OutputNodeData;
  readonly src: string;
  readonly playerRef: RefObject<HTMLVideoElement | null>;
  readonly onPreview: (key: string) => void;
}) {
  const frameCapture = useContext(CanvasVideoFrameCaptureContext);
  const localPath = output.finalPath;
  useEffect(() => {
    if (featureRequest?.action.kind !== "frame") return;
    featureRequest.onHandled();
    if (featureRequest.sourcePath === localPath) frameCapture?.capture(nodeKey, featureRequest.action.mode);
  }, [featureRequest, frameCapture, localPath, nodeKey]);

  if (!isDesktopRuntime() || !localPath) return null;

  return <>
    <CanvasVideoPostProductionToolbar nodeKey={nodeKey} reversePromptKey={output.key}>
      <CanvasVideoFileActions source={localPath} name={output.name} onPreview={() => {
        playerRef.current?.pause();
        onPreview(output.key);
      }} />
    </CanvasVideoPostProductionToolbar>
    <CanvasVideoTransport nodeKey={nodeKey} playerRef={playerRef} src={src} />
  </>;
}

export function CanvasVideoFileActions({ source, name, onPreview }: {
  readonly source: string | MediaReferenceTarget | null | undefined;
  readonly name?: string | null | undefined;
  readonly onPreview?: (() => void) | undefined;
}) {
  const [exporting, setExporting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const downloadTrigger = useRef<HTMLButtonElement>(null);
  const download = async (selection?: MediaExportSelection) => {
    if (!source) return;
    if (exporting) return;
    const title = name?.trim() || "视频";
    setExporting(true);
    let prepared: Awaited<ReturnType<typeof prepareCanvasMediaSource>> | undefined;
    try {
      const localPath = typeof source === "string" ? source : (prepared = await prepareCanvasMediaSource(source)).path;
      const saved = await exportArtifactWithResult(
        localPath,
        artifactFileName(validateArtifactName(title) ? "视频" : title, localPath),
        {
          mediaKind: "video",
          ...(selection?.format !== undefined ? { format: selection.format } : {}),
          ...(selection?.gifOptions !== undefined ? { gifOptions: selection.gifOptions } : {}),
        },
      );
      if (saved) toast.success(exportSuccessToastMessage(saved, "video"));
    } catch (error) {
      toast.error("下载失败：" + backendErrorMessage(error));
    } finally {
      if (prepared) void prepared.release();
      setExporting(false);
    }
  };

  return <>
      {source && isDesktopRuntime() ? <>
        <button ref={downloadTrigger} type="button"
          aria-label={exporting ? "下载中" : "下载视频或导出 GIF"}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          data-tooltip={menuOpen ? undefined : "下载视频 / 导出 GIF"}
          disabled={exporting}
          onClick={() => { setMenuOpen(open => !open); }}>
          <LibTVMediaIcon name={exporting ? "icon-loading" : "download"} size={16} className={exporting ? "spin-icon" : ""} />
        </button>
        <MediaExportMenuLayer
          open={menuOpen && !exporting}
          anchorRef={downloadTrigger}
          mediaKind="video"
          sourcePath={typeof source === "string" ? source : undefined}
          variant="canvas"
          align="end"
          preferAbove={false}
          followAnchor
          onSelect={selection => {
            setMenuOpen(false);
            void download(selection);
          }}
          onClose={() => setMenuOpen(false)}
        />
      </> : null}
      {onPreview ? <button type="button" aria-label="全屏预览" data-tooltip="全屏预览" onClick={onPreview}>
        <LibTVMediaIcon name="broad-picture" size={16} />
      </button> : null}
  </>;
}
