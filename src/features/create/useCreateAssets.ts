/*
 * 生成页资产库的数据层。
 *
 * 这里接的是**本项目自己的素材库**，不是被逆向方的资产服务：
 *   - local  → localBase64AssetClient（用户导入本机 Base64 素材库的素材）
 *   - cloud  → assetLibraryClient（已接入供应商的云端素材库）
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  assetLibraryClient,
  isDesktopRuntime,
  localBase64AssetClient,
  workspaceUiClient,
  type AssetGroupRecord,
} from "../../lib/backend";
import {
  assetAccountProviderId,
  qualifyAssetLibraryAccount,
  resolveAssetLibraryAccount,
  useAssetLibraryAccounts,
} from "../../lib/assetLibrarySupport";
import { cloudAssetToItem, localAssetToItem, type AssetItem } from "../workspace/workspaceModel";
import type { CreateAssetCategoryId, CreateAssetSource } from "./createPageModel";

/** 单页条数：原站的资产抽屉一次铺满一屏，取 60 张够滚。 */
const PAGE_SIZE = 60;

export interface CreateAssetGroup {
  readonly id: string;
  readonly name: string;
  readonly count: number | null;
}

export interface CreateCloudAssetProvider {
  readonly id: string;
  readonly displayName: string;
}

export interface CreateAssets {
  readonly assets: readonly AssetItem[];
  readonly loading: boolean;
  readonly error: unknown;
  readonly total: number;
  readonly source: CreateAssetSource;
  readonly setSource: (source: CreateAssetSource) => void;
  readonly category: CreateAssetCategoryId;
  readonly setCategory: (category: CreateAssetCategoryId) => void;
  readonly query: string;
  readonly setQuery: (query: string) => void;
  readonly groups: readonly CreateAssetGroup[];
  readonly groupId: string | null;
  readonly setGroupId: (groupId: string | null) => void;
  readonly groupsError: unknown;
  readonly page: number;
  readonly hasMore: boolean;
  readonly setPage: (page: number) => void;
  readonly reload: () => void;
}

export interface CreateAssetProviders {
  readonly loading: boolean;
  readonly error: unknown;
  readonly cloudProvider: CreateCloudAssetProvider | null;
  readonly cloudProviders: readonly CreateCloudAssetProvider[];
  readonly setCloudProvider: (providerId: string) => void;
  readonly reload: () => void;
}

export function useCreateAssetProviders(): CreateAssetProviders {
  const [preferredId, setPreferredId] = useState<string | null>();
  const [selectedId, setCloudProvider] = useState<string>();
  const desktop = isDesktopRuntime();
  const accounts = useAssetLibraryAccounts(desktop);

  useEffect(() => {
    if (!desktop) return;
    let current = true;
    void workspaceUiClient.get().then(
      prefs => { if (current) setPreferredId(prefs.activeAssetProviderId); },
      () => { if (current) setPreferredId(null); },
    );
    return () => { current = false; };
  }, [desktop]);

  const cloudProviders = useMemo(() => (accounts.data ?? [])
    .filter(account => !account.providerPaused).map(qualifyAssetLibraryAccount), [accounts.data]);
  const accountId = selectedId ?? preferredId;
  const cloudProvider = preferredId === undefined ? null : resolveAssetLibraryAccount(cloudProviders, accountId ?? null)
    ?? resolveAssetLibraryAccount(cloudProviders, accountId ? assetAccountProviderId(accountId) : null);
  return {
    cloudProvider,
    cloudProviders,
    loading: desktop && (accounts.isPending || preferredId === undefined),
    error: accounts.error,
    setCloudProvider,
    reload: () => { void accounts.refetch(); },
  };
}

/** 分类 → 后端过滤参数；「全部」传 null（不过滤）。 */
function categoryToMediaType(category: CreateAssetCategoryId): "image" | "video" | "audio" | null {
  return category === "all" ? null : category;
}

/** 云端分组记录 → 抽屉里的分组项。 */
function toGroupOption(group: AssetGroupRecord): CreateAssetGroup {
  return { id: group.id, name: group.name, count: group.assetCount ?? null };
}

export function useCreateAssets({
  enabled, cloudProviderId, revision, initialSource = "local",
}: {
  readonly enabled: boolean;
  readonly cloudProviderId: string | null;
  readonly revision: number;
  readonly initialSource?: CreateAssetSource;
}): CreateAssets {
  const [source, setSource] = useState<CreateAssetSource>(initialSource);
  const [category, setCategory] = useState<CreateAssetCategoryId>("all");
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<{ scope: string; id: string | null } | null>(null);
  const [pagination, setPagination] = useState<{ scope: string; page: number } | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [groupsRead, setGroupsRead] = useState<{
    readonly key: string;
    readonly groups: readonly CreateAssetGroup[];
    readonly error: unknown;
  }>();
  const [read, setRead] = useState<{
    readonly key: string;
    readonly assets: readonly AssetItem[];
    readonly total: number;
    readonly error: unknown;
  }>();

  const providerId = source === "cloud" ? cloudProviderId : null;
  const scope = JSON.stringify([source, providerId]);
  const canRead = enabled && isDesktopRuntime() && (source === "local" || providerId !== null);
  const groupKey = JSON.stringify([scope, revision, reloadToken]);
  const currentGroups = canRead && groupsRead?.key === groupKey ? groupsRead : null;
  const chosenGroup = group?.scope === scope ? group : null;
  // 部分供应商省略分组时只返回默认分组，即使其它分组已有素材。
  const defaultCloudGroup = providerId
    ? currentGroups?.groups.find(item => item.count !== null && item.count > 0)?.id ?? null
    : null;
  const groupId = chosenGroup ? chosenGroup.id : defaultCloudGroup;
  const canReadAssets = canRead && (!providerId || chosenGroup !== null || currentGroups !== null);
  const name = query.trim();
  const mediaType = categoryToMediaType(category);
  const filterKey = JSON.stringify([scope, groupId, mediaType, name]);
  const page = pagination?.scope === filterKey ? pagination.page : 1;
  const readKey = JSON.stringify([filterKey, page, revision, reloadToken]);

  const reload = useCallback(() => setReloadToken(token => token + 1), []);
  const changeSource = useCallback((next: CreateAssetSource) => {
    setSource(next);
    setGroup(null);
    setPagination(null);
  }, []);
  const changeCategory = useCallback((next: CreateAssetCategoryId) => {
    setCategory(next);
    setPagination(null);
  }, []);
  const changeQuery = useCallback((next: string) => {
    setQuery(next);
    setPagination(null);
  }, []);
  const changeGroup = useCallback((id: string | null) => {
    setGroup({ scope, id });
    setPagination(null);
  }, [scope]);

  useEffect(() => {
    if (!canRead) return;
    let current = true;
    const pending = providerId
      ? assetLibraryClient.listAssetGroups(providerId).then(groups => groups.map(toGroupOption))
      : localBase64AssetClient.listGroups().then(groups =>
          groups.map(group => ({ id: group.id, name: group.name, count: group.assetCount })));
    void pending.then(
      groups => { if (current) setGroupsRead({ key: groupKey, groups, error: null }); },
      error => { if (current) setGroupsRead({ key: groupKey, groups: [], error }); },
    );
    return () => { current = false; };
  }, [canRead, groupKey, providerId]);

  useEffect(() => {
    if (!canReadAssets) return;
    let current = true;
    const load = async () => {
      try {
        const response = providerId
          ? await assetLibraryClient.list({
              providerConnectionId: providerId, pageNumber: page, pageSize: PAGE_SIZE,
              name: name || null, groupId, kind: mediaType,
            }).then(items => ({ assets: items.map(cloudAssetToItem), total: items.length }))
          : await localBase64AssetClient.listAssets({
              mediaType, name: name || null, groupId, page, pageSize: PAGE_SIZE,
            }).then(({ items, total }) => ({ assets: items.map(localAssetToItem), total }));
        if (current) setRead({ key: readKey, ...response, error: null });
      } catch (error) {
        if (current) setRead({ key: readKey, assets: [], total: 0, error });
      }
    };
    const pending = window.setTimeout(() => void load(), name ? 250 : 0);
    return () => {
      current = false;
      window.clearTimeout(pending);
    };
  }, [canReadAssets, groupId, mediaType, name, page, providerId, readKey]);

  const currentRead = canReadAssets && read?.key === readKey ? read : null;

  return {
    assets: currentRead?.assets ?? [],
    loading: canRead && currentRead === null,
    error: currentRead?.error ?? null,
    total: currentRead?.total ?? 0,
    source,
    setSource: changeSource,
    category,
    setCategory: changeCategory,
    query,
    setQuery: changeQuery,
    groups: currentGroups?.groups ?? [],
    groupId,
    setGroupId: changeGroup,
    groupsError: currentGroups?.error ?? null,
    page,
    setPage: next => setPagination({ scope: filterKey, page: next }),
    // 上游没有筛选后的总数，满页时允许继续读。
    hasMore: providerId ? currentRead?.assets.length === PAGE_SIZE : page * PAGE_SIZE < (currentRead?.total ?? 0),
    reload,
  };
}
