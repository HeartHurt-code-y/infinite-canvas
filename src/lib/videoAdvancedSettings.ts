import type { CanvasVideoMode } from "./canvasVideoMode";
import type { ProviderCatalogEntry, ProviderConnection } from "./backend";
import { providerSupportsAssetLibrary } from "./assetLibrarySupport";
import { isSeedance20VideoModel, isSeedance25VideoModel, isRdVideoModel, type ModelParameterCapability } from "./modelCapabilities";
import { ARK_ADAPTER_ID, MOYU_ADAPTER_ID } from "./providerAdapters";
import { perTaskVideoProfile } from "./perTaskVideo";

export function videoSearchCapability(
  provider: ProviderConnection | undefined,
  modelId: string,
  capabilities: readonly ModelParameterCapability[],
) {
  if (!provider) return undefined;
  const host = URL.canParse(provider.baseUrl) ? new URL(provider.baseUrl).hostname : "";
  const moyu = provider.adapterId === MOYU_ADAPTER_ID && /(^|\.)(moyu\.cn|moyu\.info|konjac\.ai)$/.test(host);
  if (moyu && (/^doubao-seedance-2-0-mini/i.test(modelId) || isSeedance25VideoModel(modelId))) return undefined;
  return capabilities.find(item => item.key === "web_search" && item.type === "boolean");
}

export function canUseVideoSearch(capability: ModelParameterCapability | undefined, mode: CanvasVideoMode | undefined, hasMedia: boolean): boolean {
  return capability != null && (mode == null || mode === "auto" || mode === "text") && !(capability.requiresNoMedia && hasMedia);
}

export function supportsVideoMaterialVerification(modelId: string, nativeTask: boolean): boolean {
  return nativeTask && !isRdVideoModel(modelId) && !perTaskVideoProfile(modelId)
    && !modelId.toLowerCase().includes("dreamina")
    && (isSeedance20VideoModel(modelId) || isSeedance25VideoModel(modelId));
}

export function videoVerificationLibraries(catalog: readonly ProviderCatalogEntry[], generationProvider?: ProviderConnection) {
  return catalog.map(entry => entry.provider).filter(provider => provider.enabled && !provider.paused
    && providerSupportsAssetLibrary(provider)
    && (generationProvider?.adapterId !== ARK_ADAPTER_ID || provider.id === generationProvider.id));
}

export function videoVerificationProvider(libraries: readonly ProviderConnection[], generationProviderId: string, preferredId?: string) {
  return libraries.find(provider => provider.id === preferredId)
    ?? libraries.find(provider => provider.id === generationProviderId)
    ?? libraries[0];
}
