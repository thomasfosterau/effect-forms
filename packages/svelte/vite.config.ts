import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite-plus";
import { pureCalls } from "../../scripts/pure-calls.ts";

// Auto tracking minus pnpm's `.modules.yaml` churn, with the lockfile back so
// a dependency upgrade invalidates the cache.
const cacheInputs = [
  { auto: true },
  "!node_modules/**",
  "!coverage/**",
  { pattern: "!node_modules/**", base: "workspace" as const },
  { pattern: "pnpm-lock.yaml", base: "workspace" as const },
];

// The core is consumed through its `exports` (`dist/`), so build it first.
const siblingBuild = { task: "build", from: "dependencies" as const };

export default defineConfig(({ mode }) => ({
  run: {
    tasks: {
      build: {
        command: "vp pack",
        dependsOn: [siblingBuild],
        cache: { input: cacheInputs, output: ["dist/**"] },
      },
      "test:unit": {
        command: "vp test run",
        dependsOn: [siblingBuild],
        cache: { env: ["VITEST_MAX_WORKERS", "NODE_OPTIONS"], input: cacheInputs, output: [] },
      },
      check: {
        command:
          "tsc -p tsconfig.check.json && svelte-check --fail-on-warnings --tsconfig ./tsconfig.check.json",
        dependsOn: [siblingBuild],
        cache: { input: cacheInputs, output: [] },
      },
      // The API reference for GitHub Pages; examples are parsed, not compiled.
      docgen: {
        command: "docgen",
        dependsOn: [siblingBuild],
        cache: { input: [...cacheInputs, "!docs/**"], output: ["docs/**"] },
      },
    },
  },

  // `unbundle` keeps `FormStore.svelte.ts` as `.svelte.js` in `dist/`, so the
  // consumer's Svelte compiler processes its runes.
  pack: {
    entry: [
      "src/*.ts",
      "src/kit/*.ts",
      "!src/DetachedData.svelte.ts",
      "!src/ErrorFocus.ts",
      "!src/Remote.ts",
      "!src/Validity.ts",
      "!src/kit/RunCommand.ts",
      "!src/kit/Runtime.ts",
    ],
    // SvelteKit's virtual modules resolve only inside the consumer's
    // SvelteKit build; they are never bundled or resolved here.
    deps: {
      // tsdown <0.23 compatibility: resolve external dependency subpaths.
      // Remove to preserve subpath imports as written (the new default).
      // https://tsdown.dev/options/dependencies#deps-resolvedepsubpath
      resolveDepSubpath: true,
      neverBundle: [/^\$app\//],
    },
    format: ["esm"],
    platform: "neutral",
    unbundle: true,
    plugins: [pureCalls()],
    dts: true,
    sourcemap: true,
  },

  // Compiles the runes in `FormStore.svelte.ts` for its tests.
  plugins: [svelte()],

  // `$app/*` are SvelteKit virtuals: tests resolve them to stubs.
  resolve: {
    // Under Vitest, use Svelte's client runtime: the server build never runs
    // `$effect`.
    conditions: mode === "test" ? ["browser"] : [],
    alias: {
      "@thomasfosterau/effect-forms-svelte/kit": `${import.meta.dirname}/src/kit/index.ts`,
      "$app/forms": `${import.meta.dirname}/tests/kit/app-forms.stub.ts`,
      "$app/server": `${import.meta.dirname}/tests/kit/app-server.stub.ts`,
    },
  },

  test: {
    include: ["tests/**/*.test.ts"],
    // `app-server.stub.ts` runs SvelteKit's own remote forms, whose browser half
    // holds runes and imports modules only a SvelteKit build can resolve.
    server: { deps: { inline: [/@sveltejs\/kit/] } },
  },
}));
