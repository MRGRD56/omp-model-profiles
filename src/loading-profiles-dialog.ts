import type { ExtensionTheme, ExtensionUiHost } from "@oh-my-pi/pi-coding-agent/extensibility/extensions/render-types";
import { type JSXNode, type KeyEvent, type PasteEvent, signal, UiNode } from "@oh-my-pi/pi-tui";
import { truncate, visibleWidth } from "@oh-my-pi/pi-tui/text/width";

const DEFAULT_LOADING_DELAY_MS = 600;
const SPINNER_INTERVAL_MS = 120;
const PANEL_WIDTH = 52;

export interface LoadedProfilesView {
	view(): JSXNode;
	onKey(event: KeyEvent): boolean;
	onPaste(event: PasteEvent): boolean;
	dispose(): void;
}

export interface LoadingProfilesDialogDeps {
	load: () => Promise<LoadedProfilesView>;
	done: () => void;
	onError: (error: unknown) => void;
	scheduleLoading?: (show: () => void, delayMs: number) => () => void;
}

function fit(text: string, width: number): string {
	if (width <= 0) return "";
	return truncate(text, width, "…", true);
}

export class LoadingProfilesDialog {
	readonly #ui: Pick<ExtensionUiHost, "size" | "requestRender">;
	readonly #theme: ExtensionTheme;
	readonly #deps: LoadingProfilesDialogDeps;
	#started = false;
	#loadImmediate: NodeJS.Immediate | undefined;
	#cancelLoadingDelay: (() => void) | undefined;
	#spinnerTimer: NodeJS.Timeout | undefined;
	readonly #spinnerIndex = signal<number | undefined>(undefined);
	readonly #dialog = signal<LoadedProfilesView | undefined>(undefined);
	#disposed = false;

	constructor(ui: Pick<ExtensionUiHost, "size" | "requestRender">, theme: ExtensionTheme, deps: LoadingProfilesDialogDeps) {
		this.#ui = ui;
		this.#theme = theme;
		this.#deps = deps;
	}

	view(): UiNode {
		return new UiNode("col", {
			children: () => this.#dialog()?.view() ?? new UiNode("canvas", { paint: (width: number) => this.render(width) }),
			onKey: (event: KeyEvent) => this.onKey(event),
			onPaste: (event: PasteEvent) => this.#dialog.peek()?.onPaste(event) ?? true,
		});
	}

	onKey(event: KeyEvent): boolean {
		if (this.#disposed || event.kind === "release") return true;
		const dialog = this.#dialog.peek();
		if (dialog) return dialog.onKey(event);
		if (event.id === "escape" || event.id === "ctrl+c") {
			this.dispose();
			this.#deps.done();
		}
		return true;
	}

	render(width: number): readonly string[] {
		if (!this.#started && !this.#disposed) {
			this.#started = true;
			// The host attaches the overlay after the factory returns. Start work
			// on the next turn, after this blank frame has reached the terminal.
			this.#loadImmediate = setImmediate(() => {
				this.#loadImmediate = undefined;
				if (this.#disposed) return;
				this.#startLoading();
			});
		}
		const spinnerIndex = this.#spinnerIndex();
		if (this.#disposed || spinnerIndex === undefined) return [];
		const height = this.#ui.size().rows;
		if (height <= 0 || width <= 0) return [];
		const frames = this.#theme.symbols.activityFrames;
		const spinner = frames[spinnerIndex % Math.max(1, frames.length)] ?? "·";
		if (height < 7 || width < 12) return [truncate(`${spinner} Loading model profiles…`, width)];

		const panelWidth = Math.min(PANEL_WIDTH, width);
		const innerWidth = panelWidth - 4;
		const box = this.#theme.symbols.box;
		const title = truncate(" Model Profiles ", innerWidth);
		const topFill = Math.max(0, panelWidth - 3 - visibleWidth(title));
		const lines = [
			this.#theme.fg("border", box.topLeft + box.horizontal) +
				this.#theme.bold(this.#theme.fg("accent", title)) +
				this.#theme.fg("border", box.horizontal.repeat(topFill) + box.topRight),
			`${this.#theme.fg("border", box.vertical)} ${fit("", innerWidth)} ${this.#theme.fg("border", box.vertical)}`,
			`${this.#theme.fg("border", box.vertical)} ${fit(`${this.#theme.fg("accent", spinner)} Loading model profiles…`, innerWidth)} ${this.#theme.fg("border", box.vertical)}`,
			`${this.#theme.fg("border", box.vertical)} ${fit("", innerWidth)} ${this.#theme.fg("border", box.vertical)}`,
			this.#theme.fg("border", box.teeRight + box.horizontal.repeat(Math.max(0, panelWidth - 2)) + box.teeLeft),
			`${this.#theme.fg("border", box.vertical)} ${fit(this.#theme.fg("dim", "Esc / Ctrl+C close"), innerWidth)} ${this.#theme.fg("border", box.vertical)}`,
			this.#theme.fg("border", box.bottomLeft + box.horizontal.repeat(Math.max(0, panelWidth - 2)) + box.bottomRight),
		];
		const left = " ".repeat(Math.floor((width - panelWidth) / 2));
		const top = Math.floor((height - lines.length) / 2);
		const bottom = height - top - lines.length;
		return [
			...Array.from({ length: top }, () => ""),
			...lines.map(line => left + line),
			...Array.from({ length: bottom }, () => ""),
		];
	}

	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#clearTimers();
		this.#dialog.peek()?.dispose();
		this.#dialog.set(undefined);
	}

	#startLoading(): void {
		if (this.#deps.scheduleLoading) {
			this.#cancelLoadingDelay = this.#deps.scheduleLoading(() => this.#beginLoadingScreen(), DEFAULT_LOADING_DELAY_MS);
		} else {
			const loadingDelay = setTimeout(() => this.#beginLoadingScreen(), DEFAULT_LOADING_DELAY_MS);
			this.#cancelLoadingDelay = () => clearTimeout(loadingDelay);
		}
		void Promise.try(() => this.#deps.load()).then(
			dialog => this.#finishLoading(dialog),
			error => this.#failLoading(error),
		);
	}

	#beginLoadingScreen(): void {
		if (this.#disposed || this.#dialog.peek()) return;
		this.#spinnerIndex.set(0);
		this.#spinnerTimer = setInterval(() => {
			this.#spinnerIndex.set((this.#spinnerIndex.peek() ?? 0) + 1);
			this.#ui.requestRender();
		}, SPINNER_INTERVAL_MS);
		this.#ui.requestRender();
	}

	#finishLoading(dialog: LoadedProfilesView): void {
		if (this.#disposed) {
			dialog.dispose();
			return;
		}
		this.#clearTimers();
		this.#dialog.set(dialog);
		this.#ui.requestRender();
	}

	#failLoading(error: unknown): void {
		if (this.#disposed) return;
		this.dispose();
		this.#deps.onError(error);
		this.#deps.done();
	}

	#clearTimers(): void {
		clearImmediate(this.#loadImmediate);
		this.#loadImmediate = undefined;
		this.#cancelLoadingDelay?.();
		clearInterval(this.#spinnerTimer);
		this.#cancelLoadingDelay = undefined;
		this.#spinnerTimer = undefined;
	}
}
