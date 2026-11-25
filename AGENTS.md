# omp-model-profiles

Standalone Oh My Pi extension for saving, editing, and applying named sets of model-role assignments through the `/profiles` terminal UI.

## Product behavior

The extension registers:

- `/profiles` — opens the profile manager in TUI mode.
- `Ctrl+Alt+P` — opens the same interface by default.

A profile is a named snapshot of exact OMP role-to-model selectors. Applying a profile replaces the complete explicit assignment set in the active OMP storage layer. Roles omitted from the profile are returned to Auto in that layer.

The active profile indicator is derived by comparing the current settings with each profile. No separate active-profile marker is persisted, so manual model-role changes cannot leave a stale active state.

## Project layout

- `src/index.ts` is the authored entrypoint: it registers the command and shortcut and opens the TUI.
- `src/profiles-dialog.ts` owns modes, keyboard actions, profile edits, model selection, and effort selection. `src/profiles-view.tsx` owns the retained nodes and terminal layout.
- `src/profile-store.ts` validates and persists the versioned YAML profile file.
- `src/apply-profile.ts` resolves selectors, updates the selected settings layer, flushes settings, and switches the active session model when required.
- `src/roles.ts` obtains ordered role IDs, display names, tags, and current assignments from OMP.
- `src/model-catalog.ts` selects and resolves role-scoped models; `src/model-selector.ts` interprets an effort suffix without rewriting the stored selector.
- `src/extension.js` is the compiled entrypoint OMP loads, built from `src/index.ts` by `scripts/build.ts`. It is a committed build artifact; do not edit it by hand.
- `test/` contains behavior-focused Bun tests and test settings helpers.
- `docs/` contains public documentation assets.
- `package.json` declares the compiled `src/extension.js` in `omp.extensions`.

Keep runtime extension code under `src/`. Keep tests, package metadata, and documentation at the repository root.

## Persistent data

Profiles are stored in `model-profiles.yml` under the active OMP agent directory returned by `getAgentDir()`. This makes profile storage follow the active OMP profile, XDG configuration, and `PI_CODING_AGENT_DIR`.

The file uses schema version 1:

```yaml
version: 1
profiles:
  - id: 00000000-0000-4000-8000-000000000000
    name: Example
    models:
      default: provider/model:high
    lastUsedAt: 1735689600000
```

Storage invariants:

- Preserve selector strings exactly, including thinking-level suffixes.
- Reject unknown schema keys, malformed IDs, duplicate names, and invalid timestamps.
- Treat a missing profile file as an empty store; do not create it until the first mutation.
- Serialize writes atomically with `replaceFileAtomically`.
- Hold `withFileLock` while checking and replacing the file.
- Abort if the on-disk bytes changed since the last load or successful write. Never silently overwrite another OMP session.
- Profile deletion does not revert already-applied OMP settings.

User profile data lives outside this repository. Relinking, upgrading, or reinstalling the extension must not delete or rewrite `model-profiles.yml` unless the user performs a profile mutation through the extension.

## OMP integration contracts

Supported host series: OMP 19.2.x; minimum and pinned development version: 19.2.0. Legacy OMP uses the extension's `v0.4.0` rollback tag, with the same schema v1 profile file.

Use these upstream APIs directly:

- `@oh-my-pi/pi-coding-agent/config/model-roles`
  - `getKnownRoleIds(settings)`
  - `getRoleInfo(role, settings)`
  - `roleCandidatePool(role, settings, registry)`
- `@oh-my-pi/pi-coding-agent/config/model-settings`
  - `cfgModelRoleStorage.get(settings)`
- `@oh-my-pi/pi-coding-agent/config/model-selector`
  - `parseModelString`
  - `splitUpstreamRouting`
- `@oh-my-pi/pi-coding-agent/config/settings`
  - `Settings.replaceModelRoles` and `Settings.previewModelRoles` for the selected layer
  - `Settings.flush`
- `@oh-my-pi/pi-coding-agent/modes/model-browser-source`
  - `createModelBrowserSource`
  - `resolveRoleValue(selector, models)`
- `@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser`
  - `buildBrowserItems`, `sortModelItems`, `buildSearchAffinity`, `ModelItemRanker`, `ModelSearchIndex`
- `@oh-my-pi/pi-coding-agent/thinking/levels` (inlined at build time)
  - `AUTO_THINKING`
  - `getThinkingLevelMetadata`
- `@oh-my-pi/pi-coding-agent/utils/atomic-file`
  - `replaceFileAtomically`
- `@oh-my-pi/pi-utils`
  - `getAgentDir`
  - `withFileLock`

Missing exports are compatibility failures. Do not add local fallback implementations that conceal an unsupported OMP version.

### Compiled entrypoint and host module graph

OMP loads `src/extension.js`, built from `src/index.ts` by `scripts/build.ts`. Authored source keeps importing the OMP APIs listed above directly; keep those imports as they are.

OMP 19.2 keeps the `@oh-my-pi/pi-tui` name but replaces the old component API. Keep its JSX runtime, theme, nodes and terminal widgets external. Do not import or bundle the private `/models` TSX screen.

The compiled host does not expose `@oh-my-pi/pi-coding-agent/thinking/levels`. The build inlines only that pinned upstream leaf and rewrites its internal `@oh-my-pi/pi-agent-core/thinking` import to the exposed agent-core root. Never copy the enum or the metadata table.

`scripts/build.ts` checks an explicit runtime import allowlist. Missing upstream source/exports must fail rather than silently falling back. When changing upstream APIs, check availability in the official binary with no extension dev dependencies present.

Role handling must remain dynamic:

- Never copy or maintain a built-in role enum in this extension.
- Include built-in roles, configured custom roles, cycle-order roles, model-tag roles, and profile-only roles.
- Resolve role labels and tags through `getRoleInfo`.
- Preserve profile-only roles even when the current OMP configuration no longer knows them.
- Build picker candidates and resolve profile selectors per role through `roleCandidatePool` and `createModelBrowserSource().resolveRoleValue`, never through `ctx.models` or another chat-only model list. This keeps image, speech, dictation, and future role model kinds working without a local kind map.
- Pass `ctx.modelRegistry` to the role model catalog; `ctx.models.list()` and `ctx.models.resolve()` only see chat models.

Settings handling:

- Use the host's live `Settings` instance exposed by the extension API. Do not create a second settings store.
- Respect `modelRoleStorage`: update either the global layer or the project layer selected by OMP.
- Treat a profile as a complete assignment set for that layer, not as a partial patch.
- Flush settings before reporting a successful apply.
- Resolve every non-empty selector before mutating settings, so an invalid profile cannot be partially applied.

## TUI behavior

The profile list and role details are separate focus panels. Preserve the controls documented in `README.md` and the footer shown by the dialog.

When changing the UI:

- Keep every mode within the supplied terminal width and height.
- Use OMP theme colors instead of hard-coded terminal colors.
- Keep active, focused, and selected states distinguishable.
- Preserve keyboard-only operation.
- Keep destructive actions behind confirmation.
- Surface storage, resolution, and settings failures in the dialog without closing it.
- Use OMP's native picker and input nodes, role-scoped model browser helpers, and thinking-effort metadata. Verify the two-panel and compact layouts in a real terminal; PTY success does not verify Tern's native view.

## Development workflow

1. Install dependencies from the repository root:

   ```sh
   bun install
   ```

2. Read the affected source and tests before editing. For OMP behavior, inspect the installed upstream API instead of assuming a contract.
3. Make the smallest complete change. Update every affected caller and remove code made obsolete by that change.
4. Add or update tests only for observable behavior, boundaries, state transitions, conflict handling, or real error paths. Do not test source text or implementation wiring.
5. Follow the required completion gate below: verify, commit, push, then update and smoke-test the local installation.

## Updating the user's OMP installation

### Linked checkout: current installation flow

This repository is installed with `omp plugin link .`, which links the working tree rather than copying it. After a local change, follow the required completion gate below; no pull or reinstall from GitHub is needed.

To update an existing linked checkout from upstream instead, run from the repository root:

```sh
git pull --ff-only
bun install
bun run build
omp plugin link .
omp plugin list --json
```

Start a fresh OMP process and open `/profiles` to confirm that the extension loads and stored profiles remain available. `/reload-plugins` is not sufficient to reload the compiled extension.

Notes:

- `bun install` is required when `package.json` or `bun.lock` changed and is safe to run for every update.
- `bun run build` regenerates `src/extension.js` from the current checkout. Run it after any source change; `bun run typecheck` also does this.
- `omp plugin link .` is idempotent. Run it after every update so manifest or entrypoint changes are reflected in the installation.
- `omp plugin list --json` must show exactly one enabled entry named `omp-model-profiles`, with `./src/extension.js` in `manifest.extensions`, pointing to the intended checkout.
- Do not copy source files into OMP's plugin directory manually. That creates version drift and bypasses the linked workflow.
- Do not delete `model-profiles.yml` during an update; it is user data and is not part of the checkout.

### Marketplace installation: future distribution flow

`omp plugin upgrade` upgrades marketplace-managed plugins, not linked checkouts. If this extension is published to an OMP marketplace, users should update it with:

```sh
omp plugin upgrade omp-model-profiles@<marketplace>
```

Use `--scope user` or `--scope project` only when a specific installation scope must be targeted. Reload plugins or restart OMP after the upgrade, then verify `/profiles`.

For the direct GitHub installation documented in `README.md`, reinstall the same source to update the user's installed copy:

```sh
omp plugin install github:MRGRD56/omp-model-profiles --force
```

Then reload plugins or restart OMP and verify `/profiles`. The GitHub shorthand is `github:user/repo`; do not add `@` before the GitHub username. Direct npm package syntax such as `@scope/package` requires a separately published npm package and must not be documented unless that package exists.

## Required completion gate

After every repository change, complete these steps in order unless the user explicitly requests otherwise:

1. If `package.json` or `bun.lock` changed, run `bun install`.
2. Run `bun run typecheck` and `bun test`; both must pass. The typecheck script rebuilds `src/extension.js`.
3. Commit the intended changes, including `src/extension.js` if regenerated.
4. Push the commit to the current branch's upstream without force. Do not stop at a local commit.
5. Update the local installation with `omp plugin link .` from the repository root.
6. Run `omp plugin list --json` and verify the enabled entry, repository link, and `./src/extension.js` manifest entrypoint.
7. Start a fresh OMP process, open `/profiles`, and smoke-test the behavior affected by the change.

The linked working tree is the installed extension, and OMP loads its committed `src/extension.js`. Rebuild that entrypoint after source edits instead of copying files into the plugin directory. Never maintain a separate copied build.
