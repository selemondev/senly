import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

import { PGlite } from "@electric-sql/pglite";
import type { CliCommandProperties } from "@senly/telemetry";
import { type CommandDef, defineCommand, renderUsage } from "citty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import init, {
	createInit,
	type InitDeps,
	type InitPrompts,
} from "../../src/commands/init";
import type { CliTelemetry } from "../../src/core/telemetry";
import { main, runCli } from "../../src/main";

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

let dir: string;
let stdout: string[];
let stderr: string[];

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-init-"));
	stdout = [];
	stderr = [];
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		stdout.push(String(chunk));
		return true;
	});
	vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
		stderr.push(String(chunk));
		return true;
	});
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new ExitCalled(Number(code));
	});
	// The package manager that runs the tests would otherwise become init's default.
	vi.stubEnv("npm_config_user_agent", undefined);
	vi.stubEnv("npm_execpath", undefined);
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await rm(dir, { recursive: true, force: true });
});

const runWith = async (root: CommandDef, argv: string[]): Promise<number> => {
	stdout = [];
	stderr = [];
	try {
		await runCli(root, argv);
	} catch (error) {
		if (error instanceof ExitCalled) return error.code;
		throw error;
	}
	return -1;
};

const run = (...args: string[]): Promise<number> =>
	runWith(main, ["init", "--cwd", dir, ...args]);

const answering = (
	asked: string[],
	yes: (message: string) => boolean,
): InitPrompts => {
	const unexpected = async (): Promise<never> => {
		throw new Error("init asked a question this test passes a flag for");
	};
	return {
		confirm: async ({ message }) => {
			asked.push(message);
			return yes(message);
		},
		text: async ({ defaultValue }) => defaultValue ?? "",
		multiselect: unexpected,
		password: unexpected,
		select: unexpected,
	};
};

const printed = (): string => stdout.join("") + stderr.join("");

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

describe("init", () => {
	it("writes the Next.js route and the billing file", async () => {
		await nextApp();

		expect(await run("--yes", "--no-install")).toBe(0);

		const route = await read("app/api/billing/[...all]/route.ts");
		expect(route).toContain(
			'import { billing } from "../../../../lib/billing";',
		);
		expect(route).toContain("export const POST = billing.handler;");
		const billing = await read("lib/billing.ts");
		expect(billing).toContain("export const billing = createSenly({");
		expect(billing).toContain('appName: "Acme Shop",');
		expect(billing).toContain('basePath: "/api/billing",');
		expect(billing).not.toContain("cloudflare");
	});

	it("appends the missing env keys with a generated webhook secret", async () => {
		await nextApp();

		expect(await run("--yes", "--no-install")).toBe(0);

		const env = await read(".env");
		expect(env).toMatch(/^SENLY_WEBHOOK_SECRET=[0-9a-f]{64}$/m);
		expect(env).toMatch(/^DATABASE_URL=$/m);
		expect(env).toMatch(/^REDIS_URL=redis:\/\/localhost:6379$/m);
		expect(env).toMatch(/^DARAJA_CONSUMER_KEY=$/m);
		expect(env).toMatch(/^DARAJA_BUSINESS_SHORT_CODE=174379$/m);
		expect(printed()).toContain("Fill in DATABASE_URL");
	});

	it("changes nothing on a re-run", async () => {
		await nextApp();
		await run("--yes", "--no-install");
		const first = await snapshot();

		expect(await run("--yes", "--no-install")).toBe(0);

		expect(await snapshot()).toEqual(first);
		expect(printed()).toContain("Already set up");
	});

	it("keeps the values already in .env", async () => {
		await nextApp();
		await put(
			".env",
			"DATABASE_URL=postgres://me@db:5432/shop\nSENLY_WEBHOOK_SECRET=keep-me\n",
		);

		expect(await run("--yes", "--no-install")).toBe(0);

		const env = await read(".env");
		expect(
			env.startsWith(
				"DATABASE_URL=postgres://me@db:5432/shop\nSENLY_WEBHOOK_SECRET=keep-me\n",
			),
		).toBe(true);
		expect(env.match(/^DATABASE_URL=/gm)).toHaveLength(1);
		expect(env.match(/^SENLY_WEBHOOK_SECRET=/gm)).toHaveLength(1);
		expect(env).toContain("REDIS_URL=");
	});

	it("writes src/index.ts for a Hono app", async () => {
		await app({ hono: "4.0.0" });
		await put("tsconfig.json", "{}\n");
		await mkdir(join(dir, "src"));

		expect(await run("--yes", "--no-install")).toBe(0);

		const index = await read("src/index.ts");
		expect(index).toContain('import { billing } from "./billing";');
		expect(index).toContain(
			'app.all("/api/billing/*", (c) => billing.handler(c.req.raw));',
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

		expect(await run("--yes", "--no-install")).toBe(0);

		expect(await read("src/index.ts")).toBe(
			`import { Hono } from "hono";\nimport { billing } from "./billing";\n\nconst app = new Hono();\napp.all("/api/billing/*", (c) => billing.handler(c.req.raw));\n\napp.get("/", (c) => c.text("Hello Hono!"));\n\nexport default app;\n`,
		);
	});

	it("leaves an Express entry file it can't place the route in alone", async () => {
		await app({ express: "5.0.0" });
		await put("tsconfig.json", "{}\n");
		const entry = `import { createApp } from "./app";\n\ncreateApp().listen(3000);\n`;
		await put("src/index.ts", entry);

		expect(await run("--yes", "--no-install")).toBe(0);

		expect(await read("src/index.ts")).toBe(entry);
		expect(printed()).toContain("src/index.ts exists");
		expect(printed()).toContain("getRequestListener(billing.handler)");
	});

	it("adds the dev tunnel plugin and its env keys with --tunnel", async () => {
		await nextApp();
		await run("--yes", "--no-install");

		expect(await run("--yes", "--no-install", "--tunnel")).toBe(0);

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

		expect(await run("--yes", "--no-install")).toBe(0);

		await expect(read("lib/billing.ts")).rejects.toThrow();
		expect(await read("app/api/billing/[...all]/route.ts")).toContain(
			'from "../../../../src/billing";',
		);
	});

	it("still lists the billing file's packages on a re-run after --no-install", async () => {
		await nextApp();
		await run("--yes", "--no-install");

		expect(await run("--yes", "--no-install", "--json")).toBe(0);

		expect(JSON.parse(stdout.join("")).data.install).toEqual({
			command: "npm install @senly/core @senly/schema @senly/redis ioredis pg",
			ran: false,
		});
	});

	it("uses the billing file --config points at", async () => {
		await nextApp();
		await put(
			"src/server/billing.ts",
			`import { createSenly } from "@senly/core";\nexport const billing = createSenly({} as never);\n`,
		);

		expect(
			await run(
				"--yes",
				"--no-install",
				"--json",
				"--config",
				"src/server/billing.ts",
			),
		).toBe(0);

		await expect(read("lib/billing.ts")).rejects.toThrow();
		expect(await read("app/api/billing/[...all]/route.ts")).toContain(
			'from "../../../../src/server/billing";',
		);
		const { data } = JSON.parse(stdout.join(""));
		expect(data.billing).toBe("src/server/billing.ts");
		expect(data.next).toContain(
			"npx @senly/cli migrate --config src/server/billing.ts",
		);
	});

	it("writes a new billing file where --config points", async () => {
		await nextApp();

		expect(
			await run("--yes", "--no-install", "--config", "server/billing.ts"),
		).toBe(0);

		expect(await read("server/billing.ts")).toContain("createSenly");
		await expect(read("lib/billing.ts")).rejects.toThrow();
	});

	it("needs --framework when it can't detect one and can't ask", async () => {
		await app({});

		expect(await run("--yes", "--json", "--no-install")).toBe(2);

		const error = JSON.parse(stdout.join("")).error;
		expect(error.code).toBe("FRAMEWORK_UNKNOWN");
		expect(error.fix).toContain("--framework");
	});

	it("refuses to write without --yes when it can't ask", async () => {
		await nextApp();

		expect(await run("--json", "--no-install")).toBe(3);

		expect(JSON.parse(stdout.join("")).error.fix).toContain("--yes");
		await expect(read("lib/billing.ts")).rejects.toThrow();
	});

	it("reports what it did in --json", async () => {
		await app({ elysia: "1.0.0" });
		await put("tsconfig.json", "{}\n");
		await mkdir(join(dir, "src"));

		expect(await run("--yes", "--json", "--no-install")).toBe(0);

		const { ok, data } = JSON.parse(stdout.join(""));
		expect(ok).toBe(true);
		expect(data.framework).toBe("elysia");
		expect(data.written).toEqual([
			"src/billing.ts",
			"src/index.ts",
			".gitignore",
			".env",
		]);
		expect(data.install).toEqual({
			command: "npm install @senly/core @senly/schema @senly/redis ioredis pg",
			ran: false,
		});
		expect(data.next).toEqual([
			"npx @senly/cli migrate",
			"npx @senly/cli agents",
		]);
	});

	it("never prints .env values, new or existing", async () => {
		await nextApp();
		await put(".env", "A=1\nLIVE_API_KEY=sk_live_abc123\n");

		expect(await run("--yes", "--no-install")).toBe(0);
		const human = printed();
		expect(await run("--yes", "--no-install", "--json", "--tunnel")).toBe(0);
		const json = printed();

		const secret = /^SENLY_WEBHOOK_SECRET=(.+)$/m.exec(await read(".env"))?.[1];
		expect(secret).toMatch(/^[0-9a-f]{64}$/);
		for (const text of [human, json]) {
			expect(text).not.toContain(secret);
			expect(text).not.toContain("sk_live_abc123");
		}
		expect(human).toContain("SENLY_WEBHOOK_SECRET");
	});

	it("prints the install command when --no-install skips it", async () => {
		await nextApp();
		await put("bun.lock", "");

		expect(await run("--yes", "--no-install")).toBe(0);
		expect(printed()).toContain(
			"bun add @senly/core @senly/schema @senly/redis ioredis pg",
		);

		expect(await run("--yes", "--no-install")).toBe(0);
		expect(printed()).toContain(
			"bun add @senly/core @senly/schema @senly/redis ioredis pg",
		);
	});

	it("adds tunnel keys to an existing Senly .env without a second header", async () => {
		await nextApp();
		await run("--yes", "--no-install");

		expect(await run("--yes", "--no-install", "--tunnel")).toBe(0);

		const env = await read(".env");
		expect(env.match(/^# Senly$/gm)).toHaveLength(1);
		expect(env).toMatch(/^SENLY_TUNNEL_CLOUDFLARE_TOKEN=$/m);
	});

	it("reports keys that are still empty when everything is set up", async () => {
		await nextApp();
		await run("--yes", "--no-install");

		expect(await run("--yes", "--no-install")).toBe(0);
		expect(printed()).toContain("DATABASE_URL");
		expect(await run("--yes", "--no-install", "--json")).toBe(0);
		const { data } = JSON.parse(stdout.join(""));
		expect(data.written).toEqual([]);
		expect(data.env.empty).toEqual([
			"DATABASE_URL",
			"DARAJA_CONSUMER_KEY",
			"DARAJA_CONSUMER_SECRET",
		]);
	});

	it("writes and prints commands with the project's package runner", async () => {
		await nextApp();
		await put("pnpm-lock.yaml", "");

		expect(await run("--yes", "--no-install")).toBe(0);
		expect(printed()).toContain("pnpm dlx @senly/cli migrate");
		expect(printed()).not.toContain("npx @senly/cli");

		expect(await run("--yes", "--no-install", "--json")).toBe(0);
		expect(JSON.parse(stdout.join("")).data.next).toEqual([
			"pnpm dlx @senly/cli migrate",
			"pnpm dlx @senly/cli agents",
		]);

		await rm(join(dir, "package.json"));
		await app({});
		expect(await run("--yes", "--json", "--no-install")).toBe(2);
		expect(JSON.parse(stdout.join("")).error.fix).toMatch(
			/^pnpm dlx @senly\/cli init /,
		);
	});

	it("keeps --config in the migrate step unless discovery would find that file first", async () => {
		await nextApp();
		const billing = `import { createSenly } from "@senly/core";\nexport const billing = createSenly({} as never);\n`;
		await put("src/billing.ts", billing);
		await put("lib/billing.ts", billing);

		expect(
			await run(
				"--yes",
				"--no-install",
				"--json",
				"--config",
				"lib/billing.ts",
			),
		).toBe(0);
		expect(JSON.parse(stdout.join("")).data.next[0]).toBe(
			"npx @senly/cli migrate --config lib/billing.ts",
		);

		expect(
			await run(
				"--yes",
				"--no-install",
				"--json",
				"--config",
				"src/billing.ts",
			),
		).toBe(0);
		expect(JSON.parse(stdout.join("")).data.next[0]).toBe(
			"npx @senly/cli migrate",
		);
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

			expect(await run("--yes", "--no-install")).toBe(0);

			expect(await read(".env")).toMatch(
				new RegExp(`^SENLY_URL=http://localhost:${port}$`, "m"),
			);
		},
	);

	it("keeps a SENLY_URL that is already set", async () => {
		await nextApp();
		await put(".env", "SENLY_URL=https://shop.example\n");

		expect(await run("--yes", "--no-install")).toBe(0);

		expect((await read(".env")).match(/^SENLY_URL=/gm)).toHaveLength(1);
	});

	it("adds no SENLY_URL when the app already sets a URL alias", async () => {
		await app({ astro: "5.0.0" });
		await put(".env", "PUBLIC_SENLY_URL=https://shop.example\n");

		expect(await run("--yes", "--no-install")).toBe(0);

		expect(await read(".env")).not.toMatch(/^SENLY_URL=/m);
	});

	it("describes --no-install in its help", async () => {
		const usage = stripVTControlCharacters(await renderUsage(init));
		const row = usage
			.split("\n")
			.map((line) => line.trim())
			.find((line) => line.startsWith("--no-install"));
		expect(row?.slice("--no-install".length).trim()).toBeTruthy();
	});

	it("describes --no-migrate in its help", async () => {
		const usage = stripVTControlCharacters(await renderUsage(init));
		const row = usage
			.split("\n")
			.map((line) => line.trim())
			.find((line) => line.startsWith("--no-migrate"));
		expect(row?.slice("--no-migrate".length).trim()).toBeTruthy();
	});

	it("writes a MySQL and Upstash billing file with --database and --redis", async () => {
		await app({ hono: "4.0.0" });
		await put("tsconfig.json", "{}\n");
		await mkdir(join(dir, "src"));

		expect(
			await run(
				"--database",
				"mysql",
				"--redis",
				"upstash",
				"--yes",
				"--no-install",
				"--json",
			),
		).toBe(0);

		const { data } = JSON.parse(stdout.join(""));
		expect(data).toMatchObject({ database: "mysql", redis: "upstash" });
		const billing = await read("src/billing.ts");
		expect(billing).toContain('from "mysql2/promise";');
		expect(billing).toContain('from "@upstash/redis";');
		expect(billing).not.toContain('from "pg";');
		const env = await read(".env");
		expect(env).toMatch(/^UPSTASH_REDIS_REST_URL=$/m);
		expect(env).toMatch(/^UPSTASH_REDIS_REST_TOKEN=$/m);
		expect(env).toMatch(/^REDIS_URL=$/m);
		const first = await snapshot();

		expect(
			await run(
				"--database",
				"mysql",
				"--redis",
				"upstash",
				"--yes",
				"--no-install",
			),
		).toBe(0);

		expect(printed()).toContain("Already set up");
		expect(await snapshot()).toEqual(first);
	});

	it.each([
		["--database", "x", "UNKNOWN_DATABASE"],
		["--redis", "x", "UNKNOWN_REDIS"],
		["--agents", "claude,x", "UNKNOWN_AGENT"],
		["--package-manager", "x", "UNKNOWN_PACKAGE_MANAGER"],
	])("refuses %s %s with a usage error", async (flag, value, code) => {
		await nextApp();

		expect(await run(flag, value, "--yes", "--no-install", "--json")).toBe(2);

		const { error } = JSON.parse(stdout.join(""));
		expect(error.code).toBe(code);
		expect(error.fix).toContain(flag);
		expect(await snapshot()).not.toHaveProperty(".env");
	});

	it("writes the coding agent files with --agents", async () => {
		await nextApp();

		expect(
			await run("--agents", "claude", "--yes", "--no-install", "--json"),
		).toBe(0);

		expect(await read("CLAUDE.md")).toContain("Senly");
		expect(await read(".claude/skills/senly/SKILL.md")).toContain("Senly");
		expect(JSON.parse(await read("senly.json"))).toEqual({
			agents: ["claude"],
		});
		const { data } = JSON.parse(stdout.join(""));
		expect(data.agents).toEqual([
			"CLAUDE.md",
			".claude/skills/senly/SKILL.md",
			"senly.json",
		]);
		expect(data.next).not.toContain("npx @senly/cli agents");
	});

	it("lists what it detected and sets up the agents it finds with --yes", async () => {
		await app({ hono: "4.0.0", mysql2: "3.0.0" });
		await put("AGENTS.md", "# Rules\n");

		expect(await run("--yes", "--no-install")).toBe(0);

		const text = printed();
		expect(text).toContain("Detected");
		expect(text).toContain("MySQL");
		expect(text).toContain("Codex");
		expect(text).toContain("not detected");
		expect(await read("AGENTS.md")).toContain("Senly");
		expect(await read("billing.js")).toContain('from "mysql2/promise";');
	});

	it("keeps the saved agent order, so a re-run changes nothing", async () => {
		await nextApp();

		expect(await run("--agents", "codex,claude", "--yes", "--no-install")).toBe(
			0,
		);
		expect(JSON.parse(await read("senly.json"))).toEqual({
			agents: ["codex", "claude"],
		});
		const first = await snapshot();

		expect(await run("--yes", "--no-install")).toBe(0);

		expect(printed()).toContain("Already set up");
		expect(await snapshot()).toEqual(first);
	});

	it("puts every answer in the fix line when it can't confirm", async () => {
		await app({ hono: "4.0.0" });
		await mkdir(join(dir, "src"));

		expect(
			await run(
				"--database",
				"mysql",
				"--redis",
				"upstash",
				"--no-migrate",
				"--json",
			),
		).toBe(3);

		const { error } = JSON.parse(stdout.join(""));
		expect(error.code).toBe("CONFIRM_REQUIRED");
		expect(error.fix).toBe(
			'npx @senly/cli init --framework hono --package-manager npm --agents "" --database mysql --redis upstash --no-migrate --yes',
		);
	});

	it("uses the package manager that launched it when there's no lockfile", async () => {
		vi.stubEnv("npm_config_user_agent", "bun/1.2.0 npm/? node/v22.0.0");
		await nextApp();

		expect(await run("--yes", "--no-install")).toBe(0);

		const text = stripVTControlCharacters(printed());
		expect(text).toContain("Package manager  not detected");
		expect(text).toContain(
			"Install the Senly packages: bun add @senly/core @senly/schema @senly/redis ioredis pg",
		);
		expect(text).toContain("bunx @senly/cli migrate");

		vi.stubEnv("npm_config_user_agent", undefined);
		expect(await run("--yes", "--no-install")).toBe(0);
		expect(printed()).toContain(
			"npm install @senly/core @senly/schema @senly/redis ioredis pg",
		);
	});

	it("installs with --package-manager over the lockfile", async () => {
		await nextApp();
		await put("bun.lock", "");

		expect(
			await run("--package-manager", "pnpm", "--yes", "--no-install"),
		).toBe(0);

		const text = stripVTControlCharacters(printed());
		expect(text).toContain(
			"Install the Senly packages: pnpm add @senly/core @senly/schema @senly/redis ioredis pg",
		);
		expect(text).toContain("pnpm dlx @senly/cli migrate");
	});

	it("doesn't offer the migration when --no-install left its packages out", async () => {
		await app({ hono: "4.0.0" });
		await mkdir(join(dir, "src"));
		await put(".env", "DATABASE_URL=postgres://localhost:5432/app\n");
		const asked: string[] = [];
		const prompts = answering(
			asked,
			(message) => message === "Apply these changes?",
		);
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
			expect(
				await runWith(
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
				),
			).toBe(0);
		} finally {
			streams.forEach((stream, index) => {
				const descriptor = saved[index];
				if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
				else Reflect.deleteProperty(stream, "isTTY");
			});
		}

		expect(asked).toContain("Apply these changes?");
		expect(asked).not.toContain("Run the database migration now?");
		const text = stripVTControlCharacters(printed());
		expect(text).toContain("Skipped the migration until @senly/core");
		expect(text).toContain("npx @senly/cli migrate");
	});

	it("records the stack it resolved, and a declined write as cancelled", async () => {
		await app({ hono: "4.0.0" });
		await mkdir(join(dir, "src"));
		await put(".env", "DATABASE_URL=postgres://localhost:5432/app\n");
		const sent: CliCommandProperties[] = [];
		const telemetry: CliTelemetry = {
			shouldShowNotice: async () => false,
			markNoticeShown: async () => {},
			send: async (properties) => {
				sent.push(properties);
			},
		};
		const prompts = answering([], () => false);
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
		let code: number | undefined;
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
				{ telemetry },
			);
		} catch (error) {
			if (!(error instanceof ExitCalled)) throw error;
			code = error.code;
		} finally {
			streams.forEach((stream, index) => {
				const descriptor = saved[index];
				if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
				else Reflect.deleteProperty(stream, "isTTY");
			});
		}

		expect(stripVTControlCharacters(printed())).toContain("Nothing written.");
		expect(code).toBe(0);
		expect(sent).toEqual([
			expect.objectContaining({
				command: "init",
				flags: [
					"cwd",
					"package-manager",
					"database",
					"redis",
					"agents",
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

	it("shows the framework lists in a scrolling window of 7", async () => {
		const shown: { message: string; maxItems?: number }[] = [];
		const prompts: InitPrompts = {
			...answering([], () => false),
			select: async ({ message, maxItems }) => {
				shown.push({ message, maxItems });
				throw new Error("stop after the framework question");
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
		const root = defineCommand({
			subCommands: { init: createInit({ prompts }) },
		});
		try {
			const args = ["init", "--cwd", dir, "--package-manager", "npm"];
			expect(await runWith(root, args)).not.toBe(0);
			await app({});
			await mkdir(join(dir, "src"));
			expect(await runWith(root, args)).not.toBe(0);
		} finally {
			streams.forEach((stream, index) => {
				const descriptor = saved[index];
				if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
				else Reflect.deleteProperty(stream, "isTTY");
			});
		}

		expect(shown).toEqual([
			{ message: "Which framework do you want to start with?", maxItems: 7 },
			{ message: "Which framework does this app use?", maxItems: 7 },
		]);
	});

	describe("in a folder with no package.json", () => {
		it("creates the app with a fake scaffolder, then sets up billing inside it", async () => {
			const created: Parameters<InitDeps["scaffoldApp"]>[0][] = [];
			const scaffoldApp: InitDeps["scaffoldApp"] = async (input) => {
				created.push(input);
				const app = join(input.cwd, input.name);
				await mkdir(join(app, "src"), { recursive: true });
				await writeFile(
					join(app, "package.json"),
					`${JSON.stringify({ name: input.name, dependencies: { hono: "4.0.0" } })}\n`,
				);
				await writeFile(join(app, "tsconfig.json"), "{}\n");
				return app;
			};

			expect(
				await runWith(
					defineCommand({
						subCommands: { init: createInit({ scaffoldApp }) },
					}),
					[
						"init",
						"--cwd",
						dir,
						"--framework",
						"hono",
						"--name",
						"shop",
						"--yes",
						"--no-install",
						"--json",
					],
				),
			).toBe(0);

			expect(created).toMatchObject([
				{
					cwd: dir,
					name: "shop",
					framework: "hono",
					packageManager: "npm",
					skipInstall: true,
				},
			]);
			// retry builds its line when called, so it carries the answers resolved after scaffolding.
			expect(created[0]?.fixes?.retry("shop-app")).toBe(
				'npx @senly/cli init --framework hono --name shop-app --package-manager npm --agents "" --database postgres --redis ioredis --no-install',
			);
			expect(created[0]?.fixes?.inside).toBe(
				"npx @senly/cli init --framework hono --package-manager npm --no-install",
			);
			const { data } = JSON.parse(stdout.join(""));
			expect(data.scaffolded).toEqual({
				framework: "hono",
				name: "shop",
				dir: join(dir, "shop"),
			});
			expect(data.framework).toBe("hono");
			expect(data.next[0]).toMatch(/^cd \S*shop$/);
			expect(await read("shop/src/index.ts")).toContain("billing.handler");
			expect(await read("shop/.env")).toMatch(/^SENLY_WEBHOOK_SECRET=/m);
			expect(await snapshot()).not.toHaveProperty(".env");
		});

		it("needs --framework when it can't ask", async () => {
			expect(await run("--json")).toBe(2);

			const { error } = JSON.parse(stdout.join(""));
			expect(error.code).toBe("FRAMEWORK_REQUIRED");
			expect(error.fix).toBe(
				"npx @senly/cli init --framework hono --name my-app --yes",
			);
			expect(await snapshot()).toEqual({});
		});

		it("keeps the flags that were passed in the --framework fix", async () => {
			expect(
				await run(
					"--name",
					"shop",
					"--database",
					"mysql",
					"--no-install",
					"--json",
				),
			).toBe(2);

			expect(JSON.parse(stdout.join("")).error.fix).toBe(
				"npx @senly/cli init --framework hono --name shop --database mysql --no-install --yes",
			);
		});

		it("refuses an invalid --name with a usage error", async () => {
			expect(
				await run(
					"--framework",
					"hono",
					"--name",
					"Shop Name",
					"--yes",
					"--json",
				),
			).toBe(2);

			const { error } = JSON.parse(stdout.join(""));
			expect(error.code).toBe("INVALID_APP_NAME");
			expect(error.fix).toContain("--name my-app");
			expect(await snapshot()).toEqual({});
		});

		it("points --framework remix at React Router", async () => {
			expect(await run("--framework", "remix", "--yes", "--json")).toBe(2);

			const { error } = JSON.parse(stdout.join(""));
			expect(error.fix).toBe(
				"npx @senly/cli init --framework react-router --name my-app",
			);
			expect(await snapshot()).toEqual({});
		});
	});

	describe(".gitignore", () => {
		it("creates one that ignores node_modules and .env", async () => {
			await nextApp();

			expect(await run("--yes", "--no-install")).toBe(0);

			expect(await read(".gitignore")).toBe("node_modules\n.env\n");
		});

		it("appends .env to one that doesn't ignore it, once", async () => {
			await nextApp();
			await put(".gitignore", "node_modules\ndist");

			expect(await run("--yes", "--no-install")).toBe(0);
			expect(await read(".gitignore")).toBe("node_modules\ndist\n.env\n");

			expect(await run("--yes", "--no-install")).toBe(0);
			expect(await read(".gitignore")).toBe("node_modules\ndist\n.env\n");
			expect(printed()).toContain("Already set up");
		});

		it("leaves one alone when a pattern already covers .env", async () => {
			await nextApp();
			await put(".gitignore", "node_modules\n.env*\n");

			expect(await run("--yes", "--no-install", "--json")).toBe(0);

			expect(await read(".gitignore")).toBe("node_modules\n.env*\n");
			expect(JSON.parse(stdout.join("")).data.written).not.toContain(
				".gitignore",
			);
		});
	});

	it("marks values that came from flags in the Detected note", async () => {
		await nextApp();

		expect(
			await run(
				"--database",
				"mysql",
				"--redis",
				"upstash",
				"--package-manager",
				"pnpm",
				"--agents",
				"claude",
				"--yes",
				"--no-install",
			),
		).toBe(0);

		const text = stripVTControlCharacters(printed());
		expect(text).toContain("MySQL (from --database)");
		expect(text).toContain("pnpm (from --package-manager)");
		expect(text).toContain("Claude Code (from --agents)");
		expect(text).toMatch(/Redis client\s+\S.* \(from --redis\)/);
		expect(text).toContain("Framework        Next.js");
	});

	describe("migration", () => {
		const BILLING = fileURLToPath(
			new URL("../fixtures/migrate-app/billing.ts", import.meta.url),
		);
		let data: string;
		let envKeys: Set<string>;

		beforeEach(async () => {
			data = await mkdtemp(join(tmpdir(), "senly-init-db-"));
			vi.stubEnv("SENLY_FIXTURE_DATA_DIR", data);
			vi.stubEnv("SENLY_FIXTURE_BETTER_AUTH", "");
			envKeys = new Set(Object.keys(process.env));
			await app({ hono: "4.0.0" });
			await mkdir(join(dir, "src"));
			await put(".env", "DATABASE_URL=postgres://localhost:5432/app\n");
		});

		afterEach(async () => {
			// Loading the billing file copies the project's .env into process.env.
			for (const key of Object.keys(process.env)) {
				if (!envKeys.has(key)) delete process.env[key];
			}
			vi.unstubAllEnvs();
			await rm(data, { recursive: true, force: true });
		});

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
			expect(
				await run("--yes", "--no-install", "--json", "--config", BILLING),
			).toBe(0);

			const first = JSON.parse(stdout.join("")).data;
			expect(first.migrate).toMatchObject({ ran: true, upToDate: false });
			expect(first.migrate.statements).toBeGreaterThan(0);
			expect(first.next).not.toContainEqual(expect.stringContaining("migrate"));
			expect(await tables()).toEqual(
				expect.arrayContaining(["customers", "ledger_entries"]),
			);

			expect(await run("--yes", "--no-install", "--config", BILLING)).toBe(0);
			expect(printed()).toContain("up to date");
			expect(
				await run("--yes", "--no-install", "--json", "--config", BILLING),
			).toBe(0);
			expect(JSON.parse(stdout.join("")).data.migrate).toEqual({
				ran: false,
				statements: 0,
				upToDate: true,
			});
		}, 60_000);

		it("leaves the database alone with --no-migrate", async () => {
			expect(
				await run(
					"--yes",
					"--no-install",
					"--no-migrate",
					"--json",
					"--config",
					BILLING,
				),
			).toBe(0);

			const { data: result } = JSON.parse(stdout.join(""));
			expect(result.migrate).toBeNull();
			expect(result.next[0]).toMatch(/migrate --config /);
			expect(await tables()).toEqual([]);
		}, 60_000);

		it("skips the migration when the billing file can't load yet", async () => {
			expect(await run("--yes", "--no-install", "--json")).toBe(0);

			const { data: result } = JSON.parse(stdout.join(""));
			expect(result.migrate).toBeNull();
			expect(result.next).toContain("npx @senly/cli migrate");
		}, 60_000);

		it("summarizes the migration instead of printing its SQL", async () => {
			expect(await run("--yes", "--no-install", "--config", BILLING)).toBe(0);

			const text = stripVTControlCharacters(printed());
			expect(text).toMatch(/\d+ changes across \d+ tables/);
			expect(text).not.toMatch(/create table/i);
		}, 60_000);
	});
});
