import { Cpu, HardDrive, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { backendErrorMessage, isDesktopRuntime } from "../../lib/backend";
import { toast } from "../../lib/toast";
import {
  readConfiguredComfyUiBaseUrl,
  writeComfyUiBaseUrl,
} from "../home/DesktopHomePluginCatalog";
import { detectDesktopPlugins, requestComfyUi } from "../workspace/desktopAgentEngine";

interface ComfyProbeSummary {
  readonly connected: boolean;
  readonly endpoint: string;
  readonly gpuName: string | null;
  readonly vramTotalGb: number | null;
  readonly checkpoints: readonly string[];
  readonly diffusionModels: readonly string[];
  readonly error: string | null;
}

function extractStringListFromObjectInfo(payload: unknown, nodeClass: string, inputKey: string): string[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as Record<string, unknown>;
  const node = (root[nodeClass] ?? root) as Record<string, unknown> | undefined;
  const input = node?.["input"] as Record<string, unknown> | undefined;
  const required = input?.["required"] as Record<string, unknown> | undefined;
  const spec = required?.[inputKey];
  if (Array.isArray(spec) && Array.isArray(spec[0])) {
    return spec[0].filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  }
  return [];
}

function parseSystemStats(payload: unknown): { gpuName: string | null; vramTotalGb: number | null } {
  if (!payload || typeof payload !== "object") return { gpuName: null, vramTotalGb: null };
  const record = payload as Record<string, unknown>;
  const stats = (record["system_stats"] ?? record["systemStats"] ?? record) as Record<string, unknown>;
  const devices = stats["devices"];
  if (Array.isArray(devices) && devices.length > 0 && devices[0] && typeof devices[0] === "object") {
    const dev = devices[0] as Record<string, unknown>;
    const name = typeof dev["name"] === "string" ? dev["name"] : null;
    const vramTotal = typeof dev["vram_total"] === "number" ? dev["vram_total"] : null;
    return {
      gpuName: name,
      vramTotalGb: vramTotal ? Math.round((vramTotal / (1024 ** 3)) * 10) / 10 : null,
    };
  }
  return { gpuName: null, vramTotalGb: null };
}

export function LocalComfyUiPanel() {
  const desktop = isDesktopRuntime();
  const [urlDraft, setUrlDraft] = useState(() => readConfiguredComfyUiBaseUrl() ?? "");
  const [probing, setProbing] = useState(false);
  const [summary, setSummary] = useState<ComfyProbeSummary | null>(null);

  const probe = useCallback(
    async (explicitUrl?: string) => {
      if (!desktop) return;
      setProbing(true);
      try {
        const target = (explicitUrl !== undefined ? explicitUrl : urlDraft).trim();
        const plugins = await detectDesktopPlugins(target);
        const comfy = plugins.find((item) => item.selector === "comfyui@public");
        const resolvedUrl = target || comfy?.executablePath || "http://127.0.0.1:8188";
        if (!comfy?.available && !target) {
          setSummary({
            connected: false,
            endpoint: resolvedUrl,
            gpuName: null,
            vramTotalGb: null,
            checkpoints: [],
            diffusionModels: [],
            error: "未检测到运行中的本机 ComfyUI（默认端口 8188 / 8000 / 8189）",
          });
          return;
        }
        const [statsRes, ckptRes, unetRes] = await Promise.allSettled([
          requestComfyUi({ action: "status" }, resolvedUrl),
          requestComfyUi({ action: "objectInfo", nodeClass: "CheckpointLoaderSimple" }, resolvedUrl),
          requestComfyUi({ action: "objectInfo", nodeClass: "UNETLoader" }, resolvedUrl),
        ]);
        if (statsRes.status === "rejected") {
          setSummary({
            connected: false,
            endpoint: resolvedUrl,
            gpuName: null,
            vramTotalGb: null,
            checkpoints: [],
            diffusionModels: [],
            error: backendErrorMessage(statsRes.reason),
          });
          return;
        }
        const { gpuName, vramTotalGb } = parseSystemStats(statsRes.value);
        const checkpoints =
          ckptRes.status === "fulfilled"
            ? extractStringListFromObjectInfo(ckptRes.value, "CheckpointLoaderSimple", "ckpt_name")
            : [];
        const diffusionModels =
          unetRes.status === "fulfilled"
            ? extractStringListFromObjectInfo(unetRes.value, "UNETLoader", "unet_name")
            : [];
        setSummary({
          connected: true,
          endpoint: resolvedUrl,
          gpuName,
          vramTotalGb,
          checkpoints,
          diffusionModels,
          error: null,
        });
      } catch (failure) {
        setSummary({
          connected: false,
          endpoint: urlDraft.trim() || "http://127.0.0.1:8188",
          gpuName: null,
          vramTotalGb: null,
          checkpoints: [],
          diffusionModels: [],
          error: backendErrorMessage(failure),
        });
      } finally {
        setProbing(false);
      }
    },
    [desktop, urlDraft],
  );

  useEffect(() => {
    if (desktop) void probe();
  }, [desktop]);

  const handleSaveEndpoint = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = urlDraft.trim();
    if (trimmed) {
      try {
        const saved = writeComfyUiBaseUrl(trimmed);
        setUrlDraft(saved);
        toast.success(`已保存 ComfyUI 地址：${saved}`);
        void probe(saved);
      } catch (failure) {
        toast.error(backendErrorMessage(failure));
      }
    } else {
      writeComfyUiBaseUrl("");
      toast.success("已恢复自动探测本机 ComfyUI 端口");
      void probe("");
    }
  };

  if (!desktop) return null;

  const totalModels = (summary?.checkpoints.length ?? 0) + (summary?.diffusionModels.length ?? 0);

  return (
    <section className="settings-section" aria-label="本机 ComfyUI 模型环境">
      <div className="settings-section__head" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15, fontWeight: 500 }}>本机生成模型（ComfyUI）</h3>
          <p style={{ margin: "4px 0 0", fontSize: 12, opacity: 0.7 }}>
            对接本机运行的 ComfyUI 服务与本地模型权重目录，支持免云端额度本地出图/出视频。
          </p>
        </div>
        <button
          type="button"
          className="settings-preview-button"
          disabled={probing}
          onClick={() => void probe()}
        >
          <RefreshCw size={13} className={probing ? "is-spinning" : ""} aria-hidden="true" />
          {probing ? "检测中…" : "重新检测"}
        </button>
      </div>

      <form
        noValidate
        onSubmit={handleSaveEndpoint}
        style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12 }}
      >
        <input
          type="text"
          className="settings-preview-input"
          style={{ flex: 1 }}
          placeholder="留空自动探测，或填写例如 http://127.0.0.1:8188"
          aria-label="ComfyUI 服务地址"
          value={urlDraft}
          disabled={probing}
          onChange={(event) => setUrlDraft(event.target.value)}
        />
        <button type="submit" className="settings-preview-button" disabled={probing}>
          保存并探测
        </button>
      </form>

      {summary ? (
        <div
          className="general-cache-panel"
          style={{ marginTop: 12, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 13 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Cpu size={14} aria-hidden="true" />
              <strong>{summary.connected ? "ComfyUI 已连接" : "ComfyUI 未连接"}</strong>
            </span>
            <code style={{ fontSize: 12, opacity: 0.75 }}>{summary.endpoint}</code>
          </div>
          {summary.gpuName ? (
            <div style={{ fontSize: 12, opacity: 0.8 }}>
              显卡：{summary.gpuName}
              {summary.vramTotalGb !== null ? ` · 显存 ${summary.vramTotalGb} GB` : ""}
            </div>
          ) : null}
          {summary.connected ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, opacity: 0.85 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <HardDrive size={13} aria-hidden="true" />
                已读取本机模型：共 {totalModels} 个（Checkpoint {summary.checkpoints.length} · Diffusion/UNET{" "}
                {summary.diffusionModels.length}）
              </span>
              {totalModels > 0 ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
                  {[...summary.diffusionModels, ...summary.checkpoints].slice(0, 8).map((name) => (
                    <code
                      key={name}
                      style={{
                        padding: "2px 6px",
                        borderRadius: 6,
                        background: "rgb(255 255 255 / 8%)",
                        fontSize: 11,
                      }}
                    >
                      {name}
                    </code>
                  ))}
                  {totalModels > 8 ? (
                    <span style={{ fontSize: 11, opacity: 0.65 }}>等共 {totalModels} 个模型</span>
                  ) : null}
                </div>
              ) : (
                <span style={{ opacity: 0.65 }}>
                  未在默认 Checkpoint / Diffusion 目录发现权重文件，请在 ComfyUI 的 models 目录放入模型后重新检测。
                </span>
              )}
            </div>
          ) : summary.error ? (
            <p style={{ margin: 0, fontSize: 12, opacity: 0.72 }}>{summary.error}</p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
