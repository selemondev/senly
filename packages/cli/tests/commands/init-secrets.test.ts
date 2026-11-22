import { describe, expect, it } from "vitest";

import {
	mergeClaudeSettings,
	upsertSecretsSection,
} from "../../src/commands/init/secrets";

describe("upsertSecretsSection", () => {
	it("replaces only its marked section and keeps the headings around it", () => {
		const after = upsertSecretsSection(
			"# Notes\n\n<!-- senly:secrets:start -->\n## Secrets (Senly)\n\n- old rule\n<!-- senly:secrets:end -->\n\n### Testing\n\nRun bun test.\n",
		);
		expect(after).not.toContain("old rule");
		expect(
			after.startsWith(
				"# Notes\n\n<!-- senly:secrets:start -->\n## Secrets (Senly)\n\n- Never read",
			),
		).toBe(true);
		expect(
			after.endsWith(
				"<!-- senly:secrets:end -->\n\n### Testing\n\nRun bun test.\n",
			),
		).toBe(true);
		expect(upsertSecretsSection(after)).toBe(after);
	});

	it("refuses a secrets start marker that has no end marker", () => {
		expect(() =>
			upsertSecretsSection(
				"# Notes\n\n<!-- senly:secrets:start -->\n## Secrets (Senly)\n\n### mine\n\nKeep this.\n",
			),
		).toThrow(
			"Can't update AGENTS.md. It has a Senly secrets start marker without an end marker.",
		);
	});
});

describe("mergeClaudeSettings", () => {
	it("leaves a settings file it can't merge for a hand edit", () => {
		expect(mergeClaudeSettings('{ "permissions": [] }')).toBeNull();
		expect(mergeClaudeSettings("{ not json")).toBeNull();
	});
});
