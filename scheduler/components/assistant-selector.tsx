"use client";

import { useEffect, useRef, useState, type ComponentType } from "react";

import { ArrowLeft, Check, ChevronRight, Copy, Cpu, ExternalLink, MoreHorizontal, Plug, Terminal } from "lucide-react";

import { ClaudeIcon, OpenAIIcon } from "@/components/brand-icons";
import { HelpLink } from "@/components/help-link";
import { Button } from "@/components/ui/button";
import { appSettings } from "@/lib/config/runtime";
import { useUiTranslation } from "@/lib/i18n/client";
import type { MessageKey } from "@/lib/i18n/translate";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

type IconComponent = ComponentType<{ className?: string }>;

type CodeBlock = {
  code: string;
  label: MessageKey;
  shell?: boolean;
};

type AssistantOption = {
  id: string;
  label: string;
  Icon: IconComponent;
  description: MessageKey;
  commands?: CodeBlock[];
};

const HOSTED_APP_URL = "https://app.simplepost.social";
const APP_URL = appSettings.NEXT_PUBLIC_APP_URL || HOSTED_APP_URL;
const connectors = [
  {
    id: "chatgpt",
    name: "ChatGPT",
    label: "chatGptPlugin",
    Icon: OpenAIIcon,
    directoryUrl: "https://chatgpt.com/plugins/plugin_asdk_app_69f882652190819192ab1c88f1218795",
    setupUrl: "https://chatgpt.com/plugins",
  },
  {
    id: "claude",
    name: "Claude",
    label: "claudeConnector",
    Icon: ClaudeIcon,
    directoryUrl: "https://claude.ai/directory/simplepost",
    setupUrl: "https://claude.ai/",
  },
] as const;
type ConnectorId = (typeof connectors)[number]["id"];

function otherOptions(appUrl: string, mcpUrl: string): AssistantOption[] {
  return [
    {
      id: "claude-code",
      label: "Claude Code",
      Icon: ClaudeIcon,
      description: "claudeCodeInstructions",
      commands: [{ code: `claude mcp add --transport http simplepost ${mcpUrl}`, label: "command", shell: true }],
    },
    {
      id: "openclaw",
      label: "OpenClaw",
      Icon: Cpu,
      description: "openClawInstructions",
      commands: [
        {
          code: `openclaw mcp add simplepost --url ${mcpUrl} --transport streamable-http --auth oauth --no-probe`,
          label: "addServer",
          shell: true,
        },
        { code: "openclaw mcp login simplepost", label: "signIn", shell: true },
        { code: "openclaw mcp login simplepost --code <code>", label: "finishLogin", shell: true },
      ],
    },
    {
      id: "mcp",
      label: "MCP",
      Icon: Plug,
      description: "mcpSetupInstructions",
      commands: [{ code: mcpUrl, label: "remoteMcpUrl" }],
    },
    {
      id: "cli",
      label: "CLI",
      Icon: Terminal,
      description: "cliSetupInstructions",
      commands: [
        { code: "npm install -g @simple-post/cli", label: "install", shell: true },
        { code: "simplepost setup --backend keychain", label: "configureSecretStorage", shell: true },
        { code: `simplepost connect --url ${appUrl}`, label: "connect", shell: true },
      ],
    },
  ];
}

function CopyButton({ text }: { text: string }) {
  const { t } = useUiTranslation();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard access can be blocked by the browser.
    }
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={handleCopy}
      aria-label={copied ? t("copiedToClipboard") : t("copyToClipboard")}
      title={copied ? t("copied") : t("copy")}
      className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground">
      {copied ? <Check className="h-3.5 w-3.5 text-primary" /> : <Copy className="h-3.5 w-3.5" />}
    </Button>
  );
}

function CopyField({ command }: { command: CodeBlock }) {
  const { t } = useUiTranslation();
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      <div className="flex items-center justify-between gap-3">
        <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">{t(command.label)}</p>
      </div>
      <div
        dir="ltr"
        className="flex min-w-0 items-start gap-3 rounded-xl border border-border bg-background px-3 py-2.5">
        <pre
          dir="ltr"
          className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere text-start font-mono text-[13px] leading-6 text-foreground">
          <code>
            {command.shell ? <span className="select-none text-muted-foreground">$ </span> : null}
            {command.code}
          </code>
        </pre>
        <CopyButton text={command.label === "finishLogin" ? command.code.replace("<code>", "") : command.code} />
      </div>
    </div>
  );
}

export function AssistantSelector({ onInstall, appUrl = APP_URL }: { onInstall?: () => void; appUrl?: string }) {
  const { t } = useUiTranslation();
  const { copy } = useUiCopy();
  const baseUrl = appUrl.replace(/\/+$/, "");
  const hosted = baseUrl === HOSTED_APP_URL;
  const mcpUrl = `${baseUrl}/mcp`;
  const options = otherOptions(baseUrl, mcpUrl);
  const [view, setView] = useState<"overview" | "others" | ConnectorId>("overview");
  const [activeId, setActiveId] = useState(options[0].id);
  const activeOption = options.find((option) => option.id === activeId) ?? options[0];
  const connector = connectors.find((option) => option.id === view);
  const overviewRef = useRef<HTMLDivElement>(null);
  const lastChoice = useRef<"others" | ConnectorId | null>(null);
  const backRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (view !== "overview") {
      backRef.current?.focus();
      return;
    }
    if (lastChoice.current)
      overviewRef.current?.querySelector<HTMLButtonElement>(`[data-choice="${lastChoice.current}"]`)?.focus();
  }, [view]);

  function choose(next: "others" | ConnectorId) {
    lastChoice.current = next;
    setView(next);
  }

  if (view === "overview") {
    const choiceClassName =
      "flex min-h-24 items-center gap-4 rounded-xl border border-border bg-card p-5 text-start text-base font-medium transition-colors hover:border-primary/45 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div ref={overviewRef} className="grid gap-3" role="group" aria-label={t("aiIntegrations")}>
          {connectors.map(({ id, label, Icon, directoryUrl }) =>
            hosted ? (
              <a
                key={id}
                href={directoryUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={onInstall}
                className={choiceClassName}>
                <Icon className="h-7 w-7 shrink-0" />
                <span className="flex-1">
                  {t(label)}
                  <span className="sr-only"> {t("opensNewTab")}</span>
                </span>
                <ExternalLink className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </a>
            ) : (
              <button key={id} type="button" onClick={() => choose(id)} data-choice={id} className={choiceClassName}>
                <Icon className="h-7 w-7 shrink-0" />
                <span className="flex-1">{t(label)}</span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden="true" />
              </button>
            ),
          )}
          <button
            data-choice="others"
            type="button"
            onClick={() => choose("others")}
            className="flex min-h-24 items-center gap-4 rounded-xl border border-border bg-card p-5 text-start transition-colors hover:border-primary/45 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <MoreHorizontal className="h-7 w-7 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block text-base font-medium">{t("others")}</span>
              <span className="mt-1 block text-xs text-muted-foreground">Claude Code, OpenClaw, MCP, CLI</span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 rtl:rotate-180 text-muted-foreground" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto">
      <Button
        ref={backRef}
        type="button"
        variant="ghost"
        size="sm"
        className="shrink-0 self-start"
        onClick={() => setView("overview")}>
        <ArrowLeft className="h-4 w-4 rtl:rotate-180" /> {t("allIntegrations")}
      </Button>
      {connector ? (
        <section aria-label={t("setupAssistant", { name: connector.name })} className="grid gap-4">
          <p className="text-sm leading-6 text-muted-foreground">
            {connector.id === "chatgpt"
              ? copy("In ChatGPT Plugins, choose +, then Add custom MCP server. Use this URL and select OAuth.")
              : copy("In Claude, go to Customize → Connectors and add a custom web connector with this URL.")}
          </p>
          <CopyField command={{ code: mcpUrl, label: "remoteMcpUrl" }} />
          <Button asChild size="sm" className="justify-self-start">
            <a href={connector.setupUrl} target="_blank" rel="noopener noreferrer" onClick={onInstall}>
              {copy("Open {{assistant}}", { assistant: connector.name })}
              <span className="sr-only"> {t("opensNewTab")}</span>
              <ExternalLink aria-hidden="true" />
            </a>
          </Button>
        </section>
      ) : (
        <>
          <div
            className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-4"
            role="group"
            aria-label={t("otherIntegrations")}>
            {options.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={activeId === id}
                onClick={() => setActiveId(id)}
                className={cn(
                  "flex min-h-10 items-center justify-center gap-2 rounded-lg border px-2 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  activeId === id
                    ? "border-primary/45 bg-primary/10 text-foreground"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}>
                <Icon className="h-4 w-4 shrink-0" />
                {label}
              </button>
            ))}
          </div>
          <section
            key={activeId}
            aria-label={t("setupAssistant", { name: activeOption.label })}
            tabIndex={0}
            className="min-h-32 flex-1 overflow-y-auto rounded-xl border border-border p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <p className="mb-4 text-sm leading-6 text-muted-foreground">{t(activeOption.description)}</p>
            {activeOption.id === "cli" && (
              <p className="mb-3 text-sm">
                {copy(
                  "Use the command for your operating system. Copy the full line, then sign in with your SimplePost account.",
                )}
              </p>
            )}
            <div className="grid min-w-0 grid-cols-1 gap-4">
              {activeOption.commands?.map((command) => (
                <CopyField key={command.label} command={command} />
              ))}
            </div>
            <HelpLink
              className="mt-4"
              path={
                activeId === "cli"
                  ? "/cli#scheduler-connected-accounts"
                  : `/mcp#${activeId === "mcp" ? "other-clients" : activeId}`
              }>
              {t("setupGuide")}
            </HelpLink>
          </section>
        </>
      )}
    </div>
  );
}
