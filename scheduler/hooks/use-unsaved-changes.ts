"use client";

import { useCallback, useEffect, useRef } from "react";

import { useRouter } from "next/navigation";

import { useConfirm } from "@/components/ui/confirm";
import { useUiCopy } from "@/lib/i18n/use-ui-copy";

interface TraverseEvent extends Event {
  navigationType: string;
  destination: { key: string; url: string };
}
interface NavigationHistory extends EventTarget {
  traverseTo: (key: string) => unknown;
}

/**
 * Asks before unsaved edits are lost: on links, Back, closing and reloading. `keeps` names paths that
 * share the edits, such as the per-account pages. Returns a guard for buttons that navigate.
 */
export function useUnsavedChanges(dirty: boolean, keeps: (pathname: string) => boolean) {
  const { copy } = useUiCopy();
  const confirm = useConfirm();
  const router = useRouter();
  const allowed = useRef(false);
  const keepsRef = useRef(keeps);
  keepsRef.current = keeps;

  const guard = useCallback(
    (leave: () => void) => {
      const go = () => {
        allowed.current = true;
        leave();
      };
      if (dirty)
        confirm(copy("Your changes to this post haven't been saved."), go, {
          title: copy("Leave without saving?"),
          action: copy("Discard changes"),
          cancel: copy("Keep editing"),
        });
      else go();
    },
    [confirm, copy, dirty],
  );

  useEffect(() => {
    if (!dirty) return;
    allowed.current = false;
    const onUnload = (event: BeforeUnloadEvent) => {
      if (!allowed.current) event.preventDefault();
    };
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      // Reconnect links store the edits first and bring them back afterwards.
      if (
        !link ||
        "keepsDraft" in link.dataset ||
        link.hasAttribute("download") ||
        (link.target && link.target !== "_self")
      )
        return;
      const url = new URL(link.href, window.location.href);
      // Other origins and full page loads are covered by beforeunload.
      if (url.origin !== window.location.origin || keepsRef.current(url.pathname)) return;
      event.preventDefault();
      event.stopPropagation();
      guard(() => router.push(url.pathname + url.search + url.hash));
    };
    const history = (window as { navigation?: NavigationHistory }).navigation;
    const onTraverse = (event: Event) => {
      const { navigationType, destination } = event as TraverseEvent;
      if (navigationType !== "traverse" || allowed.current || !event.cancelable) return;
      if (keepsRef.current(new URL(destination.url).pathname)) return;
      event.preventDefault();
      guard(() => history?.traverseTo(destination.key));
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onClick, true);
    history?.addEventListener("navigate", onTraverse);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
      history?.removeEventListener("navigate", onTraverse);
    };
  }, [dirty, guard, router]);

  return guard;
}
