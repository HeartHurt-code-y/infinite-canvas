import { createContext } from "react";

export const CanvasModelManagementContext = createContext<
  ((providerId: string, returnFocus: HTMLButtonElement | null) => void) | null
>(null);
