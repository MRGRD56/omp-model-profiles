/** @jsxImportSource @oh-my-pi/pi-tui */
import { signal, UiNode, type JSXNode, type KeyEvent, type PasteEvent, type TextEdit } from "@oh-my-pi/pi-tui";
import { type Block, defineRolePainter, EMPTY_BLOCK, painterFor } from "@oh-my-pi/pi-tui/term/paint";
import { widgetContext, widgetFor } from "@oh-my-pi/pi-tui/term/widgets";
import { padTo, truncate, visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import type { TspPickerItem, TspPickerProps } from "@oh-my-pi/pi-wire";
import type { ExtensionTheme, ExtensionUiHost } from "@oh-my-pi/pi-coding-agent/extensibility/extensions/render-types";

export type DialogHost = Pick<ExtensionUiHost, "size" | "requestRender">;
export type Mode = "browse" | "search-profiles" | "rename" | "create-profile" | "create-role" | "confirm-delete" | "confirm-delete-role" | "pick-model" | "pick-effort";
export type Panel = "profiles" | "details";
export interface StatusText { text: string; color: string }

export interface ProfileItem extends TspPickerItem { active?: boolean }
export interface RoleItem extends TspPickerItem { parent?: string }

export interface DialogScreen {
	mode: Mode;
	panel: Panel;
	title: string;
	label?: StatusText;
	status?: StatusText;
	footer: string;
}

type PickerKind = "profiles" | "details" | "models" | "efforts";
type FieldKind = "search" | "name" | "modelQuery";
interface PickerProps {
	items: readonly TspPickerItem[];
	selected: string | undefined;
	empty?: string;
	current?: readonly string[];
}

export interface ProfilesView {
	view: JSXNode;
	key(target: PickerKind | FieldKind, key: KeyEvent): boolean;
	paste(target: FieldKind, paste: PasteEvent): boolean;
}

const FRAME_ROLE = "omp-model-profiles.frame";
const PICKER_ROLE = "omp-model-profiles.list";
const INPUT_ROLE = "omp-model-profiles.input";
const WIDE_MIN_COLUMNS = 72;

export function oneLine(text: string): string {
	return sanitizeText(text).replace(/\s+/g, " ").trim();
}

/** Keep normal input editing and cursor positioning while custom() focuses the dialog root. */
const inputLook = <input /> as UiNode;
defineRolePainter("input", INPUT_ROLE, (node, cx) => {
	// The role's own TSX declaration supplies these terminal-only facts.
	const props = node.props() as { term: { focused: boolean } };
	const focused = props.term.focused;
	return painterFor(inputLook)!(node, { ...cx, focused: () => focused });
});

// These are real picker nodes: their native widget owns key-to-selection behavior.
// This role only supplies the extension's compact rows, parent cue and active marker.
defineRolePainter("picker", PICKER_ROLE, (node, cx) => {
	const { items = [], selected, current, empty, term } = node.props() as TspPickerProps & {
		term: { kind: PickerKind; focused: boolean; maxRows: number };
	};
	const { width, theme } = cx;
	if (width <= 0) return EMPTY_BLOCK;
	const { kind, focused, maxRows } = term;
	if (items.length === 0) return { rows: [theme.fg("muted", truncate(String(empty ?? ""), width))] };
	const cursor = theme.symbols.symbol("nav.cursor") || ">";
	const cursorWidth = visibleWidth(cursor) + 1;
	const activeGlyph = theme.symbols.symbol("status.success") || "✓";
	const activeWidth = visibleWidth(activeGlyph);
	const available = Math.max(0, width - cursorWidth);
	const selectedIndex = items.findIndex(item => item.id === selected);
	const hasSeparator = kind === "profiles" && items.length > 1;
	const count = items.length + Number(hasSeparator);
	const selectedRow = selectedIndex + Number(hasSeparator && selectedIndex === items.length - 1);
	// Center the selected item in the rows actually allocated by the parent.
	const limit = Math.max(1, Math.min(maxRows, cx.height ?? maxRows));
	const start = Math.max(0, Math.min(count - limit, selectedRow - Math.floor(limit / 2)));
	const end = Math.min(count, start + limit);
	const selectedItem = items[selectedIndex] as RoleItem | undefined;
	const parent = selectedItem?.parent;
	const rows: string[] = [];
	for (let row = start; row < end; row++) {
		if (hasSeparator && row === count - 2) {
			rows.push(theme.fg("borderMuted", theme.symbols.sharp.horizontal.repeat(width)));
			continue;
		}
		const item = items[row - Number(hasSeparator && row === count - 1)]!;
		const on = item.id === selected;
		const pointer = padTo(on && focused ? cursor : "", cursorWidth);
		const label = String(item.label);
		const detail = String(item.detail ?? "");
		let line: string;
		switch (kind) {
			case "profiles": {
				const create = row === count - 1;
				const active = (item as ProfileItem).active === true;
				const badge = active && available >= activeWidth + 11 ? "ACTIVE" : "";
				const marker = create ? "" : `${theme.fg("success", padTo(active ? activeGlyph : "", activeWidth))} `;
				const nameWidth = available - (create ? 0 : activeWidth + 1) - (badge ? badge.length + 2 : 0);
				const name = truncate(label, nameWidth, theme.symbols.ellipsis);
				const body = theme.style([active ? "strong" : "", on || create ? "accent" : ""].join(" ").trim(), name);
				line = theme.fg("accent", pointer) + marker + body;
				if (badge) line = padTo(line, width - badge.length) + theme.style("success strong", badge);
				if (on && focused) line = theme.bg("selectedBg", padTo(line, width));
				break;
			}
			case "details": {
				const modelColumn = Math.min(32, Math.floor(available / 2));
				const labelCells = (item as RoleItem).parent ? Math.max(0, modelColumn - 1) : modelColumn;
				const title = padTo(truncate(label, Math.max(0, labelCells - 2)), labelCells);
				const model = truncate(detail, available - labelCells);
				line = on
					? theme.fg("accent", pointer + title + model)
					: pointer + (focused && item.id === parent ? theme.fg("accent", title) : title) + theme.fg("muted", model);
				break;
			}
			case "models":
				line = pointer + label + (current?.includes(item.id) ? theme.fg("muted", " (current)") : "");
				if (on) line = theme.fg("accent", line);
				break;
			case "efforts":
				line = pointer + padTo(label, 9) + theme.fg("muted", detail);
				if (on) line = theme.fg("accent", line);
				break;
		}
		rows.push(truncate(line, width));
	}
	return { rows };
});

/** Minimum space for one usable row plus the screen's chrome. */
function chromeRows(screen: DialogScreen): number {
	const base = 4 + Number(Boolean(screen.status));
	switch (screen.mode) {
		case "browse": return base;
		case "search-profiles": return base + 1;
		case "pick-model": return base + 2;
		case "pick-effort": return base + 1;
		case "rename":
		case "create-role":
		case "create-profile": return base + 1;
		case "confirm-delete-role":
		case "confirm-delete": return base;
	}
}

export function dialogTooSmall(screen: DialogScreen, size: { columns: number; rows: number }): boolean {
	return size.columns < 8 || size.rows <= chromeRows(screen);
}

function pickerRows(screen: DialogScreen, rows: number): number {
	return Math.max(1, rows - chromeRows(screen));
}

const CHILD = { profiles: 0, details: 1, models: 2, efforts: 3, search: 4, name: 5, modelQuery: 6 } as const;

defineRolePainter("col", FRAME_ROLE, (node, cx) => {
	// The frame's own TSX declaration supplies these terminal-only facts.
	const props = node.props() as { term: { screen: DialogScreen; height: number } };
	const { screen, height } = props.term;
	const width = cx.width;
	const rows = Math.min(height, cx.height ?? height);
	if (rows <= 0 || width <= 0) return EMPTY_BLOCK;
	const theme = cx.theme;
	if (dialogTooSmall(screen, { columns: width, rows })) {
		return { rows: [theme.fg("warning", truncate("Terminal too small — resize or Esc to close", width))] };
	}
	const wide = width >= WIDE_MIN_COLUMNS && (screen.mode === "browse" || screen.mode === "search-profiles");
	const sidebarWidth = Math.floor(width / 3);
	const inner = width - 4;
	const box = theme.symbols.box;
	const border = (text: string) => theme.fg("border", text);
	const fit = (text: string, cells: number) => truncate(text, cells, theme.symbols.ellipsis, true);
	const frame = (text: string) => `${border(box.vertical)} ${fit(text, inner)} ${border(box.vertical)}`;
	const rule = (left: string, right: string, middle?: string) => border(middle
		? left + box.horizontal.repeat(sidebarWidth + 2) + middle + box.horizontal.repeat(width - sidebarWidth - 5) + right
		: left + box.horizontal.repeat(width - 2) + right);
	const title = truncate(` ${oneLine(screen.title)} `, width - 5, theme.symbols.ellipsis);
	const out = [border(box.topLeft + box.horizontal) + theme.fg("accent", title) + border(box.horizontal.repeat(width - 3 - visibleWidth(title)) + box.topRight)];
	let cursor: Block["cursor"];
	const nodes = node.children();
	const paint = (kind: keyof typeof CHILD, cols = inner) => cx.paint(nodes[CHILD[kind]]!, cols, pickerRows(screen, rows));
	const append = (kind: keyof typeof CHILD) => {
		const block = paint(kind);
		if (block.cursor) cursor = { row: out.length + block.cursor.row, col: 2 + block.cursor.col };
		for (const line of block.rows) out.push(frame(line));
	};
	const status = (entry: StatusText) => out.push(frame(theme.fg(entry.color, oneLine(entry.text))));
	if (screen.label) status(screen.label);
	switch (screen.mode) {
		case "search-profiles": append("search");
		// fall through to the filtered browse view
		case "browse": {
			const count = pickerRows(screen, rows);
			if (wide) {
				const detailWidth = width - sidebarWidth - 7;
				const left = paint("profiles", sidebarWidth).rows;
				const right = paint("details", detailWidth).rows;
				for (let i = 0; i < count; i++) {
					out.push(`${border(box.vertical)} ${fit(left[i] ?? "", sidebarWidth)} ${border(box.vertical)} ${fit(right[i] ?? "", detailWidth)} ${border(box.vertical)}`);
				}
			} else {
				const body = paint(screen.panel).rows;
				for (let i = 0; i < count; i++) out.push(frame(body[i] ?? ""));
			}
			break;
		}
		case "create-profile":
		case "create-role":
		case "rename": append("name"); break;
		case "confirm-delete-role":
		case "confirm-delete": break;
		case "pick-model":
			append("modelQuery");
			append("models");
			// Keep the search field and footer anchored even when few rows match.
			while (out.length < rows - 3 - Number(Boolean(screen.status))) out.push(frame(""));
			break;
		case "pick-effort": append("efforts"); break;
	}
	out.push(rule(box.teeRight, box.teeLeft, wide ? box.teeUp : undefined));
	if (screen.status) status(screen.status);
	out.push(frame(theme.fg("dim", screen.footer)), rule(box.bottomLeft, box.bottomRight));
	// The fullscreen host centers short views; reserve the empty rows above these sheets.
	if (out.length < rows) {
		const top = rows - out.length;
		out.unshift(...Array<string>(top).fill(""));
		if (cursor) cursor = { row: cursor.row + top, col: cursor.col };
	}
	return { rows: out, cursor };
});

/** Controlled fields keep selection/editing in the native input widget. */
export class DialogField {
	readonly #value = signal({ text: "", cursor: 0 });
	readonly #undo: { text: string; cursor: number }[] = [];
	node!: UiNode;

	get text(): string { return this.#value().text; }
	get cursor(): number { return this.#value().cursor; }

	reset(text = ""): void {
		this.#undo.length = 0;
		this.#value.set({ text, cursor: text.length });
		if (this.node.fieldSelection) this.node.fieldSelection.anchor = null;
	}

	edit(event: TextEdit): boolean {
		const previous = this.#value();
		if (previous.text.length !== event.len) return false;
		// Strip controls without changing ordinary spaces or UTF-16 caret semantics.
		const insert = sanitizeText(event.text).replace(/[\r\n\t]/g, " ");
		const text = previous.text.slice(0, event.from) + insert + previous.text.slice(event.to);
		const changed = text !== previous.text;
		if (changed) this.#undo.push(previous);
		const cursor = Math.max(0, Math.min(text.length, event.cursor + insert.length - event.text.length));
		this.#value.set({ text, cursor });
		return changed;
	}

	undo(): boolean {
		const previous = this.#undo.pop();
		if (!previous) return false;
		this.#value.set(previous);
		return true;
	}
}

export function createProfilesView(options: {
	host: DialogHost;
	screen(): DialogScreen;
	pickers: Record<PickerKind, () => PickerProps>;
	fields: Record<FieldKind, DialogField>;
	select(kind: PickerKind, id: string): void;
	activate(kind: PickerKind, id: string): void;
	fieldChanged(kind: FieldKind): void;
}): ProfilesView {
	const { host, screen, fields } = options;
	const list = (kind: PickerKind) => (
		<picker
			term={() => ({
				role: PICKER_ROLE,
				kind,
				focused: kind === "profiles" || kind === "details" ? screen().panel === kind : true,
				maxRows: Math.min(kind === "efforts" ? 8 : Infinity, pickerRows(screen(), host.size().rows)),
			})}
			items={() => options.pickers[kind]().items}
			selected={() => options.pickers[kind]().selected}
			current={() => options.pickers[kind]().current}
			empty={() => options.pickers[kind]().empty}
			onSelect={id => options.select(kind, id)}
			onActivate={id => options.activate(kind, id)}
		/>
	);
	const input = (kind: FieldKind, prompt?: string) => {
		const field = fields[kind];
		return (
			<input
				term={() => {
					const mode = screen().mode;
					return { role: INPUT_ROLE, focused: kind === "search" ? mode === "search-profiles" : kind === "modelQuery" ? mode === "pick-model" : mode === "rename" || mode === "create-profile" || mode === "create-role" };
				}}
				ref={node => { field.node = node; }}
				text={() => field.text}
				cursor={() => field.cursor}
				prompt={prompt}
				onEdit={event => { if (field.edit(event)) options.fieldChanged(kind); }}
				onUndo={() => { if (field.undo()) options.fieldChanged(kind); }}
			/>
		);
	};
	const frame = new UiNode("col", {
		term: () => ({ role: FRAME_ROLE, screen: screen(), height: host.size().rows }),
		children: [list("profiles"), list("details"), list("models"), list("efforts"),
			input("search", "Search: "), input("name"), input("modelQuery", "Search: ")],
	});
	// These widgets never request a focus change on key/paste; the custom root owns focus.
	const context = (node: UiNode) => widgetContext([frame, node], { focus() {}, pageRows: host.size().rows });
	return {
		view: frame,
		key(target, key) {
			const node = frame.children()[CHILD[target]]!;
			return widgetFor(node)?.key?.(node, key, context(node)) ?? false;
		},
		paste(target, paste) {
			const node = fields[target].node;
			return widgetFor(node)?.paste?.(node, paste, context(node)) ?? false;
		},
	};
}
