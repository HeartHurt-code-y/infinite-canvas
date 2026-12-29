import type { ModelParameterCapability, ModelParameterValue } from "./modelCapabilities";

/** Prefer the standard projection ratio, then only wide formats declared by the model. */
export function preferredPanoramaParameters(capabilities: readonly ModelParameterCapability[]): Readonly<Record<string, ModelParameterValue>> {
  const patch: Record<string, ModelParameterValue> = {};
  for (const key of ["size", "ratio", "aspect_ratio"] as const) {
    const capability = capabilities.find(entry => entry.key === key);
    if (!capability) continue;
    const option = ["2:1", "21:9", "2848x1600", "1792x1024", "1536x1024", "16:9"]
      .map(value => capability.options.find(entry => String(entry.value) === value)).find(Boolean);
    if (option) patch[key] = option.value;
  }
  return patch;
}
