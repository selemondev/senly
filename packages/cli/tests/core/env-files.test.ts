import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { auditEnvFiles, type Finding } from "../../src/core/env-files";
import { readProjectEnv } from "../../src/core/project";
import { main, runCli } from "../../src/main";
import { useNpxRunner } from "../npx-runner";

useNpxRunner();

const RUNBOOK = "https://senly.dev/docs/env-checks#finding-codes";
const PUBLIC_KEY = 'DOTENV_PUBLIC_KEY="02fixturepublickey"';

const dirs: string[] = [];

afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

interface Fixture {
	files: Record<string, string>;
	tracked?: string[];
	git?: boolean;
	dotenvx?: boolean;
	env?: NodeJS.ProcessEnv;
}

const create = async (fixture: Fixture): Promise<string> => {
	const dir = await mkdtemp(join(tmpdir(), "senly-cli-env-files-"));
	dirs.push(dir);
	for (const [path, content] of Object.entries(fixture.files)) {
		await mkdir(dirname(join(dir, path)), { recursive: true });
		await writeFile(join(dir, path), content);
	}
	if (fixture.git === true || fixture.tracked !== undefined) {
		execFileSync("git", ["init", "-q"], { cwd: dir });
		if (fixture.tracked !== undefined && fixture.tracked.length > 0) {
			execFileSync("git", ["add", "--force", "--", ...fixture.tracked], {
				cwd: dir,
			});
		}
	}
	if (fixture.dotenvx === true) {
		const installed = dirname(
			createRequire(import.meta.url).resolve("@dotenvx/dotenvx/package.json"),
		);
		await mkdir(join(dir, "node_modules/@dotenvx"), { recursive: true });
		await symlink(installed, join(dir, "node_modules/@dotenvx/dotenvx"));
	}
	return dir;
};

const audit = async (fixture: Fixture): Promise<Finding[]> => {
	const cwd = await create(fixture);
	return auditEnvFiles({
		cwd,
		projectEnv: await readProjectEnv(cwd),
		env: fixture.env ?? {},
	});
};

const DOTENVX_RUN = (file: string) => ({
	command: `npx @dotenvx/dotenvx run -f ${file} -- npx @senly/cli doctor`,
	argv: [
		"npx",
		"@dotenvx/dotenvx",
		"run",
		"-f",
		file,
		"--",
		"npx",
		"@senly/cli",
		"doctor",
	],
});

interface Case {
	name: string;
	fixture: Fixture;
	values: string[];
	expected: Partial<Finding> & Pick<Finding, "code" | "status" | "next">;
}

const CASES: Case[] = [
	{
		name: "a tracked file with a plaintext catalogue secret",
		fixture: {
			files: { ".env": "DARAJA_CONSUMER_SECRET=fixture-value-01\n" },
			tracked: [".env"],
		},
		values: ["fixture-value-01"],
		expected: {
			code: "plaintext_secret_tracked",
			status: "fail",
			file: ".env",
			line: 1,
			variables: ["DARAJA_CONSUMER_SECRET"],
			next: [
				{
					command: "git rm --cached .env",
					argv: ["git", "rm", "--cached", ".env"],
				},
			],
			docs: RUNBOOK,
		},
	},
	{
		name: "a tracked file with other plaintext values",
		fixture: {
			files: {
				".env.production":
					"NEXT_PUBLIC_SITE=public-value\nAPP_THEME=fixture-value-02\n",
			},
			tracked: [".env.production"],
		},
		values: ["fixture-value-02"],
		expected: {
			code: "plaintext_tracked",
			status: "warn",
			file: ".env.production",
			line: 2,
			variables: ["APP_THEME"],
			next: [],
		},
	},
	{
		name: "a tracked .env.keys",
		fixture: {
			files: { ".env.keys": "DOTENV_PRIVATE_KEY=fixture-value-03\n" },
			tracked: [".env.keys"],
		},
		values: ["fixture-value-03"],
		expected: {
			code: "env_keys_exposed",
			status: "fail",
			file: ".env.keys",
			next: [
				{
					command: "git rm --cached .env.keys",
					argv: ["git", "rm", "--cached", ".env.keys"],
				},
			],
			docs: RUNBOOK,
		},
	},
	{
		name: "an untracked .env.keys that git does not ignore",
		fixture: {
			files: { ".env.keys": "DOTENV_PRIVATE_KEY=fixture-value-04\n" },
			git: true,
		},
		values: ["fixture-value-04"],
		expected: {
			code: "env_keys_exposed",
			status: "fail",
			file: ".env.keys",
			next: [],
			docs: RUNBOOK,
		},
	},
	{
		name: ".env.keys in the project folder",
		fixture: {
			files: { ".env.keys": "DOTENV_PRIVATE_KEY=fixture-value-05\n" },
		},
		values: ["fixture-value-05"],
		expected: {
			code: "env_keys_in_workspace",
			status: "warn",
			file: ".env.keys",
			next: [
				{
					command: "npx @dotenvx/dotenvx native up",
					argv: ["npx", "@dotenvx/dotenvx", "native", "up"],
				},
			],
		},
	},
	{
		name: "a private key in an env file",
		fixture: {
			files: { ".env.local": "A=1\nDOTENV_PRIVATE_KEY=fixture-value-06\n" },
		},
		values: ["fixture-value-06"],
		expected: {
			code: "private_key_in_env_file",
			status: "fail",
			file: ".env.local",
			line: 2,
			variables: ["DOTENV_PRIVATE_KEY"],
			next: [],
		},
	},
	{
		name: "ciphertext with no key source",
		fixture: {
			files: {
				".env": `${PUBLIC_KEY}\nPLAIN=fixture-value-07\nDARAJA_CONSUMER_SECRET="encrypted:fixture-value-08"\n`,
			},
		},
		values: ["fixture-value-07", "fixture-value-08"],
		expected: {
			code: "no_key_source",
			status: "fail",
			file: ".env",
			line: 3,
			variables: ["DARAJA_CONSUMER_SECRET"],
			next: [DOTENVX_RUN(".env")],
			userActionRequired: true,
		},
	},
	{
		name: "ciphertext the project's dotenvx could not decrypt",
		fixture: {
			files: {
				".env": `${PUBLIC_KEY}\nDARAJA_PASS_KEY="encrypted:fixture-value-09"\n`,
			},
			dotenvx: true,
		},
		values: ["fixture-value-09"],
		expected: {
			code: "decryption_failed",
			status: "fail",
			file: ".env",
			line: 2,
			variables: ["DARAJA_PASS_KEY"],
			next: [],
		},
	},
	{
		name: "encrypted values without a public key line",
		fixture: {
			files: { ".env.production": 'TOKEN="encrypted:fixture-value-10"\n' },
		},
		values: ["fixture-value-10"],
		expected: {
			code: "public_key_missing",
			status: "warn",
			file: ".env.production",
			line: 1,
			next: [],
		},
	},
	{
		name: "ciphertext and a 1Password reference in the process environment",
		fixture: {
			files: {},
			env: {
				DARAJA_PASS_KEY: "encrypted:fixture-value-11",
				DARAJA_CONSUMER_KEY: "op://vault/fixture-value-12",
			},
		},
		values: ["fixture-value-11", "fixture-value-12"],
		expected: {
			code: "ciphertext_in_process_env",
			status: "fail",
			file: null,
			variables: ["DARAJA_CONSUMER_KEY", "DARAJA_PASS_KEY"],
			next: [DOTENVX_RUN(".env")],
		},
	},
	{
		name: "a value Senly reads without expanding",
		fixture: {
			files: { ".env": "HOST=x\nAPP_URL=${HOST}/fixture-value-13\n" },
		},
		values: ["fixture-value-13"],
		expected: {
			code: "unexpanded_reference",
			status: "warn",
			file: ".env",
			line: 2,
			variables: ["APP_URL"],
			next: [],
		},
	},
	{
		name: "a Dockerfile with a .dockerignore that misses .env.keys",
		fixture: {
			files: {
				Dockerfile: "FROM node:24\n",
				".dockerignore": "node_modules\n",
				".env": "LOG_LEVEL=fixture-value-14\n",
			},
		},
		values: ["fixture-value-14"],
		expected: {
			code: "dockerignore_missing_keys",
			status: "warn",
			file: ".dockerignore",
			next: [],
		},
	},
	{
		name: "a tracked file with encrypted values",
		fixture: {
			files: {
				".env.production": `${PUBLIC_KEY}\nTOKEN="encrypted:fixture-value-15"\n`,
			},
			tracked: [".env.production"],
		},
		values: ["fixture-value-15"],
		expected: {
			code: "encrypted_env_tracked",
			status: "warn",
			file: ".env.production",
			line: null,
			next: [],
			docs: RUNBOOK,
		},
	},
	{
		name: "Claude Code without its deny entries",
		fixture: {
			files: {
				".claude/settings.json": '{ "permissions": { "deny": [] } }\n',
				".env": "SENLY_SECRET=fixture-value-16\n",
			},
		},
		values: ["fixture-value-16"],
		expected: {
			code: "agent_deny_rules_missing",
			status: "warn",
			file: ".claude/settings.json",
			next: [
				{
					command: "npx @senly/cli init --agent claude",
					argv: ["npx", "@senly/cli", "init", "--agent", "claude"],
				},
			],
			userActionRequired: false,
		},
	},
];

describe("auditEnvFiles", () => {
	it.each(CASES)(
		"reports $expected.code for $name",
		async ({ fixture, values, expected }) => {
			const findings = await audit(fixture);

			expect(findings).toContainEqual(expect.objectContaining(expected));
			const text = JSON.stringify(findings);
			for (const value of values) expect(text).not.toContain(value);
		},
	);

	it("detects both Paystack secrets in a tracked environment file", async () => {
		const findings = await audit({
			files: {
				".env":
					"PAYSTACK_SECRET_KEY=fixture-paystack-key\nPAYSTACK_WEBHOOK_SECRET=fixture-paystack-webhook\n",
			},
			tracked: [".env"],
		});
		const leaked = findings.filter(
			(finding) => finding.code === "plaintext_secret_tracked",
		);
		expect(leaked.flatMap((finding) => finding.variables).sort()).toEqual([
			"PAYSTACK_SECRET_KEY",
			"PAYSTACK_WEBHOOK_SECRET",
		]);
		expect(JSON.stringify(findings)).not.toContain("fixture-paystack");
	});

	it("finds nothing in a project that follows the rules", async () => {
		const findings = await audit({
			files: {
				".gitignore": ".env*\n!.env.example\n.env.keys*\n",
				".env.example": "DARAJA_CONSUMER_SECRET=\n",
				".env": "DARAJA_CONSUMER_SECRET=local-only\nNEXT_PUBLIC_SITE=x\n",
				Dockerfile: "FROM node:24\n",
				".dockerignore": ".env*\n",
				".claude/settings.json": JSON.stringify({
					permissions: {
						deny: [
							"Read(./.env)",
							"Read(./.env.*)",
							"Read(./**/.env)",
							"Read(./**/.env.*)",
						],
					},
				}),
			},
			tracked: [".gitignore", ".env.example"],
		});

		expect(findings).toEqual([]);
	});
});

describe("senly doctor with env file problems", () => {
	class ExitCalled extends Error {
		constructor(readonly code: number) {
			super(`process.exit(${code})`);
		}
	}

	let saved: NodeJS.ProcessEnv;
	let written: string[];

	beforeEach(() => {
		saved = { ...process.env };
		process.env.SENLY_RUNTIME =
			process.versions.bun === undefined ? "node" : "bun";
		written = [];
		for (const stream of [process.stdout, process.stderr]) {
			vi.spyOn(stream, "write").mockImplementation((chunk) => {
				written.push(String(chunk));
				return true;
			});
		}
		vi.spyOn(process, "exit").mockImplementation((code) => {
			throw new ExitCalled(Number(code));
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		for (const key of Object.keys(process.env)) {
			if (!(key in saved)) delete process.env[key];
		}
		Object.assign(process.env, saved);
	});

	const doctor = async (cwd: string, ...args: string[]): Promise<number> => {
		try {
			await runCli(main, ["doctor", "--cwd", cwd, ...args]);
		} catch (error) {
			if (error instanceof ExitCalled) return error.code;
			throw error;
		}
		return 0;
	};

	it.each(CASES)("prints no value for $name", async ({ fixture, values }) => {
		const cwd = await create(fixture);
		Object.assign(process.env, fixture.env);

		await doctor(cwd, "--json");
		await doctor(cwd);

		const output = written.join("");
		for (const value of values) expect(output).not.toContain(value);
	});

	it("skips every check that needs decrypted values and still writes the document", async () => {
		const cwd = await create({
			files: {
				".env": `${PUBLIC_KEY}\nDARAJA_CONSUMER_SECRET="encrypted:fixture-value-17"\n`,
				"billing.ts": `throw new Error("billing file loaded");\n`,
			},
		});

		const code = await doctor(cwd, "--json");

		expect(code).toBe(1);
		const [document, failure] = written
			.join("")
			.trim()
			.split("\n")
			.filter((line) => line.startsWith("{"))
			.map((line) => JSON.parse(line));
		expect(document.context).toEqual({
			envFiles: [".env"],
			decryption: "none",
		});
		expect(document.outcome).toBe("failed");
		expect(
			document.checks.map((check: { id: string; status: string }) => [
				check.id,
				check.status,
			]),
		).toEqual([
			["runtime", "pass"],
			["envFiles", "fail"],
			...[
				"config",
				"secret",
				"walletConnect",
				"packages",
				"database",
				"decimals",
				"redis",
				"schema",
				"migration",
				"endpointSecrets",
				"instanceMode",
				"providerReport",
				"paybillUrls",
				"localChains",
				"x402",
				"receipts",
				"goLive",
				"vatBasis",
				"tunnel",
				"route",
			].map((id) => [id, "skip"]),
		]);
		expect(failure).toMatchObject({ reason: "checks_failed" });
		expect(written.join("")).not.toContain("billing file loaded");
		expect(written.join("")).not.toContain("fixture-value-17");
	});
});
