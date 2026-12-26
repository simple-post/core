import { connectApi, rememberTeamAccounts } from "@/mcp-ui/api-bridge";
import { fetch } from "@/mcp-ui/api-fetch";
import { callTool } from "@/mcp-ui/extensions/host";

jest.mock("@/mcp-ui/extensions/host", () => ({ callTool: jest.fn(), hostFileUpload: jest.fn() }));

const read = async (url: string) => {
  const response = await fetch(url);
  return response.json();
};
const app = {} as Parameters<typeof connectApi>[0];
let launch = { features: ["BIGBANG"], trial: null, hostedBilling: true } as never;
let disconnect: () => void;
beforeEach(() => {
  jest.mocked(callTool).mockReset();
  disconnect = connectApi(app, () => launch);
});
afterEach(() => disconnect());

it("answers feature checks from the latest workspace without a tool call", async () => {
  await expect(read("/api/v1/features")).resolves.toEqual({ features: ["BIGBANG"] });
  launch = { features: [], hostedBilling: true } as never;
  await expect(read("/api/v1/features")).resolves.toEqual({ features: [] });
  expect(callTool).not.toHaveBeenCalled();
});

it("reads and saves the slot timezone through the settings tool", async () => {
  launch = { preferences: { timeZone: "Asia/Tokyo", timeZoneConfirmed: true } } as never;
  await expect(read("/api/v1/publishing-preferences")).resolves.toEqual({
    timeZone: "Asia/Tokyo",
    timeZoneConfirmed: true,
  });
  jest.mocked(callTool).mockResolvedValue({});
  await fetch("/api/v1/publishing-preferences", {
    method: "PATCH",
    body: JSON.stringify({ timeZone: "Europe/Berlin" }),
  });
  expect(callTool).toHaveBeenCalledWith(app, "update_simplepost_settings", { set: { timeZone: "Europe/Berlin" } });
});

it("maps the next-slot request onto the MCP tool", async () => {
  jest.mocked(callTool).mockResolvedValue({ platforms: [] });
  const response = await fetch(
    "/api/v1/posting-slots/next?accountIds=a,b&categoryId=c&timeZone=Asia%2FTokyo&sharedTime=1&workspace=team",
  );
  expect(response.ok).toBe(true);
  expect(callTool).toHaveBeenCalledWith(app, "get_next_posting_slots", {
    workspaceId: "team",
    accountIds: ["a", "b"],
    categoryId: "c",
    timeZone: "Asia/Tokyo",
    excludePostId: undefined,
    after: undefined,
    sharedTime: true,
  });
});

it("passes the body and path ID of a write", async () => {
  jest.mocked(callTool).mockResolvedValue({ category: { id: "c" } });
  await fetch("/api/v1/categories/c", { method: "PATCH", body: JSON.stringify({ paused: true }) });
  expect(callTool).toHaveBeenCalledWith(app, "update_post_category", { paused: true, categoryId: "c" });
});

it("looks up people to tag through the gated MCP tool", async () => {
  jest.mocked(callTool).mockResolvedValue({ candidates: [] });
  const body = JSON.stringify({ query: "alex", mode: "exact", workspaceId: "team" });
  await fetch("/api/v1/accounts/a/mention-candidates", { method: "POST", body });
  const input = { accountId: "a", query: "alex", mode: "exact", workspaceId: "team" };
  expect(callTool).toHaveBeenCalledWith(app, "lookup_mention_candidates", input);
});

it("reports a failed tool the way the REST route does", async () => {
  jest.mocked(callTool).mockRejectedValue(new Error("Category not found"));
  const response = await fetch("/api/v1/categories/c", { method: "DELETE" });
  expect(response.ok).toBe(false);
  await expect(response.json()).resolves.toEqual({ error: "Category not found" });
});

it("rejects an unknown endpoint and any call while disconnected", async () => {
  await expect(fetch("/api/v1/unknown")).resolves.toMatchObject({ status: 404 });
  disconnect();
  await expect(fetch("/api/v1/features")).rejects.toThrow("not connected");
});

it("keeps team accounts separate from Personal ones", async () => {
  rememberTeamAccounts({ id: "team", accounts: [{ id: "t", platform: "x", updatedAt: "now" }] } as never);
  await expect(read("/api/v1/accounts?workspace=team")).resolves.toEqual({
    accounts: [{ id: "t", platform: "x", email: null, scope: null }],
  });
  jest.mocked(callTool).mockResolvedValue({ accounts: [{ accountId: "p", platform: "x" }] });
  const personal = await read("/api/v1/accounts");
  expect(personal.accounts).toMatchObject([{ id: "p", platform: "x", profilePicture: null, scope: null }]);
});
