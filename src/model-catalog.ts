import type { Model } from "@oh-my-pi/pi-catalog/types";
import type { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { roleCandidatePool } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { createModelBrowserSource } from "@oh-my-pi/pi-coding-agent/modes/model-browser-source";
import { snapshotLayerModelRoles, type ModelRef } from "./apply-profile";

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
	/** Preview OMP's automatic model for roles omitted from the profile. */
	previewAuto(roles: readonly string[], assignments: Readonly<Record<string, string>>): ReadonlyMap<string, M>;
}

export function createRoleModelCatalog(settings: Settings, registry: HostModelRegistry): RoleModelCatalog {
	const source = createModelBrowserSource(settings);
	return {
		list: role => roleCandidatePool(role, settings, registry),
		resolve: (role, selector) => source.resolveRoleValue(selector, roleCandidatePool(role, settings, registry)).model,
		previewAuto: (roles, assignments) => {
			const project = source.modelRoleStorage === "project";
			const other = snapshotLayerModelRoles(settings, project ? "global" : "project");
			const roleLookup = {
				getModelRole(role: string) {
					const assigned = Object.hasOwn(assignments, role) ? assignments[role] : undefined;
					const inherited = Object.hasOwn(other, role) ? other[role] : undefined;
					return project ? assigned ?? inherited : inherited ?? assigned;
				},
			};
			const available = registry.getAvailable("all");
			const pools = new Map<(model: Model) => boolean, Model[]>();
			const previews = new Map<string, Model>();
			for (const role of roles) {
				if (Object.hasOwn(assignments, role)) continue;
				const { accepts } = source.getRoleInfo(role);
				let pool = pools.get(accepts);
				if (!pool) {
					pool = available.filter(accepts);
					pools.set(accepts, pool);
				}
				// /models resolves unassigned roles through the same pi/<role> selector.
				const selector = roleLookup.getModelRole(role) ?? `pi/${role}`;
				const { model } = source.resolveRoleValue(selector, pool, roleLookup);
				if (model) previews.set(role, model);
			}
			return previews;
		},
	};
}
