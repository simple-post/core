import { useCallback, useEffect, useRef, useState } from "react";

import { callTool } from "./host";

import type { App } from "@modelcontextprotocol/ext-apps";

// The MCP transport returns base64 chunks. Keep inline preview memory bounded;
// larger files remain available in the authenticated web player.
const previewBudget = 16 * 1024 * 1024;

type Chunk = { mime: string; size: number; base64: string; nextOffset?: number };

export function useTeamFilePreviews(app: App, workspaceId: string) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const loaded = useRef(new Map<string, string>());
  const pending = useRef(new Map<string, Promise<void>>());
  const active = useRef(true);
  const bytesUsed = useRef(0);

  const remember = useCallback((id: string, url: string) => {
    if (!active.current) {
      URL.revokeObjectURL(url);
      return;
    }
    const previous = loaded.current.get(id);
    if (previous) URL.revokeObjectURL(previous);
    loaded.current.set(id, url);
    setUrls((current) => ({ ...current, [id]: url }));
  }, []);

  useEffect(() => {
    const objects = loaded.current;
    active.current = true;
    return () => {
      active.current = false;
      for (const url of objects.values()) URL.revokeObjectURL(url);
      objects.clear();
    };
  }, []);

  const preview = useCallback(
    /** Resolves once the file is loaded or known to be unavailable. */
    (fileId: string): Promise<void> => {
      const started = pending.current.get(fileId);
      if (started || loaded.current.has(fileId)) return started ?? Promise.resolve();
      const loading = (async () => {
        let reserved = 0;
        try {
          const { mime, size } = await callTool<Pick<Chunk, "mime" | "size">>(app, "read_workspace_file", {
            workspaceId,
            fileId,
          });
          if (!active.current || !Number.isSafeInteger(size) || size <= 0 || bytesUsed.current + size > previewBudget)
            return;
          bytesUsed.current += size;
          reserved = size;
          const output = new Uint8Array(size);
          for (let cursor = 0; cursor < size; ) {
            const chunk = await callTool<Chunk>(app, "read_workspace_file", { workspaceId, fileId, offset: cursor });
            if (!active.current) return;
            const part = Uint8Array.from(atob(chunk.base64), (value) => value.codePointAt(0)!);
            const end = cursor + part.length;
            if (part.length === 0 || end > size || (end < size && chunk.nextOffset !== end)) return;
            output.set(part, cursor);
            cursor = end;
          }
          remember(fileId, URL.createObjectURL(new Blob([output], { type: mime })));
          reserved = 0;
        } catch {
          // The post keeps its original file references if a preview is unavailable.
        } finally {
          bytesUsed.current -= reserved;
        }
      })();
      pending.current.set(fileId, loading);
      return loading;
    },
    [app, remember, workspaceId],
  );

  return { urls, preview, remember };
}
