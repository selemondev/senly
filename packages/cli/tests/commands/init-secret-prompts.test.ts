import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Prompts } from "../../src/core/prompt";
import { fakePrompts, runMain } from "../support/cli";

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-init-secret-"));
	vi.stubEnv("npm_config_user_agent", undefined);
	vi.stubEnv("npm_execpath", undefined);
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await rm(dir, { recursive: true, force: true });
});

describe("init secret prompts", () => {
	it("asks for the payment provider consumer secret with a masked prompt, as it does for the database URL", async () => {
		await writeFile(
			join(dir, "package.json"),
			`${JSON.stringify({ name: "acme-shop", dependencies: { hono: "4.0.0" } })}\n`,
		);
		await mkdir(join(dir, "src"));
		await writeFile(
			join(dir, ".env"),
			"DATABASE_URL=postgres://localhost/app\n",
		);

		const echoed: string[] = [];
		const masked: string[] = [];
		const { prompts: scripted } = fakePrompts([
			"ck-value",
			"consumer-secret-value",
			false,
			false,
		]);
		const prompts: Prompts = {
			...scripted,
			text: async (input) => {
				echoed.push(input.message);
				return scripted.text(input);
			},
			password: async (input) => {
				masked.push(input.message);
				return scripted.password(input);
			},
		};

		await runMain(
			[
				"init",
				"--cwd",
				dir,
				"--package-manager",
				"npm",
				"--database",
				"postgres",
				"--redis",
				"ioredis",
				"--agents",
				"claude",
				"--no-install",
			],
			{ terminal: true, prompts },
		);

		expect({
			echoed: echoed.filter((message) => /consumer secret/i.test(message)),
			masked: masked.filter((message) => /consumer secret/i.test(message)),
		}).toEqual({
			echoed: [],
			masked: ["Sandbox consumer secret (leave empty to skip)"],
		});
	});
});
