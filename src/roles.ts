import { getKnownRoleIds, MODEL_ROLE_IDS } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import { cfgModelRoleStorage, cfgModelTags, type ModelTagDef } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { ModelRoleLookup } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser";
import type { ModelProfile } from "./profile-store";

export function isBuiltInRole(role: string): boolean {
	return MODEL_ROLE_IDS.some(id => id === role);
}

/** Legacy profiles declare custom roles implicitly through models or fallbacks. */
export function profileCustomRoles(profile: ModelProfile): Record<string, ModelTagDef> {
	const entries = new Map<string, ModelTagDef>(Object.entries(profile.customRoles ?? {}));
	for (const role of [...Object.keys(profile.models), ...Object.keys(profile.fallbackChains ?? {})]) {
		if (!isBuiltInRole(role) && !entries.has(role)) entries.set(role, { name: role });
	}
	return Object.fromEntries(entries);
}

/** Built-in roles are always available; custom roles come only from the selected profile. */
export function orderedRoleIds(settings: Settings, profile: ModelProfile): string[] {
	return [...getKnownRoleIds(settings).filter(isBuiltInRole), ...Object.keys(profileCustomRoles(profile))];
}

/** Snapshot OMP's custom roles, including roles with no primary assignment. */
export function snapshotCustomRoles(
	settings: Settings,
	fallbackChains: Readonly<Record<string, readonly string[]>>,
): Record<string, ModelTagDef> {
	const tags = cfgModelTags.get(settings);
	const roles = new Set([...getKnownRoleIds(settings), ...Object.keys(fallbackChains)]);
	const entries: Array<[string, ModelTagDef]> = [];
	for (const role of roles) {
		if (isBuiltInRole(role)) continue;
		const tag = Object.hasOwn(tags, role) ? tags[role] : undefined;
		entries.push([role, {
			name: typeof tag?.name === "string" && tag.name ? tag.name : role,
			...(typeof tag?.color === "string" ? { color: tag.color } : {}),
			...(typeof tag?.hidden === "boolean" ? { hidden: tag.hidden } : {}),
		}]);
	}
	return Object.fromEntries(entries);
}

/** Project a profile without changing live settings, even briefly during browsing. */
export function previewProfileRoleLookup(
	settings: Settings,
	assignments: Readonly<Record<string, string>>,
	{ configOverlay, overrides } = settings.mirrorState(),
): ModelRoleLookup {
	const project = cfgModelRoleStorage.get(settings) === "project";
	const overlay = configOverlay.modelRoles;
	const runtime = overrides.modelRoles;
	return {
		getModelRole(role) {
			const selected = Object.hasOwn(assignments, role) ? assignments[role] : undefined;
			if (!isBuiltInRole(role)) return selected;

			// Native setters update existing runtime slots, but clearing one reveals --config.
			if (selected !== undefined && runtime && Object.hasOwn(runtime, role)) return selected;
			if (runtime === null || overlay === null) return undefined;
			if (overlay && Object.hasOwn(overlay, role)) {
				const value = (overlay as Record<string, unknown>)[role];
				if (Array.isArray(value) && value.every(item => typeof item === "string")) return value.join(",");
				return typeof value === "string" ? value : undefined;
			}
			return project
				? selected ?? settings.getGlobalModelRole(role)
				: settings.getProjectModelRole(role) ?? selected;
		},
	};
}

/** Exact effective role selectors, including custom roles and thinking suffixes. */
export function snapshotModelRoles(settings: Settings): Record<string, string> {
	const entries = Object.entries(settings.getModelRoles()).filter(
		(entry): entry is [string, string] => entry[1] !== undefined,
	);
	return Object.fromEntries(entries);
}
