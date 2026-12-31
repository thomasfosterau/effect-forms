import { recommended } from "@effect/tsgo/oxlint-presets";
import effect from "@enfect/oxlint";
import { defineConfig } from "vite-plus";
import eslintPluginSvelte from "eslint-plugin-svelte";

// eslint-plugin-svelte's `recommended` rules. oxlint lints only the `<script>`
// blocks, so its template rules never fire.
const svelteRecommended = Object.assign(
  {},
  ...eslintPluginSvelte.configs.recommended.flatMap((config) =>
    config.name === "svelte:recommended:rules" ? [config.rules] : [],
  ),
);

export default defineConfig({
  // Format with fixes, lint without: a type-aware autofix at commit time would
  // make the commit differ from the tree that was verified.
  staged: {
    "*.{js,ts,css,json,md}": [
      "vp check --fix --no-lint",
      "vp check --no-fmt --no-error-on-unmatched-pattern",
    ],
  },

  /** `vp fmt` / `vp check` (Oxfmt) */
  fmt: {
    ignorePatterns: ["**/dist/**", "**/docs/**", "**/coverage/**"],
  },

  /** `vp lint` / `vp check` (Oxlint, with `@enfect/oxlint` and `@effect/tsgo`'s Effect rule sets) */
  lint: {
    ignorePatterns: ["**/dist/**", "**/docs/**", "**/coverage/**", "**/node_modules/**"],
    extends: [recommended, effect.configs.recommended],
    plugins: ["eslint", "typescript", "unicorn", "oxc", "import", "promise", "vitest", "jsdoc"],
    categories: {
      correctness: "error",
      suspicious: "error",
      perf: "error",
    },
    rules: {
      "effect/prefer-namespace-imports": "error",
      "effect/casting-awareness": "error",
      "effect/prefer-option-over-null": "error",
      "effect/no-unknown-parameters": "error",
      "effect/no-unknown-returns": "error",
      "effect/no-unsafe-dictionary-type": "error",

      "vite-plus/prefer-vite-plus-imports": "error",
      ...svelteRecommended,

      "typescript/no-unsafe-type-assertion": "error",
      "effecttsgo/any-unknown-in-error-context": "error",
      "effecttsgo/unsafe-effect-type-assertion": "error",
      "typescript/no-unnecessary-type-parameters": "error",
      "typescript/no-generated-empty-object-type": "error",

      "eslint/no-underscore-dangle": "error",
      "vitest/require-mock-type-parameters": "error",
      // `@effect/vitest`'s testers are test blocks too.
      "vitest/no-standalone-expect": [
        "error",
        { additionalTestBlockFunctions: ["it.effect", "it.live"] },
      ],
    },
    overrides: [
      {
        files: [
          "scripts/bundle-budgets.ts",
          "scripts/pure-calls.ts",
          "scripts/verify-release-artifact.ts",
        ],
        rules: {
          "effect/avoid-direct-json": "off",
          "effect/avoid-native-fetch": "off",
          "effect/avoid-native-object-helpers": "off",
          "effect/avoid-node-imports": "off",
          "effect/avoid-process-env": "off",
          "effect/avoid-sync-fs": "off",
          "effect/avoid-try-catch": "off",
          "effect/avoid-untagged-errors": "off",
          "effect/casting-awareness": "off",
          "effect/imperative-loops": "off",
          "effect/no-length-comparison": "off",
          "effect/no-runtime-typeof": "off",
          "effect/no-unsafe-dictionary-type": "off",
          "effect/prefer-array-match": "off",
          "effect/prefer-effect-is": "off",
          "effect/prefer-option-over-null": "off",
          "effect/use-command-executor-service": "off",
          "effect/use-console-service": "off",
          "effect/use-filesystem-service": "off",
          "effect/use-path-service": "off",
          "typescript/no-unsafe-type-assertion": "off",
        },
      },
      // `@effect/vitest` marks `it` / `layer` unstable.
      {
        files: ["**/tests/**"],
        rules: {
          "effecttsgo/unstable-api-usage": "off",
        },
      },
      // The store's default submit is an Effect `HttpClient` over
      // `FetchHttpClient.layer`, and `effect/http/*` is marked unstable.
      {
        files: ["packages/svelte/src/FormStore.svelte.ts"],
        rules: {
          "effecttsgo/unstable-api-usage": "off",
        },
      },
      // `detachedData` claims `A` back from `$state.snapshot`, whose
      // `Snapshot<A>` can't be related to a generic `A` (`// SAFETY:` at the site).
      {
        files: ["packages/svelte/src/DetachedData.svelte.ts"],
        rules: {
          "typescript/no-unsafe-type-assertion": "off",
          "effect/casting-awareness": "off",
        },
      },
      // `redactSensitive` walks a form state's generic `data` as the untyped
      // `FormValue` tree it is and claims `A` back (`// SAFETY:` at the site).
      {
        files: ["packages/svelte/src/kit/Redact.ts"],
        rules: {
          "typescript/no-unsafe-type-assertion": "off",
          "effect/casting-awareness": "off",
        },
      },
      // Wire shapes and literal values. `FormErrors`, `InputConstraints` and
      // `TaintedFields` are plain-JSON trees whose index signatures must
      // admit `undefined` (an absent key); an `Option` is not JSON.
      // `FormLeaf` is the `null` / `undefined` an input or a posted body holds
      // for a blank, and `ProbeInput` the literal `null` / `undefined` a probe
      // feeds a field schema: values, not absence.
      {
        files: [
          "packages/forms/src/Errors.ts",
          "packages/forms/src/Constraints.ts",
          "packages/forms/src/Path.ts",
          "packages/forms/src/Command.ts",
          "packages/forms/src/Tainted.ts",
        ],
        rules: {
          "effect/prefer-option-over-null": "off",
        },
      },
    ],
    // tsrs reads each file's nearest tsconfig.json; packages/svelte's maps
    // the core to `src/`, so `vp check` needs no `dist/`.
    options: {
      typeAware: true,
      typeCheck: true,
      denyWarnings: true,
    },
    jsPlugins: [
      {
        name: "vite-plus",
        specifier: "vite-plus/oxlint-plugin",
      },
      {
        name: "svelte",
        specifier: "eslint-plugin-svelte",
      },
    ],
  },

  run: {
    cache: true,
    tasks: {
      // A `from: "dependencies"` edge does not traverse the root's own
      // devDependencies, so a new package adds itself to each list here.
      check: {
        command: "tsc -p tsconfig.json",
        dependsOn: [
          "@thomasfosterau/effect-forms#check",
          "@thomasfosterau/effect-forms-svelte#check",
        ],
        cache: false,
      },
      // The core's examples compile and run; the bindings' are SvelteKit
      // sketches, so their docgen only parses them for the API reference.
      docgen: {
        command: "echo 'docgen: every example compiled and ran'",
        dependsOn: [
          "@thomasfosterau/effect-forms#docgen",
          "@thomasfosterau/effect-forms-svelte#docgen",
        ],
        cache: false,
      },
      ci: {
        command:
          "vp check && vp run check && vp run test:coverage && vp run -r build && vp run bundle:budgets && vp run docgen && pnpm audit --audit-level high",
        cache: false,
      },
      // The `latest` CI leg: only what runs on Node, so the Node-independent
      // gates run once (create's docs/testing.md).
      "ci:node": {
        command: "vp run test:coverage && vp run -r build",
        cache: false,
      },
      // What each public entry costs an app, against bundle-budgets.json:
      // fails when one outgrows its budget or stops tree-shaking. `-- --write`
      // resets the budgets to today's sizes plus 10%.
      "bundle:budgets": {
        command: "node scripts/bundle-budgets.ts",
        dependsOn: [
          "@thomasfosterau/effect-forms#build",
          "@thomasfosterau/effect-forms-svelte#build",
        ],
        cache: false,
      },
      // One Istanbul map over every package, which `fallow audit` reads.
      "test:coverage": {
        command: "vp test run --coverage",
        dependsOn: [
          "@thomasfosterau/effect-forms#build",
          "@thomasfosterau/effect-forms-svelte#build",
        ],
        cache: false,
      },
      fallow: {
        command: "vp exec fallow --summary",
        cache: false,
      },
      // Run by the pre-commit hook.
      "fallow:audit": {
        command: "vp exec fallow audit --base origin/trunk --quiet",
        dependsOn: ["test:coverage"],
        cache: false,
      },
      // alchemy.run.ts, the repository's GitHub settings. Owner-run: it needs
      // an admin GitHub token and the state store's Cloudflare credentials.
      "github:plan": { command: "alchemy plan alchemy.run.ts --stage github", cache: false },
      "github:deploy": { command: "alchemy deploy alchemy.run.ts --stage github", cache: false },
      // The publish job's script (.github/workflows/release.yml): pnpm
      // publishes each public package whose version isn't on npm yet, in
      // dependency order, under OIDC trusted publishing; then `changeset
      // git-tag` tags each untagged version and reports the tags to
      // `changesets/action` through `CHANGESETS_OUTPUT`, which pushes them and
      // creates the GitHub releases. A failed publish stops before tagging; a
      // re-run publishes only what is missing. Uncached, so it sees the job's
      // full environment, OIDC request variables included.
      release: {
        command: [
          "vp pm publish -r --access public --no-git-checks -- --ignore-scripts",
          "changeset git-tag",
        ],
        dependsOn: [
          "@thomasfosterau/effect-forms#build",
          "@thomasfosterau/effect-forms-svelte#build",
        ],
        cache: false,
      },
      "release:tag": {
        command: "changeset git-tag",
        cache: false,
      },
      // What `release` would publish, without publishing or tagging.
      "release:dry-run": {
        command: "vp pm publish -r --access public --dry-run --no-git-checks -- --ignore-scripts",
        dependsOn: [
          "@thomasfosterau/effect-forms#build",
          "@thomasfosterau/effect-forms-svelte#build",
        ],
        cache: false,
      },
      "changeset:version": {
        command: "changeset version && vp fmt && pnpm install --lockfile-only",
        cache: false,
      },
    },
  },

  test: {
    projects: ["packages/*/vite.config.ts"],
    coverage: {
      provider: "istanbul",
      reporter: ["text-summary", "json-summary", "json"],
      reportsDirectory: "./coverage",
      include: ["packages/*/src/**/*.ts"],
      exclude: [
        "**/*.d.ts",
        // The rune store is compiled and exercised by
        // packages/svelte/tests/FormStore.svelte.test.ts; its size would dominate the pure-module floors.
        "packages/svelte/src/FormStore.svelte.ts",
      ],
      thresholds: {
        "packages/forms/src/**": { statements: 90, branches: 85, functions: 90, lines: 90 },
        "packages/svelte/src/**": { statements: 80, branches: 80, functions: 80, lines: 80 },
      },
    },
  },
});
