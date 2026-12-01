"use client";
import { createContext } from "react";
// The account ID also isolates the picker cache when a browser switches accounts.
export const PartnerUserContext = createContext<string | null>(null);
