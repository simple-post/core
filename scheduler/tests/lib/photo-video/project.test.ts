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
  expect(() => changeVideoProject(project, { order: Array.from({ length: 6 }).fill(project.shots[0].id) })).toThrow();
  expect(() => changeVideoProject(project, { secondsPerPhoto: 6 })).toThrow();
});
