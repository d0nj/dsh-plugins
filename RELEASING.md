# Releasing

Two workflows run on a push to `main`:

- [`ci.yml`](.github/workflows/ci.yml) verifies every push and pull request: `cargo fmt --check` and clippy over the addon, `turbo run build:native build typecheck test check`, a `pnpm pack --dry-run` per package, and a check that the native tarball carries this runner's addon.
- [`publish.yml`](.github/workflows/publish.yml) builds the native addon on three runners, repeats the verification, then releases every changed package to npm and opens its GitHub release.

Both also run on `workflow_dispatch`. Keep the workflow filename `publish.yml`: it is the trusted publisher registered on npm.

## Versioning

Merge to `main`; Conventional Commits decide the release. Never edit a version by hand.

- `fix(...)` releases a patch, `feat(...)` a minor, a `BREAKING CHANGE:` footer a major.
- Scope a commit to the package directory (`feat(ui-custom): ...`). Only commits touching a package's files count for it, so one commit can release several packages.
- [`scripts/release.mjs`](scripts/release.mjs) runs semantic-release once per public package. Every package takes its commit scope from `semantic-release-monorepo`, except `@d0nj/dsh-native-tools`, which takes it from [`scripts/release-scope.mjs`](scripts/release-scope.mjs) because its sources sit outside the package directory: `crates/**`, `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` and `rustfmt.toml` release it too.
- Each package versions independently from its own `<name>@<version>` tag.
- Each release commits the `package.json` bump and its generated `CHANGELOG.md` back to `main` with a `chore(release): <name>@<version> [skip ci]` message; the tag names the package that released.
- A push touching only root files (docs, workflows, scripts) releases nothing, except the addon sources above, which release `@d0nj/dsh-native-tools`.
- A `publish.yml` run syncs its checkout to `origin/main` before it installs anything, so a run queued behind a later push releases the current tip instead of the superseded HEAD it was triggered at.
- Preview a push with `pnpm release:dry` and a `GITHUB_TOKEN` in the environment.

## Changelogs

Each package keeps its own `CHANGELOG.md`, written by `@semantic-release/changelog` from that package's commits. Do not edit a `CHANGELOG.md` by hand. A package with no earlier tag can get a thin or empty first entry, which is expected until it has a release to render.

The plugin list lives in [`release.config.mjs`](release.config.mjs), passed to semantic-release by [`scripts/release.mjs`](scripts/release.mjs) through `--extends`.

## The native addon

`@d0nj/dsh-native-tools` ships an N-API addon, built once per platform before any release.

| Runner | Platform | Destination |
|---|---|---|
| `ubuntu-latest` | linux-x64 | npm tarball |
| `windows-latest` | win32-x64 | npm tarball |
| `ubuntu-24.04-arm` | linux-arm64 | GitHub release asset only |

- macOS has no leg on either architecture: no macOS runner is provisioned, so darwin-arm64 and darwin-x64 build from source.
- Every leg builds with `DSH_NATIVE_WASM=1` and `cmake` on `PATH`. `turbo.json` carries `DSH_NATIVE_WASM` in `env` and `RUSTUP_HOME` in `passThroughEnv` for `build:native` and `test`.
- Artifact names separate the destinations: `native-<label>` for tarball platforms, `addon-<label>` for the asset-only one.
- The release job downloads both sets into `$RUNNER_TEMP/addons` with `merge-multiple: true`, then replaces `packages/native-tools/native/` with the two tarball platforms after `Verify`, so the linux addon that `Verify` rebuilds cannot duplicate the packed one.
- `Verify the tarball carries exactly linux-x64 and win32-x64` fails the run unless `pnpm pack --dry-run` lists a `.node` for linux-x64 and win32-x64, and fails again if it lists a `.node` for any other platform. It runs before `Release`.
- `Attach the addons to the native-tools release` uploads every `.node` in `$RUNNER_TEMP/addons` to the release whose tag points at `HEAD`, with `--clobber`, so a rerun is safe.

## First publish of a new package

npm authentication is OIDC trusted publishing only. There is no `NPM_TOKEN` secret: a static token is a standing credential that can leak, and OIDC issues a short-lived one per run.

A trusted publisher cannot make a first version live on its own. Use one of these, once per new package:

- Staged approve (current npm default). The trusted publisher stages the first version, npm publishes the public placeholder `0.0.0-stage`, and the real version stays hidden until a maintainer approves it with 2FA. Approve within two days of the trusted publisher's first use, or recreate the trusted publisher.

  ```bash
  npm stage list
  npm stage view <stage-id>
  npm stage approve <stage-id>
  ```

  The npmjs.com **Staged Packages** tab does the same.

- Manual publish, for an account whose trusted publisher still allows direct `npm publish`:

  ```bash
  npm login
  cd packages/native-tools
  pnpm build
  pnpm build:native
  Get-ChildItem native/*.node
  npm publish --access public
  cd ../..
  git tag @d0nj/dsh-native-tools@<published-version>
  git push origin @d0nj/dsh-native-tools@<published-version>
  ```

  The tag is required: semantic-release starts a package with no tag at `1.0.0`, so without it the next release collides with the version already on npm.

Run `npm view @d0nj/dsh-<name> version` to check which packages need this. A 404 on the package name means the first publish is outstanding; a staged first version shows as `0.0.0-stage` at `https://registry.npmjs.org/@d0nj%2F<name>/latest`.

## Before a manual publish

`packages/native-tools/native/` must hold exactly one `.node` per platform:

```bash
Get-ChildItem packages/native-tools/native/*.node   # PowerShell
ls packages/native-tools/native/*.node              # bash
```

`scripts/build-native.mjs` removes older hashed addons of the same platform on every run, including the "already built" path. A `.node` loaded by a running Host cannot be deleted on Windows; close the Harness and rerun `pnpm --filter @d0nj/dsh-native-tools build:native`, or delete the stale file by hand.

## Verifying a release

```bash
gh run list --branch main --limit 5
gh run watch <run-id> --exit-status
gh run view <run-id> --log-failed
gh release view '@d0nj/dsh-native-tools@<version>' --json assets
npm view @d0nj/dsh-<name> version
```

- Green CI and no release: the push changed no package that has a releasable commit.
- `Release failed for: <package>` while `npm view <package>` 404s: the first-publish step above is outstanding, not a defect in the workflow.
- Any other red step (prebuild, Verify, the packed-platform assertion, Attach) is a workflow defect to fix before the next push.
