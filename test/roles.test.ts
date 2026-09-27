import { describe, expect, test } from "bun:test";
import type { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { orderedRoleIds, roleDisplayName, roleTag, snapshotModelRoles } from "../src/roles";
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
	test("order contains runtime-known roles and profile-only roles without duplicates", () => {
		const ids = orderedRoleIds(makeSettings(), { "future-role": "provider/model" });

		expect(ids).toContain("default");
		expect(ids).toContain("slow");
		expect(ids).toContain("team-reviewer");
		expect(ids).toContain("future-role");
		expect(new Set(ids).size).toBe(ids.length);

		// Profile-only role is appended after every runtime-known role.
		expect(ids[ids.length - 1]).toBe("future-role");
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

	test("display name resolves built-in, custom and unknown roles", () => {
		const settings = makeSettings();
		expect(roleDisplayName("default", settings)).toBe("Default");
		expect(roleDisplayName("team-reviewer", settings)).toBe("Team Reviewer");
		expect(roleDisplayName("future-role", settings)).toBe("future-role");
		expect(roleTag("default", settings)).toBe("DEFAULT");
	});
});
