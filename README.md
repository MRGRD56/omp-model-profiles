# OMP Model Profiles

An [Oh My Pi](https://github.com/can1357/oh-my-pi) extension for saving and switching complete sets of model-role assignments from a terminal UI.

![Model Profiles TUI](docs/profiles-tui.png)

## Features

- Save the current primary model assignments and ordered retry fallback chains for roles as a named profile.
- Apply a complete profile in one action.
- Edit primary and fallback models with a searchable OMP picker, and change their reasoning effort without reselecting the model.
- Pick models OMP accepts for the role, including image, speech, and dictation models, and any model kind a future OMP release adds.
- Rename, duplicate, search, and delete profiles.
- Support built-in and custom OMP roles without maintaining a fixed role list.
- Respect OMP's global or project model-role storage mode.
- Detect concurrent profile-file changes instead of overwriting them.

## Requirements

- OMP 19.2.x or 19.6.1 in terminal mode. Tern's native view is not verified.
- For an older OMP with the legacy TUI, use extension [v0.4.0](https://github.com/MRGRD56/omp-model-profiles/tree/v0.4.0).

## Installation

Install the extension directly from GitHub:

```sh
omp plugin install github:MRGRD56/omp-model-profiles
```

Restart OMP to load the extension. Confirm it is enabled with:

```sh
omp plugin list --json
```

## Updating

This extension ships a prebuilt entrypoint (`src/extension.js`), so an installation never needs a build step. To update an existing installation to the current published source, reinstall it with `--force`:

```sh
omp plugin install github:MRGRD56/omp-model-profiles --force
```

Restart OMP and verify `/profiles`. Stored profiles in `model-profiles.yml` are user data and are never removed or rewritten by an update.

Use extension 0.5.1 or later with OMP 19.6.1. To roll back to the legacy TUI, install the previous extension with a compatible older OMP:

```sh
omp plugin install "github:MRGRD56/omp-model-profiles#v0.4.0" --force
```

For a linked checkout, link a checkout of the required tag instead. Restart OMP after either route. Keep a backup of `model-profiles.yml` before rolling back: older versions cannot read the `customRoles` field.

## Usage

Open the interface with:

```text
/profiles
```

The default shortcut is `Ctrl+Alt+P`.

If a native OMP session preset is active, you can still browse and edit profiles. Before applying one, leave the preset with `/modelpreset clear`. Otherwise OMP 19.6.1 would keep some role changes in the session instead of saving the complete profile. Clearing the preset also resets the default preset for new sessions.

Opening the manager clears the screen before reading profiles. If loading takes longer than 600 ms, a loading indicator appears until the manager is ready. Press `Esc` or `Ctrl+C` to cancel while loading.

| Key | Action |
| --- | --- |
| `↑` / `↓` | Select a profile, role, or fallback |
| `Enter` | Apply a profile, choose a primary model, or replace the selected fallback |
| `Tab` or `←` / `→` | Switch between profiles and role details |
| `n` | Create a profile when focused on the profile list; add a custom role when focused on role details |
| `Ctrl+N` | Duplicate the selected profile with the same roles, models, and chains |
| `e` | Rename the selected profile |
| `d` | Delete the selected profile |
| `/` | Search profiles |
| `f` | Append a fallback to the selected role |
| `[` / `]` or `Shift+↑` / `Shift+↓` | Move the selected fallback earlier or later |
| `t` | Edit reasoning effort for the selected primary model or fallback |
| `x`, `Backspace`, or `Delete` | Remove the selected fallback or confirm deletion of the selected custom role |
| `Delete` | Set the role to Auto while choosing its primary model |
| `Esc` | Go back or close the interface |
| `Ctrl+C` | Close Model Profiles from any panel or nested screen |

`Ctrl+N` opens the same creation form with the original name filled in. Edit it to a unique name before saving. The new profile copies the selected profile without changing the active OMP settings.

The model picker keeps the full terminal height while filtering, including when no models match. Compact dialogs open at the bottom of the terminal: reasoning effort, creating or cloning a profile, renaming, and confirming deletion.

As in `/models`, `auto` reasoning effort is available for primary models with verified reasoning support. It lets OMP choose an effort per prompt and is saved as `:auto`. It is distinct from `default` effort (no explicit suffix) and from leaving a role's model assignment on Auto.

The `ACTIVE` badge sits at the right edge of the profile list; long names are shortened with an ellipsis. The selected role and its model stay highlighted when focus is on the profiles panel.

The role list shows `auto → provider/model` when OMP can resolve a role without an explicit profile assignment. The preview uses the selected profile's assignments and does not apply it. Fallbacks appear under the role in the model column, in retry order, as in `/models`. Selecting a fallback highlights its role name while keeping the cursor on the fallback row. A newly selected fallback inherits the primary's reasoning effort by default; use `t` to set an explicit effort or return to inheritance. Edits change only the saved profile until you apply it.

Custom roles belong to the selected profile. In role details, press `n`, enter a role ID, then pick a model or press `Esc` to leave it on Auto. To delete a custom role, select its primary row and press `x` or `Delete`; confirmation removes its model and fallbacks from that profile. Built-in roles cannot be deleted.

New profiles capture the current custom roles, including roles without an assigned model. Applying a profile replaces the custom roles shown in `/models`. An omitted custom role is removed from the global and current project assignments, global role tags, and the global Ctrl+P cycle. A role blocked by a project, runtime, or config overlay setting is reported before any changes are made. Older profiles retain custom roles named by their saved assignments or role fallback chains.

New profiles capture the global role fallback chains. Applying a profile writes primary models to the configured global or project layer and replaces the global role chains in `retry.fallbackChains`. Roles omitted from the fallback map lose their previous global chains. An empty or missing fallback map clears all global role chains, including when applying older profiles. Model- and provider-specific rules and project fallback overrides are left untouched.

Existing explicit empty chains for individual roles are preserved when captured. In OMP these can disable built-in fallbacks for that role; removing the last visible fallback clears the setting and restores OMP's default behavior.

To change the shortcut, add this setting to the active OMP `config.yml`:

```yaml
modelProfilesExtension:
  keybindings:
    openProfiles: ctrl+alt+p
```

Profiles are stored in `model-profiles.yml` inside the active OMP agent directory. The file follows the active OMP profile and honors XDG and `PI_CODING_AGENT_DIR` configuration.

## Development

OMP 19.2 replaced the old pi-tui API under the same package name. The extension uses the host's reactive JSX runtime, theme and widgets. The native `/models` screen is private; the profile picker shares OMP's model-list and search helpers, but shows only the candidates for the role being edited.

The extension therefore ships a compiled entrypoint, `src/extension.js`, built from the authored source `src/index.ts` by `scripts/build.ts`:

- `scripts/build.ts` allows only host imports available in the compiled OMP binary.
- The unavailable `thinking/levels` module is inlined from pinned OMP 19.2.0 sources. The build rewrites its enum import to the host's `@oh-my-pi/pi-agent-core` root; it does not bundle a duplicate enum or UI runtime.
- Keep the OMP development dependencies pinned together. Check any new host import against the official binary with a clean installation, not just against npm's exports or `tsc`.

From the repository root:

```sh
bun install --frozen-lockfile
bun run build      # regenerate src/extension.js
bun run typecheck  # builds first, then runs tsc --noEmit
bun test
```

`src/extension.js` is a committed build artifact and must be regenerated after any source change; do not edit it by hand. Local development uses `omp plugin link .`, which resolves the manifest entrypoint `./src/extension.js`. Rebuild and start a fresh OMP session after edits.

Before release, smoke-test the compiled entrypoint in fresh OMP 19.2.0 and 19.6.1 terminals with both `omp plugin link .` and a clean GitHub installation. Exercise the command and shortcut, wide and compact layouts, model selection and fallback editing, and Apply in both storage modes.
