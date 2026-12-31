import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
	type StudioLaunch,
	startStudio,
	studioArguments,
} from "../../src/commands/studio";
import { CliError } from "../../src/core/errors";
import { useNpxRunner } from "../npx-runner";
import { runMain } from "../support/cli";

useNpxRunner();

const dirs: string[] = [];

const project = async (files: Record<string, string>): Promise<string> => {
	const dir = await mkdtemp(join(tmpdir(), "senly-cli-studio-"));
	dirs.push(dir);
	for (const [path, content] of Object.entries(files)) {
		const full = join(dir, path);
		await mkdir(join(full, ".."), { recursive: true });
		await writeFile(full, content);
	}
	return dir;
};

const billing = `export const billing = { $schema: { tables: [] }, options: {} };\n`;

const captureError = async (promise: Promise<unknown>): Promise<CliError> => {
	try {
		await promise;
	} catch (error) {
		if (error instanceof CliError) return error;
		throw error;
	}
	throw new Error("expected a CliError");
};

const recorder = (code = 0) => {
	const launches: StudioLaunch[] = [];
	return {
		launches,
		deps: {
			locate: async () => "/studio/dist/cli.js",
			spawner: async (launch: StudioLaunch) => {
				launches.push(launch);
				return code;
			},
		},
	};
};

const defaults = { readOnly: false, port: undefined, open: true };

afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

describe("studioArguments", () => {
	it("forwards explicit production mode to the connector", () => {
		expect(
			studioArguments("billing.ts", { ...defaults, production: true }),
		).toEqual(["billing.ts", "--production"]);
	});
	it("passes only the billing file by default", () => {
		expect(studioArguments("/app/src/billing.ts", defaults)).toEqual([
			"/app/src/billing.ts",
		]);
	});

	it("passes --read-only, --port and --no-open through", () => {
		expect(
			studioArguments("/app/src/billing.ts", {
				readOnly: true,
				port: 4985,
				open: false,
			}),
		).toEqual([
			"/app/src/billing.ts",
			"--read-only",
			"--port",
			"4985",
			"--no-open",
		]);
	});
});

describe("startStudio", () => {
	it("waits for the connector URL and shows the port Studio actually selected", async () => {
		const cwd = await project({
			"src/billing.ts": billing,
			"node_modules/@senly/studio/package.json": JSON.stringify({
				bin: { studio: "studio.mjs" },
			}),
			"node_modules/@senly/studio/studio.mjs":
				'console.log("Senly Studio running at https://studio.example/#token=example&port=4988")',
		});
		const result = await runMain(
			["studio", "--cwd", cwd, "--no-open", "--no-color"],
			{ terminal: true },
		);
		expect(result.code).toBe(0);
		expect(result.stderr).toContain("http://127.0.0.1:4988");
		expect(result.stderr).toContain("Ready in");
		expect(result.stderr).toContain("Ctrl+C");
		expect(result.stdout).toBe("");
	});

	it("finds src/billing.ts in the working folder and starts Studio on it", async () => {
		const cwd = await project({ "src/billing.ts": billing });
		const { launches, deps } = recorder();

		const result = await startStudio(
			{ cwd, config: undefined, options: defaults },
			deps,
		);

		expect(result).toEqual({ path: join(cwd, "src/billing.ts"), exitCode: 0 });
		expect(launches).toEqual([
			{
				cmd: process.execPath,
				args: ["/studio/dist/cli.js", join(cwd, "src/billing.ts")],
				cwd,
			},
		]);
	});

	it("honours --config over discovery", async () => {
		const cwd = await project({
			"src/billing.ts": billing,
			"server/payments.ts": billing,
		});
		const { launches, deps } = recorder();

		await startStudio(
			{ cwd, config: "server/payments.ts", options: defaults },
			deps,
		);

		expect(launches[0]?.args[1]).toBe(join(cwd, "server/payments.ts"));
	});

	it("sends the flags to the spawned command", async () => {
		const cwd = await project({ "src/billing.ts": billing });
		const { launches, deps } = recorder();

		await startStudio(
			{
				cwd,
				config: undefined,
				options: { readOnly: true, port: 4990, open: false },
			},
			deps,
		);

		expect(launches[0]?.args.slice(2)).toEqual([
			"--read-only",
			"--port",
			"4990",
			"--no-open",
		]);
	});

	it("returns the exit code of Studio", async () => {
		const cwd = await project({ "src/billing.ts": billing });
		const { deps } = recorder(1);

		const result = await startStudio(
			{ cwd, config: undefined, options: defaults },
			deps,
		);

		expect(result.exitCode).toBe(1);
	});

	it("fails with config_not_found when no billing file exists", async () => {
		const cwd = await project({});
		const { launches, deps } = recorder();

		const error = await captureError(
			startStudio({ cwd, config: undefined, options: defaults }, deps),
		);

		expect(error.reason).toBe("config_not_found");
		expect(launches).toEqual([]);
	});

	it("fails with config_not_found when --config names a missing file", async () => {
		const cwd = await project({ "src/billing.ts": billing });
		const { deps } = recorder();

		const error = await captureError(
			startStudio({ cwd, config: "nope.ts", options: defaults }, deps),
		);

		expect(error.reason).toBe("config_not_found");
	});

	it("fails with the install command when Studio is not installed", async () => {
		const cwd = await project({
			"src/billing.ts": billing,
			"pnpm-lock.yaml": "",
		});
		const { launches } = recorder();

		const error = await captureError(
			startStudio(
				{ cwd, config: undefined, options: defaults },
				{ locate: async () => null, spawner: async () => 0 },
			),
		);

		expect(error.reason).toBe("command_not_found");
		expect(error.fix?.command).toBe("pnpm add -D @senly/studio");
		expect(launches).toEqual([]);
	});
});
