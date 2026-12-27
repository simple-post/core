import { useCallback, useState } from "react";

import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";

import { useHostInsets } from "./use-host-insets";
import { useHostLocale } from "./use-host-locale";
import { widgetFallback } from "./widget-locale";

import type { SourceCopy } from "../lib/i18n/source-copy";

type ChatGptWindow = Window & {
  openai?: {
    toolOutput?: unknown;
  };
};

function initialToolOutput<T>(): T | null {
  if (typeof window === "undefined") return null;
  return ((window as ChatGptWindow).openai?.toolOutput as T | undefined) ?? null;
}

export function useMcpToolData<T>(name: string, accepts?: (data: unknown) => data is T) {
  const [data, setData] = useState<T | null>(() => {
    const initial = initialToolOutput<T>();
    return accepts && !accepts(initial) ? null : initial;
  });
  const [toolError, setToolError] = useState<string | null>(null);

  const onAppCreated = useCallback(
    (createdApp: Parameters<NonNullable<Parameters<typeof useApp>[0]["onAppCreated"]>>[0]) => {
      createdApp.ontoolresult = (result) => {
        if (result.isError) {
          const message = result.content.find((item) => item.type === "text");
          setToolError(message?.type === "text" ? message.text : "The tool call failed.");
          return;
        }
        if (accepts && !accepts(result.structuredContent)) return;
        setToolError(null);
        setData(result.structuredContent as T);
      };
    },
    [accepts],
  );

  const state = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    onAppCreated,
  });
  useHostStyles(state.app, state.app?.getHostContext());
  useHostInsets(state.app);
  const locale = useHostLocale(state.app);

  return {
    ...state,
    ...locale,
    data,
    setData,
    toolError: widgetFallback(toolError, locale.t as SourceCopy),
    setToolError,
  };
}
