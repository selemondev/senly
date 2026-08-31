import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const packageRoot = resolve(import.meta.dirname, "../../../..");
const cliEntry = resolve(packageRoot, "src/cli/index.ts");
const describeCli = existsSync(cliEntry) ? describe : describe.skip;

const runCli = (args: string[]) =>
	spawnSync("bun", [cliEntry, ...args], {
		cwd: packageRoot,
		env: {
			...process.env,
			RESEND_API_KEY: "re_introspection_test",
		},
		encoding: "utf8",
	});

describeCli("senly CLI instance introspection", () => {
	it("check --instance derives the config from the app's senly instance", () => {
		const result = runCli(["check", "--instance", "src/lib/payment.ts"]);
		expect(result.status).toBe(0);
	}, 30_000);

	it("rejects passing both --config and --instance", () => {
		const result = runCli([
			"check",
			"--config",
			"examples/cli/senly.config.ts",
			"--instance",
			"src/lib/payment.ts",
		]);
		expect(result.status).toBe(1);
	}, 30_000);
});
