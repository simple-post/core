"use client";

import { Check, Circle, Loader2 } from "lucide-react";

import { PlatformIcon } from "@/components/platform-icons";
import { Button } from "@/components/ui/button";
import { getPlatformById, normalizePlatformId } from "@/components/visual/platforms";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";
import { cn } from "@/lib/utils";

/**
 * The platform a user has just come back from, when the current URL is the OAuth return
 * (`/accounts?success=true&platform=x`). Assistant hand-offs have their own page and are excluded.
 */
export function connectionReturnPlatform(pathname: string, params: URLSearchParams): string | null {
  if (pathname !== "/accounts" || params.get("success") !== "true") return null;
  if (params.get("source") === "assistant_handoff") return null;
  const platform = params.get("platform");
  const normalized = platform ? normalizePlatformId(platform) : null;
  return normalized && getPlatformById(normalized) ? normalized : null;
}

/** "X (Twitter)" is a long title for a headline. */
function platformName(platform: string) {
  return platform === "x" ? "X" : (getPlatformById(platform)?.name ?? platform);
}

type Step = "done" | "active" | "pending";

function ProgressStep({ state, children }: { state: Step; children: string }) {
  return (
    <li
      aria-current={state === "active" ? "step" : undefined}
      className={cn(
        "flex items-center gap-3 text-sm",
        state === "done" && "text-foreground",
        state === "active" && "text-foreground",
        state === "pending" && "text-muted-foreground",
      )}>
      {state === "done" ? (
        <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />
      ) : state === "active" ? (
        <Loader2 className="size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
      ) : (
        <Circle className="size-4 shrink-0 opacity-40" aria-hidden="true" />
      )}
      <span>{children}</span>
    </li>
  );
}

/**
 * Full-screen transition shown when someone returns from a provider's authorization page. While the
 * app finishes loading it reads "connecting"; once the account is in, it confirms the account and
 * points at the next step.
 */
export function ConnectionReturn({
  platform,
  stage,
  accountLabel,
  onWritePost,
  onContinueSetup,
}: {
  platform: string;
  stage: "connecting" | "connected";
  accountLabel?: string | null;
  onWritePost?: () => void;
  onContinueSetup?: () => void;
}) {
  const { copy } = useUiCopy();
  const name = platformName(platform);
  const connected = stage === "connected";

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background p-6">
      <div className="pointer-events-none absolute inset-0 bg-grid" />
      <div className="pointer-events-none absolute inset-0 radial-glow" />
      <main
        role="status"
        aria-live="polite"
        className="relative w-full max-w-md rounded-2xl border border-border bg-card p-8 text-center shadow-2xl animate-reveal motion-reduce:animate-none">
        <div className="mb-6 flex items-center justify-center gap-3 font-mono text-sm font-medium tracking-tight text-muted-foreground">
          <img src="/simplepost-logo.png" alt="" className="size-8" />
          SimplePost
        </div>
        <div className="mx-auto mb-5 flex size-14 items-center justify-center rounded-2xl bg-secondary text-2xl text-foreground">
          <PlatformIcon platform={platform} />
        </div>
        <h1 className="text-2xl font-semibold tracking-[-0.025em] text-balance">
          {connected
            ? copy("{{platform}} connected", { platform: name })
            : copy("Connecting your {{platform}} account…", { platform: name })}
        </h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {connected
            ? accountLabel
              ? copy("Connected as {{account}}.", { account: accountLabel })
              : copy("Your {{platform}} account is ready to use.", { platform: name })
            : copy("Welcome back from {{platform}}. We're finishing your setup, this only takes a moment.", {
                platform: name,
              })}
        </p>

        <ol className="mx-auto mt-6 grid w-fit gap-3 text-start" aria-label={copy("Connection progress")}>
          <ProgressStep state="done">{copy("Authorized on {{platform}}", { platform: name })}</ProgressStep>
          <ProgressStep state="done">{copy("Account saved to SimplePost")}</ProgressStep>
          <ProgressStep state={connected ? "done" : "active"}>{copy("Loading your workspace")}</ProgressStep>
        </ol>

        {connected && (
          <div className="mt-7 grid gap-3 border-t border-border pt-6">
            <p className="text-sm leading-6 text-muted-foreground">
              {copy("Next: write your first post, or continue with setup.")}
            </p>
            <Button type="button" onClick={onWritePost} autoFocus className="w-full">
              {copy("Write your first post")}
            </Button>
            <Button type="button" variant="ghost" onClick={onContinueSetup} className="w-full">
              {copy("Continue setup")}
            </Button>
          </div>
        )}
      </main>
    </div>
  );
}
