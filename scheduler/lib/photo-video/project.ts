import {
  FPS,
  MAX_SHOTS,
  aspectRatios,
  captionStyles,
  createShot,
  totalFrames,
  videoProjectSchema,
} from "@simple-post/video-core";
import { z } from "zod";

export const photoLimit = MAX_SHOTS;
export const durationLimit = 30;
export const photoBytes = 8 * 1024 * 1024;
export const normalizedPhotoBytes = 1024 * 1024;

export const filesSchema = z.object({
  download_url: z.string().url(),
  file_id: z.string().min(1),
  mime_type: z.string().optional(),
  file_name: z.string().optional(),
});

const seconds = z.number().min(0.5).max(15);
export const settingsSchema = z.object({
  title: z.string().trim().min(1).max(150).optional(),
  aspectRatio: z.enum(aspectRatios).optional(),
  secondsPerPhoto: seconds.optional(),
  captions: z
    .array(z.string().max(300))
    .max(photoLimit)
    .optional()
    .describe("On-screen captions in the final shot order, starting at the first shot."),
  motion: z
    .enum([
      "parallax",
      "parallax_left",
      "parallax_right",
      "parallax_diagonal",
      "parallax_diagonal_back",
      "still",
      "zoom_in",
      "zoom_out",
      "pan_left",
      "pan_right",
      "pan_up",
      "pan_down",
    ])
    .optional(),
  captionStyle: z.enum(captionStyles).optional(),
  lama: z
    .boolean()
    .optional()
    .describe("Use LaMa to refine parallax edges and reconstruct hidden backgrounds. Adds processing time."),
  parallaxIntensity: z.number().min(0.01).max(0.5).optional(),
  order: z
    .array(z.string())
    .min(1)
    .max(photoLimit)
    .optional()
    .describe("Shot IDs in the desired order. Include all shots."),
  shots: z
    .array(
      z.object({
        id: z.string(),
        caption: z.string().max(300).optional(),
        lama: z.boolean().optional(),
        captionStyle: z.enum(captionStyles).optional(),
        seconds: seconds.optional(),
      }),
    )
    .max(photoLimit)
    .optional(),
});

export const assetSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
  name: z.string().max(180),
  url: z.string().url().max(4096),
  kind: z.literal("audio").optional(),
});
export const assetsSchema = z.array(assetSchema);
export const outputSchema = z.object({ url: z.string().url(), size: z.number(), revision: z.number() });

export const hostedProjectSchema = videoProjectSchema.refine(
  (project) => totalFrames(project) <= durationLimit * FPS,
  "Use up to 30 seconds on hosted renders.",
);

type VideoProject = z.infer<typeof hostedProjectSchema>;
type Motion = NonNullable<z.infer<typeof settingsSchema>["motion"]>;
const parallaxDirections: Partial<Record<Motion, VideoProject["shots"][number]["direction"]>> = {
  parallax: "right",
  parallax_right: "right",
  parallax_left: "left",
  parallax_diagonal: "diagonal-forward",
  parallax_diagonal_back: "diagonal-back",
};

export function changeVideoProject(project: VideoProject, settings: z.infer<typeof settingsSchema>): VideoProject {
  const shotMap = new Map(project.shots.map((shot) => [shot.id, shot]));
  const order = settings.order ?? [...shotMap.keys()];
  if (new Set(order).size !== shotMap.size || order.length !== shotMap.size || order.some((id) => !shotMap.has(id))) {
    throw new Error("Provide each current shot ID exactly once to reorder the photos.");
  }
  const edits = new Map(settings.shots?.map((edit) => [edit.id, edit]));
  if (edits.size !== (settings.shots?.length ?? 0) || [...edits.keys()].some((id) => !shotMap.has(id))) {
    throw new Error("Each shot edit must refer to a different shot in this project.");
  }
  if ((settings.captions?.length ?? 0) > order.length) throw new Error("There are more captions than shots.");
  const shots = order.map((id, index) => {
    const shot = shotMap.get(id)!;
    const edit = edits.get(id);
    const duration = edit?.seconds ?? settings.secondsPerPhoto;
    const motion = settings.motion;
    const caption = edit?.caption ?? settings.captions?.[index];
    const captionStyle = edit?.captionStyle ?? settings.captionStyle;
    return {
      ...shot,
      ...(duration !== undefined && { frames: Math.round(duration * FPS) }),
      ...(caption !== undefined && { caption }),
      ...(captionStyle !== undefined && { captionStyle }),
      ...((edit?.lama ?? settings.lama) !== undefined && { lama: edit?.lama ?? settings.lama }),
      ...(settings.parallaxIntensity !== undefined && { intensity: settings.parallaxIntensity }),
      ...(motion && {
        direction: parallaxDirections[motion] ?? "still",
        zoom:
          motion === "zoom_in" || motion === "zoom_out"
            ? { direction: motion === "zoom_in" ? "in" : "out", amount: 0.1 }
            : undefined,
        pan: motion.startsWith("pan_")
          ? { direction: z.enum(["left", "right", "up", "down"]).parse(motion.slice(4)), amount: 0.1 }
          : undefined,
      }),
    };
  });
  return hostedProjectSchema.parse({
    ...project,
    name: settings.title ?? project.name,
    aspectRatio: settings.aspectRatio ?? project.aspectRatio,
    shots,
  });
}

export function makeVideoProject(assets: z.infer<typeof assetsSchema>, settings: z.infer<typeof settingsSchema>) {
  return changeVideoProject(
    {
      schemaVersion: 1,
      aspectRatio: "9:16",
      name: "Photo video",
      shots: assets.map(({ id }, index) => createShot(`shot-${index + 1}`, id)),
    },
    settings,
  );
}
