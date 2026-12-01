import { describe, expect, test } from "bun:test";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { orderedRoleIds, snapshotCustomRoles, snapshotModelRoles } from "../src/roles";
import { testSettings } from "./test-settings";

function makeSettings(): Settings {
	return testSettings({
		cycleOrder: ["default", "slow", "team-reviewer"],
		modelTags: { "team-reviewer": { name: "Team Reviewer", color: "accent" } },
		global: {
			default: "anthropic/claude:high",
			"team-reviewer": "openai/gpt:low",
		},
	});
}

describe("roles", () => {
	test("order includes only built-ins and custom roles belonging to the profile", () => {
		const ids = orderedRoleIds(makeSettings(), {
			id: "p1",
			name: "Work",
			models: { "future-role": "provider/model" },
			customRoles: { spare: { name: "Spare" } },
		});

		expect(ids).toContain("default");
		expect(ids).toContain("slow");
		expect(ids).not.toContain("team-reviewer");
		expect(ids).toContain("spare");
		expect(ids).toContain("future-role");
		expect(new Set(ids).size).toBe(ids.length);

		expect(ids.at(-1)).toBe("future-role");
	});

	test("snapshot includes metadata-only and fallback-only custom roles", () => {
		expect(snapshotCustomRoles(makeSettings(), { backup: ["provider/model"], default: [] })).toEqual({
			"team-reviewer": { name: "Team Reviewer", color: "accent" },
			backup: { name: "backup" },
		});
	});

	test("snapshot preserves custom roles and thinking suffixes verbatim", () => {
		const snapshot = snapshotModelRoles(makeSettings());

		expect(snapshot.default).toBe("anthropic/claude:high");
		expect(snapshot["team-reviewer"]).toBe("openai/gpt:low");
	});

	test("snapshot preserves an own __proto__ role property", () => {
		const record: Record<string, string> = {};
		Object.defineProperty(record, "__proto__", {
			value: "provider/proto:high",
			enumerable: true,
			writable: true,
			configurable: true,
		});
		const scope = { getModelRoles: () => record } as unknown as Settings;

		const snapshot = snapshotModelRoles(scope);
		expect(Object.hasOwn(snapshot, "__proto__")).toBe(true);
		expect(snapshot["__proto__"]).toBe("provider/proto:high");
	});
});
