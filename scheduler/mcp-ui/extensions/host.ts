import { useCallback, useEffect, useState } from "react";

import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";

import { sourceCopy, type SourceCopy } from "../../lib/i18n/source-copy";
import { useHostInsets } from "../use-host-insets";
import { useHostLocale } from "../use-host-locale";
import { widgetCopy, widgetLocale, widgetFallback } from "../widget-locale";

import type { App } from "@modelcontextprotocol/ext-apps";

export type WidgetState = { sessionId?: string; content?: unknown; revision?: number };
type OpenAIWindow = Window & {
  openai?: {
    toolOutput?: unknown;
    toolResponseMetadata?: Record<string, unknown> | null;
    widgetState?: WidgetState;
    setWidgetState?: (state: WidgetState) => void;
    uploadFile?: (file: File) => Promise<{ fileId: string }>;
    getFileDownloadUrl?: (input: { fileId: string }) => Promise<{ downloadUrl: string }>;
  };
};
export function hostFileUpload() {
  const host = (window as OpenAIWindow).openai;
  if (!host?.uploadFile || !host.getFileDownloadUrl) return;
  return async (file: File) => {
    const { fileId } = await host.uploadFile!(file);
    const { downloadUrl } = await host.getFileDownloadUrl!({ fileId });
    return { file_id: fileId, download_url: downloadUrl, file_name: file.name, mime_type: file.type || undefined };
  };
}

export function restoreEditorHint() {
  return (window as OpenAIWindow).openai?.widgetState;
}
export function keepEditorHint(state: WidgetState) {
  (window as OpenAIWindow).openai?.setWidgetState?.(state);
}

export async function callTool<T>(
  app: App,
  name: string,
  arguments_: Record<string, unknown> = {},
  payload: "structuredContent" | "_meta" = "structuredContent",
  timeout?: number,
  onMeta?: (meta: Record<string, unknown>) => void,
): Promise<T> {
  const copy = widgetCopy(app);
  const request = { name, arguments: arguments_, _meta: { "openai/locale": widgetLocale(app) } };
  const result = await (timeout === undefined ? app.callServerTool(request) : app.callServerTool(request, { timeout }));
  if (result.isError || !result[payload]) {
    const item = result.content.find((content) => content.type === "text");
    throw new Error(
      item?.type === "text" ? item.text.split("\nSIMPLEPOST_ERROR")[0] : copy("The action could not be completed."),
    );
  }
  onMeta?.(result._meta ?? {});
  // Details for the app travel beside the result: some clients reject fields that their saved schema does not have.
  const extra = result._meta?.["simplepost/app"] as Record<string, unknown> | undefined;
  return (
    extra && payload === "structuredContent" ? { ...(result[payload] as object), ...extra } : result[payload]
  ) as T;
}

export type SimplePostLogin = { name: string | null; email: string | null };

/** The login travels beside the result, where the model does not see it. */
function loginFromMeta(meta: Record<string, unknown> | null | undefined): SimplePostLogin | null {
  const login = meta?.["simplepost/login"];
  return login && typeof login === "object" ? (login as SimplePostLogin) : null;
}

export function isWorkspaceLaunch(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return (
    (data.kind === "workspace" || data.kind === "editor_launch") &&
    Array.isArray(data.accounts) &&
    !!data.preferences &&
    !!data.schedule &&
    !!data.posts &&
    typeof data.accountsUrl === "string"
  );
}

export function useExtensionHost<T>() {
  const [launch, setLaunch] = useState<T | null>(() => {
    const output = (window as OpenAIWindow).openai?.toolOutput;
    return isWorkspaceLaunch(output) ? (output as T) : null;
  });
  const [login, setLogin] = useState<SimplePostLogin | null>(() =>
    loginFromMeta((window as OpenAIWindow).openai?.toolResponseMetadata),
  );
  const noteLogin = useCallback((meta: Record<string, unknown> | null | undefined) => {
    const next = loginFromMeta(meta);
    if (next) setLogin(next);
  }, []);
  const [toolError, setToolError] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<Record<string, unknown> | null>(null);
  const onAppCreated = useCallback(
    (app: App) => {
      app.ontoolresult = (result) => {
        if (result.isError) {
          const item = result.content.find((content) => content.type === "text");
          setToolError(
            item?.type === "text"
              ? item.text.split("\nSIMPLEPOST_ERROR")[0]
              : sourceCopy("The publishing workspace could not be opened."),
          );
          return;
        }
        if (!result.structuredContent) return;
        const data = result.structuredContent as Record<string, unknown>;
        if (isWorkspaceLaunch(data)) {
          setToolError(null);
          noteLogin(result._meta);
          setLaunch(data as T);
        } else if (data.kind === "workspace" || data.kind === "editor_launch") {
          setToolError(sourceCopy("The publishing workspace returned incomplete data. Please try again."));
        } else setIncoming(data);
      };
    },
    [noteLogin],
  );
  useEffect(() => {
    // Compatibility hosts may deliver toolOutput after React mounts instead of
    // sending the standard tool-result notification. Never treat unrelated or
    // empty tool output as a usable workspace.
    const applyOutput = (output: unknown) => {
      if (isWorkspaceLaunch(output)) {
        setToolError(null);
        // Compatibility globals can replay the original opening snapshot.
        setLaunch((current) => current ?? (output as T));
      }
    };
    const readOutput = (event: Event) => {
      const globals = (event as CustomEvent<{ globals?: { toolOutput?: unknown } }>).detail?.globals;
      if (globals && Object.hasOwn(globals, "toolOutput")) applyOutput(globals.toolOutput);
    };
    applyOutput((window as OpenAIWindow).openai?.toolOutput);
    window.addEventListener("openai:set_globals", readOutput);
    return () => window.removeEventListener("openai:set_globals", readOutput);
  }, []);
  const host = useApp({
    appInfo: { name: "SimplePost workspace", version: "1.1.0" },
    capabilities: { availableDisplayModes: ["fullscreen"] },
    onAppCreated,
  });
  useHostStyles(host.app, host.app?.getHostContext());
  useHostInsets(host.app);
  const locale = useHostLocale(host.app);
  return {
    ...host,
    ...locale,
    launch,
    setLaunch,
    login,
    noteLogin,
    incoming,
    toolError: widgetFallback(toolError, locale.t as SourceCopy),
    setToolError,
  };
}

export async function attachSelection(app: App, selected: Record<string, unknown> | null) {
  const copy = widgetCopy(app);
  const capabilities = app.getHostCapabilities()?.updateModelContext;
  if (!capabilities) return false;
  await app.updateModelContext(
    selected
      ? {
          content: [
            {
              type: "text",
              text: copy("SimplePost selection: {{selection}}", { selection: JSON.stringify(selected) }),
            },
          ],
          ...(capabilities.structuredContent ? { structuredContent: selected } : {}),
        }
      : { content: [], ...(capabilities.structuredContent ? { structuredContent: {} } : {}) },
  );
  return true;
}
export async function askChat(app: App, prompt: string, selection: Record<string, unknown>) {
  const copy = widgetCopy(app);
  await attachSelection(app, selection);
  if (!app.getHostCapabilities()?.message)
    throw new Error(
      copy("This host cannot send a chat request. Copy your request and selected post ID into the conversation."),
    );
  await app.sendMessage({
    role: "user",
    content: [
      {
        type: "text",
        text: `${prompt}\n\n${copy("Selected SimplePost context: {{selection}}", { selection: JSON.stringify(selection) })}`,
      },
    ],
  });
}
