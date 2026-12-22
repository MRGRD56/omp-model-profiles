import { getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import { getRoleInfo } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgModelProviderOrder, cfgModelRoleStorage } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { splitUpstreamRouting } from "@oh-my-pi/pi-coding-agent/config/model-selector";
import type { ExtensionTheme } from "@oh-my-pi/pi-coding-agent/extensibility/extensions/render-types";
import {
	buildBrowserItems,
	buildSearchAffinity,
	ModelItemRanker,
	ModelSearchIndex,
	sortModelItems,
	type ModelBrowserItem,
} from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser";
import { AUTO_THINKING, getConfiguredThinkingLevelMetadata, getThinkingLevelMetadata } from "@oh-my-pi/pi-coding-agent/thinking/levels";
import { createRoot, signal, type JSXNode, type KeyEvent, type PasteEvent } from "@oh-my-pi/pi-tui";
import type { TspPickerItem } from "@oh-my-pi/pi-wire";
import { applyProfile, isProfileActive, snapshotLayerModelRoles, snapshotRoleFallbackChains, type ApplySession } from "./apply-profile";
import type { RoleModelCatalog } from "./model-catalog";
import { selectorThinkingLevel } from "./model-selector";
import { nextFreeName, type ModelProfile, type ProfileStore } from "./profile-store";
import {
	createProfilesView,
	DialogField,
	dialogTooSmall,
	oneLine,
	type DialogHost,
	type DialogScreen,
	type Mode,
	type Panel,
	type ProfileItem,
	type ProfilesView,
	type RoleItem,
	type StatusText,
} from "./profiles-view";
import { isBuiltInRole, orderedRoleIds, previewProfileRoleLookup, snapshotCustomRoles, snapshotModelRoles } from "./roles";

const DEFAULT_EFFORT = "__default_effort__";
const OFF_EFFORT = "__off_effort__";
const CREATE = "__create__";

type PickerModel = ModelBrowserItem["model"];
type DetailRow = RoleItem & { role: string; index?: number };

function ownRoleValue<T>(values: Readonly<Record<string, T>> | undefined, role: string): T | undefined {
	return values && Object.hasOwn(values, role) ? values[role] : undefined;
}

interface ModelPick {
	profileId: string;
	role: string;
	fallbackIndex?: number | null;
	original?: string;
	resolved?: string;
	ranker?: ModelItemRanker;
	items: ModelBrowserItem[];
	visible: ModelBrowserItem[];
	options: TspPickerItem[];
	selected?: string;
}
interface EffortPick {
	base: string;
	returnMode: "browse" | "pick-model";
	options: TspPickerItem[];
	selected: string;
}

export interface ProfilesDialogDeps<M extends PickerModel = PickerModel> {
	store: ProfileStore;
	settings: Settings;
	models: RoleModelCatalog<M>;
	pi: ApplySession<M>;
	done: () => void;
}

export class ProfilesDialog<M extends PickerModel = PickerModel> {
	readonly #view: ProfilesView & { dispose(): void };
	readonly #revision = signal(0);
	readonly #fields = { search: new DialogField(), name: new DialogField(), modelQuery: new DialogField() };
	readonly #searchIndex = new ModelSearchIndex();
	readonly #deps: ProfilesDialogDeps<M>;
	readonly #host: DialogHost;
	readonly #theme: ExtensionTheme;
	#disposed = false;
	readonly #unsubscribeSettings: () => void;
	#mode: Mode = "browse";
	#panel: Panel = "profiles";
	#pending: Promise<void> | undefined;
	#busy: string | undefined;
	#error: string | undefined;
	#notice: string | undefined;
	#profileOrder: string[];
	#profiles: ModelProfile[] = [];
	#profileItems: ProfileItem[] = [];
	#sidebarIndex = 0;
	#roles: string[] = [];
	#details: DetailRow[] = [];
	#role: string | undefined;
	#fallback: number | undefined;
	#nameTarget: ModelProfile | undefined;
	#suggestion: string | undefined;
	#nameError: string | undefined;
	#deleteId: string | undefined;
	#roleDeleteTarget: { profileId: string; role: string } | undefined;
	#pick: ModelPick | undefined;
	#effort: EffortPick | undefined;

	constructor(host: DialogHost, theme: ExtensionTheme, deps: ProfilesDialogDeps<M>) {
		this.#host = host;
		this.#theme = theme;
		this.#deps = deps;
		this.#profileOrder = [...deps.store.profiles].sort((a, b) => (b.lastUsedAt ?? -1) - (a.lastUsedAt ?? -1)).map(profile => profile.id);
		this.#refreshProfiles();
		const active = this.#profileItems.findIndex(profile => profile.active);
		if (active >= 0 && active !== this.#sidebarIndex) {
			this.#sidebarIndex = active;
			this.#refreshDetails();
		}
		// The loader constructs this dialog after awaiting disk I/O, outside the host's owner.
		this.#view = createRoot(dispose => ({ dispose, ...createProfilesView({
			host,
			screen: () => this.#screen(),
			fields: this.#fields,
			pickers: {
				profiles: () => { this.#revision(); return { items: this.#profileItems, selected: this.#profileItems[this.#sidebarIndex]?.id }; },
				details: () => {
					this.#revision();
					return {
						items: this.#details,
						selected: this.#details.find(row => row.role === this.#role && row.index === this.#fallback)?.id,
						empty: this.#profile ? "No roles configured" : "Create or select a profile to snapshot the current model roles",
					};
				},
				models: () => {
					this.#revision();
					return {
						items: this.#pick?.options ?? [], selected: this.#pick?.selected,
						current: this.#pick?.resolved ? [this.#pick.resolved] : [],
						empty: this.#pick?.items.length ? "No matching models" : "No authenticated models available for this role",
					};
				},
				efforts: () => { this.#revision(); return { items: this.#effort?.options ?? [], selected: this.#effort?.selected }; },
			},
			select: (kind, id) => {
				if (kind === "profiles") {
					const index = this.#profileItems.findIndex(item => item.id === id);
					if (index < 0 || index === this.#sidebarIndex) return;
					this.#sidebarIndex = index;
					this.#fallback = undefined;
					this.#refreshDetails();
				} else if (kind === "details") {
					const row = this.#details[Number(id)];
					if (row) { this.#role = row.role; this.#fallback = row.index; }
				} else if (kind === "models" && this.#pick) this.#pick.selected = id;
				else if (kind === "efforts" && this.#effort) this.#effort.selected = id;
				this.#render();
			},
			activate: (kind, id) => {
				if (this.#busy || this.#disposed) return;
				if (kind === "profiles") {
					if (id === CREATE) this.#beginName();
					else if (this.#profile) this.#apply(this.#profile);
				} else if (kind === "details") {
					const row = this.#details[Number(id)];
					if (row) this.#openModels(row.role, row.index);
				} else if (kind === "models") {
					const item = this.#pick?.visible.find(model => model.selector === id);
					if (item) this.#chooseModel(item);
				} else if (this.#effort) {
					const { base } = this.#effort;
					this.#saveSelector(id === DEFAULT_EFFORT ? base : `${base}:${id === OFF_EFFORT ? "off" : id}`);
				}
				this.#render();
			},
			fieldChanged: kind => {
				if (kind === "search") this.#refreshProfiles(this.#profile?.id ?? null);
				else if (kind === "modelQuery") this.#filterModels();
				this.#render();
			},
		}) }));
		this.#unsubscribeSettings = deps.settings.onLayersChange(() => {
			this.#refreshProfiles();
			this.#render();
		});
	}

	view(): JSXNode { return this.#view.view; }

	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#unsubscribeSettings();
		this.#view.dispose();
	}

	#close(): void {
		try {
			this.#deps.done();
		} finally {
			this.dispose();
		}
	}

	async processInput(event: KeyEvent | PasteEvent): Promise<void> {
		if ("id" in event) this.onKey(event);
		else this.onPaste(event);
		await this.#pending;
	}

	onKey(event: KeyEvent): boolean {
		if (this.#disposed || event.kind === "release") return false;
		if (event.id === "ctrl+c") { this.#close(); return true; }
		if (dialogTooSmall(this.#screen(), this.#host.size())) {
			if (event.id === "escape") this.#close();
			return true;
		}
		if (this.#busy) return true;
		if (event.id === "escape") {
			switch (this.#mode) {
				case "browse": this.#close(); break;
				case "search-profiles": {
					const preferred = this.#profile?.id ?? null;
					this.#fields.search.reset();
					this.#refreshProfiles(preferred);
					this.#mode = "browse";
					break;
				}
				case "rename":
				case "create-role":
				case "create-profile": this.#endName(); break;
				case "confirm-delete": this.#deleteId = undefined; this.#mode = "browse"; break;
				case "confirm-delete-role":
					this.#roleDeleteTarget = undefined;
					this.#error = undefined;
					this.#mode = "browse";
					break;
				case "pick-model":
					if (this.#fields.modelQuery.text) {
						this.#fields.modelQuery.reset();
						this.#filterModels();
					} else this.#closePicker();
					break;
				case "pick-effort":
					if (this.#effort?.returnMode === "pick-model") {
						this.#effort = undefined;
						this.#error = undefined;
						this.#mode = "pick-model";
					} else this.#closePicker();
					break;
			}
			this.#render();
			return true;
		}
		let handled: boolean;
		switch (this.#mode) {
			case "browse": handled = this.#browseKey(event); break;
			case "search-profiles":
				if (event.id === "enter") { this.#mode = "browse"; handled = true; }
				else handled = this.#view.key("search", event);
				break;
			case "rename":
			case "create-profile":
				if (event.id === "enter") { this.#saveName(); handled = true; }
				else handled = this.#view.key("name", event);
				break;
			case "create-role":
				if (event.id === "enter") { this.#saveRole(); handled = true; }
				else handled = this.#view.key("name", event);
				break;
			case "confirm-delete":
				handled = event.id === "enter";
				if (handled) this.#delete();
				break;
			case "confirm-delete-role":
				handled = event.id === "enter";
				if (handled) this.#deleteRole();
				break;
			case "pick-model":
				if (event.id === "delete" && !this.#fields.modelQuery.text && this.#pick?.fallbackIndex === undefined) {
					this.#saveSelector(undefined);
					handled = true;
				} else handled = this.#view.key("models", event) || this.#view.key("modelQuery", event);
				break;
			case "pick-effort": handled = this.#view.key("efforts", event); break;
		}
		if (handled) this.#render();
		return handled;
	}

	onPaste(event: PasteEvent): boolean {
		if (this.#disposed) return false;
		if (this.#busy || dialogTooSmall(this.#screen(), this.#host.size())) return true;
		switch (this.#mode) {
			case "search-profiles": return this.#view.paste("search", event);
			case "create-profile":
			case "create-role":
			case "rename": return this.#view.paste("name", event);
			case "pick-model": return this.#view.paste("modelQuery", event);
			default: return false;
		}
	}

	#browseKey(event: KeyEvent): boolean {
		switch (event.id) {
			case "tab":
			case "shift+tab":
				if (this.#panel === "details") this.#panel = "profiles";
				else if (this.#profile) this.#panel = "details";
				return true;
			case "left": this.#panel = "profiles"; return true;
			case "right": if (this.#profile) this.#panel = "details"; return true;
			case "/":
				if (this.#panel === "profiles") { this.#mode = "search-profiles"; return true; }
				break;
			case "n":
				if (this.#panel === "profiles") this.#beginName();
				else if (this.#profile) this.#beginName(this.#profile, "create-role");
				return true;
			case "ctrl+n": if (this.#profile) this.#beginName(this.#profile); return true;
			case "e": if (this.#profile) this.#beginName(this.#profile, "rename"); return true;
			case "d":
				if (this.#profile) { this.#deleteId = this.#profile.id; this.#mode = "confirm-delete"; }
				return true;
		}
		const role = this.#role;
		if (this.#panel === "profiles") {
			if (event.id !== "enter" && event.id !== "up" && event.id !== "down" && event.id !== "pageUp" && event.id !== "pageDown") return false;
		} else if (role) {
			if (event.id === "f") { this.#openModels(role, null); return true; }
			if (event.id === "t") { this.#editEffort(role); return true; }
			if (event.id === "x" || event.id === "backspace" || event.id === "delete") {
				const profile = this.#profile;
				if (this.#fallback !== undefined) this.#editChain(role, this.#fallback, 0);
				else if (profile && !isBuiltInRole(role)) {
					this.#roleDeleteTarget = { profileId: profile.id, role };
					this.#error = this.#notice = undefined;
					this.#mode = "confirm-delete-role";
				}
				return true;
			}
			if (this.#fallback !== undefined) {
				switch (event.id) {
					case "[": case "shift+up": this.#editChain(role, this.#fallback, -1); return true;
					case "]": case "shift+down": this.#editChain(role, this.#fallback, 1); return true;
				}
			}
		}
		return this.#view.key(this.#panel, event);
	}

	#beginName(profile?: ModelProfile, mode: "rename" | "create-profile" | "create-role" = "create-profile"): void {
		this.#nameTarget = profile;
		this.#suggestion = mode === "create-profile" && !profile ? nextFreeName(this.#deps.store.profiles) : undefined;
		this.#nameError = undefined;
		this.#fields.name.reset(mode === "create-role" ? "" : profile?.name ?? "");
		this.#mode = mode;
	}

	#endName(): void {
		this.#nameTarget = undefined;
		this.#suggestion = undefined;
		this.#nameError = undefined;
		this.#mode = "browse";
	}

	#saveName(): void {
		const name = this.#fields.name.text.trim() || this.#suggestion;
		if (!name) { this.#nameError = "Name must not be empty"; return; }
		const target = this.#nameTarget;
		const rename = this.#mode === "rename";
		this.#nameError = undefined;
		this.#run("Saving…", async () => {
			if (rename && target) return this.#deps.store.rename(target.id, name);
			const { settings, store } = this.#deps;
			if (target) return store.create(target.models, name, target.fallbackChains, target.customRoles);
			const fallback = snapshotRoleFallbackChains(settings);
			return store.create(snapshotModelRoles(settings), name, fallback, snapshotCustomRoles(settings, fallback));
		}, profile => {
			if (!rename) { this.#profileOrder.push(profile.id); this.#role = this.#fallback = undefined; }
			this.#endName();
			this.#notice = rename ? `Renamed to ${profile.name}` : `Created ${profile.name}`;
			this.#refreshProfiles(profile.id);
		}, message => { this.#nameError = message; });
	}

	#saveRole(): void {
		const target = this.#nameTarget;
		if (!target) return;
		const role = this.#fields.name.text.trim();
		this.#nameError = undefined;
		this.#run("Saving…", () => this.#deps.store.addRole(target.id, role), () => {
			this.#endName();
			this.#role = role;
			this.#fallback = undefined;
			this.#refreshProfiles(target.id);
			this.#openModels(role);
		}, message => { this.#nameError = message; });
	}

	#apply(profile: ModelProfile): void {
		const { settings, models, pi, store } = this.#deps;
		this.#run("Applying…", async () => {
			const result = await applyProfile(profile, settings, models, pi);
			if (result.ok) await store.markUsed(profile.id);
			return result;
		}, outcome => {
			if (!outcome.ok) this.#error = `Unavailable: ${outcome.unavailableRoles.join(", ")}`;
			else {
				this.#notice = outcome.warning ?? `Applied ${profile.name} (${outcome.storage})`;
				this.#refreshProfiles(profile.id);
			}
		});
	}

	#delete(): void {
		const id = this.#deleteId;
		if (!id) return;
		this.#run("Deleting…", () => this.#deps.store.remove(id), () => {
			this.#profileOrder = this.#profileOrder.filter(profileId => profileId !== id);
			this.#deleteId = undefined;
			this.#mode = "browse";
			this.#notice = "Profile deleted";
			this.#refreshProfiles();
		});
	}

	#roleLabel(profile: ModelProfile | undefined, role: string, compact = false): string {
		if (isBuiltInRole(role)) {
			const { name, tag } = getRoleInfo(role, this.#deps.settings);
			return compact ? tag ?? name : name;
		}
		const savedName = ownRoleValue(profile?.customRoles, role)?.name;
		const label = savedName && oneLine(savedName);
		const id = oneLine(role);
		return label && label !== id ? `${label} (${id})` : id;
	}

	#deleteRole(): void {
		const target = this.#roleDeleteTarget;
		if (!target) return;
		const { profileId, role } = target;
		const label = this.#roleLabel(this.#profileById(profileId), role);
		this.#run("Deleting…", () => this.#deps.store.removeRole(profileId, role), () => {
			this.#roleDeleteTarget = undefined;
			this.#mode = "browse";
			this.#notice = `Deleted ${label}`;
			this.#refreshProfiles(profileId);
		});
	}

	#openModels(role: string, fallbackIndex?: number | null): void {
		const profile = this.#profileById(this.#profile?.id);
		if (!profile) return;
		const items = buildBrowserItems(this.#deps.models.list(role));
		sortModelItems(items);
		const original = fallbackIndex === undefined ? ownRoleValue(profile.models, role) : fallbackIndex === null ? undefined : ownRoleValue(profile.fallbackChains, role)?.[fallbackIndex];
		const model = original && !/[*?]/.test(original)
			? this.#deps.models.resolve(role, original, previewProfileRoleLookup(this.#deps.settings, profile.models))
			: undefined;
		const resolved = model ? items.find(item => item.model.provider === model.provider && item.model.id === model.id)?.selector : undefined;
		const mruOrder = this.#deps.settings.getStorage()?.getModelUsageOrder() ?? [];
		const ranker = new ModelItemRanker(items, {
			roles: {},
			mruOrder,
			affinity: buildSearchAffinity(cfgModelProviderOrder.get(this.#deps.settings), {}, mruOrder),
		});
		this.#pick = { profileId: profile.id, role, fallbackIndex, original, resolved, items, visible: [], options: [], ranker };
		this.#fields.modelQuery.reset();
		this.#filterModels();
		this.#pick.selected = resolved ?? this.#pick.selected;
		this.#error = this.#notice = undefined;
		this.#mode = "pick-model";
	}

	#filterModels(): void {
		const pick = this.#pick;
		if (!pick) return;
		const query = this.#fields.modelQuery.text.trim();
		const previous = pick.visible;
		const at = previous.findIndex(item => item.selector === pick.selected);
		pick.visible = query && pick.ranker ? pick.ranker.rank(query, this.#searchIndex) : pick.items;
		pick.options = pick.visible.map(item => ({ id: item.selector, label: oneLine(item.selector) }));
		// As in OMP's browser, a changed prefix re-seats the selection at the first
		// result. The current stored model is only preselected when opening.
		let stable = at >= 0;
		for (let i = 0; stable && i <= at; i++) stable = previous[i] === pick.visible[i];
		if (!stable) pick.selected = pick.visible[0]?.selector;
	}

	#chooseModel(item: ModelBrowserItem): void {
		const pick = this.#pick;
		if (!pick) return;
		if (pick.fallbackIndex !== undefined || !item.model.reasoning) {
			this.#saveSelector(item.selector);
		} else this.#openEffort(item, "pick-model");
	}

	#editEffort(role: string): void {
		const profile = this.#profileById(this.#profile?.id);
		if (!profile) return;
		const original = this.#fallback === undefined ? ownRoleValue(profile.models, role) : ownRoleValue(profile.fallbackChains, role)?.[this.#fallback];
		if (!original || /[*?]/.test(original)) return;
		const model = this.#deps.models.resolve(role, original, previewProfileRoleLookup(this.#deps.settings, profile.models));
		if (!model?.reasoning || !this.#deps.models.list(role).some(candidate => candidate.provider === model.provider && candidate.id === model.id)) return;
		const item = buildBrowserItems([model])[0];
		if (!item) return;
		this.#pick = { profileId: profile.id, role, fallbackIndex: this.#fallback, original, resolved: item.selector, items: [], visible: [], options: [] };
		this.#error = this.#notice = undefined;
		this.#openEffort(item, "browse");
	}

	#openEffort(item: ModelBrowserItem, returnMode: EffortPick["returnMode"]): void {
		const pick = this.#pick;
		if (!pick) return;
		const direct = returnMode === "browse";
		const fallback = pick.fallbackIndex !== undefined;
		const options: TspPickerItem[] = [{
			id: DEFAULT_EFFORT,
			label: fallback ? "inherit" : "default",
			detail: fallback ? "Inherit the primary model's reasoning effort" : "Use the model default (no explicit effort suffix)",
		}];
		const thinking = item.model.thinking;
		// Match OMP's picker without requiring the helper added in OMP 19.8.8.
		const canTurnThinkingOff = !thinking?.requiresEffort || thinking.suppressWhenOff === true;
		if (direct && canTurnThinkingOff) options.push({ id: OFF_EFFORT, label: "off", detail: "No reasoning" });
		// Like /models, offer adaptive effort only for confirmed primary reasoners.
		if (!fallback && !item.model.thinking?.unverified) {
			const { label, description } = getConfiguredThinkingLevelMetadata(AUTO_THINKING);
			options.push({ id: AUTO_THINKING, label, detail: description });
		}
		const efforts = getSupportedEfforts(item.model);
		for (const effort of efforts) {
			const { label, description } = getThinkingLevelMetadata(effort);
			options.push({ id: effort, label, detail: description.replace(/\s*\([^)]*\btokens?\b[^)]*\)/i, "").trim() });
		}
		const original = pick.resolved === item.selector ? pick.original : undefined;
		const explicit = original ? selectorThinkingLevel(original, item.model) : undefined;
		// An existing :off remains stored until the user saves an edit.
		const desired = explicit === "off" ? (canTurnThinkingOff ? OFF_EFFORT : efforts[0]) : explicit;
		let selected = direct ? DEFAULT_EFFORT : item.model.thinking?.defaultLevel ?? DEFAULT_EFFORT;
		if (desired && options.some(option => option.id === desired)) selected = desired;
		if (!options.some(option => option.id === selected)) selected = DEFAULT_EFFORT;
		let base = direct && original ? original : item.selector;
		if (direct && original && explicit) {
			// Strip only recognized effort; routing can occur before or after it.
			const routed = splitUpstreamRouting(original);
			const selector = routed?.base ?? original;
			base = selector.slice(0, selector.lastIndexOf(":")) + (routed ? `@${routed.upstream}` : "");
		}
		this.#effort = { base, returnMode, options, selected };
		this.#mode = "pick-effort";
	}

	#closePicker(): void {
		this.#pick = this.#effort = undefined;
		this.#mode = "browse";
	}

	#saveSelector(selector: string | undefined): void {
		const pick = this.#pick;
		if (!pick) return;
		const { profileId, role, fallbackIndex } = pick;
		if (fallbackIndex === undefined) {
			this.#run("Saving…", () => this.#deps.store.setModel(profileId, role, selector), profile => {
				this.#closePicker();
				this.#role = role;
				this.#fallback = undefined;
				this.#notice = `Updated ${this.#roleLabel(profile, role)}`;
				this.#refreshProfiles(profile.id);
			});
			return;
		}
		const profile = this.#profileById(profileId);
		if (!profile || selector === undefined) return;
		const chain = [...(ownRoleValue(profile.fallbackChains, role) ?? [])];
		if (fallbackIndex === null) {
			const existing = chain.indexOf(selector);
			if (existing >= 0) {
				this.#closePicker();
				this.#role = role;
				this.#fallback = existing;
				this.#refreshProfiles(profileId);
				return;
			}
			chain.push(selector);
		} else {
			if (fallbackIndex >= chain.length) return;
			chain[fallbackIndex] = selector;
			for (let i = chain.length - 1; i >= 0; --i) if (i !== fallbackIndex && chain[i] === selector) chain.splice(i, 1);
		}
		this.#saveChain(profileId, role, chain, chain.indexOf(selector));
	}

	#editChain(role: string, index: number, delta: -1 | 0 | 1): void {
		const profile = this.#profile;
		if (!profile) return;
		const chain = [...(ownRoleValue(profile.fallbackChains, role) ?? [])];
		const target = index + delta;
		if (index < 0 || index >= chain.length || target < 0 || target >= chain.length) return;
		if (delta === 0) chain.splice(index, 1);
		else [chain[index], chain[target]] = [chain[target]!, chain[index]!];
		this.#saveChain(profile.id, role, chain, chain.length ? Math.min(target, chain.length - 1) : undefined);
	}

	#saveChain(id: string, role: string, chain: string[], index: number | undefined): void {
		this.#run("Saving…", () => this.#deps.store.setFallbackChain(id, role, chain), profile => {
			this.#closePicker();
			this.#role = role;
			this.#fallback = index;
			this.#notice = `Updated ${this.#roleLabel(profile, role)} fallbacks`;
			this.#refreshProfiles(profile.id);
		});
	}

	#run<T>(label: string, action: () => Promise<T>, success: (result: T) => void, failure?: (message: string) => void): void {
		this.#busy = label;
		this.#error = this.#notice = undefined;
		this.#render();
		// Assign #pending before invoking the action, including synchronous throws.
		this.#pending = Promise.resolve().then(action).then(result => {
			if (!this.#disposed) success(result);
		}).catch((error: unknown) => {
			if (this.#disposed) return;
			const message = error instanceof Error ? error.message : String(error);
			if (failure) failure(message);
			else this.#error = message;
		}).finally(() => {
			this.#pending = undefined;
			this.#busy = undefined;
			this.#render();
		});
	}

	#render(): void {
		if (this.#disposed) return;
		this.#revision.set(this.#revision.peek() + 1);
		this.#host.requestRender();
	}

	get #profile(): ModelProfile | undefined { return this.#profiles[this.#sidebarIndex]; }

	#profileById(id: string | undefined): ModelProfile | undefined {
		return id ? this.#deps.store.profiles.find(profile => profile.id === id) : undefined;
	}

	#refreshProfiles(preferred?: string | null): void {
		const { settings, store } = this.#deps;
		const byId = new Map(store.profiles.map(profile => [profile.id, profile]));
		const query = this.#fields.search.text.trim().toLowerCase();
		const profiles: ModelProfile[] = [];
		for (const id of this.#profileOrder) {
			const profile = byId.get(id);
			byId.delete(id);
			if (profile && (!query || profile.name.toLowerCase().includes(query))) profiles.push(profile);
		}
		for (const profile of byId.values()) {
			this.#profileOrder.push(profile.id);
			if (!query || profile.name.toLowerCase().includes(query)) profiles.push(profile);
		}
		this.#profiles = profiles;
		if (preferred === undefined) this.#sidebarIndex = Math.min(this.#sidebarIndex, profiles.length);
		else this.#sidebarIndex = Math.max(0, profiles.findIndex(profile => profile.id === preferred));
		const primary = snapshotLayerModelRoles(settings, cfgModelRoleStorage.get(settings));
		const fallback = snapshotRoleFallbackChains(settings);
		const activeCustomRoles = snapshotCustomRoles(settings, fallback);
		const effective = settings.getModelRoles();
		this.#profileItems = profiles.map(profile => ({
			id: profile.id,
			label: oneLine(profile.name),
			active: isProfileActive(profile, primary, fallback, activeCustomRoles, effective),
		}));
		this.#profileItems.push({ id: CREATE, label: `[ ${this.#theme.symbols.symbol("cmd.plus") || "+"} New profile ]` });
		this.#refreshDetails();
	}

	#refreshDetails(): void {
		const profile = this.#profileById(this.#profile?.id);
		const { settings, models } = this.#deps;
		if (!profile) this.#panel = "profiles";
		const roles = profile ? orderedRoleIds(settings, profile) : [];
		if (!this.#role || !roles.includes(this.#role)) { this.#role = roles[0]; this.#fallback = undefined; }
		if (this.#fallback !== undefined && this.#fallback >= (ownRoleValue(profile?.fallbackChains, this.#role ?? "")?.length ?? 0)) this.#fallback = undefined;
		this.#roles = roles;
		const rows: DetailRow[] = [];
		if (profile) {
			const auto = models.previewAuto(roles, profile.models);
			const ascii = this.#theme.symbols.preset === "ascii";
			for (const role of roles) {
				const selector = ownRoleValue(profile.models, role);
				const automatic = auto.get(role);
				const parent = String(rows.length);
				const detail = selector ? oneLine(selector) : automatic ? oneLine(`auto ${ascii ? "->" : "→"} ${automatic.provider}/${automatic.id}`) : "Auto";
				rows.push({ id: parent, role, label: this.#roleLabel(profile, role, true), detail });
				const chain = ownRoleValue(profile.fallbackChains, role);
				if (!chain) continue;
				for (const [index, value] of chain.entries()) {
					rows.push({ id: String(rows.length), role, index, parent, label: "", detail: `${ascii ? "->" : "↳"} ${oneLine(value)}` });
				}
			}
		}
		this.#details = rows;
	}

	#screen(): DialogScreen {
		this.#revision();
		const status = this.#busy ? { text: this.#busy, color: "accent" } : this.#error ? { text: this.#error, color: "error" } : this.#notice ? { text: this.#notice, color: "success" } : undefined;
		const screen: DialogScreen = { mode: this.#mode, panel: this.#panel, title: "Model Profiles", footer: "", status };
		switch (this.#mode) {
			case "rename":
			case "create-role":
			case "create-profile": {
				const rename = this.#mode === "rename";
				const createRole = this.#mode === "create-role";
				screen.title = rename ? "Rename Profile" : createRole ? "New Custom Role" : "Create Profile";
				screen.label = { text: rename ? `Rename "${this.#nameTarget?.name ?? ""}" to:` : createRole ? "Role name:" : this.#suggestion ? `Name (Enter for "${this.#suggestion}"):` : "Name:", color: "muted" };
				screen.status = this.#nameError ? { text: this.#nameError, color: "error" } : this.#busy ? status : undefined;
				screen.footer = `Enter ${rename || createRole ? "save" : "create"} · Esc cancel · Ctrl+C close`;
				break;
			}
			case "confirm-delete":
				screen.title = "Delete Profile";
				screen.label = { text: `Delete "${this.#profileById(this.#deleteId)?.name ?? ""}"? Applied role settings are not reverted.`, color: "muted" };
				screen.footer = "Enter delete · Esc cancel · Ctrl+C close";
				break;
			case "confirm-delete-role": {
				const { profileId, role } = this.#roleDeleteTarget!;
				screen.title = "Delete Custom Role";
				screen.label = { text: `Delete "${this.#roleLabel(this.#profileById(profileId), role)}" from this profile?`, color: "muted" };
				screen.footer = "Enter delete · Esc cancel · Ctrl+C close";
				break;
			}
			case "pick-model": {
				const pick = this.#pick!;
				const action = pick.fallbackIndex === null ? "Add Fallback" : pick.fallbackIndex === undefined ? "Pick Model" : "Replace Fallback";
				screen.title = `${action} · ${this.#roleLabel(this.#profileById(pick.profileId), pick.role)}`;
				screen.label = this.#modelStatus(pick);
				screen.footer = pick.fallbackIndex === undefined
					? "↑/↓ models · Enter assign · type to search · Delete Auto · Esc back · Ctrl+C close"
					: `↑/↓ models · Enter ${pick.fallbackIndex === null ? "add" : "replace"} fallback · type to search · Esc back · Ctrl+C close`;
				break;
			}
			case "pick-effort": {
				const pick = this.#pick!;
				screen.title = `Pick Reasoning Effort · ${this.#roleLabel(this.#profileById(pick.profileId), pick.role)}`;
				screen.label = { text: `Model: ${this.#effort!.base}`, color: "muted" };
				screen.footer = `↑/↓ effort · Enter save · Esc ${this.#effort!.returnMode === "pick-model" ? "models" : "details"} · Ctrl+C close`;
				break;
			}
			case "search-profiles":
			case "browse": {
				const query = this.#fields.search.text.trim();
				if (this.#profile) screen.title += ` · ${this.#profile.name}`;
				if (query) screen.title += ` · "${query}"`;
				if (this.#mode === "search-profiles") screen.footer = "Enter done · Esc clear · Ctrl+C close";
				else if (this.#panel === "details") {
					const remove = this.#role && (this.#fallback !== undefined || !isBuiltInRole(this.#role)) ? "x/Del/Backspace remove · " : "";
					const reorder = this.#fallback !== undefined ? "[ ]/Shift+↑↓ reorder · " : "";
					screen.footer = `n new role · ${remove}Enter pick · f add fallback · t effort · ${reorder}Tab profiles · Esc close`;
				} else screen.footer = this.#profile ? "Enter apply · n create · ^n clone · e rename · d delete · / search · Tab details · Esc/Ctrl+C close"
					: "Enter create · n create · / search · Esc close · Ctrl+C close";
				break;
			}
		}
		return screen;
	}

	#modelStatus(pick: ModelPick): StatusText {
		const fallback = pick.fallbackIndex !== undefined;
		if (!pick.original) return { text: fallback ? "Choose a model to add to the fallback chain" : "Current assignment: Auto", color: "muted" };
		if (!pick.resolved) return { text: `${fallback ? "Saved fallback" : "Saved selector"} is not currently available: ${pick.original}`, color: "warning" };
		return { text: `${fallback ? "Current fallback" : "Current assignment"}: ${pick.original}`, color: "muted" };
	}

	debugState(): Record<string, unknown> {
		const pick = this.#pick;
		const effort = this.#effort;
		return {
			mode: this.#mode, panel: this.#panel, busy: Boolean(this.#busy), error: this.#error ?? this.#nameError ?? null, notice: this.#notice ?? null,
			searchQuery: this.#fields.search.text, profiles: this.#deps.store.profiles.map(profile => profile.name),
			filteredProfileNames: this.#profiles.map(profile => profile.name), selectedProfile: this.#profile?.name ?? null,
			selectedRole: this.#role ?? null, selectedFallback: this.#role && this.#fallback !== undefined ? { role: this.#role, index: this.#fallback } : null,
			roles: this.#roles,
			renameValue: this.#mode === "rename" ? this.#fields.name.text : "", renameError: this.#mode === "rename" ? this.#nameError ?? null : null,
			createValue: this.#mode === "create-profile" ? this.#fields.name.text : "", createError: this.#mode === "create-profile" ? this.#nameError ?? null : null,
			pickModel: pick && (!effort || effort.returnMode === "pick-model") ? {
				query: this.#fields.modelQuery.text, filteredItemCount: pick.visible.length, selectedItemLabel: pick.selected ?? null,
				currentSelector: pick.original ?? null, resolvedCurrentSelector: pick.resolved ?? null,
			} : null,
			pickEffort: effort ? { itemCount: effort.options.length, selectedItemLabel: effort.options.find(option => option.id === effort.selected)?.label ?? null } : null,
		};
	}
}
