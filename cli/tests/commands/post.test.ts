import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { CLI_ROOT, createCliTestEnv, makeTempHome } from "../helpers.js";

const CLI_VERSION = (JSON.parse(readFileSync(path.join(CLI_ROOT, "package.json"), "utf8")) as { version: string })
  .version;

async function runCli(args: string[]): Promise<{ stderr: string; stdout: string }> {
  const home = await makeTempHome();
  return await new Promise((resolve, reject) => {
    const child = spawn("node", ["bin/run.js", ...args], {
      cwd: CLI_ROOT,
      env: createCliTestEnv(home),
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve({ stderr, stdout });
      } else {
        reject(new Error(stderr || `${args.join(" ")} failed with exit code ${code}`));
      }
    });
  });
}

describe("post command", () => {
  it.each([
    ["account", "add", "youtube"],
    ["post", "--account", "x:main", "--account", "youtube:channel", "--text", "Mixed post"],
    ["post", "--post-json", JSON.stringify({ platforms: ["youtube"], content: { text: "test" } })],
  ])("rejects YouTube from %s before connecting or posting", async (...args) => {
    await expect(runCli(args)).rejects.toThrow("YOUTUBE_NOT_SUPPORTED");
  });

  it("renders help for the post command", async () => {
    const { stdout } = await runCli(["post", "--help"]);

    expect(stdout).toContain("--account");
    expect(stdout).toContain("--app-account-id");
    expect(stdout).toContain("--tiktok-auto-add-music");
    expect(stdout).toContain("--tiktok-publish-mode");
    expect(stdout).not.toContain("--platforms");
    expect(stdout).not.toContain("--prepare-media");
  });

  it("keeps root help on the top-level command", async () => {
    const { stdout } = await runCli(["--help"]);

    expect(stdout).toContain("USAGE");
    expect(stdout).toContain("$ simplepost [COMMAND]");
    expect(stdout).toContain("account");
    expect(stdout).toContain("post");
    expect(stdout).toContain("setup");
    expect(stdout).not.toContain("--account");
  });

  it("reports a fresh install through the status command", async () => {
    const { stdout } = await runCli(["status"]);

    expect(stdout).toContain("SimplePost CLI status");
    expect(stdout).toContain("not connected");
    expect(stdout).toContain("Secret storage: not configured");
  });
});

describe("version flags", () => {
  it.each(["-v", "--version"])("prints only the package version for %s", async (flag) => {
    const { stderr, stdout } = await runCli([flag]);

    expect(stderr).toBe("");
    expect(stdout).toBe(`${CLI_VERSION}\n`);
  });
});
