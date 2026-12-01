import type { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { KeyId } from "@oh-my-pi/pi-coding-agent/config/keybindings/key-id";
import { createRoot } from "@oh-my-pi/pi-tui";
import { LoadingProfilesDialog } from "./loading-profiles-dialog";
import { createRoleModelCatalog } from "./model-catalog";
import { ProfileStore } from "./profile-store";
import { ProfilesDialog } from "./profiles-dialog";

const DEFAULT_PROFILE_SHORTCUT: KeyId = "ctrl+alt+p";

function profileShortcut(pi: ExtensionAPI): KeyId {
	let globalSettings: ReturnType<typeof pi.pi.settings.getGlobalSettings>;
	try {
		globalSettings = pi.pi.settings.getGlobalSettings();
	} catch (error) {
		if (error instanceof Error && error.message === "Settings not initialized. Call Settings.init() first.") {
			return DEFAULT_PROFILE_SHORTCUT;
		}
		throw error;
	}
	const extensionConfig = globalSettings.modelProfilesExtension;
	if (typeof extensionConfig !== "object" || extensionConfig === null || Array.isArray(extensionConfig)) {
		return DEFAULT_PROFILE_SHORTCUT;
	}

	const keybindings = (extensionConfig as Record<string, unknown>).keybindings;
	if (typeof keybindings !== "object" || keybindings === null || Array.isArray(keybindings)) {
		return DEFAULT_PROFILE_SHORTCUT;
	}

	const shortcut = (keybindings as Record<string, unknown>).openProfiles;
	return typeof shortcut === "string" && shortcut.trim().length > 0
		? (shortcut.trim().toLowerCase() as KeyId)
		: DEFAULT_PROFILE_SHORTCUT;
}

async function openProfiles(pi: ExtensionAPI, ctx: ExtensionContext): Promise<void> {
	if (ctx.mode !== "tui") {
		ctx.ui.notify("/profiles is available in TUI mode", "warning");
		return;
	}
	let dispose: (() => void) | undefined;
	try {
		await ctx.ui.custom((ui, theme, _keybindings, done) => createRoot(disposeRoot => {
			const dialog = new LoadingProfilesDialog(ui, theme, {
				done: () => done(undefined),
				onError: error => {
					const message = error instanceof Error ? error.message : String(error);
					ctx.ui.notify(`Cannot open model profiles: ${message}`, "error");
				},
				load: async () => {
					const store = new ProfileStore();
					await store.load();
					const settings = pi.pi.settings;
					return new ProfilesDialog(ui, theme, {
						store,
						settings,
						models: createRoleModelCatalog(settings, ctx.modelRegistry),
						pi: {
							setModel: model => pi.setModel(model),
							// OMP's extension types omit "auto"; the TUI forwards it unchanged to AgentSession.
							setThinkingLevel: level => pi.setThinkingLevel(level as ThinkingLevel),
						},
						done: () => done(undefined),
					});
				},
			});
			dispose = () => {
				disposeRoot();
				dialog.dispose();
			};
			return dialog.view();
		}), { overlay: true, fullscreen: true });
	} finally {
		dispose?.();
	}
}

export default function (pi: ExtensionAPI): void {
	pi.registerCommand("profiles", {
		description: "Manage model role profiles",
		async handler(_args, ctx) {
			await openProfiles(pi, ctx);
		},
	});

	pi.registerShortcut(profileShortcut(pi), {
		description: "Open model profiles",
		handler: ctx => openProfiles(pi, ctx),
	});
}
