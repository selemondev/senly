import { describe, expect, it } from "vitest";

import {
	mergeClaudeSettings,
	upsertSecretsSection,
} from "../../src/commands/init/secrets";

describe("upsertSecretsSection", () => {
	it("replaces a stale section and keeps the sections after it", () => {
		const after = upsertSecretsSection(
			"# Notes\n\n## Secrets (Senly)\n\n- old rule\n\n## Testing\n\nRun bun test.\n",
		);
		expect(after).not.toContain("old rule");
		expect(
			after.startsWith("# Notes\n\n## Secrets (Senly)\n\n- Never read"),
		).toBe(true);
		expect(after.endsWith("\n\n## Testing\n\nRun bun test.\n")).toBe(true);
		expect(upsertSecretsSection(after)).toBe(after);
	});
});

describe("mergeClaudeSettings", () => {
	it("leaves a settings file it can't merge for a hand edit", () => {
		expect(mergeClaudeSettings('{ "permissions": [] }')).toBeNull();
		expect(mergeClaudeSettings("{ not json")).toBeNull();
	});
});
