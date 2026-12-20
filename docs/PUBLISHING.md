# Publishing

[Changesets](https://github.com/changesets/changesets) manages versions and changelogs for `@thomasfosterau/effect-forms` and `@thomasfosterau/effect-forms-svelte`; publishing is npm trusted publishing (OIDC) from the protected `release` environment. There is no `NPM_TOKEN`.

## Release flow

1. A PR with a changeset merges into `trunk`.
2. The Release workflow ([release.yml](../.github/workflows/release.yml)) opens or updates the `chore: version packages` PR (`vp run changeset:version`), assigned to the owner.
3. Merging that PR runs three isolated jobs:
   - **Build** (`contents: read`, no `id-token`) installs with `--ignore-scripts` and no cache, runs the existing build/dist checks, and uses `changesets/action/pack` to emit tarballs plus `publish-plan.json` with SHA-256 integrity metadata. It publishes nothing unless the commit is the merge of the `chore: version packages` PR.
   - **Publish** (the protected `release` environment, `contents: read` and `id-token: write`) installs nothing, downloads the artifact into a fresh temporary directory, verifies every tarball and its package name/version, then publishes those exact tarballs with `vp pm publish --ignore-scripts`.
   - **Tag** (`contents: write`, no `id-token`) runs only after publishing succeeds and pushes the Changesets tags and GitHub releases.

`release` is an uncached task (`cache: false`), so `vp run` passes it the job's full environment, including the OIDC request variables and `CHANGESETS_OUTPUT`. `.changeset/config.json` sets `"format": false` because Changesets would otherwise run Vite+'s IDE-only `oxfmt` shim; `changeset:version` runs `vp fmt` instead.

The release jobs install with `--ignore-scripts` and set `pnpm_config_verify_deps_before_run: "false"`, so no dependency script runs in a job holding `id-token: write`.

## Version coupling

`effect-forms-svelte` depends on the core through `workspace:^`, published as `^<version>`, so a consumer's single core satisfies both. `updateInternalDependencies: "patch"` bumps the bindings whenever the core is bumped; the two are not `fixed`, so their versions may diverge.

## One-time owner setup

1. Settings → Actions → General: allow GitHub Actions to create and approve pull requests.
2. On npmjs.com, for each package: Settings → Trusted Publisher → GitHub Actions, repository `thomasfosterau/effect-forms`, workflow `release.yml`, environment `release`. A new package's first version must be published by hand once before a trusted publisher can be added: from a clean `trunk` as `thomasfosterau`, `vp install --frozen-lockfile`, `vp run release:dry-run`, then `vp run release`, then `git push origin --tags` (never from a package directory).
3. Environments → `release`: deployments from `trunk` only; the owner as a required reviewer.
