import { cfgModelRoleStorage } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { lookup, type AnySetting } from "@oh-my-pi/pi-coding-agent/config/registry";
import { parseModelString } from "@oh-my-pi/pi-tui/overlays/model-selector";
import { AUTO_THINKING, type ConfiguredThinkingLevel } from "@oh-my-pi/pi-tui/thinking";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { ModelProfile } from "./profile-store";
import { orderedRoleIds } from "./roles";

/** A thinking selector excluding the `auto` sentinel (what `setThinkingLevel` accepts). */
export type ConcreteThinkingLevel = Exclude<ConfiguredThinkingLevel, typeof AUTO_THINKING>;

/** Minimal resolved-model shape needed to display and switch a model. */
export interface ModelRef {
	provider: string;
	id: string;
}

export interface ApplyModels<M extends ModelRef = ModelRef> {
	resolve(role: string, spec: string): M | undefined;
}

export interface ApplySession<M extends ModelRef = ModelRef> {
	setModel(model: M): Promise<boolean>;
	setThinkingLevel(level: ConcreteThinkingLevel): void;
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
 * Apply a profile as the complete role-assignment set for the configured
 * storage layer, then switch the live session to the effective default model.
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
	const storage = cfgModelRoleStorage.get(settings);

	const unavailable = new Set<string>();
	for (const [role, selector] of Object.entries(profile.models)) {
		if (selector.length > 0 && !models.resolve(role, selector)) unavailable.add(role);
	}
	if (profile.fallbackChains !== undefined) {
		for (const [role, chain] of Object.entries(profile.fallbackChains)) {
			if (role.includes("/")) continue;
			for (const selector of chain) {
				const candidate = selector.trim();
				if (!candidate.endsWith("/*") && !candidate.startsWith("@") && !models.resolve(role, selector)) {
					unavailable.add(role);
				}
			}
		}
	}
	if (unavailable.size > 0) {
		return { storage, ok: false, unavailableRoles: [...unavailable], switchedDefault: false };
	}

	const roles = new Set(Object.keys(snapshotLayerModelRoles(settings, storage)));
	for (const role of orderedRoleIds(settings, profile.models)) roles.add(role);

	const fallbackUpdate = profile.fallbackChains === undefined
		? undefined
		: prepareRoleFallbackChains(settings, profile.fallbackChains);
	if (fallbackUpdate) fallbackUpdate.setting.set(settings, fallbackUpdate.merged);

	if (storage === "global") {
		for (const role of roles) {
			settings.setModelRole(role, Object.hasOwn(profile.models, role) ? profile.models[role] : undefined);
		}
	} else {
		// No whole-project setter exists in OMP; clear stale project roles and
		// set the profile's own keys, so previous assignments never survive a
		// profile switch.
		for (const role of roles) {
			const value = Object.hasOwn(profile.models, role) ? profile.models[role] : undefined;
			if (value !== undefined && value.length > 0) {
				settings.setProjectModelRole(role, value);
			} else {
				settings.clearProjectModelRole(role);
			}
		}
	}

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
				const level = parseModelString(defaultSelector, {
					allowMaxSuffix: true,
					allowAutoAlias: true,
					isLiteralModelId: (provider, id) => provider === model.provider && id === model.id,
				})?.thinkingLevel;
				if (level !== undefined && level !== AUTO_THINKING) {
					session.setThinkingLevel(level);
				}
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
 * Whether `profile` matches its primary role layer and, when managed, the
 * global role fallback chains. No active marker is persisted, so manual edits
 * are reflected immediately.
 */
export function isProfileActive(
	profile: ModelProfile,
	target: Readonly<Record<string, string>>,
	targetFallbackChains: Readonly<Record<string, readonly string[]>>,
): boolean {
	const profileKeys = Object.keys(profile.models);
	const targetKeys = Object.keys(target);
	if (profileKeys.length !== targetKeys.length) return false;
	for (const key of profileKeys) {
		if (!Object.hasOwn(target, key) || profile.models[key] !== target[key]) return false;
	}
	if (
		profile.fallbackChains !== undefined &&
		!fallbackChainsEqual(profile.fallbackChains, targetFallbackChains)
	) {
		return false;
	}
	return true;
}
