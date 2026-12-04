"use client";

import { useEffect, useState, type ReactNode } from "react";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { UserMenu } from "@/components/user-menu";
import { WorkspaceSwitcher, useWorkspaceIndex, workspaceHref } from "@/components/workspaces/switcher";
import { useBillingStatus, useWorkspaceReadOnly } from "@/hooks/use-billing";
import { useFeatures } from "@/hooks/use-features";
import { useUiTranslation } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { workspaceColorHex } from "@/lib/workspaces/colors";

import { SimplePostBrand, WorkspaceNavigation } from "./visual/navigation";

interface NavbarProps {
  /** Page-specific contextual actions (e.g. Edit/Delete on a post). */
  actions?: ReactNode;
}

export function Navbar({ actions }: NavbarProps) {
  const { locale, t } = useUiTranslation();
  const { hasFeature } = useFeatures();
  const readOnly = useWorkspaceReadOnly();
  const { data: billing } = useBillingStatus();
  const pathname = usePathname() ?? "/";
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 0);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // The primary nav is identical on every page; only the "Create post" CTA is
  // suppressed on the schedule page itself, where it would be redundant.
  const { id, current, data } = useWorkspaceIndex();
  const workspace = current ?? (id ? undefined : data?.personal);
  const workspaceAccent = workspaceColorHex(workspace?.color);
  const showCreateCta = (id ? !!current && current.role !== "Viewer" : !readOnly) && !pathname.startsWith("/schedule");
  const activeSection = pathname.startsWith("/accounts")
    ? "accounts"
    : pathname.startsWith("/analytics")
      ? "analytics"
      : pathname.startsWith("/inbox")
        ? "inbox"
        : pathname === "/" || pathname.startsWith("/posts") || pathname.startsWith("/schedule")
          ? "posts"
          : null;
  const navigation = (
    <WorkspaceNavigation
      mobileBar
      showAnalytics={hasFeature("POST_ANALYTICS")}
      active={activeSection}
      includeInbox={hasFeature("SOCIAL_INBOX")}
      renderItem={({ id: section, label, className, children }) => (
        <Link
          href={workspaceHref(section === "posts" ? "/" : `/${section}`, id)}
          aria-label={label}
          aria-current={section === activeSection ? "page" : undefined}
          className={className}
          style={
            workspaceAccent && section === activeSection
              ? {
                  backgroundColor: `color-mix(in srgb, ${workspaceAccent} 19%, var(--background))`,
                  boxShadow: `inset 0 -2px 0 ${workspaceAccent}`,
                }
              : undefined
          }>
          {children}
        </Link>
      )}
    />
  );

  return (
    <>
      <header
        style={
          workspaceAccent
            ? {
                backgroundColor: `color-mix(in srgb, ${workspaceAccent} 20%, var(--background))`,
                boxShadow: `inset 0 3px 0 ${workspaceAccent}`,
              }
            : undefined
        }
        className={cn(
          "sticky top-0 z-50 bg-background/80 backdrop-blur-[10px] transition-all duration-200",
          scrolled && "border-b border-border",
        )}>
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-1 gap-y-1 px-3 py-1.5 lg:h-14 lg:flex-nowrap lg:gap-3 lg:px-6 lg:py-0">
          <Link
            href={workspaceHref("/", id)}
            className="flex h-11 w-10 shrink-0 items-center justify-center transition-opacity hover:opacity-80 lg:h-auto lg:w-auto"
            aria-label={current ? `${current.name} home` : t("simplePostHome")}>
            {workspace?.logo ? (
              <img src={workspace.logo} alt="" className="size-8 rounded-lg border border-border object-cover" />
            ) : current ? (
              <span
                aria-hidden
                className="grid size-8 place-items-center rounded-lg border border-border text-sm font-semibold text-foreground"
                style={
                  workspaceAccent
                    ? { backgroundColor: `color-mix(in srgb, ${workspaceAccent} 26%, var(--card))` }
                    : undefined
                }>
                {[...current.name][0].toLocaleUpperCase(locale)}
              </span>
            ) : (
              <SimplePostBrand logoSrc="/simplepost-logo.png" showName={false} />
            )}
          </Link>

          <div className="min-w-0 flex-1 lg:flex-initial">
            <WorkspaceSwitcher />
          </div>
          {/* Each layout puts the navigation in its visual reading order. */}
          <div className="hidden lg:contents">{navigation}</div>

          <div className="ms-auto flex shrink-0 items-center gap-1.5 lg:gap-3">
            {!readOnly && actions}
            {showCreateCta && (
              <Button asChild size="sm" className="size-11 gap-2 px-0 lg:h-9 lg:w-auto lg:px-3">
                <Link href={workspaceHref("/schedule", id)} aria-label={t("createPost")}>
                  <Plus className="h-4 w-4" />
                  <span className="hidden lg:inline">{t("createPost")}</span>
                </Link>
              </Button>
            )}
            <UserMenu />
          </div>
          <div className="contents lg:hidden">{navigation}</div>
        </div>
      </header>
      {!id && readOnly && billing?.trial && !pathname.startsWith("/billing") && pathname !== "/subscribe" && (
        <aside aria-label={t("trialExpired")} className="mx-auto mt-4 max-w-6xl px-[clamp(18px,4vw,48px)]">
          <div className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-foreground">
              {t("trialMessage", {
                date: new Date(billing.trial.expiresAt).toLocaleDateString(locale, {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                }),
              })}
            </p>
            <Button asChild size="sm" variant="outline" className="shrink-0 self-start sm:self-center">
              <Link href="/billing/plans">{t("choosePlan")}</Link>
            </Button>
          </div>
        </aside>
      )}
    </>
  );
}
