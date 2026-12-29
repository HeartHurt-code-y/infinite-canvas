import { createContext, useContext } from "react";
import * as v from "valibot";
import { invokeDesktop, subscribeBackendEvent } from "./ipc";

export const PARTNER_APP_IDENTIFIER = "com.infinitecanvas.partner";
export const PartnerBuildContext = createContext(false);

export function usePartnerBuild(): boolean {
  return useContext(PartnerBuildContext);
}

const statusSchema = v.object({
  mode: v.picklist(["unrestricted", "checking", "activationRequired", "active", "disabled", "invalid", "expired"]),
  expiresAt: v.nullable(v.number()),
});

export type CanvasLicenseStatus = v.InferOutput<typeof statusSchema>;

export const canvasLicenseClient = {
  status: () => invokeDesktop("canvas_license_status", statusSchema),
  refresh: () => invokeDesktop("refresh_canvas_license", statusSchema),
  activate: (code: string) => invokeDesktop("activate_canvas_license", statusSchema, { code }),
  subscribe: (onChange: () => void) =>
    subscribeBackendEvent("canvas-license-changed", v.null(), onChange),
};
