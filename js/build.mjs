// esbuild for ssb. SST needs esbuild's plugin API, which only exists in JavaScript and Go.
// usage: node build.mjs <spec.json>    prints one JSON line: { errors, files, inputs, externals }
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const spec = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));

const NODE_BANNER = `
import { createRequire as topLevelCreateRequire } from 'module';
const require = topLevelCreateRequire(import.meta.url);
import { fileURLToPath as topLevelFileUrlToPath, URL as topLevelURL } from "url"
const __filename = topLevelFileUrlToPath(import.meta.url)
const __dirname = topLevelFileUrlToPath(new topLevelURL(".", import.meta.url))
`;

const TOP_LEVEL_IMPORT =
  'Your sst.config.ts has top level imports - this is not allowed. Move imports inside the function they are used and do a dynamic import: `const mod = await import("./mod")`';

// Matches SST byte for byte, so switching between sst and ssb doesn't redeploy every function.
const FUNCTION_BANNER = NODE_BANNER.trimStart();

// Bundles sst.config.ts, either to read `app()` (no globals) or to run it under Pulumi.
function programOptions() {
  const work = path.join(spec.root, ".sst");
  return {
    banner: { js: NODE_BANNER + spec.banner },
    mainFields: ["module", "main"],
    format: "esm",
    platform: "node",
    sourcemap: "linked",
    stdin: {
      contents: spec.code,
      resolveDir: spec.root,
      sourcefile: "eval.ts",
      loader: "ts",
    },
    nodePaths: [path.join(work, "platform", "node_modules")],
    plugins: [
      {
        name: "disallow-imports",
        setup(build) {
          if (spec.globals) return;
          build.onResolve({ filter: /.*/ }, (args) => {
            if (
              args.kind === "import-statement" &&
              path.basename(args.importer) === "sst.config.ts"
            )
              return { errors: [{ text: TOP_LEVEL_IMPORT }] };
          });
        },
      },
      {
        name: "inject-globals",
        setup(build) {
          build.onLoad({ filter: /\.(js|ts|jsx|tsx)$/ }, async (args) => {
            if (args.path.includes(".sst")) return;
            const contents = await fs.promises.readFile(args.path, "utf8");
            return { contents: `${spec.globals}\n${contents}`, loader: "default" };
          });
        },
      },
    ],
    external: [
      "@pulumi/*",
      "undici",
      "@pulumiverse/*",
      "@sst-provider/*",
      "@aws-sdk/*",
      "esbuild",
      "archiver",
      "glob",
      "vite",
    ],
    define: spec.define,
    inject: spec.inject ?? [],
    outfile: spec.outfile,
    bundle: true,
    metafile: true,
  };
}

const FUNCTION_TARGETS = {
  "nodejs24.x": "es2024",
  "nodejs22.x": "es2023",
  "nodejs20.x": "es2023",
  "nodejs18.x": "es2022",
  "nodejs16.x": "es2021",
  "nodejs14.x": "es2020",
  "nodejs12.x": "es2019",
};

function findUp(from, name) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) return file;
    if (dir === path.dirname(dir)) return undefined;
  }
}

// The `sst` package an app imports must match the CLI: the two share a wire format.
const versionCheck = {
  name: "sst-version-check",
  setup(build) {
    const seen = Symbol();
    build.onResolve({ filter: /^sst$/ }, async (args) => {
      if (args.pluginData === seen) return;
      const { path: _, pluginData: __, ...options } = args;
      const found = await build.resolve("sst", { ...options, pluginData: seen });
      if (found.errors.length > 0) return found;
      const manifest = findUp(path.dirname(found.path), "package.json");
      const { version } = JSON.parse(fs.readFileSync(manifest, "utf8"));
      if (version !== spec.version)
        return {
          errors: [
            {
              text: `The sst package your application is importing (${version}) does not match the sst cli version (${spec.version}). Make sure the version of sst in package.json is correct across your entire repo.`,
            },
          ],
        };
      // Only the path, as in SST: keeping `sideEffects` would tree-shake differently.
      return { path: found.path };
    });
  },
};

async function functionOptions() {
  const props = spec.properties ?? {};
  const custom = props.esbuild ?? {};
  const esm = props.format !== "cjs";
  const file = path.join(spec.out, esm ? "bundle.mjs" : "bundle.cjs");
  const extra = props.plugins
    ? (await import(pathToFileURL(path.resolve(props.plugins)))).default
    : [];
  const banner = props.banner ?? "";
  return {
    entryPoints: [spec.file],
    platform: "node",
    external: [
      "sharp",
      "pg-native",
      ...Object.keys(props.install ?? {}),
      ...(custom.external ?? []),
    ],
    loader: props.loader ?? {},
    keepNames: custom.keepNames ?? true,
    bundle: true,
    metafile: true,
    plugins: [versionCheck, ...extra],
    sourcemap: custom.sourcemap ?? "linked",
    format: esm ? "esm" : "cjs",
    target: custom.target ?? FUNCTION_TARGETS[spec.runtime],
    mainFields: custom.mainFields ?? (esm ? ["module", "main"] : ["main"]),
    conditions: custom.conditions,
    banner: { js: esm ? FUNCTION_BANNER + banner : banner },
    nodePaths: custom.nodePaths,
    define: custom.define,
    minify: props.minify === true,
    ...(props.splitting
      ? {
          splitting: true,
          outdir: path.dirname(file),
          outExtension: { ".js": ".mjs" },
          entryNames: "bundle",
        }
      : { outfile: file }),
  };
}

function describe(error) {
  const at = error.location;
  return at ? `${error.text} ${at.file}:${at.line}:${at.column}` : error.text;
}

const answer = { errors: [], files: [], inputs: [], externals: [] };
try {
  const options =
    spec.kind === "program" ? programOptions() : await functionOptions();
  const result = await esbuild.build({ ...options, logLevel: "silent" });
  answer.files = Object.keys(result.metafile.outputs).map((f) => path.resolve(f));
  // The user's own files: not packages, and not SST's components in .sst.
  answer.inputs = Object.keys(result.metafile.inputs)
    .map((f) => path.resolve(f))
    .filter((f) => !/[\\/](node_modules|\.sst)[\\/]/.test(f) && fs.existsSync(f));
  const externals = new Set();
  for (const input of Object.values(result.metafile.inputs))
    for (const item of input.imports)
      if (item.external) externals.add(item.path);
  answer.externals = [...externals];
} catch (error) {
  answer.errors = error.errors?.length
    ? error.errors.map(describe)
    : [error.message];
}
process.stdout.write(JSON.stringify(answer) + "\n");
