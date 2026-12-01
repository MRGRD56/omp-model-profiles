import { cfgCycleOrder, cfgModelTags, type ModelTagDef } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";

export interface TestSettingsOptions {
	modelRoleStorage?: "global" | "project";
	cycleOrder?: string[];
	modelTags?: Record<string, ModelTagDef>;
	/** Assignments seeded into the persisted global layer. */
	global?: Readonly<Record<string, string>>;
	/** Assignments seeded into the persisted project layer. */
	project?: Readonly<Record<string, string>>;
}

/**
 * In-memory OMP `Settings` for tests. Role assignments are seeded through the
 * real setters, so layer provenance and runtime-override bookkeeping match what
 * the extension observes in a live session.
 */
export function testSettings(options: TestSettingsOptions = {}): Settings {
	const settings = Settings.isolated({
		modelRoleStorage: options.modelRoleStorage ?? "global",
	});
	if (options.cycleOrder) cfgCycleOrder.set(settings, options.cycleOrder);
	if (options.modelTags) cfgModelTags.set(settings, options.modelTags);
	for (const [role, model] of Object.entries(options.global ?? {})) settings.setModelRole(role, model);
	for (const [role, model] of Object.entries(options.project ?? {})) settings.setProjectModelRole(role, model);
	return settings;
}
