import { QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Toaster } from "sonner";
import "./App.css";
import { createQueryClient } from "./lib/queryClient";
import { WorkspaceErrorBoundary } from "./components/WorkspaceErrorBoundary";
import { UploadConsentHost } from "./components/UploadConsentHost";
import { TooltipLayer } from "./components/TooltipLayer";
import { CanvasLicenseGate } from "./features/license/CanvasLicenseGate";

export type {
  AssetEdgeData,
  AssetNodeData,
  GenNodeData,
  OutputNodeData,
  ResultNodeData,
  ScreenplayNodeData,
  VideoClipNodeData,
} from "./features/workspace/workspaceModel";

function App({ children }: { children: ReactNode }) {
  const [queryClient] = useState(createQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      {/*
       * 说明气泡挂在根部：它用事件委托接管全应用的 [data-tooltip]，
       * 渲染到 body 上，因此不受画布缩放层与祖先 overflow 的影响。
       *
       * 放在错误边界**里面**：它自己若出问题（渲染期异常），由边界兜住并给出
       * 可读的报错页；挂在边界外则整个应用白屏，连报错都看不到。
       */}
      <WorkspaceErrorBoundary>
        <CanvasLicenseGate>{children}</CanvasLicenseGate>
        <UploadConsentHost />
        <TooltipLayer />
      </WorkspaceErrorBoundary>
      <Toaster
        className="app-toaster"
        closeButton
        position="bottom-right"
        richColors
        theme="dark"
        visibleToasts={4}
        duration={4000}
        toastOptions={{ closeButtonAriaLabel: "关闭通知", duration: 4000 }}
      />
    </QueryClientProvider>
  );
}

export default App;
