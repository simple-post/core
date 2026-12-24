export function videoEndpoint(name: "depth" | "voiceover") {
  const workspace = new URLSearchParams(window.location.search).get("workspace");
  return "/api/v1/video/" + name + (workspace ? "?workspace=" + encodeURIComponent(workspace) : "");
}
import type { useUiCopy } from "@/lib/i18n/use-ui-copy";

import type { VideoHost } from "@simple-post/video-editor";

export function depthPreview(
  sourceUrl: (id: string) => string,
  depthUrls: Map<string, string>,
  copy: ReturnType<typeof useUiCopy>["copy"],
): NonNullable<VideoHost["prepareDepth"]> {
  return async (assetId, signal, progress, lama) => {
    const key = JSON.stringify([assetId, !!lama]);
    signal.throwIfAborted();
    const cached = depthUrls.get(key);
    if (cached) return cached;
    progress(copy("Preparing depth map") + (lama ? " · LaMa" : ""));
    const source = await fetch(sourceUrl(assetId), { signal });
    if (!source.ok) throw new Error(copy("Could not read the selected photo."));
    const photo = await source.blob();
    const endpoint = new URL(videoEndpoint("depth"), window.location.origin);
    if (lama) endpoint.searchParams.set("lama", "1");
    let depth = await fetch(endpoint, { method: "POST", body: photo, signal });
    for (let retry = 0; depth.status === 429 && retry < (lama ? 60 : 20); retry += 1) {
      await depth.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      depth = await fetch(endpoint, { method: "POST", body: photo, signal });
    }
    if (!depth.ok) {
      const problem = await depth.json().catch(() => null);
      throw new Error(problem?.error || copy("Could not prepare the depth map."));
    }
    const png = await depth.blob();
    signal.throwIfAborted();
    const prepared = depthUrls.get(key);
    if (prepared) return prepared;
    const url = URL.createObjectURL(png);
    depthUrls.set(key, url);
    return url;
  };
}
