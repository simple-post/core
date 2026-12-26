import { test, expect } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { checkCliIdentities, runCli } from "../src/adapters/cli.js";
import { account, config, json, serve } from "./helpers.js";

const x = account({ id: "app-x", cliAlias: "main" });
const telegram = account({ id: "app-chat", cliAlias: "chat" });
const targets = [
  { platform: "x", account: x, iface: "cli-local" },
  { platform: "x", account: x, iface: "cli-app" },
  { platform: "telegram", account: telegram, iface: "cli-app" },
] as const;

test("one CLI discovery checks all selected targets without exposing stored account details", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "discovery-"));
  let requests = 0;
  let telegramId = telegram.id;
  const server = await serve((req, res) => {
    requests++;
    expect(req.method).toBe("GET");
    expect(req.url).toBe("/api/v1/accounts");
    json(res, {
      accounts: [
        { platform: "x", id: x.id },
        { platform: "telegram", id: telegramId },
        { platform: "youtube", id: "unsupported" },
      ],
    });
  });
  const cfg = config({ cliConfigDir: dir, baseUrl: server.url });
  try {
    await writeFile(
      path.join(dir, "config.json"),
      JSON.stringify({
        schemaVersion: 1,
        storage: { backend: "file-plain" },
        scheduler: { url: server.url, userId: cfg.userId, connectedAt: "2026-01-01" },
        x: {
          accounts: [
            {
              alias: "main",
              userId: x.platformAccountId,
              secretRef: "private-ref",
              connectedAt: "2026-01-01",
              updatedAt: "2026-01-01",
              settings: { note: "private" },
            },
          ],
        },
      }),
    );
    await writeFile(
      path.join(dir, "secrets.json"),
      JSON.stringify({ schemaVersion: 1, secrets: { "scheduler-token": { token: "offline" } } }),
    );
    await checkCliIdentities(cfg, [...targets]);
    expect(requests).toBe(1);
    const listed = await runCli(cfg, ["account", "--json"]);
    expect(JSON.parse(listed.stdout)).toEqual([
      { platform: "x", source: "local", target: "x:main" },
      { platform: "telegram", source: "app", target: "app-chat" },
      { platform: "x", source: "app", target: "app-x" },
    ]);
    telegramId = "app-chat-2";
    await expect(checkCliIdentities(cfg, [...targets])).rejects.toThrow("discovery failed for telegram");
    const count = requests;
    await expect(checkCliIdentities({ ...cfg, userId: "other" }, [...targets])).rejects.toThrow(
      "scheduler user or URL",
    );
    await expect(
      checkCliIdentities(cfg, [{ ...targets[0], account: { ...x, platformAccountId: "other" } }, targets[1]]),
    ).rejects.toThrow("alias identity");
    expect(requests).toBe(count);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("only an older CLI without --json falls back to platform commands", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "discovery-legacy-"));
  const file = path.join(dir, "cli.cjs");
  const cfg = config({ cliConfigDir: dir, cliCommand: file });
  try {
    await writeFile(
      path.join(dir, "config.json"),
      JSON.stringify({ scheduler: { url: cfg.baseUrl, userId: cfg.userId } }),
    );
    const app = [targets[1], targets[2]];
    const legacy = 'console.log(process.argv[3] === "x" ? "app-x" : "app-chat");';
    await writeFile(
      file,
      'if(process.argv[3] === "--json"){console.error("Nonexistent flag: --json");process.exit(2);}' + legacy,
    );
    await checkCliIdentities(cfg, app);
    for (const invalid of [
      "not json",
      "[]",
      JSON.stringify([
        { platform: "x", source: "local", target: "app-x" },
        { platform: "telegram", source: "app", target: "app-chat" },
      ]),
      JSON.stringify([
        { platform: "telegram", source: "app", target: "app-x" },
        { platform: "x", source: "app", target: "app-chat" },
      ]),
    ]) {
      await writeFile(
        file,
        'if(process.argv[3] === "--json") console.log(' + JSON.stringify(invalid) + "); else " + legacy,
      );
      await expect(checkCliIdentities(cfg, app)).rejects.toThrow("CLI account discovery");
    }
    await writeFile(file, 'if(process.argv[3] === "--json") process.exit(1);' + legacy);
    await expect(checkCliIdentities(cfg, app)).rejects.toThrow("CLI account discovery failed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
