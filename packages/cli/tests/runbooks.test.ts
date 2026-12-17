import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const DIR = join(import.meta.dirname, "..", "runbooks");

const RUNBOOKS = [
	"cutover-drain.md",
	"instance-mode-changed.md",
	"network-halt-or-outage.md",
	"paused-token-or-frozen-address.md",
	"remove-network-with-live-attempts.md",
	"restore-or-clone.md",
	"review-queue.md",
	"rotate-receiving-address.md",
	"stop-token-or-network.md",
	"change-rpc-provider.md",
].sort();

describe("runbooks", () => {
	it("ships every runbook with the CLI package", async () => {
		const pkg: { files: string[] } = JSON.parse(
			await readFile(join(import.meta.dirname, "..", "package.json"), "utf8"),
		);
		expect(pkg.files).toContain("runbooks");
		expect((await readdir(DIR)).sort()).toEqual(RUNBOOKS);
	});

	it.each(RUNBOOKS)(
		"%s names its signal, what Senly already did, and ordered steps",
		async (file) => {
			const text = await readFile(join(DIR, file), "utf8");
			const sections = text.split(/^## /m).slice(1);
			expect(sections.map((section) => section.split("\n")[0])).toEqual([
				"Signal",
				"What Senly already did",
				"Steps",
			]);
			for (const section of sections) {
				expect(section.split("\n").slice(1).join("").trim()).not.toBe("");
			}
			const steps = (sections[2] ?? "").match(/^\d+\. /gm) ?? [];
			expect(steps.length).toBeGreaterThanOrEqual(3);
			expect(steps).toEqual(steps.map((_, index) => `${index + 1}. `));
		},
	);

	it("states the restore-or-clone safeguards and the rehearsal rule", async () => {
		const text = await readFile(join(DIR, "restore-or-clone.md"), "utf8");
		expect(text).toContain("starts in intake mode");
		expect(text).toContain("deletes every `*-send` job");
		expect(text).toContain(
			"quarantines every match offset for the longest watch window",
		);
		expect(text).toContain("A rehearsal copy runs only with test credentials.");
	});
});
