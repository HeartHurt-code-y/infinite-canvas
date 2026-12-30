//! 云端素材库的供应商支持判定。
//!
//! 供应商连接并不都实现云端素材库：Seedance 2.5 RD 网关只开放
//! `/v1/models`、`/v1/video/generations*` 与免费的上传中转 `/v1/assets/uploads`，
//! 没有素材库浏览接口（实测见 `docs/integrations/rd-video-api.md`）。这类连接只
//! 参与模型生成；一旦被当成素材库来源，面板只会把上游 404 原样展示成
//! 「云端素材库不可用」。所以在进入素材库的任何供应商选项之前，先按上游主机
//! 把它们过滤掉。

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  isDesktopRuntime, listAssetLibraryAccounts, subscribeProviderCatalogChanged,
  type AssetLibraryAccount, type ProviderConnection,
} from "./backend";
import { adapterSupportsAssetLibrary } from "./providerAdapters";

const ASSET_LIBRARY_ACCOUNTS_KEY = ["asset-library-accounts"] as const;
const ASSET_ACCOUNT_PREFIX = "asset-account:";

export function dedicatedAssetLibraryAccountId(providerId: string): string {
  return `${ASSET_ACCOUNT_PREFIX}library:${providerId}`;
}

export function assetAccountProviderId(id: string): string {
  if (!id.startsWith(ASSET_ACCOUNT_PREFIX)) return id;
  const boundary = id.indexOf(":", ASSET_ACCOUNT_PREFIX.length);
  return boundary < 0 ? id : id.slice(boundary + 1);
}

export function useAssetLibraryAccounts(active: boolean) {
  const queryClient = useQueryClient();
  const enabled = active && isDesktopRuntime();
  useEffect(() => {
    if (!enabled) return;
    return subscribeProviderCatalogChanged(() => {
      void queryClient.invalidateQueries({ queryKey: ASSET_LIBRARY_ACCOUNTS_KEY });
    });
  }, [enabled, queryClient]);
  return useQuery({
    queryKey: ASSET_LIBRARY_ACCOUNTS_KEY,
    queryFn: listAssetLibraryAccounts,
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}

export function qualifyAssetLibraryAccount(account: AssetLibraryAccount) {
  return { ...account, displayName: `${account.providerDisplayName} · ${account.label}` };
}

export function resolveAssetLibraryAccount<Account extends AssetLibraryAccount>(
  accounts: readonly Account[], rememberedId: string | null,
): Account | null {
  if (rememberedId?.startsWith(ASSET_ACCOUNT_PREFIX)) {
    return accounts.find(account => account.id === rememberedId) ?? null;
  }
  return accounts.find(account => account.providerConnectionId === rememberedId)
    ?? accounts.reduce<Account | null>((latest, account) =>
      latest == null || account.providerUpdatedAt > latest.providerUpdatedAt ? account : latest, null);
}

/**
 * 没有云端素材库的上游主机（小写、不含端口）。判定按主机而不是连接 ID：
 * 用户照着同一个地址新建的连接同样没有素材库，而改名后的连接仍应被排除。
 */
const HOSTS_WITHOUT_ASSET_LIBRARY: readonly string[] = ["101.34.211.152", "maas.aliyuncs.com", "x6.ai"];

/** 取 Base URL 的主机名；地址无法解析时退回原始字符串（用户可能只填了主机）。 */
function hostOf(baseUrl: string): string {
  const trimmed = baseUrl.trim().toLocaleLowerCase();
  try {
    return new URL(trimmed).hostname;
  } catch {
    return trimmed;
  }
}

function hostHasAssetLibrary(host: string): boolean {
  if (!host) return true;
  return !HOSTS_WITHOUT_ASSET_LIBRARY.some(
    (unsupported) => host === unsupported || host.endsWith(`.${unsupported}`),
  );
}

/** 该供应商连接是否提供云端素材库；false = 不应出现在素材库的供应商选项里。 */
export function providerSupportsAssetLibrary(provider: ProviderConnection): boolean {
  if (!adapterSupportsAssetLibrary(provider.adapterId)) return false;
  return hostHasAssetLibrary(hostOf(provider.baseUrl));
}

/** 过滤出可作为素材库来源的供应商连接，保持传入顺序。 */
export function assetLibraryProviders(
  providers: readonly ProviderConnection[],
): ProviderConnection[] {
  return providers.filter(providerSupportsAssetLibrary);
}

/**
 * 只有已经落在云端的分组才能删除。魔芋上游约定 `id = -2` 会删掉该令牌下全部历史分组，
 * 创建中的临时负数 ID 也不得发往删除接口。
 */
export function isDeletableCloudAssetGroupId(id: string | null | undefined): boolean {
  const trimmed = id?.trim() ?? "";
  if (!trimmed) return false;
  if (/^-?\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(parsed) && parsed > 0;
  }
  return !trimmed.startsWith("-");
}
