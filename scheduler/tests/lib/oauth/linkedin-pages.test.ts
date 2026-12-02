import { fetchLinkedInPages } from "@/lib/oauth/linkedin-pages";

const fetchMock = jest.fn();
const approved = { status: { "com.linkedin.organization.Approved": {} } };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const acl = (id: string, state = "APPROVED") => ({ organization: `urn:li:organization:${id}`, state });

beforeEach(() => {
  jest.resetAllMocks();
  global.fetch = fetchMock as typeof fetch;
});

it("paginates, deduplicates Pages, and checks organic publishing permission", async () => {
  fetchMock
    .mockResolvedValueOnce(
      response({
        elements: [acl("1"), acl("1")],
        paging: { count: 2, links: [{ rel: "next", href: "https://attacker.example" }] },
      }),
    )
    .mockResolvedValueOnce(response({ elements: [acl("2"), acl("3", "REVOKED")], paging: { count: 10 } }))
    .mockResolvedValueOnce(response(approved))
    .mockResolvedValueOnce(
      response({
        localizedName: "Company",
        vanityName: "company",
        logoV2: { "original~": { elements: [{ identifiers: [{ identifier: "https://media.licdn.com/logo.jpg" }] }] } },
      }),
    )
    .mockResolvedValueOnce(response({ status: { "com.linkedin.organization.Denied": {} } }));
  await expect(fetchLinkedInPages("token", "member")).resolves.toEqual([
    {
      id: "urn:li:organization:1",
      name: "Company",
      username: "company",
      profilePicture: "https://media.licdn.com/logo.jpg",
    },
  ]);
  expect(fetchMock.mock.calls[1][0]).toContain("start=2");
  expect(fetchMock.mock.calls[2][0]).toContain("ORGANIC_SHARE_CREATE");
  expect(fetchMock.mock.calls.every(([url]) => url.startsWith("https://api.linkedin.com/"))).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(5);
});

it("accepts organizationTarget and a Page with no logo", async () => {
  fetchMock
    .mockResolvedValueOnce(response({ elements: [{ organizationTarget: "urn:li:organization:2", state: "APPROVED" }] }))
    .mockResolvedValueOnce(response(approved))
    .mockResolvedValueOnce(response({ name: { localized: { en_US: "Company" } } }));
  await expect(fetchLinkedInPages("token", "member")).resolves.toMatchObject([
    { name: "Company", profilePicture: null },
  ]);
});

it("returns no Pages when no approved memberships exist", async () => {
  fetchMock.mockResolvedValueOnce(response({ elements: [] }));
  await expect(fetchLinkedInPages("token", "member")).resolves.toEqual([]);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("reports permission failures without reflecting provider secrets", async () => {
  fetchMock.mockResolvedValueOnce(response({ token: "secret" }, 403));
  await expect(fetchLinkedInPages("token", "member")).rejects.toThrow("Reconnect and grant Page access");
});

it("keeps an authorized Page when another Page lookup fails", async () => {
  fetchMock
    .mockResolvedValueOnce(response({ elements: [acl("1"), acl("2")] }))
    .mockResolvedValueOnce(response({}, 404))
    .mockResolvedValueOnce(response(approved))
    .mockResolvedValueOnce(response({ localizedName: "Company" }));
  await expect(fetchLinkedInPages("token", "member")).resolves.toMatchObject([{ id: "urn:li:organization:2" }]);
});

it("uses the public organization profile when the publishing role cannot read administrator fields", async () => {
  fetchMock
    .mockResolvedValueOnce(response({ elements: [acl("2")] }))
    .mockResolvedValueOnce(response(approved))
    .mockResolvedValueOnce(response({}, 403))
    .mockResolvedValueOnce(response({ results: { "2": { localizedName: "Editorial" } } }));
  await expect(fetchLinkedInPages("token", "member")).resolves.toMatchObject([{ name: "Editorial" }]);
  expect(fetchMock.mock.calls[3][0]).toContain("organizationsLookup?ids=List(2)");
});
