import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it, expect } from "vitest";

import { runMain } from "../support/cli";

it("reports local network readiness without credentials and preserves the project flags", async () => {
	const dir = await mkdtemp(join(tmpdir(), "senly providers "));
	try {
		await writeFile(
			join(dir, "custom.ts"),
			"export const billing = { $schema: {}, options: {} };",
		);
		await writeFile(
			join(dir, ".env"),
			"SENLY_BASE_ADDRESS=invalid-private-value\n",
		);
		const flags = ["--cwd", dir, "--config", "custom.ts"];
		const result = await runMain(["providers", "status", "--json", ...flags]);
		expect(result.code).toBe(0);
		expect(result.stderr + result.stdout).not.toContain(
			"invalid-private-value",
		);
		const report = JSON.parse(result.stdout);
		expect(report.networks.length).toBeGreaterThan(0);
		expect(report.networks[0]).toMatchObject({
			state: expect.any(String),
			issues: expect.any(Array),
		});
		expect(report.next[0].argv.slice(-5)).toEqual(["doctor", ...flags]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
