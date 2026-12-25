import type { Batch } from "@/lib/media-series/plan";
import type { MediaFile } from "@/types";

/**
 * Messages between /video-editor and the web view of the iOS and Android apps.
 * Released apps depend on these shapes, so only add optional fields.
 */
export type AppVideoRequest =
  /** Photos of a draft. Without photos the editor lets people choose them. */
  | { kind: "post"; media: MediaFile[] }
  | { kind: "series"; rows: Batch[]; index: number; items: { id: string; name: string }[] };

export type AppVideoReply =
  | { type: "ready" }
  | { type: "close" }
  | { type: "post"; media: MediaFile[]; schedule: boolean }
  | { type: "series"; rows: Batch[] };

type AppWindow = {
  /** iOS script message handler. */
  webkit?: { messageHandlers?: { simplepostVideo?: { postMessage: (message: string) => void } } };
  /** Android JavaScript interface. */
  SimplePostVideoHost?: { postMessage: (message: string) => void };
  /** The app calls this after the "ready" message. */
  simplepostVideo?: { open: (request: AppVideoRequest) => void };
};

export function appVideoHost() {
  const page = window as unknown as AppWindow;
  const target = page.webkit?.messageHandlers?.simplepostVideo ?? page.SimplePostVideoHost;
  if (!target) return null;
  return {
    send: (message: AppVideoReply) => target.postMessage(JSON.stringify(message)),
    receive(open: (request: AppVideoRequest) => void) {
      page.simplepostVideo = { open };
      return () => {
        delete page.simplepostVideo;
      };
    },
  };
}
