import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import * as z from "zod";

const run = promisify(execFile);

const packageRoot = resolve(import.meta.dirname, "../..");
const repoRoot = resolve(packageRoot, "../..");
const tscBin = join(repoRoot, "node_modules", ".bin", "tsc");

const manifestSchema = z.object({
	scripts: z.record(z.string(), z.string()),
	exports: z.record(
		z.string(),
		z.union([z.string(), z.object({ types: z.string().optional() })]),
	),
});

const CHAIN_PEERS = ["viem", "@solana/kit", "@solana-program/token"];

const STATIC_IMPORT =
	/^[ \t]*(?:import|export)\b(?:[^"';]*?\bfrom)?[ \t]*["']([^"']+)["']/gm;
const STATIC_REQUIRE = /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g;
const IMPORT_CALL = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
const REFERENCE_TYPES =
	/^[ \t]*\/\/\/[ \t]*<reference[ \t]+types=["']([^"']+)["'][^>]*\/>/gm;

let nodeOutdir = "";
let browserOutdir = "";
let typesOutdir = "";
let nodeEntries: string[] = [];
let browserEntries: string[] = [];
let declarationEntries: string[] = [];

const resolveRelativeTarget = (
	fromFile: string,
	specifier: string,
	baseDir: string,
	declaration: boolean,
): string | null => {
	const candidate =
		declaration && specifier.startsWith("@/core/")
			? resolve(baseDir, specifier.slice("@/core/".length))
			: resolve(dirname(fromFile), specifier);
	if (!declaration) return existsSync(candidate) ? candidate : null;
	const stem = candidate.replace(/\.(?:[cm]?js|d\.ts)$/, "");
	for (const path of [
		candidate,
		`${stem}.d.ts`,
		join(candidate, "index.d.ts"),
	]) {
		if (path.endsWith(".d.ts") && existsSync(path)) return path;
	}
	return null;
};

const reachablePackages = async (
	entryFiles: readonly string[],
	baseDir: string,
	declaration = false,
): Promise<Map<string, string>> => {
	const packages = new Map<string, string>();
	const seen = new Set<string>();
	const queue = [...entryFiles];
	const patterns = declaration
		? [STATIC_IMPORT, IMPORT_CALL, REFERENCE_TYPES]
		: [STATIC_IMPORT, STATIC_REQUIRE, IMPORT_CALL];
	for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
		if (seen.has(file)) continue;
		seen.add(file);
		const source = await readFile(file, "utf8");
		for (const pattern of patterns) {
			for (const [, specifier = ""] of source.matchAll(pattern)) {
				if (
					specifier.startsWith(".") ||
					(declaration && specifier.startsWith("@/core/"))
				) {
					const target = resolveRelativeTarget(
						file,
						specifier,
						baseDir,
						declaration,
					);
					if (target !== null) queue.push(target);
				} else if (!packages.has(specifier)) {
					packages.set(specifier, file.slice(baseDir.length + 1));
				}
			}
		}
	}
	return packages;
};

const providerImports = (
	loaded: ReadonlyMap<string, string>,
): [string, string][] =>
	[...loaded].filter(
		([specifier]) =>
			(specifier.startsWith("@senly/provider/") &&
				specifier !== "@senly/provider/client" &&
				specifier !== "@senly/provider/transfer-contract") ||
			CHAIN_PEERS.some(
				(peer) => specifier === peer || specifier.startsWith(`${peer}/`),
			),
	);

const runBuildScript = async (
	script: string | undefined,
	outdir: string,
): Promise<string[]> => {
	const [command = "", ...args] = script?.split(" ") ?? [];
	const root = resolve(packageRoot, args[args.indexOf("--root") + 1] ?? "");
	args[args.indexOf("--outdir") + 1] = outdir;
	const builtEntries = args
		.filter((arg) => arg.endsWith(".ts"))
		.map((entry) =>
			join(outdir, resolve(packageRoot, entry).slice(root.length)).replace(
				/\.ts$/,
				".js",
			),
		);
	await run(command, args, { cwd: packageRoot, maxBuffer: 64 * 1024 * 1024 });
	return builtEntries;
};

describe("build output of @senly/core", () => {
	beforeAll(async () => {
		const manifest = manifestSchema.parse(
			JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")),
		);
		nodeOutdir = await mkdtemp(join(tmpdir(), "senly-node-build-"));
		browserOutdir = await mkdtemp(join(tmpdir(), "senly-browser-build-"));
		typesOutdir = await mkdtemp(join(tmpdir(), "senly-types-build-"));

		const [builtNode, builtBrowser] = await Promise.all([
			runBuildScript(manifest.scripts["build:js:node"], nodeOutdir),
			runBuildScript(manifest.scripts["build:js:browser"], browserOutdir),
			run(
				tscBin,
				[
					"--project",
					"tsconfig.build.json",
					"--outDir",
					typesOutdir,
					"--incremental",
					"false",
				],
				{ cwd: packageRoot, maxBuffer: 64 * 1024 * 1024 },
			),
		]);
		nodeEntries = builtNode;
		browserEntries = builtBrowser;
		declarationEntries = Object.values(manifest.exports).flatMap((entry) => {
			const types = entry instanceof Object ? entry.types : undefined;
			if (types === undefined) return [];
			const relative = types.replace(/^\.\/dist\//, "");
			const file = join(typesOutdir, relative);
			return existsSync(file) ? [file] : [];
		});
	}, 300_000);

	afterAll(async () => {
		await Promise.all(
			[nodeOutdir, browserOutdir, typesOutdir].flatMap((dir) =>
				dir ? [rm(dir, { recursive: true, force: true })] : [],
			),
		);
	});

	test("node entry points load without BullMQ, provider implementations or chain clients", async () => {
		expect(nodeEntries).toContain(join(nodeOutdir, "index.js"));
		const loaded = await reachablePackages(nodeEntries, nodeOutdir);
		const offenders = providerImports(loaded);

		expect(loaded.has("@senly/shared")).toBe(true);
		expect(loaded.get("bullmq")).toBeUndefined();
		expect(offenders).toEqual([]);
	});

	test("browser entry points exclude provider implementations and chain clients", async () => {
		expect(browserEntries.length).toBeGreaterThan(0);
		const loaded = await reachablePackages(browserEntries, browserOutdir);

		expect(loaded.has("zod")).toBe(true);
		expect(providerImports(loaded)).toEqual([]);
	});

	test("public declarations exclude provider implementations and chain clients", async () => {
		expect(declarationEntries).toContain(join(typesOutdir, "index.d.ts"));
		const loaded = await reachablePackages(
			declarationEntries,
			typesOutdir,
			true,
		);

		expect(loaded.has("@senly/shared")).toBe(true);
		expect(providerImports(loaded)).toEqual([]);
	});
});

test("follows provider and chain references through chunks, dynamic imports and types", async () => {
	const fixtureDir = await mkdtemp(join(tmpdir(), "senly-lazy-peer-meta-"));
	try {
		const subDir = join(fixtureDir, "chunks");
		await mkdir(subDir, { recursive: true });

		const jsEntry = join(fixtureDir, "index.js");
		const jsChunk = join(subDir, "chain.js");
		await writeFile(jsEntry, 'import "./chunks/chain.js";\n');
		await writeFile(
			jsChunk,
			[
				'import { createPublicClient } from "viem";',
				'const chains = require("viem/chains");',
				'import { address } from "@solana/kit";',
				'export { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";',
				'import { demo } from "@senly/provider/example";',
				'import { client } from "@senly/provider/client";',
				"export const used = [createPublicClient, chains, address, demo,client];",
			].join("\n"),
		);

		const jsOffenders = providerImports(
			await reachablePackages([jsEntry], fixtureDir),
		);
		expect(jsOffenders).toEqual([
			["viem", "chunks/chain.js"],
			["@solana/kit", "chunks/chain.js"],
			["@solana-program/token", "chunks/chain.js"],
			["@senly/provider/example", "chunks/chain.js"],
			["viem/chains", "chunks/chain.js"],
		]);

		const dynamicOnly = join(fixtureDir, "dynamic.js");
		await writeFile(
			dynamicOnly,
			'export const load = () => [import("viem"), import("@solana/kit"), import("@solana-program/token"), import("@senly/provider/example")];\n',
		);
		expect(
			providerImports(await reachablePackages([dynamicOnly], fixtureDir)),
		).toEqual([
			["viem", "dynamic.js"],
			["@solana/kit", "dynamic.js"],
			["@solana-program/token", "dynamic.js"],
			["@senly/provider/example", "dynamic.js"],
		]);

		const dtsEntry = join(fixtureDir, "index.d.ts");
		const dtsChunk = join(subDir, "types.d.ts");
		const dtsRef = join(subDir, "ref.d.ts");
		await writeFile(
			dtsEntry,
			'export * from "./chunks/types.js";\nexport * from "./chunks/ref.js";\n',
		);
		await writeFile(
			dtsChunk,
			[
				'import type { Address } from "viem";',
				'export type Sol = import("@solana/kit").Address;',
				'export type Token = import("@solana-program/token").Token;',
				'export type Definition = import("@senly/provider/example/contracts").Definition;',
				'export type Shared = import("@senly/provider/transfer-contract").Shared;',
				"export type AnyAddress = Address;",
			].join("\n"),
		);
		await writeFile(dtsRef, '/// <reference types="viem" />\n');
		const dtsOffenders = providerImports(
			await reachablePackages([dtsEntry], fixtureDir, true),
		);
		expect(dtsOffenders).toEqual([
			["viem", "chunks/ref.d.ts"],
			["@solana/kit", "chunks/types.d.ts"],
			["@solana-program/token", "chunks/types.d.ts"],
			["@senly/provider/example/contracts", "chunks/types.d.ts"],
		]);
	} finally {
		await rm(fixtureDir, { recursive: true, force: true });
	}
});
