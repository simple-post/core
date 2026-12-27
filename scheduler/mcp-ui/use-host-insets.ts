import { useEffect } from "react";

import type { App } from "@modelcontextprotocol/ext-apps";

/**
 * ChatGPT floats its message box, and on Free an upgrade notice, over the bottom of a fullscreen
 * app and still reports empty safe areas. This keeps the last controls scrollable clear of both.
 */
const CHATGPT_COMPOSER_INSET = 320;

export function bottomInset(context: ReturnType<App["getHostContext"]>, chatGpt: boolean) {
  const reported = context?.safeAreaInsets?.bottom ?? 0;
  return chatGpt && context?.displayMode === "fullscreen" ? Math.max(reported, CHATGPT_COMPOSER_INSET) : reported;
}

/** Exposes what the host covers at the bottom as `--host-inset-bottom` for the widget styles. */
export function useHostInsets(app: App | null | undefined) {
  useEffect(() => {
    if (!app) return;
    const sync = () =>
      document.documentElement.style.setProperty(
        "--host-inset-bottom",
        `${bottomInset(app.getHostContext(), "openai" in window)}px`,
      );
    sync();
    app.addEventListener("hostcontextchanged", sync);
    return () => app.removeEventListener("hostcontextchanged", sync);
  }, [app]);
}
