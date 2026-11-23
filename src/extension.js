// @bun
// src/loading-profiles-dialog.ts
import {
  matchesKey,
  padding,
  truncateToWidth,
  visibleWidth
} from "@oh-my-pi/pi-tui";
var DEFAULT_LOADING_DELAY_MS = 600;
var SPINNER_INTERVAL_MS = 120;
var PANEL_WIDTH = 52;
function fit(text, width) {
  if (width <= 0)
    return "";
  const clipped = truncateToWidth(text, width);
  return clipped + padding(Math.max(0, width - visibleWidth(clipped)));
}

class LoadingProfilesDialog {
  debugId = "loading-profiles-dialog";
  #tui;
  #theme;
  #deps;
  #spinnerFrames;
  #started = false;
  #loadImmediate;
  #cancelLoadingDelay;
  #spinnerTimer;
  #spinnerIndex = 0;
  #showLoading = false;
  #dialog;
  #disposed = false;
  constructor(tui, theme, deps) {
    this.#tui = tui;
    this.#theme = theme;
    this.#deps = deps;
    this.#spinnerFrames = theme.getSpinnerFrames("activity");
  }
  handleInput(data) {
    if (this.#disposed)
      return;
    if (this.#dialog) {
      this.#dialog.handleInput?.(data);
      return;
    }
    if (data === "\x1B" || matchesKey(data, "escape") || matchesKey(data, "esc") || matchesKey(data, "ctrl+c")) {
      this.#disposed = true;
      this.#clearTimers();
      this.#deps.done();
    }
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
    if (this.#dialog)
      return this.#dialog.render(width);
    if (!this.#showLoading)
      return [];
    const panelWidth = Math.max(12, Math.min(PANEL_WIDTH, width));
    const innerWidth = Math.max(0, panelWidth - 4);
    const box = this.#theme.boxRound;
    const spinner = this.#spinnerFrames[this.#spinnerIndex % Math.max(1, this.#spinnerFrames.length)] ?? "\xB7";
    const title = truncateToWidth(" Model Profiles ", Math.max(0, panelWidth - 4));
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
    const left = padding(Math.max(0, Math.floor((width - panelWidth) / 2)));
    const visibleLines = lines.slice(0, this.#tui.terminal.rows);
    const top = Math.max(0, Math.floor((this.#tui.terminal.rows - visibleLines.length) / 2));
    const bottom = Math.max(0, this.#tui.terminal.rows - top - visibleLines.length);
    return [
      ...Array.from({ length: top }, () => ""),
      ...visibleLines.map((line) => left + line),
      ...Array.from({ length: bottom }, () => "")
    ];
  }
  invalidate() {
    this.#dialog?.invalidate?.();
  }
  dispose() {
    if (this.#disposed)
      return;
    this.#disposed = true;
    this.#clearTimers();
    this.#dialog?.dispose?.();
    this.#dialog = undefined;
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
    if (this.#disposed || this.#dialog)
      return;
    this.#showLoading = true;
    this.#spinnerTimer = setInterval(() => {
      this.#spinnerIndex++;
      this.#tui.requestRender();
    }, SPINNER_INTERVAL_MS);
    this.#tui.requestRender();
  }
  #finishLoading(dialog) {
    if (this.#disposed) {
      dialog.dispose?.();
      return;
    }
    this.#clearTimers();
    this.#dialog = dialog;
    this.#tui.requestRender();
  }
  #failLoading(error) {
    if (this.#disposed)
      return;
    this.#disposed = true;
    this.#clearTimers();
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

// src/apply-profile.ts
import { cfgModelRoleStorage } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { lookup } from "@oh-my-pi/pi-coding-agent/config/registry";

// node_modules/@oh-my-pi/pi-tui/src/overlays/model-selector.ts
import { ThinkingLevel as ThinkingLevel2 } from "@oh-my-pi/pi-agent-core";

// node_modules/@oh-my-pi/pi-tui/src/thinking.ts
import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import { Effort, THINKING_EFFORTS } from "@oh-my-pi/pi-catalog/effort";
import { clampThinkingLevelForModel, getSupportedEfforts } from "@oh-my-pi/pi-catalog/model-thinking";
import { modelsAreEqual } from "@oh-my-pi/pi-catalog/models";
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
function getOwnSelector(selectors, value) {
  if (value === undefined || value === null)
    return;
  if (Object.hasOwn(selectors, value))
    return selectors[value];
  if (value.length < 2)
    return;
  const matches = Object.keys(selectors).filter((selector) => selector.startsWith(value));
  return matches.length === 1 ? selectors[matches[0]] : undefined;
}
function parseThinkingLevel(value) {
  return getOwnSelector(THINKING_LEVEL_BY_SELECTOR, value);
}
function getThinkingLevelMetadata(level) {
  return THINKING_LEVEL_METADATA[level];
}
var AUTO_THINKING = "auto";

// node_modules/@oh-my-pi/pi-tui/src/overlays/model-selector.ts
function parseThinkingSuffix(value, options) {
  const level = parseThinkingLevel(value);
  if (level === ThinkingLevel2.Max)
    return options?.allowMaxSuffix === true ? level : undefined;
  if (level !== undefined)
    return level;
  if (options?.allowAutoAlias === true && value === AUTO_THINKING)
    return AUTO_THINKING;
  return;
}
function splitThinkingSuffix(pattern, minColonIndex = -1, options) {
  const colonIdx = pattern.lastIndexOf(":");
  if (colonIdx <= minColonIndex)
    return { base: pattern };
  const level = parseThinkingSuffix(pattern.slice(colonIdx + 1), options);
  return level ? { base: pattern.slice(0, colonIdx), level } : { base: pattern };
}
function parseModelString(modelStr, options) {
  const slashIdx = modelStr.indexOf("/");
  if (slashIdx <= 0)
    return;
  const id = modelStr.slice(slashIdx + 1);
  const provider = modelStr.slice(0, slashIdx);
  const strict = splitThinkingSuffix(id);
  if (strict.level)
    return { provider, id: strict.base, thinkingLevel: strict.level };
  const maxAlias = splitThinkingSuffix(id, -1, options);
  if (maxAlias.level) {
    return options?.isLiteralModelId?.(provider, id) === true ? { provider, id } : { provider, id: maxAlias.base, thinkingLevel: maxAlias.level };
  }
  return { provider, id };
}
var UPSTREAM_ROUTING_SLUG = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i;
function splitUpstreamRouting(pattern) {
  const at = pattern.lastIndexOf("@");
  if (at <= 0)
    return;
  const rest = pattern.slice(at + 1);
  const colon = rest.indexOf(":");
  const upstream = colon === -1 ? rest : rest.slice(0, colon);
  if (!UPSTREAM_ROUTING_SLUG.test(upstream))
    return;
  const trailing = colon === -1 ? "" : rest.slice(colon);
  return { base: pattern.slice(0, at) + trailing, upstream };
}

// src/roles.ts
import { getKnownRoleIds, getRoleInfo } from "@oh-my-pi/pi-coding-agent/config/model-roles";
function orderedRoleIds(settings, profileModels, profileFallbackChains) {
  const ids = getKnownRoleIds(settings);
  const seen = new Set(ids);
  for (const role of [...Object.keys(profileModels), ...Object.keys(profileFallbackChains ?? {})]) {
    if (!seen.has(role)) {
      seen.add(role);
      ids.push(role);
    }
  }
  return ids;
}
function roleDisplayName(role, settings) {
  return getRoleInfo(role, settings).name;
}
function roleTag(role, settings) {
  return getRoleInfo(role, settings).tag;
}
function snapshotModelRoles(settings) {
  const entries = Object.entries(settings.getModelRoles()).filter((entry) => entry[1] !== undefined);
  return Object.fromEntries(entries);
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
async function applyProfile(profile, settings, models, session) {
  const storage = cfgModelRoleStorage.get(settings);
  const unavailable = new Set;
  for (const [role, selector] of Object.entries(profile.models)) {
    if (selector.length > 0 && !models.resolve(role, selector))
      unavailable.add(role);
  }
  if (profile.fallbackChains !== undefined) {
    for (const [role, chain] of Object.entries(profile.fallbackChains)) {
      if (role.includes("/"))
        continue;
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
  for (const role of orderedRoleIds(settings, profile.models))
    roles.add(role);
  const fallbackUpdate = profile.fallbackChains === undefined ? undefined : prepareRoleFallbackChains(settings, profile.fallbackChains);
  if (fallbackUpdate)
    fallbackUpdate.setting.set(settings, fallbackUpdate.merged);
  if (storage === "global") {
    for (const role of roles) {
      settings.setModelRole(role, Object.hasOwn(profile.models, role) ? profile.models[role] : undefined);
    }
  } else {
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
  let defaultModel;
  let warning;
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
          isLiteralModelId: (provider, id) => provider === model.provider && id === model.id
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
function isProfileActive(profile, target, targetFallbackChains) {
  const profileKeys = Object.keys(profile.models);
  const targetKeys = Object.keys(target);
  if (profileKeys.length !== targetKeys.length)
    return false;
  for (const key of profileKeys) {
    if (!Object.hasOwn(target, key) || profile.models[key] !== target[key])
      return false;
  }
  if (profile.fallbackChains !== undefined && !fallbackChainsEqual(profile.fallbackChains, targetFallbackChains)) {
    return false;
  }
  return true;
}

// src/model-catalog.ts
function createRoleModelCatalog(settings, registry) {
  const source = createModelBrowserSource(settings);
  return {
    list: (role) => roleCandidatePool(role, settings, registry),
    resolve: (role, selector) => source.resolveRoleValue(selector, roleCandidatePool(role, settings, registry)).model,
    previewAuto: (roles, assignments) => {
      const project = source.modelRoleStorage === "project";
      const other = snapshotLayerModelRoles(settings, project ? "global" : "project");
      const roleLookup = {
        getModelRole(role) {
          const assigned = Object.hasOwn(assignments, role) ? assignments[role] : undefined;
          const inherited = Object.hasOwn(other, role) ? other[role] : undefined;
          return project ? assigned ?? inherited : inherited ?? assigned;
        }
      };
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
    assertKnownKeys(item, ["id", "name", "models", "fallbackChains", "lastUsedAt"], where, filePath);
    const { id, name, models, fallbackChains, lastUsedAt } = item;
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
    profiles.push({
      id,
      name: normalizedName,
      models: modelMap,
      ...normalizedFallbackChains === undefined ? {} : { fallbackChains: normalizedFallbackChains },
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
  async create(snapshot, name, fallbackChains) {
    this.#assertLoaded();
    const next = this.#clone();
    const trimmed = name?.trim();
    if (trimmed === "")
      throw schemaError("Profile name must not be empty", this.filePath);
    const finalName = trimmed ?? nextFreeName(next.profiles);
    if (next.profiles.some((candidate) => candidate.name.toLowerCase() === finalName.toLowerCase())) {
      throw schemaError(`A profile named "${finalName}" already exists`, this.filePath);
    }
    const profile = {
      id: crypto.randomUUID(),
      name: finalName,
      models: { ...snapshot },
      ...fallbackChains === undefined ? {} : { fallbackChains: validateFallbackChains(fallbackChains, "new profile", this.filePath) }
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
  async setModel(id, role, selector) {
    this.#assertLoaded();
    if (role.length === 0)
      throw schemaError("Role must not be empty", this.filePath);
    const next = this.#clone();
    const profile = next.profiles.find((candidate) => candidate.id === id);
    if (!profile)
      throw new ProfileStoreError("io", `Profile not found: ${id}`, this.filePath);
    if (selector === undefined) {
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
import {
  extractPrintableText,
  Input,
  matchesKey as matchesKey2,
  padding as padding2,
  SelectList,
  truncateToWidth as truncateToWidth2,
  visibleWidth as visibleWidth2
} from "@oh-my-pi/pi-tui";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import {
  buildBrowserItems,
  ModelBrowser,
  setThemeInstance,
  sortModelItems
} from "@oh-my-pi/pi-coding-agent";
import { cfgModelRoleStorage as cfgModelRoleStorage2 } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { createModelBrowserSource as createModelBrowserSource2 } from "@oh-my-pi/pi-coding-agent/modes/model-browser-source";
var WIDE_MIN_COLUMNS = 72;
var DEFAULT_EFFORT_VALUE = "__default_effort__";
var OFF_EFFORT_VALUE = "__off_effort__";
var CREATE_VALUE = "__create__";
function isWildcardSelector(selector) {
  return selector.includes("*") || selector.includes("?");
}
function cleanEffortDescription(description) {
  return description.replace(/\s*\([^)]*\btokens?\b[^)]*\)/i, "").trim();
}
function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
function isEnter(data) {
  return data === `
` || data === "\r" || matchesKey2(data, "enter");
}
function isEscape(data) {
  return matchesKey2(data, "escape") || data === "\x1B";
}
function fit2(text, width) {
  if (width <= 0)
    return "";
  const w = visibleWidth2(text);
  if (w === width)
    return text;
  if (w < width)
    return text + padding2(width - w);
  const cut = truncateToWidth2(text, width);
  const cw = visibleWidth2(cut);
  return cw < width ? cut + padding2(width - cw) : cut;
}
function paint(theme, s, color) {
  return theme.fg(color ?? "border", s);
}
function topBorder(theme, width, title) {
  const box = theme.boxRound;
  const inner = Math.max(0, width - 2);
  if (!title)
    return paint(theme, box.topLeft + box.horizontal.repeat(inner) + box.topRight);
  const shown = truncateToWidth2(` ${title} `, Math.max(0, inner - 2));
  const fillWidth = Math.max(0, inner - 1 - visibleWidth2(shown));
  return paint(theme, box.topLeft + box.horizontal) + theme.bold(theme.fg("accent", shown)) + paint(theme, box.horizontal.repeat(fillWidth) + box.topRight);
}
function divider(theme, width) {
  const box = theme.boxRound;
  return paint(theme, box.teeRight + box.horizontal.repeat(Math.max(0, width - 2)) + box.teeLeft);
}
function bottomBorder(theme, width) {
  const box = theme.boxRound;
  return paint(theme, box.bottomLeft + box.horizontal.repeat(Math.max(0, width - 2)) + box.bottomRight);
}
function row(theme, content, width) {
  const box = theme.boxRound;
  return `${paint(theme, box.vertical)} ${fit2(content, Math.max(0, width - 4))} ${paint(theme, box.vertical)}`;
}
function splitBodyWidth(width, sidebarWidth) {
  return Math.max(0, width - sidebarWidth - 7);
}
function topBorderSplit(theme, width, title, sidebarWidth) {
  const box = theme.boxRound;
  const dividerCol = sidebarWidth + 3;
  const leftLen = Math.max(0, dividerCol - 1);
  const rightLen = Math.max(0, width - 2 - dividerCol);
  let left;
  if (!title) {
    left = paint(theme, box.topLeft + box.horizontal.repeat(leftLen));
  } else {
    const shown = truncateToWidth2(` ${title} `, Math.max(0, leftLen - 1));
    const fillWidth = Math.max(0, leftLen - 1 - visibleWidth2(shown));
    left = paint(theme, box.topLeft + box.horizontal) + theme.bold(theme.fg("accent", shown)) + paint(theme, box.horizontal.repeat(fillWidth));
  }
  return left + paint(theme, box.teeDown + box.horizontal.repeat(rightLen) + box.topRight);
}
function dividerSplit(theme, width, sidebarWidth) {
  const box = theme.boxRound;
  const dividerCol = sidebarWidth + 3;
  const leftLen = Math.max(0, dividerCol - 1);
  const rightLen = Math.max(0, width - 2 - dividerCol);
  return paint(theme, box.teeRight + box.horizontal.repeat(leftLen) + box.teeUp + box.horizontal.repeat(rightLen) + box.teeLeft);
}
function splitRow(theme, sidebar, body, width, sidebarWidth) {
  const box = theme.boxRound;
  const bodyWidth = splitBodyWidth(width, sidebarWidth);
  const bar = paint(theme, box.vertical);
  return `${bar} ${fit2(sidebar, sidebarWidth)} ${bar} ${fit2(body, bodyWidth)} ${bar}`;
}
function makeSelectListTheme(theme, focused) {
  const preset = theme.getSymbolPreset();
  const symbols = {
    cursor: focused ? theme.nav.cursor : " ",
    inputCursor: preset === "ascii" ? "|" : "\u258F",
    boxRound: theme.boxRound,
    boxSharp: theme.boxSharp,
    table: theme.boxSharp,
    quoteBorder: theme.md.quoteBorder,
    hrChar: theme.md.hrChar,
    colorSwatch: theme.md.colorSwatch,
    spinnerFrames: theme.getSpinnerFrames("activity")
  };
  return {
    selectedPrefix: (text) => theme.fg("accent", text),
    selectedText: (text) => theme.fg("accent", text),
    description: (text) => theme.fg("muted", text),
    scrollInfo: (text) => theme.fg("muted", text),
    noMatch: (text) => theme.fg("muted", text),
    symbols,
    icon: (text) => theme.fg("muted", text),
    hovered: (text) => theme.bg("selectedBg", text)
  };
}

class ProfilesDialog {
  debugId = "profiles-dialog";
  #deps;
  #tui;
  #theme;
  #focusedSelectListTheme;
  #unfocusedSelectListTheme;
  #mode = "browse";
  #panel = "profiles";
  #searchQuery = "";
  #sidebarIndex = 0;
  #profileOrder = [];
  #selectedRole;
  #selectedFallback;
  #busy = false;
  #busyLabel = "";
  #error;
  #notice;
  #pending = null;
  #detailList;
  #detailRows = [];
  #renameInput = new Input;
  #renameError;
  #renameProfileId;
  #createInput = new Input;
  #createError;
  #createSuggestedName;
  #createSourceProfile;
  #deleteProfileId;
  #pickProfileId;
  #pickRole;
  #pickModelBrowser;
  #pickEffortList;
  #pickOriginalSelector;
  #pickResolvedSelector;
  #pickPendingModelSelector;
  #pickFallbackIndex;
  #effortPickerKind;
  #effortReturnMode = "pick-model";
  #disposed = false;
  #terminalTooSmall = false;
  constructor(tui, theme, deps) {
    this.#tui = tui;
    this.#theme = theme;
    setThemeInstance(theme);
    this.#focusedSelectListTheme = makeSelectListTheme(theme, true);
    this.#unfocusedSelectListTheme = makeSelectListTheme(theme, false);
    this.#deps = deps;
    this.#profileOrder = this.#sortProfiles(this.#deps.store.profiles).map((profile) => profile.id);
    this.#renameInput.prompt = "";
    this.#renameInput.onSubmit = (value) => void this.#commitRename(value);
    this.#renameInput.onEscape = () => this.#cancelRename();
    this.#createInput.prompt = "";
    this.#createInput.onSubmit = (value) => void this.#commitCreate(value);
    this.#createInput.onEscape = () => this.#cancelCreate();
    this.#detailList = this.#emptyList();
    const targetPrimary = snapshotLayerModelRoles(this.#deps.settings, this.#storage());
    const targetFallback = snapshotRoleFallbackChains(this.#deps.settings);
    const activeIndex = this.#orderedProfiles.findIndex((profile) => isProfileActive(profile, targetPrimary, targetFallback));
    if (activeIndex >= 0)
      this.#sidebarIndex = activeIndex;
    this.#normalizeSidebar();
  }
  handleInput(data) {
    this.processInput(data);
  }
  async processInput(data) {
    if (this.#disposed)
      return;
    if (matchesKey2(data, "ctrl+c")) {
      this.#deps.done();
      return;
    }
    if (this.#terminalTooSmall) {
      if (isEscape(data))
        this.#deps.done();
      return;
    }
    if (this.#busy) {
      await this.#pending;
      return;
    }
    switch (this.#mode) {
      case "browse":
        await this.#handleBrowseInput(data);
        break;
      case "search-profiles":
        this.#handleSearchInput(data);
        break;
      case "rename":
        this.#renameInput.handleInput(data);
        break;
      case "create-profile":
        this.#createInput.handleInput(data);
        break;
      case "confirm-delete":
        await this.#handleDeleteInput(data);
        break;
      case "pick-model":
        this.#handlePickModelInput(data);
        break;
      case "pick-effort":
        this.#pickEffortList?.handleInput(data);
        break;
    }
    await this.#pending;
  }
  dispose() {
    this.#disposed = true;
    this.#pickModelBrowser = undefined;
    this.#pickEffortList = undefined;
  }
  debugState() {
    const profile = this.#currentProfile;
    return {
      mode: this.#mode,
      panel: this.#panel,
      busy: this.#busy,
      error: this.#error ?? null,
      notice: this.#notice ?? null,
      searchQuery: this.#searchQuery,
      profiles: this.#deps.store.profiles.map((p) => p.name),
      filteredProfileNames: this.#filteredProfiles.map((p) => p.name),
      selectedProfile: profile?.name ?? null,
      selectedRole: this.#selectedRole ?? null,
      selectedFallback: this.#selectedFallback ?? null,
      roles: this.#currentRoles,
      renameValue: this.#renameInput.getValue(),
      renameError: this.#renameError ?? null,
      createValue: this.#createInput.getValue(),
      createError: this.#createError ?? null,
      pickModel: this.#pickModelBrowser ? {
        query: this.#pickModelBrowser.query,
        filteredItemCount: this.#pickModelBrowser.visibleCount,
        selectedItemLabel: this.#pickModelBrowser.getSelected()?.selector ?? null,
        currentSelector: this.#pickOriginalSelector ?? null,
        resolvedCurrentSelector: this.#pickResolvedSelector ?? null
      } : null,
      pickEffort: this.#pickEffortList?.debugState() ?? null
    };
  }
  render(width) {
    const height = this.#tui.terminal.rows;
    if (height <= 0) {
      this.#terminalTooSmall = true;
      return [];
    }
    let lines;
    switch (this.#mode) {
      case "pick-model":
        lines = this.#renderPickModel(width);
        break;
      case "pick-effort":
        lines = this.#renderPickEffort(width);
        break;
      case "rename":
        lines = this.#renderRename(width);
        break;
      case "create-profile":
        lines = this.#renderCreateProfile(width);
        break;
      case "confirm-delete":
        lines = this.#renderConfirmDelete(width);
        break;
      default:
        lines = this.#renderBrowse(width);
        break;
    }
    if (lines.length > height) {
      this.#terminalTooSmall = true;
      return [this.#theme.fg("warning", truncateToWidth2("Terminal too small \u2014 resize or Esc to close", Math.max(0, width)))];
    }
    this.#terminalTooSmall = false;
    return lines;
  }
  #bodyRows() {
    const chrome = 4 + (this.#statusText() ? 1 : 0);
    return Math.max(1, this.#tui.terminal.rows - chrome);
  }
  #sidebarWidth(width) {
    return Math.max(16, Math.floor(width / 3));
  }
  #title(profile) {
    const parts = ["Model Profiles"];
    if (profile)
      parts.push(profile.name);
    const query = this.#searchQuery.trim();
    if (query)
      parts.push(`"${query}"`);
    return parts.join(" \xB7 ");
  }
  #renderBrowse(width) {
    const bodyRows = this.#bodyRows();
    const wide = width >= WIDE_MIN_COLUMNS;
    const orderedProfiles = this.#orderedProfiles;
    const query = this.#searchQuery.trim().toLowerCase();
    const profiles = query ? orderedProfiles.filter((profile2) => profile2.name.toLowerCase().includes(query)) : orderedProfiles;
    const profile = profiles[this.#sidebarIndex];
    const roles = profile ? orderedRoleIds(this.#deps.settings, profile.models, profile.fallbackChains) : [];
    const targetPrimary = snapshotLayerModelRoles(this.#deps.settings, this.#storage());
    const targetFallback = snapshotRoleFallbackChains(this.#deps.settings);
    const out = [];
    if (wide) {
      const sidebarWidth = this.#sidebarWidth(width);
      const sidebar = this.#renderSidebarWindow(sidebarWidth, bodyRows, profiles, targetPrimary, targetFallback);
      const detail = this.#renderDetailWindow(splitBodyWidth(width, sidebarWidth), bodyRows, profile, roles);
      out.push(topBorderSplit(this.#theme, width, this.#title(profile), sidebarWidth));
      for (let i = 0;i < bodyRows; i++) {
        out.push(splitRow(this.#theme, sidebar[i] ?? "", detail[i] ?? "", width, sidebarWidth));
      }
      out.push(dividerSplit(this.#theme, width, sidebarWidth));
    } else {
      const inner = Math.max(1, width - 4);
      const lines = this.#panel === "profiles" ? this.#renderSidebarWindow(inner, bodyRows, profiles, targetPrimary, targetFallback) : this.#renderDetailWindow(inner, bodyRows, profile, roles);
      out.push(topBorder(this.#theme, width, this.#title(profile)));
      for (let i = 0;i < bodyRows; i++)
        out.push(row(this.#theme, lines[i] ?? "", width));
      out.push(divider(this.#theme, width));
    }
    const status = this.#statusText();
    if (status)
      out.push(row(this.#theme, this.#theme.fg(status.color, status.text), width));
    out.push(row(this.#theme, this.#theme.fg("dim", this.#footerText(Boolean(profile))), width));
    out.push(bottomBorder(this.#theme, width));
    return out;
  }
  #sidebarVisualRows(profileCount) {
    return profileCount + (profileCount > 0 ? 1 : 0) + 1;
  }
  #sidebarSelectedVisualIndex(profileCount) {
    return this.#sidebarIndex < profileCount ? this.#sidebarIndex : profileCount + (profileCount > 0 ? 1 : 0);
  }
  #renderSidebarWindow(inner, rows, profiles, targetPrimary, targetFallback) {
    const profileCount = profiles.length;
    const totalRows = this.#sidebarVisualRows(profileCount);
    const selectedRow = this.#sidebarSelectedVisualIndex(profileCount);
    const maxStart = Math.max(0, totalRows - rows);
    const start = Math.max(0, Math.min(maxStart, selectedRow - Math.floor(rows / 2)));
    const end = Math.min(totalRows, start + rows);
    const focused = this.#panel === "profiles";
    const out = [];
    for (let visualRow = start;visualRow < end; visualRow++) {
      if (visualRow < profileCount) {
        const profile = profiles[visualRow];
        if (profile) {
          out.push(this.#renderSidebarProfileRow(profile, inner, visualRow === this.#sidebarIndex, focused, targetPrimary, targetFallback));
        }
        continue;
      }
      if (profileCount > 0 && visualRow === profileCount) {
        out.push(this.#renderSidebarSeparator(inner));
        continue;
      }
      out.push(this.#renderSidebarCreateRow(inner, this.#sidebarIndex === profileCount, focused));
    }
    return this.#padLines(out, rows);
  }
  #renderSidebarProfileRow(profile, width, selected, focused, targetPrimary, targetFallback) {
    const cursorGlyph = this.#theme.nav.cursor || ">";
    const activeGlyph = this.#theme.status.success || "\u2713";
    const cursorWidth = Math.max(1, visibleWidth2(cursorGlyph));
    const activeWidth = Math.max(1, visibleWidth2(activeGlyph));
    const focusedSelection = selected && focused;
    const active = isProfileActive(profile, targetPrimary, targetFallback);
    const badge = "ACTIVE";
    const showBadge = active && width >= cursorWidth + activeWidth + visibleWidth2(badge) + 6;
    const prefixWidth = cursorWidth + activeWidth + 2;
    const nameWidth = Math.max(1, width - prefixWidth - (showBadge ? visibleWidth2(badge) + 2 : 0));
    const cursor = fit2(focusedSelection ? cursorGlyph : "", cursorWidth);
    const marker = fit2(active ? activeGlyph : "", activeWidth);
    const name = fit2(profile.name, nameWidth);
    const styledName = active ? this.#theme.bold(selected ? this.#theme.fg("accent", name) : name) : selected ? this.#theme.fg("accent", name) : name;
    const styledBadge = showBadge ? this.#theme.fg("success", this.#theme.bold(badge)) : "";
    const line = fit2(`${this.#theme.fg("accent", cursor)} ${this.#theme.fg("success", marker)} ${styledName}${showBadge ? `  ${styledBadge}` : ""}`, width);
    return focusedSelection ? this.#theme.bg("selectedBg", line) : line;
  }
  #renderSidebarSeparator(width) {
    return fit2(this.#theme.fg("borderMuted", this.#theme.boxSharp.horizontal.repeat(Math.max(0, width))), width);
  }
  #renderSidebarCreateRow(width, selected, focused) {
    const cursorGlyph = this.#theme.nav.cursor || ">";
    const cursorWidth = Math.max(1, visibleWidth2(cursorGlyph));
    const icon = this.#theme.symbol("cmd.plus") || "+";
    const focusedSelection = selected && focused;
    const cursor = fit2(focusedSelection ? cursorGlyph : "", cursorWidth);
    const labelWidth = Math.max(1, width - cursorWidth - 1);
    const label = fit2(`[ ${icon} New profile ]`, labelWidth);
    const line = fit2(`${this.#theme.fg("accent", cursor)} ${this.#theme.fg("accent", label)}`, width);
    return focusedSelection ? this.#theme.bg("selectedBg", line) : line;
  }
  #renderDetailWindow(inner, rows, profile, roles) {
    if (!profile) {
      return this.#hintWindow("Create or select a profile to snapshot the current model roles", rows);
    }
    if (roles.length === 0) {
      return this.#hintWindow("No roles configured", rows);
    }
    this.#detailList.setMaxVisible(rows);
    return this.#padLines(this.#detailList.render(inner), rows);
  }
  #hintWindow(text, rows) {
    const lines = [this.#theme.fg("muted", text)];
    for (let i = 1;i < rows; i++)
      lines.push("");
    return lines;
  }
  #padLines(lines, rows) {
    const out = [];
    for (let i = 0;i < rows; i++)
      out.push(lines[i] ?? "");
    return out;
  }
  #statusText() {
    if (this.#busy)
      return { text: this.#busyLabel, color: "accent" };
    if (this.#error)
      return { text: this.#error, color: "error" };
    if (this.#notice)
      return { text: this.#notice, color: "success" };
    return null;
  }
  #footerText(hasProfile) {
    switch (this.#mode) {
      case "search-profiles":
        return "Enter done \xB7 Esc clear \xB7 Ctrl+C close";
      case "rename":
        return "Enter save \xB7 Esc cancel \xB7 Ctrl+C close";
      case "create-profile":
        return "Enter create \xB7 Esc cancel \xB7 Ctrl+C close";
      case "confirm-delete":
        return "Enter delete \xB7 Esc cancel \xB7 Ctrl+C close";
      case "pick-model":
        return this.#pickFallbackIndex === undefined ? "\u2191/\u2193 models \xB7 Enter assign \xB7 type to search \xB7 Delete Auto \xB7 Esc back \xB7 Ctrl+C close" : `\u2191/\u2193 models \xB7 Enter ${this.#pickFallbackIndex === null ? "add" : "replace"} fallback \xB7 type to search \xB7 Esc back \xB7 Ctrl+C close`;
      case "pick-effort":
        return `\u2191/\u2193 effort \xB7 Enter save \xB7 Esc ${this.#effortReturnMode === "pick-model" ? "models" : "details"} \xB7 Ctrl+C close`;
      case "browse":
        if (this.#panel === "details") {
          return "Enter pick/replace \xB7 f add fallback \xB7 t effort \xB7 x/Del/Backspace remove \xB7 [ ]/Shift+\u2191\u2193 reorder \xB7 Tab profiles \xB7 Esc close";
        }
        if (!hasProfile)
          return "Enter create \xB7 / search \xB7 Esc close \xB7 Ctrl+C close";
        return "Enter apply \xB7 n create \xB7 ^n clone \xB7 e rename \xB7 d delete \xB7 / search \xB7 Tab details \xB7 Esc/Ctrl+C close";
    }
  }
  #renderRename(width) {
    const profile = this.#profileById(this.#renameProfileId);
    const inner = Math.max(1, width - 4);
    const out = [];
    out.push(topBorder(this.#theme, width, "Rename Profile"));
    out.push(row(this.#theme, this.#theme.fg("muted", `Rename "${profile?.name ?? ""}" to:`), width));
    for (const line of this.#renameInput.render(inner))
      out.push(row(this.#theme, line, width));
    if (this.#renameError)
      out.push(row(this.#theme, this.#theme.fg("error", this.#renameError), width));
    out.push(divider(this.#theme, width));
    out.push(row(this.#theme, this.#theme.fg("dim", this.#footerText(false)), width));
    out.push(bottomBorder(this.#theme, width));
    return out;
  }
  #renderCreateProfile(width) {
    const inner = Math.max(1, width - 4);
    const out = [];
    out.push(topBorder(this.#theme, width, "Create Profile"));
    const label = this.#createSuggestedName ? `Name (Enter for "${this.#createSuggestedName}"):` : "Name:";
    out.push(row(this.#theme, this.#theme.fg("muted", label), width));
    for (const line of this.#createInput.render(inner))
      out.push(row(this.#theme, line, width));
    if (this.#createError)
      out.push(row(this.#theme, this.#theme.fg("error", this.#createError), width));
    out.push(divider(this.#theme, width));
    out.push(row(this.#theme, this.#theme.fg("dim", this.#footerText(false)), width));
    out.push(bottomBorder(this.#theme, width));
    return out;
  }
  #renderConfirmDelete(width) {
    const profile = this.#profileById(this.#deleteProfileId);
    const out = [];
    out.push(topBorder(this.#theme, width, "Delete Profile"));
    out.push(row(this.#theme, this.#theme.fg("muted", `Delete "${profile?.name ?? ""}"? Applied role settings are not reverted.`), width));
    const status = this.#statusText();
    if (status)
      out.push(row(this.#theme, this.#theme.fg(status.color, status.text), width));
    out.push(divider(this.#theme, width));
    out.push(row(this.#theme, this.#theme.fg("dim", this.#footerText(false)), width));
    out.push(bottomBorder(this.#theme, width));
    return out;
  }
  #renderPickModel(width) {
    const role = this.#pickRole ?? "";
    const inner = Math.max(1, width - 4);
    const out = [];
    const action = this.#pickFallbackIndex === null ? "Add Fallback" : this.#pickFallbackIndex === undefined ? "Pick Model" : "Replace Fallback";
    out.push(topBorder(this.#theme, width, `${action} \xB7 ${roleDisplayName(role, this.#deps.settings)}`));
    const status = this.#pickModelStatus();
    out.push(row(this.#theme, this.#theme.fg(status.color, ` ${status.text}`), width));
    const browser = this.#pickModelBrowser;
    if (browser) {
      browser.setMaxVisible(Math.max(1, this.#tui.terminal.rows - 9));
      for (const line of browser.render(inner))
        out.push(row(this.#theme, line, width));
    }
    out.push(row(this.#theme, this.#theme.fg("dim", this.#footerText(false)), width));
    out.push(bottomBorder(this.#theme, width));
    return out;
  }
  #renderPickEffort(width) {
    const role = this.#pickRole ?? "";
    const inner = Math.max(1, width - 4);
    const out = [];
    out.push(topBorder(this.#theme, width, `Pick Reasoning Effort \xB7 ${roleDisplayName(role, this.#deps.settings)}`));
    out.push(row(this.#theme, this.#theme.fg("muted", `Model: ${this.#pickPendingModelSelector ?? ""}`), width));
    const status = this.#statusText();
    const chromeRows = 5 + (status ? 1 : 0);
    const list = this.#pickEffortList;
    if (list) {
      list.setMaxVisible(Math.min(8, Math.max(1, this.#tui.terminal.rows - chromeRows)));
      for (const line of list.render(inner))
        out.push(row(this.#theme, line, width));
    }
    if (status)
      out.push(row(this.#theme, this.#theme.fg(status.color, status.text), width));
    out.push(divider(this.#theme, width));
    out.push(row(this.#theme, this.#theme.fg("dim", this.#footerText(false)), width));
    out.push(bottomBorder(this.#theme, width));
    return out;
  }
  #pickModelStatus() {
    if (this.#busy)
      return { text: this.#busyLabel, color: "accent" };
    if (this.#error)
      return { text: this.#error, color: "error" };
    const fallback = this.#pickFallbackIndex !== undefined;
    if (!this.#pickOriginalSelector) {
      return {
        text: fallback ? "Choose a model to add to the fallback chain" : "Current assignment: Auto",
        color: "muted"
      };
    }
    if (!this.#pickResolvedSelector) {
      return {
        text: `${fallback ? "Saved fallback" : "Saved selector"} is not currently available: ${this.#pickOriginalSelector}`,
        color: "warning"
      };
    }
    return {
      text: `${fallback ? "Current fallback" : "Current assignment"}: ${this.#pickOriginalSelector}`,
      color: "muted"
    };
  }
  #handleSidebarNavigation(data) {
    const items = this.#sidebarItems;
    if (items.length === 0)
      return false;
    let nextIndex;
    if (matchesKey2(data, "up")) {
      nextIndex = this.#sidebarIndex === 0 ? items.length - 1 : this.#sidebarIndex - 1;
    } else if (matchesKey2(data, "down")) {
      nextIndex = this.#sidebarIndex === items.length - 1 ? 0 : this.#sidebarIndex + 1;
    } else if (matchesKey2(data, "pageUp")) {
      nextIndex = Math.max(0, this.#sidebarIndex - this.#bodyRows());
    } else if (matchesKey2(data, "pageDown")) {
      nextIndex = Math.min(items.length - 1, this.#sidebarIndex + this.#bodyRows());
    }
    if (nextIndex === undefined)
      return false;
    if (nextIndex !== this.#sidebarIndex) {
      this.#sidebarIndex = nextIndex;
      this.#selectedFallback = undefined;
      this.#selectRoleForProfile();
      this.#rebuildDetailList();
      this.#tui.requestRender();
    }
    return true;
  }
  #selectedSidebarValue() {
    const item = this.#sidebarItems[this.#sidebarIndex];
    return item?.kind === "profile" ? item.profile.id : CREATE_VALUE;
  }
  async#handleBrowseInput(data) {
    if (isEscape(data)) {
      this.#deps.done();
      return;
    }
    if (matchesKey2(data, "tab") || matchesKey2(data, "shift+tab")) {
      if (this.#panel === "profiles" && !this.#currentProfile)
        return;
      this.#panel = this.#panel === "profiles" ? "details" : "profiles";
      this.#rebuildLists();
      this.#tui.requestRender();
      return;
    }
    if (matchesKey2(data, "left")) {
      if (this.#panel !== "profiles") {
        this.#panel = "profiles";
        this.#rebuildLists();
        this.#tui.requestRender();
      }
      return;
    }
    if (matchesKey2(data, "right")) {
      if (this.#panel !== "details" && this.#currentProfile) {
        this.#panel = "details";
        this.#rebuildLists();
        this.#tui.requestRender();
      }
      return;
    }
    if (data === "/" && this.#panel === "profiles") {
      this.#mode = "search-profiles";
      this.#tui.requestRender();
      return;
    }
    if (isEnter(data)) {
      if (this.#panel === "profiles")
        await this.#activateSidebar(this.#selectedSidebarValue());
      else
        this.#detailList.handleInput(data);
      return;
    }
    if (data === "n") {
      this.#beginCreate();
      return;
    }
    if (matchesKey2(data, "ctrl+n")) {
      const profile = this.#currentProfile;
      if (profile)
        this.#beginCreate(profile);
      return;
    }
    if (data === "e") {
      this.#beginRename();
      return;
    }
    if (data === "d") {
      this.#beginDelete();
      return;
    }
    if (this.#panel === "profiles")
      this.#handleSidebarNavigation(data);
    else if (!await this.#handleDetailAction(data))
      this.#detailList.handleInput(data);
  }
  async#handleDetailAction(data) {
    const role = this.#selectedRole;
    const printable = extractPrintableText(data);
    if (role && printable === "f") {
      this.#openPickModel(role, null);
      return true;
    }
    if (role && printable === "t") {
      this.#openEffortForSelectedRow();
      return true;
    }
    const fallback = this.#selectedFallback;
    if (!fallback)
      return false;
    if (data === "[" || matchesKey2(data, "shift+up")) {
      await this.#moveFallback(fallback.role, fallback.index, -1);
      return true;
    }
    if (data === "]" || matchesKey2(data, "shift+down")) {
      await this.#moveFallback(fallback.role, fallback.index, 1);
      return true;
    }
    if (printable === "x" || matchesKey2(data, "backspace") || matchesKey2(data, "delete")) {
      await this.#removeFallback(fallback.role, fallback.index);
      return true;
    }
    return false;
  }
  #handleSearchInput(data) {
    const preferredProfileId = this.#currentProfile?.id;
    const normalizeAfterQueryChange = () => {
      if (!preferredProfileId)
        this.#sidebarIndex = 0;
      this.#normalizeSidebar(preferredProfileId);
    };
    if (isEscape(data)) {
      this.#searchQuery = "";
      this.#mode = "browse";
      this.#panel = "profiles";
      normalizeAfterQueryChange();
      return;
    }
    if (isEnter(data)) {
      this.#mode = "browse";
      this.#panel = "profiles";
      return;
    }
    if (matchesKey2(data, "backspace")) {
      if (this.#searchQuery.length > 0) {
        this.#searchQuery = [...this.#searchQuery].slice(0, -1).join("");
        normalizeAfterQueryChange();
      }
      return;
    }
    const text = extractPrintableText(data);
    if (text === undefined)
      return;
    if (this.#searchQuery.length === 0 && text.trim().length === 0)
      return;
    this.#searchQuery += text;
    normalizeAfterQueryChange();
  }
  async#handleDeleteInput(data) {
    if (isEscape(data)) {
      this.#deleteProfileId = undefined;
      this.#mode = "browse";
      return;
    }
    if (isEnter(data)) {
      await this.#confirmDelete();
    }
  }
  async#activateSidebar(value) {
    if (value === CREATE_VALUE) {
      this.#beginCreate();
      return;
    }
    const profile = this.#profileById(value);
    if (profile)
      await this.#applyProfile(profile);
  }
  #beginCreate(source) {
    this.#createSourceProfile = source;
    this.#createSuggestedName = source ? undefined : nextFreeName(this.#deps.store.profiles);
    this.#createError = undefined;
    this.#createInput.setValue(source?.name ?? "");
    this.#createInput.focused = true;
    this.#mode = "create-profile";
  }
  async#commitCreate(value) {
    const name = value.trim() || this.#createSuggestedName;
    if (!name) {
      this.#createError = "Name must not be empty";
      return;
    }
    const profile = await this.#runAction("Saving\u2026", () => {
      const source = this.#createSourceProfile;
      const models = source?.models ?? snapshotModelRoles(this.#deps.settings);
      const fallbackChains = source ? source.fallbackChains : snapshotRoleFallbackChains(this.#deps.settings);
      return this.#deps.store.create(models, name, fallbackChains);
    }, (error) => {
      this.#createError = error.message;
    });
    if (!profile)
      return;
    this.#profileOrder.push(profile.id);
    this.#createInput.focused = false;
    this.#createError = undefined;
    this.#createSuggestedName = undefined;
    this.#createSourceProfile = undefined;
    this.#mode = "browse";
    this.#notice = `Created ${profile.name}`;
    this.#selectedRole = undefined;
    this.#selectedFallback = undefined;
    this.#normalizeSidebar(profile.id);
  }
  #cancelCreate() {
    this.#createInput.focused = false;
    this.#createError = undefined;
    this.#createSuggestedName = undefined;
    this.#createSourceProfile = undefined;
    this.#mode = "browse";
  }
  async#applyProfile(profile) {
    const outcome = await this.#runAction("Applying\u2026", async () => {
      const result = await applyProfile(profile, this.#deps.settings, this.#deps.models, this.#deps.pi);
      if (result.ok)
        await this.#deps.store.markUsed(profile.id);
      return result;
    });
    if (!outcome)
      return;
    if (!outcome.ok) {
      this.#error = `Unavailable: ${outcome.unavailableRoles.join(", ")}`;
      return;
    }
    this.#notice = outcome.warning ?? `Applied ${profile.name} (${outcome.storage})`;
    this.#selectSidebarProfile(profile.id);
  }
  #beginRename() {
    const profile = this.#currentProfile;
    if (!profile)
      return;
    this.#renameProfileId = profile.id;
    this.#renameError = undefined;
    this.#renameInput.setValue(profile.name);
    this.#renameInput.focused = true;
    this.#mode = "rename";
  }
  async#commitRename(value) {
    const id = this.#renameProfileId;
    if (!id)
      return;
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      this.#renameError = "Name must not be empty";
      return;
    }
    const profile = await this.#runAction("Saving\u2026", () => this.#deps.store.rename(id, trimmed), (error) => {
      this.#renameError = error.message;
    });
    if (!profile)
      return;
    this.#renameInput.focused = false;
    this.#renameProfileId = undefined;
    this.#renameError = undefined;
    this.#mode = "browse";
    this.#notice = `Renamed to ${profile.name}`;
    this.#normalizeSidebar(profile.id);
  }
  #cancelRename() {
    this.#renameInput.focused = false;
    this.#renameProfileId = undefined;
    this.#renameError = undefined;
    this.#mode = "browse";
  }
  #beginDelete() {
    const profile = this.#currentProfile;
    if (!profile)
      return;
    this.#deleteProfileId = profile.id;
    this.#mode = "confirm-delete";
  }
  async#confirmDelete() {
    const id = this.#deleteProfileId;
    if (!id)
      return;
    const removed = await this.#runAction("Deleting\u2026", async () => {
      await this.#deps.store.remove(id);
      return true;
    });
    if (removed === undefined)
      return;
    this.#profileOrder = this.#profileOrder.filter((profileId) => profileId !== id);
    this.#deleteProfileId = undefined;
    this.#mode = "browse";
    this.#notice = "Profile deleted";
    this.#normalizeSidebar();
  }
  #openPickModel(role, fallbackIndex) {
    const profile = this.#currentProfile;
    if (!profile)
      return;
    this.#pickProfileId = profile.id;
    this.#pickRole = role;
    this.#pickFallbackIndex = fallbackIndex;
    this.#error = undefined;
    this.#notice = undefined;
    const models = [...this.#deps.models.list(role)];
    const items = buildBrowserItems(models);
    sortModelItems(items);
    const currentSelector = fallbackIndex === undefined ? profile.models[role] : fallbackIndex === null ? undefined : profile.fallbackChains?.[role]?.[fallbackIndex];
    const currentModel = currentSelector && !isWildcardSelector(currentSelector) ? this.#deps.models.resolve(role, currentSelector) : undefined;
    const currentBaseSelector = currentModel ? `${currentModel.provider}/${currentModel.id}` : undefined;
    const resolvedSelector = currentBaseSelector && items.some((item) => item.selector === currentBaseSelector) ? currentBaseSelector : undefined;
    this.#pickOriginalSelector = currentSelector;
    this.#pickResolvedSelector = resolvedSelector;
    this.#pickPendingModelSelector = undefined;
    const browser = new ModelBrowser(createModelBrowserSource2(this.#deps.settings), {
      showProvider: true,
      markOverContext: false,
      emptyText: () => "  No authenticated models available for this role"
    });
    browser.setCurrentSelector(resolvedSelector);
    browser.setItems(items);
    browser.setFocused(true);
    if (resolvedSelector)
      browser.selectSelector(resolvedSelector);
    browser.onActivate = (item) => this.#choosePickModel(item);
    browser.onCancel = () => this.#closePickModel();
    this.#pickModelBrowser = browser;
    this.#mode = "pick-model";
  }
  #handlePickModelInput(data) {
    const browser = this.#pickModelBrowser;
    if (!browser)
      return;
    if (this.#pickFallbackIndex === undefined && browser.query.length === 0 && matchesKey2(data, "delete")) {
      this.#savePickedSelector(undefined);
      return;
    }
    browser.handleInput(data);
  }
  #choosePickModel(item) {
    if (this.#pickFallbackIndex !== undefined) {
      this.#savePickedSelector(item.selector);
      return;
    }
    const efforts = item.model.reasoning ? item.model.thinking?.efforts ?? [] : [];
    if (efforts.length === 0) {
      this.#savePickedSelector(item.selector);
      return;
    }
    this.#openEffortPicker(item, efforts, "primary-picker");
  }
  #openEffortPicker(item, efforts, kind) {
    this.#effortPickerKind = kind;
    this.#pickPendingModelSelector ??= item.selector;
    const selectItems = [
      {
        value: DEFAULT_EFFORT_VALUE,
        label: kind === "fallback-direct" ? "inherit" : "default",
        description: kind === "fallback-direct" ? "Inherit the primary model's reasoning effort" : "Use the model default (no explicit effort suffix)"
      },
      ...kind === "primary-direct" || kind === "fallback-direct" ? [
        {
          value: OFF_EFFORT_VALUE,
          label: "off",
          description: "No reasoning"
        }
      ] : [],
      ...efforts.map((effort) => {
        const metadata = getThinkingLevelMetadata(effort);
        return {
          value: effort,
          label: metadata.label,
          description: cleanEffortDescription(metadata.description)
        };
      })
    ];
    const list = new SelectList(selectItems, selectItems.length, this.#focusedSelectListTheme, {
      overflowSearch: false
    });
    let selectedValue = DEFAULT_EFFORT_VALUE;
    if (kind === "primary-picker") {
      selectedValue = item.model.thinking?.defaultLevel ?? DEFAULT_EFFORT_VALUE;
    }
    if (item.selector === this.#pickResolvedSelector && this.#pickOriginalSelector) {
      const level = this.#selectorThinkingLevel(this.#pickOriginalSelector, item);
      if (level === "off" && (kind === "primary-direct" || kind === "fallback-direct")) {
        selectedValue = OFF_EFFORT_VALUE;
      } else if (level && efforts.some((effort) => effort === level)) {
        selectedValue = level;
      } else if (kind === "primary-direct" || kind === "fallback-direct") {
        selectedValue = DEFAULT_EFFORT_VALUE;
      }
    }
    const selectedIndex = selectItems.findIndex((selectItem) => selectItem.value === selectedValue);
    list.setSelectedIndex(selectedIndex >= 0 ? selectedIndex : 0);
    list.onSelect = (selectItem) => void this.#commitPickEffort(selectItem.value);
    list.onCancel = () => {
      this.#pickEffortList = undefined;
      this.#effortPickerKind = undefined;
      this.#pickPendingModelSelector = undefined;
      if (this.#effortReturnMode === "pick-model") {
        this.#mode = "pick-model";
      } else {
        this.#closePickModel();
      }
      this.#tui.requestRender();
    };
    this.#pickEffortList = list;
    this.#mode = "pick-effort";
  }
  #selectorThinkingLevel(selector, item) {
    if (`${item.model.provider}/${item.model.id}`.toLowerCase() === selector.toLowerCase())
      return;
    const options = {
      allowMaxSuffix: true,
      allowAutoAlias: true,
      isLiteralModelId: (provider, id) => provider.toLowerCase() === item.model.provider.toLowerCase() && id.toLowerCase() === item.model.id.toLowerCase()
    };
    const direct = parseModelString(selector, options);
    if (direct && direct.provider.toLowerCase() === item.model.provider.toLowerCase() && direct.id.toLowerCase() === item.model.id.toLowerCase()) {
      return direct.thinkingLevel;
    }
    const routed = splitUpstreamRouting(selector);
    if (!routed)
      return;
    const parsed = parseModelString(routed.base, options);
    if (!parsed || parsed.provider.toLowerCase() !== item.model.provider.toLowerCase() || parsed.id.toLowerCase() !== item.model.id.toLowerCase()) {
      return;
    }
    return parsed.thinkingLevel;
  }
  #selectorBase(selector, item) {
    if (!this.#selectorThinkingLevel(selector, item))
      return selector;
    const colon = selector.lastIndexOf(":");
    return colon > selector.indexOf("/") ? selector.slice(0, colon) : selector;
  }
  #openEffortForSelectedRow() {
    const profile = this.#currentProfile;
    const role = this.#selectedRole;
    if (!profile || !role)
      return;
    const fallbackIndex = this.#selectedFallback?.role === role ? this.#selectedFallback.index : undefined;
    const selector = fallbackIndex === undefined ? profile.models[role] : profile.fallbackChains?.[role]?.[fallbackIndex];
    if (!selector || isWildcardSelector(selector))
      return;
    const model = this.#deps.models.resolve(role, selector);
    if (!model?.reasoning)
      return;
    if (!this.#deps.models.list(role).some((candidate) => candidate.provider === model.provider && candidate.id === model.id)) {
      return;
    }
    const item = buildBrowserItems([model])[0];
    if (!item)
      return;
    this.#pickProfileId = profile.id;
    this.#pickRole = role;
    this.#pickFallbackIndex = fallbackIndex;
    this.#pickModelBrowser = undefined;
    this.#pickOriginalSelector = selector;
    this.#pickResolvedSelector = item.selector;
    this.#pickPendingModelSelector = this.#selectorBase(selector, item);
    this.#effortReturnMode = "browse";
    this.#error = undefined;
    this.#notice = undefined;
    this.#openEffortPicker(item, model.thinking?.efforts ?? [], fallbackIndex === undefined ? "primary-direct" : "fallback-direct");
  }
  async#commitPickEffort(effort) {
    const modelSelector = this.#pickPendingModelSelector;
    if (!modelSelector)
      return;
    let selector = modelSelector;
    if (effort === OFF_EFFORT_VALUE)
      selector = `${modelSelector}:off`;
    else if (effort !== DEFAULT_EFFORT_VALUE)
      selector = `${modelSelector}:${effort}`;
    await this.#savePickedSelector(selector);
  }
  async#savePickedSelector(selector) {
    const profileId = this.#pickProfileId;
    const role = this.#pickRole;
    if (!profileId || !role)
      return;
    const fallbackIndex = this.#pickFallbackIndex;
    if (fallbackIndex !== undefined) {
      if (selector === undefined)
        return;
      const profile = this.#profileById(profileId);
      if (!profile)
        return;
      const chain = [...profile.fallbackChains?.[role] ?? []];
      let selectedIndex;
      if (fallbackIndex === null) {
        const existingIndex = chain.indexOf(selector);
        if (existingIndex >= 0) {
          this.#closePickModel();
          this.#selectedRole = role;
          this.#selectedFallback = { role, index: existingIndex };
          this.#normalizeSidebar(profileId);
          return;
        }
        chain.push(selector);
        selectedIndex = chain.length - 1;
      } else {
        if (fallbackIndex >= chain.length)
          return;
        chain[fallbackIndex] = selector;
        for (let index = chain.length - 1;index >= 0; index--) {
          if (index !== fallbackIndex && chain[index] === selector)
            chain.splice(index, 1);
        }
        selectedIndex = chain.indexOf(selector);
      }
      const updated2 = await this.#runAction("Saving\u2026", () => this.#deps.store.setFallbackChain(profileId, role, chain));
      if (!updated2)
        return;
      this.#closePickModel();
      this.#selectedRole = role;
      this.#selectedFallback = { role, index: selectedIndex };
      this.#notice = `Updated ${roleDisplayName(role, this.#deps.settings)} fallbacks`;
      this.#normalizeSidebar(updated2.id);
      return;
    }
    const updated = await this.#runAction("Saving\u2026", () => this.#deps.store.setModel(profileId, role, selector));
    if (!updated)
      return;
    this.#closePickModel();
    this.#selectedRole = role;
    this.#selectedFallback = undefined;
    this.#notice = `Updated ${roleDisplayName(role, this.#deps.settings)}`;
    this.#normalizeSidebar(updated.id);
  }
  async#removeFallback(role, index) {
    const profile = this.#currentProfile;
    if (!profile)
      return;
    const chain = [...profile.fallbackChains?.[role] ?? []];
    if (index >= chain.length)
      return;
    chain.splice(index, 1);
    const nextIndex = chain.length > 0 ? Math.min(index, chain.length - 1) : undefined;
    const updated = await this.#runAction("Saving\u2026", () => this.#deps.store.setFallbackChain(profile.id, role, chain));
    if (!updated)
      return;
    this.#selectedRole = role;
    this.#selectedFallback = nextIndex === undefined ? undefined : { role, index: nextIndex };
    this.#notice = `Updated ${roleDisplayName(role, this.#deps.settings)} fallbacks`;
    this.#normalizeSidebar(updated.id);
  }
  async#moveFallback(role, index, delta) {
    const profile = this.#currentProfile;
    if (!profile)
      return;
    const chain = [...profile.fallbackChains?.[role] ?? []];
    const target = index + delta;
    if (index < 0 || index >= chain.length || target < 0 || target >= chain.length)
      return;
    [chain[index], chain[target]] = [chain[target], chain[index]];
    const updated = await this.#runAction("Saving\u2026", () => this.#deps.store.setFallbackChain(profile.id, role, chain));
    if (!updated)
      return;
    this.#selectedRole = role;
    this.#selectedFallback = { role, index: target };
    this.#notice = `Updated ${roleDisplayName(role, this.#deps.settings)} fallbacks`;
    this.#normalizeSidebar(updated.id);
  }
  #closePickModel() {
    this.#pickProfileId = undefined;
    this.#pickRole = undefined;
    this.#pickModelBrowser = undefined;
    this.#pickOriginalSelector = undefined;
    this.#pickEffortList = undefined;
    this.#pickPendingModelSelector = undefined;
    this.#pickResolvedSelector = undefined;
    this.#pickFallbackIndex = undefined;
    this.#effortPickerKind = undefined;
    this.#effortReturnMode = "pick-model";
    this.#mode = "browse";
    this.#tui.requestRender();
  }
  #emptyList() {
    return new SelectList([], 1, this.#unfocusedSelectListTheme, { overflowSearch: false });
  }
  #rebuildLists() {
    this.#rebuildDetailList();
  }
  #rebuildDetailList() {
    const profile = this.#currentProfile;
    const rows = [];
    const items = [];
    const roles = this.#currentRoles;
    const autoModels = profile ? this.#deps.models.previewAuto(roles, profile.models) : undefined;
    const ascii = this.#theme.getSymbolPreset() === "ascii";
    const fallbackMarker = ascii ? "->" : "\u21B3";
    for (const role of roles) {
      const selector = profile && Object.hasOwn(profile.models, role) ? profile.models[role] : undefined;
      const auto = autoModels?.get(role);
      const roleRow = { kind: "role", role };
      rows.push(roleRow);
      items.push({
        value: String(items.length),
        label: sanitizeText(roleTag(role, this.#deps.settings) ?? role).replace(/\s+/g, " ").trim(),
        description: selector ? sanitizeText(selector).replace(/\s+/g, " ").trim() : auto ? `auto ${ascii ? "->" : "\u2192"} ${auto.provider}/${auto.id}` : "Auto"
      });
      const chain = profile?.fallbackChains;
      if (!chain || !Object.hasOwn(chain, role))
        continue;
      for (const [index, fallback] of chain[role].entries()) {
        rows.push({ kind: "fallback", role, index });
        items.push({
          value: String(items.length),
          label: "",
          description: `${fallbackMarker} ${sanitizeText(fallback).replace(/\s+/g, " ").trim()}`
        });
      }
    }
    this.#detailRows = rows;
    const list = new SelectList(items, Math.max(1, this.#tui.terminal.rows), this.#panel === "details" ? this.#focusedSelectListTheme : this.#unfocusedSelectListTheme, {
      overflowSearch: false,
      measureItem: () => 1,
      renderItem: ({ item, index, width, selected, hovered, theme }) => {
        const cursor = theme.symbols.cursor;
        const cursorWidth = visibleWidth2(cursor) + 1;
        const prefix = selected ? `${cursor} ` : padding2(cursorWidth);
        const available = Math.max(0, width - cursorWidth);
        const modelColumn = Math.min(32, Math.floor(available / 2));
        const row2 = rows[index];
        const fallback = row2?.kind === "fallback";
        const label = fallback ? padding2(Math.max(0, modelColumn - 1)) : fit2(item.label, Math.max(0, modelColumn - 2)) + padding2(Math.min(modelColumn, 2));
        const model = truncateToWidth2(item.description ?? "", available - visibleWidth2(label));
        const activeItem = this.#detailList.getSelectedItem();
        const activeRow = activeItem && rows[Number(activeItem.value)];
        const parent = row2?.kind === "role" && activeRow?.kind === "fallback" && row2.role === activeRow.role;
        const line = selected ? theme.selectedText(prefix + label + model) : prefix + (parent ? theme.selectedText(label) : label) + theme.description(model);
        return [hovered && theme.hovered ? theme.hovered(line) : line];
      }
    });
    if (items.length > 0)
      list.setSelectedIndex(clamp(this.#detailRowIndex(), 0, items.length - 1));
    list.onSelectionChange = (item) => {
      this.#selectDetailRow(item.value);
      this.#tui.requestRender();
    };
    list.onSelect = (item) => {
      const row2 = this.#detailRows[Number(item.value)];
      if (row2?.kind === "fallback")
        this.#openPickModel(row2.role, row2.index);
      else if (row2)
        this.#openPickModel(row2.role);
    };
    this.#detailList = list;
  }
  #runAction(label, action, onError) {
    this.#busy = true;
    this.#busyLabel = label;
    this.#error = undefined;
    this.#notice = undefined;
    this.#tui.requestRender();
    const run = (async () => {
      try {
        return await action();
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        this.#error = err.message;
        onError?.(err);
        return;
      } finally {
        this.#busy = false;
        this.#busyLabel = "";
        this.#tui.requestRender();
      }
    })();
    this.#pending = run;
    return run;
  }
  #storage() {
    return cfgModelRoleStorage2.get(this.#deps.settings);
  }
  #sortProfiles(profiles) {
    return profiles.map((profile, index) => ({ profile, index })).sort((a, b) => {
      if (a.profile.lastUsedAt === undefined)
        return b.profile.lastUsedAt === undefined ? a.index - b.index : 1;
      if (b.profile.lastUsedAt === undefined)
        return -1;
      return b.profile.lastUsedAt - a.profile.lastUsedAt || a.index - b.index;
    }).map((entry) => entry.profile);
  }
  get #orderedProfiles() {
    const profiles = this.#deps.store.profiles;
    return this.#orderProfiles(profiles);
  }
  #orderProfiles(profiles) {
    const currentById = new Map(profiles.map((profile) => [profile.id, profile]));
    const ordered = [];
    const included = new Set;
    for (const id of this.#profileOrder) {
      const profile = currentById.get(id);
      if (!profile || included.has(id))
        continue;
      ordered.push(profile);
      included.add(id);
    }
    for (const profile of profiles) {
      if (included.has(profile.id))
        continue;
      ordered.push(profile);
      included.add(profile.id);
    }
    return ordered;
  }
  get #filteredProfiles() {
    const query = this.#searchQuery.trim().toLowerCase();
    const profiles = this.#orderedProfiles;
    if (!query)
      return profiles;
    return profiles.filter((profile) => profile.name.toLowerCase().includes(query));
  }
  get #sidebarItems() {
    const items = this.#filteredProfiles.map((profile) => ({ kind: "profile", profile }));
    items.push({ kind: "create" });
    return items;
  }
  get #currentProfile() {
    const item = this.#sidebarItems[this.#sidebarIndex];
    return item?.kind === "profile" ? item.profile : undefined;
  }
  get #currentRoles() {
    const profile = this.#currentProfile;
    return profile ? orderedRoleIds(this.#deps.settings, profile.models, profile.fallbackChains) : [];
  }
  #detailRowIndex() {
    if (this.#selectedFallback) {
      const index2 = this.#detailRows.findIndex((row2) => row2.kind === "fallback" && row2.role === this.#selectedFallback?.role && row2.index === this.#selectedFallback.index);
      if (index2 >= 0)
        return index2;
    }
    const index = this.#detailRows.findIndex((row2) => row2.kind === "role" && row2.role === this.#selectedRole);
    return index >= 0 ? index : 0;
  }
  #selectDetailRow(value) {
    const row2 = this.#detailRows[Number(value)];
    if (!row2)
      return;
    this.#selectedRole = row2.role;
    this.#selectedFallback = row2.kind === "fallback" ? { role: row2.role, index: row2.index } : undefined;
  }
  #selectSidebarProfile(id) {
    const items = this.#sidebarItems;
    const index = items.findIndex((item) => item.kind === "profile" && item.profile.id === id);
    this.#sidebarIndex = index >= 0 ? index : clamp(this.#sidebarIndex, 0, Math.max(0, items.length - 1));
    this.#selectRoleForProfile();
    this.#rebuildLists();
  }
  #normalizeSidebar(preferredProfileId) {
    const items = this.#sidebarItems;
    if (preferredProfileId !== undefined) {
      const index = items.findIndex((item) => item.kind === "profile" && item.profile.id === preferredProfileId);
      this.#sidebarIndex = index >= 0 ? index : 0;
    } else {
      this.#sidebarIndex = clamp(this.#sidebarIndex, 0, Math.max(0, items.length - 1));
    }
    this.#selectRoleForProfile();
    this.#rebuildLists();
  }
  #selectRoleForProfile() {
    const roles = this.#currentRoles;
    if (!this.#selectedRole || !roles.includes(this.#selectedRole)) {
      this.#selectedRole = roles[0];
      this.#selectedFallback = undefined;
    }
    const chain = this.#currentProfile?.fallbackChains?.[this.#selectedRole ?? ""] ?? [];
    if (!this.#selectedRole || this.#selectedFallback?.role !== this.#selectedRole || this.#selectedFallback !== undefined && this.#selectedFallback.index >= chain.length) {
      this.#selectedFallback = undefined;
    }
  }
  #profileById(id) {
    if (!id)
      return;
    return this.#deps.store.profiles.find((profile) => profile.id === id);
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
  await ctx.ui.custom((tui, theme, _keybindings, done) => new LoadingProfilesDialog(tui, theme, {
    done: () => done(undefined),
    onError: (error) => {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(`Cannot open model profiles: ${message}`, "error");
    },
    load: async () => {
      const store = new ProfileStore;
      await store.load();
      return new ProfilesDialog(tui, theme, {
        store,
        settings: pi.pi.settings,
        models: createRoleModelCatalog(pi.pi.settings, ctx.modelRegistry),
        pi,
        done: () => done(undefined)
      });
    }
  }), {
    overlay: true,
    overlayOptions: {
      anchor: "bottom-center",
      width: "100%",
      maxHeight: "100%",
      margin: 0,
      fullscreen: true
    }
  });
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
