import { spawnSync } from "node:child_process";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

import { PGlite } from "@electric-sql/pglite";
import type { CliCommandProperties } from "@senly/telemetry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import workspace from "../../../../package.json" with { type: "json" };
import { canceled } from "../../src/core/errors";
import type { Prompts } from "../../src/core/prompt";
import type { CliTelemetry } from "../../src/core/telemetry";
import {
	type CliRun,
	fakePrompts,
	runMain,
	type RunOptions,
} from "../support/cli";
import {
	useMigrationSteps,
	useShippedMigrationSteps,
} from "../support/migration-steps";
import { pgliteDataDirs } from "../support/pglite-data";

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-init-"));
	vi.stubEnv("npm_config_user_agent", undefined);
	vi.stubEnv("npm_execpath", undefined);
}, 60_000);

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await rm(dir, { recursive: true, force: true });
}, 60_000);

const TERMINAL_ENV = { TERM: "xterm-256color" };

const run = (...args: string[]): Promise<CliRun> =>
	runMain(["init", "--cwd", dir, ...args], { env: TERMINAL_ENV });

const runWith = (options: RunOptions, ...args: string[]): Promise<CliRun> =>
	runMain(["init", "--cwd", dir, ...args], {
		...options,
		env: { ...TERMINAL_ENV, ...options.env },
	});

const printed = (result: CliRun): string =>
	stripVTControlCharacters(result.stdout + result.stderr);

const document = (result: CliRun) => JSON.parse(result.stdout);

const failure = (result: CliRun) =>
	JSON.parse(result.stderr.trim().split("\n").at(-1) ?? "");

const commands = (result: CliRun): string[] =>
	document(result).next.map((step: { command: string }) => step.command);

const read = (path: string): Promise<string> =>
	readFile(join(dir, path), "utf8");

const put = async (path: string, content: string): Promise<void> => {
	await mkdir(dirname(join(dir, path)), { recursive: true });
	await writeFile(join(dir, path), content);
};

const app = (deps: Record<string, string>) =>
	put(
		"package.json",
		`${JSON.stringify({ name: "acme-shop", dependencies: deps }, null, 2)}\n`,
	);

const snapshot = async (): Promise<Record<string, string>> => {
	const files: Record<string, string> = {};
	const walk = async (at: string): Promise<void> => {
		for (const entry of await readdir(at, { withFileTypes: true })) {
			const path = join(at, entry.name);
			if (entry.isDirectory()) await walk(path);
			else files[relative(dir, path)] = await readFile(path, "utf8");
		}
	};
	await walk(dir);
	return files;
};

const nextApp = async (): Promise<void> => {
	await app({ next: "16.0.0", react: "19.0.0" });
	await put("tsconfig.json", "{}\n");
	await put("app/page.tsx", "export default () => null;\n");
};

const PACKAGES = "@senly/core @senly/schema bullmq @senly/redis ioredis pg";

describe("dependency fixes during init", () => {
	const args = ["--yes", "--no-install", "--no-migrate", "--no-git"];
	const { glob, tar } = workspace.overrides;
	const wallet = "@walletconnect/universal-provider";
	const nuxt = { nuxt: "4.7.1", [wallet]: "2.26.2" };

	it.each(["npm", "bun", "pnpm", "yarn"])(
		"sets up a Nuxt app with %s without losing the billing packages",
		async (pm) => {
			const result = await run(
				"--framework",
				"nuxt",
				"--name",
				"shop",
				"--package-manager",
				pm,
				...args,
			);
			expect(result.code).toBe(0);
			const pkg = JSON.parse(await read("shop/package.json"));
			expect(pkg.dependencies["@senly/nuxt"]).toBeTruthy();
			expect(pkg.dependencies.nuxt).toBeTruthy();
			if (pm === "pnpm") {
				const settings = await read("shop/pnpm-workspace.yaml");
				expect(settings).toContain(`'@vercel/nft@1>glob': '${glob}'`);
				expect(settings).toContain(`'@mapbox/node-pre-gyp@2>tar': '${tar}'`);
				expect(settings).toContain("'readdir-glob@3>minimatch': '11.0.23'");
			} else if (pm === "yarn") {
				expect(pkg.resolutions).toMatchObject({
					"@vercel/nft@npm:1.11.23/glob": glob,
					"@mapbox/node-pre-gyp@npm:2.0.3/tar": tar,
					"readdir-glob@npm:3.0.1/minimatch": "11.0.23",
				});
			} else {
				expect(pkg.overrides).toEqual({
					"@vercel/nft@1": { glob },
					"@mapbox/node-pre-gyp@2": { tar },
					"readdir-glob@3": { minimatch: "11.0.23" },
				});
			}
		},
	);

	it("protects an existing app and keeps unrelated settings private and intact on repeat runs", async () => {
		const original = JSON.stringify({
			name: "shop",
			dependencies: nuxt,
			overrides: { unrelated: "1.0.0" },
			scripts: { start: "private-command" },
		});
		await put("package.json", original);
		const preview = await run("--dry-run", ...args);
		expect(printed(preview)).not.toContain("private-command");
		expect(await read("package.json")).toBe(original);
		expect((await run(...args)).code).toBe(0);
		const saved = await read("package.json");
		expect(JSON.parse(saved)).toMatchObject({
			scripts: { start: "private-command" },
			overrides: {
				unrelated: "1.0.0",
				"@walletconnect/core": { "es-toolkit": "1.54.0" },
				[wallet]: { "es-toolkit": "1.54.0" },
				"@vercel/nft@1": { glob },
				"@mapbox/node-pre-gyp@2": { tar },
				"readdir-glob@3": { minimatch: "11.0.23" },
			},
		});
		expect((await run(...args)).code).toBe(0);
		expect(await read("package.json")).toBe(saved);
	});

	it("keeps a conflicting override and reports the required change", async () => {
		const original = JSON.stringify({
			dependencies: nuxt,
			overrides: { tar: "9.0.0" },
		});
		await put("package.json", original);
		const result = await run("--json", ...args);
		expect(document(result).manual).toContain("package.json");
		expect(printed(result)).toContain(tar);
		expect(printed(result)).toContain(glob);
		expect(await read("package.json")).toBe(original);
	});

	it("keeps the parent workspace in control of pnpm dependencies", async () => {
		await put("pnpm-workspace.yaml", "packages: ['shop']\n");
		const result = await run(
			"shop",
			"--framework",
			"nuxt",
			"--package-manager",
			"pnpm",
			"--json",
			...args,
		);
		expect(document(result).manual).toContain("pnpm-workspace.yaml");
		expect(await readdir(join(dir, "shop"))).not.toContain(
			"pnpm-workspace.yaml",
		);
		expect(await read("pnpm-workspace.yaml")).toBe("packages: ['shop']\n");
	});

	it.skipIf(process.platform === "win32")(
		"leaves a linked manifest untouched",
		async () => {
			const original = JSON.stringify({ dependencies: nuxt });
			await put("shared.json", original);
			await symlink("shared.json", join(dir, "package.json"));
			const result = await run("--json", ...args);
			expect(document(result).manual).toContain("package.json");
			expect(await read("shared.json")).toBe(original);
		},
	);
});

describe("init", () => {
	it.each(["-dh", "-hd", "-yh", "-vy", "-ydv"])(
		"does no work for grouped help or version flags %s",
		async (flags) => {
			const result = await run(
				"sample",
				"--framework",
				"hono",
				"--no-install",
				"--yes",
				"--json",
				flags,
			);
			expect(result.code).toBe(0);
			if (flags.includes("h")) expect(document(result).path).toEqual(["init"]);
			else expect(document(result).version).toEqual(expect.any(String));
			expect(await snapshot()).toEqual({});
		},
	);
	it.each([
		"null",
		"{",
		"[]",
		'{"name":42}',
		'{"packageManager":2}',
		'{"dependencies":{"hono":false}}',
	])("stops before writing for a malformed manifest %s", async (text) => {
		await put("package.json", text);
		const result = await run(
			"--framework",
			"hono",
			"--no-install",
			"--yes",
			"--json",
		);
		expect(result.code).toBe(1);
		expect(failure(result).reason).toBe("invalid_manifest");
		expect(await snapshot()).toEqual({ "package.json": text });
	});
	it("keeps directory changes separate from failed install arguments in JSON", async () => {
		if (process.platform === "win32") {
			await put("bin/npm.cmd", "@echo off\r\nexit /b 42\r\n");
		} else {
			await put("bin/npm", "#!/bin/sh\nexit 42\n");
			await chmod(join(dir, "bin/npm"), 0o755);
		}
		vi.stubEnv("PATH", join(dir, "bin"));
		const result = await run(
			"demo",
			"--framework",
			"hono",
			"--package-manager",
			"npm",
			"--no-migrate",
			"--yes",
			"--json",
		);
		expect(result.code).toBe(1);
		expect(JSON.parse(result.stderr)).toMatchObject({
			reason: "install_failed",
			data: { exitCode: 42 },
			next: [
				{ argv: ["cd", relative(process.cwd(), join(dir, "demo"))] },
				{ argv: ["npm", "install"] },
			],
		});
		expect(await read("demo/package.json")).toContain("hono");
	});

	it("writes the Next.js route and the billing file", async () => {
		await nextApp();

		expect((await run("--yes", "--no-install")).code).toBe(0);

		const route = await read("app/api/billing/[...all]/route.ts");
		expect(route).toContain(
			'import { billing } from "../../../../lib/billing";',
		);
		expect(route).toContain("export const POST = billing.handler;");
		const billing = await read("lib/billing.ts");
		expect(billing).toContain("export const billing = createSenly({");
		expect(billing).toContain('version: "2026-12-27",');
		expect(billing).toContain('appName: "Acme Shop",');
		expect(billing).toContain('basePath: "/api/billing",');
		expect(billing).toContain(
			'testClocks: process.env.NODE_ENV === "development",',
		);
		expect(billing).not.toContain("cloudflare");
	});

	it("prints only the billing file path on stdout and the receipts on stderr", async () => {
		await nextApp();

		const result = await run("--yes", "--no-install");

		expect(result.code).toBe(0);
		expect(result.stdout).toBe("lib/billing.ts\n");
		const text = stripVTControlCharacters(result.stderr);
		expect(text).toMatch(/✓ Created\s+lib\/billing\.ts/);
		expect(text).toMatch(/✓ Created\s+\.env \(/);
		expect(text).toContain("Billing is mounted at /api/billing");
		expect(text).not.toMatch(/\bsuccess/i);
		expect(text).not.toContain("!\n");
	});

	it("appends the missing env keys with a generated webhook secret", async () => {
		await nextApp();

		const result = await run("--yes", "--no-install");
		expect(result.code).toBe(0);

		const env = await read(".env");
		expect(env).toMatch(/^SENLY_SECRET=[0-9a-f]{64}$/m);
		expect(env).toMatch(/^DATABASE_URL=$/m);
		expect(env).toMatch(/^REDIS_URL=redis:\/\/localhost:6379$/m);
		expect(env).toMatch(/^# DARAJA_CONSUMER_KEY=$/m);
		expect(env).toMatch(/^# DARAJA_BUSINESS_SHORT_CODE=174379$/m);
		expect(env).not.toMatch(/^DARAJA_/m);
		expect(env).toMatch(/^# DARAJA_C2B_ENABLED=$/m);
		expect(env).toMatch(/^# DARAJA_C2B_VERIFICATION=$/m);
		expect(env).not.toContain("DARAJA_PULL_");
		expect(env).toMatch(/^# PAYSTACK_SECRET_KEY=$/m);
		expect(env).toMatch(/^# PAYSTACK_INTEGRATION_ID=$/m);
		expect(env).toMatch(/^# PAYSTACK_WEBHOOK_SECRET=$/m);
		expect(env).toMatch(/^# PAYSTACK_CALLBACK_URL=$/m);
		expect(env).not.toMatch(/^PAYSTACK_/m);
		expect(printed(result)).toContain("Fill in DATABASE_URL");
	});

	it("changes nothing on a re-run", async () => {
		await nextApp();
		await run("--yes", "--no-install");
		const first = await snapshot();

		const result = await run("--yes", "--no-install");

		expect(result.code).toBe(0);
		expect(await snapshot()).toEqual(first);
		expect(printed(result)).toContain("Already set up");
	});

	it("keeps the values already in .env", async () => {
		await nextApp();
		await put(
			".env",
			"DATABASE_URL=postgres://me@db:5432/shop\nSENLY_SECRET=keep-me\n",
		);

		expect((await run("--yes", "--no-install")).code).toBe(0);

		const env = await read(".env");
		expect(
			env.startsWith(
				"DATABASE_URL=postgres://me@db:5432/shop\nSENLY_SECRET=keep-me\n",
			),
		).toBe(true);
		expect(env.match(/^DATABASE_URL=/gm)).toHaveLength(1);
		expect(env.match(/^SENLY_SECRET=/gm)).toHaveLength(1);
		expect(env).toContain("REDIS_URL=");
	});

	it("writes src/index.ts for a Hono app", async () => {
		await app({ hono: "4.0.0" });
		await put("tsconfig.json", "{}\n");
		await mkdir(join(dir, "src"));

		expect((await run("--yes", "--no-install")).code).toBe(0);

		const index = await read("src/index.ts");
		expect(index).toContain('import { billing } from "./billing";');
		expect(index).toContain(
			'app.all("/api/billing/*", (c) => billing.handler(c.req.raw, c.env));',
		);
		expect(await read("src/billing.ts")).toContain("createSenly");
	});

	it("mounts billing in an existing Hono entry file", async () => {
		await app({ hono: "4.0.0" });
		await put("tsconfig.json", "{}\n");
		await put(
			"src/index.ts",
			`import { Hono } from "hono";\n\nconst app = new Hono();\n\napp.get("/", (c) => c.text("Hello Hono!"));\n\nexport default app;\n`,
		);

		expect((await run("--yes", "--no-install")).code).toBe(0);

		expect(await read("src/index.ts")).toBe(
			`import { Hono } from "hono";\nimport { billing } from "./billing";\n\nconst app = new Hono();\napp.all("/api/billing/*", (c) => billing.handler(c.req.raw, c.env));\n\napp.get("/", (c) => c.text("Hello Hono!"));\n\nexport default app;\n`,
		);
	});

	it("leaves an Express entry file it can't place the route in alone", async () => {
		await app({ express: "5.0.0" });
		await put("tsconfig.json", "{}\n");
		const entry = `import { createApp } from "./app";\n\ncreateApp().listen(3000);\n`;
		await put("src/index.ts", entry);

		const result = await run("--yes", "--no-install");

		expect(result.code).toBe(0);
		expect(await read("src/index.ts")).toBe(entry);
		expect(printed(result)).toContain("src/index.ts exists");
		expect(printed(result)).toContain("getRequestListener(billing.handler)");
	});

	it("warns about a hand edit in the --json result, not on stdout alone", async () => {
		await app({ express: "5.0.0" });
		await put("tsconfig.json", "{}\n");
		await put("src/index.ts", `createApp().listen(3000);\n`);

		const result = await run("--yes", "--no-install", "--json");

		expect(result.code).toBe(0);
		expect(document(result).manual).toEqual(["src/index.ts"]);
		expect(document(result).warnings).toContainEqual({
			reason: "manual_edit_needed",
			message: "src/index.ts exists, so add billing to it by hand.",
		});
	});

	it("adds the dev tunnel plugin and its env keys with --tunnel", async () => {
		await nextApp();
		await run("--yes", "--no-install");

		expect((await run("--yes", "--no-install", "--tunnel")).code).toBe(0);

		const billing = await read("lib/billing.ts");
		expect(billing).toContain(
			'import { cloudflare } from "@senly/core/plugins";',
		);
		expect(billing).toContain("plugins: [cloudflare()],");
		const env = await read(".env");
		for (const key of [
			"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
			"SENLY_TUNNEL_CLOUDFLARE_TOKEN",
			"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME",
		]) {
			expect(env).toMatch(new RegExp(`^${key}=$`, "m"));
		}
	});

	it("uses an existing billing file instead of writing a second one", async () => {
		await nextApp();
		await put(
			"src/billing.ts",
			`import { createSenly } from "@senly/core";\nexport const billing = createSenly({} as never);\n`,
		);

		expect((await run("--yes", "--no-install")).code).toBe(0);

		await expect(read("lib/billing.ts")).rejects.toThrow();
		expect(await read("app/api/billing/[...all]/route.ts")).toContain(
			'from "../../../../src/billing";',
		);
	});

	it("still lists the billing file's packages on a re-run after --no-install", async () => {
		await nextApp();
		await run("--yes", "--no-install");

		const result = await run("--yes", "--no-install", "--json");

		expect(result.code).toBe(0);
		expect(document(result).install).toEqual({
			command: `npm install ${PACKAGES} @senly/react && npm install -D @types/pg`,
			ran: false,
		});
	});

	it("leaves out @types/pg for JavaScript apps and apps that already have it", async () => {
		await app({ hono: "4.0.0" });
		const javascript = await run("--yes", "--no-install", "--json");
		expect(document(javascript).install.command).toBe(
			`npm install ${PACKAGES}`,
		);

		await put("tsconfig.json", "{}\n");
		await put(
			"package.json",
			`${JSON.stringify({ name: "acme-shop", dependencies: { hono: "4.0.0" }, devDependencies: { "@types/pg": "8.0.0" } })}\n`,
		);
		const typed = await run("--yes", "--no-install", "--json");
		expect(document(typed).install.command).toBe(`npm install ${PACKAGES}`);
	});

	it("leaves out @types/pg for TypeScript apps on MySQL", async () => {
		await nextApp();

		const result = await run(
			"--yes",
			"--no-install",
			"--json",
			"--dialect",
			"mysql",
		);

		expect(document(result).install.command).toBe(
			"npm install @senly/core @senly/schema bullmq @senly/redis ioredis mysql2 @senly/react",
		);
	});

	it("uses the billing file --config points at", async () => {
		await nextApp();
		await put(
			"src/server/billing.ts",
			`import { createSenly } from "@senly/core";\nexport const billing = createSenly({} as never);\n`,
		);

		const result = await run(
			"--yes",
			"--no-install",
			"--json",
			"--config",
			"src/server/billing.ts",
		);

		expect(result.code).toBe(0);
		await expect(read("lib/billing.ts")).rejects.toThrow();
		expect(await read("app/api/billing/[...all]/route.ts")).toContain(
			'from "../../../../src/server/billing";',
		);
		expect(document(result).billing).toBe("src/server/billing.ts");
		expect(commands(result)).toContain(
			"npx @senly/cli migrate --config src/server/billing.ts",
		);
	});

	it("writes a new billing file where --config points", async () => {
		await nextApp();

		const result = await run(
			"--yes",
			"--no-install",
			"--config",
			"server/billing.ts",
		);

		expect(result.code).toBe(0);
		expect(await read("server/billing.ts")).toContain("createSenly");
		await expect(read("lib/billing.ts")).rejects.toThrow();
	});

	it("keeps a framework retry in preview mode in the original folder", async () => {
		await app({});
		const result = await run(
			"--dry-run",
			"--no-install",
			"--no-migrate",
			"--json",
		);
		const retry = failure(result).next[0].argv;
		expect(retry).toEqual(
			expect.arrayContaining([
				"--cwd",
				dir,
				"--dry-run",
				"--no-install",
				"--no-migrate",
			]),
		);
		expect(retry).not.toContain("--yes");
	});
	it("keeps invalid framework corrections in preview mode with the same target", async () => {
		const result = await run(
			"target",
			"--framework",
			"hen",
			"--dry-run",
			"--no-install",
			"--no-migrate",
			"--json",
		);
		expect(failure(result).next[0].argv).toEqual(
			expect.arrayContaining([
				"target",
				"--dry-run",
				"--no-install",
				"--no-migrate",
				dir,
			]),
		);
	});
	it("previews a starter and its dependencies without creating the folder", async () => {
		const result = await run(
			"demo",
			"--framework",
			"hono",
			"--dry-run",
			"--json",
		);
		expect(result.code).toBe(0);
		expect(document(result)).toMatchObject({
			outcome: "planned",
			install: { ran: false },
			files: [],
		});
		expect(document(result).changes).not.toContainEqual(
			expect.objectContaining({ status: "update" }),
		);
		expect(document(result).changes).toContainEqual({
			path: "package.json",
			status: "create",
		});
		expect(await snapshot()).toEqual({});
	});
	it("needs --framework when it can't detect one and can't ask", async () => {
		await app({});

		const result = await run("--yes", "--json", "--no-install");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		const error = failure(result);
		expect(error).toMatchObject({
			status: "action_required",
			reason: "missing_framework",
			data: { option: "--framework" },
		});
		expect(error.message).toContain("--framework");
		expect(error.next[0].command).toContain("--framework");
	});

	it("names --yes and leaves the app alone when it can't ask", async () => {
		await nextApp();

		const result = await run("--json", "--no-install");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		const error = failure(result);
		expect(error).toMatchObject({
			status: "action_required",
			reason: "confirmation_required",
			data: { option: "--yes" },
		});
		expect(error.next[0].command).toContain("--yes");
		expect(
			error.data.effects.write.map((file: { path: string }) => file.path),
		).toEqual(expect.arrayContaining(["lib/billing.ts", ".env"]));
		await expect(read("lib/billing.ts")).rejects.toThrow();
	});

	it("fails the same way in human mode, on stderr only", async () => {
		await nextApp();

		const result = await run("--no-install");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		const text = stripVTControlCharacters(result.stderr);
		expect(text).toContain(
			"✗ Can't write files without --yes in non-interactive mode.",
		);
		expect(text).toContain("Pass --yes, then run:");
		expect(text).toMatch(/\n {4}npx @senly\/cli init .* --yes\n/);
	});

	it("fails with the --framework error on a terminal under --non-interactive", async () => {
		await app({});

		const result = await runWith(
			{ terminal: true },
			"--non-interactive",
			"--no-install",
			"--yes",
		);

		expect(result.code).toBe(2);
		expect(stripVTControlCharacters(result.stderr)).toContain(
			"Can't set up Senly without --framework in non-interactive mode.",
		);
	});

	it("reports what it did in --json", async () => {
		await app({ elysia: "1.0.0" });
		await put("tsconfig.json", "{}\n");
		await mkdir(join(dir, "src"));

		const result = await run("--yes", "--json", "--no-install");

		expect(result.code).toBe(0);
		expect(result.stderr).not.toContain("{");
		const body = document(result);
		expect(body.framework).toBe("elysia");
		expect(body.outcome).toBe("created");
		expect(body.files).toEqual([
			"src/billing.ts",
			"src/index.ts",
			".gitignore",
			"AGENTS.md",
			".env.example",
			".env",
		]);
		expect(body.install).toEqual({
			command:
				"npm install @senly/core @senly/schema bullmq @senly/redis ioredis pg && npm install -D @types/pg",
			ran: false,
		});
		expect(commands(result)).toEqual([
			"npm install @senly/core @senly/schema bullmq @senly/redis ioredis pg",
			"npm install -D @types/pg",
			"npx @senly/cli migrate",
			"npx @senly/cli agents",
		]);
		expect(body.next[2]).toEqual({
			command: "npx @senly/cli migrate",
			argv: ["npx", "@senly/cli", "migrate"],
			when: "Create the billing tables",
		});
		expect(body).not.toHaveProperty("ok");
		expect(body).not.toHaveProperty("data");
	});

	it("never prints .env values, new or existing", async () => {
		await nextApp();
		await put(".env", "A=1\nLIVE_API_KEY=sk_live_abc123\n");

		const human = printed(await run("--yes", "--no-install"));
		const json = printed(
			await run("--yes", "--no-install", "--json", "--tunnel"),
		);

		const secret = /^SENLY_SECRET=(.+)$/m.exec(await read(".env"))?.[1];
		expect(secret).toMatch(/^[0-9a-f]{64}$/);
		for (const text of [human, json]) {
			expect(text).not.toContain(secret);
			expect(text).not.toContain("sk_live_abc123");
		}
		expect(human).toContain("SENLY_SECRET");
	});

	it("prints the install command when --no-install skips it", async () => {
		await nextApp();
		await put("bun.lock", "");

		for (let pass = 0; pass < 2; pass += 1) {
			const result = await run("--yes", "--no-install");
			expect(result.code).toBe(0);
			expect(printed(result)).toContain("Install the Senly packages:");
			expect(printed(result)).toContain(
				"bun add @senly/core @senly/schema bullmq @senly/redis ioredis pg",
			);
		}
	});

	it("adds tunnel keys to an existing Senly .env without a second header", async () => {
		await nextApp();
		await run("--yes", "--no-install");

		expect((await run("--yes", "--no-install", "--tunnel")).code).toBe(0);

		const env = await read(".env");
		expect(env.match(/^# Senly$/gm)).toHaveLength(1);
		expect(env).toMatch(/^SENLY_TUNNEL_CLOUDFLARE_TOKEN=$/m);
	});

	it("reports keys that are still empty when everything is set up", async () => {
		await nextApp();
		await run("--yes", "--no-install");

		const human = await run("--yes", "--no-install");
		expect(human.code).toBe(0);
		expect(printed(human)).toContain("DATABASE_URL");
		const result = await run("--yes", "--no-install", "--json");
		expect(result.code).toBe(0);
		const body = document(result);
		expect(body.outcome).toBe("unchanged");
		expect(body.files).toEqual([]);
		expect(body.env.empty).toEqual(["DATABASE_URL"]);
		expect(
			body.changes.filter(
				(change: { status: string }) => change.status !== "unchanged",
			),
		).toEqual([]);
	});

	it("writes and prints commands with the project's package runner", async () => {
		await nextApp();
		await put("pnpm-lock.yaml", "");

		const human = await run("--yes", "--no-install");
		expect(human.code).toBe(0);
		expect(printed(human)).toContain("pnpm dlx @senly/cli migrate");
		expect(printed(human)).not.toContain("npx @senly/cli");

		const result = await run("--yes", "--no-install", "--json");
		expect(commands(result)).toEqual([
			"pnpm add @senly/core @senly/schema bullmq @senly/redis ioredis pg @senly/react",
			"pnpm add -D @types/pg",
			"pnpm dlx @senly/cli migrate",
			"pnpm dlx @senly/cli agents",
		]);

		await rm(join(dir, "package.json"));
		await app({});
		const missing = await run("--yes", "--json", "--no-install");
		expect(missing.code).toBe(2);
		expect(failure(missing).next[0].command).toMatch(
			/^pnpm dlx @senly\/cli init /,
		);
	});

	it("keeps --config in the migrate step unless discovery would find that file first", async () => {
		await nextApp();
		const billing = `import { createSenly } from "@senly/core";\nexport const billing = createSenly({} as never);\n`;
		await put("src/billing.ts", billing);
		await put("lib/billing.ts", billing);

		const migrateStep = (result: CliRun): string | undefined =>
			document(result).next.find(
				(step: { when: string }) => step.when === "Create the billing tables",
			)?.command;

		expect(
			migrateStep(
				await run(
					"--yes",
					"--no-install",
					"--json",
					"--config",
					"lib/billing.ts",
				),
			),
		).toBe("npx @senly/cli migrate --config lib/billing.ts");

		expect(
			migrateStep(
				await run(
					"--yes",
					"--no-install",
					"--json",
					"--config",
					"src/billing.ts",
				),
			),
		).toBe("npx @senly/cli migrate");
	});

	it.each([
		["next", { next: "16.0.0" }, 3000],
		["sveltekit", { "@sveltejs/kit": "2.0.0" }, 5173],
		["astro", { astro: "5.0.0" }, 4321],
		["hono", { hono: "4.0.0" }, 3000],
	] as const)(
		"points SENLY_URL at the %s dev server",
		async (_, deps, port) => {
			await app(deps);

			expect((await run("--yes", "--no-install")).code).toBe(0);

			expect(await read(".env")).toMatch(
				new RegExp(`^SENLY_URL=http://localhost:${port}$`, "m"),
			);
		},
	);

	it("keeps a SENLY_URL that is already set", async () => {
		await nextApp();
		await put(".env", "SENLY_URL=https://shop.example\n");

		expect((await run("--yes", "--no-install")).code).toBe(0);

		expect((await read(".env")).match(/^SENLY_URL=/gm)).toHaveLength(1);
	});

	it("adds no SENLY_URL when the app already sets a URL alias", async () => {
		await app({ astro: "5.0.0" });
		await put(".env", "PUBLIC_SENLY_URL=https://shop.example\n");

		expect((await run("--yes", "--no-install")).code).toBe(0);

		expect(await read(".env")).not.toMatch(/^SENLY_URL=/m);
	});

	it.each(["--no-install", "--no-migrate"])(
		"describes %s in its help",
		async (flag) => {
			const result = await runMain(["init", "--help"]);

			expect(result.code).toBe(0);
			const row = stripVTControlCharacters(result.stdout)
				.split("\n")
				.map((line) => line.trim())
				.find((line) => line.includes(flag));
			expect(row).toMatch(new RegExp(`${flag}\\s+[A-Z]`));
		},
	);

	it("writes a MySQL and Upstash billing file with --dialect and --redis", async () => {
		await app({ hono: "4.0.0" });
		await put("tsconfig.json", "{}\n");
		await mkdir(join(dir, "src"));

		const result = await run(
			"--dialect",
			"mysql",
			"--redis",
			"upstash",
			"--yes",
			"--no-install",
			"--json",
		);

		expect(result.code).toBe(0);
		expect(document(result)).toMatchObject({
			database: "mysql",
			redis: "upstash",
		});
		const billing = await read("src/billing.ts");
		expect(billing).toContain('from "mysql2/promise";');
		expect(billing).toContain('from "@upstash/redis";');
		expect(billing).not.toContain('from "pg";');
		const env = await read(".env");
		expect(env).toMatch(/^# MYSQL_SERVER_PUBLIC_KEY=$/m);
		expect(env).toMatch(/^UPSTASH_REDIS_REST_URL=$/m);
		expect(env).toMatch(/^UPSTASH_REDIS_REST_TOKEN=$/m);
		expect(env).toMatch(/^REDIS_URL=$/m);
		const first = await snapshot();

		const again = await run(
			"--dialect",
			"mysql",
			"--redis",
			"upstash",
			"--yes",
			"--no-install",
		);

		expect(again.code).toBe(0);
		expect(printed(again)).toContain("Already set up");
		expect(await snapshot()).toEqual(first);
	});

	it.each([
		["--dialect", "x", "unknown_dialect"],
		["--redis", "x", "unknown_redis"],
		["--agent", "claude,x", "unknown_agent"],
		["--package-manager", "x", "unknown_package_manager"],
		["--framework", "x", "unknown_framework"],
	])("refuses %s %s with a usage error", async (flag, value, reason) => {
		await nextApp();

		const result = await run(flag, value, "--yes", "--no-install", "--json");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		const error = failure(result);
		expect(error).toMatchObject({ status: "action_required", reason });
		expect(error.next[0].command).toContain(flag);
		expect(await snapshot()).not.toHaveProperty(".env");
	});

	it("reports every invalid option at once", async () => {
		await nextApp();

		const result = await run(
			"--dialect",
			"x",
			"--redis",
			"y",
			"--yes",
			"--no-install",
			"--json",
		);

		expect(result.code).toBe(2);
		const error = failure(result);
		expect(error.reason).toBe("invalid_arguments");
		expect(error.data.options).toEqual(["--dialect", "--redis"]);
		expect(error.message).toBe(
			"Can't set up Senly. 2 options have an invalid value.",
		);
	});

	it("fails an unknown option with one suggestion and no usage dump", async () => {
		const result = await run("--frameworks", "next");

		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		const text = stripVTControlCharacters(result.stderr);
		expect(text).toContain(
			"Unknown option --frameworks for npx @senly/cli init.",
		);
		expect(text.match(/Did you mean/g)).toHaveLength(1);
		expect(text).toContain("--framework");
		expect(text).not.toContain("Options");
	});

	it("writes the coding agent files with --agent", async () => {
		await nextApp();

		const result = await run(
			"--agent",
			"claude",
			"--yes",
			"--no-install",
			"--json",
		);

		expect(result.code).toBe(0);
		expect(await read("CLAUDE.md")).toContain("Senly");
		expect(await read(".claude/skills/senly/SKILL.md")).toContain("Senly");
		expect(JSON.parse(await read("senly.json"))).toEqual({
			agents: ["claude"],
		});
		expect(document(result).agents).toEqual([
			"CLAUDE.md",
			".claude/skills/senly/SKILL.md",
			"senly.json",
		]);
		expect(commands(result)).not.toContain("npx @senly/cli agents");
	});

	it("lists what it detected and sets up the agents it finds with --yes", async () => {
		await app({ hono: "4.0.0", mysql2: "3.0.0" });
		await put("AGENTS.md", "# Rules\n");

		const result = await run("--yes", "--no-install");

		expect(result.code).toBe(0);
		const text = printed(result);
		expect(text).toContain("MySQL");
		expect(text).toContain("Codex");
		expect(text).toContain("not detected");
		expect(await read("AGENTS.md")).toContain("Senly");
		expect(await read("billing.js")).toContain('from "mysql2/promise";');
	});

	it("keeps the saved agent order, so a re-run changes nothing", async () => {
		await nextApp();

		expect(
			(await run("--agent", "codex,claude", "--yes", "--no-install")).code,
		).toBe(0);
		expect(JSON.parse(await read("senly.json"))).toEqual({
			agents: ["codex", "claude"],
		});
		const first = await snapshot();

		const result = await run("--yes", "--no-install");

		expect(result.code).toBe(0);
		expect(printed(result)).toContain("Already set up");
		expect(await snapshot()).toEqual(first);
	});

	it("puts every answer in the fix command when it can't confirm", async () => {
		await app({ hono: "4.0.0" });
		await mkdir(join(dir, "src"));

		const result = await run(
			"--dialect",
			"mysql",
			"--redis",
			"upstash",
			"--no-migrate",
			"--json",
		);

		expect(result.code).toBe(2);
		const error = failure(result);
		expect(error.reason).toBe("confirmation_required");
		expect(error.next[0].command).toBe(
			`npx @senly/cli init --cwd ${dir} --framework hono --package-manager npm --agent "" --dialect mysql --redis upstash --no-migrate --yes`,
		);
	});

	it("uses the package manager that launched it when there's no lockfile", async () => {
		vi.stubEnv("npm_config_user_agent", "bun/1.2.0 npm/? node/v22.0.0");
		await nextApp();

		const result = await run("--yes", "--no-install");

		expect(result.code).toBe(0);
		const text = printed(result);
		expect(text).toMatch(/Package manager\s+not detected/);
		expect(text).toContain(
			"bun add @senly/core @senly/schema bullmq @senly/redis ioredis pg",
		);
		expect(text).toContain("bunx @senly/cli migrate");

		vi.stubEnv("npm_config_user_agent", undefined);
		const again = await run("--yes", "--no-install");
		expect(again.code).toBe(0);
		expect(printed(again)).toContain(
			"npm install @senly/core @senly/schema bullmq @senly/redis ioredis pg",
		);
	});

	it("installs with --package-manager over the lockfile", async () => {
		await nextApp();
		await put("bun.lock", "");

		const result = await run(
			"--package-manager",
			"pnpm",
			"--yes",
			"--no-install",
		);

		expect(result.code).toBe(0);
		const text = printed(result);
		expect(text).toContain(
			"pnpm add @senly/core @senly/schema bullmq @senly/redis ioredis pg",
		);
		expect(text).toContain("pnpm dlx @senly/cli migrate");
	});

	describe("with a terminal", () => {
		const FLAGS = [
			"--package-manager",
			"npm",
			"--dialect",
			"postgres",
			"--redis",
			"ioredis",
			"--agent",
			"claude",
			"--no-install",
		];

		beforeEach(async () => {
			await app({ hono: "4.0.0" });
			await mkdir(join(dir, "src"));
			await put(".env", "DATABASE_URL=postgres://localhost:5432/app\n");
		});

		it.each([".env", "package.json", "src/billing.js"])(
			"preserves changes to %s made while awaiting approval",
			async (path) => {
				const { prompts } = fakePrompts(["continue"]);
				const before = await snapshot();
				const changed = path === "package.json" ? "{}" : "CUSTOM=keep-me\n";
				prompts.confirm = async () => {
					await put(path, changed);
					return true;
				};
				const result = await runWith(
					{ terminal: true, prompts },
					...FLAGS,
					"--no-tunnel",
					"--no-migrate",
				);
				expect(result.code).toBe(1);
				expect(printed(result)).toContain("project file changed");
				expect(await snapshot()).toEqual({ ...before, [path]: changed });
			},
		);
		it("resumes a blank URL privately and respects --no-tunnel", async () => {
			await put(".env", "DATABASE_URL=\n");
			const url = "postgres://demo:test-password@localhost/app";
			const { prompts, asked } = fakePrompts([url, "continue", true]);
			const result = await runWith(
				{ terminal: true, prompts },
				...FLAGS,
				"--no-migrate",
				"--no-tunnel",
			);
			expect(result.code).toBe(0);
			expect(asked.map((item) => item.kind)).toEqual([
				"password",
				"select",
				"confirm",
			]);
			expect(await read(".env")).toContain("DATABASE_URL=" + url);
			expect(printed(result)).not.toContain("test-password");
		});

		it("doesn't offer the migration when --no-install left its packages out", async () => {
			const { prompts, asked } = fakePrompts([false, "continue", true]);

			const result = await runWith({ terminal: true, prompts }, ...FLAGS);

			expect(result.code).toBe(0);
			expect(asked.map((question) => question.message)).toEqual([
				"Add Cloudflare for Studio and HTTPS payment callbacks?",
				"Review setup",
				expect.stringMatching(/^Write \d+ files\?$/),
			]);
			const text = printed(result);
			expect(text).toContain("Skipped the migration until @senly/core");
			expect(text).toContain("npx @senly/cli migrate");
		});

		it("records the stack it resolved, and a declined write as cancelled", async () => {
			const sent: CliCommandProperties[] = [];
			const telemetry: CliTelemetry = {
				shouldShowNotice: async () => false,
				markNoticeShown: async () => {},
				send: async (properties) => {
					sent.push(properties);
				},
			};
			const { prompts } = fakePrompts([false, "continue", false]);

			const result = await runWith(
				{ terminal: true, prompts, telemetry },
				...FLAGS,
			);

			expect(result.code).toBe(0);
			expect(result.stdout).toBe("");
			expect(stripVTControlCharacters(result.stderr)).toContain(
				"Nothing was written.",
			);
			await expect(read("src/billing.ts")).rejects.toThrow();
			expect(sent).toEqual([
				expect.objectContaining({
					command: "init",
					flags: [
						"cwd",
						"package-manager",
						"dialect",
						"redis",
						"agent",
						"install",
					],
					framework: "hono",
					packageManager: "npm",
					database: "postgres",
					redis: "ioredis",
					agents: ["claude"],
					outcome: "cancelled",
				}),
			]);
		});

		it("cancels with exit 130 when a prompt is canceled", async () => {
			const { prompts } = fakePrompts();
			const canceling: Prompts = {
				...prompts,
				confirm: async () => {
					throw canceled("Nothing was written.");
				},
			};

			const result = await runWith(
				{ terminal: true, prompts: canceling },
				...FLAGS,
			);

			expect(result.code).toBe(130);
			expect(stripVTControlCharacters(result.stderr)).toContain(
				"Canceled. Nothing was written.",
			);
			await expect(read("src/billing.ts")).rejects.toThrow();
		});

		it("does not print a headless rerun command after interactive prompts", async () => {
			await rm(join(dir, ".env"));
			const { prompts } = fakePrompts(["", false, "continue", true]);

			const result = await runWith({ terminal: true, prompts }, ...FLAGS);

			expect(result.code).toBe(0);
			expect(result.stdout).toBe("");
			expect(printed(result)).toMatch(/Billing file\s+src\/billing.js/);
			expect(printed(result)).toContain("Finished in");
			expect(printed(result)).toContain("Next steps");
			const text = stripVTControlCharacters(result.stderr);
			expect(text).not.toContain("Run this again without prompts");
		});

		it("asks nothing when --yes answers", async () => {
			const { prompts, asked } = fakePrompts();

			const result = await runWith(
				{ terminal: true, prompts },
				...FLAGS,
				"--yes",
			);

			expect(result.code).toBe(0);
			expect(asked).toEqual([]);
			expect(printed(result)).not.toContain("Run this again without prompts");
		});

		it("names the option that answers each question", async () => {
			await rm(join(dir, ".env"));
			const options: string[] = [];
			const { prompts } = fakePrompts([
				"postgres",
				"",
				"ioredis",
				false,
				[],
				"continue",
				true,
			]);
			const recording: Prompts = {
				confirm: (input) => {
					options.push(input.option);
					return prompts.confirm(input);
				},
				select: (input) => {
					options.push(input.option);
					return prompts.select(input);
				},
				autocomplete: (input) => {
					options.push(input.option);
					return prompts.autocomplete(input);
				},
				multiselect: (input) => {
					options.push(input.option);
					return prompts.multiselect(input);
				},
				text: (input) => {
					options.push(input.option);
					return prompts.text(input);
				},
				password: (input) => {
					options.push(input.option);
					return prompts.password(input);
				},
			};

			const result = await runWith(
				{ terminal: true, prompts: recording },
				"--package-manager",
				"npm",
				"--no-install",
			);

			expect(result.code).toBe(0);
			expect(options).toEqual([
				"--dialect",
				"DATABASE_URL",
				"--redis",
				"--tunnel",
				"--agent",
				"--yes",
				"--yes",
			]);
			expect(stripVTControlCharacters(result.stderr)).not.toContain(
				"Run this again without prompts",
			);
		});

		it("uses searchable autocomplete with a scrolling window of 7 for framework lists", async () => {
			const shown: { message: string; maxItems?: number }[] = [];
			const { prompts } = fakePrompts(["my-app"]);
			const stopping: Prompts = {
				...prompts,
				autocomplete: async ({ message, maxItems }) => {
					shown.push({ message, maxItems });
					throw new Error("stop after the framework question");
				},
			};
			await rm(join(dir, "package.json"));
			const args = ["--package-manager", "npm"];

			expect(
				(await runWith({ terminal: true, prompts: stopping }, ...args)).code,
			).toBe(1);
			await app({});
			expect(
				(await runWith({ terminal: true, prompts: stopping }, ...args)).code,
			).toBe(1);

			expect(shown).toEqual([
				{ message: "Framework for the new app", maxItems: 7 },
				{ message: "Which framework does this app use?", maxItems: 7 },
			]);
		});

		it("shows hints on framework choices and marks the active package manager as current", async () => {
			vi.stubEnv("npm_config_user_agent", "bun/1.4.0 npm/? node/v24.0.0");
			await rm(join(dir, "package.json"));
			const autocompletes: {
				message: string;
				options: { value: string; label?: string; hint?: string }[];
			}[] = [];
			const selects: {
				message: string;
				options: { value: string; label?: string; hint?: string }[];
			}[] = [];
			const { prompts } = fakePrompts(["shop", "next", "bun"]);
			const inspecting: Prompts = {
				...prompts,
				autocomplete: async (input) => {
					autocompletes.push({
						message: input.message,
						options: input.options,
					});
					return prompts.autocomplete(input);
				},
				select: async (input) => {
					selects.push({ message: input.message, options: input.options });
					throw new Error("stop after package manager");
				},
			};

			await runWith({ terminal: true, prompts: inspecting });

			const frameworkPrompt = autocompletes[0];
			expect(frameworkPrompt?.message).toBe("Framework for the new app");
			expect(
				frameworkPrompt?.options.find((o) => o.value === "next")?.hint,
			).toContain("App Router");
			const pmPrompt = selects[0];
			expect(pmPrompt?.message).toBe(
				"Which package manager would you like to use?",
			);
			expect(pmPrompt?.options.find((o) => o.value === "bun")?.hint).toBe(
				"current",
			);
			expect(
				pmPrompt?.options.find((o) => o.value === "npm")?.hint,
			).toBeUndefined();
		});

		it("recovers interactively when the chosen folder already has files", async () => {
			await rm(join(dir, "package.json"));
			await put("shop/keep.txt", "mine");
			const { prompts } = fakePrompts([
				"shop",
				"different",
				"shop-two",
				"next",
				"npm",
				"postgres",
				"",
				"ioredis",
				false,
				[],
				false,
				"continue",
			]);

			const result = await runWith(
				{ terminal: true, prompts },
				"--no-install",
				"--no-migrate",
			);

			expect(result.code).toBe(0);
			expect(await read("shop/keep.txt")).toBe("mine");
			expect(JSON.parse(await read("shop-two/package.json"))).toMatchObject({
				name: "shop-two",
			});
			expect(await read("shop-two/lib/billing.ts")).toContain("createSenly");
		});

		it("rebuilds the starter from reviewed answers and never prints the database URL", async () => {
			const { prompts } = fakePrompts([
				"hono",
				"bun",
				"postgres",
				"postgres://test:hide-this@localhost/app",
				"ioredis",
				false,
				[],
				"edit",
				"Framework",
				"next",
				"edit",
				"Database",
				"mysql",
				"",
				"continue",
			]);
			const result = await runWith(
				{ terminal: true, prompts },
				"changed",
				"--no-git",
				"--no-install",
				"--no-migrate",
			);
			expect(result.code).toBe(0);
			expect(printed(result)).not.toContain("hide-this");
			const manifest = JSON.parse(await read("changed/package.json"));
			expect(manifest.dependencies.next).toBeDefined();
			expect(manifest.dependencies.mysql2).toBeDefined();
			expect(await read("changed/.env")).not.toContain("hide-this");
		});

		it("leaves the project untouched when canceled at review", async () => {
			const { prompts } = fakePrompts([
				"postgres",
				"",
				"ioredis",
				false,
				[],
				"cancel",
			]);
			const before = await snapshot();
			const result = await runWith(
				{ terminal: true, prompts },
				"fresh",
				"--framework",
				"hono",
				"--package-manager",
				"bun",
				"--no-git",
			);
			expect(result.code).toBe(130);
			expect(await snapshot()).toEqual(before);
		});

		it("shows redacted logs and retries installation without rewriting the app", async () => {
			await put(
				"bin/npm",
				`#!/bin/sh
if [ ! -f first ]; then
 echo "API_TOKEN=secret-value" >&2
 echo "keep" > first
 echo "edited" >> src/billing.ts
 exit 1
fi
exit 0
`,
			);
			await chmod(join(dir, "bin/npm"), 0o755);
			vi.stubEnv("PATH", join(dir, "bin"));
			const { prompts } = fakePrompts([
				"postgres",
				"",
				"ioredis",
				false,
				[],
				"continue",
				"log",
				"retry",
			]);
			const result = await runWith(
				{ terminal: true, prompts },
				"recovered",
				"--framework",
				"hono",
				"--package-manager",
				"npm",
				"--no-git",
				"--no-migrate",
			);
			expect(result.code).toBe(0);
			expect(printed(result)).toContain("Install log");
			expect(printed(result)).not.toContain("secret-value");
			expect(await read("recovered/src/billing.ts")).toContain("edited");
		});

		it.each(["skip", "cancel", "change"])(
			"recovers after a failed install with %s",
			async (action) => {
				await put("bin/npm", "#!/bin/sh\nexit 1\n");
				await put("bin/pnpm", "#!/bin/sh\necho installed > receipt\n");
				for (const name of ["npm", "pnpm"])
					await chmod(join(dir, "bin", name), 0o755);
				vi.stubEnv("PATH", join(dir, "bin"));
				const { prompts } = fakePrompts([
					"postgres",
					"",
					"ioredis",
					false,
					[],
					"continue",
					action,
					"pnpm",
				]);
				const result = await runWith(
					{ terminal: true, prompts },
					"recover",
					"--framework",
					"node",
					"--package-manager",
					"npm",
					"--no-git",
					"--no-migrate",
				);
				expect(result.code).toBe(action === "cancel" ? 130 : 0);
				expect(await read("recover/src/billing.ts")).toContain("createSenly");
				if (action === "change") {
					expect(await read("recover/receipt")).toContain("installed");
					expect(printed(result)).toContain("pnpm run dev");
				} else {
					expect(printed(result)).toContain("npm install");
					expect(printed(result)).not.toContain("Billing is mounted");
				}
			},
		);
		it("resumes a missing install without touching existing billing code", async () => {
			await app({ "@senly/core": "latest", hono: "latest" });
			await put("src/billing.ts", "keep");
			await put("bin/npm", "#!/bin/sh\necho installed > receipt\n");
			await chmod(join(dir, "bin/npm"), 0o755);
			vi.stubEnv("PATH", join(dir, "bin"));
			const { prompts } = fakePrompts(["resume"]);
			const result = await runWith(
				{ terminal: true, prompts },
				"--package-manager",
				"npm",
			);
			expect(result.code).toBe(0);
			expect(await read("receipt")).toContain("installed");
			expect(await read("src/billing.ts")).toBe("keep");
		});

		it("scaffolds directly into the current empty folder when '.' is chosen with no cd next step", async () => {
			for (const entry of await readdir(dir)) {
				await rm(join(dir, entry), { recursive: true, force: true });
			}
			const { prompts } = fakePrompts([
				".",
				"hono",
				"bun",
				"postgres",
				"",
				"ioredis",
				false,
				[],
				false,
				"continue",
			]);

			const result = await runWith(
				{ terminal: true, prompts },
				"--no-install",
				"--no-migrate",
			);

			expect(result.code).toBe(0);
			expect(await read("src/billing.ts")).toContain("createSenly");
			const stderrText = stripVTControlCharacters(result.stderr);
			expect(stderrText).not.toContain("Go to the new app");
			expect(stderrText).not.toContain("not detected");
			expect(stderrText).not.toContain("Reading the project");
		});

		it("writes nothing to disk when a new-app flow is canceled during prompts", async () => {
			await rm(join(dir, "package.json"));
			const { prompts } = fakePrompts(["hono-app", "hono", "bun"]);
			const canceling: Prompts = {
				...prompts,
				select: async (input) => {
					if (input.option === "--dialect") {
						throw canceled("Nothing was written.");
					}
					return prompts.select(input);
				},
			};

			const result = await runWith(
				{ terminal: true, prompts: canceling },
				"--no-install",
				"--no-migrate",
			);

			expect(result.code).toBe(130);
			expect(await readdir(dir)).not.toContain("hono-app");
		});
	});

	describe("in a folder with no package.json", () => {
		it("creates the app, then sets up billing inside it", async () => {
			const result = await run(
				"--framework",
				"node",
				"--name",
				"shop",
				"--yes",
				"--no-install",
				"--json",
			);

			expect(result.code).toBe(0);
			const body = document(result);
			expect(body.scaffolded).toEqual({
				framework: "node",
				name: "shop",
				dir: join(dir, "shop"),
			});
			expect(body.framework).toBe("node");
			expect(commands(result)[0]).toMatch(/^cd \S*shop$/);
			expect(JSON.parse(await read("shop/package.json"))).toMatchObject({
				name: "shop",
				dependencies: {
					"@hono/node-server": expect.any(String),
					"@senly/core": expect.any(String),
					"@senly/redis": expect.any(String),
					"@senly/schema": expect.any(String),
					bullmq: expect.any(String),
					ioredis: expect.any(String),
					pg: expect.any(String),
				},
				devDependencies: {
					"@types/pg": expect.any(String),
				},
			});
			expect(body.install).toEqual({ command: "npm install", ran: false });
			expect(commands(result)).toContain("npm install");
			expect(await read("shop/.env")).toMatch(/^SENLY_SECRET=/m);
			expect(await read("shop/src/billing.ts")).toContain(
				'version: "2026-12-27",',
			);
			expect(await snapshot()).not.toHaveProperty(".env");
		});

		it("prints the receipt for the new folder on stderr, not stdout", async () => {
			const result = await run(
				"--framework",
				"node",
				"--name",
				"shop",
				"--yes",
				"--no-install",
			);

			expect(result.code).toBe(0);
			expect(stripVTControlCharacters(result.stderr)).toMatch(
				/✓ Created\s+shop\n/,
			);
			expect(result.stdout).toBe("src/billing.ts\n");
		});

		it("refuses a name whose folder already has files, with the retry command", async () => {
			await put("shop/keep.txt", "mine");

			const result = await run(
				"--framework",
				"node",
				"--name",
				"shop",
				"--yes",
				"--no-install",
				"--json",
			);

			expect(result.code).toBe(1);
			const error = failure(result);
			expect(error).toMatchObject({
				status: "error",
				reason: "file_exists",
			});
			expect(error.next[0].command).toBe(
				`npx @senly/cli init --cwd ${dir} --framework node --name shop-app --package-manager npm --no-install`,
			);
			expect(await readdir(join(dir, "shop"))).toEqual(["keep.txt"]);
		});

		it("needs --framework when it can't ask", async () => {
			const result = await run("--json");

			expect(result.code).toBe(2);
			expect(result.stdout).toBe("");
			const error = failure(result);
			expect(error.reason).toBe("missing_framework");
			expect(error.next[0].command).toBe(
				`npx @senly/cli init --cwd ${dir} --framework hono --name my-app`,
			);
			expect(await snapshot()).toEqual({});
		});

		it("asks for --yes before creating an app when it can't ask", async () => {
			const result = await run("--framework", "node", "--json");

			expect(result.code).toBe(2);
			const error = failure(result);
			expect(error.reason).toBe("confirmation_required");
			expect(error.data.effects.create).toEqual({
				framework: "node",
				name: "my-app",
				dir: join(dir, "my-app"),
			});
			expect(await snapshot()).toEqual({});
		});

		it("keeps the flags that were passed in the --framework command", async () => {
			const result = await run(
				"--name",
				"shop",
				"--dialect",
				"mysql",
				"--no-install",
				"--json",
			);

			expect(result.code).toBe(2);
			expect(failure(result).next[0].command).toBe(
				`npx @senly/cli init --cwd ${dir} --framework hono --name shop --dialect mysql --no-install`,
			);
		});

		it("refuses an invalid --name with a usage error", async () => {
			const result = await run(
				"--framework",
				"hono",
				"--name",
				"Shop Name",
				"--yes",
				"--json",
			);

			expect(result.code).toBe(2);
			const error = failure(result);
			expect(error.reason).toBe("invalid_app_name");
			expect(error.next[0].command).toContain("--name my-app");
			expect(await snapshot()).toEqual({});
		});

		it("points --framework remix at React Router", async () => {
			const result = await run("--framework", "remix", "--yes", "--json");

			expect(result.code).toBe(2);
			const error = failure(result);
			expect(error.reason).toBe("framework_not_scaffolded");
			expect(error.next[0].command).toBe(
				`npx @senly/cli init --cwd ${dir} --framework react-router --name my-app`,
			);
			expect(await snapshot()).toEqual({});
		});

		it("initializes a git repository when --git is passed", async () => {
			const result = await run(
				"--framework",
				"next",
				"--name",
				"shop",
				"--git",
				"--yes",
				"--no-install",
				"--json",
			);

			expect(result.code).toBe(0);
			expect(await readdir(join(dir, "shop"))).toContain(".git");
		});

		it("creates a new app directly from a positional [dir] argument even inside a folder with package.json", async () => {
			await app({ hono: "4.0.0" });

			const result = await run(
				"fresh-app",
				"--framework",
				"hono",
				"--yes",
				"--no-install",
				"--json",
			);

			expect(result.code).toBe(0);
			const body = document(result);
			expect(body.scaffolded).toEqual({
				framework: "hono",
				name: "fresh-app",
				dir: join(dir, "fresh-app"),
			});
			expect(await read("fresh-app/src/billing.ts")).toContain("createSenly");
			await expect(read("src/billing.ts")).rejects.toThrow();
		});

		it("scaffolds in place with positional '.' and emits no cd step", async () => {
			const result = await run(
				".",
				"--framework",
				"node",
				"--yes",
				"--no-install",
				"--json",
			);

			expect(result.code).toBe(0);
			const body = document(result);
			expect(body.scaffolded.dir).toBe(dir);
			expect(commands(result).some((cmd) => cmd.startsWith("cd "))).toBe(false);
			expect(await read("src/billing.ts")).toContain("createSenly");
		});
	});

	describe(".gitignore", () => {
		it("creates one that ignores node_modules, env files except .env.example, and .senly", async () => {
			await nextApp();

			expect((await run("--yes", "--no-install")).code).toBe(0);

			expect(await read(".gitignore")).toBe(
				"node_modules\n.env*\n!.env.example\n.env.keys*\n.senly/\n",
			);
		});

		it("appends only the missing lines, once", async () => {
			await nextApp();
			await put(".gitignore", "node_modules\n.env*\n/.senly");

			expect((await run("--yes", "--no-install")).code).toBe(0);
			const expected =
				"node_modules\n.env*\n/.senly\n!.env.example\n.env.keys*\n";
			expect(await read(".gitignore")).toBe(expected);

			const again = await run("--yes", "--no-install");
			expect(again.code).toBe(0);
			expect(await read(".gitignore")).toBe(expected);
			expect(printed(again)).toContain("Already set up");
		});

		it("leaves one alone that already has every line", async () => {
			await nextApp();
			const before = "dist\n/.env*\n!.env.example\n.env.keys*\n.senly/\n";
			await put(".gitignore", before);

			const result = await run("--yes", "--no-install", "--json");

			expect(result.code).toBe(0);
			expect(await read(".gitignore")).toBe(before);
			expect(document(result).files).not.toContain(".gitignore");
		});
	});

	describe("secret guidance", () => {
		const SETTINGS = `${JSON.stringify({ model: "opus", permissions: { allow: ["Bash(ls)"] } }, null, 2)}\n`;

		it("refuses to change an existing settings file without --yes in non-interactive mode", async () => {
			await nextApp();
			await put(".claude/settings.json", SETTINGS);
			const before = await snapshot();

			const result = await run("--agent", "claude", "--no-install", "--json");

			expect(result.code).toBe(2);
			expect(failure(result).reason).toBe("confirmation_required");
			expect(await snapshot()).toEqual(before);
		});

		it("writes the agent guards and names-only .env.example, then reports every file unchanged without touching HOME", async () => {
			await nextApp();
			await put(".claude/settings.json", SETTINGS);
			await put("AGENTS.md", "# Team notes\n\nUse tabs.\n");
			const home = await mkdtemp(join(tmpdir(), "senly-init-home-"));
			const inHome = { env: { HOME: home } };
			try {
				const args = ["--agent", "claude,cursor", "--no-install", "--yes"];
				expect((await runWith(inHome, ...args)).code).toBe(0);

				expect(JSON.parse(await read(".claude/settings.json"))).toEqual({
					model: "opus",
					permissions: {
						allow: ["Bash(ls)"],
						deny: [
							"Read(./.env)",
							"Read(./.env.*)",
							"Read(./**/.env)",
							"Read(./**/.env.*)",
						],
					},
				});
				expect(await read(".cursorignore")).toBe(".env*\n!.env.example\n");
				const agents = await read("AGENTS.md");
				expect(agents.startsWith("# Team notes\n\nUse tabs.\n")).toBe(true);
				expect(agents.match(/^## Secrets \(Senly\)$/gm)).toHaveLength(1);
				const example = await read(".env.example");
				expect(example).toMatch(/^SENLY_SECRET=$/m);
				expect(example).toMatch(/^# DARAJA_CONSUMER_KEY=$/m);
				expect(example).not.toMatch(/=\S/);
				const first = await snapshot();

				const again = await runWith(inHome, ...args, "--json");

				expect(again.code).toBe(0);
				const body = document(again);
				expect(body.outcome).toBe("unchanged");
				expect(body.changes.length).toBeGreaterThan(5);
				expect(
					body.changes.every(
						(change: { status: string }) => change.status === "unchanged",
					),
				).toBe(true);
				expect(await snapshot()).toEqual(first);
				expect(await readdir(home)).toEqual([]);
			} finally {
				await rm(home, { recursive: true, force: true });
			}
		});

		it("keeps the Senly block and the user's subsections when an agent is added later", async () => {
			await nextApp();
			await put("AGENTS.md", "# Rules\n");

			expect(
				(await run("--agent", "claude", "--yes", "--no-install")).code,
			).toBe(0);
			await put(
				"AGENTS.md",
				`${await read("AGENTS.md")}\n### Our style\n\nUse tabs.\n`,
			);
			expect(
				(await run("--agent", "codex", "--yes", "--no-install")).code,
			).toBe(0);
			const again = await run(
				"--agent",
				"codex",
				"--yes",
				"--no-install",
				"--json",
			);

			expect(again.code).toBe(0);
			expect(document(again).outcome).toBe("unchanged");
			const agents = await read("AGENTS.md");
			expect(agents).toContain("### Our style\n\nUse tabs.\n");
			expect(agents.match(/<!-- senly:start -->/g)).toHaveLength(1);
			expect(agents.match(/<!-- senly:end -->/g)).toHaveLength(1);
			expect(agents.match(/^## Secrets \(Senly\)$/gm)).toHaveLength(1);
		});

		it("keeps .env.example tracked under a SvelteKit-style .gitignore", async () => {
			await nextApp();
			await put(".gitignore", ".env\n.env.*\n!.env.example\n");

			expect((await run("--yes", "--no-install")).code).toBe(0);

			expect(await read(".gitignore")).toBe(
				".env\n.env.*\n!.env.example\n.env*\n!.env.example\n.env.keys*\n.senly/\n",
			);
			spawnSync("git", ["init", "-q"], { cwd: dir });
			const check = (path: string) =>
				spawnSync("git", ["check-ignore", "-q", path], { cwd: dir }).status;
			expect(check(".env.example")).toBe(1);
			expect(check(".env.local")).toBe(0);
		});

		it("reruns unchanged on an AGENTS.md checked out with CRLF line endings", async () => {
			await nextApp();
			await put("AGENTS.md", "# Rules\n");
			expect((await run("--yes", "--no-install")).code).toBe(0);
			await put(
				"AGENTS.md",
				(await read("AGENTS.md")).replace(/\r?\n/g, "\r\n"),
			);

			const again = await run("--yes", "--no-install", "--json");

			expect(again.code).toBe(0);
			expect(document(again).outcome).toBe("unchanged");
			expect(
				(await read("AGENTS.md")).match(/^## Secrets \(Senly\)\r$/gm),
			).toHaveLength(1);
		});

		it("shows the plan with --dry-run and writes nothing", async () => {
			await nextApp();
			const before = await snapshot();

			const result = await run(
				"--agent",
				"claude",
				"--no-install",
				"--dry-run",
				"--json",
			);

			expect(result.code).toBe(0);
			const body = document(result);
			expect(body.outcome).toBe("planned");
			expect(body.files).toEqual([]);
			expect(body.changes).toContainEqual({
				path: ".claude/settings.json",
				status: "create",
			});
			expect(await snapshot()).toEqual(before);
		});
	});

	it("marks values that came from flags in the detected rows", async () => {
		await nextApp();

		const result = await run(
			"--dialect",
			"mysql",
			"--redis",
			"upstash",
			"--package-manager",
			"pnpm",
			"--agent",
			"claude",
			"--yes",
			"--no-install",
		);

		expect(result.code).toBe(0);
		const text = printed(result);
		expect(text).toContain("MySQL (from --dialect)");
		expect(text).toContain("pnpm (from --package-manager)");
		expect(text).toContain("Claude Code (from --agent)");
		expect(text).toMatch(/Redis client\s+\S.* \(from --redis\)/);
		expect(text).toMatch(/Framework\s+Next\.js/);
	});

	describe("migration", () => {
		const BILLING = fileURLToPath(
			new URL("../fixtures/migrate-app/billing.ts", import.meta.url),
		);
		let data: string;
		let envKeys: Set<string>;
		const freshDataDir = pgliteDataDirs();

		beforeEach(async () => {
			data = await freshDataDir();
			vi.stubEnv("SENLY_FIXTURE_DATA_DIR", data);
			vi.stubEnv("SENLY_FIXTURE_BETTER_AUTH", "");
			useMigrationSteps([]);
			envKeys = new Set(Object.keys(process.env));
			await app({ hono: "4.0.0" });
			await mkdir(join(dir, "src"));
			await put(".env", "DATABASE_URL=postgres://localhost:5432/app\n");
		}, 60_000);

		afterEach(async () => {
			for (const key of Object.keys(process.env)) {
				if (!envKeys.has(key)) delete process.env[key];
			}
			vi.unstubAllEnvs();
			useShippedMigrationSteps();
			await rm(data, { recursive: true, force: true });
		}, 60_000);

		const tables = async (): Promise<string[]> => {
			const db = new PGlite(data);
			try {
				return (
					await db.query<{ table_name: string }>(
						"select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name",
					)
				).rows.map((row) => row.table_name);
			} finally {
				await db.close();
			}
		};

		it("runs the migration with --yes, then reports up to date", async () => {
			const result = await run(
				"--yes",
				"--no-install",
				"--json",
				"--config",
				BILLING,
			);

			expect(result.code).toBe(0);
			const first = document(result);
			expect(first.migration).toMatchObject({ ran: true, upToDate: false });
			expect(first.migration.statements).toBeGreaterThan(0);
			expect(commands(result)).not.toContainEqual(
				expect.stringContaining("migrate"),
			);
			expect(await tables()).toEqual(
				expect.arrayContaining(["customers", "ledger_entries"]),
			);

			const human = await run("--yes", "--no-install", "--config", BILLING);
			expect(human.code).toBe(0);
			expect(printed(human)).toContain("up to date");
			const again = await run(
				"--yes",
				"--no-install",
				"--json",
				"--config",
				BILLING,
			);
			expect(document(again).migration).toEqual({
				ran: false,
				statements: 0,
				upToDate: true,
			});
		}, 180_000);

		it("leaves the database alone with --no-migrate", async () => {
			const result = await run(
				"--yes",
				"--no-install",
				"--no-migrate",
				"--json",
				"--config",
				BILLING,
			);

			expect(result.code).toBe(0);
			const body = document(result);
			expect(body.migration).toBeNull();
			expect(
				commands(result).some((step) => /migrate --config /.test(step)),
			).toBe(true);
			expect(await tables()).toEqual([]);
		}, 180_000);

		it("skips the migration when the billing file can't load yet", async () => {
			const result = await run("--yes", "--no-install", "--json");

			expect(result.code).toBe(0);
			expect(document(result).migration).toBeNull();
			expect(commands(result)).toContain("npx @senly/cli migrate");
		}, 180_000);

		it("summarizes the migration instead of printing its SQL", async () => {
			const result = await run("--yes", "--no-install", "--config", BILLING);

			expect(result.code).toBe(0);
			const text = printed(result);
			expect(text).toMatch(/\d+ changes across \d+ tables/);
			expect(text).not.toMatch(/create table/i);
		}, 180_000);
	});
});
