import { describe, expect, test } from "bun:test";
import { applyProfile, type ConcreteThinkingLevel, type ModelRef } from "../src/apply-profile";
import type { ModelProfile } from "../src/profile-store";
import { testSettings } from "./test-settings";

function profile(models: Record<string, string>): ModelProfile {
	return { id: "p1", name: "P", models };
}

function resolvingModels(resolve: (role: string, spec: string) => ModelRef | undefined) {
	return { resolve };
}

function session(overrides?: {
	setModel?: (model: ModelRef) => Promise<boolean>;
	setThinkingLevel?: (level: ConcreteThinkingLevel) => void;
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
			setThinkingLevel: overrides?.setThinkingLevel ?? ((level: ConcreteThinkingLevel) => {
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

	test("project mode assigns the project layer and leaves global untouched", async () => {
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
		// A cleared project role falls back to the untouched global layer.
		expect(settings.getModelRole("stale-role")).toBe("provider/stale");
		expect(settings.getGlobalModelRole("default")).toBe("provider/global-default");
		expect(settings.getGlobalModelRole("stale-role")).toBe("provider/stale");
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
});
