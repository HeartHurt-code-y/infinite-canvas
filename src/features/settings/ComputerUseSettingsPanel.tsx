import { useCallback, useEffect, useId, useState } from "react";
import { Trash2, X } from "lucide-react";
import { ErrorAlert, type ErrorAlertNotice } from "../../components/ErrorAlert";
import {
  formatRawBackendError,
  frontendLog,
  generalSettingsClient,
  getComputerUseSettings,
  isDesktopRuntime,
  type AuthorizedComputerApp,
  type ComputerUseSettings,
  type SaveGeneralSettingsPatch,
} from "../../lib/backend";
import {
  COMPUTER_USE_SELECTOR,
  writeDesktopPluginPreference,
} from "../home/DesktopHomePluginCatalog";
import { clearProjectUploadConsents, getUploadConsent, setUploadConsent } from "../../lib/uploadConsent";
import { DesktopPluginIcon } from "../home/DesktopHomePluginIcons";
import { installChromeExtension, type ChromeExtensionInstallResult } from "../workspace/chromeBridge";
import "./ComputerUseSettingsPanel.css";

function BrowserWindowIcon() {
  return (
    <span className="cu-icon-box" aria-hidden="true">
      <svg width="26" height="26" viewBox="0 0 26 26" fill="none">
        <path
          d="M19.7708 4.33333C22.0145 4.33333 23.8333 6.15219 23.8333 8.39583V17.6042C23.8333 19.8479 22.0145 21.6667 19.7708 21.6667H6.22917C3.98552 21.6667 2.16667 19.8479 2.16667 17.6042V8.39583C2.16667 6.15218 3.98551 4.33333 6.22917 4.33333H19.7708ZM3.79167 17.6042C3.79167 18.9504 4.88297 20.0417 6.22917 20.0417H19.7708C21.1171 20.0417 22.2083 18.9504 22.2083 17.6042V12.4583H3.79167V17.6042ZM6.22917 5.95833C4.88298 5.95833 3.79167 7.04964 3.79167 8.39583V10.8333H22.2083V8.39583C22.2083 7.04964 21.1171 5.95833 19.7708 5.95833H6.22917ZM6.22917 7.58333C6.6779 7.58333 7.04167 7.9471 7.04167 8.39583C7.04167 8.84457 6.6779 9.20833 6.22917 9.20833C5.78043 9.20833 5.41667 8.84457 5.41667 8.39583C5.41667 7.9471 5.78043 7.58333 6.22917 7.58333ZM8.9375 7.58333C9.38623 7.58333 9.75 7.9471 9.75 8.39583C9.75 8.84457 9.38623 9.20833 8.9375 9.20833C8.48877 9.20833 8.125 8.84457 8.125 8.39583C8.125 7.9471 8.48877 7.58333 8.9375 7.58333ZM11.6458 7.58333C12.0946 7.58333 12.4583 7.9471 12.4583 8.39583C12.4583 8.84456 12.0946 9.20833 11.6458 9.20833C11.1971 9.20833 10.8333 8.84456 10.8333 8.39583C10.8333 7.9471 11.1971 7.58333 11.6458 7.58333Z"
          fill="currentColor"
        />
      </svg>
    </span>
  );
}

function BrowserPermissionIcon() {
  return (
    <span className="cu-icon-box" aria-hidden="true">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
        <path
          d="M12.0449 13.9521C11.6366 12.7697 12.7697 11.6365 13.9521 12.0449L21.3691 14.6064C22.6754 15.058 22.7275 16.8877 21.4492 17.4131L18.5879 18.5879L17.4131 21.4492C16.8877 22.7275 15.059 22.6753 14.6074 21.3691L12.0449 13.9521ZM16.0254 20.8789L17.2012 18.0186C17.3535 17.6479 17.6479 17.3535 18.0186 17.2012L20.8789 16.0254L13.4619 13.4619L16.0254 20.8789ZM18.25 4C20.3209 4.00013 21.9998 5.67915 22 7.75V12.708L20.5 12.1895V7.75C20.4998 6.50758 19.4924 5.50013 18.25 5.5H5.75C4.50757 5.50013 3.50016 6.50758 3.5 7.75V16.25C3.50016 17.4924 4.50757 18.4999 5.75 18.5H11.5L12.0186 20H5.75C3.67915 19.9999 2.00016 18.3208 2 16.25V7.75C2.00016 5.67915 3.67915 4.00013 5.75 4H18.25ZM5.75 7C6.164 7.00013 6.49984 7.33601 6.5 7.75C6.49984 8.16399 6.164 8.49987 5.75 8.5C5.336 8.49987 5.00016 8.16399 5 7.75C5.00016 7.33601 5.336 7.00013 5.75 7ZM8.25 7C8.664 7.00013 8.99984 7.33601 9 7.75C8.99984 8.16399 8.664 8.49987 8.25 8.5C7.836 8.49987 7.50016 8.16399 7.5 7.75C7.50016 7.33601 7.836 7.00013 8.25 7ZM10.75 7C11.164 7.00013 11.4998 7.33601 11.5 7.75C11.4998 8.16399 11.164 8.49987 10.75 8.5C10.336 8.49987 10.0002 8.16399 10 7.75C10.0002 7.33601 10.336 7.00013 10.75 7Z"
          fill="currentColor"
        />
      </svg>
    </span>
  );
}

function ChromeLogoSvg({ size = 31 }: { size?: number }) {
  const uid = useId();
  const clipId = `${uid}-clip`;
  const grad0 = `${uid}-g0`;
  const grad1 = `${uid}-g1`;
  const grad2 = `${uid}-g2`;
  return (
    <svg width={size} height={size} viewBox="0 0 40.7273 40.7273" fill="none" aria-hidden="true">
      <g clipPath={`url(#${clipId})`}>
        <path
          d="M20.3633 30.5412C25.9865 30.5412 30.5451 25.9826 30.5451 20.3593C30.5451 14.7361 25.9865 10.1775 20.3633 10.1775C14.74 10.1775 10.1815 14.7361 10.1815 20.3593C10.1815 25.9826 14.74 30.5412 20.3633 30.5412Z"
          fill="white"
        />
        <path
          d="M20.3639 10.1819H37.9964C36.2096 7.08611 33.6393 4.5153 30.5439 2.72797C27.4484 0.940644 23.9369 -0.000197153 20.3625 5.22416e-05C16.7881 0.000301636 13.2767 0.941632 10.1815 2.72939C7.08633 4.51715 4.51636 7.08832 2.73005 10.1844L11.5463 25.4546L11.5542 25.4526C10.6574 23.906 10.1841 22.1504 10.1821 20.3626C10.1801 18.5748 10.6494 16.8181 11.5428 15.2695C12.4361 13.7209 13.722 12.4353 15.2706 11.5421C16.8193 10.6488 18.5761 10.1797 20.3639 10.1819Z"
          fill={`url(#${grad0})`}
        />
        <path
          d="M20.3637 28.4245C24.8154 28.4245 28.4243 24.8156 28.4243 20.3639C28.4243 15.9121 24.8154 12.3032 20.3637 12.3032C15.9119 12.3032 12.3031 15.9121 12.3031 20.3639C12.3031 24.8156 15.9119 28.4245 20.3637 28.4245Z"
          fill="#1A73E8"
        />
        <path
          d="M29.1807 25.4572L20.3644 40.7274C23.9388 40.7279 27.4504 39.7873 30.5459 38.0002C33.6415 36.2131 36.212 33.6425 37.999 30.5469C39.786 27.4512 40.7264 23.9396 40.7258 20.3652C40.7251 16.7908 39.7834 13.2796 37.9954 10.1846H20.3629L20.3608 10.1925C22.1486 10.189 23.9057 10.657 25.455 11.5491C27.0043 12.4413 28.291 13.7261 29.1854 15.2741C30.0798 16.822 30.5503 18.5784 30.5495 20.3662C30.5487 22.154 30.0766 23.91 29.1807 25.4572Z"
          fill={`url(#${grad1})`}
        />
        <path
          d="M11.5467 25.4571L2.73039 10.1868C0.942734 13.2821 0.00152153 16.7935 0.00138832 20.3679C0.00125511 23.9423 0.942206 27.4538 2.72963 30.5492C4.51705 33.6446 7.08794 36.2148 10.1838 38.0015C13.2796 39.7881 16.7913 40.7282 20.3657 40.7272L29.182 25.4569L29.1763 25.4512C28.2854 27.0011 27.0016 28.2889 25.4543 29.1845C23.907 30.0801 22.151 30.552 20.3632 30.5526C18.5754 30.5532 16.819 30.0825 15.2712 29.1879C13.7233 28.2933 12.4386 27.0065 11.5467 25.4571Z"
          fill={`url(#${grad2})`}
        />
      </g>
      <defs>
        <linearGradient id={grad0} x1="2.73005" y1="12.7274" x2="37.9964" y2="12.7274" gradientUnits="userSpaceOnUse">
          <stop stopColor="#D93025" />
          <stop offset="1" stopColor="#EA4335" />
        </linearGradient>
        <linearGradient id={grad1} x1="17.5824" y1="40.4551" x2="35.2156" y2="9.9136" gradientUnits="userSpaceOnUse">
          <stop stopColor="#FCC934" />
          <stop offset="1" stopColor="#FBBC04" />
        </linearGradient>
        <linearGradient id={grad2} x1="22.568" y1="39.4558" x2="4.93483" y2="8.91411" gradientUnits="userSpaceOnUse">
          <stop stopColor="#1E8E3E" />
          <stop offset="1" stopColor="#34A853" />
        </linearGradient>
        <clipPath id={clipId}>
          <rect width="40.7273" height="40.7273" fill="white" />
        </clipPath>
      </defs>
    </svg>
  );
}

function UploadConsentIcon() {
  return (
    <span className="cu-icon-box" aria-hidden="true">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
        <path
          d="M12 16V5m0 0L7.5 9.5M12 5l4.5 4.5M5 15v2.25A1.75 1.75 0 0 0 6.75 19h10.5A1.75 1.75 0 0 0 19 17.25V15"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

function GlobeEmptyIcon() {
  return (
    <svg className="cu-browser-sites-empty-icon" width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path
        d="M16 2.66667C23.3638 2.66667 29.3333 8.6362 29.3333 16C29.3333 23.3638 23.3638 29.3333 16 29.3333C8.6362 29.3333 2.66667 23.3638 2.66667 16C2.66667 8.6362 8.6362 2.66667 16 2.66667ZM11.3542 17C11.4647 19.887 12.0472 22.4422 12.9023 24.3034C13.8947 26.4632 15.0628 27.3333 16 27.3333C16.9372 27.3333 18.1053 26.4632 19.0977 24.3034C19.9528 22.4422 20.5353 19.887 20.6458 17H11.3542ZM4.71354 17C5.09461 21.3575 7.93951 25.0055 11.849 26.5456C11.5675 26.1047 11.3113 25.6313 11.0846 25.138C10.0914 22.9762 9.46402 20.1262 9.35287 17H4.71354ZM22.6471 17C22.536 20.1262 21.9086 22.9762 20.9154 25.138C20.6886 25.6315 20.4313 26.1045 20.1497 26.5456C24.0598 25.0057 26.9054 21.358 27.2865 17H22.6471ZM20.1497 5.45313C20.4316 5.89444 20.6885 6.36818 20.9154 6.86198C21.9086 9.02378 22.536 11.8738 22.6471 15H27.2865C26.9053 10.6419 24.06 6.99287 20.1497 5.45313ZM16 4.66667C15.0628 4.66667 13.8947 5.53676 12.9023 7.69662C12.0472 9.55784 11.4647 12.113 11.3542 15H20.6458C20.5353 12.113 19.9528 9.55784 19.0977 7.69662C18.1053 5.53676 16.9372 4.66667 16 4.66667ZM11.849 5.45313C7.93928 6.99313 5.09462 10.6423 4.71354 15H9.35287C9.46402 11.8738 10.0914 9.02378 11.0846 6.86198C11.3114 6.3684 11.5673 5.89428 11.849 5.45313Z"
        fill="white"
        fillOpacity="0.3"
      />
    </svg>
  );
}

function RedTrashIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M11.6667 4.33333H4.33333V12.1667C4.33333 12.9951 5.00491 13.6667 5.83333 13.6667H10.1667C10.9951 13.6667 11.6667 12.9951 11.6667 12.1667V4.33333ZM6.16667 10.8333V7.16667C6.16667 6.89052 6.39052 6.66667 6.66667 6.66667C6.94281 6.66667 7.16667 6.89052 7.16667 7.16667V10.8333C7.16667 11.1095 6.94281 11.3333 6.66667 11.3333C6.39052 11.3333 6.16667 11.1095 6.16667 10.8333ZM8.83333 10.8333V7.16667C8.83333 6.89052 9.05719 6.66667 9.33333 6.66667C9.60948 6.66667 9.83333 6.89052 9.83333 7.16667V10.8333C9.83333 11.1095 9.60948 11.3333 9.33333 11.3333C9.05719 11.3333 8.83333 11.1095 8.83333 10.8333ZM8 2.33333C7.34711 2.33333 6.79333 2.75105 6.58724 3.33333H9.41276C9.20668 2.75105 8.65289 2.33333 8 2.33333ZM12.6667 12.1667C12.6667 13.5474 11.5474 14.6667 10.1667 14.6667H5.83333C4.45262 14.6667 3.33333 13.5474 3.33333 12.1667V4.33333H2.5C2.22386 4.33333 2 4.10948 2 3.83333C2 3.55719 2.22386 3.33333 2.5 3.33333H5.55013C5.78177 2.19222 6.79053 1.33333 8 1.33333C9.20947 1.33333 10.2182 2.19222 10.4499 3.33333H13.5C13.7761 3.33333 14 3.55719 14 3.83333C14 4.10948 13.7761 4.33333 13.5 4.33333H12.6667V12.1667Z"
        fill="#E74C3C"
      />
    </svg>
  );
}

function ExternalLinkIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M6.74479 2.16667C7.02093 2.16667 7.24479 2.39052 7.24479 2.66667C7.24479 2.94281 7.02093 3.16667 6.74479 3.16667H4.66667C3.83824 3.16667 3.16667 3.83824 3.16667 4.66667V11.3333C3.16667 12.1618 3.83824 12.8333 4.66667 12.8333H11.3333C12.1618 12.8333 12.8333 12.1618 12.8333 11.3333V9.25521C12.8333 8.97907 13.0572 8.75521 13.3333 8.75521C13.6095 8.75521 13.8333 8.97907 13.8333 9.25521V11.3333C13.8333 12.714 12.714 13.8333 11.3333 13.8333H4.66667C3.28595 13.8333 2.16667 12.714 2.16667 11.3333V4.66667C2.16667 3.28595 3.28596 2.16667 4.66667 2.16667H6.74479ZM12.3333 2.16667C13.1618 2.16667 13.8333 2.83824 13.8333 3.66667V6.33333C13.8333 6.60948 13.6095 6.83333 13.3333 6.83333C13.0572 6.83333 12.8333 6.60948 12.8333 6.33333V3.8737L8.02018 8.68685C7.82492 8.88211 7.50841 8.88211 7.31315 8.68685C7.11789 8.49159 7.11789 8.17508 7.31315 7.97982L12.1263 3.16667H9.66667C9.39052 3.16667 9.16667 2.94281 9.16667 2.66667C9.16667 2.39052 9.39052 2.16667 9.66667 2.16667H12.3333Z"
        fill="currentColor"
      />
    </svg>
  );
}

function NoticeChevronRightIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6 4L10 8L6 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export interface ComputerUseSettingsPanelProps {
  readonly browserView?: boolean;
  readonly onBrowserViewChange?: (open: boolean) => void;
}

export function ComputerUseSettingsPanel({
  browserView: controlledBrowserView,
  onBrowserViewChange,
}: ComputerUseSettingsPanelProps = {}) {
  const desktop = isDesktopRuntime();
  const [settings, setSettings] = useState<ComputerUseSettings>(getComputerUseSettings);
  const [loading, setLoading] = useState(desktop);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [rawError, setRawError] = useState<ErrorAlertNotice | null>(null);
  const [uncontrolledBrowserView, setUncontrolledBrowserView] = useState(false);
  const [chromeConnectOpen, setChromeConnectOpen] = useState(false);
  const [chromeInstalling, setChromeInstalling] = useState(false);
  const [chromeInstallResult, setChromeInstallResult] = useState<ChromeExtensionInstallResult | null>(null);
  const [confirmRemoveApp, setConfirmRemoveApp] = useState<AuthorizedComputerApp | null>(null);
  const [confirmRemoveSite, setConfirmRemoveSite] = useState<string | null>(null);
  const [uploadAllowed, setUploadAllowed] = useState<boolean | null>(null);
  const [projectCount, setProjectCount] = useState(0);

  const browserView = controlledBrowserView ?? uncontrolledBrowserView;
  const setBrowserView = useCallback(
    (open: boolean) => {
      if (onBrowserViewChange) {
        onBrowserViewChange(open);
      } else {
        setUncontrolledBrowserView(open);
      }
    },
    [onBrowserViewChange],
  );

  const reportError = useCallback((error: unknown, label: string) => {
    frontendLog("error", `[computer-settings] ${label}：${formatRawBackendError(error)}`);
    setRawError({ label, error });
  }, []);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    setLoading(true);
    generalSettingsClient
      .get()
      .then((loaded) => {
        if (!active) return;
        setSettings({
          enabled: loaded.computerUseEnabled,
          allowLocalFiles: loaded.computerAllowLocalFiles,
          allowShellCommand: loaded.computerAllowShellCommand,
          allowOpenExternal: loaded.computerAllowOpenExternal,
          confirmBeforeRun: loaded.computerConfirmBeforeRun,
          allowAnyApp: loaded.computerAllowAnyApp,
          browserEnabled: loaded.computerBrowserEnabled,
          browserAllowAllSites: loaded.computerBrowserAllowAllSites,
          browserAllowedSites: loaded.computerBrowserAllowedSites,
          browserBlockedSites: loaded.computerBrowserBlockedSites,
          authorizedApps: loaded.computerAuthorizedApps,
        });
        writeDesktopPluginPreference(COMPUTER_USE_SELECTOR, loaded.computerUseEnabled);
      })
      .catch((error: unknown) => {
        if (active) reportError(error, "读取操作电脑设置失败");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [desktop, reportError]);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    getUploadConsent()
      .then((status) => {
        if (!active) return;
        setUploadAllowed(status.allowed);
        setProjectCount(status.projectCount);
      })
      .catch((error: unknown) => {
        if (active) reportError(error, "读取本地上传授权失败");
      });
    return () => {
      active = false;
    };
  }, [desktop, reportError]);

  const applyPatch = useCallback(
    async (key: string, patch: SaveGeneralSettingsPatch, errorLabel: string) => {
      if (!desktop || busyKey !== null) return false;
      setRawError(null);
      setBusyKey(key);
      try {
        const saved = await generalSettingsClient.save(patch);
        setSettings({
          enabled: saved.computerUseEnabled,
          allowLocalFiles: saved.computerAllowLocalFiles,
          allowShellCommand: saved.computerAllowShellCommand,
          allowOpenExternal: saved.computerAllowOpenExternal,
          confirmBeforeRun: saved.computerConfirmBeforeRun,
          allowAnyApp: saved.computerAllowAnyApp,
          browserEnabled: saved.computerBrowserEnabled,
          browserAllowAllSites: saved.computerBrowserAllowAllSites,
          browserAllowedSites: saved.computerBrowserAllowedSites,
          browserBlockedSites: saved.computerBrowserBlockedSites,
          authorizedApps: saved.computerAuthorizedApps,
        });
        if (patch.computerUseEnabled !== undefined) {
          writeDesktopPluginPreference(COMPUTER_USE_SELECTOR, saved.computerUseEnabled);
        }
        return true;
      } catch (error: unknown) {
        reportError(error, errorLabel);
        return false;
      } finally {
        setBusyKey(null);
      }
    },
    [busyKey, desktop, reportError],
  );

  const handleRemoveApp = async (app: AuthorizedComputerApp) => {
    const next = settings.authorizedApps.filter((item) => item.id !== app.id);
    const ok = await applyPatch(
      `remove:${app.id}`,
      { computerAuthorizedApps: next },
      "删除应用授权失败，请重试",
    );
    if (ok) setConfirmRemoveApp(null);
  };

  const handleRevokeSite = async (host: string) => {
    const next = settings.browserAllowedSites.filter((item) => item !== host);
    const ok = await applyPatch(
      `remove-site:${host}`,
      { computerBrowserAllowedSites: next },
      "撤销没有发出，请重试",
    );
    if (ok) setConfirmRemoveSite(null);
  };

  const toggleUploadConsent = async () => {
    if (!desktop || busyKey !== null || uploadAllowed === null) return;
    setRawError(null);
    setBusyKey("uploadConsent");
    try {
      const saved = await setUploadConsent("global", !uploadAllowed);
      setUploadAllowed(saved.allowed);
      setProjectCount(saved.projectCount);
    } catch (error: unknown) {
      reportError(error, "更新本地上传授权失败，请重试");
    } finally {
      setBusyKey(null);
    }
  };

  const clearProjectConsents = async () => {
    if (!desktop || busyKey !== null) return;
    setRawError(null);
    setBusyKey("uploadConsentProjects");
    try {
      const saved = await clearProjectUploadConsents();
      setUploadAllowed(saved.allowed);
      setProjectCount(saved.projectCount);
    } catch (error: unknown) {
      reportError(error, "清除项目上传授权失败，请重试");
    } finally {
      setBusyKey(null);
    }
  };

  const handleInstallChromeBridge = async () => {
    if (!desktop || chromeInstalling) return;
    setRawError(null);
    setChromeInstalling(true);
    try {
      const result = await installChromeExtension();
      setChromeInstallResult(result);
    } catch (error: unknown) {
      reportError(error, "安装 Chrome 本地桥接失败，请重试");
    } finally {
      setChromeInstalling(false);
    }
  };

  const controlsDisabled = !desktop || loading || busyKey !== null;

  if (browserView) {
    const browserDisabled = !settings.browserEnabled;
    const actionDisabled = controlsDisabled || browserDisabled;
    const allowedSites = settings.browserAllowedSites;

    return (
      <div className="settings-dialog__body settings-dialog__body--generic">
        <section className="cu-browser-panel" aria-label="浏览器连接">
          {rawError ? (
            <ErrorAlert
              error={rawError.error}
              label={rawError.label}
              hint="请检查应用状态后重试。"
            />
          ) : null}

          {browserDisabled ? (
            <div className="cu-notice-card">
              <span className="cu-text">
                <span className="cu-name">Chrome 未启用</span>
                <span className="cu-description">
                  Agent 暂时不能使用你的 Chrome；Chrome 连接照常保留。
                </span>
              </span>
              <button
                type="button"
                className="cu-notice-btn"
                onClick={() => {
                  setRawError(null);
                  setBrowserView(false);
                }}
              >
                返回「操作电脑」开启
                <NoticeChevronRightIcon />
              </button>
            </div>
          ) : null}

          <section aria-label="网页访问权限">
            <div className="cu-group-title">
              <span className="cu-group-title__left">网页访问权限</span>
            </div>
            <div className="cu-group">
              <div className="cu-row">
                <BrowserPermissionIcon />
                <span className="cu-text">
                  <span className="cu-name">允许所有网站访问</span>
                  <span className="cu-description">
                    开启后，Agent 可访问任意网站，不再逐个网站确认
                  </span>
                </span>
                <span className="cu-row-actions">
                  <button
                    type="button"
                    role="switch"
                    className="settings-preview-switch"
                    aria-label="允许所有网站访问"
                    aria-checked={settings.browserAllowAllSites}
                    data-checked={settings.browserAllowAllSites}
                    disabled={controlsDisabled}
                    onClick={() => {
                      void applyPatch(
                        "computerBrowserAllowAllSites",
                        { computerBrowserAllowAllSites: !settings.browserAllowAllSites },
                        "设置没有保存，请重试",
                      );
                    }}
                  />
                </span>
              </div>
            </div>
          </section>

          <div
            className="cu-browser-dependents"
            aria-disabled={browserDisabled}
            data-disabled={browserDisabled ? "true" : undefined}
          >
            <div className="cu-group-title">
              <span className="cu-group-title__left">外部浏览器</span>
            </div>
            <div className="cu-group">
              <div className="cu-browser-row">
                <span className="cu-browser-icon" aria-hidden="true">
                  <ChromeLogoSvg size={31} />
                </span>
                <span className="cu-text">
                  <span className="cu-name">Google Chrome</span>
                  <span className="cu-description" role="status">
                    连接无限画布扩展后，Agent 可以在你的 Chrome 中打开和操作网页
                  </span>
                </span>
                <span className="cu-browser-actions">
                  <button
                    type="button"
                    className="cu-browser-connect"
                    disabled={actionDisabled}
                    onClick={() => setChromeConnectOpen(true)}
                  >
                    连接
                  </button>
                </span>
              </div>
            </div>
          </div>

          <section aria-label="Agent 已获准访问的网站">
            <div className="cu-group-title">
              <span className="cu-group-title__left">
                已获准访问的网站
                {allowedSites.length > 0 ? (
                  <span className="cu-group-title__count">{allowedSites.length}</span>
                ) : null}
              </span>
            </div>

            {allowedSites.length === 0 ? (
              <div className="cu-browser-sites-empty">
                <GlobeEmptyIcon />
                <span>尚未授权任何网站</span>
              </div>
            ) : (
              <div className="cu-group">
                {allowedSites.map((host) => (
                  <div className="cu-browser-site" key={host}>
                    <span className="cu-browser-site-host">{host}</span>
                    <button
                      type="button"
                      className="cu-browser-site-delete"
                      aria-label={`撤销对 ${host} 的授权`}
                      disabled={controlsDisabled}
                      onClick={() => {
                        setRawError(null);
                        setConfirmRemoveSite(host);
                      }}
                    >
                      <RedTrashIcon />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </section>

        {chromeConnectOpen && !browserDisabled ? (
          <div
            className="cu-confirm-backdrop"
            role="presentation"
            onClick={() => setChromeConnectOpen(false)}
          >
            <div
              className="cu-chrome-connect"
              role="dialog"
              aria-modal="true"
              aria-labelledby="cu-chrome-connect-title"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="cu-chrome-connect-header">
                <button
                  type="button"
                  className="cu-chrome-connect-close"
                  aria-label="关闭 Chrome 连接向导"
                  onClick={() => setChromeConnectOpen(false)}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              <div className="cu-chrome-connect-body">
                <div className="cu-chrome-connect-content">
                  <span className="cu-chrome-connect-logo" aria-hidden="true">
                    <ChromeLogoSvg size={41} />
                  </span>
                  <div className="cu-chrome-connect-heading">
                    <h2 id="cu-chrome-connect-title">连接 Google Chrome</h2>
                    <p>
                      连接无限画布扩展后，Agent 可以在你的 Chrome 中打开，
                      <br />
                      并操作你引用的标签页。
                    </p>
                  </div>
                  <div className="cu-chrome-connect-steps">
                    <div className="cu-chrome-connect-step">
                      <span className="cu-chrome-connect-mark">1</span>
                      <span className="cu-chrome-connect-step-text">
                        <span className="cu-chrome-connect-step-title">安装本地桥接扩展</span>
                        <span className="cu-chrome-connect-step-description">
                          写入扩展文件并注册 Native Messaging 宿主
                        </span>
                      </span>
                      <button
                        type="button"
                        className="cu-chrome-store cu-chrome-store-primary"
                        disabled={!desktop || chromeInstalling}
                        onClick={() => {
                          void handleInstallChromeBridge();
                        }}
                      >
                        {chromeInstalling ? "安装中…" : "安装本地桥接"}
                        <ExternalLinkIcon />
                      </button>
                    </div>
                    <span className="cu-chrome-connect-divider" />
                    <div className="cu-chrome-connect-step cu-chrome-connect-step-dimmed">
                      <span className="cu-chrome-connect-mark">2</span>
                      <span className="cu-chrome-connect-step-text">
                        <span className="cu-chrome-connect-step-title">加载已解压的扩展</span>
                        <span className="cu-chrome-connect-step-description">
                          打开 chrome://extensions 开启开发者模式，加载上方扩展目录
                        </span>
                      </span>
                    </div>
                    {chromeInstallResult ? (
                      <div className="cu-chrome-connect-step cu-chrome-connect-step-dimmed">
                        <span className="cu-chrome-connect-mark">✓</span>
                        <span
                          className="cu-chrome-connect-step-text"
                          style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}
                        >
                          <span className="cu-chrome-connect-step-title">扩展目录</span>
                          <span className="cu-chrome-connect-step-description">
                            {chromeInstallResult.extensionPath}
                          </span>
                          <span className="cu-chrome-connect-step-description">
                            {chromeInstallResult.instructions}
                          </span>
                        </span>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {confirmRemoveSite !== null ? (
          <div
            className="cu-confirm-backdrop"
            role="presentation"
            onClick={() => {
              if (busyKey === null) setConfirmRemoveSite(null);
            }}
          >
            <div
              className="cu-confirm-dialog"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="cu-confirm-site-title"
              onClick={(event) => event.stopPropagation()}
            >
              <h3 id="cu-confirm-site-title">删除已授权的网站</h3>
              <p>确定删除 {confirmRemoveSite}？删除后 Agent 再访问它时会重新询问你。</p>
              <div className="cu-confirm-actions">
                <button
                  type="button"
                  className="settings-preview-button"
                  disabled={busyKey !== null}
                  onClick={() => setConfirmRemoveSite(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="cu-confirm-danger"
                  disabled={busyKey !== null}
                  onClick={() => {
                    void handleRevokeSite(confirmRemoveSite);
                  }}
                >
                  {busyKey !== null ? "删除中…" : "删除"}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="settings-dialog__body settings-dialog__body--generic">
      <div className="cu-panel">
        {rawError ? (
          <ErrorAlert
            error={rawError.error}
            label={rawError.label}
            hint="请确认桌面应用正在运行后重试。"
          />
        ) : null}

        <section className="cu-section" aria-label="控制">
          <div className="cu-group-title">
            <span className="cu-group-title__left">控制</span>
          </div>
          <div className="cu-group">
            <div className="cu-row">
              <DesktopPluginIcon brandIcon="PluginComputerUse" size={44} />
              <span className="cu-text">
                <span className="cu-name">任意应用</span>
                <span className="cu-description">
                  开启后所有对话都可操作任意应用，不再逐个应用确认
                </span>
              </span>
              <span className="cu-row-actions">
                <button
                  type="button"
                  role="switch"
                  className="settings-preview-switch"
                  aria-label="允许所有对话操作任意应用"
                  aria-checked={settings.allowAnyApp}
                  data-checked={settings.allowAnyApp}
                  disabled={controlsDisabled}
                  onClick={() => {
                    const nextAllowed = !settings.allowAnyApp;
                    void applyPatch(
                      "computerAllowAnyApp",
                      {
                        computerAllowAnyApp: nextAllowed,
                        ...(nextAllowed ? { computerUseEnabled: true } : {}),
                      },
                      "更新「任意应用」授权失败，请重试",
                    );
                  }}
                />
              </span>
            </div>

            <div className="cu-row">
              <BrowserWindowIcon />
              <span className="cu-text">
                <span className="cu-name">浏览器</span>
                <span className="cu-description">管理 Agent 使用浏览器的权限与网站配置</span>
              </span>
              <span className="cu-row-actions">
                <button
                  type="button"
                  className="cu-manage-btn"
                  disabled={!desktop}
                  onClick={() => {
                    setRawError(null);
                    setBrowserView(true);
                  }}
                >
                  管理
                </button>
                <button
                  type="button"
                  role="switch"
                  className="settings-preview-switch"
                  aria-label="允许 Agent 使用你的 Chrome"
                  aria-checked={settings.browserEnabled}
                  data-checked={settings.browserEnabled}
                  disabled={controlsDisabled}
                  onClick={() => {
                    void applyPatch(
                      "computerBrowserEnabled",
                      { computerBrowserEnabled: !settings.browserEnabled },
                      "浏览器开关没有保存，请重试",
                    );
                  }}
                />
              </span>
            </div>

            <div className="cu-row">
              <UploadConsentIcon />
              <span className="cu-text">
                <span className="cu-name">自动允许上传本地文件</span>
                <span className="cu-description">关闭后，发送含本地文件的创作前会先询问你</span>
              </span>
              <span className="cu-row-actions">
                {projectCount > 0 ? (
                  <button
                    type="button"
                    className="cu-manage-btn"
                    disabled={controlsDisabled}
                    onClick={() => {
                      void clearProjectConsents();
                    }}
                  >
                    清除项目授权 ({projectCount})
                  </button>
                ) : null}
                <button
                  type="button"
                  role="switch"
                  className="settings-preview-switch"
                  aria-label="自动允许上传本地文件"
                  aria-checked={uploadAllowed === true}
                  data-checked={uploadAllowed === true}
                  disabled={controlsDisabled || uploadAllowed === null}
                  onClick={() => {
                    void toggleUploadConsent();
                  }}
                />
              </span>
            </div>
          </div>
        </section>

        <section className="cu-section" aria-label="已授权的应用">
          <div className="cu-group-title">
            <span className="cu-group-title__left">
              已授权的应用
              <span className="cu-group-title__count">{settings.authorizedApps.length}</span>
            </span>
            {settings.allowAnyApp ? (
              <span className="cu-group-title__meta">「任意应用」开启时不逐个检查</span>
            ) : null}
          </div>

          {settings.authorizedApps.length === 0 ? (
            <p className="cu-empty">暂无单独授权的应用</p>
          ) : (
            <div className="cu-group">
              {settings.authorizedApps.map((app) => (
                <div className="cu-row" key={app.id}>
                  <span className="cu-app-icon" aria-hidden="true">
                    {app.name.slice(0, 2).toUpperCase()}
                  </span>
                  <span className="cu-text">
                    <span className="cu-name" title={app.target}>
                      {app.name}
                    </span>
                    {app.target && app.target !== app.name ? (
                      <span className="cu-description">{app.target}</span>
                    ) : null}
                  </span>
                  <button
                    type="button"
                    className="cu-delete-btn"
                    aria-label={`删除 ${app.name} 授权`}
                    disabled={controlsDisabled}
                    onClick={() => {
                      setRawError(null);
                      setConfirmRemoveApp(app);
                    }}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {!desktop ? (
          <p className="settings-preview-note">浏览器预览暂不支持修改操作电脑权限，请在桌面应用中操作。</p>
        ) : null}
      </div>

      {confirmRemoveApp ? (
        <div
          className="cu-confirm-backdrop"
          role="presentation"
          onClick={() => {
            if (busyKey === null) setConfirmRemoveApp(null);
          }}
        >
          <div
            className="cu-confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="cu-confirm-title"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 id="cu-confirm-title">删除应用授权</h3>
            <p>确定删除 {confirmRemoveApp.name} 的应用授权？</p>
            <p className="cu-confirm-muted">
              删除后，该应用不再拥有对所有对话生效的单独授权。已有的本次对话授权不受影响。
            </p>
            {settings.allowAnyApp ? (
              <p className="cu-confirm-muted">
                “任意应用”当前已开启，删除后 Agent 仍可操作此应用。关闭“任意应用”后，才会恢复逐应用授权检查。
              </p>
            ) : null}
            <div className="cu-confirm-actions">
              <button
                type="button"
                className="settings-preview-button"
                disabled={busyKey !== null}
                onClick={() => setConfirmRemoveApp(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="cu-confirm-danger"
                disabled={busyKey !== null}
                onClick={() => {
                  void handleRemoveApp(confirmRemoveApp);
                }}
              >
                {busyKey !== null ? "删除中…" : "删除"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
