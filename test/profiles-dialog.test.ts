import { mkdtemp, rm } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ExtensionTheme } from "@oh-my-pi/pi-coding-agent";
import type { ModelBrowserItem } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser";
import { signal, UiNode } from "@oh-my-pi/pi-tui";
import { decodeInput } from "@oh-my-pi/pi-tui/driver/input/decoder";
import "@oh-my-pi/pi-tui/term/backend";
import { paintNode, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { SgrState, stripEscapes } from "@oh-my-pi/pi-tui/text/ansi";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { loadThemeJsonSync } from "@oh-my-pi/pi-tui/theme/loader";
import { bold, createTheme, inverse, italic, strikethrough, underline } from "@oh-my-pi/pi-tui/theme/theme";
import { ProfilesDialog, type ProfilesDialogDeps } from "../src/profiles-dialog";
import { ProfileStore } from "../src/profile-store";
import type { ModelRef } from "../src/apply-profile";
import { testSettings } from "./test-settings";

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(path.join(os.tmpdir(), "omp-model-profiles-dialog-"));
});

afterEach(async () => {
	for (const dispose of disposeDialogs.splice(0)) dispose();
	await rm(dir, { recursive: true, force: true });
});

const baseTheme = loadThemeJsonSync("dark");
const theme = Object.assign(
	createTheme(
		{
			...baseTheme,
			colors: { ...baseTheme.colors, accent: 1 },
			symbols: { preset: "ascii", overrides: { "status.success": "✓", "cmd.plus": "+" } },
		},
		{ depth: "16" },
	),
	{ bold, inverse, italic, strikethrough, underline },
) satisfies ExtensionTheme;

const viewport = { columns: 100, rows: 24 };
const disposeDialogs: Array<() => void> = [];

function openDialog(deps: ProfilesDialogDeps<TestModel>, terminal = { ...viewport }) {
	const size = signal({ ...terminal });
	const dialog = new ProfilesDialog({ size, requestRender: () => {} }, theme, deps);
	const env = staticEnvironment(theme);
	disposeDialogs.push(() => dialog.dispose());

	async function processInput(raw: string): Promise<void> {
		const events = decodeInput(raw);
		if (events.length === 0) throw new Error(`Invalid terminal input fixture: ${JSON.stringify(raw)}`);
		for (const event of events) {
			if (event.type === "key") await dialog.processInput(event.key);
			else if (event.type === "paste") await dialog.processInput(event.paste);
			else throw new Error(`Unexpected input fixture: ${event.type}`);
		}
	}

	return {
		processInput,
		paste: (text: string) => processInput(`\x1b[200~${text}\x1b[201~`),
		debugState: () => dialog.debugState(),
		render(width: number, { ansi = false } = {}): readonly string[] {
			const height = terminal.rows;
			size.set({ columns: width, rows: height });
			const root = dialog.view();
			if (!(root instanceof UiNode)) throw new Error("Expected a retained dialog root node");
			const { rows } = paintNode(env, root, width, height);
			return ansi ? rows : rows.map(stripEscapes);
		},
	};
}

type TestModel = ModelBrowserItem["model"];

function fakeModel(provider: string, id: string, kind?: TestModel["kind"]): TestModel {
	const reasoning = id === "model-1";
	return {
		provider,
		id,
		name: id,
		kind,
		api: "openai-responses",
		baseUrl: "",
		reasoning,
		thinking: reasoning
			? {
					mode: "effort",
					efforts: ["minimal", "low", "medium", "high", "xhigh", "max"],
					defaultLevel: "medium",
				}
			: undefined,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 8_192,
	} as TestModel;
}

function fakeModels() {
	const chat: TestModel[] = [];
	for (let i = 1; i <= 15; i++) chat.push(fakeModel("provider-a", `model-${i}`));
	for (let i = 1; i <= 10; i++) chat.push(fakeModel("provider-b", `model-${i}`));
	const image = [fakeModel("provider-c", "image-1", "image"), fakeModel("provider-c", "image-2", "image")];
	return {
		list: (role: string) => [...(role === "image" ? image : chat)],
		resolve: (role: string, spec: string) =>
			(role === "image" ? image : chat).find(
				model => spec === `${model.provider}/${model.id}` || spec.startsWith(`${model.provider}/${model.id}:`),
			),
		previewAuto: () => new Map<string, TestModel>(),
	};
}

describe("ProfilesDialog", () => {
	test("full flow: create, search, pick model, rename, cancel delete, apply; widths stay bounded", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();

		const settings = testSettings({ global: { default: "provider-a/model-1" } });

		const models = fakeModels();
		const setModelCalls: ModelRef[] = [];
		let closed = false;
		const dialog = openDialog({
			store,
			settings,
			models,
			pi: {
				setModel: async model => {
					setModelCalls.push(model);
					return true;
				},
				setThinkingLevel: () => {},
			},
			done: () => {
				closed = true;
			},
		});

		// Create two profiles from the empty state, each via the name prompt.
		await dialog.processInput("n");
		expect(dialog.debugState().mode).toBe("create-profile");
		await dialog.paste("Profile 1");
		await dialog.processInput("\n");
		await dialog.processInput("n");
		await dialog.paste("Profile 2");
		await dialog.processInput("\n");
		expect(dialog.debugState().profiles).toEqual(["Profile 1", "Profile 2"]);
		expect(dialog.debugState().selectedProfile).toBe("Profile 2");

		// Search filters names by substring; selection follows the query.
		await dialog.processInput("/");
		expect(dialog.debugState().mode).toBe("search-profiles");
		for (const ch of "2") await dialog.processInput(ch);
		expect(dialog.debugState().filteredProfileNames).toEqual(["Profile 2"]);

		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("browse");
		expect(dialog.debugState().filteredProfileNames).toEqual(["Profile 2"]);

		await dialog.processInput("/");
		await dialog.processInput("\x1b");
		expect(dialog.debugState().searchQuery).toBe("");
		expect(dialog.debugState().filteredProfileNames).toEqual(["Profile 1", "Profile 2"]);

		// Tab to details and open the first role's model picker.
		await dialog.processInput("\t");
		expect(dialog.debugState().panel).toBe("details");
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("pick-model");

		// Fuzzy-filter the catalog and save the current selection.
		for (const ch of "model-15") await dialog.processInput(ch);
		const pickBefore = dialog.debugState().pickModel as Record<string, unknown> | null;
		expect(pickBefore?.filteredItemCount).toBeGreaterThan(0);
		expect(pickBefore?.filteredItemCount).toBeLessThan(26);
		const chosenLabel = pickBefore?.selectedItemLabel as string;
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("browse");

		const profileTwo = store.profiles.find(p => p.name === "Profile 2");
		expect(profileTwo?.models.default).toBe(chosenLabel);

		// Rename the selected profile.
		await dialog.processInput("e");
		expect(dialog.debugState().mode).toBe("rename");
		expect(dialog.debugState().renameValue).toBe("Profile 2");
		await dialog.processInput("X");
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("browse");
		expect(dialog.debugState().selectedProfile).toBe("Profile 2X");
		expect(store.profiles.find(p => p.id === profileTwo?.id)?.name).toBe("Profile 2X");

		// Cancel delete keeps the profile.
		await dialog.processInput("d");
		expect(dialog.debugState().mode).toBe("confirm-delete");
		await dialog.processInput("\x1b");
		expect(dialog.debugState().mode).toBe("browse");
		expect(store.profiles).toHaveLength(2);

		// Apply the profile from the profiles panel.
		await dialog.processInput("\t");
		expect(dialog.debugState().panel).toBe("profiles");
		await dialog.processInput("\n");
		expect(dialog.debugState().notice).toContain("Applied Profile 2X");
		expect(dialog.debugState().selectedProfile).toBe("Profile 2X");
		expect(dialog.debugState().selectedRole).toBe("default");
		expect(settings.getModelRoles()).toEqual({ default: chosenLabel });
		expect(setModelCalls.length).toBe(1);

		// Rendering stays within the terminal width in both layouts.
		for (const width of [60, 100]) {
			for (const line of dialog.render(width)) {
				expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			}
		}

		expect(closed).toBe(false);
	});

	test("search keeps the selected profile and uses safe fallbacks", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		await store.create({ default: "provider-a/model-1" }, "Alpha");
		await store.create({ default: "provider-a/model-1" }, "Beta");

		const settings = testSettings({ global: { default: "provider-a/model-1" } });
		let switched = 0;
		const dialog = openDialog({
			store,
			settings,
			models: fakeModels(),
			pi: {
				setModel: async () => {
					switched++;
					return true;
				},
				setThinkingLevel: () => {},
			},
			done: () => {},
		});

		await dialog.processInput("\x1b[B");
		expect(dialog.debugState().selectedProfile).toBe("Beta");

		await dialog.processInput("/");
		for (const ch of "Beta") await dialog.processInput(ch);
		expect(dialog.debugState().selectedProfile).toBe("Beta");
		await dialog.processInput("\n");
		await dialog.processInput("\n");
		expect(dialog.debugState().selectedProfile).toBe("Beta");
		expect(dialog.debugState().notice).toContain("Applied Beta");
		expect(switched).toBe(1);
		await dialog.processInput("/");
		await dialog.processInput("\x1b");
		expect(dialog.debugState().selectedProfile).toBe("Beta");

		await dialog.processInput("/");
		await dialog.processInput("a");
		expect(dialog.debugState().selectedProfile).toBe("Beta");
		await dialog.processInput("\x7f");
		expect(dialog.debugState().selectedProfile).toBe("Beta");
		await dialog.processInput("\x1b");
		expect(dialog.debugState().selectedProfile).toBe("Beta");

		await dialog.processInput("/");
		for (const ch of "zzz") await dialog.processInput(ch);
		expect(dialog.debugState().selectedProfile).toBeNull();
		await dialog.processInput("\x1b");
		expect(dialog.debugState().selectedProfile).toBe("Alpha");

		await dialog.processInput("\x1b[B");
		await dialog.processInput("/");
		for (const ch of "Alpha") await dialog.processInput(ch);
		expect(dialog.debugState().selectedProfile).toBe("Alpha");
	});

	test("keeps delete conflicts visible in the confirmation screen", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		await store.create({ default: "provider-a/model-1" }, "Work");
		const competing = new ProfileStore({ agentDir: dir });
		await competing.load();
		await competing.create({ default: "provider-a/model-1" }, "Other");

		const dialog = openDialog({
			store,
			settings: testSettings(),
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});

		await dialog.processInput("d");
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("confirm-delete");
		expect(store.profiles).toHaveLength(1);
		const error = dialog.debugState().error as string;
		expect(error).toBeTruthy();
		expect(dialog.render(60).join("\n")).toContain(error);

		await dialog.processInput("\x1b");
		expect(dialog.debugState().mode).toBe("browse");
	});

	test("retries a failed deletion without closing the confirmation screen", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		await store.create({ default: "provider-a/model-1" }, "Work");
		let attempts = 0;
		const remove = store.remove.bind(store);
		store.remove = async id => {
			attempts++;
			if (attempts === 1) throw new Error("delete refused for test");
			await remove(id);
		};

		const dialog = openDialog({
			store,
			settings: testSettings(),
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});

		await dialog.processInput("d");
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("confirm-delete");
		expect(dialog.render(60).join("\n")).toContain("delete refused for test");
		expect(store.profiles).toHaveLength(1);

		await dialog.processInput("\n");
		expect(attempts).toBe(2);
		expect(dialog.debugState().mode).toBe("browse");
		expect(store.profiles).toHaveLength(0);
	});

	test("escape closes the overlay", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		let closed = false;
		const dialog = openDialog({
			store,
			settings: testSettings(),
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {
				closed = true;
			},
		});
		await dialog.processInput("\x1b");
		expect(closed).toBe(true);
	});

	test("create prompts for a name, defaults when empty, rejects duplicates", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		const dialog = openDialog({
			store,
			settings: testSettings(),
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});

		// "n" opens the name prompt instead of creating immediately.
		await dialog.processInput("n");
		expect(dialog.debugState().mode).toBe("create-profile");

		for (const width of [40, 60, 100]) {
			const lines = dialog.render(width);
			expect(lines).toHaveLength(viewport.rows);
			const title = lines.findIndex(line => line.includes("Create Profile"));
			expect(title).toBeGreaterThan(0);
			expect(lines.slice(0, title).every(line => line.trim() === "")).toBe(true);
			expect(lines.at(-2)).toContain("Esc");
			for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		}

		// Empty submit creates the suggested default name.
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("browse");
		expect(dialog.debugState().profiles).toEqual(["Profile 1"]);
		await dialog.processInput("\x0e");
		const clone = dialog.render(100);
		expect(clone).toHaveLength(viewport.rows);
		const cloneTitle = clone.findIndex(line => line.includes("Create Profile"));
		expect(cloneTitle).toBeGreaterThan(0);
		expect(clone.slice(0, cloneTitle).every(line => line.trim() === "")).toBe(true);
		expect(clone.slice(cloneTitle).join("\n")).toContain("Profile 1");
		await dialog.processInput("\x1b");

		// A duplicate name surfaces an error and stays in the prompt.
		await dialog.processInput("n");
		await dialog.paste("Profile 1");
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("create-profile");
		expect(dialog.debugState().createError).toContain("already exists");

		expect(store.profiles).toHaveLength(1);

		// Esc cancels without creating.
		await dialog.processInput("\x1b");
		expect(dialog.debugState().mode).toBe("browse");
		expect(store.profiles).toHaveLength(1);

		// A custom name creates the profile verbatim (trimmed).
		await dialog.processInput("n");
		await dialog.paste("  Work  ");
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("browse");
		expect(store.profiles.map(p => p.name)).toEqual(["Profile 1", "Work"]);
	});

	test("pastes Unicode into name and search fields without invoking shortcuts", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		const dialog = openDialog({
			store,
			settings: testSettings(),
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});

		await dialog.paste("n");
		expect(dialog.debugState().mode).toBe("browse");
		expect(store.profiles).toHaveLength(0);

		const name = "🧪 東京";
		await dialog.processInput("n");
		await dialog.paste(name);
		expect(store.profiles).toHaveLength(0);
		await dialog.processInput("\n");
		expect(store.profiles.map(profile => profile.name)).toEqual([name]);

		await dialog.paste("d");
		expect(dialog.debugState().mode).toBe("browse");
		const suffix = " café";
		const renamed = name + suffix;
		await dialog.processInput("e");
		await dialog.paste(suffix);
		await dialog.processInput("\x1b");
		expect(dialog.debugState().mode).toBe("browse");
		expect(store.profiles[0]?.name).toBe(name);
		await dialog.processInput("e");
		await dialog.paste(suffix);
		await dialog.processInput("\n");
		expect(store.profiles[0]?.name).toBe(renamed);

		await store.create({}, "Other");
		await dialog.processInput("/");
		await dialog.paste(renamed);
		expect(dialog.render(60).join("\n")).toContain(renamed);
		await dialog.processInput("\n");
		expect(dialog.debugState().filteredProfileNames).toEqual([renamed]);
	});

	test("two Apply inputs while switching models apply the profile only once", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		const selector = "provider-a/model-2";
		await store.create({ default: selector }, "Work");
		const settings = testSettings({ global: { default: "provider-a/model-1" } });
		const switched = Promise.withResolvers<boolean>();
		const switching = Promise.withResolvers<void>();
		const models: ModelRef[] = [];
		const dialog = openDialog({
			store,
			settings,
			models: fakeModels(),
			pi: {
				setModel: model => {
					models.push(model);
					switching.resolve();
					return switched.promise;
				},
				setThinkingLevel: () => {},
			},
			done: () => {},
		});

		const first = dialog.processInput("\n");
		await switching.promise;
		const second = dialog.processInput("\n");
		switched.resolve(true);
		await Promise.all([first, second]);
		expect(models.map(model => model.id)).toEqual(["model-2"]);
		expect(settings.getModelRole("default")).toBe(selector);
		expect(dialog.render(60).join("\n")).toContain("Applied Work");
	});

	test("sorts by last use, selects active profile, and refreshes order on reopen", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		const active = await store.create({ default: "provider-a/model-1" }, "Active");
		const recent = await store.create({ default: "provider-a/model-2" }, "Recent");
		await store.markUsed(active.id, 1000);
		await store.markUsed(recent.id, 2000);

		const settings = testSettings({ global: { default: "provider-a/model-1" } });
		const dialog = openDialog({
			store,
			settings,
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});

		expect(dialog.debugState().filteredProfileNames).toEqual(["Recent", "Active"]);
		expect(dialog.debugState().selectedProfile).toBe("Active");

		await dialog.processInput("\n");

		expect(dialog.debugState().filteredProfileNames).toEqual(["Recent", "Active"]);
		expect(dialog.debugState().selectedProfile).toBe("Active");
		expect(store.profiles.find(profile => profile.id === active.id)?.lastUsedAt).toBeGreaterThan(2000);

		const reopened = openDialog({
			store,
			settings,
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});
		expect(reopened.debugState().filteredProfileNames).toEqual(["Active", "Recent"]);
		expect(reopened.debugState().selectedProfile).toBe("Active");
	});

	test("renders active profile state and a themed create action", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		const longName = `Active ${"界".repeat(22)}`;
		await store.create({ default: "provider-a/model-1" }, longName);
		await store.create({ default: "provider-a/model-2" }, "Other");

		const settings = testSettings({ global: { default: "provider-a/model-1" } });
		const dialog = openDialog({
			store,
			settings,
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});

		let rendered = dialog.render(60).join("\n");
		expect(rendered).toContain("✓");
		expect(rendered).toContain("ACTIVE");
		const wideActive = dialog.render(100).find(line => line.includes("ACTIVE"))!;
		const [, sidebar] = wideActive.split("|");
		expect(sidebar).toMatch(/… {2,3}ACTIVE $/);
		expect(visibleWidth(sidebar!)).toBe(Math.floor(100 / 3) + 2);
		expect(rendered).toContain("[ + New profile ]");
		settings.setModelRole("default", "provider-a/model-2");
		rendered = dialog.render(60).join("\n");
		const activeLine = rendered.split("\n").find(line => line.includes("Active"));
		const otherLine = rendered.split("\n").find(line => line.includes("Other"));
		expect(activeLine).toBeDefined();
		expect(activeLine).not.toContain("ACTIVE");
		expect(otherLine).toContain("ACTIVE");

		await dialog.processInput("\x1b[B");
		expect(dialog.debugState().selectedProfile).toBe("Other");
		await dialog.processInput("e");
		await dialog.processInput("\x7f".repeat("Other".length));
		await dialog.paste("Renamed");
		await dialog.processInput("\n");
		rendered = dialog.render(60).join("\n");
		expect(rendered).toContain("Renamed");
		expect(rendered).not.toContain("Other");

		await dialog.processInput("\x1b[A");
		expect(dialog.debugState().selectedProfile).toBe(longName);
		await dialog.processInput("\x1b[B");
		await dialog.processInput("\x1b[B");
		expect(dialog.debugState().selectedProfile).toBeNull();
		rendered = dialog.render(60).join("\n");
		expect(rendered).toContain("> [ + New profile ]");
		await dialog.processInput("\t");
		expect(dialog.debugState().panel).toBe("profiles");
		await dialog.processInput("\x1b[C");
		expect(dialog.debugState().panel).toBe("profiles");

		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("create-profile");
	});

	test("uses role tags as labels and selectors as descriptions", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		await store.create(
			{ default: "provider-a/model-1:high", designer: "provider-a/model-2" },
			"Roles",
		);

		const settings = testSettings({
			cycleOrder: ["designer", "title"],
			global: {
				default: "provider-a/model-1:high",
				designer: "provider-a/model-2",
			},
		});
		const dialog = openDialog({
			store,
			settings,
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});

		await dialog.processInput("\t");
		const rendered = dialog.render(100).join("\n");
		const defaultLine = rendered.split("\n").find(line => line.includes("DEFAULT"));

		expect(defaultLine).toBeDefined();
		expect(defaultLine?.indexOf("DEFAULT") ?? -1).toBeLessThan(
			defaultLine?.indexOf("provider-a/model-1:high") ?? -1,
		);
		expect(defaultLine).not.toContain(" · DEFAULT");
		expect(rendered).not.toContain("Default");
		expect(rendered).not.toContain("Fast");
		expect(rendered).not.toContain("Thinking");
		expect(rendered).toContain("designer");
		expect(rendered).toContain("title");
	});

	test("model picker resolves thinking suffixes and keeps unavailable selectors out of the list", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		const profile = await store.create({ default: "provider-a/model-1:high" }, "Work");
		const dialog = openDialog({
			store,
			settings: testSettings(),
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});

		await dialog.processInput("\t");
		await dialog.processInput("\n");
		let picker = dialog.debugState().pickModel as Record<string, unknown>;
		expect(picker.currentSelector).toBe("provider-a/model-1:high");
		expect(picker.resolvedCurrentSelector).toBe("provider-a/model-1");
		expect(picker.selectedItemLabel).toBe("provider-a/model-1");
		expect(picker.filteredItemCount).toBe(25);
		let rendered = dialog.render(100).join("\n");
		expect(rendered).toContain("Current assignment: provider-a/model-1:high");
		expect(rendered).not.toContain("Unavailable:");

		// The selected model offers auto alongside its declared efforts.
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("pick-effort");
		let effort = dialog.debugState().pickEffort as Record<string, unknown>;
		expect(effort.selectedItemLabel).toBe("high");
		const effortRows = dialog.render(100);
		expect(effortRows).toHaveLength(viewport.rows);
		const effortTitle = effortRows.findIndex(line => line.includes("Pick Reasoning Effort · Default"));
		expect(effortTitle).toBeGreaterThan(0);
		expect(effortRows.slice(0, effortTitle).every(line => line.trim() === "")).toBe(true);
		expect(effortRows.at(-2)).toContain("Esc");
		rendered = effortRows.join("\n");
		expect(rendered).toContain("Pick Reasoning Effort · Default");
		expect(rendered).toContain("low");
		expect(rendered).toContain("medium");
		expect(rendered).toContain("high");
		expect(rendered).toContain("Auto-detect per prompt");

		await dialog.processInput("\x1b[A");
		await dialog.processInput("\x1b[A");
		await dialog.processInput("\n");
		expect(store.profiles[0]?.models.default).toBe("provider-a/model-1:low");

		// Reopening the same model preselects its stored effort.
		await dialog.processInput("\n");
		await dialog.processInput("\n");
		effort = dialog.debugState().pickEffort as Record<string, unknown>;
		expect(effort.selectedItemLabel).toBe("low");
		await dialog.processInput("\x1b");
		expect(dialog.debugState().mode).toBe("pick-model");
		await dialog.processInput("\x1b");
		expect(dialog.debugState().mode).toBe("browse");

		await store.setModel(profile.id, "default", "missing/model:high");
		await dialog.processInput("\n");
		picker = dialog.debugState().pickModel as Record<string, unknown>;
		expect(picker.currentSelector).toBe("missing/model:high");
		expect(picker.resolvedCurrentSelector).toBeNull();
		expect(picker.filteredItemCount).toBe(25);
		rendered = dialog.render(100).join("\n");
		expect(rendered).toContain("Saved selector is not currently available: missing/model:high");
		expect(rendered).not.toContain("Unavailable:");

		// Delete clears the unavailable assignment back to Auto.
		await dialog.processInput("\x1b[3~");
		expect(dialog.debugState().mode).toBe("browse");
		expect(store.profiles[0]?.models.default).toBeUndefined();
	});

	test("sets Task to auto, remembers the choice, and keeps it distinct from inheritance", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		await store.create({ task: "provider-a/model-1" }, "Work");
		const settings = testSettings();
		const dialog = openDialog({
			store,
			settings,
			models: fakeModels(),
			pi: {
				setModel: async () => { throw new Error("Task must not switch the current model"); },
				setThinkingLevel: () => { throw new Error("Task must not change the current effort"); },
			},
			done: () => {},
		});

		await dialog.processInput("\t");
		for (let i = 0; i < 40 && dialog.debugState().selectedRole !== "task"; i++) {
			await dialog.processInput("\x1b[B");
		}
		expect(dialog.debugState().selectedRole).toBe("task");
		await dialog.processInput("t");
		await dialog.processInput("\x1b[B\x1b[B\n"); // default → off → auto
		expect(store.profiles[0]?.models.task).toBe("provider-a/model-1:auto");

		await dialog.processInput("\t\n");
		expect(dialog.debugState().error).toBeNull();
		expect(settings.getModelRole("task")).toBe("provider-a/model-1:auto");

		await dialog.processInput("\tt");
		expect(dialog.debugState().pickEffort).toMatchObject({ selectedItemLabel: "auto" });
		await dialog.processInput("\x1b[A\x1b[A\n");
		expect(store.profiles[0]?.models.task).toBe("provider-a/model-1");
	});

	test("does not offer auto for an unverified reasoning model", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		await store.create({ default: "provider-a/model-1" }, "Work");
		const model = fakeModel("provider-a", "model-1");
		model.thinking = { ...model.thinking!, unverified: true };
		const dialog = openDialog({
			store,
			settings: testSettings(),
			models: { ...fakeModels(), list: () => [model], resolve: () => model },
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});

		await dialog.processInput("\tt");
		const rendered = dialog.render(100).join("\n");
		expect(rendered).toContain("Pick Reasoning Effort");
		expect(rendered).not.toContain("Auto-detect per prompt");
	});

	test("model picker offers only models eligible for the selected role", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		await store.create({ default: "provider-a/model-1", image: "provider-c/image-1" }, "Media");
		const dialog = openDialog({
			store,
			settings: testSettings({ global: { default: "provider-a/model-1" } }),
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});

		await dialog.processInput("\t");
		for (let i = 0; i < 40 && dialog.debugState().selectedRole !== "image"; i++) {
			await dialog.processInput("\x1b[B");
		}
		expect(dialog.debugState().selectedRole).toBe("image");

		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("pick-model");
		let picker = dialog.debugState().pickModel as Record<string, unknown>;
		expect(picker.filteredItemCount).toBe(2);
		expect(picker.resolvedCurrentSelector).toBe("provider-c/image-1");
		const unfiltered = dialog.render(viewport.columns);
		expect(unfiltered).toHaveLength(viewport.rows);

		for (const ch of "image-2") await dialog.processInput(ch);
		picker = dialog.debugState().pickModel as Record<string, unknown>;
		expect(picker.filteredItemCount).toBe(1);
		const filtered = dialog.render(viewport.columns);
		expect(filtered).toHaveLength(viewport.rows);
		expect(filtered[0]).toBe(unfiltered[0]);
		expect(filtered.at(-2)).toBe(unfiltered.at(-2));
		await dialog.paste("zzzzzzzzzzzzzzzz");
		const empty = dialog.render(viewport.columns);
		expect(empty).toHaveLength(viewport.rows);
		expect(empty.join("\n")).toContain("No matching models");
		expect(empty.at(-2)).toBe(unfiltered.at(-2));
		await dialog.processInput("\x1f");
		await dialog.processInput("\n");
		expect(store.profiles[0]?.models.image).toBe("provider-c/image-2");
	});

	test("shows fallbacks in retry order and edits reasoning without changing the model", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		await store.create({ default: "provider-b/model-1:hi" }, "Work", {
			default: ["provider-a/model-1:high", "provider-a/model-2"],
		});
		const settings = testSettings();
		const dialog = openDialog({
			store,
			settings,
			models: { ...fakeModels(), previewAuto: () => new Map([["smol", fakeModel("provider-b", "model-1")]]) },
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});

		await dialog.processInput("\t");
		for (const width of [40, 68, 120]) {
			const lines = dialog.render(width);
			const primary = lines.findIndex(line => line.includes("DEFAULT"));
			const primaryColumn = lines[primary]?.indexOf("provider-b/") ?? -1;
			expect(primaryColumn).toBeGreaterThan(0);
			for (const [offset, selector] of [[1, "-> provider-a/model-1"], [2, "-> provider-a/model-2"]] as const) {
				const line = lines[primary + offset];
				const arrow = line.indexOf("-> provider-a/");
				expect(arrow).toBeGreaterThan(0);
				expect(visibleWidth(line.slice(0, arrow))).toBe(visibleWidth(lines[primary].slice(0, primaryColumn)) - 1);
				if (width > 40) expect(line).toContain(selector);
			}
			expect(lines.find(line => line.includes("SMOL"))).toContain(width > 40 ? "auto -> provider-b/" : "auto ->");
		}
		await dialog.processInput("t");
		const effort = dialog.render(120).join("\n");
		expect(effort).toContain("Deep reasoning");
		expect(effort).not.toMatch(/\btokens?\b/i);
		await dialog.processInput("\x1b[A");
		await dialog.processInput("\n");
		expect(store.profiles[0]?.models.default).toBe("provider-b/model-1:medium");

		await dialog.processInput("\x1b[B");
		await dialog.processInput("]");
		await dialog.processInput("t");
		const fallbackEfforts = dialog.render(120).join("\n");
		expect(fallbackEfforts).toContain("Inherit the primary model's reasoning effort");
		expect(fallbackEfforts).not.toContain("Auto-detect per prompt");
		await dialog.processInput("\x1b");
		await dialog.processInput("x");
		expect(store.profiles[0]?.fallbackChains?.default).toEqual(["provider-a/model-2"]);
		expect(settings.getModelRole("default")).toBeUndefined();
	});

	test("selecting a fallback highlights only its parent role label", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		await store.create({ default: "provider-a/model-1" }, "Work", {
			default: ["provider-a/model-2"],
		});
		const dialog = openDialog({
			store,
			settings: testSettings(),
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		});

		const accent = new SgrState().feed(theme.fgSgr("accent")).open();
		const highlighted = (text: string) => {
			const row = dialog.render(100, { ansi: true }).find(line => line.includes(text));
			if (!row) throw new Error(`Missing rendered text: ${text}`);
			const state = new SgrState().feed(row.slice(0, row.indexOf(text))).open();
			return state.slice(2, -1).split(";").includes(accent.slice(2, -1));
		};
		expect(highlighted("DEFAULT")).toBe(true);
		expect(highlighted("provider-a/model-1")).toBe(true);
		expect(highlighted("provider-a/model-2")).toBe(false);

		await dialog.processInput("\t");
		expect(highlighted("DEFAULT")).toBe(true);
		expect(highlighted("provider-a/model-1")).toBe(true);
		await dialog.processInput("\x1b[B");
		expect(highlighted("DEFAULT")).toBe(true);
		expect(highlighted("provider-a/model-1")).toBe(false);
		expect(highlighted("->")).toBe(true);
		await dialog.processInput("\x1b[B");
		expect(highlighted("DEFAULT")).toBe(false);
	});

	test("Ctrl+C closes from every nested screen", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		await store.create({ default: "provider-a/model-1:high" }, "Work");

		const enterNestedModes: Array<{
			mode: string;
			enter: (dialog: { processInput(raw: string): Promise<void> }) => Promise<void>;
		}> = [
			{ mode: "browse", enter: async () => {} },
			{ mode: "search-profiles", enter: dialog => dialog.processInput("/") },
			{ mode: "rename", enter: dialog => dialog.processInput("e") },
			{ mode: "create-profile", enter: dialog => dialog.processInput("n") },
			{ mode: "confirm-delete", enter: dialog => dialog.processInput("d") },
			{
				mode: "pick-model",
				enter: async dialog => {
					await dialog.processInput("\t");
					await dialog.processInput("\n");
				},
			},
			{
				mode: "pick-effort",
				enter: async dialog => {
					await dialog.processInput("\t");
					await dialog.processInput("\n");
					await dialog.processInput("\n");
				},
			},
		];

		for (const nested of enterNestedModes) {
			let closed = 0;
			const dialog = openDialog({
				store,
				settings: testSettings(),
				models: fakeModels(),
				pi: { setModel: async () => true, setThinkingLevel: () => {} },
				done: () => closed++,
			});
			await nested.enter(dialog);
			expect(dialog.debugState().mode).toBe(nested.mode);
			await dialog.processInput("\x03");
			expect(closed).toBe(1);
		}
	});

	test("keeps the selection cursor in the focused pane across layout changes", async () => {
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		const terminal = { ...viewport };
		const dialog = openDialog({
			store,
			settings: testSettings(),
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		}, terminal);
		await dialog.processInput("n");
		await dialog.processInput("\n");

		let cursorLines = dialog.render(100).filter(line => line.includes(">"));
		expect(cursorLines).toHaveLength(1);
		expect(cursorLines[0].indexOf(">")).toBeLessThan(35);

		await dialog.processInput("\t");
		expect(dialog.debugState().panel).toBe("details");
		cursorLines = dialog.render(100).filter(line => line.includes(">"));
		expect(cursorLines).toHaveLength(1);
		expect(cursorLines[0].indexOf(">")).toBeGreaterThan(35);

		terminal.rows = 8;
		cursorLines = dialog.render(40).filter(line => line.includes(">"));
		expect(cursorLines).toHaveLength(1);
		expect(cursorLines[0]).toContain("DEFAULT");
		expect(dialog.debugState().selectedRole).toBe("default");
		terminal.rows = 24;
		cursorLines = dialog.render(100).filter(line => line.includes(">"));
		expect(cursorLines).toHaveLength(1);
		expect(cursorLines[0].indexOf(">")).toBeGreaterThan(35);

		await dialog.processInput("\x1b[C");
		expect(dialog.debugState().panel).toBe("details");
		await dialog.processInput("\x1b[D");
		expect(dialog.debugState().panel).toBe("profiles");
		cursorLines = dialog.render(100).filter(line => line.includes(">"));
		expect(cursorLines).toHaveLength(1);
		expect(cursorLines[0].indexOf(">")).toBeLessThan(35);
	});

	test("every overlay mode renders within terminal width and height", async () => {
		const terminal = { rows: 24, columns: 100 };
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		const settings = testSettings({ global: { default: "provider-a/model-1" } });

		const dialog = openDialog({
			store,
			settings,
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		}, terminal);
		const fits = () => {
			for (const width of [40, 60, 100]) {
				const lines = dialog.render(width);
				expect(lines.length).toBeLessThanOrEqual(terminal.rows);
				for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			}
		};

		fits();
		await dialog.processInput("n");
		expect(dialog.debugState().mode).toBe("create-profile");
		fits();
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("browse");
		fits();
		await dialog.processInput("/");
		expect(dialog.debugState().mode).toBe("search-profiles");
		fits();
		await dialog.processInput("\x1b");
		await dialog.processInput("e");
		expect(dialog.debugState().mode).toBe("rename");
		fits();
		const rename = dialog.render(100);
		expect(rename).toHaveLength(terminal.rows);
		expect(rename.at(-6)).toContain("Rename Profile");
		await dialog.processInput("\x1b");
		await dialog.processInput("d");
		expect(dialog.debugState().mode).toBe("confirm-delete");
		fits();
		const confirm = dialog.render(100);
		expect(confirm).toHaveLength(terminal.rows);
		expect(confirm.findIndex(line => line.includes("Delete Profile"))).toBeGreaterThan(0);
		expect(confirm.at(-2)).toContain("Esc");
		await dialog.processInput("\x1b");
		await dialog.processInput("\t");
		fits();
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("pick-model");
		fits();
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("pick-effort");
		fits();
	});

	test("picker windows follow terminal height and recover selection", async () => {
		const terminal = { rows: 24, columns: 100 };
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		await store.create({ default: "provider-a/model-1" }, "Work");
		const settings = testSettings({ global: { default: "provider-a/model-1" } });
		let closed = false;
		const dialog = openDialog({
			store,
			settings,
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {
				closed = true;
			},
		}, terminal);

		await dialog.processInput("\t");
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("pick-model");
		terminal.rows = 10;
		let rendered = dialog.render(48);
		expect(rendered.length).toBeLessThanOrEqual(10);
		expect(rendered.join("\n")).toContain("model-1");

		for (const ch of "model-2") await dialog.processInput(ch);
		expect((dialog.debugState().pickModel as Record<string, unknown>)?.query).toBe("model-2");
		const originalSelector = store.profiles[0]?.models.default;

		terminal.rows = 5;
		rendered = dialog.render(40);
		expect(rendered.length).toBeLessThanOrEqual(5);
		expect(rendered.join("\n")).toContain("Terminal too small");
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("pick-model");
		expect(store.profiles[0]?.models.default).toBe(originalSelector);

		terminal.rows = 10;
		rendered = dialog.render(80);
		expect(rendered.length).toBeLessThanOrEqual(10);
		expect((dialog.debugState().pickModel as Record<string, unknown>)?.query).toBe("model-2");
		expect(rendered.join("\n")).toContain("model-2");

		terminal.rows = 5;
		dialog.render(40);
		await dialog.processInput("\x1b");
		expect(closed).toBe(true);
	});

	test("effort list uses available height, keeps selection visible, and restores", async () => {
		const terminal = { rows: 24, columns: 100 };
		const store = new ProfileStore({ agentDir: dir });
		await store.load();
		await store.create({ default: "provider-a/model-1" }, "Work");
		const dialog = openDialog({
			store,
			settings: testSettings(),
			models: fakeModels(),
			pi: { setModel: async () => true, setThinkingLevel: () => {} },
			done: () => {},
		}, terminal);

		await dialog.processInput("\t");
		await dialog.processInput("\n");
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("pick-effort");
		let rendered = dialog.render(100);
		expect(rendered.length).toBeLessThanOrEqual(24);
		for (const effort of ["default", "auto", "min", "low", "medium", "high", "xhigh", "max"]) {
			expect(rendered.join("\n")).toContain(effort);
		}

		terminal.rows = 10;
		rendered = dialog.render(48);
		expect(rendered.length).toBeLessThanOrEqual(10);
		const visibleAtTen = ["default", "auto", "min", "low", "medium", "high", "xhigh", "max"].filter(effort =>
			rendered.join("\n").includes(effort),
		);
		expect(visibleAtTen.length).toBeLessThanOrEqual(5);
		for (let i = 0; i < 3; i++) await dialog.processInput("\x1b[B");
		expect((dialog.debugState().pickEffort as Record<string, unknown>)?.selectedItemLabel).toBe("max");
		rendered = dialog.render(48);
		expect(rendered.length).toBeLessThanOrEqual(10);
		expect(rendered.join("\n")).toContain("max");

		const setModel = store.setModel.bind(store);
		store.setModel = async () => {
			throw new Error("effort refused for test");
		};
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("pick-effort");
		rendered = dialog.render(48);
		expect(rendered.length).toBeLessThanOrEqual(10);
		expect(rendered.join("\n")).toContain("effort refused for test");
		const visibleWithStatus = ["default", "auto", "min", "low", "medium", "high", "xhigh", "max"].filter(effort =>
			rendered.join("\n").includes(effort),
		);
		expect(visibleWithStatus.length).toBeLessThanOrEqual(4);

		terminal.rows = 24;
		rendered = dialog.render(100);
		expect(rendered.length).toBeLessThanOrEqual(24);
		expect((dialog.debugState().pickEffort as Record<string, unknown>)?.selectedItemLabel).toBe("max");
		for (const effort of ["default", "auto", "min", "low", "medium", "high", "xhigh", "max"]) {
			expect(rendered.join("\n")).toContain(effort);
		}
		store.setModel = setModel;
		await dialog.processInput("\n");
		expect(dialog.debugState().mode).toBe("browse");
		expect(store.profiles[0]?.models.default).toBe("provider-a/model-1:max");
	});
});
