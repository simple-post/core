import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import http from "node:http";
import { promisify } from "node:util";

import { CLI_ROOT, createCliTestEnv, getExpectedCliPaths, makeTempHome } from "../helpers.js";

import type { AddressInfo } from "node:net";

it("opens a hosted browser handoff without forwarding Google credentials or accepting local writes", async () => {
  const home = await makeTempHome();
  const env = { ...createCliTestEnv(home), GOOGLE_BUSINESS_ACCESS_TOKEN: "test-provider-token" };
  const paths = getExpectedCliPaths(home);
  const hits: { url?: string; authorization?: string; payload: string }[] = [];
  const server = http.createServer(async (req, res) => {
    let payload = "";
    for await (const chunk of req) payload += chunk;
    hits.push({ url: req.url, authorization: req.headers.authorization, payload });
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        url: "https://app.example.org/googlebusiness#code",
        expiresAt: "2099-01-01T10:00:00Z",
        requiresUserAction: true,
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    await fs.mkdir(paths.configDir, { recursive: true });
    await fs.writeFile(
      paths.configFile,
      JSON.stringify({
        schemaVersion: 1,
        storage: { backend: "file-plain" },
        scheduler: { url, userId: "u1", connectedAt: "2026-01-01T00:00:00.000Z" },
      }),
    );
    await fs.writeFile(
      paths.plainSecretsFile,
      JSON.stringify({ schemaVersion: 1, secrets: { "scheduler-token": { token: "test-cli-token" } } }),
    );
    const run = (...args: string[]) =>
      promisify(execFile)(process.execPath, ["bin/run.js", "googlebusiness", ...args, "--json"], {
        cwd: CLI_ROOT,
        env,
      });
    const output = await run("publish", "--text", "Open Saturday", "--button", "CALL");
    expect(JSON.parse(output.stdout)).toMatchObject({ requiresUserAction: true });
    expect(hits[0].url).toBe("/api/v1/googlebusiness");
    expect(hits[0].authorization).toBe("Bearer test-cli-token");
    expect(JSON.parse(hits[0].payload)).toEqual({
      action: "publish",
      update: { summary: "Open Saturday", callToAction: { actionType: "CALL" } },
    });
    await run("reviews");
    expect(JSON.stringify(hits)).not.toContain("test-provider-token");
    await expect(run("publish", "--text", "Hello", "--confirm")).rejects.toThrow();
    await expect(
      run("publish", "--local", "--text", "Hello", "--account-id", "1", "--location-id", "2"),
    ).rejects.toThrow();
    expect(hits).toHaveLength(2);
  } finally {
    server.close();
    await fs.rm(home, { recursive: true, force: true });
  }
}, 30_000);
