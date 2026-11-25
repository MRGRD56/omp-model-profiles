import { parseModelString, splitUpstreamRouting } from "@oh-my-pi/pi-coding-agent/config/model-selector";
import type { ConfiguredThinkingLevel } from "@oh-my-pi/pi-coding-agent/utils/render-utils";
import type { ModelRef } from "./apply-profile";

/** Read only the effort suffix of a selector that resolves to this model. */
export function selectorThinkingLevel(selector: string, model: ModelRef): ConfiguredThinkingLevel | undefined {
	const provider = model.provider.toLowerCase();
	const id = model.id.toLowerCase();
	const sameModel = (candidateProvider: string, candidateId: string) =>
		candidateProvider.toLowerCase() === provider && candidateId.toLowerCase() === id;
	if (selector.toLowerCase() === `${provider}/${id}`) return undefined;

	const options = { allowMaxSuffix: true, allowAutoAlias: true, isLiteralModelId: sameModel };
	const direct = parseModelString(selector, options);
	if (direct && sameModel(direct.provider, direct.id)) return direct.thinkingLevel;

	const routing = splitUpstreamRouting(selector);
	if (!routing) return undefined;
	const routed = parseModelString(routing.base, options);
	return routed && sameModel(routed.provider, routed.id) ? routed.thinkingLevel : undefined;
}
