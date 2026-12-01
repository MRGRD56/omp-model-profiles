import { describe, expect, test } from "bun:test";
import { getKnownRoleIds, getRoleInfo } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import { cfgCycleOrder, cfgModelTags } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { lookup } from "@oh-my-pi/pi-coding-agent/config/registry";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { ConfiguredThinkingLevel } from "@oh-my-pi/pi-coding-agent/utils/render-utils";
import { applyProfile, isProfileActive, snapshotRoleFallbackChains, type ModelRef } from "../src/apply-profile";
import type { ModelProfile } from "../src/profile-store";
import { snapshotCustomRoles } from "../src/roles";
import { testSettings } from "./test-settings";

function profile(models: Record<string, string>, fallbackChains?: Record<string, string[]>): ModelProfile {
	return {
		id: "p1",
		name: "P",
		models,
		...(fallbackChains === undefined ? {} : { fallbackChains }),
	};
}

function setFallbackChains(settings: Settings, chains: Record<string, string[]>): void {
	const setting = lookup("retry.fallbackChains");
	if (!setting) throw new Error("Native retry.fallbackChains setting is not registered");
	setting.set(settings, chains);
}

function persistedFallbackChains(settings: Settings): Record<string, unknown> {
	const retry = settings.getGlobalSettings().retry;
	if (typeof retry !== "object" || retry === null || Array.isArray(retry)) {
		throw new Error("Global retry settings are not a record");
	}
	const chains = (retry as Record<string, unknown>).fallbackChains;
	if (typeof chains !== "object" || chains === null || Array.isArray(chains)) {
		throw new Error("Global retry.fallbackChains is not a record");
	}
	return chains as Record<string, unknown>;
}

function resolvingModels(resolve: (role: string, spec: string) => ModelRef | undefined) {
	return { resolve };
}

function session(overrides?: {
	setModel?: (model: ModelRef) => Promise<boolean>;
	setThinkingLevel?: (level: ConfiguredThinkingLevel) => void;
}) {
	const calls: ModelRef[] = [];
	let thinkingLevel: string | undefined;
	return {
		calls,
		thinkingLevel() {
			return thinkingLevel;
		},
		api: {
			setModel: overrides?.setModel ?? (async (model: ModelRef) => {
				calls.push(model);
				return true;
			}),
			setThinkingLevel: overrides?.setThinkingLevel ?? (level => {
				thinkingLevel = String(level);
			}),
		},
	};
}

function providerModel(spec: string): ModelRef {
	const [provider, rawId] = spec.split("/");
	const id = (rawId ?? spec).split(":")[0] ?? "";
	return { provider: provider ?? "provider", id };
}

describe("applyProfile", () => {
	test("global mode replaces the complete layer and removes stale runtime roles", async () => {
		const settings = testSettings({ global: { default: "provider/old", "stale-role": "provider/stale" } });
		const models = resolvingModels((_role, spec) => providerModel(spec));
		const recorded = session();

		const outcome = await applyProfile(
			profile({ default: "provider/new", "future-role": "provider/future" }),
			settings,
			models,
			recorded.api,
		);

		expect(outcome.ok).toBe(true);
		expect(outcome.storage).toBe("global");
		expect(settings.getModelRoles()).toEqual({ default: "provider/new", "future-role": "provider/future" });
		expect(settings.getGlobalModelRole("stale-role")).toBeUndefined();
		expect(outcome.switchedDefault).toBe(true);
		expect(outcome.defaultModel).toBe("provider/new");
		expect(recorded.calls).toEqual([{ provider: "provider", id: "new" }]);
	});

	test("global apply updates the persisted layer and runtime override", async () => {
		const settings = testSettings();
		settings.setModelRole("default", "provider/old");
		settings.setModelRole("stale-role", "provider/stale");
		settings.overrideModelRoles({ default: "provider/runtime" });

		const recorded = session();
		const outcome = await applyProfile(
			profile({ default: "provider/new" }),
			settings,
			resolvingModels((_role, spec) => providerModel(spec)),
			recorded.api,
		);

		expect(outcome.ok).toBe(true);
		expect(settings.getGlobalModelRole("default")).toBe("provider/new");
		expect(settings.getGlobalModelRole("stale-role")).toBeUndefined();
		expect(settings.getModelRole("default")).toBe("provider/new");
		expect(settings.getModelRole("stale-role")).toBeUndefined();
		expect(recorded.calls).toEqual([{ provider: "provider", id: "new" }]);
	});

	test("does not switch the session before settings flush completes", async () => {
		const settings = testSettings();
		const persist = settings.flush.bind(settings);
		let releaseFlush!: () => void;
		const flushGate = new Promise<void>(resolve => {
			releaseFlush = resolve;
		});
		let flushStarted = false;
		settings.flush = async () => {
			flushStarted = true;
			await flushGate;
			await persist();
		};

		const recorded = session();
		const pending = applyProfile(
			profile({ default: "provider/new" }),
			settings,
			resolvingModels((_role, spec) => providerModel(spec)),
			recorded.api,
		);

		await Promise.resolve();
		expect(flushStarted).toBe(true);
		expect(recorded.calls).toHaveLength(0);

		releaseFlush();
		await pending;
		expect(recorded.calls).toEqual([{ provider: "provider", id: "new" }]);
	});

	test("project mode keeps global built-ins but removes omitted custom roles from both layers", async () => {
		const settings = testSettings({
			modelRoleStorage: "project",
			global: { default: "provider/global-default", "stale-role": "provider/stale" },
			project: { "stale-role": "provider/project-stale" },
		});
		const models = resolvingModels((_role, spec) => providerModel(spec));

		const outcome = await applyProfile(
			profile({ default: "provider/new", "future-role": "provider/future" }),
			settings,
			models,
			session().api,
		);

		expect(outcome.ok).toBe(true);
		expect(outcome.storage).toBe("project");
		const projectRoles = settings.getProjectSettings().modelRoles as Record<string, string | null> | undefined;
		expect(projectRoles?.default).toBe("provider/new");
		expect(projectRoles?.["future-role"]).toBe("provider/future");
		expect(settings.getProjectModelRole("stale-role")).toBeUndefined();
		expect(settings.getModelRole("stale-role")).toBeUndefined();
		expect(settings.getGlobalModelRole("default")).toBe("provider/global-default");
		expect(settings.getGlobalModelRole("stale-role")).toBeUndefined();
	});

	test("project-mode profiles manage global role chains and preserve native model rules", async () => {
		const settings = testSettings({
			modelRoleStorage: "project",
			global: { default: "provider/global-default" },
		});
		setFallbackChains(settings, {
			"openai/gpt-4.1": ["anthropic/claude:high"],
			"provider/model-b": ["openai/gpt-5:low"],
			default: ["provider/stale"],
			staleRole: ["provider/stale"],
		});
		const fallbackChains = {
			image: ["openai/gpt-image-1:high", "openai/*", "@tiny"],
			default: ["anthropic/claude:max"],
			tiny: [],
		};

		const outcome = await applyProfile(
			profile({ default: "provider/project-default" }, fallbackChains),
			settings,
			resolvingModels((_role, spec) =>
				spec.endsWith("/*") || spec.trim().startsWith("@") ? undefined : providerModel(spec),
			),
			session().api,
		);

		expect(outcome.ok).toBe(true);
		expect(settings.getProjectModelRole("default")).toBe("provider/project-default");
		expect(settings.getGlobalModelRole("default")).toBe("provider/global-default");
		expect(snapshotRoleFallbackChains(settings)).toEqual({
			image: ["openai/gpt-image-1:high", "openai/*", "@tiny"],
			default: ["anthropic/claude:max"],
			tiny: [],
		});
		expect(Object.keys(snapshotRoleFallbackChains(settings))).toEqual(["image", "default", "tiny"]);
		expect(persistedFallbackChains(settings)).toEqual({
			"openai/gpt-4.1": ["anthropic/claude:high"],
			"provider/model-b": ["openai/gpt-5:low"],
			image: ["openai/gpt-image-1:high", "openai/*", "@tiny"],
			default: ["anthropic/claude:max"],
			tiny: [],
		});
		expect(Object.keys(persistedFallbackChains(settings))).toEqual([
			"openai/gpt-4.1",
			"provider/model-b",
			"image",
			"default",
			"tiny",
		]);
	});

	test("switching profiles removes omitted role chains and keeps model and provider rules", async () => {
		const settings = testSettings({ global: { default: "provider/main" } });
		const nativeRules = {
			"provider/model": ["openai/native-fallback"],
			"provider/*": ["openai/*"],
		};
		setFallbackChains(settings, nativeRules);
		const primary = { default: "provider/main" };
		const models = resolvingModels((_role, spec) => providerModel(spec));
		const activeSession = session().api;

		expect((await applyProfile(profile(primary, {
			default: ["provider/old-fallback"],
			task: ["provider/task-fallback"],
			tiny: [],
		}), settings, models, activeSession)).ok).toBe(true);
		expect(Object.keys(snapshotRoleFallbackChains(settings))).toEqual(["default", "task", "tiny"]);

		const partial = { default: ["provider/replacement"] };
		expect((await applyProfile(profile(primary, partial), settings, models, activeSession)).ok).toBe(true);
		expect(persistedFallbackChains(settings)).toEqual({ ...nativeRules, ...partial });

		expect((await applyProfile(profile(primary), settings, models, activeSession)).ok).toBe(true);
		expect(persistedFallbackChains(settings)).toEqual(nativeRules);
	});

	test("an explicit empty fallback map clears stale role chains only", async () => {
		const settings = testSettings();
		setFallbackChains(settings, {
			"provider/model": ["openai/native-fallback"],
			default: ["provider/stale"],
			tiny: [],
		});

		const outcome = await applyProfile(
			profile({}, {}),
			settings,
			resolvingModels(() => undefined),
			session().api,
		);

		expect(outcome.ok).toBe(true);
		expect(snapshotRoleFallbackChains(settings)).toEqual({});
		expect(persistedFallbackChains(settings)).toEqual({
			"provider/model": ["openai/native-fallback"],
		});
	});

	test("an unavailable fallback aborts primary and fallback mutations", async () => {
		const settings = testSettings({ global: { default: "provider/old", task: "provider/task-old" } });
		const originalChains = {
			"provider/model": ["openai/native-fallback"],
			default: ["provider/old-fallback"],
			task: [],
		};
		setFallbackChains(settings, originalChains);
		const recorded = session();

		const outcome = await applyProfile(
			profile(
				{ default: "missing/model" },
				{ default: ["missing/fallback"], task: ["missing/task-fallback"] },
			),
			settings,
			resolvingModels((_role, spec) => (spec.startsWith("missing/") ? undefined : providerModel(spec))),
			recorded.api,
		);

		expect(outcome.ok).toBe(false);
		expect(outcome.unavailableRoles).toEqual(["default", "task"]);
		expect(settings.getModelRoles()).toEqual({ default: "provider/old", task: "provider/task-old" });
		expect(snapshotRoleFallbackChains(settings)).toEqual({
			default: ["provider/old-fallback"],
			task: [],
		});
		expect(persistedFallbackChains(settings)).toEqual(originalChains);
		expect(recorded.calls).toHaveLength(0);
	});

	test("preserves an explicitly empty role fallback chain", async () => {
		const settings = testSettings();
		setFallbackChains(settings, { "provider/model": ["openai/native-fallback"] });

		const outcome = await applyProfile(
			profile({}, { tiny: [] }),
			settings,
			resolvingModels(() => undefined),
			session().api,
		);

		expect(outcome.ok).toBe(true);
		expect(snapshotRoleFallbackChains(settings)).toEqual({ tiny: [] });
		expect(persistedFallbackChains(settings)).toEqual({
			"provider/model": ["openai/native-fallback"],
			tiny: [],
		});
	});

	test("unknown compile-time custom role is applied", async () => {
		const settings = testSettings();
		const models = resolvingModels((_role, spec) => providerModel(spec));
		const outcome = await applyProfile(
			profile({ "brand-new-role": "provider/model" }),
			settings,
			models,
			session().api,
		);
		expect(outcome.ok).toBe(true);
		expect(settings.getModelRoles()).toEqual({ "brand-new-role": "provider/model" });
	});

	test("applying profiles replaces role membership from assignments, tags and the quick switch cycle", async () => {
		const settings = testSettings({
			global: { retired: "provider/old" },
			cycleOrder: ["smol", "cycle-only", "default"],
			modelTags: { task: { name: "Custom label for built-in" }, "tag-only": { name: "Not in profile" } },
		});
		const withRoles: ModelProfile = {
			...profile({ picker: "provider/current" }, { backup: ["provider/backup"] }),
			customRoles: { picker: { name: "Picker" }, spare: { name: "Spare", color: "accent" } },
		};
		const models = resolvingModels((_role, spec) => providerModel(spec));
		const activeSession = session().api;

		expect((await applyProfile(withRoles, settings, models, activeSession)).ok).toBe(true);
		expect(getKnownRoleIds(settings)).toEqual(expect.arrayContaining(["picker", "spare", "backup"]));
		for (const role of ["retired", "cycle-only", "tag-only"]) expect(getKnownRoleIds(settings)).not.toContain(role);
		expect(getRoleInfo("spare", settings)).toMatchObject({ name: "Spare", color: "accent" });
		expect(getRoleInfo("task", settings).name).toBe("Custom label for built-in");
		expect(settings.getModelRole("spare")).toBeUndefined();
		expect(cfgCycleOrder.get(settings)).toEqual(["smol", "default"]);

		expect((await applyProfile(profile({}), settings, models, activeSession)).ok).toBe(true);
		expect(snapshotCustomRoles(settings, snapshotRoleFallbackChains(settings))).toEqual({});
		expect(getKnownRoleIds(settings)).not.toContain("spare");
		expect(settings.getModelRole("picker")).toBeUndefined();
		expect((await applyProfile(withRoles, settings, models, activeSession)).ok).toBe(true);
		expect(getKnownRoleIds(settings)).toEqual(expect.arrayContaining(["picker", "spare", "backup"]));
		expect(settings.getModelRole("picker")).toBe("provider/current");
	});

	test("a role saved as Auto does not inherit a custom assignment from the global layer", async () => {
		const settings = testSettings({
			modelRoleStorage: "project",
			global: { spare: "provider/global" },
			project: { spare: "provider/project" },
		});
		const auto = { ...profile({}), customRoles: { spare: { name: "Spare" } } };
		expect((await applyProfile(auto, settings, resolvingModels(() => undefined), session().api)).ok).toBe(true);
		expect(settings.getGlobalModelRole("spare")).toBeUndefined();
		expect(settings.getProjectModelRole("spare")).toBeUndefined();
		expect(settings.getModelRole("spare")).toBeUndefined();
		expect(getKnownRoleIds(settings)).toContain("spare");
	});

	test("does not partially apply a profile when an external override keeps a role present", async () => {
		const settings = testSettings({ global: { default: "provider/original" } });
		cfgModelTags.override(settings, { external: { name: "External" } });
		await expect(applyProfile(
			profile({ default: "provider/new" }),
			settings,
			resolvingModels((_role, spec) => providerModel(spec)),
			session().api,
		)).rejects.toThrow('Cannot change custom role "external"');
		expect(settings.getGlobalModelRole("default")).toBe("provider/original");
		expect(getKnownRoleIds(settings)).toContain("external");
	});

	test("resolves non-chat role selectors against that role's own model pool", async () => {
		const settings = testSettings();
		const resolvedByRole: Array<{ role: string; spec: string }> = [];
		const models = resolvingModels((role, spec) => {
			resolvedByRole.push({ role, spec });
			if (role === "image") return { provider: "openai", id: "gpt-image-1" };
			if (role === "default") return { provider: "anthropic", id: "claude" };
			return undefined;
		});
		const recorded = session();

		const outcome = await applyProfile(
			profile({ default: "anthropic/claude", image: "openai/gpt-image-1" }),
			settings,
			models,
			recorded.api,
		);

		expect(outcome.ok).toBe(true);
		expect(settings.getModelRoles()).toEqual({
			default: "anthropic/claude",
			image: "openai/gpt-image-1",
		});
		expect(resolvedByRole).toContainEqual({ role: "image", spec: "openai/gpt-image-1" });
		// Only the chat default becomes the session model; a media assignment must not replace it.
		expect(recorded.calls).toEqual([{ provider: "anthropic", id: "claude" }]);
	});

	test("unavailable selector aborts before any mutation", async () => {
		const settings = testSettings({ global: { default: "provider/old", "stale-role": "provider/stale" } });
		const models = resolvingModels((_role, spec) => (spec === "missing/model" ? undefined : providerModel(spec)));
		const recorded = session();

		const outcome = await applyProfile(
			profile({ default: "missing/model", "stale-role": "provider/keep" }),
			settings,
			models,
			recorded.api,
		);

		expect(outcome.ok).toBe(false);
		expect(outcome.unavailableRoles).toEqual(["default"]);
		expect(settings.getModelRoles()).toEqual({ default: "provider/old", "stale-role": "provider/stale" });
		expect(recorded.calls).toHaveLength(0);
	});

	test("successful apply flushes and switches the live session to the resolved default", async () => {
		const settings = testSettings();
		const models = resolvingModels((_role, spec) => providerModel(spec));
		const recorded = session();
		const outcome = await applyProfile(
			profile({ default: "anthropic/claude:high" }),
			settings,
			models,
			recorded.api,
		);
		expect(outcome.ok).toBe(true);
		expect(outcome.switchedDefault).toBe(true);
		expect(outcome.defaultModel).toBe("anthropic/claude");
		expect(recorded.thinkingLevel()).toBe("high");
	});
	test("preserves max thinking suffix when switching the live session model", async () => {
		const settings = testSettings();
		const models = resolvingModels((_role, spec) => providerModel(spec));
		const recorded = session();
		const outcome = await applyProfile(
			profile({ default: "openai-codex/gpt-5.6-luna:max" }),
			settings,
			models,
			recorded.api,
		);
		expect(outcome.ok).toBe(true);
		expect(outcome.switchedDefault).toBe(true);
		expect(outcome.defaultModel).toBe("openai-codex/gpt-5.6-luna");
		expect(recorded.thinkingLevel()).toBe("max");
	});

	test.each([
		["provider/model@upstream:off", "model", "off"],
		["provider/model@upstream:high", "model", "high"],
		["provider/model:max", "model:max", undefined],
		["provider/model:literal@upstream:auto", "model:literal", "auto"],
	])("preserves exact selector %s and applies its explicit effort", async (selector, id, effort) => {
		const settings = testSettings();
		const recorded = session();
		const model = { provider: "provider", id };
		const outcome = await applyProfile(profile({ default: selector }), settings, resolvingModels(() => model), recorded.api);

		expect(settings.getModelRole("default")).toBe(selector);
		expect(outcome.switchedDefault).toBe(true);
		expect(recorded.calls).toEqual([model]);
		expect(recorded.thinkingLevel()).toBe(effort);
	});
});

describe("snapshotRoleFallbackChains", () => {
	test("filters native and malformed entries while preserving empty role chains", () => {
		const settings = testSettings();
		const getGlobalSettings = settings.getGlobalSettings.bind(settings);
		let rawChains: unknown = {
			"provider/model": ["native/fallback"],
			"": ["invalid-role"],
			malformed: ["", 3],
			tiny: [],
			task: ["provider/fallback"],
		};
		settings.getGlobalSettings = () => ({
			...getGlobalSettings(),
			retry: { fallbackChains: rawChains },
		});

		expect(snapshotRoleFallbackChains(settings)).toEqual({
			tiny: [],
			task: ["provider/fallback"],
		});
		rawChains = null;
		expect(snapshotRoleFallbackChains(settings)).toEqual({});
	});
});

describe("isProfileActive", () => {
	test("compares fallback role order and ordered selectors", () => {
		const current = profile(
			{ default: "provider/model" },
			{ task: ["provider/first", "provider/second"], tiny: [] },
		);
		const primary = { default: "provider/model" };

		expect(
			isProfileActive(current, primary, {
				task: ["provider/first", "provider/second"],
				tiny: [],
			}, {}),
		).toBe(true);
		expect(
			isProfileActive(current, primary, {
				task: ["provider/second", "provider/first"],
				tiny: [],
			}, {}),
		).toBe(false);
		expect(
			isProfileActive(current, primary, {
				tiny: [],
				task: ["provider/first", "provider/second"],
			}, {}),
		).toBe(false);
		expect(
			isProfileActive(current, primary, {
				task: ["provider/first", "provider/second"],
			}, {}),
		).toBe(false);
	});

	test("a profile without fallback data is active only when there are no role chains", () => {
		const primary = { default: "provider/model" };
		const legacy = profile(primary);

		expect(isProfileActive(legacy, primary, { task: ["provider/fallback"] }, {})).toBe(false);
		expect(isProfileActive(legacy, primary, {}, {})).toBe(true);
	});

	test("compares unassigned custom roles and does not confuse Auto with an inherited model", () => {
		const customRoles = { spare: { name: "Spare" } };
		const withRole = { ...profile({}), customRoles };
		expect(isProfileActive(withRole, {}, {}, {})).toBe(false);
		expect(isProfileActive(profile({}), {}, {}, customRoles)).toBe(false);
		expect(isProfileActive(withRole, {}, {}, customRoles)).toBe(true);
		expect(isProfileActive(withRole, {}, {}, customRoles, { spare: "provider/inherited" })).toBe(false);
	});
});
