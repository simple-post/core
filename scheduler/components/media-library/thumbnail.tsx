import { useEffect, useRef, useState } from "react";

import { decode } from "blurhash";
import { ImageOff } from "lucide-react";

import { useUiCopy } from "@/lib/i18n/use-ui-copy";

import type { Item } from "./client";

// Avoid decoding an entire album on first paint. Only draw hashes within a
// viewport of the visible grid, and skip thumbnails already in cache.
function Placeholder({ hash }: { hash: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        try {
          const ctx = canvas.getContext("2d");
          if (ctx) {
            const pixels = ctx.createImageData(24, 18);
            pixels.data.set(decode(hash, 24, 18));
            ctx.putImageData(pixels, 0, 0);
          }
        } catch {
          /* Old assets can have an incomplete hash. Keep the neutral background. */
        }
      },
      { rootMargin: "600px" },
    );
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [hash]);
  return <canvas aria-hidden ref={ref} width={24} height={18} className="absolute inset-0 size-full" />;
}
export function Thumbnail({ item }: { item: Item }) {
  const { copy } = useUiCopy();
  // The backend rotates URL signatures even when only AI status changed.
  const current = item.thumbnailUrl ?? undefined;
  const [loaded, remember] = useState<string>();
  const [failed, reject] = useState<string>();
  const src = loaded && loaded.split("?")[0] === current?.split("?")[0] ? loaded : current;
  const state = src && failed === src ? "error" : loaded && loaded === src ? "ready" : undefined;
  return (
    <>
      {!state && item.blurHash && <Placeholder hash={item.blurHash} />}
      {!state && !item.blurHash && <span className="absolute inset-0 bg-muted motion-safe:animate-pulse" />}
      {state === "error" ? (
        <ImageOff aria-label={copy("Preview unavailable")} className="mx-auto size-4 text-muted-foreground" />
      ) : (
        <img
          alt=""
          draggable={false}
          src={src}
          loading="lazy"
          decoding="async"
          onLoad={() => remember(src)}
          onError={() => {
            remember(undefined);
            reject(src);
          }}
          className={"pointer-events-none relative size-full object-contain " + (state ? "opacity-100" : "opacity-0")}
        />
      )}
    </>
  );
}
