import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineCommand } from "citty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createInit, type InitPrompts } from "../../src/commands/init";
import { runCli } from "../../src/main";

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-init-secret-"));
	vi.spyOn(process.stdout, "write").mockImplementation(() => true);
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new ExitCalled(Number(code));
	});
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
		const prompts: InitPrompts = {
			confirm: async () => false,
			text: async ({ message }) => {
				echoed.push(message);
				return /secret/i.test(message) ? "consumer-secret-value" : "ck-value";
			},
			password: async ({ message }) => {
				masked.push(message);
				return /secret/i.test(message) ? "consumer-secret-value" : "ck-value";
			},
			multiselect: async () => {
				throw new Error("init asked a question this test passes a flag for");
			},
			select: async () => {
				throw new Error("init asked a question this test passes a flag for");
			},
		};

		const streams = [process.stdin, process.stdout];
		const saved = streams.map((stream) =>
			Object.getOwnPropertyDescriptor(stream, "isTTY"),
		);
		for (const stream of streams) {
			Object.defineProperty(stream, "isTTY", {
				configurable: true,
				value: true,
			});
		}
		try {
			await runCli(
				defineCommand({ subCommands: { init: createInit({ prompts }) } }),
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
			);
		} catch (error) {
			if (!(error instanceof ExitCalled)) throw error;
		} finally {
			streams.forEach((stream, index) => {
				const descriptor = saved[index];
				if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
				else Reflect.deleteProperty(stream, "isTTY");
			});
		}

		expect({
			echoed: echoed.filter((message) => /consumer secret/i.test(message)),
			masked: masked.filter((message) => /consumer secret/i.test(message)),
		}).toEqual({
			echoed: [],
			masked: ["Sandbox consumer secret (leave empty to skip)"],
		});
	});
});
