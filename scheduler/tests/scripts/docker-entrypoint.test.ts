import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const entrypoint = path.resolve(__dirname, "../../scripts/docker-entrypoint.mjs");

it("resolves the actual installed Prisma CLI from the scheduler workspace", () => {
  const require = createRequire(entrypoint);
  expect(existsSync(require.resolve("prisma/build/index.js"))).toBe(true);
  expect(existsSync(require.resolve("next/dist/bin/next"))).toBe(true);
});

it.each([
  ["hoisted", 0, "prod"],
  ["hoisted", 7, "dev"],
  ["workspace", 0, "dev"],
  ["workspace", 7, "prod"],
] as const)("starts correctly with %s dependencies and migration exit %i in %s", (layout, migrationExit, profile) => {
  const directory = mkdtempSync(path.join(tmpdir(), "simplepost-entrypoint-"));
  try {
    const work = path.join(directory, "scheduler");
    mkdirSync(work);
    const dependencies =
      layout === "workspace" ? path.join(work, "node_modules") : path.join(directory, "node_modules");
    mkdirSync(path.join(dependencies, "prisma/build"), { recursive: true });
    mkdirSync(path.join(directory, "node_modules/next/dist/bin"), { recursive: true });
    writeFileSync(
      path.join(dependencies, "prisma/package.json"),
      JSON.stringify({ name: "prisma", exports: { "./build/index.js": "./build/index.js" } }),
    );
    writeFileSync(
      path.join(dependencies, "prisma/build/index.js"),
      `console.log("migration:" + process.argv.slice(2).join(" ")); process.exit(${migrationExit});`,
    );
    writeFileSync(
      path.join(directory, "node_modules/next/dist/bin/next"),
      `const assert = require("node:assert/strict");
      const env = process.env;
      const profile = require(process.cwd() + "/storage.json")[env.APP_ENV];
      assert.equal(env.S3_STORAGE_REGION, profile.S3_STORAGE_REGION);
      assert.equal(env.S3_STORAGE_BASE_URL, profile.S3_STORAGE_BASE_URL);
      assert.equal(env.S3_STORAGE_BUCKET, profile.S3_STORAGE_BUCKET ?? "fixture-prod");
      assert.equal(env.S3_STORAGE_ENDPOINT, profile.S3_STORAGE_ENDPOINT ?? "https://storage.example.org");
      console.log("next:" + process.argv.slice(2).join(" "));`,
    );
    writeFileSync(path.join(work, "docker-entrypoint.mjs"), readFileSync(entrypoint, "utf8"));
    writeFileSync(
      path.join(work, "startup.cjs"),
      readFileSync(path.resolve(__dirname, "../../lib/config/startup.cjs")),
    );
    writeFileSync(
      path.join(work, "storage.json"),
      readFileSync(path.resolve(__dirname, "../../lib/config/storage.json")),
    );
    const result = spawnSync(process.execPath, ["docker-entrypoint.mjs"], {
      cwd: work,
      env: {
        APP_ENV: profile,
        NODE_ENV: "test",
        BETTER_AUTH_SECRET: "x".repeat(32),
        SCHEDULER_ENCRYPTION_KEY: "x".repeat(32),
        SCHEDULED_POST_DISPATCH_SECRET: "fixture",
        RESEND_API_KEY: "fixture",
        STRIPE_SECRET_KEY: profile === "prod" ? "sk_live_dummy" : "sk_test_dummy",
        ...(profile === "prod"
          ? { S3_STORAGE_BUCKET: "fixture-prod", S3_STORAGE_ENDPOINT: "https://storage.example.org" }
          : {}),
        STRIPE_WEBHOOK_SECRET: "whsec_dummy",
        S3_STORAGE_ACCESS_KEY_ID: "fixture",
        S3_STORAGE_SECRET_ACCESS_KEY: "fixture",
        DATABASE_URL: "postgresql://localhost/fixture",
      },
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(migrationExit);
    expect(result.stdout).toContain("migration:migrate deploy --schema prisma/schema.prisma");
    if (migrationExit === 0) expect(result.stdout).toContain("next:start");
    else expect(result.stdout).not.toContain("next:start");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
