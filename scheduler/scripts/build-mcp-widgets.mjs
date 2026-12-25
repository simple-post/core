import { copyFile, mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";

import { checkApiCoverage } from "./mcp-api-coverage.mjs";

const { format } = await import("prettier");

const schedulerRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outdir = path.resolve(schedulerRoot, "public/mcp-widgets");
const generatedAssetsPath = path.resolve(schedulerRoot, "lib/mcp/ui/widget-assets.ts");
const entryPoints = {
  workspace: path.resolve(schedulerRoot, "mcp-ui/extensions/workspace.tsx"),
  "photo-video": path.resolve(schedulerRoot, "mcp-ui/extensions/photo-video.tsx"),
  "post-editor": path.resolve(schedulerRoot, "mcp-ui/extensions/post-editor.tsx"),
  schedule: path.resolve(schedulerRoot, "mcp-ui/schedule.tsx"),
  "post-preview": path.resolve(schedulerRoot, "mcp-ui/post-preview.tsx"),
};

// Web app modules a sandboxed widget cannot run, with the small adapter that replaces
// each. Everything else, including hooks, is bundled as is and reaches the server
// through mcp-ui/api-bridge.ts.
const adapter = (name) => path.resolve(schedulerRoot, "mcp-ui/adapters", name);
const nextAdapters = {
  "next/navigation": adapter("next-navigation.ts"),
  "next/link": adapter("next-link.ts"),
  "next/dynamic": adapter("next-dynamic.tsx"),
};
const moduleAdapters = {
  "lib/auth/auth-client.ts": adapter("auth-client.ts"),
  "lib/config/index.ts": adapter("config.ts"),
  "lib/pdf/pdf-worker.ts": adapter("pdf-worker.ts"),
  "components/account-avatar.tsx": adapter("account-avatar.tsx"),
  "components/create-video.tsx": adapter("create-video.ts"),
};

await mkdir(outdir, { recursive: true });
await Promise.all(
  ["Inter-OFL.txt", "JetBrains-Mono-OFL.txt"].map((name) =>
    copyFile(path.resolve(schedulerRoot, "mcp-ui/fonts", name), path.join(outdir, name)),
  ),
);
// English fallback is bundled in the translator. Fetch only the selected
// non-English locale, using the same immutable filenames as the widget code.
const catalogDirectory = path.resolve(schedulerRoot, "lib/i18n/messages");
const catalogFiles = await readdir(catalogDirectory);
const catalogEntries = catalogFiles
  .filter((name) => name.endsWith(".json") && name !== "en.json")
  .sort()
  .map((name) => ({ in: path.join(catalogDirectory, name), out: `locale-${name.slice(0, -5)}` }));
const catalogs = await build({
  plugins: [
    {
      name: "locale-module",
      setup(build) {
        build.onLoad({ filter: /\.json$/ }, async ({ path: source }) => {
          const main = JSON.parse(await readFile(source, "utf8"));
          const copy = await readFile(path.join(schedulerRoot, "lib/i18n/copy", path.basename(source)), "utf8")
            .then((text) => JSON.parse(text))
            .catch((error) => {
              if (error.code === "ENOENT") return {};
              throw error;
            });
          return { contents: `export default ${JSON.stringify({ ...main, ...copy })};`, loader: "js" };
        });
      },
    },
  ],
  entryPoints: catalogEntries,
  bundle: true,
  entryNames: "[name]-[hash]",
  outdir,
  format: "esm",
  target: "es2022",
  minify: true,
  logLevel: "warning",
  metafile: true,
});
const localeAssets = Object.fromEntries(
  Object.entries(catalogs.metafile.outputs).map(([filename, metadata]) => [
    path.basename(metadata.entryPoint, ".json"),
    path.basename(filename),
  ]),
);

// Keep previous immutable assets when building into an existing deployment artifact.
const result = await build({
  define: { __SIMPLEPOST_WIDGET_LOCALE_ASSETS__: JSON.stringify(localeAssets) },
  plugins: [
    {
      name: "shared-design-system",
      setup(build) {
        build.onResolve({ filter: /^next(?:\/|$)/ }, ({ path: imported, importer }) => {
          if (!nextAdapters[imported])
            throw new Error(`Widget UI has no adapter for ${imported}, imported from ${importer}`);
          return { path: nextAdapters[imported] };
        });
        // Matching the loaded file covers aliased and relative imports alike.
        build.onLoad({ filter: /\/(?:lib|components)\/.*\.tsx?$/ }, ({ path: file }) => {
          const name = path.relative(schedulerRoot, file);
          if (moduleAdapters[name])
            return {
              contents: `export * from ${JSON.stringify(moduleAdapters[name])};`,
              loader: "ts",
              resolveDir: schedulerRoot,
            };
          if (/^lib\/(?:config|api|auth|mcp)\//.test(name))
            throw new Error(`Widget UI must not import application services: ${name}`);
          return undefined;
        });
        build.onLoad({ filter: /design-system\.css$/ }, async ({ path: cssPath }) => {
          const output = await postcss([tailwind()]).process(await readFile(cssPath, "utf8"), { from: cssPath });
          return { contents: output.css, loader: "css", resolveDir: path.dirname(cssPath) };
        });
      },
    },
  ],
  inject: [path.resolve(schedulerRoot, "mcp-ui/api-fetch.ts")],
  entryPoints,
  bundle: true,
  splitting: true,
  entryNames: "[name]-[hash]",
  assetNames: "[name]-[hash]",
  outdir,
  format: "esm",
  platform: "browser",
  loader: { ".woff2": "file", ".webp": "dataurl" },
  target: "es2022",
  jsx: "automatic",
  sourcemap: false,
  minify: true,
  legalComments: "none",
  logLevel: "info",
  metafile: true,
});

await checkApiCoverage(
  schedulerRoot,
  Object.keys(result.metafile.inputs)
    .map((input) => path.relative(schedulerRoot, path.resolve(input)))
    .filter((input) => !moduleAdapters[input]),
);

const outputEntries = Object.entries(result.metafile.outputs);
const widgetAssets = Object.fromEntries(
  Object.entries(entryPoints).map(([name, entryPoint]) => {
    const scriptOutput = outputEntries.find(
      ([filename, metadata]) => filename.endsWith(".js") && path.resolve(metadata.entryPoint || "") === entryPoint,
    );
    const script = scriptOutput?.[0];
    const stylesheet = scriptOutput?.[1].cssBundle;

    if (!script || !stylesheet) {
      throw new Error(`Missing JavaScript or CSS output for ${name}`);
    }

    return [
      name,
      {
        script: path.basename(script),
        stylesheet: path.basename(stylesheet),
      },
    ];
  }),
);

const generatedModule = `// Generated by scripts/build-mcp-widgets.mjs. Do not edit manually.
export const WIDGET_ASSETS = ${JSON.stringify(widgetAssets, null, 2)} as const;

export const WIDGET_LOCALE_ASSETS = ${JSON.stringify(localeAssets, null, 2)} as const;

export type WidgetName = keyof typeof WIDGET_ASSETS;
`;

await writeFile(generatedAssetsPath, await format(generatedModule, { parser: "typescript" }));
