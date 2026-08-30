import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const serverRoot = resolve(import.meta.dirname, "../../../..");

/**
 * Instance introspection runs in a subprocess: the instance file owns live
 * clients at module scope (ioredis), and the CLI is expected to exit
 * explicitly rather than wait for them. The CLI now ships inside the `senly`
 * package (src/cli); invoke its entry directly, the same way the `schema:*`
 * scripts and the published `senly` bin do.
 */
const runCli = (args: string[]) =>
	Bun.spawnSync({
		cmd: ["bun", "src/cli/index.ts", ...args],
		cwd: serverRoot,
		env: {
			...process.env,
			RESEND_API_KEY: "re_introspection_test",
		},
		stdout: "pipe",
		stderr: "pipe",
	});

describe("senly CLI instance introspection", () => {
	it("check --instance derives the config from the app's senly instance", () => {
		const result = runCli(["check", "--instance", "src/lib/payment.ts"]);
		expect(result.exitCode).toBe(0);
	}, 30_000);

	it("rejects passing both --config and --instance", () => {
		const result = runCli([
			"check",
			"--config",
			"examples/cli/senly.config.ts",
			"--instance",
			"src/lib/payment.ts",
		]);
		expect(result.exitCode).toBe(1);
	}, 30_000);
});
