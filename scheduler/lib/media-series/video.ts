import { FPS, totalFrames, type VideoProject } from "@simple-post/video-core";

import { hostedProjectSchema, makeVideoProject } from "@/lib/photo-video/project";

import type { Batch } from "./plan";

// The editor uses positional IDs. No client-supplied media URLs or project IDs
// are accepted by the series worker.
export const seriesCut = hostedProjectSchema.refine(
  (p) => !p.music && !p.voiceover && p.shots.every((shot, i) => shot.assetId === "photo-" + (i + 1)),
);

export function cutFor(row: Pick<Batch, "assetIds" | "motion" | "cut">) {
  const size = row.assetIds.length;
  if (row.cut) return fitCut(row.cut, size);
  return makeVideoProject(
    row.assetIds.map((_, i) => ({ id: "photo-" + (i + 1), name: "", url: "" })),
    { aspectRatio: "9:16", motion: row.motion, secondsPerPhoto: 2 },
  );
}

export function fitCut(project: VideoProject, size: number): VideoProject {
  return {
    ...project,
    shots: Array.from({ length: size }, (_, i) => ({
      ...project.shots[i % project.shots.length],
      id: "shot-" + (i + 1),
      assetId: "photo-" + (i + 1),
    })),
  };
}

export function saveCut(rows: Batch[], index: number, project: VideoProject, all: boolean) {
  const source = rows[index];
  const order = project.shots.map((shot) => source.assetIds[Number(shot.assetId.slice(6)) - 1]);
  if (order.length < 2 || order.some((id) => !id) || new Set(order).size !== order.length)
    throw new Error("Keep at least two different photos in the video and use each photo once.");
  const cut = fitCut(project, order.length);
  return rows.map((row, i) => {
    if (row.format !== "video" || (i !== index && !all)) return row;
    const assetIds = i === index ? order : row.assetIds;
    const next = fitCut(cut, assetIds.length);
    if (!seriesCut.safeParse(next).success)
      throw new Error("Check the project name and keep each video within 30 seconds. Check post " + (i + 1) + ".");
    return { ...row, assetIds, cut: next };
  });
}
export function videoLabel(row: Batch) {
  const cut = row.cut;
  const seconds = cut ? totalFrames(cut) / FPS : row.assetIds.length * 2;
  return "Video · " + (cut?.aspectRatio ?? "9:16") + " · " + Number(seconds.toFixed(1)) + "s";
}
