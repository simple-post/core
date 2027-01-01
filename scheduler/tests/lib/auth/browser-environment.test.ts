import { execFileSync } from "node:child_process";

// Import the installed dependency in a fresh process, before any server
// imports can populate the module cache or mask the browser lookup.
it.each(["{}", "{env:{}}", "{env:{get:()=> 'production',toObject:()=>({NODE_ENV:'production'})}}"])(
  "loads the auth environment with a browser Deno global of %s",
  (deno) => {
    const value = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      const host = globalThis.process;
      globalThis.process = undefined;
      globalThis.Deno = ${deno};
      try {
        const { ENV } = await import("@better-auth/core/env");
        host.stdout.write(ENV.NODE_ENV);
      } finally { globalThis.process = host; }
    `,
      ],
      { encoding: "utf8" },
    );
    expect(value).toBe(deno.includes("production") ? "production" : "development");
  },
);
