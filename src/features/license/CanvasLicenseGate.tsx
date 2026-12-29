import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { getIdentifier } from "@tauri-apps/api/app";
import { backendErrorMessage } from "../../lib/backend";
import {
  canvasLicenseClient,
  PARTNER_APP_IDENTIFIER,
  PartnerBuildContext,
  type CanvasLicenseStatus,
} from "../../lib/canvasLicense";
import { isDesktopRuntime } from "../../lib/ipc";
import { ReadOnlyCanvasLibrary } from "./ReadOnlyCanvasLibrary";
import "./CanvasLicense.css";

const licenseMessages: Record<Exclude<CanvasLicenseStatus["mode"], "checking" | "active" | "unrestricted">, string> = {
  activationRequired: "输入合作方提供的激活码，开通画布创作。",
  disabled: "创作权限已停用。恢复授权后可重新校验。",
  invalid: "原激活码已失效。请向合作方获取新激活码。",
  expired: "离线许可已过期。请联网重新校验。",
};

function PartnerLicenseGate({ children }: { children: ReactNode }) {
  const [code, setCode] = useState("");
  const status = useQuery({
    queryKey: ["canvas-license-status"],
    queryFn: canvasLicenseClient.status,
    refetchInterval: (query) => query.state.data?.mode === "checking" ? 1000 : false,
    retry: false,
  });
  const { refetch } = status;
  const refresh = useMutation({
    mutationFn: canvasLicenseClient.refresh,
    onSettled: () => refetch(),
  });
  const activate = useMutation({
    gcTime: 0,
    mutationFn: canvasLicenseClient.activate,
    onSuccess: () => setCode(""),
    onSettled: () => refetch(),
  });
  const expiry = status.data?.expiresAt;

  useEffect(() => canvasLicenseClient.subscribe(() => void refetch()), [refetch]);
  useEffect(() => {
    const reconnect = () => {
      void canvasLicenseClient.refresh().then(() => refetch(), () => refetch());
    };
    window.addEventListener("online", reconnect);
    return () => window.removeEventListener("online", reconnect);
  }, [refetch]);
  useEffect(() => {
    if (expiry == null) return;
    const timer = window.setTimeout(() => void refetch(), Math.max(0, expiry * 1000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiry, refetch]);

  if (status.data?.mode === "active") {
    return <PartnerBuildContext.Provider value={true}>{children}</PartnerBuildContext.Provider>;
  }

  const mode = status.data?.mode;
  const loading = !status.isError && (mode == null || mode === "checking");
  const message = status.isError
    ? "暂时无法读取画布授权。"
    : mode && mode !== "checking" && mode !== "unrestricted"
      ? licenseMessages[mode]
      : "正在校验画布授权…";
  const busy = refresh.isPending || activate.isPending;
  const error = activate.error ?? refresh.error;
  return (
    <main className="canvas-license-shell">
      <header className="canvas-license-header">
        <div>
          <h1>无限画布合作版</h1>
          <p role="status">{message}</p>
        </div>
        {loading ? null : (
          <form
            className="canvas-license-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (code.trim() && !busy) activate.mutate(code);
            }}
          >
            <label>
              激活码
              <input
                value={code}
                onChange={(event) => setCode(event.target.value)}
                type="password"
                autoComplete="off"
                spellCheck={false}
                maxLength={64}
                placeholder="粘贴激活码"
              />
            </label>
            <button className="canvas-license-primary" disabled={!code.trim() || busy}>
              {activate.isPending ? "正在激活…" : "激活"}
            </button>
            {mode !== "activationRequired" ? (
              <button type="button" disabled={busy} onClick={() => refresh.mutate()}>
                {refresh.isPending ? "正在校验…" : "重新校验"}
              </button>
            ) : null}
          </form>
        )}
        {error ? <p className="canvas-license-error" role="alert">{backendErrorMessage(error) || "画布授权校验失败。"}</p> : null}
      </header>
      <ReadOnlyCanvasLibrary />
    </main>
  );
}

export function CanvasLicenseGate({ children }: { children: ReactNode }) {
  const desktop = isDesktopRuntime();
  const edition = useQuery({
    queryKey: ["desktop-app-identifier"],
    queryFn: getIdentifier,
    enabled: desktop,
    staleTime: Infinity,
    retry: false,
  });
  if (!desktop || (edition.isSuccess && edition.data !== PARTNER_APP_IDENTIFIER)) {
    return children;
  }
  if (edition.isSuccess) return <PartnerLicenseGate>{children}</PartnerLicenseGate>;
  return (
    <main className="canvas-license-shell">
      <header className="canvas-license-header">
        <p role="status">{edition.isError ? "无法读取桌面应用信息。" : "正在启动无限画布…"}</p>
        {edition.isError ? <button onClick={() => void edition.refetch()}>重试</button> : null}
      </header>
    </main>
  );
}
