import { changeVideoProject, makeVideoProject } from "@/lib/photo-video/project";

const assets = Array.from({ length: 6 }, (_, index) => ({ id: `photo-${index + 1}`, url: "", name: "" }));

it("applies prompt edits by shot ID and preserves the other captions", () => {
  const project = makeVideoProject(assets, { captions: ["Before", "After"] });
  const order = project.shots.map(({ id }) => id).reverse();
  const next = changeVideoProject(project, {
    order,
    shots: [{ id: order[0], seconds: 3, caption: "Opening" }],
  });
  expect(next.shots.map(({ assetId }) => assetId)).toEqual(assets.map(({ id }) => id).reverse());
  expect(next.shots[0]).toMatchObject({ frames: 90, caption: "Opening" });
  expect(next.shots.at(-1)).toMatchObject({ frames: 60, caption: "Before" });
  expect(project.shots[0].caption).toBe("Before");
});

it("rejects duplicated shot IDs and projects above the hosted duration limit", () => {
  const project = makeVideoProject(assets, {});
  expect(() => changeVideoProject(project, { order: assets.map(() => project.shots[0].id) })).toThrow();
  expect(() => changeVideoProject(project, { secondsPerPhoto: 6 })).toThrow();
});

it("defaults hosted videos to parallax and edits the motion and depth intensity by prompt", () => {
  const project = makeVideoProject(assets, {});
  expect(project.shots[0]).toMatchObject({ direction: "right", intensity: 0.105 });
  const reverse = changeVideoProject(project, { motion: "parallax_diagonal_back", parallaxIntensity: 0.08 });
  expect(reverse.shots[0]).toMatchObject({ direction: "diagonal-back", intensity: 0.08 });
  const zoom = changeVideoProject(reverse, { motion: "zoom_in" });
  expect(zoom.shots[0]).toMatchObject({ direction: "still", zoom: { direction: "in" } });
  const still = changeVideoProject(zoom, { motion: "still" });
  expect(still.shots[0].zoom).toBeUndefined();
});

it("preserves the LaMa selection across edits and supports per-shot overrides", () => {
  const project = makeVideoProject(assets, {});
  expect(project.shots[0].lama).toBeUndefined();
  const next = changeVideoProject(project, { lama: true, shots: [{ id: project.shots[1].id, lama: false }] });
  const edited = changeVideoProject(next, { parallaxIntensity: 0.22 });
  expect(edited.shots.map((s) => s.lama)).toEqual([true, false, true, true, true, true]);
});
