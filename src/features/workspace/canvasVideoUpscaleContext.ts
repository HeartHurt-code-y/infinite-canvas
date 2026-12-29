import { createContext } from "react";

export const CanvasVideoUpscaleActionContext = createContext<((key: string) => void) | null>(null);
