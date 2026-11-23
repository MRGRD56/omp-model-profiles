# OMP Model Profiles

An [Oh My Pi](https://github.com/can1357/oh-my-pi) extension for saving and switching complete sets of model-role assignments from a terminal UI.

![Model Profiles TUI](docs/profiles-tui.png)

## Features

- Save the current model-role assignments as a named profile.
- Apply a complete profile in one action.
- Edit individual role assignments with OMP's model browser.
- Pick models OMP accepts for the role, including image, speech, and dictation models, and any model kind a future OMP release adds.
- Rename, duplicate, search, and delete profiles.
- Support built-in and custom OMP roles without maintaining a fixed role list.
- Respect OMP's global or project model-role storage mode.
- Detect concurrent profile-file changes instead of overwriting them.

## Requirements

- Oh My Pi 18.3.1 or newer

## Installation

Install the extension directly from GitHub:

```sh
omp plugin install github:MRGRD56/omp-model-profiles
```

Reload plugins in an active OMP session:

```text
/reload-plugins
```

Alternatively, restart OMP. Confirm the extension is enabled with:

```sh
omp plugin list --json
```

## Updating

This extension ships a prebuilt entrypoint (`src/extension.js`), so an installation never needs a build step. To update an existing installation to the current published source, reinstall it with `--force`:

```sh
omp plugin install github:MRGRD56/omp-model-profiles --force
```

Then reload plugins or restart OMP and verify `/profiles`. Stored profiles in `model-profiles.yml` are user data and are never removed or rewritten by an update.

## Usage

Open the interface with:

```text
/profiles
```

The default shortcut is `Ctrl+Alt+P`.

Opening the manager clears the screen before reading profiles. If loading takes longer than 600 ms, a loading indicator appears until the manager is ready. Press `Esc` or `Ctrl+C` to cancel while loading.

| Key | Action |
| --- | --- |
| `↑` / `↓` | Select a profile or role |
| `Enter` | Apply a profile or choose a model |
| `Tab` or `←` / `→` | Switch between profiles and role details |
| `n` | Create a profile from the current assignments |
| `Ctrl+N` | Duplicate the selected profile with the same model assignments |
| `e` | Rename the selected profile |
| `d` | Delete the selected profile |
| `/` | Search profiles |
| `Delete` | Set the selected role to Auto while choosing a model |
| `Esc` | Go back or close the interface |
| `Ctrl+C` | Close Model Profiles from any panel or nested screen |

`Ctrl+N` opens the same creation form with the original name filled in. Edit it to a unique name before saving. The new profile copies the selected profile’s assignments without changing the active OMP settings.

To change the shortcut, add this setting to the active OMP `config.yml`:

```yaml
modelProfilesExtension:
  keybindings:
    openProfiles: ctrl+alt+p
```

Profiles are stored in `model-profiles.yml` inside the active OMP agent directory. The file follows the active OMP profile and honors XDG and `PI_CODING_AGENT_DIR` configuration.

## Development

Compiled OMP 18.6.0 exposes only part of its `@oh-my-pi/*` package graph to extensions: package roots, the `pi-coding-agent` config/modes/utils subpaths, and the `pi-catalog` subpaths. `@oh-my-pi/pi-tui/thinking` and `@oh-my-pi/pi-tui/overlays/model-selector` are not exposed, and neither is `@oh-my-pi/pi-agent-core/thinking`.

The extension therefore ships a compiled entrypoint, `src/extension.js`, built from the authored source `src/index.ts` by `scripts/build.ts`:

- The two unavailable `pi-tui` modules are inlined from the installed upstream package.
- Their `@oh-my-pi/pi-agent-core/thinking` import is rewritten to the exposed `@oh-my-pi/pi-agent-core` root, which re-exports `ThinkingLevel`. No local copy of the enum is embedded.
- Every other host import stays external and is resolved by OMP at runtime, so the extension never bundles a second copy of the host runtime.
- Missing upstream source modules fail the build; typechecking verifies the APIs used by the authored source.

From the repository root:

```sh
bun install
bun run build      # regenerate src/extension.js
bun run typecheck  # builds first, then runs tsc --noEmit
bun test
```

`src/extension.js` is a committed build artifact and must be regenerated after any source change; do not edit it by hand. Since local development uses `omp plugin link .`, and the link resolves the manifest entrypoint `./src/extension.js`, rebuild and reload the extension after edits.

The compiled entrypoint has been smoke-tested in OMP 18.13.1: opening `/profiles`, navigating roles, selecting models and reasoning effort, and role-scoped selection for the `image` and `speech` roles. The role metadata APIs used for that filtering exist from OMP 18.3.1, the declared minimum.
