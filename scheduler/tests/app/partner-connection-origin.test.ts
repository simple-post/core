import { POST } from "@/app/api/partner-link/manage/route";
import { metadata } from "@/app/partner-connection/page";
import fr from "@/lib/i18n/server-messages/fr.json";

jest.mock("@/components/login-form", () => ({ LoginForm: () => null }));
jest.mock("@/lib/partner/connection", () => ({ currentConnection: async () => ({ id: "existing" }) }));
jest.mock("@/lib/partner/local", () => ({ ownOrigin: () => "https://post.example", checkKeyAccess: async () => {} }));
jest.mock("@/lib/partner/session", () => ({ sessionFor: async () => ({ user: { id: "pilot" } }) }));
jest.mock("@/lib/partner/protocol", () => ({ ...jest.requireActual("@/lib/partner/protocol"), pilot: () => true }));

it("preserves the origin of native connection forms and rejects an opaque origin", async () => {
  expect(metadata.referrer).toBe("same-origin");
  const response = await POST(
    new Request("https://post.example/api/partner-link/manage", { method: "POST", headers: { Origin: "null" } }),
  );
  expect(response.status).toBe(403);
});

it("localizes connection errors according to the saved language", async () => {
  const response = await POST(
    new Request("https://post.example/api/partner-link/manage", {
      method: "POST",
      headers: { Origin: "https://post.example", Cookie: "ui_locale=fr", "Accept-Language": "en" },
      body: new URLSearchParams({ action: "start" }),
    }),
  );
  expect(response.status).toBe(303);
  expect(new URL(response.headers.get("location")!).searchParams.get("error")).toBe(
    fr["Open your existing connection first."],
  );
});
