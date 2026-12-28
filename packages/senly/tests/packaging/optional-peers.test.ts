import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import provider from "../../../provider/package.json" with { type: "json" };
import core from "../../package.json" with { type: "json" };

const coreRoot = resolve(import.meta.dirname, "../..");
const providerRoot = resolve(coreRoot, "../provider");
const corePeers = [
	"pg",
	"mysql2",
	"ioredis",
	"bullmq",
	"@aws-sdk/client-s3",
	"@aws-sdk/s3-request-presigner",
	"@opentelemetry/api",
] satisfies (keyof typeof core.peerDependenciesMeta)[];
const chainPeers = [
	"viem",
	"@solana/kit",
	"@solana-program/token",
] satisfies (keyof typeof provider.peerDependenciesMeta)[];
const optionalPeers = [...corePeers, ...chainPeers];

const sourceFiles = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory()
			? sourceFiles(join(dir, entry.name))
			: entry.name.endsWith(".ts")
				? [join(dir, entry.name)]
				: [],
	);

describe("optional peer dependencies", () => {
	const sources = [coreRoot, providerRoot].flatMap((root) =>
		sourceFiles(join(root, "src")),
	);
	it("keeps drivers optional in Core and chain clients optional in Provider", () => {
		for (const name of optionalPeers) {
			expect(Object.hasOwn(core.dependencies, name), name).toBe(false);
			expect(Object.hasOwn(provider.dependencies, name), name).toBe(false);
		}
		for (const name of corePeers) {
			expect(core.peerDependencies[name], name).toBeTypeOf("string");
			expect(core.peerDependenciesMeta[name].optional, name).toBe(true);
		}
		for (const name of chainPeers) {
			expect(provider.peerDependencies[name], name).toBeTypeOf("string");
			expect(provider.peerDependenciesMeta[name].optional, name).toBe(true);
			expect(Object.hasOwn(core.peerDependencies, name), name).toBe(false);
		}
	});

	it("never imports an optional package as a runtime value at module load", () => {
		const specifiers = optionalPeers
			.map((name) => name.replace(/[/.]/g, "\\$&"))
			.join("|");
		const staticValueImport = new RegExp(
			`^(?:import|export)\\s+(?!type\\b)[^;]*?\\bfrom\\s+["'](?:${specifiers})(?:/[^"']*)?["']`,
			"m",
		);
		const offenders = sources.filter((file) =>
			staticValueImport.test(readFileSync(file, "utf8")),
		);
		expect(offenders).toEqual([]);
	});

	it("loads optional packages only through importPeer, so app bundlers never resolve them", () => {
		const specifiers = [
			...optionalPeers,
			"drizzle-orm/mysql2",
			"drizzle-orm/node-postgres",
		]
			.map((name) => name.replace(/[/.]/g, "\\$&"))
			.join("|");
		const literalImport = new RegExp(
			`\\bimport\\(\\s*["'](?:${specifiers})(?:/[^"']*)?["']\\s*\\)`,
		);
		const offenders = sources.filter((file) =>
			literalImport.test(readFileSync(file, "utf8")),
		);
		expect(offenders).toEqual([]);
	});

	it("gives the Tron family no library: only fetch, node:crypto and in-repo modules", () => {
		const declared = [
			...Object.keys(provider.dependencies),
			...Object.keys(provider.peerDependencies),
		];
		expect(declared.filter((name) => /tron/i.test(name))).toEqual([]);
		const specifier =
			/\bfrom\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']/g;
		const imported = sourceFiles(
			join(providerRoot, "src/stablecoins/tron"),
		).flatMap((file) =>
			[...readFileSync(file, "utf8").matchAll(specifier)].map(
				(match) => match[1] ?? match[2] ?? "",
			),
		);
		expect(imported.length).toBeGreaterThan(0);
		expect(
			imported.filter(
				(name) =>
					!["node:crypto", "zod", "@senly/errors"].includes(name) &&
					!name.startsWith("."),
			),
		).toEqual([]);
	});
});
