import { seriesRpc, library } from "@/lib/media-library/service";
import { albumCommand, albumRequests } from "@/lib/media-series/albums";
import { dayAgent } from "@/lib/media-series/day-store";
import { dayPlan, resize, newPlan } from "@/lib/media-series/days";
import { filterPhotos } from "@/lib/media-series/sources";

jest.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        mediaCaptionRequest: {
          deleteMany: jest.fn(),
          aggregate: async () => ({ _sum: { count: 0 } }),
          create: jest.fn(),
        },
      }),
  },
}));
jest.mock("@/lib/billing/subscriptions", () => ({ lockUserForQuota: jest.fn() }));
jest.mock("@/lib/features", () => ({}));
jest.mock("@/lib/photo-video/access", () => ({}));
jest.mock("@/lib/partner/protocol", () => ({ LinkError: class extends Error {} }));
jest.mock("@/lib/workspaces/access", () => ({}));
jest.mock("@/lib/workspaces/connections", () => ({}));
jest.mock("@/lib/media-library/usage", () => ({}));
jest.mock("@/lib/media-library/service", () => ({ library: jest.fn(), seriesRpc: jest.fn() }));

const section = { id: "post", photos: [{ id: "old", key: "old" }] };
const album = { series: true, version: 3, sections: [section] };
const input = {
  action: "replace",
  albumId: "draft",
  version: 3,
  sectionId: "post",
  assetIds: ["next", "old"],
} as const;
test("editing one post preserves order and forwards the workspace and version", async () => {
  (seriesRpc as jest.Mock).mockResolvedValue(album);
  await albumCommand("u", "team", { ...input, assetIds: [...input.assetIds] });
  expect(seriesRpc).toHaveBeenLastCalledWith("u", { ...input, action: "replaceSeriesPhotos" }, "team");
  expect(albumRequests.some((schema) => schema.safeParse({ ...input, assetIds: ["a", "a"] }).success)).toBe(false);
});
test("stale, moved and non-series targets cannot be replaced", async () => {
  for (const data of [
    { ...album, version: 4 },
    { ...album, sections: [] },
    { ...album, series: false },
  ]) {
    (seriesRpc as jest.Mock).mockReset().mockResolvedValue(data);
    await expect(albumCommand("u", null, { ...input, assetIds: ["next"] })).rejects.toThrow();
    expect(seriesRpc).toHaveBeenCalledTimes(1);
  }
});
test("a brief searches the connected album and cannot inject photos from another album", async () => {
  (library as jest.Mock).mockResolvedValue({ ids: ["photo:blue", "photo:foreign"] });
  const list = {
    sections: [
      {
        id: "s",
        photos: [
          { id: "photo:blue", key: "x" },
          { id: "photo:red", key: "y" },
        ],
      },
    ],
  };
  const result = await filterPhotos(
    "u",
    { albumId: "photo:trip", order: "ordered", size: 3, query: "blue trains" },
    list,
    null,
  );
  expect(library).toHaveBeenCalledWith(
    "u",
    { action: "discover", albumId: "photo:trip", mode: "search", query: "blue trains" },
    null,
  );
  expect(result.sections[0].photos.map((p) => p.id)).toEqual(["photo:blue"]);
});

test("linked assistant requests pass only the active album and ordered picks, then verify every returned ID", async () => {
  const plan = dayPlan.parse({
    name: "Japan",
    albumId: "photo:trip",
    zone: "UTC",
    size: 2,
    accountIds: [],
    action: "schedule",
    rows: [
      {
        at: "2030-01-02T10:00:00.000Z",
        format: "photos",
        caption: "",
        assetIds: [],
        motion: "zoom_in",
        crop: "original",
        privacy: "private",
      },
    ],
  });
  const request = { action: "dayAgent" as const, plan, prompt: "Pick the castle", previous: [], focus: 1 };
  const rpc = seriesRpc as jest.Mock;
  const source = { sections: [{ id: "s", photos: [{ id: "photo:a", key: "k" }] }] };
  rpc
    .mockReset()
    .mockResolvedValueOnce({ answer: "Selected.", groups: [["photo:a"]] })
    .mockResolvedValueOnce(source);
  expect(await dayAgent("u", null, request)).toMatchObject({ plan: { rows: [{ assetIds: ["photo:a"] }] } });
  expect(rpc).toHaveBeenNthCalledWith(
    1,
    "u",
    {
      action: "selectDays",
      albumId: "photo:trip",
      size: 2,
      groups: [[]],
      focus: 1,
      prompt: "Pick the castle",
      previous: [],
    },
    null,
  );
  rpc.mockResolvedValueOnce({ answer: "Selected.", groups: [["photo:other"]] }).mockResolvedValueOnce(source);
  await expect(dayAgent("u", null, request)).rejects.toThrow("Choose visible");
});

it("removes days 6 through 15 rather than leaving empty rows and keeps settings when deleting the middle", async () => {
  const plan = resize(newPlan("Trip", "photo:trip", "UTC", "2030-01-02T10:00:00.000Z", [["photo:a"]], false), 15);
  plan.rows[4].caption = "San Francisco";
  const request = {
    action: "dayAgent" as const,
    plan,
    prompt: "Delete days 6–15",
    previous: [],
    focus: 1,
    allowDayRemoval: true,
  };
  const source = { sections: [{ id: "s", photos: [{ id: "photo:a", key: "k" }] }] };
  const rpc = seriesRpc as jest.Mock;
  const groups = [["photo:a"], [], [], [], []];
  rpc.mockReset().mockResolvedValueOnce({ answer: "Kept five days.", groups }).mockResolvedValueOnce(source);
  const five = await dayAgent("u", null, request);
  expect(five.plan.rows).toEqual(plan.rows.slice(0, 5));
  const deleted = { answer: "Done", groups: [["photo:a"], []], sourceDays: [1, 5] };
  rpc.mockResolvedValueOnce(deleted).mockResolvedValueOnce(source);
  const two = await dayAgent("u", null, { ...request, plan: five.plan, prompt: "Remove days 2-4" });
  expect(two.plan.rows).toEqual([plan.rows[0], plan.rows[4]]);
  rpc.mockResolvedValueOnce(deleted);
  await expect(dayAgent("u", null, { ...request, allowDayRemoval: false })).rejects.toThrow("cannot be removed");
});
