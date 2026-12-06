import { useCallback, useEffect, useRef, useState } from "react";

import type { listAccountsOutputSchema } from "@/lib/mcp/tools/accounts";

import { callTool } from "./host";

import type { App } from "@modelcontextprotocol/ext-apps";
import type { z } from "zod";

type AccountsSnapshot = Pick<z.infer<typeof listAccountsOutputSchema>, "accounts" | "connectionLinks">;
type AccountSync = { app: App; data?: AccountsSnapshot; failed?: boolean };

export function useWorkspaceAccounts(app: App | null, enabled: boolean, connecting: boolean) {
  const [snapshot, setSnapshot] = useState<AccountSync | null>(null);
  const pending = useRef<{ app: App; promise: Promise<AccountsSnapshot | undefined> } | null>(null);

  const refresh = useCallback(async () => {
    if (!app || !enabled) return;
    if (pending.current?.app === app) return pending.current.promise;

    const promise = callTool<AccountsSnapshot>(app, "list_accounts")
      .then((data) => {
        if (!Array.isArray(data.accounts) || !Array.isArray(data.connectionLinks))
          throw new Error("Invalid account list");
        if (pending.current?.promise === promise) setSnapshot({ app, data });
        return data;
      })
      .catch(() => {
        if (pending.current?.promise === promise)
          setSnapshot((previous) => ({
            app,
            data: previous?.app === app ? previous.data : undefined,
            failed: true,
          }));
        return undefined;
      })
      .finally(() => {
        if (pending.current?.promise === promise) pending.current = null;
      });
    pending.current = { app, promise };
    return promise;
  }, [app, enabled]);

  useEffect(() => {
    if (!app || !enabled) return;

    const sync = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    void refresh();
    const timer = window.setInterval(sync, connecting ? 3000 : 30_000);
    window.addEventListener("focus", sync);
    window.addEventListener("pageshow", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", sync);
      window.removeEventListener("pageshow", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [app, connecting, enabled, refresh]);

  const current = snapshot?.app === app ? snapshot : null;
  return { data: current?.data, failed: current?.failed, refresh };
}
