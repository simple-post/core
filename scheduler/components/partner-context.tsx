"use client";
import { createContext, type ComponentType, type ComponentProps } from "react";

import type { PartnerLibrary } from "./partner-library";

// Shared upload controls also render in standalone widgets without the dashboard router.
export const MediaContext = createContext<{
  userId: string;
  Picker: ComponentType<ComponentProps<typeof PartnerLibrary>>;
  save: (file: File) => Promise<unknown>;
} | null>(null);
// The account ID also isolates the picker cache when a browser switches accounts.
export const PartnerUserContext = createContext<string | null>(null);
