import { cfgCycleOrder, cfgModelTags, type ModelTagDef } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { lookup, type AnySetting } from "@oh-my-pi/pi-coding-agent/config/registry";
import type { Settings, SettingsMirrorState } from "@oh-my-pi/pi-coding-agent/config/settings";
import { createModelBrowserSource } from "@oh-my-pi/pi-coding-agent/modes/model-browser-source";
import type { ModelRoleLookup } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser";
import type { ConfiguredThinkingLevel } from "@oh-my-pi/pi-coding-agent/utils/render-utils";
import { selectorThinkingLevel } from "./model-selector";
import type { ModelProfile } from "./profile-store";
import { isBuiltInRole, previewProfileRoleLookup, profileCustomRoles, snapshotCustomRoles } from "./roles";

/** Minimal resolved-model shape needed to display and switch a model. */
export interface ModelRef {
	provider: string;
	id: string;
}

export interface ApplyModels<M extends ModelRef = ModelRef> {
	resolve(role: string, spec: string, roleLookup?: ModelRoleLookup): M | undefined;
}

export interface ApplySession<M extends ModelRef = ModelRef> {
	setModel(model: M): Promise<boolean>;
	setThinkingLevel(level: ConfiguredThinkingLevel): void;
}

export interface ApplyOutcome {
	storage: "global" | "project";
	ok: boolean;
	unavailableRoles: string[];
	switchedDefault: boolean;
	defaultModel?: string;
	warning?: string;
}

/** Exact non-empty role selectors from one persisted Settings layer. */
export function snapshotLayerModelRoles(
	settings: Settings,
	storage: "global" | "project",
): Record<string, string> {
	const layer = storage === "global" ? settings.getGlobalSettings() : settings.getProjectSettings();
	const raw = layer.modelRoles;
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};

	const entries: Array<[string, string]> = [];
	for (const [role, selector] of Object.entries(raw)) {
		if (typeof selector === "string" && selector.length > 0) entries.push([role, selector]);
	}
	return Object.fromEntries(entries);
}

const RETRY_FALLBACK_CHAINS_ID = "retry.fallbackChains";
const NO_ROLE_FALLBACKS: Readonly<Record<string, string[]>> = {};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function retryFallbackChainsSetting(): AnySetting {
	const setting = lookup(RETRY_FALLBACK_CHAINS_ID);
	if (!setting) throw new Error(`Native setting ${RETRY_FALLBACK_CHAINS_ID} is not registered`);
	if (setting.type !== "record") throw new Error(`Native setting ${RETRY_FALLBACK_CHAINS_ID} is not a record`);
	return setting;
}

function rawGlobalFallbackChains(settings: Settings, setting: AnySetting): Record<string, unknown> {
	let raw: unknown = settings.getGlobalSettings();
	for (const segment of setting.segments) {
		// Native settings tolerate malformed legacy values; profile browsing should as well.
		if (!isRecord(raw)) return {};
		raw = raw[segment];
	}
	return isRecord(raw) ? raw : {};
}

function roleFallbackChains(chains: Readonly<Record<string, unknown>>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(chains).filter(([key]) => !key.includes("/")));
}

function fallbackChainsEqual(
	left: Readonly<Record<string, unknown>>,
	right: Readonly<Record<string, unknown>>,
): boolean {
	const leftKeys = Object.keys(left);
	const rightKeys = Object.keys(right);
	if (leftKeys.length !== rightKeys.length) return false;
	for (let i = 0; i < leftKeys.length; i++) {
		if (leftKeys[i] !== rightKeys[i]) return false;
		const leftChain = left[leftKeys[i]!];
		const rightChain = right[rightKeys[i]!];
		if (!Array.isArray(leftChain) || !Array.isArray(rightChain) || leftChain.length !== rightChain.length) {
			return false;
		}
		if (!leftChain.every((selector, j) => selector === rightChain[j])) return false;
	}
	return true;
}

/** Exact valid role retry chains from the raw global settings layer. */
export function snapshotRoleFallbackChains(settings: Settings): Record<string, string[]> {
	const raw = rawGlobalFallbackChains(settings, retryFallbackChainsSetting());
	const entries: Array<[string, string[]]> = [];
	for (const [role, chain] of Object.entries(raw)) {
		if (
			role.length > 0 &&
			!role.includes("/") &&
			Array.isArray(chain) &&
			chain.every(selector => typeof selector === "string" && selector.length > 0)
		) {
			entries.push([role, chain as string[]]);
		}
	}
	return Object.fromEntries(entries);
}

interface PreparedRoleFallbackChains {
	setting: AnySetting;
	merged: Record<string, unknown>;
}

function prepareRoleFallbackChains(
	settings: Settings,
	profileChains: Readonly<Record<string, string[]>>,
): PreparedRoleFallbackChains | undefined {
	const setting = retryFallbackChainsSetting();
	const current = rawGlobalFallbackChains(settings, setting);
	const currentRoles = roleFallbackChains(current);
	const nextRoles = roleFallbackChains(profileChains);
	if (fallbackChainsEqual(currentRoles, nextRoles)) return undefined;
	const unrelated = Object.entries(current).filter(([key]) => key.includes("/"));
	return { setting, merged: Object.fromEntries([...unrelated, ...Object.entries(nextRoles)]) };
}

/**
 * Replace the selected layer and synchronize runtime flags through OMP's role setters.
 * Omitted custom roles must also disappear from the other layer, unlike built-ins.
 */
function prepareRoles(
	settings: Settings,
	profile: ModelProfile,
	storage: ApplyOutcome["storage"],
	{ global, project, configOverlay, overrides }: SettingsMirrorState,
): () => void {
	const desired = profileCustomRoles(profile);
	const kept = (role: string) => isBuiltInRole(role) || Object.hasOwn(desired, role);
	const rawTags = isRecord(global.modelTags) ? global.modelTags : {};
	const nextTags = Object.fromEntries([
		...Object.entries(rawTags).filter(([role]) => isBuiltInRole(role)),
		...Object.entries(desired),
	]);

	const current = snapshotCustomRoles(settings, {});
	const hasCustomAssignments = Object.keys(profile.models).some(role => !isBuiltInRole(role));
	for (const layer of [project, configOverlay, overrides]) {
		const tags = layer.modelTags;
		if (tags === null && Object.keys(desired).length > 0) {
			throw new Error("Cannot apply custom roles: modelTags is disabled by a project, overlay or runtime setting");
		}
		if (!isRecord(tags)) continue;
		for (const role of Object.keys(tags)) {
			if (!isBuiltInRole(role) && (!Object.hasOwn(desired, role) || !Bun.deepEquals(desired[role], current[role]))) {
				throw new Error(`Cannot change custom role "${role}": its model tag is set by a project, overlay or runtime setting`);
			}
		}
	}
	if (hasCustomAssignments && (configOverlay.modelRoles === null || overrides.modelRoles === null)) {
		throw new Error("Cannot apply custom model assignments: modelRoles is disabled by an overlay or runtime setting");
	}
	if (isRecord(configOverlay.modelRoles)) {
		for (const [role, selector] of Object.entries(configOverlay.modelRoles)) {
			const expected = Object.hasOwn(profile.models, role) ? profile.models[role] : undefined;
			if (!isBuiltInRole(role) && (selector ?? undefined) !== expected) {
				throw new Error(`Cannot change custom role "${role}": its model assignment is set by a config overlay`);
			}
		}
	}
	const cycle = cfgCycleOrder.get(settings);
	const blockedCycleRole = cycle.find(role => typeof role === "string" && !kept(role));
	const cycleSource = settings.getProvenance(cfgCycleOrder);
	if (blockedCycleRole !== undefined && cycleSource !== "global") {
		throw new Error(`Cannot remove custom role "${blockedCycleRole}": the ${cycleSource} model cycle still includes it`);
	}
	const globalCycle = Array.isArray(global.cycleOrder) ? global.cycleOrder : [];
	const nextCycle = globalCycle.filter(role => typeof role !== "string" || kept(role));

	const globalModels = isRecord(global.modelRoles) ? global.modelRoles : {};
	const projectModels = isRecord(project.modelRoles) ? project.modelRoles : {};
	const runtime = isRecord(overrides.modelRoles) ? overrides.modelRoles : {};
	const roles = new Set([
		...Object.keys(globalModels),
		...Object.keys(projectModels),
		...Object.keys(runtime),
		...Object.keys(profile.models),
	]);
	return () => {
		if (!Bun.deepEquals(rawTags, nextTags)) settings.writeValue(cfgModelTags, nextTags, "global");
		if (nextCycle.length !== globalCycle.length) cfgCycleOrder.set(settings, nextCycle);
		for (const role of roles) {
			const value = Object.hasOwn(profile.models, role) ? profile.models[role] : undefined;
			const custom = !isBuiltInRole(role);
			const overridden = Object.hasOwn(runtime, role);
			const hasGlobal = Object.hasOwn(globalModels, role);
			const hasProject = Object.hasOwn(projectModels, role) && projectModels[role] != null;
			if (storage === "global") {
				if (custom && hasProject && projectModels[role] !== value) settings.clearProjectModelRole(role);
				if (value !== undefined || hasGlobal || overridden) settings.setModelRole(role, value);
			} else if (value !== undefined) {
				settings.setProjectModelRole(role, value);
			} else {
				if (hasProject || overridden) settings.clearProjectModelRole(role);
				if (custom && hasGlobal) settings.setModelRole(role, undefined);
			}
		}
	};
}

/**
 * Apply the complete profile role set, replacing assignments in the configured
 * storage layer and the global role fallback chains, then switch
 * the live session to the effective default model.
 *
 * Any unavailable concrete selector aborts before a single mutation, so a
 * broken profile can never leave the settings half-applied.
 */
export async function applyProfile<M extends ModelRef = ModelRef>(
	profile: ModelProfile,
	settings: Settings,
	models: ApplyModels<M>,
	session: ApplySession<M>,
): Promise<ApplyOutcome> {
	const storage = createModelBrowserSource(settings).modelRoleStorage;
	if (storage !== "global" && storage !== "project") {
		throw new Error("Run /modelpreset clear before applying a profile. OMP is storing role edits in this session only.");
	}
	const layers = settings.mirrorState();
	const fallbackChains = profile.fallbackChains ?? NO_ROLE_FALLBACKS;
	const roleLookup = previewProfileRoleLookup(settings, profile.models, layers);

	const unavailable = new Set<string>();
	for (const [role, selector] of Object.entries(profile.models)) {
		if (selector.length > 0 && !models.resolve(role, selector, roleLookup)) unavailable.add(role);
	}
	for (const [role, chain] of Object.entries(fallbackChains)) {
		if (role.includes("/")) continue;
		for (const selector of chain) {
			const candidate = selector.trim();
			if (!candidate.endsWith("/*") && !candidate.startsWith("@") && !models.resolve(role, selector, roleLookup)) {
				unavailable.add(role);
			}
		}
	}
	if (unavailable.size > 0) {
		return { storage, ok: false, unavailableRoles: [...unavailable], switchedDefault: false };
	}

	const applyRoles = prepareRoles(settings, profile, storage, layers);
	const fallbackUpdate = prepareRoleFallbackChains(settings, fallbackChains);
	applyRoles();
	if (fallbackUpdate) fallbackUpdate.setting.set(settings, fallbackUpdate.merged);

	await settings.flush();

	const defaultSelector = settings.getModelRole("default");
	let switchedDefault = false;
	let defaultModel: string | undefined;
	let warning: string | undefined;

	if (defaultSelector) {
		const model = models.resolve("default", defaultSelector);
		if (model) {
			const ok = await session.setModel(model);
			if (ok) {
				switchedDefault = true;
				defaultModel = `${model.provider}/${model.id}`;
				const level = selectorThinkingLevel(defaultSelector, model);
				if (level !== undefined) session.setThinkingLevel(level);
			} else {
				warning = "Profile saved, but the session model could not be switched";
			}
		} else {
			warning = "Profile saved, but the default model could not be resolved; session model not switched";
		}
	}

	return { storage, ok: true, unavailableRoles: [], switchedDefault, defaultModel, warning };
}

/**
 * Whether `profile` matches its role definitions, primary role layer and global
 * fallback chains. Manual changes cannot leave a stale active marker.
 */
export function isProfileActive(
	profile: ModelProfile,
	target: Readonly<Record<string, string>>,
	targetFallbackChains: Readonly<Record<string, readonly string[]>>,
	targetCustomRoles: Readonly<Record<string, ModelTagDef>>,
	effectiveModels: Readonly<Record<string, string | undefined>> = target,
): boolean {
	const profileKeys = Object.keys(profile.models);
	const targetKeys = Object.keys(target);
	if (profileKeys.length !== targetKeys.length) return false;
	for (const key of profileKeys) {
		if (!Object.hasOwn(target, key) || profile.models[key] !== target[key]) return false;
	}
	const customRoles = profileCustomRoles(profile);
	if (!Bun.deepEquals(customRoles, targetCustomRoles)) return false;
	for (const role of Object.keys(customRoles)) {
		const actual = Object.hasOwn(effectiveModels, role) ? effectiveModels[role] : undefined;
		const expected = Object.hasOwn(profile.models, role) ? profile.models[role] : undefined;
		if (actual !== expected) return false;
	}
	return fallbackChainsEqual(profile.fallbackChains ?? NO_ROLE_FALLBACKS, targetFallbackChains);
}
