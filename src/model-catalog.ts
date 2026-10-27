import type { Model } from "@oh-my-pi/pi-catalog/types";
import type { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { roleCandidatePool } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { createModelBrowserSource } from "@oh-my-pi/pi-coding-agent/modes/model-browser-source";
import type { ModelRef } from "./apply-profile";

/** OMP catalog model, of any kind (chat, image, tts, stt, video, …). */
export type HostModel = Model;
export type HostModelRegistry = ModelRegistry;

/**
 * Role-scoped model access for the picker and for profile application.
 *
 * Eligibility and selector resolution come from OMP's own role metadata, never
 * from a local role or model-kind list. A role introduced by a future OMP
 * release, including one backed by a new non-chat model kind, is therefore
 * handled without changes here.
 */
export interface RoleModelCatalog<M extends ModelRef = HostModel> {
	/** Models OMP accepts for `role`, including keyless runner models. */
	list(role: string): M[];
	/** Resolve a selector against `role`'s own candidate pool. */
	resolve(role: string, selector: string): M | undefined;
}

export function createRoleModelCatalog(settings: Settings, registry: HostModelRegistry): RoleModelCatalog {
	const source = createModelBrowserSource(settings);
	return {
		list: role => roleCandidatePool(role, settings, registry),
		resolve: (role, selector) => source.resolveRoleValue(selector, roleCandidatePool(role, settings, registry)).model,
	};
}
