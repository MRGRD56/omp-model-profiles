// @bun
// src/index.ts
import { createRoot as createRoot2 } from "@oh-my-pi/pi-tui";

// src/loading-profiles-dialog.ts
import { signal, UiNode } from "@oh-my-pi/pi-tui";
import { truncate, visibleWidth } from "@oh-my-pi/pi-tui/text/width";
var DEFAULT_LOADING_DELAY_MS = 600;
var SPINNER_INTERVAL_MS = 120;
var PANEL_WIDTH = 52;
function fit(text, width) {
  if (width <= 0)
    return "";
  return truncate(text, width, "\u2026", true);
}

class LoadingProfilesDialog {
  #ui;
  #theme;
  #deps;
  #started = false;
  #loadImmediate;
  #cancelLoadingDelay;
  #spinnerTimer;
  #spinnerIndex = signal(undefined);
  #dialog = signal(undefined);
  #disposed = false;
  constructor(ui, theme, deps) {
    this.#ui = ui;
    this.#theme = theme;
    this.#deps = deps;
  }
  view() {
    return new UiNode("col", {
      children: () => this.#dialog()?.view() ?? new UiNode("canvas", { paint: (width) => this.render(width) }),
      onKey: (event) => this.onKey(event),
      onPaste: (event) => this.#dialog.peek()?.onPaste(event) ?? true
    });
  }
  onKey(event) {
    if (this.#disposed || event.kind === "release")
      return true;
    const dialog = this.#dialog.peek();
    if (dialog)
      return dialog.onKey(event);
    if (event.id === "escape" || event.id === "ctrl+c") {
      this.dispose();
      this.#deps.done();
    }
    return true;
  }
  render(width) {
    if (!this.#started && !this.#disposed) {
      this.#started = true;
      this.#loadImmediate = setImmediate(() => {
        this.#loadImmediate = undefined;
        if (this.#disposed)
          return;
        this.#startLoading();
      });
    }
    const spinnerIndex = this.#spinnerIndex();
    if (this.#disposed || spinnerIndex === undefined)
      return [];
    const height = this.#ui.size().rows;
    if (height <= 0 || width <= 0)
      return [];
    const frames = this.#theme.symbols.activityFrames;
    const spinner = frames[spinnerIndex % Math.max(1, frames.length)] ?? "\xB7";
    if (height < 7 || width < 12)
      return [truncate(`${spinner} Loading model profiles\u2026`, width)];
    const panelWidth = Math.min(PANEL_WIDTH, width);
    const innerWidth = panelWidth - 4;
    const box = this.#theme.symbols.box;
    const title = truncate(" Model Profiles ", innerWidth);
    const topFill = Math.max(0, panelWidth - 3 - visibleWidth(title));
    const lines = [
      this.#theme.fg("border", box.topLeft + box.horizontal) + this.#theme.bold(this.#theme.fg("accent", title)) + this.#theme.fg("border", box.horizontal.repeat(topFill) + box.topRight),
      `${this.#theme.fg("border", box.vertical)} ${fit("", innerWidth)} ${this.#theme.fg("border", box.vertical)}`,
      `${this.#theme.fg("border", box.vertical)} ${fit(`${this.#theme.fg("accent", spinner)} Loading model profiles\u2026`, innerWidth)} ${this.#theme.fg("border", box.vertical)}`,
      `${this.#theme.fg("border", box.vertical)} ${fit("", innerWidth)} ${this.#theme.fg("border", box.vertical)}`,
      this.#theme.fg("border", box.teeRight + box.horizontal.repeat(Math.max(0, panelWidth - 2)) + box.teeLeft),
      `${this.#theme.fg("border", box.vertical)} ${fit(this.#theme.fg("dim", "Esc / Ctrl+C close"), innerWidth)} ${this.#theme.fg("border", box.vertical)}`,
      this.#theme.fg("border", box.bottomLeft + box.horizontal.repeat(Math.max(0, panelWidth - 2)) + box.bottomRight)
    ];
    const left = " ".repeat(Math.floor((width - panelWidth) / 2));
    const top = Math.floor((height - lines.length) / 2);
    const bottom = height - top - lines.length;
    return [
      ...Array.from({ length: top }, () => ""),
      ...lines.map((line) => left + line),
      ...Array.from({ length: bottom }, () => "")
    ];
  }
  dispose() {
    if (this.#disposed)
      return;
    this.#disposed = true;
    this.#clearTimers();
    this.#dialog.peek()?.dispose();
    this.#dialog.set(undefined);
  }
  #startLoading() {
    if (this.#deps.scheduleLoading) {
      this.#cancelLoadingDelay = this.#deps.scheduleLoading(() => this.#beginLoadingScreen(), DEFAULT_LOADING_DELAY_MS);
    } else {
      const loadingDelay = setTimeout(() => this.#beginLoadingScreen(), DEFAULT_LOADING_DELAY_MS);
      this.#cancelLoadingDelay = () => clearTimeout(loadingDelay);
    }
    Promise.try(() => this.#deps.load()).then((dialog) => this.#finishLoading(dialog), (error) => this.#failLoading(error));
  }
  #beginLoadingScreen() {
    if (this.#disposed || this.#dialog.peek())
      return;
    this.#spinnerIndex.set(0);
    this.#spinnerTimer = setInterval(() => {
      this.#spinnerIndex.set((this.#spinnerIndex.peek() ?? 0) + 1);
      this.#ui.requestRender();
    }, SPINNER_INTERVAL_MS);
    this.#ui.requestRender();
  }
  #finishLoading(dialog) {
    if (this.#disposed) {
      dialog.dispose();
      return;
    }
    this.#clearTimers();
    this.#dialog.set(dialog);
    this.#ui.requestRender();
  }
  #failLoading(error) {
    if (this.#disposed)
      return;
    this.dispose();
    this.#deps.onError(error);
    this.#deps.done();
  }
  #clearTimers() {
    clearImmediate(this.#loadImmediate);
    this.#loadImmediate = undefined;
    this.#cancelLoadingDelay?.();
    clearInterval(this.#spinnerTimer);
    this.#cancelLoadingDelay = undefined;
    this.#spinnerTimer = undefined;
  }
}

// src/model-catalog.ts
import { roleCandidatePool } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import { createModelBrowserSource } from "@oh-my-pi/pi-coding-agent/modes/model-browser-source";

// src/roles.ts
import { getKnownRoleIds, MODEL_ROLE_IDS } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import { cfgModelRoleStorage, cfgModelTags } from "@oh-my-pi/pi-coding-agent/config/model-settings";
function isBuiltInRole(role) {
  return MODEL_ROLE_IDS.some((id) => id === role);
}
function profileCustomRoles(profile) {
  const entries = new Map(Object.entries(profile.customRoles ?? {}));
  for (const role of [...Object.keys(profile.models), ...Object.keys(profile.fallbackChains ?? {})]) {
    if (!isBuiltInRole(role) && !entries.has(role))
      entries.set(role, { name: role });
  }
  return Object.fromEntries(entries);
}
function orderedRoleIds(settings, profile) {
  return [...getKnownRoleIds(settings).filter(isBuiltInRole), ...Object.keys(profileCustomRoles(profile))];
}
function snapshotCustomRoles(settings, fallbackChains) {
  const tags = cfgModelTags.get(settings);
  const roles = new Set([...getKnownRoleIds(settings), ...Object.keys(fallbackChains)]);
  const entries = [];
  for (const role of roles) {
    if (isBuiltInRole(role))
      continue;
    const tag = Object.hasOwn(tags, role) ? tags[role] : undefined;
    entries.push([role, {
      name: typeof tag?.name === "string" && tag.name ? tag.name : role,
      ...typeof tag?.color === "string" ? { color: tag.color } : {},
      ...typeof tag?.hidden === "boolean" ? { hidden: tag.hidden } : {}
    }]);
  }
  return Object.fromEntries(entries);
}
function previewProfileRoleLookup(settings, assignments, { configOverlay, overrides } = settings.mirrorState()) {
  const project = cfgModelRoleStorage.get(settings) === "project";
  const overlay = configOverlay.modelRoles;
  const runtime = overrides.modelRoles;
  return {
    getModelRole(role) {
      const selected = Object.hasOwn(assignments, role) ? assignments[role] : undefined;
      if (!isBuiltInRole(role))
        return selected;
      if (selected !== undefined && runtime && Object.hasOwn(runtime, role))
        return selected;
      if (runtime === null || overlay === null)
        return;
      if (overlay && Object.hasOwn(overlay, role)) {
        const value = overlay[role];
        if (Array.isArray(value) && value.every((item) => typeof item === "string"))
          return value.join(",");
        return typeof value === "string" ? value : undefined;
      }
      return project ? selected ?? settings.getGlobalModelRole(role) : settings.getProjectModelRole(role) ?? selected;
    }
  };
}
function snapshotModelRoles(settings) {
  const entries = Object.entries(settings.getModelRoles()).filter((entry) => entry[1] !== undefined);
  return Object.fromEntries(entries);
}

// src/model-catalog.ts
function createRoleModelCatalog(settings, registry) {
  const source = createModelBrowserSource(settings);
  return {
    list: (role) => roleCandidatePool(role, settings, registry),
    resolve: (role, selector, roleLookup) => source.resolveRoleValue(selector, roleCandidatePool(role, settings, registry), roleLookup).model,
    previewAuto: (roles, assignments) => {
      const roleLookup = previewProfileRoleLookup(settings, assignments);
      const available = registry.getAvailable("all");
      const pools = new Map;
      const previews = new Map;
      for (const role of roles) {
        if (Object.hasOwn(assignments, role))
          continue;
        const { accepts } = source.getRoleInfo(role);
        let pool = pools.get(accepts);
        if (!pool) {
          pool = available.filter(accepts);
          pools.set(accepts, pool);
        }
        const selector = roleLookup.getModelRole(role) ?? `pi/${role}`;
        const { model } = source.resolveRoleValue(selector, pool, roleLookup);
        if (model)
          previews.set(role, model);
      }
      return previews;
    }
  };
}

// src/profile-store.ts
import * as fs from "fs/promises";
import * as path from "path";
var {YAML } = globalThis.Bun;
import { getAgentDir, isEnoent, withFileLock } from "@oh-my-pi/pi-utils";
import { replaceFileAtomically } from "@oh-my-pi/pi-coding-agent/utils/atomic-file";
class ProfileStoreError extends Error {
  kind;
  path;
  constructor(kind, message, filePath) {
    super(message);
    this.name = "ProfileStoreError";
    this.kind = kind;
    this.path = filePath;
  }
}
var STORE_FILENAME = "model-profiles.yml";
var YAML_MAPPING_HEADER_TRAILING_SPACE = /: +$/gm;
var CUSTOM_ROLE_ID = /^[a-zA-Z][\w-]*$/;
function emptyFile() {
  return { version: 1, profiles: [] };
}
function toErrorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
function stringifyFile(file) {
  const body = YAML.stringify(file, null, 2).replace(YAML_MAPPING_HEADER_TRAILING_SPACE, ":");
  return body.endsWith(`
`) ? body : `${body}
`;
}
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function schemaError(message, filePath) {
  return new ProfileStoreError("schema", message, filePath);
}
function defineOwn(object, key, value) {
  Object.defineProperty(object, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  });
}
function validateFallbackChains(value, where, filePath) {
  if (!isPlainObject(value))
    throw schemaError(`${where}.fallbackChains must be a mapping`, filePath);
  const fallbackChains = {};
  for (const [role, chain] of Object.entries(value)) {
    if (role.length === 0 || role.includes("/")) {
      throw schemaError(`${where}.fallbackChains contains an invalid role key "${role}"`, filePath);
    }
    if (!Array.isArray(chain)) {
      throw schemaError(`${where}.fallbackChains["${role}"] must be an array`, filePath);
    }
    const selectors = [];
    for (const selector of chain) {
      if (typeof selector !== "string" || selector.length === 0) {
        throw schemaError(`${where}.fallbackChains["${role}"] must contain non-empty selectors`, filePath);
      }
      selectors.push(selector);
    }
    defineOwn(fallbackChains, role, selectors);
  }
  return fallbackChains;
}
function cloneFallbackChains(fallbackChains) {
  const clone = {};
  for (const [role, chain] of Object.entries(fallbackChains)) {
    defineOwn(clone, role, [...chain]);
  }
  return clone;
}
function assertKnownKeys(object, allowed, where, filePath) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) {
      throw schemaError(`Unknown field "${key}" in ${where}`, filePath);
    }
  }
}
function validateCustomRoles(value, where, filePath) {
  if (!isPlainObject(value))
    throw schemaError(`${where}.customRoles must be a mapping`, filePath);
  const customRoles = {};
  for (const [role, definition] of Object.entries(value)) {
    if (role.length === 0 || isBuiltInRole(role)) {
      throw schemaError(`${where}.customRoles contains an invalid custom role "${role}"`, filePath);
    }
    const roleWhere = `${where}.customRoles["${role}"]`;
    if (!isPlainObject(definition))
      throw schemaError(`${roleWhere} must be a mapping`, filePath);
    assertKnownKeys(definition, ["name", "color", "hidden"], roleWhere, filePath);
    const { name, color, hidden } = definition;
    if (!Object.hasOwn(definition, "name") || typeof name !== "string") {
      throw schemaError(`${roleWhere}.name must be a string`, filePath);
    }
    const tag = { name };
    if (Object.hasOwn(definition, "color")) {
      if (typeof color !== "string")
        throw schemaError(`${roleWhere}.color must be a string`, filePath);
      tag.color = color;
    }
    if (Object.hasOwn(definition, "hidden")) {
      if (typeof hidden !== "boolean")
        throw schemaError(`${roleWhere}.hidden must be a boolean`, filePath);
      tag.hidden = hidden;
    }
    defineOwn(customRoles, role, tag);
  }
  return customRoles;
}
function cloneCustomRoles(customRoles) {
  const clone = {};
  for (const [role, definition] of Object.entries(customRoles)) {
    defineOwn(clone, role, { ...definition });
  }
  return clone;
}
function preserveImplicitRole(profile, role) {
  if (isBuiltInRole(role) || profile.customRoles && Object.hasOwn(profile.customRoles, role))
    return;
  profile.customRoles ??= {};
  defineOwn(profile.customRoles, role, { name: role });
}
function validateProfiles(data, filePath) {
  if (!isPlainObject(data))
    throw schemaError("Top level must be a mapping", filePath);
  assertKnownKeys(data, ["version", "profiles"], "the profiles file", filePath);
  if (data.version !== 1) {
    throw schemaError(`Unsupported schema version ${JSON.stringify(data.version)} (expected 1)`, filePath);
  }
  if (!Array.isArray(data.profiles))
    throw schemaError('"profiles" must be an array', filePath);
  const seenIds = new Set;
  const seenNames = new Set;
  const profiles = [];
  for (const [index, item] of data.profiles.entries()) {
    const where = `profiles[${index}]`;
    if (!isPlainObject(item))
      throw schemaError(`${where} must be a mapping`, filePath);
    assertKnownKeys(item, ["id", "name", "models", "fallbackChains", "customRoles", "lastUsedAt"], where, filePath);
    const { id, name, models, fallbackChains, customRoles, lastUsedAt } = item;
    const hasFallbackChains = Object.hasOwn(item, "fallbackChains");
    if (typeof id !== "string" || id.length === 0) {
      throw schemaError(`${where}.id must be a non-empty string`, filePath);
    }
    if (seenIds.has(id))
      throw schemaError(`Duplicate profile id "${id}"`, filePath);
    seenIds.add(id);
    let normalizedLastUsedAt;
    if (lastUsedAt !== undefined) {
      if (typeof lastUsedAt !== "number" || !Number.isSafeInteger(lastUsedAt) || lastUsedAt < 0) {
        throw schemaError(`${where}.lastUsedAt must be a non-negative safe integer`, filePath);
      }
      normalizedLastUsedAt = lastUsedAt;
    }
    if (typeof name !== "string" || name.trim().length === 0) {
      throw schemaError(`${where}.name must be a non-empty string`, filePath);
    }
    const normalizedName = name.trim();
    const normalizedNameKey = normalizedName.toLowerCase();
    if (seenNames.has(normalizedNameKey)) {
      throw schemaError(`Duplicate profile name "${normalizedName}"`, filePath);
    }
    seenNames.add(normalizedNameKey);
    if (!isPlainObject(models))
      throw schemaError(`${where}.models must be a mapping`, filePath);
    const modelMap = {};
    for (const [role, selector] of Object.entries(models)) {
      if (role.length === 0)
        throw schemaError(`${where}.models contains an empty role key`, filePath);
      if (typeof selector !== "string" || selector.length === 0) {
        throw schemaError(`${where}.models["${role}"] must be a non-empty string`, filePath);
      }
      defineOwn(modelMap, role, selector);
    }
    const normalizedFallbackChains = hasFallbackChains ? validateFallbackChains(fallbackChains, where, filePath) : undefined;
    const normalizedCustomRoles = Object.hasOwn(item, "customRoles") ? validateCustomRoles(customRoles, where, filePath) : undefined;
    profiles.push({
      id,
      name: normalizedName,
      models: modelMap,
      ...normalizedFallbackChains === undefined ? {} : { fallbackChains: normalizedFallbackChains },
      ...normalizedCustomRoles && Object.keys(normalizedCustomRoles).length > 0 ? { customRoles: normalizedCustomRoles } : {},
      ...normalizedLastUsedAt === undefined ? {} : { lastUsedAt: normalizedLastUsedAt }
    });
  }
  return { version: 1, profiles };
}
function parseAndValidate(raw, filePath) {
  let data;
  try {
    data = YAML.parse(raw);
  } catch (error) {
    throw schemaError(`Invalid YAML: ${toErrorMessage(error)}`, filePath);
  }
  return validateProfiles(data, filePath);
}
async function readRawOrNull(filePath) {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (isEnoent(error))
      return null;
    throw error;
  }
}
function nextFreeName(profiles) {
  const used = new Set(profiles.map((profile) => profile.name.toLowerCase()));
  let n = 1;
  while (used.has(`profile ${n}`))
    n++;
  return `Profile ${n}`;
}

class ProfileStore {
  filePath;
  #current = emptyFile();
  #expectedSource = null;
  #loaded = false;
  constructor(options = {}) {
    this.filePath = path.join(options.agentDir ?? getAgentDir(), STORE_FILENAME);
  }
  async load() {
    const raw = await readRawOrNull(this.filePath);
    const file = raw === null ? emptyFile() : parseAndValidate(raw, this.filePath);
    this.#current = file;
    this.#expectedSource = raw;
    this.#loaded = true;
    return this.#current;
  }
  get profiles() {
    return this.#current.profiles;
  }
  async create(snapshot, name, fallbackChains, customRoles) {
    this.#assertLoaded();
    const next = this.#clone();
    const trimmed = name?.trim();
    if (trimmed === "")
      throw schemaError("Profile name must not be empty", this.filePath);
    const finalName = trimmed ?? nextFreeName(next.profiles);
    if (next.profiles.some((candidate) => candidate.name.toLowerCase() === finalName.toLowerCase())) {
      throw schemaError(`A profile named "${finalName}" already exists`, this.filePath);
    }
    const tags = customRoles === undefined ? undefined : validateCustomRoles(customRoles, "new profile", this.filePath);
    const profile = {
      id: crypto.randomUUID(),
      name: finalName,
      models: { ...snapshot },
      ...fallbackChains === undefined ? {} : { fallbackChains: validateFallbackChains(fallbackChains, "new profile", this.filePath) },
      ...tags && Object.keys(tags).length > 0 ? { customRoles: tags } : {}
    };
    next.profiles.push(profile);
    await this.#persist(validateProfiles(next, this.filePath));
    return profile;
  }
  async rename(id, name) {
    this.#assertLoaded();
    const trimmed = name.trim();
    const next = this.#clone();
    const profile = next.profiles.find((candidate) => candidate.id === id);
    if (!profile)
      throw new ProfileStoreError("io", `Profile not found: ${id}`, this.filePath);
    if (trimmed.length === 0)
      throw schemaError("Profile name must not be empty", this.filePath);
    const trimmedKey = trimmed.toLowerCase();
    if (next.profiles.some((candidate) => candidate.id !== id && candidate.name.toLowerCase() === trimmedKey)) {
      throw schemaError(`A profile named "${trimmed}" already exists`, this.filePath);
    }
    profile.name = trimmed;
    await this.#persist(validateProfiles(next, this.filePath));
    return profile;
  }
  async addRole(id, role) {
    this.#assertLoaded();
    if (!CUSTOM_ROLE_ID.test(role) || Object.hasOwn(Object.prototype, role)) {
      throw schemaError(`Invalid custom role ID "${role}"`, this.filePath);
    }
    if (isBuiltInRole(role))
      throw schemaError(`"${role}" is a built-in role`, this.filePath);
    const next = this.#clone();
    const profile = next.profiles.find((candidate) => candidate.id === id);
    if (!profile)
      throw new ProfileStoreError("io", `Profile not found: ${id}`, this.filePath);
    if (Object.hasOwn(profileCustomRoles(profile), role)) {
      throw schemaError(`Custom role "${role}" already exists in this profile`, this.filePath);
    }
    profile.customRoles ??= {};
    defineOwn(profile.customRoles, role, { name: role });
    await this.#persist(validateProfiles(next, this.filePath));
    return profile;
  }
  async removeRole(id, role) {
    this.#assertLoaded();
    if (isBuiltInRole(role))
      throw schemaError(`"${role}" is a built-in role`, this.filePath);
    const next = this.#clone();
    const profile = next.profiles.find((candidate) => candidate.id === id);
    if (!profile)
      throw new ProfileStoreError("io", `Profile not found: ${id}`, this.filePath);
    if (!Object.hasOwn(profileCustomRoles(profile), role)) {
      throw schemaError(`Custom role "${role}" does not exist in this profile`, this.filePath);
    }
    if (profile.customRoles) {
      delete profile.customRoles[role];
      if (Object.keys(profile.customRoles).length === 0)
        delete profile.customRoles;
    }
    delete profile.models[role];
    if (profile.fallbackChains)
      delete profile.fallbackChains[role];
    await this.#persist(validateProfiles(next, this.filePath));
    return profile;
  }
  async setModel(id, role, selector) {
    this.#assertLoaded();
    if (role.length === 0)
      throw schemaError("Role must not be empty", this.filePath);
    const next = this.#clone();
    const profile = next.profiles.find((candidate) => candidate.id === id);
    if (!profile)
      throw new ProfileStoreError("io", `Profile not found: ${id}`, this.filePath);
    if (selector === undefined) {
      if (Object.hasOwn(profile.models, role) && !Object.hasOwn(profile.fallbackChains ?? {}, role)) {
        preserveImplicitRole(profile, role);
      }
      delete profile.models[role];
    } else {
      if (selector.length === 0)
        throw schemaError("Selector must not be empty", this.filePath);
      defineOwn(profile.models, role, selector);
    }
    await this.#persist(validateProfiles(next, this.filePath));
    return profile;
  }
  async setFallbackChain(id, role, chain) {
    this.#assertLoaded();
    if (role.length === 0 || role.includes("/")) {
      throw schemaError("Fallback role must be non-empty and contain no slash", this.filePath);
    }
    if (!Array.isArray(chain))
      throw schemaError("Fallback chain must be an array", this.filePath);
    for (const selector of chain) {
      if (typeof selector !== "string" || selector.length === 0) {
        throw schemaError("Fallback chain must contain non-empty selectors", this.filePath);
      }
    }
    const next = this.#clone();
    const profile = next.profiles.find((candidate) => candidate.id === id);
    if (!profile)
      throw new ProfileStoreError("io", `Profile not found: ${id}`, this.filePath);
    profile.fallbackChains ??= {};
    if (chain.length === 0) {
      if (Object.hasOwn(profile.fallbackChains, role) && !Object.hasOwn(profile.models, role)) {
        preserveImplicitRole(profile, role);
      }
      delete profile.fallbackChains[role];
    } else {
      defineOwn(profile.fallbackChains, role, [...chain]);
    }
    await this.#persist(validateProfiles(next, this.filePath));
    return profile;
  }
  async markUsed(id, at = Date.now()) {
    this.#assertLoaded();
    if (!Number.isSafeInteger(at) || at < 0) {
      throw schemaError("Usage timestamp must be a non-negative safe integer", this.filePath);
    }
    const next = this.#clone();
    const profile = next.profiles.find((candidate) => candidate.id === id);
    if (!profile)
      throw new ProfileStoreError("io", `Profile not found: ${id}`, this.filePath);
    const latest = next.profiles.reduce((max, candidate) => Math.max(max, candidate.lastUsedAt ?? -1), -1);
    profile.lastUsedAt = Math.max(at, latest + 1);
    await this.#persist(validateProfiles(next, this.filePath));
    return profile;
  }
  async remove(id) {
    this.#assertLoaded();
    const next = this.#clone();
    const index = next.profiles.findIndex((profile) => profile.id === id);
    if (index === -1)
      throw new ProfileStoreError("io", `Profile not found: ${id}`, this.filePath);
    next.profiles.splice(index, 1);
    await this.#persist(validateProfiles(next, this.filePath));
  }
  #assertLoaded() {
    if (!this.#loaded)
      throw new Error("ProfileStore.load() must complete before any mutation");
  }
  #clone() {
    return {
      version: 1,
      profiles: this.#current.profiles.map((profile) => ({
        id: profile.id,
        name: profile.name,
        models: { ...profile.models },
        ...profile.fallbackChains === undefined ? {} : { fallbackChains: cloneFallbackChains(profile.fallbackChains) },
        ...profile.customRoles === undefined ? {} : { customRoles: cloneCustomRoles(profile.customRoles) },
        ...profile.lastUsedAt === undefined ? {} : { lastUsedAt: profile.lastUsedAt }
      }))
    };
  }
  async#persist(next) {
    const serialized = stringifyFile(next);
    const filePath = this.filePath;
    await withFileLock(filePath, async () => {
      const onDisk = await readRawOrNull(filePath);
      if (onDisk !== this.#expectedSource) {
        throw new ProfileStoreError("conflict", "Profiles changed on disk; reopen /profiles", filePath);
      }
      const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.writeFile(tempPath, serialized, "utf8");
        await replaceFileAtomically(tempPath, filePath);
      } catch (error) {
        await fs.rm(tempPath, { force: true }).catch(() => {});
        throw new ProfileStoreError("io", `Failed to write ${filePath}: ${toErrorMessage(error)}`, filePath);
      }
    });
    this.#current = next;
    this.#expectedSource = serialized;
  }
}

// src/profiles-dialog.ts
import { getSupportedEfforts as getSupportedEfforts2 } from "@oh-my-pi/pi-catalog/model-thinking";
import { getRoleInfo } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import { cfgModelProviderOrder, cfgModelRoleStorage as cfgModelRoleStorage2 } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { splitUpstreamRouting as splitUpstreamRouting2 } from "@oh-my-pi/pi-coding-agent/config/model-selector";
import {
  buildBrowserItems,
  buildSearchAffinity,
  ModelItemRanker,
  ModelSearchIndex,
  sortModelItems
} from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser";

// node_modules/@oh-my-pi/pi-coding-agent/src/thinking/levels.ts
import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import { Effort, THINKING_EFFORTS } from "@oh-my-pi/pi-catalog/effort";
import { clampThinkingLevelForModel, getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import { routedModelsAreEqual } from "@oh-my-pi/pi-catalog/models";
var CLI_THINKING_LEVELS = ["off", ...THINKING_EFFORTS, "auto"];
var THINKING_LEVEL_METADATA = {
  [ThinkingLevel.Inherit]: {
    value: ThinkingLevel.Inherit,
    label: "inherit",
    description: "Inherit session default"
  },
  [ThinkingLevel.Off]: { value: ThinkingLevel.Off, label: "off", description: "No reasoning" },
  [ThinkingLevel.Minimal]: {
    value: ThinkingLevel.Minimal,
    label: "min",
    description: "Very brief reasoning (~1k tokens)"
  },
  [ThinkingLevel.Low]: { value: ThinkingLevel.Low, label: "low", description: "Light reasoning (~2k tokens)" },
  [ThinkingLevel.Medium]: {
    value: ThinkingLevel.Medium,
    label: "medium",
    description: "Moderate reasoning (~8k tokens)"
  },
  [ThinkingLevel.High]: { value: ThinkingLevel.High, label: "high", description: "Deep reasoning (~16k tokens)" },
  [ThinkingLevel.XHigh]: {
    value: ThinkingLevel.XHigh,
    label: "xhigh",
    description: "Extended reasoning (~32k tokens)"
  },
  [ThinkingLevel.Max]: {
    value: ThinkingLevel.Max,
    label: "max",
    description: "Maximum reasoning the model supports"
  }
};
var EFFORT_BY_SELECTOR = {
  [Effort.Minimal]: Effort.Minimal,
  [Effort.Low]: Effort.Low,
  [Effort.Medium]: Effort.Medium,
  [Effort.High]: Effort.High,
  [Effort.XHigh]: Effort.XHigh,
  [Effort.Max]: Effort.Max
};
var THINKING_LEVEL_BY_SELECTOR = {
  [ThinkingLevel.Inherit]: ThinkingLevel.Inherit,
  [ThinkingLevel.Off]: ThinkingLevel.Off,
  [ThinkingLevel.Minimal]: ThinkingLevel.Minimal,
  [ThinkingLevel.Low]: ThinkingLevel.Low,
  [ThinkingLevel.Medium]: ThinkingLevel.Medium,
  [ThinkingLevel.High]: ThinkingLevel.High,
  [ThinkingLevel.XHigh]: ThinkingLevel.XHigh,
  [ThinkingLevel.Max]: ThinkingLevel.Max
};
function getThinkingLevelMetadata(level) {
  return THINKING_LEVEL_METADATA[level];
}
var AUTO_THINKING = "auto";
var AUTO_THINKING_METADATA = {
  value: AUTO_THINKING,
  label: "auto",
  description: "Auto-detect per prompt"
};
function getConfiguredThinkingLevelMetadata(level) {
  return level === AUTO_THINKING ? AUTO_THINKING_METADATA : getThinkingLevelMetadata(level);
}

// src/profiles-dialog.ts
import { createRoot, signal as signal3 } from "@oh-my-pi/pi-tui";

// src/apply-profile.ts
import { cfgCycleOrder, cfgModelTags as cfgModelTags2 } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { lookup } from "@oh-my-pi/pi-coding-agent/config/registry";
import { createModelBrowserSource as createModelBrowserSource2 } from "@oh-my-pi/pi-coding-agent/modes/model-browser-source";

// src/model-selector.ts
import { parseModelString, splitUpstreamRouting } from "@oh-my-pi/pi-coding-agent/config/model-selector";
function selectorThinkingLevel(selector, model) {
  const provider = model.provider.toLowerCase();
  const id = model.id.toLowerCase();
  const sameModel = (candidateProvider, candidateId) => candidateProvider.toLowerCase() === provider && candidateId.toLowerCase() === id;
  if (selector.toLowerCase() === `${provider}/${id}`)
    return;
  const options = { allowMaxSuffix: true, allowAutoAlias: true, isLiteralModelId: sameModel };
  const direct = parseModelString(selector, options);
  if (direct && sameModel(direct.provider, direct.id))
    return direct.thinkingLevel;
  const routing = splitUpstreamRouting(selector);
  if (!routing)
    return;
  const routed = parseModelString(routing.base, options);
  return routed && sameModel(routed.provider, routed.id) ? routed.thinkingLevel : undefined;
}

// src/apply-profile.ts
function snapshotLayerModelRoles(settings, storage) {
  const layer = storage === "global" ? settings.getGlobalSettings() : settings.getProjectSettings();
  const raw = layer.modelRoles;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return {};
  const entries = [];
  for (const [role, selector] of Object.entries(raw)) {
    if (typeof selector === "string" && selector.length > 0)
      entries.push([role, selector]);
  }
  return Object.fromEntries(entries);
}
var RETRY_FALLBACK_CHAINS_ID = "retry.fallbackChains";
var NO_ROLE_FALLBACKS = {};
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function retryFallbackChainsSetting() {
  const setting = lookup(RETRY_FALLBACK_CHAINS_ID);
  if (!setting)
    throw new Error(`Native setting ${RETRY_FALLBACK_CHAINS_ID} is not registered`);
  if (setting.type !== "record")
    throw new Error(`Native setting ${RETRY_FALLBACK_CHAINS_ID} is not a record`);
  return setting;
}
function rawGlobalFallbackChains(settings, setting) {
  let raw = settings.getGlobalSettings();
  for (const segment of setting.segments) {
    if (!isRecord(raw))
      return {};
    raw = raw[segment];
  }
  return isRecord(raw) ? raw : {};
}
function roleFallbackChains(chains) {
  return Object.fromEntries(Object.entries(chains).filter(([key]) => !key.includes("/")));
}
function fallbackChainsEqual(left, right) {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length)
    return false;
  for (let i = 0;i < leftKeys.length; i++) {
    if (leftKeys[i] !== rightKeys[i])
      return false;
    const leftChain = left[leftKeys[i]];
    const rightChain = right[rightKeys[i]];
    if (!Array.isArray(leftChain) || !Array.isArray(rightChain) || leftChain.length !== rightChain.length) {
      return false;
    }
    if (!leftChain.every((selector, j) => selector === rightChain[j]))
      return false;
  }
  return true;
}
function snapshotRoleFallbackChains(settings) {
  const raw = rawGlobalFallbackChains(settings, retryFallbackChainsSetting());
  const entries = [];
  for (const [role, chain] of Object.entries(raw)) {
    if (role.length > 0 && !role.includes("/") && Array.isArray(chain) && chain.every((selector) => typeof selector === "string" && selector.length > 0)) {
      entries.push([role, chain]);
    }
  }
  return Object.fromEntries(entries);
}
function prepareRoleFallbackChains(settings, profileChains) {
  const setting = retryFallbackChainsSetting();
  const current = rawGlobalFallbackChains(settings, setting);
  const currentRoles = roleFallbackChains(current);
  const nextRoles = roleFallbackChains(profileChains);
  if (fallbackChainsEqual(currentRoles, nextRoles))
    return;
  const unrelated = Object.entries(current).filter(([key]) => key.includes("/"));
  return { setting, merged: Object.fromEntries([...unrelated, ...Object.entries(nextRoles)]) };
}
function prepareRoles(settings, profile, storage, { global, project, configOverlay, overrides }) {
  const desired = profileCustomRoles(profile);
  const kept = (role) => isBuiltInRole(role) || Object.hasOwn(desired, role);
  const rawTags = isRecord(global.modelTags) ? global.modelTags : {};
  const nextTags = Object.fromEntries([
    ...Object.entries(rawTags).filter(([role]) => isBuiltInRole(role)),
    ...Object.entries(desired)
  ]);
  const current = snapshotCustomRoles(settings, {});
  const hasCustomAssignments = Object.keys(profile.models).some((role) => !isBuiltInRole(role));
  for (const layer of [project, configOverlay, overrides]) {
    const tags = layer.modelTags;
    if (tags === null && Object.keys(desired).length > 0) {
      throw new Error("Cannot apply custom roles: modelTags is disabled by a project, overlay or runtime setting");
    }
    if (!isRecord(tags))
      continue;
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
  const blockedCycleRole = cycle.find((role) => typeof role === "string" && !kept(role));
  const cycleSource = settings.getProvenance(cfgCycleOrder);
  if (blockedCycleRole !== undefined && cycleSource !== "global") {
    throw new Error(`Cannot remove custom role "${blockedCycleRole}": the ${cycleSource} model cycle still includes it`);
  }
  const globalCycle = Array.isArray(global.cycleOrder) ? global.cycleOrder : [];
  const nextCycle = globalCycle.filter((role) => typeof role !== "string" || kept(role));
  const globalModels = isRecord(global.modelRoles) ? global.modelRoles : {};
  const projectModels = isRecord(project.modelRoles) ? project.modelRoles : {};
  const runtime = isRecord(overrides.modelRoles) ? overrides.modelRoles : {};
  const roles = new Set([
    ...Object.keys(globalModels),
    ...Object.keys(projectModels),
    ...Object.keys(runtime),
    ...Object.keys(profile.models)
  ]);
  return () => {
    if (!Bun.deepEquals(rawTags, nextTags))
      settings.writeValue(cfgModelTags2, nextTags, "global");
    if (nextCycle.length !== globalCycle.length)
      cfgCycleOrder.set(settings, nextCycle);
    for (const role of roles) {
      const value = Object.hasOwn(profile.models, role) ? profile.models[role] : undefined;
      const custom = !isBuiltInRole(role);
      const overridden = Object.hasOwn(runtime, role);
      const hasGlobal = Object.hasOwn(globalModels, role);
      const hasProject = Object.hasOwn(projectModels, role) && projectModels[role] != null;
      if (storage === "global") {
        if (custom && hasProject && projectModels[role] !== value)
          settings.clearProjectModelRole(role);
        if (value !== undefined || hasGlobal || overridden)
          settings.setModelRole(role, value);
      } else if (value !== undefined) {
        settings.setProjectModelRole(role, value);
      } else {
        if (hasProject || overridden)
          settings.clearProjectModelRole(role);
        if (custom && hasGlobal)
          settings.setModelRole(role, undefined);
      }
    }
  };
}
async function applyProfile(profile, settings, models, session) {
  const storage = createModelBrowserSource2(settings).modelRoleStorage;
  if (storage !== "global" && storage !== "project") {
    throw new Error("Run /modelpreset clear before applying a profile. OMP is storing role edits in this session only.");
  }
  const layers = settings.mirrorState();
  const fallbackChains = profile.fallbackChains ?? NO_ROLE_FALLBACKS;
  const roleLookup = previewProfileRoleLookup(settings, profile.models, layers);
  const unavailable = new Set;
  for (const [role, selector] of Object.entries(profile.models)) {
    if (selector.length > 0 && !models.resolve(role, selector, roleLookup))
      unavailable.add(role);
  }
  for (const [role, chain] of Object.entries(fallbackChains)) {
    if (role.includes("/"))
      continue;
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
  if (fallbackUpdate)
    fallbackUpdate.setting.set(settings, fallbackUpdate.merged);
  await settings.flush();
  const defaultSelector = settings.getModelRole("default");
  let switchedDefault = false;
  let defaultModel;
  let warning;
  if (defaultSelector) {
    const model = models.resolve("default", defaultSelector);
    if (model) {
      const ok = await session.setModel(model);
      if (ok) {
        switchedDefault = true;
        defaultModel = `${model.provider}/${model.id}`;
        const level = selectorThinkingLevel(defaultSelector, model);
        if (level !== undefined)
          session.setThinkingLevel(level);
      } else {
        warning = "Profile saved, but the session model could not be switched";
      }
    } else {
      warning = "Profile saved, but the default model could not be resolved; session model not switched";
    }
  }
  return { storage, ok: true, unavailableRoles: [], switchedDefault, defaultModel, warning };
}
function isProfileActive(profile, target, targetFallbackChains, targetCustomRoles, effectiveModels = target) {
  const profileKeys = Object.keys(profile.models);
  const targetKeys = Object.keys(target);
  if (profileKeys.length !== targetKeys.length)
    return false;
  for (const key of profileKeys) {
    if (!Object.hasOwn(target, key) || profile.models[key] !== target[key])
      return false;
  }
  const customRoles = profileCustomRoles(profile);
  if (!Bun.deepEquals(customRoles, targetCustomRoles))
    return false;
  for (const role of Object.keys(customRoles)) {
    const actual = Object.hasOwn(effectiveModels, role) ? effectiveModels[role] : undefined;
    const expected = Object.hasOwn(profile.models, role) ? profile.models[role] : undefined;
    if (actual !== expected)
      return false;
  }
  return fallbackChainsEqual(profile.fallbackChains ?? NO_ROLE_FALLBACKS, targetFallbackChains);
}

// src/profiles-view.tsx
import { signal as signal2, UiNode as UiNode2 } from "@oh-my-pi/pi-tui";
import { defineRolePainter, EMPTY_BLOCK, painterFor } from "@oh-my-pi/pi-tui/term/paint";
import { widgetContext, widgetFor } from "@oh-my-pi/pi-tui/term/widgets";
import { padTo, truncate as truncate2, visibleWidth as visibleWidth2 } from "@oh-my-pi/pi-tui/text/width";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import { jsx } from "@oh-my-pi/pi-tui/jsx-runtime";
var FRAME_ROLE = "omp-model-profiles.frame";
var PICKER_ROLE = "omp-model-profiles.list";
var INPUT_ROLE = "omp-model-profiles.input";
var WIDE_MIN_COLUMNS = 72;
function oneLine(text) {
  return sanitizeText(text).replace(/\s+/g, " ").trim();
}
var inputLook = /* @__PURE__ */ jsx("input", {});
defineRolePainter("input", INPUT_ROLE, (node, cx) => {
  const props = node.props();
  const focused = props.term.focused;
  return painterFor(inputLook)(node, { ...cx, focused: () => focused });
});
defineRolePainter("picker", PICKER_ROLE, (node, cx) => {
  const { items = [], selected, current, empty, term } = node.props();
  const { width, theme } = cx;
  if (width <= 0)
    return EMPTY_BLOCK;
  const { kind, focused, maxRows } = term;
  if (items.length === 0)
    return { rows: [theme.fg("muted", truncate2(String(empty ?? ""), width))] };
  const cursor = theme.symbols.symbol("nav.cursor") || ">";
  const cursorWidth = visibleWidth2(cursor) + 1;
  const activeGlyph = theme.symbols.symbol("status.success") || "\u2713";
  const activeWidth = visibleWidth2(activeGlyph);
  const available = Math.max(0, width - cursorWidth);
  const selectedIndex = items.findIndex((item) => item.id === selected);
  const hasSeparator = kind === "profiles" && items.length > 1;
  const count = items.length + Number(hasSeparator);
  const selectedRow = selectedIndex + Number(hasSeparator && selectedIndex === items.length - 1);
  const limit = Math.max(1, Math.min(maxRows, cx.height ?? maxRows));
  const start = Math.max(0, Math.min(count - limit, selectedRow - Math.floor(limit / 2)));
  const end = Math.min(count, start + limit);
  const selectedItem = items[selectedIndex];
  const parent = selectedItem?.parent;
  const rows = [];
  for (let row = start;row < end; row++) {
    if (hasSeparator && row === count - 2) {
      rows.push(theme.fg("borderMuted", theme.symbols.sharp.horizontal.repeat(width)));
      continue;
    }
    const item = items[row - Number(hasSeparator && row === count - 1)];
    const on = item.id === selected;
    const pointer = padTo(on && focused ? cursor : "", cursorWidth);
    const label = String(item.label);
    const detail = String(item.detail ?? "");
    let line;
    switch (kind) {
      case "profiles": {
        const create = row === count - 1;
        const active = item.active === true;
        const badge = active && available >= activeWidth + 11 ? "ACTIVE" : "";
        const marker = create ? "" : `${theme.fg("success", padTo(active ? activeGlyph : "", activeWidth))} `;
        const nameWidth = available - (create ? 0 : activeWidth + 1) - (badge ? badge.length + 2 : 0);
        const name = truncate2(label, nameWidth, theme.symbols.ellipsis);
        const body = theme.style([active ? "strong" : "", on || create ? "accent" : ""].join(" ").trim(), name);
        line = theme.fg("accent", pointer) + marker + body;
        if (badge)
          line = padTo(line, width - badge.length) + theme.style("success strong", badge);
        if (on && focused)
          line = theme.bg("selectedBg", padTo(line, width));
        break;
      }
      case "details": {
        const modelColumn = Math.min(32, Math.floor(available / 2));
        const labelCells = item.parent ? Math.max(0, modelColumn - 1) : modelColumn;
        const title = padTo(truncate2(label, Math.max(0, labelCells - 2)), labelCells);
        const model = truncate2(detail, available - labelCells);
        line = on ? theme.fg("accent", pointer + title + model) : pointer + (focused && item.id === parent ? theme.fg("accent", title) : title) + theme.fg("muted", model);
        break;
      }
      case "models":
        line = pointer + label + (current?.includes(item.id) ? theme.fg("muted", " (current)") : "");
        if (on)
          line = theme.fg("accent", line);
        break;
      case "efforts":
        line = pointer + padTo(label, 9) + theme.fg("muted", detail);
        if (on)
          line = theme.fg("accent", line);
        break;
    }
    rows.push(truncate2(line, width));
  }
  return { rows };
});
function chromeRows(screen) {
  const base = 4 + Number(Boolean(screen.status));
  switch (screen.mode) {
    case "browse":
      return base;
    case "search-profiles":
      return base + 1;
    case "pick-model":
      return base + 2;
    case "pick-effort":
      return base + 1;
    case "rename":
    case "create-role":
    case "create-profile":
      return base + 1;
    case "confirm-delete-role":
    case "confirm-delete":
      return base;
  }
}
function dialogTooSmall(screen, size) {
  return size.columns < 8 || size.rows <= chromeRows(screen);
}
function pickerRows(screen, rows) {
  return Math.max(1, rows - chromeRows(screen));
}
var CHILD = { profiles: 0, details: 1, models: 2, efforts: 3, search: 4, name: 5, modelQuery: 6 };
defineRolePainter("col", FRAME_ROLE, (node, cx) => {
  const props = node.props();
  const { screen, height } = props.term;
  const width = cx.width;
  const rows = Math.min(height, cx.height ?? height);
  if (rows <= 0 || width <= 0)
    return EMPTY_BLOCK;
  const theme = cx.theme;
  if (dialogTooSmall(screen, { columns: width, rows })) {
    return { rows: [theme.fg("warning", truncate2("Terminal too small \u2014 resize or Esc to close", width))] };
  }
  const wide = width >= WIDE_MIN_COLUMNS && (screen.mode === "browse" || screen.mode === "search-profiles");
  const sidebarWidth = Math.floor(width / 3);
  const inner = width - 4;
  const box = theme.symbols.box;
  const border = (text) => theme.fg("border", text);
  const fit2 = (text, cells) => truncate2(text, cells, theme.symbols.ellipsis, true);
  const frame = (text) => `${border(box.vertical)} ${fit2(text, inner)} ${border(box.vertical)}`;
  const rule = (left, right, middle) => border(middle ? left + box.horizontal.repeat(sidebarWidth + 2) + middle + box.horizontal.repeat(width - sidebarWidth - 5) + right : left + box.horizontal.repeat(width - 2) + right);
  const title = truncate2(` ${oneLine(screen.title)} `, width - 5, theme.symbols.ellipsis);
  const out = [border(box.topLeft + box.horizontal) + theme.fg("accent", title) + border(box.horizontal.repeat(width - 3 - visibleWidth2(title)) + box.topRight)];
  let cursor;
  const nodes = node.children();
  const paint = (kind, cols = inner) => cx.paint(nodes[CHILD[kind]], cols, pickerRows(screen, rows));
  const append = (kind) => {
    const block = paint(kind);
    if (block.cursor)
      cursor = { row: out.length + block.cursor.row, col: 2 + block.cursor.col };
    for (const line of block.rows)
      out.push(frame(line));
  };
  const status = (entry) => out.push(frame(theme.fg(entry.color, oneLine(entry.text))));
  if (screen.label)
    status(screen.label);
  switch (screen.mode) {
    case "search-profiles":
      append("search");
    case "browse": {
      const count = pickerRows(screen, rows);
      if (wide) {
        const detailWidth = width - sidebarWidth - 7;
        const left = paint("profiles", sidebarWidth).rows;
        const right = paint("details", detailWidth).rows;
        for (let i = 0;i < count; i++) {
          out.push(`${border(box.vertical)} ${fit2(left[i] ?? "", sidebarWidth)} ${border(box.vertical)} ${fit2(right[i] ?? "", detailWidth)} ${border(box.vertical)}`);
        }
      } else {
        const body = paint(screen.panel).rows;
        for (let i = 0;i < count; i++)
          out.push(frame(body[i] ?? ""));
      }
      break;
    }
    case "create-profile":
    case "create-role":
    case "rename":
      append("name");
      break;
    case "confirm-delete-role":
    case "confirm-delete":
      break;
    case "pick-model":
      append("modelQuery");
      append("models");
      while (out.length < rows - 3 - Number(Boolean(screen.status)))
        out.push(frame(""));
      break;
    case "pick-effort":
      append("efforts");
      break;
  }
  out.push(rule(box.teeRight, box.teeLeft, wide ? box.teeUp : undefined));
  if (screen.status)
    status(screen.status);
  out.push(frame(theme.fg("dim", screen.footer)), rule(box.bottomLeft, box.bottomRight));
  if (out.length < rows) {
    const top = rows - out.length;
    out.unshift(...Array(top).fill(""));
    if (cursor)
      cursor = { row: cursor.row + top, col: cursor.col };
  }
  return { rows: out, cursor };
});

class DialogField {
  #value = signal2({ text: "", cursor: 0 });
  #undo = [];
  node;
  get text() {
    return this.#value().text;
  }
  get cursor() {
    return this.#value().cursor;
  }
  reset(text = "") {
    this.#undo.length = 0;
    this.#value.set({ text, cursor: text.length });
    if (this.node.fieldSelection)
      this.node.fieldSelection.anchor = null;
  }
  edit(event) {
    const previous = this.#value();
    if (previous.text.length !== event.len)
      return false;
    const insert = sanitizeText(event.text).replace(/[\r\n\t]/g, " ");
    const text = previous.text.slice(0, event.from) + insert + previous.text.slice(event.to);
    const changed = text !== previous.text;
    if (changed)
      this.#undo.push(previous);
    const cursor = Math.max(0, Math.min(text.length, event.cursor + insert.length - event.text.length));
    this.#value.set({ text, cursor });
    return changed;
  }
  undo() {
    const previous = this.#undo.pop();
    if (!previous)
      return false;
    this.#value.set(previous);
    return true;
  }
}
function createProfilesView(options) {
  const { host, screen, fields } = options;
  const list = (kind) => /* @__PURE__ */ jsx("picker", {
    term: () => ({
      role: PICKER_ROLE,
      kind,
      focused: kind === "profiles" || kind === "details" ? screen().panel === kind : true,
      maxRows: Math.min(kind === "efforts" ? 8 : Infinity, pickerRows(screen(), host.size().rows))
    }),
    items: () => options.pickers[kind]().items,
    selected: () => options.pickers[kind]().selected,
    current: () => options.pickers[kind]().current,
    empty: () => options.pickers[kind]().empty,
    onSelect: (id) => options.select(kind, id),
    onActivate: (id) => options.activate(kind, id)
  });
  const input = (kind, prompt) => {
    const field = fields[kind];
    return /* @__PURE__ */ jsx("input", {
      term: () => {
        const mode = screen().mode;
        return { role: INPUT_ROLE, focused: kind === "search" ? mode === "search-profiles" : kind === "modelQuery" ? mode === "pick-model" : mode === "rename" || mode === "create-profile" || mode === "create-role" };
      },
      ref: (node) => {
        field.node = node;
      },
      text: () => field.text,
      cursor: () => field.cursor,
      prompt,
      onEdit: (event) => {
        if (field.edit(event))
          options.fieldChanged(kind);
      },
      onUndo: () => {
        if (field.undo())
          options.fieldChanged(kind);
      }
    });
  };
  const frame = new UiNode2("col", {
    term: () => ({ role: FRAME_ROLE, screen: screen(), height: host.size().rows }),
    children: [
      list("profiles"),
      list("details"),
      list("models"),
      list("efforts"),
      input("search", "Search: "),
      input("name"),
      input("modelQuery", "Search: ")
    ]
  });
  const context = (node) => widgetContext([frame, node], { focus() {}, pageRows: host.size().rows });
  return {
    view: frame,
    key(target, key) {
      const node = frame.children()[CHILD[target]];
      return widgetFor(node)?.key?.(node, key, context(node)) ?? false;
    },
    paste(target, paste) {
      const node = fields[target].node;
      return widgetFor(node)?.paste?.(node, paste, context(node)) ?? false;
    }
  };
}

// src/profiles-dialog.ts
var DEFAULT_EFFORT = "__default_effort__";
var OFF_EFFORT = "__off_effort__";
var CREATE = "__create__";
function ownRoleValue(values, role) {
  return values && Object.hasOwn(values, role) ? values[role] : undefined;
}

class ProfilesDialog {
  #view;
  #revision = signal3(0);
  #fields = { search: new DialogField, name: new DialogField, modelQuery: new DialogField };
  #searchIndex = new ModelSearchIndex;
  #deps;
  #host;
  #theme;
  #disposed = false;
  #unsubscribeSettings;
  #mode = "browse";
  #panel = "profiles";
  #pending;
  #busy;
  #error;
  #notice;
  #profileOrder;
  #profiles = [];
  #profileItems = [];
  #sidebarIndex = 0;
  #roles = [];
  #details = [];
  #role;
  #fallback;
  #nameTarget;
  #suggestion;
  #nameError;
  #deleteId;
  #roleDeleteTarget;
  #pick;
  #effort;
  constructor(host, theme, deps) {
    this.#host = host;
    this.#theme = theme;
    this.#deps = deps;
    this.#profileOrder = [...deps.store.profiles].sort((a, b) => (b.lastUsedAt ?? -1) - (a.lastUsedAt ?? -1)).map((profile) => profile.id);
    this.#refreshProfiles();
    const active = this.#profileItems.findIndex((profile) => profile.active);
    if (active >= 0 && active !== this.#sidebarIndex) {
      this.#sidebarIndex = active;
      this.#refreshDetails();
    }
    this.#view = createRoot((dispose) => ({ dispose, ...createProfilesView({
      host,
      screen: () => this.#screen(),
      fields: this.#fields,
      pickers: {
        profiles: () => {
          this.#revision();
          return { items: this.#profileItems, selected: this.#profileItems[this.#sidebarIndex]?.id };
        },
        details: () => {
          this.#revision();
          return {
            items: this.#details,
            selected: this.#details.find((row) => row.role === this.#role && row.index === this.#fallback)?.id,
            empty: this.#profile ? "No roles configured" : "Create or select a profile to snapshot the current model roles"
          };
        },
        models: () => {
          this.#revision();
          return {
            items: this.#pick?.options ?? [],
            selected: this.#pick?.selected,
            current: this.#pick?.resolved ? [this.#pick.resolved] : [],
            empty: this.#pick?.items.length ? "No matching models" : "No authenticated models available for this role"
          };
        },
        efforts: () => {
          this.#revision();
          return { items: this.#effort?.options ?? [], selected: this.#effort?.selected };
        }
      },
      select: (kind, id) => {
        if (kind === "profiles") {
          const index = this.#profileItems.findIndex((item) => item.id === id);
          if (index < 0 || index === this.#sidebarIndex)
            return;
          this.#sidebarIndex = index;
          this.#fallback = undefined;
          this.#refreshDetails();
        } else if (kind === "details") {
          const row = this.#details[Number(id)];
          if (row) {
            this.#role = row.role;
            this.#fallback = row.index;
          }
        } else if (kind === "models" && this.#pick)
          this.#pick.selected = id;
        else if (kind === "efforts" && this.#effort)
          this.#effort.selected = id;
        this.#render();
      },
      activate: (kind, id) => {
        if (this.#busy || this.#disposed)
          return;
        if (kind === "profiles") {
          if (id === CREATE)
            this.#beginName();
          else if (this.#profile)
            this.#apply(this.#profile);
        } else if (kind === "details") {
          const row = this.#details[Number(id)];
          if (row)
            this.#openModels(row.role, row.index);
        } else if (kind === "models") {
          const item = this.#pick?.visible.find((model) => model.selector === id);
          if (item)
            this.#chooseModel(item);
        } else if (this.#effort) {
          const { base } = this.#effort;
          this.#saveSelector(id === DEFAULT_EFFORT ? base : `${base}:${id === OFF_EFFORT ? "off" : id}`);
        }
        this.#render();
      },
      fieldChanged: (kind) => {
        if (kind === "search")
          this.#refreshProfiles(this.#profile?.id ?? null);
        else if (kind === "modelQuery")
          this.#filterModels();
        this.#render();
      }
    }) }));
    this.#unsubscribeSettings = deps.settings.onLayersChange(() => {
      this.#refreshProfiles();
      this.#render();
    });
  }
  view() {
    return this.#view.view;
  }
  dispose() {
    if (this.#disposed)
      return;
    this.#disposed = true;
    this.#unsubscribeSettings();
    this.#view.dispose();
  }
  #close() {
    try {
      this.#deps.done();
    } finally {
      this.dispose();
    }
  }
  async processInput(event) {
    if ("id" in event)
      this.onKey(event);
    else
      this.onPaste(event);
    await this.#pending;
  }
  onKey(event) {
    if (this.#disposed || event.kind === "release")
      return false;
    if (event.id === "ctrl+c") {
      this.#close();
      return true;
    }
    if (dialogTooSmall(this.#screen(), this.#host.size())) {
      if (event.id === "escape")
        this.#close();
      return true;
    }
    if (this.#busy)
      return true;
    if (event.id === "escape") {
      switch (this.#mode) {
        case "browse":
          this.#close();
          break;
        case "search-profiles": {
          const preferred = this.#profile?.id ?? null;
          this.#fields.search.reset();
          this.#refreshProfiles(preferred);
          this.#mode = "browse";
          break;
        }
        case "rename":
        case "create-role":
        case "create-profile":
          this.#endName();
          break;
        case "confirm-delete":
          this.#deleteId = undefined;
          this.#mode = "browse";
          break;
        case "confirm-delete-role":
          this.#roleDeleteTarget = undefined;
          this.#error = undefined;
          this.#mode = "browse";
          break;
        case "pick-model":
          if (this.#fields.modelQuery.text) {
            this.#fields.modelQuery.reset();
            this.#filterModels();
          } else
            this.#closePicker();
          break;
        case "pick-effort":
          if (this.#effort?.returnMode === "pick-model") {
            this.#effort = undefined;
            this.#error = undefined;
            this.#mode = "pick-model";
          } else
            this.#closePicker();
          break;
      }
      this.#render();
      return true;
    }
    let handled;
    switch (this.#mode) {
      case "browse":
        handled = this.#browseKey(event);
        break;
      case "search-profiles":
        if (event.id === "enter") {
          this.#mode = "browse";
          handled = true;
        } else
          handled = this.#view.key("search", event);
        break;
      case "rename":
      case "create-profile":
        if (event.id === "enter") {
          this.#saveName();
          handled = true;
        } else
          handled = this.#view.key("name", event);
        break;
      case "create-role":
        if (event.id === "enter") {
          this.#saveRole();
          handled = true;
        } else
          handled = this.#view.key("name", event);
        break;
      case "confirm-delete":
        handled = event.id === "enter";
        if (handled)
          this.#delete();
        break;
      case "confirm-delete-role":
        handled = event.id === "enter";
        if (handled)
          this.#deleteRole();
        break;
      case "pick-model":
        if (event.id === "delete" && !this.#fields.modelQuery.text && this.#pick?.fallbackIndex === undefined) {
          this.#saveSelector(undefined);
          handled = true;
        } else
          handled = this.#view.key("models", event) || this.#view.key("modelQuery", event);
        break;
      case "pick-effort":
        handled = this.#view.key("efforts", event);
        break;
    }
    if (handled)
      this.#render();
    return handled;
  }
  onPaste(event) {
    if (this.#disposed)
      return false;
    if (this.#busy || dialogTooSmall(this.#screen(), this.#host.size()))
      return true;
    switch (this.#mode) {
      case "search-profiles":
        return this.#view.paste("search", event);
      case "create-profile":
      case "create-role":
      case "rename":
        return this.#view.paste("name", event);
      case "pick-model":
        return this.#view.paste("modelQuery", event);
      default:
        return false;
    }
  }
  #browseKey(event) {
    switch (event.id) {
      case "tab":
      case "shift+tab":
        if (this.#panel === "details")
          this.#panel = "profiles";
        else if (this.#profile)
          this.#panel = "details";
        return true;
      case "left":
        this.#panel = "profiles";
        return true;
      case "right":
        if (this.#profile)
          this.#panel = "details";
        return true;
      case "/":
        if (this.#panel === "profiles") {
          this.#mode = "search-profiles";
          return true;
        }
        break;
      case "n":
        if (this.#panel === "profiles")
          this.#beginName();
        else if (this.#profile)
          this.#beginName(this.#profile, "create-role");
        return true;
      case "ctrl+n":
        if (this.#profile)
          this.#beginName(this.#profile);
        return true;
      case "e":
        if (this.#profile)
          this.#beginName(this.#profile, "rename");
        return true;
      case "d":
        if (this.#profile) {
          this.#deleteId = this.#profile.id;
          this.#mode = "confirm-delete";
        }
        return true;
    }
    const role = this.#role;
    if (this.#panel === "profiles") {
      if (event.id !== "enter" && event.id !== "up" && event.id !== "down" && event.id !== "pageUp" && event.id !== "pageDown")
        return false;
    } else if (role) {
      if (event.id === "f") {
        this.#openModels(role, null);
        return true;
      }
      if (event.id === "t") {
        this.#editEffort(role);
        return true;
      }
      if (event.id === "x" || event.id === "backspace" || event.id === "delete") {
        const profile = this.#profile;
        if (this.#fallback !== undefined)
          this.#editChain(role, this.#fallback, 0);
        else if (profile && !isBuiltInRole(role)) {
          this.#roleDeleteTarget = { profileId: profile.id, role };
          this.#error = this.#notice = undefined;
          this.#mode = "confirm-delete-role";
        }
        return true;
      }
      if (this.#fallback !== undefined) {
        switch (event.id) {
          case "[":
          case "shift+up":
            this.#editChain(role, this.#fallback, -1);
            return true;
          case "]":
          case "shift+down":
            this.#editChain(role, this.#fallback, 1);
            return true;
        }
      }
    }
    return this.#view.key(this.#panel, event);
  }
  #beginName(profile, mode = "create-profile") {
    this.#nameTarget = profile;
    this.#suggestion = mode === "create-profile" && !profile ? nextFreeName(this.#deps.store.profiles) : undefined;
    this.#nameError = undefined;
    this.#fields.name.reset(mode === "create-role" ? "" : profile?.name ?? "");
    this.#mode = mode;
  }
  #endName() {
    this.#nameTarget = undefined;
    this.#suggestion = undefined;
    this.#nameError = undefined;
    this.#mode = "browse";
  }
  #saveName() {
    const name = this.#fields.name.text.trim() || this.#suggestion;
    if (!name) {
      this.#nameError = "Name must not be empty";
      return;
    }
    const target = this.#nameTarget;
    const rename = this.#mode === "rename";
    this.#nameError = undefined;
    this.#run("Saving\u2026", async () => {
      if (rename && target)
        return this.#deps.store.rename(target.id, name);
      const { settings, store } = this.#deps;
      if (target)
        return store.create(target.models, name, target.fallbackChains, target.customRoles);
      const fallback = snapshotRoleFallbackChains(settings);
      return store.create(snapshotModelRoles(settings), name, fallback, snapshotCustomRoles(settings, fallback));
    }, (profile) => {
      if (!rename) {
        this.#profileOrder.push(profile.id);
        this.#role = this.#fallback = undefined;
      }
      this.#endName();
      this.#notice = rename ? `Renamed to ${profile.name}` : `Created ${profile.name}`;
      this.#refreshProfiles(profile.id);
    }, (message) => {
      this.#nameError = message;
    });
  }
  #saveRole() {
    const target = this.#nameTarget;
    if (!target)
      return;
    const role = this.#fields.name.text.trim();
    this.#nameError = undefined;
    this.#run("Saving\u2026", () => this.#deps.store.addRole(target.id, role), () => {
      this.#endName();
      this.#role = role;
      this.#fallback = undefined;
      this.#refreshProfiles(target.id);
      this.#openModels(role);
    }, (message) => {
      this.#nameError = message;
    });
  }
  #apply(profile) {
    const { settings, models, pi, store } = this.#deps;
    this.#run("Applying\u2026", async () => {
      const result = await applyProfile(profile, settings, models, pi);
      if (result.ok)
        await store.markUsed(profile.id);
      return result;
    }, (outcome) => {
      if (!outcome.ok)
        this.#error = `Unavailable: ${outcome.unavailableRoles.join(", ")}`;
      else {
        this.#notice = outcome.warning ?? `Applied ${profile.name} (${outcome.storage})`;
        this.#refreshProfiles(profile.id);
      }
    });
  }
  #delete() {
    const id = this.#deleteId;
    if (!id)
      return;
    this.#run("Deleting\u2026", () => this.#deps.store.remove(id), () => {
      this.#profileOrder = this.#profileOrder.filter((profileId) => profileId !== id);
      this.#deleteId = undefined;
      this.#mode = "browse";
      this.#notice = "Profile deleted";
      this.#refreshProfiles();
    });
  }
  #roleLabel(profile, role, compact = false) {
    if (isBuiltInRole(role)) {
      const { name, tag } = getRoleInfo(role, this.#deps.settings);
      return compact ? tag ?? name : name;
    }
    const savedName = ownRoleValue(profile?.customRoles, role)?.name;
    const label = savedName && oneLine(savedName);
    const id = oneLine(role);
    return label && label !== id ? `${label} (${id})` : id;
  }
  #deleteRole() {
    const target = this.#roleDeleteTarget;
    if (!target)
      return;
    const { profileId, role } = target;
    const label = this.#roleLabel(this.#profileById(profileId), role);
    this.#run("Deleting\u2026", () => this.#deps.store.removeRole(profileId, role), () => {
      this.#roleDeleteTarget = undefined;
      this.#mode = "browse";
      this.#notice = `Deleted ${label}`;
      this.#refreshProfiles(profileId);
    });
  }
  #openModels(role, fallbackIndex) {
    const profile = this.#profileById(this.#profile?.id);
    if (!profile)
      return;
    const items = buildBrowserItems(this.#deps.models.list(role));
    sortModelItems(items);
    const original = fallbackIndex === undefined ? ownRoleValue(profile.models, role) : fallbackIndex === null ? undefined : ownRoleValue(profile.fallbackChains, role)?.[fallbackIndex];
    const model = original && !/[*?]/.test(original) ? this.#deps.models.resolve(role, original, previewProfileRoleLookup(this.#deps.settings, profile.models)) : undefined;
    const resolved = model ? items.find((item) => item.model.provider === model.provider && item.model.id === model.id)?.selector : undefined;
    const mruOrder = this.#deps.settings.getStorage()?.getModelUsageOrder() ?? [];
    const ranker = new ModelItemRanker(items, {
      roles: {},
      mruOrder,
      affinity: buildSearchAffinity(cfgModelProviderOrder.get(this.#deps.settings), {}, mruOrder)
    });
    this.#pick = { profileId: profile.id, role, fallbackIndex, original, resolved, items, visible: [], options: [], ranker };
    this.#fields.modelQuery.reset();
    this.#filterModels();
    this.#pick.selected = resolved ?? this.#pick.selected;
    this.#error = this.#notice = undefined;
    this.#mode = "pick-model";
  }
  #filterModels() {
    const pick = this.#pick;
    if (!pick)
      return;
    const query = this.#fields.modelQuery.text.trim();
    const previous = pick.visible;
    const at = previous.findIndex((item) => item.selector === pick.selected);
    pick.visible = query && pick.ranker ? pick.ranker.rank(query, this.#searchIndex) : pick.items;
    pick.options = pick.visible.map((item) => ({ id: item.selector, label: oneLine(item.selector) }));
    let stable = at >= 0;
    for (let i = 0;stable && i <= at; i++)
      stable = previous[i] === pick.visible[i];
    if (!stable)
      pick.selected = pick.visible[0]?.selector;
  }
  #chooseModel(item) {
    const pick = this.#pick;
    if (!pick)
      return;
    if (pick.fallbackIndex !== undefined || !item.model.reasoning) {
      this.#saveSelector(item.selector);
    } else
      this.#openEffort(item, "pick-model");
  }
  #editEffort(role) {
    const profile = this.#profileById(this.#profile?.id);
    if (!profile)
      return;
    const original = this.#fallback === undefined ? ownRoleValue(profile.models, role) : ownRoleValue(profile.fallbackChains, role)?.[this.#fallback];
    if (!original || /[*?]/.test(original))
      return;
    const model = this.#deps.models.resolve(role, original, previewProfileRoleLookup(this.#deps.settings, profile.models));
    if (!model?.reasoning || !this.#deps.models.list(role).some((candidate) => candidate.provider === model.provider && candidate.id === model.id))
      return;
    const item = buildBrowserItems([model])[0];
    if (!item)
      return;
    this.#pick = { profileId: profile.id, role, fallbackIndex: this.#fallback, original, resolved: item.selector, items: [], visible: [], options: [] };
    this.#error = this.#notice = undefined;
    this.#openEffort(item, "browse");
  }
  #openEffort(item, returnMode) {
    const pick = this.#pick;
    if (!pick)
      return;
    const direct = returnMode === "browse";
    const fallback = pick.fallbackIndex !== undefined;
    const options = [{
      id: DEFAULT_EFFORT,
      label: fallback ? "inherit" : "default",
      detail: fallback ? "Inherit the primary model's reasoning effort" : "Use the model default (no explicit effort suffix)"
    }];
    const thinking = item.model.thinking;
    const canTurnThinkingOff = !thinking?.requiresEffort || thinking.suppressWhenOff === true;
    if (direct && canTurnThinkingOff)
      options.push({ id: OFF_EFFORT, label: "off", detail: "No reasoning" });
    if (!fallback && !item.model.thinking?.unverified) {
      const { label, description } = getConfiguredThinkingLevelMetadata(AUTO_THINKING);
      options.push({ id: AUTO_THINKING, label, detail: description });
    }
    const efforts = getSupportedEfforts2(item.model);
    for (const effort of efforts) {
      const { label, description } = getThinkingLevelMetadata(effort);
      options.push({ id: effort, label, detail: description.replace(/\s*\([^)]*\btokens?\b[^)]*\)/i, "").trim() });
    }
    const original = pick.resolved === item.selector ? pick.original : undefined;
    const explicit = original ? selectorThinkingLevel(original, item.model) : undefined;
    const desired = explicit === "off" ? canTurnThinkingOff ? OFF_EFFORT : efforts[0] : explicit;
    let selected = direct ? DEFAULT_EFFORT : item.model.thinking?.defaultLevel ?? DEFAULT_EFFORT;
    if (desired && options.some((option) => option.id === desired))
      selected = desired;
    if (!options.some((option) => option.id === selected))
      selected = DEFAULT_EFFORT;
    let base = direct && original ? original : item.selector;
    if (direct && original && explicit) {
      const routed = splitUpstreamRouting2(original);
      const selector = routed?.base ?? original;
      base = selector.slice(0, selector.lastIndexOf(":")) + (routed ? `@${routed.upstream}` : "");
    }
    this.#effort = { base, returnMode, options, selected };
    this.#mode = "pick-effort";
  }
  #closePicker() {
    this.#pick = this.#effort = undefined;
    this.#mode = "browse";
  }
  #saveSelector(selector) {
    const pick = this.#pick;
    if (!pick)
      return;
    const { profileId, role, fallbackIndex } = pick;
    if (fallbackIndex === undefined) {
      this.#run("Saving\u2026", () => this.#deps.store.setModel(profileId, role, selector), (profile2) => {
        this.#closePicker();
        this.#role = role;
        this.#fallback = undefined;
        this.#notice = `Updated ${this.#roleLabel(profile2, role)}`;
        this.#refreshProfiles(profile2.id);
      });
      return;
    }
    const profile = this.#profileById(profileId);
    if (!profile || selector === undefined)
      return;
    const chain = [...ownRoleValue(profile.fallbackChains, role) ?? []];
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
      if (fallbackIndex >= chain.length)
        return;
      chain[fallbackIndex] = selector;
      for (let i = chain.length - 1;i >= 0; --i)
        if (i !== fallbackIndex && chain[i] === selector)
          chain.splice(i, 1);
    }
    this.#saveChain(profileId, role, chain, chain.indexOf(selector));
  }
  #editChain(role, index, delta) {
    const profile = this.#profile;
    if (!profile)
      return;
    const chain = [...ownRoleValue(profile.fallbackChains, role) ?? []];
    const target = index + delta;
    if (index < 0 || index >= chain.length || target < 0 || target >= chain.length)
      return;
    if (delta === 0)
      chain.splice(index, 1);
    else
      [chain[index], chain[target]] = [chain[target], chain[index]];
    this.#saveChain(profile.id, role, chain, chain.length ? Math.min(target, chain.length - 1) : undefined);
  }
  #saveChain(id, role, chain, index) {
    this.#run("Saving\u2026", () => this.#deps.store.setFallbackChain(id, role, chain), (profile) => {
      this.#closePicker();
      this.#role = role;
      this.#fallback = index;
      this.#notice = `Updated ${this.#roleLabel(profile, role)} fallbacks`;
      this.#refreshProfiles(profile.id);
    });
  }
  #run(label, action, success, failure) {
    this.#busy = label;
    this.#error = this.#notice = undefined;
    this.#render();
    this.#pending = Promise.resolve().then(action).then((result) => {
      if (!this.#disposed)
        success(result);
    }).catch((error) => {
      if (this.#disposed)
        return;
      const message = error instanceof Error ? error.message : String(error);
      if (failure)
        failure(message);
      else
        this.#error = message;
    }).finally(() => {
      this.#pending = undefined;
      this.#busy = undefined;
      this.#render();
    });
  }
  #render() {
    if (this.#disposed)
      return;
    this.#revision.set(this.#revision.peek() + 1);
    this.#host.requestRender();
  }
  get #profile() {
    return this.#profiles[this.#sidebarIndex];
  }
  #profileById(id) {
    return id ? this.#deps.store.profiles.find((profile) => profile.id === id) : undefined;
  }
  #refreshProfiles(preferred) {
    const { settings, store } = this.#deps;
    const byId = new Map(store.profiles.map((profile) => [profile.id, profile]));
    const query = this.#fields.search.text.trim().toLowerCase();
    const profiles = [];
    for (const id of this.#profileOrder) {
      const profile = byId.get(id);
      byId.delete(id);
      if (profile && (!query || profile.name.toLowerCase().includes(query)))
        profiles.push(profile);
    }
    for (const profile of byId.values()) {
      this.#profileOrder.push(profile.id);
      if (!query || profile.name.toLowerCase().includes(query))
        profiles.push(profile);
    }
    this.#profiles = profiles;
    if (preferred === undefined)
      this.#sidebarIndex = Math.min(this.#sidebarIndex, profiles.length);
    else
      this.#sidebarIndex = Math.max(0, profiles.findIndex((profile) => profile.id === preferred));
    const primary = snapshotLayerModelRoles(settings, cfgModelRoleStorage2.get(settings));
    const fallback = snapshotRoleFallbackChains(settings);
    const activeCustomRoles = snapshotCustomRoles(settings, fallback);
    const effective = settings.getModelRoles();
    this.#profileItems = profiles.map((profile) => ({
      id: profile.id,
      label: oneLine(profile.name),
      active: isProfileActive(profile, primary, fallback, activeCustomRoles, effective)
    }));
    this.#profileItems.push({ id: CREATE, label: `[ ${this.#theme.symbols.symbol("cmd.plus") || "+"} New profile ]` });
    this.#refreshDetails();
  }
  #refreshDetails() {
    const profile = this.#profileById(this.#profile?.id);
    const { settings, models } = this.#deps;
    if (!profile)
      this.#panel = "profiles";
    const roles = profile ? orderedRoleIds(settings, profile) : [];
    if (!this.#role || !roles.includes(this.#role)) {
      this.#role = roles[0];
      this.#fallback = undefined;
    }
    if (this.#fallback !== undefined && this.#fallback >= (ownRoleValue(profile?.fallbackChains, this.#role ?? "")?.length ?? 0))
      this.#fallback = undefined;
    this.#roles = roles;
    const rows = [];
    if (profile) {
      const auto = models.previewAuto(roles, profile.models);
      const ascii = this.#theme.symbols.preset === "ascii";
      for (const role of roles) {
        const selector = ownRoleValue(profile.models, role);
        const automatic = auto.get(role);
        const parent = String(rows.length);
        const detail = selector ? oneLine(selector) : automatic ? oneLine(`auto ${ascii ? "->" : "\u2192"} ${automatic.provider}/${automatic.id}`) : "Auto";
        rows.push({ id: parent, role, label: this.#roleLabel(profile, role, true), detail });
        const chain = ownRoleValue(profile.fallbackChains, role);
        if (!chain)
          continue;
        for (const [index, value] of chain.entries()) {
          rows.push({ id: String(rows.length), role, index, parent, label: "", detail: `${ascii ? "->" : "\u21B3"} ${oneLine(value)}` });
        }
      }
    }
    this.#details = rows;
  }
  #screen() {
    this.#revision();
    const status = this.#busy ? { text: this.#busy, color: "accent" } : this.#error ? { text: this.#error, color: "error" } : this.#notice ? { text: this.#notice, color: "success" } : undefined;
    const screen = { mode: this.#mode, panel: this.#panel, title: "Model Profiles", footer: "", status };
    switch (this.#mode) {
      case "rename":
      case "create-role":
      case "create-profile": {
        const rename = this.#mode === "rename";
        const createRole = this.#mode === "create-role";
        screen.title = rename ? "Rename Profile" : createRole ? "New Custom Role" : "Create Profile";
        screen.label = { text: rename ? `Rename "${this.#nameTarget?.name ?? ""}" to:` : createRole ? "Role name:" : this.#suggestion ? `Name (Enter for "${this.#suggestion}"):` : "Name:", color: "muted" };
        screen.status = this.#nameError ? { text: this.#nameError, color: "error" } : this.#busy ? status : undefined;
        screen.footer = `Enter ${rename || createRole ? "save" : "create"} \xB7 Esc cancel \xB7 Ctrl+C close`;
        break;
      }
      case "confirm-delete":
        screen.title = "Delete Profile";
        screen.label = { text: `Delete "${this.#profileById(this.#deleteId)?.name ?? ""}"? Applied role settings are not reverted.`, color: "muted" };
        screen.footer = "Enter delete \xB7 Esc cancel \xB7 Ctrl+C close";
        break;
      case "confirm-delete-role": {
        const { profileId, role } = this.#roleDeleteTarget;
        screen.title = "Delete Custom Role";
        screen.label = { text: `Delete "${this.#roleLabel(this.#profileById(profileId), role)}" from this profile?`, color: "muted" };
        screen.footer = "Enter delete \xB7 Esc cancel \xB7 Ctrl+C close";
        break;
      }
      case "pick-model": {
        const pick = this.#pick;
        const action = pick.fallbackIndex === null ? "Add Fallback" : pick.fallbackIndex === undefined ? "Pick Model" : "Replace Fallback";
        screen.title = `${action} \xB7 ${this.#roleLabel(this.#profileById(pick.profileId), pick.role)}`;
        screen.label = this.#modelStatus(pick);
        screen.footer = pick.fallbackIndex === undefined ? "\u2191/\u2193 models \xB7 Enter assign \xB7 type to search \xB7 Delete Auto \xB7 Esc back \xB7 Ctrl+C close" : `\u2191/\u2193 models \xB7 Enter ${pick.fallbackIndex === null ? "add" : "replace"} fallback \xB7 type to search \xB7 Esc back \xB7 Ctrl+C close`;
        break;
      }
      case "pick-effort": {
        const pick = this.#pick;
        screen.title = `Pick Reasoning Effort \xB7 ${this.#roleLabel(this.#profileById(pick.profileId), pick.role)}`;
        screen.label = { text: `Model: ${this.#effort.base}`, color: "muted" };
        screen.footer = `\u2191/\u2193 effort \xB7 Enter save \xB7 Esc ${this.#effort.returnMode === "pick-model" ? "models" : "details"} \xB7 Ctrl+C close`;
        break;
      }
      case "search-profiles":
      case "browse": {
        const query = this.#fields.search.text.trim();
        if (this.#profile)
          screen.title += ` \xB7 ${this.#profile.name}`;
        if (query)
          screen.title += ` \xB7 "${query}"`;
        if (this.#mode === "search-profiles")
          screen.footer = "Enter done \xB7 Esc clear \xB7 Ctrl+C close";
        else if (this.#panel === "details") {
          const remove = this.#role && (this.#fallback !== undefined || !isBuiltInRole(this.#role)) ? "x/Del/Backspace remove \xB7 " : "";
          const reorder = this.#fallback !== undefined ? "[ ]/Shift+\u2191\u2193 reorder \xB7 " : "";
          screen.footer = `n new role \xB7 ${remove}Enter pick \xB7 f add fallback \xB7 t effort \xB7 ${reorder}Tab profiles \xB7 Esc close`;
        } else
          screen.footer = this.#profile ? "Enter apply \xB7 n create \xB7 ^n clone \xB7 e rename \xB7 d delete \xB7 / search \xB7 Tab details \xB7 Esc/Ctrl+C close" : "Enter create \xB7 n create \xB7 / search \xB7 Esc close \xB7 Ctrl+C close";
        break;
      }
    }
    return screen;
  }
  #modelStatus(pick) {
    const fallback = pick.fallbackIndex !== undefined;
    if (!pick.original)
      return { text: fallback ? "Choose a model to add to the fallback chain" : "Current assignment: Auto", color: "muted" };
    if (!pick.resolved)
      return { text: `${fallback ? "Saved fallback" : "Saved selector"} is not currently available: ${pick.original}`, color: "warning" };
    return { text: `${fallback ? "Current fallback" : "Current assignment"}: ${pick.original}`, color: "muted" };
  }
  debugState() {
    const pick = this.#pick;
    const effort = this.#effort;
    return {
      mode: this.#mode,
      panel: this.#panel,
      busy: Boolean(this.#busy),
      error: this.#error ?? this.#nameError ?? null,
      notice: this.#notice ?? null,
      searchQuery: this.#fields.search.text,
      profiles: this.#deps.store.profiles.map((profile) => profile.name),
      filteredProfileNames: this.#profiles.map((profile) => profile.name),
      selectedProfile: this.#profile?.name ?? null,
      selectedRole: this.#role ?? null,
      selectedFallback: this.#role && this.#fallback !== undefined ? { role: this.#role, index: this.#fallback } : null,
      roles: this.#roles,
      renameValue: this.#mode === "rename" ? this.#fields.name.text : "",
      renameError: this.#mode === "rename" ? this.#nameError ?? null : null,
      createValue: this.#mode === "create-profile" ? this.#fields.name.text : "",
      createError: this.#mode === "create-profile" ? this.#nameError ?? null : null,
      pickModel: pick && (!effort || effort.returnMode === "pick-model") ? {
        query: this.#fields.modelQuery.text,
        filteredItemCount: pick.visible.length,
        selectedItemLabel: pick.selected ?? null,
        currentSelector: pick.original ?? null,
        resolvedCurrentSelector: pick.resolved ?? null
      } : null,
      pickEffort: effort ? { itemCount: effort.options.length, selectedItemLabel: effort.options.find((option) => option.id === effort.selected)?.label ?? null } : null
    };
  }
}

// src/index.ts
var DEFAULT_PROFILE_SHORTCUT = "ctrl+alt+p";
function profileShortcut(pi) {
  let globalSettings;
  try {
    globalSettings = pi.pi.settings.getGlobalSettings();
  } catch (error) {
    if (error instanceof Error && error.message === "Settings not initialized. Call Settings.init() first.") {
      return DEFAULT_PROFILE_SHORTCUT;
    }
    throw error;
  }
  const extensionConfig = globalSettings.modelProfilesExtension;
  if (typeof extensionConfig !== "object" || extensionConfig === null || Array.isArray(extensionConfig)) {
    return DEFAULT_PROFILE_SHORTCUT;
  }
  const keybindings = extensionConfig.keybindings;
  if (typeof keybindings !== "object" || keybindings === null || Array.isArray(keybindings)) {
    return DEFAULT_PROFILE_SHORTCUT;
  }
  const shortcut = keybindings.openProfiles;
  return typeof shortcut === "string" && shortcut.trim().length > 0 ? shortcut.trim().toLowerCase() : DEFAULT_PROFILE_SHORTCUT;
}
async function openProfiles(pi, ctx) {
  if (ctx.mode !== "tui") {
    ctx.ui.notify("/profiles is available in TUI mode", "warning");
    return;
  }
  let dispose;
  try {
    await ctx.ui.custom((ui, theme, _keybindings, done) => createRoot2((disposeRoot) => {
      const dialog = new LoadingProfilesDialog(ui, theme, {
        done: () => done(undefined),
        onError: (error) => {
          const message = error instanceof Error ? error.message : String(error);
          ctx.ui.notify(`Cannot open model profiles: ${message}`, "error");
        },
        load: async () => {
          const store = new ProfileStore;
          await store.load();
          const settings = pi.pi.settings;
          return new ProfilesDialog(ui, theme, {
            store,
            settings,
            models: createRoleModelCatalog(settings, ctx.modelRegistry),
            pi: {
              setModel: (model) => pi.setModel(model),
              setThinkingLevel: (level) => pi.setThinkingLevel(level)
            },
            done: () => done(undefined)
          });
        }
      });
      dispose = () => {
        disposeRoot();
        dialog.dispose();
      };
      return dialog.view();
    }), { overlay: true, fullscreen: true });
  } finally {
    dispose?.();
  }
}
function src_default(pi) {
  pi.registerCommand("profiles", {
    description: "Manage model role profiles",
    async handler(_args, ctx) {
      await openProfiles(pi, ctx);
    }
  });
  pi.registerShortcut(profileShortcut(pi), {
    description: "Open model profiles",
    handler: (ctx) => openProfiles(pi, ctx)
  });
}
export {
  src_default as default
};
