import { renderToStaticMarkup } from "react-dom/server";

import McpDocsPage from "@/app/mcp-docs/page";

jest.mock("@/lib/i18n/request-copy", () => ({ getUiCopy: async () => ({ copy: (text: string) => text }) }));
jest.mock("@/lib/mcp/config", () => ({ getMcpResourceUrl: () => "https://example.com/mcp" }));

it("distinguishes available analytics from web-only YouTube features", async () => {
  const html = renderToStaticMarkup(await McpDocsPage());
  const [capabilities, limits] = html.split("What it cannot do");
  expect(capabilities).toMatch(/analytics for supported accounts/i);
  expect(limits).toContain("YouTube");
  expect(limits).not.toContain("Read analytics or previous social media posts");
});
