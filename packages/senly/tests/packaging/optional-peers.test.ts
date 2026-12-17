import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const packageRoot = resolve(import.meta.dirname, "../..");
// SAFETY: package.json is this package's own manifest with dependency maps.
const manifest = JSON.parse(
	readFileSync(join(packageRoot, "package.json"), "utf8"),
) as {
	dependencies: Record<string, string>;
	peerDependencies: Record<string, string>;
	peerDependenciesMeta: Record<string, { optional?: boolean }>;
};

const OPTIONAL_PEERS = [
	"pg",
	"mysql2",
	"ioredis",
	"bullmq",
	"@aws-sdk/client-s3",
	"@aws-sdk/s3-request-presigner",
	"viem",
	"@solana/kit",
	"@solana-program/token",
];

const sourceFiles = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory()
			? sourceFiles(join(dir, entry.name))
			: entry.name.endsWith(".ts")
				? [join(dir, entry.name)]
				: [],
	);

describe("optional peer dependencies", () => {
	it("lists each driver and client as an optional peer, not a dependency", () => {
		for (const name of OPTIONAL_PEERS) {
			expect(manifest.dependencies[name], `${name} dependency`).toBeUndefined();
			expect(manifest.peerDependencies[name], `${name} peer`).toBeTypeOf(
				"string",
			);
			expect(
				manifest.peerDependenciesMeta[name]?.optional,
				`${name} optional`,
			).toBe(true);
		}
	});

	it("never imports an optional package as a runtime value at module load", () => {
		const specifiers = OPTIONAL_PEERS.map((name) =>
			name.replace(/[/.]/g, "\\$&"),
		).join("|");
		const staticValueImport = new RegExp(
			`^(?:import|export)\\s+(?!type\\b)[^;]*?\\bfrom\\s+["'](?:${specifiers})(?:/[^"']*)?["']`,
			"gm",
		);
		const offenders = sourceFiles(join(packageRoot, "src")).filter(
			(file) =>
				staticValueImport.test(readFileSync(file, "utf8")) ||
				((staticValueImport.lastIndex = 0), false),
		);
		expect(offenders).toEqual([]);
	});

	it("loads optional packages only through importPeer, so app bundlers never resolve them", () => {
		const specifiers = [
			...OPTIONAL_PEERS,
			"@opentelemetry/api",
			"drizzle-orm/mysql2",
			"drizzle-orm/node-postgres",
		]
			.map((name) => name.replace(/[/.]/g, "\\$&"))
			.join("|");
		const literalImport = new RegExp(
			`\\bimport\\(\\s*["'](?:${specifiers})(?:/[^"']*)?["']\\s*\\)`,
		);
		const offenders = sourceFiles(join(packageRoot, "src")).filter((file) =>
			literalImport.test(readFileSync(file, "utf8")),
		);
		expect(offenders).toEqual([]);
	});

	it("gives the Tron family no library: only fetch, node:crypto and in-repo modules", () => {
		const declared = [
			...Object.keys(manifest.dependencies),
			...Object.keys(manifest.peerDependencies),
		];
		expect(declared.filter((name) => /tron/i.test(name))).toEqual([]);
		const specifier =
			/\bfrom\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']/g;
		const imported = sourceFiles(
			join(packageRoot, "src/providers/stablecoins/tron"),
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
					!name.startsWith("@/core/") &&
					!name.startsWith("."),
			),
		).toEqual([]);
	});
});
