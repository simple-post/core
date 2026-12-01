import { POST } from "@/app/api/partner-link/manage/route";
import { metadata } from "@/app/partner-connection/page";

jest.mock("@/components/login-form", () => ({ LoginForm: () => null }));
jest.mock("@/lib/partner/connection", () => ({}));
jest.mock("@/lib/partner/local", () => ({ ownOrigin: () => "https://post.example" }));
jest.mock("@/lib/partner/session", () => ({}));

it("preserves the origin of native connection forms and rejects an opaque origin", async () => {
  expect(metadata.referrer).toBe("same-origin");
  const response = await POST(
    new Request("https://post.example/api/partner-link/manage", { method: "POST", headers: { Origin: "null" } }),
  );
  expect(response.status).toBe(403);
});
