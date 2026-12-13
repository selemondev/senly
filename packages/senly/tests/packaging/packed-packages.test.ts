import { execFile } from "node:child_process";
import {
	access,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import * as z from "zod";

import {
	createTestRedis,
	redisUnavailableReason,
	type TestRedis,
} from "@/test-support/redis-harness";

import { packWorkspaces } from "../../../../tools/release/pack-workspaces.ts";

const run = promisify(execFile);

const repoRoot = resolve(import.meta.dirname, "../../../..");
const tsc = join(repoRoot, "node_modules/.bin/tsc");

type ExportTarget =
	| string
	| null
	| readonly ExportTarget[]
	| { [condition: string]: ExportTarget };

const exportTargetSchema: z.ZodType<ExportTarget> = z.lazy(() =>
	z.union([
		z.string(),
		z.null(),
		z.array(exportTargetSchema),
		z.record(z.string(), exportTargetSchema),
	]),
);

const manifestSchema = z.object({
	name: z.string(),
	private: z.boolean().optional(),
	main: z.string().optional(),
	module: z.string().optional(),
	types: z.string().optional(),
	bin: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
	exports: z.record(z.string(), exportTargetSchema).optional(),
});

type Manifest = z.output<typeof manifestSchema>;

type Packed = {
	name: string;
	dir: string;
	manifest: Manifest;
	files: string[];
};

const CONSUMER_PACKAGES = [
	"@senly/core",
	"@senly/webhooks",
	"@senly/redis",
	"@senly/react",
	"@senly/svelte",
	"@senly/vue",
	"@senly/ui",
];

let work = "";
let consumer = "";
const packed: Packed[] = [];

const LEAKED_PATH =
	/(^|\/)(tests?|__tests__|__mocks__|node_modules|\.turbo)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(tsconfig[^/]*\.json|\.env[^/]*|vitest\.config\.[cm]?[jt]s|\.DS_Store)$/;

const releaseTargets = (value: ExportTarget): string[] => {
	const text = z.string().safeParse(value);
	if (text.success) return [text.data];
	if (value === null) return [];
	if (Array.isArray(value)) return value.flatMap(releaseTargets);
	const map = z.record(z.string(), exportTargetSchema).safeParse(value);
	if (!map.success) return [];
	return Object.entries(map.data).flatMap(([condition, target]) =>
		condition === "dev-source" ? [] : releaseTargets(target),
	);
};

const manifestTargets = (manifest: Manifest): string[] => {
	const targets = [manifest.main, manifest.module, manifest.types].filter(
		(target): target is string => target !== undefined,
	);
	const binString = z.string().safeParse(manifest.bin);
	const binMap = z.record(z.string(), z.string()).safeParse(manifest.bin);
	if (binString.success) targets.push(binString.data);
	else if (binMap.success) targets.push(...Object.values(binMap.data));
	for (const [subpath, value] of Object.entries(manifest.exports ?? {})) {
		if (subpath === "./package.json") continue;
		targets.push(...releaseTargets(value));
	}
	return targets;
};

const present = (files: Set<string>, target: string): boolean => {
	const path = target.replace(/^\.\//, "");
	if (!path.includes("*")) return files.has(path);
	const pattern = new RegExp(
		`^${path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]+")}$`,
	);
	return [...files].some((file) => pattern.test(file));
};

const listFiles = async (tarball: string): Promise<string[]> => {
	const { stdout } = await run("tar", ["-tzf", tarball], {
		maxBuffer: 64 * 1024 * 1024,
	});
	return stdout
		.split("\n")
		.filter((line) => line.startsWith("package/") && !line.endsWith("/"))
		.map((line) => line.slice("package/".length));
};

beforeAll(async () => {
	work = await mkdtemp(join(tmpdir(), "senly-packed-"));
	const tarballs = join(work, "tarballs");
	await mkdir(tarballs);
	consumer = join(work, "consumer");
	await mkdir(consumer);

	packWorkspaces(tarballs);

	const overrides: Record<string, string> = {};
	for (const file of (await readdir(tarballs)).sort()) {
		const tarball = join(tarballs, file);
		const files = await listFiles(tarball);
		const extracted = join(work, "extract", file.replace(/\.tgz$/, ""));
		await mkdir(extracted, { recursive: true });
		await run("tar", [
			"-xzf",
			tarball,
			"-C",
			extracted,
			"--strip-components=1",
		]);
		const manifest = manifestSchema.parse(
			JSON.parse(await readFile(join(extracted, "package.json"), "utf8")),
		);
		overrides[manifest.name] = `file:${tarball}`;
		packed.push({ name: manifest.name, dir: extracted, manifest, files });
	}

	const dependencies = Object.fromEntries(
		CONSUMER_PACKAGES.map((name) => [name, overrides[name]]),
	);
	await writeFile(
		join(consumer, "package.json"),
		JSON.stringify({
			name: "consumer",
			private: true,
			type: "module",
			dependencies: {
				...dependencies,
				bullmq: "^6.3.15",
				ioredis: "^6.0.0",
				react: "^19.3.1",
				"@types/react": "^19.3.0",
				"@types/node": "^22.0.0",
			},
			overrides,
		}),
	);
	await run("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts"], {
		cwd: consumer,
		timeout: 200_000,
	});
}, 280_000);

afterAll(async () => {
	if (work) await rm(work, { recursive: true, force: true });
});

describe("packed tarballs", () => {
	test("every published package packs", () => {
		expect(packed.map((pkg) => pkg.name)).toEqual(
			expect.arrayContaining([
				"@senly/core",
				"@senly/react",
				"@senly/ui",
				"@senly/webhooks",
			]),
		);
	});

	test("each public package ships its own README", async () => {
		for (const pkg of packed) {
			const readme = await readFile(join(pkg.dir, "README.md"), "utf8");
			expect(readme).toContain(pkg.name.replace("@senly/", "@senlys/"));
		}
	});

	test("each tarball contains every file its manifest points at", () => {
		const missing = packed.flatMap(({ name, manifest, files }) => {
			const set = new Set(files);
			return manifestTargets(manifest)
				.filter((target) => !present(set, target))
				.map((target) => `${name}: ${target}`);
		});
		expect(missing).toEqual([]);
	});

	test("the public install works without private workspace packages", async () => {
		for (const name of [
			"machines",
			"errors",
			"std-env",
			"billing-core",
			"shared",
			"telemetry",
		]) {
			await expect(
				access(join(consumer, "node_modules", "@senly", name)),
			).rejects.toThrow();
		}
		await run(
			"node",
			[
				"--input-type=module",
				"-e",
				`
			import assert from "node:assert/strict";
			import { WebhookVerificationError } from "@senly/core/errors";
			import { WebhookVerificationError as VerificationError } from "@senly/webhooks";
			import { createSenly, shared } from "@senly/core";
			assert.deepEqual(shared.addMoney(shared.money(150000, "KES"), shared.money(5000, "KES")), { amount: 155000, currency: "KES" });
			assert.equal(VerificationError, WebhookVerificationError);
			assert.equal(typeof createSenly, "function");
		`,
			],
			{ cwd: consumer },
		);
	});

	test("no tarball ships tests, configs or environment files", () => {
		const leaked = packed.flatMap(({ name, files }) =>
			files
				.filter((file) => LEAKED_PATH.test(file))
				.map((f) => `${name}: ${f}`),
		);
		expect(leaked).toEqual([]);
	});

	test("every stylesheet a dist script imports is in the tarball", async () => {
		const missing: string[] = [];
		for (const pkg of packed) {
			const set = new Set(pkg.files);
			for (const file of pkg.files.filter((f) => /^dist\/.*\.js$/.test(f))) {
				const source = await readFile(join(pkg.dir, file), "utf8");
				for (const match of source.matchAll(
					/import\s*["'](\.{1,2}\/[^"']+\.css)["']/g,
				)) {
					const target = resolve("/", file, "..", match[1] ?? "").slice(1);
					if (!set.has(target))
						missing.push(`${pkg.name}: ${file} -> ${match[1]}`);
				}
			}
		}
		expect(missing).toEqual([]);
	});

	test("one route-tracing store is shared by the core entry and every built-in plugin", async () => {
		const core = packed.find((pkg) => pkg.name === "@senly/core");
		if (!core) throw new Error("@senly/core was not packed");
		const definers: string[] = [];
		for (const file of core.files.filter((f) => /^dist\/.*\.js$/.test(f))) {
			const source = await readFile(join(core.dir, file), "utf8");
			if (/\brecordRoute\s*=\s*\(/.test(source)) definers.push(file);
		}
		expect(definers).toHaveLength(1);
	});
});

describe("a TypeScript consumer of the tarballs", () => {
	test("typechecks under NodeNext with skipLibCheck off, with no errors from @senly declarations", async () => {
		await writeFile(
			join(consumer, "consumer.tsx"),
			[
				'import { createSenly, type SenlyOptions } from "@senly/core";',
				'import { github, slack } from "@senly/core/plugins";',
				'import { ApiError } from "@senly/core/errors";',
				'import { PricingTable } from "@senly/react";',
				'import { Button } from "@senly/ui/react/button";',
				"",
				"export const handlerFor = (options: SenlyOptions) =>",
				"\tcreateSenly({",
				"\t\t...options,",
				'\t\tplugins: [github({ clientId: "id", clientSecret: "secret", token: "t" }), slack({ botToken: "xoxb-1" })],',
				"\t}).handler;",
				"export const failure = ApiError;",
				"export const view = (",
				"\t<Button>",
				"\t\t<PricingTable plans={[]} onSelect={() => undefined} />",
				"\t</Button>",
				");",
				"",
			].join("\n"),
		);
		const args = [
			"--noEmit",
			"--strict",
			"--target",
			"es2022",
			"--module",
			"nodenext",
			"--moduleResolution",
			"nodenext",
			"--skipLibCheck",
			"false",
			"--jsx",
			"react-jsx",
			"--types",
			"node",
			"consumer.tsx",
		];
		const output = await run(tsc, args, {
			cwd: consumer,
			maxBuffer: 64 * 1024 * 1024,
		}).then(
			({ stdout }) => stdout,
			(error: { stdout?: string }) => error.stdout ?? "",
		);
		const errors = output
			.split("\n")
			.filter((line) => line.includes("error TS"));
		const fromSenly = errors.filter(
			(line) =>
				line.startsWith("node_modules/@senly/") ||
				line.startsWith("consumer.tsx"),
		);
		expect(fromSenly).toEqual([]);
	}, 120_000);
});

describe("wallet subpaths in a Node consumer of the tarballs", () => {
	test("each framework package resolves its EVM, WalletConnect, Solana and Tron wallet entries without the optional peers installed", async () => {
		const specifiers = ["react", "vue", "svelte"].flatMap((framework) => [
			`@senly/${framework}/wallets/evm`,
			`@senly/${framework}/wallets/walletconnect`,
			`@senly/${framework}/wallets/solana`,
			`@senly/${framework}/wallets/tron`,
		]);
		const { stdout } = await run(
			"node",
			[
				"--input-type=module",
				"-e",
				`for (const specifier of ${JSON.stringify(specifiers)}) console.log(import.meta.resolve(specifier));`,
			],
			{ cwd: consumer },
		);
		const resolved = stdout.trim().split("\n");
		expect(resolved).toHaveLength(specifiers.length);
		for (const url of resolved) {
			await access(new URL(url));
			expect(url).toMatch(
				/\/dist\/wallets\/(evm|walletconnect|solana|tron)\.js$/,
			);
		}
		for (const name of [
			"viem",
			"@walletconnect/universal-provider",
			"@wallet-standard/app",
			"@solana/kit",
			"@solana-program/token",
			"@solana/wallet-standard-features",
			"@solana-mobile/wallet-standard-mobile",
		]) {
			await expect(
				access(join(consumer, "node_modules", name)),
			).rejects.toThrow();
		}
	});
});

describe("optional peer packages in a Node consumer of the tarballs", () => {
	test("npm leaves out the database drivers and the AWS SDK", async () => {
		for (const name of [
			"pg",
			"mysql2",
			"@aws-sdk/client-s3",
			"@aws-sdk/s3-request-presigner",
		]) {
			await expect(
				access(join(consumer, "node_modules", name)),
			).rejects.toThrow();
		}
	});

	test("S3 storage names the missing AWS SDK package when it preloads", async () => {
		await writeFile(
			join(consumer, "s3-missing.mjs"),
			`
import { s3StorageAdapter } from "@senly/core/storage";

const storage = s3StorageAdapter({ bucket: "b", region: "us-east-1" });
try {
	await storage.preload();
	console.log("no error");
} catch (error) {
	console.log(error.message);
}
`,
		);
		const { stdout } = await run("node", ["s3-missing.mjs"], {
			cwd: consumer,
			timeout: 60_000,
		});
		expect(stdout).toContain("npm install @aws-sdk/client-s3");
	}, 90_000);
});

const describeRedis = redisUnavailableReason() ? describe.skip : describe;

describeRedis("a Node consumer of the tarballs", () => {
	let redis: TestRedis;

	beforeAll(async () => {
		redis = await createTestRedis();
	}, 120_000);

	afterAll(async () => {
		await redis?.teardown();
	});

	test("traces a built-in plugin route and a core route", async () => {
		await writeFile(
			join(consumer, "trace.mjs"),
			`
import { createSenly } from "@senly/core";
import { github } from "@senly/core/plugins";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";

const routes = [];
const span = {
	setAttribute: (key, value) => {
		if (key === "http.route") routes.push(String(value));
		return span;
	},
	setStatus: () => span,
	recordException: () => {},
	updateName: () => span,
	end: () => {},
};
const tracer = { startActiveSpan: (_name, _options, fn) => fn(span) };

const redis = new Redis({ host: ${JSON.stringify(redis.host)}, port: ${redis.port}, lazyConnect: true });
await redis.connect();

const senly = createSenly({
	version: "2026-11-26",
	appName: "packed-consumer",
	baseURL: "https://example.test",
	trustSocketAddress: true,
	database: () => ({
		create: async () => { throw new Error("never writes"); },
		findOne: async () => null,
		findMany: async () => ({ rows: [], total: 0 }),
		count: async () => 0,
		update: async () => { throw new Error("never writes"); },
		delete: async () => { throw new Error("never deletes"); },
		transaction: async (fn) => { await fn(); },
	}),
	redis: ioRedisAdapter({ client: redis }),
	telemetry: { enabled: false },
	tracing: { tracer },
	plugins: [github({ clientId: "id", clientSecret: "secret", token: "t" })],
});
await senly.$context;
await senly.handler(new Request("https://example.test/api/billing/benefits/portal/abc"));
await senly.handler(new Request("https://example.test/api/billing/github/connect?token=abc"));
await senly.close();
await redis.quit();
console.log(JSON.stringify(routes));
process.exit(0);
`,
		);
		const { stdout } = await run("node", ["trace.mjs"], {
			cwd: consumer,
			env: {
				...process.env,
				NODE_ENV: "",
				SENLY_SECRET:
					"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
				DARAJA_CONSUMER_KEY: "key",
				DARAJA_CONSUMER_SECRET: "secret",
				DARAJA_BUSINESS_SHORT_CODE: "600123",
				DARAJA_PASS_KEY: "pass",
			},
			timeout: 90_000,
		});
		const routes = JSON.parse(stdout.trim().split("\n").at(-1) ?? "[]");
		expect(routes).toEqual(["/benefits/portal/:token", "/github/connect"]);
	}, 120_000);
});
