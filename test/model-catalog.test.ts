import { describe, expect, test } from "bun:test";
import { applyProfile } from "../src/apply-profile";
import { createRoleModelCatalog, type HostModel, type HostModelRegistry } from "../src/model-catalog";
import { testSettings } from "./test-settings";

function model(provider: string, id: string, kind?: HostModel["kind"]): HostModel {
	return {
		provider,
		id,
		name: id,
		kind,
		api: "openai-responses",
		baseUrl: "",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 8_192,
	} as HostModel;
}

function registry(models: readonly HostModel[]): HostModelRegistry {
	return {
		getError: () => undefined,
		getAvailable: () => [...models],
		getAll: () => [...models],
	} as unknown as HostModelRegistry;
}

const chat = model("anthropic", "claude");
const image = model("openai", "gpt-image-1", "image");
const speech = model("openai", "tts-1", "tts");
const dictation = model("openai", "whisper-1", "stt");
const search = model("openai", "web-search", "search");
const hostModels = [chat, image, speech, dictation, search];

describe("role model catalog", () => {
	test("limits every role to the model kinds OMP accepts for it", () => {
		const models = createRoleModelCatalog(testSettings(), registry(hostModels));

		expect(models.list("default").map(entry => entry.id)).toEqual(["claude"]);
		expect(models.list("image").map(entry => entry.id)).toEqual(["gpt-image-1"]);
		expect(models.list("speech").map(entry => entry.id)).toEqual(["tts-1"]);
		expect(models.list("dictation").map(entry => entry.id)).toEqual(["whisper-1"]);
		expect(models.list("web").map(entry => entry.id)).toEqual(["web-search"]);
	});

	test("resolves a selector only against its role's eligible models", () => {
		const models = createRoleModelCatalog(testSettings(), registry(hostModels));

		expect(models.resolve("image", "openai/gpt-image-1")).toMatchObject({ provider: "openai", id: "gpt-image-1" });
		expect(models.resolve("speech", "openai/tts-1")).toMatchObject({ provider: "openai", id: "tts-1" });
		// A media model must never resolve as the chat default, and vice versa.
		expect(models.resolve("default", "openai/gpt-image-1")).toBeUndefined();
		expect(models.resolve("image", "anthropic/claude")).toBeUndefined();
	});

	test("applies a selector alias that refers to a custom role in the incoming profile", async () => {
		const settings = testSettings({ global: { retired: "anthropic/claude" } });
		const models = createRoleModelCatalog(settings, registry(hostModels));
		const switched: HostModel[] = [];
		const outcome = await applyProfile({
			id: "p",
			name: "Alias",
			models: { default: "@reviewer", reviewer: "anthropic/claude" },
		}, settings, models, {
			setModel: async model => { switched.push(model); return true; },
			setThinkingLevel: () => {},
		});
		expect(outcome.ok).toBe(true);
		expect(settings.getModelRole("retired")).toBeUndefined();
		expect(settings.getModelRole("default")).toBe("@reviewer");
		expect(switched).toEqual([chat]);
	});

	test("previews Auto with the profile's role assignments instead of the current profile", () => {
		const global = model("openai", "gpt-global");
		const preferredImage = model("openai", "gpt-image-2", "image");
		const settings = testSettings({ global: { default: "openai/gpt-global", smol: "openai/gpt-global" } });
		const models = createRoleModelCatalog(settings, registry([global, preferredImage, ...hostModels]));
		const preview = models.previewAuto(["default", "smol", "image", "custom"], { default: "anthropic/claude" });

		expect(preview.has("default")).toBe(false);
		expect(preview.get("smol")).toBe(chat);
		expect(preview.get("image")).toBe(preferredImage);
		expect(preview.has("custom")).toBe(false);
		expect(settings.getModelRole("smol")).toBe("openai/gpt-global");
	});

	test("global Auto previews the project role that remains after applying the profile", async () => {
		const projectModel = model("openai", "gpt-project");
		const settings = testSettings({
			global: { smol: "retired/smol" },
			project: { smol: "openai/gpt-project" },
		});
		settings.overrideModelRoles({ smol: "anthropic/claude", speech: "openai/tts-1" });
		const models = createRoleModelCatalog(settings, registry([chat, projectModel, speech]));
		const profile = { id: "p", name: "Inherited", models: { default: "anthropic/claude" } };

		// Without the project assignment, Auto would inherit the profile's default (Claude).
		expect(models.previewAuto(["smol"], profile.models).get("smol")).toBe(projectModel);
		expect(settings.getModelRole("smol")).toBe("anthropic/claude");
		expect(settings.getGlobalModelRole("smol")).toBe("retired/smol");
		expect(settings.getProjectModelRole("smol")).toBe("openai/gpt-project");
		expect(settings.getModelRole("speech")).toBe("openai/tts-1");

		const outcome = await applyProfile(profile, settings, models, {
			setModel: async () => true,
			setThinkingLevel: () => {},
		});
		expect(outcome.ok).toBe(true);
		expect(settings.getGlobalModelRole("smol")).toBeUndefined();
		expect(settings.getProjectModelRole("smol")).toBe("openai/gpt-project");
		expect(settings.getModelRole("smol")).toBe("openai/gpt-project");
		expect(settings.getModelRoleProvenance("smol")).toBe("project");
		expect(settings.getModelRole("speech")).toBeUndefined();
	});

	test("Auto for a cleared project assignment sees the persisted global role", () => {
		const globalImage = model("openai", "global-image", "image");
		const settings = testSettings({
			modelRoleStorage: "project",
			global: { image: "openai/global-image" },
			project: { image: "retired/image" },
		});
		const models = createRoleModelCatalog(settings, registry([...hostModels, globalImage]));
		expect(models.previewAuto(["image"], {}).get("image")).toBe(globalImage);
		expect(settings.getModelRole("image")).toBe("retired/image");
	});
});
