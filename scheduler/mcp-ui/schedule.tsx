import { useCallback, useState, useSyncExternalStore } from "react";

import { createRoot } from "react-dom/client";

import { Button } from "../components/ui/button";
import { UiLocaleProvider } from "../lib/i18n/client";

import { Calendar } from "./extensions/calendar";
import { attachSelection, callTool } from "./extensions/host";
import { ScheduleAccounts, ScheduleWorkspacePicker, TeamCalendar } from "./extensions/team-calendar";
import { useMcpToolData } from "./use-mcp-tool-data";

import type { showScheduleOutputSchema } from "../lib/mcp/tools/schedule";
import type { z } from "zod";

import "./extensions/design-system.css";
import "./extensions/workspace.css";

export type ScheduleData = z.infer<typeof showScheduleOutputSchema>;
export type ScheduleView = ScheduleData["view"];
export type ScheduleEntry = ScheduleData["days"][number]["entries"][number];

function isScheduleData(data: unknown): data is ScheduleData {
  return (
    !!data &&
    typeof data === "object" &&
    "kind" in data &&
    data.kind === "schedule" &&
    "days" in data &&
    Array.isArray(data.days)
  );
}

function textFromError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ScheduleApp() {
  const { app, data, setData, isConnected, error, toolError, setToolError, t, locale, messages } =
    useMcpToolData<ScheduleData>("SimplePost Schedule", isScheduleData);
  const [loading, setLoading] = useState(false);
  const displayMode = useSyncExternalStore(
    useCallback(
      (onChange: () => void) => {
        app?.addEventListener("hostcontextchanged", onChange);
        return () => app?.removeEventListener("hostcontextchanged", onChange);
      },
      [app],
    ),
    () => app?.getHostContext()?.displayMode ?? "inline",
  );

  async function navigate(input: Record<string, unknown> = {}, workspaceId = data?.workspace?.id ?? undefined) {
    if (!app || !data) return;
    setLoading(true);
    setToolError(null);
    try {
      const next = await callTool<ScheduleData>(app, "get_schedule", {
        view: data.view,
        date: data.anchorDate,
        timeZone: data.timeZone,
        ...input,
        ...(workspaceId && { workspaceId }),
      });
      setData((current) => (current?.workspace?.id === data.workspace?.id ? next : current));
      if (next.workspace?.id !== data.workspace?.id)
        void attachSelection(app, next.workspace?.id ? { workspaceId: next.workspace.id } : null).catch(() => {});
    } catch (nextError) {
      setToolError(textFromError(nextError));
    } finally {
      setLoading(false);
    }
  }

  if (error || (toolError && !data)) {
    return <div className="state-card error-card">{error?.message ?? toolError}</div>;
  }
  if (!isConnected || !data) {
    return <div className="state-card">{t("loadingSchedule")}</div>;
  }

  const selectWorkspace = (id?: string) => void navigate({}, id ?? "");

  return (
    <UiLocaleProvider locale={locale} messages={messages}>
      <main className="sp-workspace" data-display-mode={displayMode} aria-busy={loading}>
        <header className="sp-header">
          <div>
            <span className="sp-mark">SP</span>
            <strong>SimplePost</strong>
            <ScheduleWorkspacePicker data={data} busy={loading} onChange={selectWorkspace} />
          </div>
          <Button variant="outline" size="sm" onClick={() => void app?.requestDisplayMode({ mode: "fullscreen" })}>
            {t("expand")}
          </Button>
        </header>
        {toolError ? (
          <p role="alert" className="sp-notice">
            {toolError}
          </p>
        ) : null}
        {data.workspace?.id && app ? (
          <TeamCalendar
            key={data.workspace.id}
            workspaceId={data.workspace.id}
            app={app}
            data={data}
            busy={loading}
            onNavigate={(input) => void navigate(input)}
            onRefresh={() => navigate()}
          />
        ) : (
          <>
            {app && (data.canReadAccounts ?? data.workspacePermissions?.canReadAccounts) ? (
              <ScheduleAccounts app={app} busy={loading} />
            ) : null}
            <Calendar
              data={data}
              onOpenLink={app ? (url) => void app.openLink({ url }) : undefined}
              busy={loading}
              onNavigate={(input) => void navigate(input)}
            />
          </>
        )}
        {data.summary.pastCount > 0 ? (
          <p className="text-xs text-muted-foreground mt-3">{t("pastItems", { count: data.summary.pastCount })}</p>
        ) : null}
      </main>
    </UiLocaleProvider>
  );
}

export function mountScheduleWidget() {
  const rootElement = document.querySelector("#root");
  if (!rootElement) throw new Error("SimplePost schedule root element is missing.");
  createRoot(rootElement).render(<ScheduleApp />);
}
