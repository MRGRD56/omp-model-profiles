import { describe, expect, test } from "bun:test";
import type { ExtensionTheme } from "@oh-my-pi/pi-coding-agent/extensibility/extensions/render-types";
import { createRoot, type KeyEvent, UiNode } from "@oh-my-pi/pi-tui";
import "@oh-my-pi/pi-tui/term/backend";
import { paintNode, staticEnvironment } from "@oh-my-pi/pi-tui/term/paint";
import { visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { bold, inverse, italic, strikethrough, underline } from "@oh-my-pi/pi-tui/theme/theme";
import { LoadingProfilesDialog, type LoadedProfilesView } from "../src/loading-profiles-dialog";

const theme: ExtensionTheme = Object.assign(currentTheme(), { bold, inverse, italic, strikethrough, underline });
const ui = { size: () => ({ rows: 24, columns: 60 }), requestRender() {} };

function show(dialog: LoadingProfilesDialog) {
	return createRoot(disposeRoot => {
		const node = dialog.view();
		const paint = staticEnvironment(theme);
		return {
			render: (width = 60) => paintNode(paint, node, width).rows,
			key: (id: string) => node.handlers.onKey?.({ id, kind: "press", raw: "" } satisfies KeyEvent),
			dispose: () => { disposeRoot(); dialog.dispose(); },
		};
	});
}

function ready(label = "READY", key: (id: string) => void = () => {}, dispose = () => {}): LoadedProfilesView {
	return {
		view: () => new UiNode("text", { text: label }),
		onKey: event => { key(event.id); return true; },
		onPaste: () => true,
		dispose,
	};
}

const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));

describe("LoadingProfilesDialog", () => {
	test("stays blank until the delay, then renders loading and switches to the ready dialog", async () => {
		const pending = Promise.withResolvers<LoadedProfilesView>();
		let loadStarted = false;
		let showLoading: (() => void) | undefined;
		let loadingDelay: number | undefined;
		const receivedInput: string[] = [];
		const dialog = new LoadingProfilesDialog(ui, theme, {
			load: () => {
				loadStarted = true;
				return pending.promise;
			},
			done: () => {},
			onError: error => {
				throw error;
			},
			scheduleLoading: (show, delayMs) => {
				showLoading = show;
				loadingDelay = delayMs;
				return () => {};
			},
		});
		const screen = show(dialog);

		// Construction and even an event-loop turn before mounting must not load.
		await nextTurn();
		expect(loadStarted).toBe(false);
		expect(screen.render()).toEqual([]);
		expect(loadStarted).toBe(false);
		await nextTurn();
		expect(loadStarted).toBe(true);
		screen.key("x");
		expect(receivedInput).toEqual([]);

		expect(loadingDelay).toBe(600);
		showLoading?.();
		const loading = screen.render();
		expect(loading).toHaveLength(24);
		expect(loading[8]).toContain("Model Profiles");
		expect(loading.join("\n")).toContain("Loading model profiles…");
		expect(loading.join("\n")).toContain("Esc / Ctrl+C close");
		expect(loading.every(line => visibleWidth(line) <= 60)).toBe(true);

		pending.resolve(ready("READY", id => receivedInput.push(id)));
		await nextTurn();
		expect(screen.render()).toEqual(["READY"]);
		screen.key("x");
		expect(receivedInput).toEqual(["x"]);
		screen.dispose();
	});

	test("Ctrl+C closes during loading and a late result cannot reopen the dialog", async () => {
		const pending = Promise.withResolvers<LoadedProfilesView>();
		let closed = 0;
		let loadingCancelled = false;
		let readyDialogDisposed = false;
		const dialog = new LoadingProfilesDialog(ui, theme, {
			load: () => pending.promise,
			done: () => closed++,
			onError: error => {
				throw error;
			},
			scheduleLoading: () => () => {
				loadingCancelled = true;
			},
		});

		const screen = show(dialog);
		screen.render();
		await nextTurn();
		screen.key("ctrl+c");
		expect(closed).toBe(1);
		expect(loadingCancelled).toBe(true);

		pending.resolve(ready("MUST NOT RENDER", undefined, () => { readyDialogDisposed = true; }));
		await nextTurn();

		expect(readyDialogDisposed).toBe(true);
		expect(screen.render()).toEqual([]);
		screen.key("ctrl+c");
		expect(closed).toBe(1);
		screen.dispose();
	});

	test("fast loading never displays the spinner", async () => {
		let showLoading: (() => void) | undefined;
		const dialog = new LoadingProfilesDialog(ui, theme, {
			load: async () => ready(),
			done() {},
			onError: error => { throw error; },
			scheduleLoading: show => {
				showLoading = show;
				return () => {};
			},
		});
		const screen = show(dialog);
		expect(screen.render()).toEqual([]);
		await nextTurn();
		expect(screen.render()).toEqual(["READY"]);
		showLoading?.();
		expect(screen.render()).toEqual(["READY"]);
		screen.dispose();
	});

	test("closing after the blank frame cancels work before it starts", async () => {
		let started = false;
		let closed = 0;
		const dialog = new LoadingProfilesDialog(ui, theme, {
			load: async () => {
				started = true;
				return ready();
			},
			done: () => closed++,
			onError: error => { throw error; },
		});
		const screen = show(dialog);
		screen.render();
		screen.key("escape");
		await nextTurn();
		expect(started).toBe(false);
		expect(closed).toBe(1);
		screen.dispose();
	});

	test("a loading failure closes only its own overlay and the next opening can succeed", async () => {
		const failure = new Error("Cannot read profiles");
		const errors: unknown[] = [];
		let closed = 0;
		const dialog = new LoadingProfilesDialog(ui, theme, {
			load: () => { throw failure; },
			done: () => closed++,
			onError: error => errors.push(error),
		});
		const screen = show(dialog);
		screen.render();
		await nextTurn();
		expect(errors).toEqual([failure]);
		expect(closed).toBe(1);
		screen.dispose();

		const reopened = show(new LoadingProfilesDialog(ui, theme, {
			load: async () => ready(),
			done: () => closed++,
			onError: error => errors.push(error),
		}));
		expect(reopened.render()).toEqual([]);
		await nextTurn();
		expect(reopened.render()).toEqual(["READY"]);
		expect(errors).toEqual([failure]);
		expect(closed).toBe(1);
		reopened.dispose();
	});
});
