import { execFileSync } from "node:child_process";
import path from "node:path";

// Run the actual ESM config and Next's route matcher outside Jest's CommonJS runtime.
const pages = ["/", "/oauth/authorize?state=test", "/cli/authorize", "/mcp-docs", "/api-keys", "/shared-post"];
const resources = [
  "/mcp",
  "/mcp-ui/runtime.js",
  "/mcp-widgets/workspace.js",
  "/api/v1/media/pdf",
  "/_next/static/a.js",
];
const local = "http://localhost:3000/";
const headers: Record<string, Record<string, string>> = JSON.parse(
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import "next/dist/server/node-environment.js";
       import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server.js";
       import nextConfig from "./next.config.mjs";
       const result = {};
       for (const route of process.argv.slice(1)) {
         const url = new URL(route, "https://app.simplepost.social").href;
         const response = await unstable_getResponseFromNextConfig({ nextConfig, url });
         result[route] = Object.fromEntries(response.headers);
       }
       console.log(JSON.stringify(result));`,
      ...pages,
      ...resources,
      local,
    ],
    { cwd: path.resolve(__dirname, ".."), encoding: "utf8" },
  ),
);

it.each(pages)("protects the scheduler page at %s", (route) => {
  expect(headers[route]).toMatchObject({
    "strict-transport-security": "max-age=31536000",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "content-security-policy": "frame-ancestors 'none'",
  });
});

it("does not pin HTTPS on local development hosts", () => {
  expect(headers[local]["strict-transport-security"]).toBeUndefined();
});

it.each(resources)("leaves endpoint-specific policies intact for %s", (route) => {
  expect(headers[route]["content-security-policy"]).toBeUndefined();
  expect(headers[route]["x-frame-options"]).toBeUndefined();
});

it("keeps widget assets accessible to cross-origin hosts", () => {
  expect(headers["/mcp-widgets/workspace.js"]).toMatchObject({
    "access-control-allow-origin": "*",
    "cross-origin-resource-policy": "cross-origin",
  });
});
