import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { STABLECOIN_CATALOG } from "@senly/provider/stablecoins/catalog";
import { describe, expect, it } from "vitest";

import provider from "../../../provider/package.json" with { type: "json" };
import core from "../../package.json" with { type: "json" };

const providerRoot = resolve(import.meta.dirname, "../../../provider");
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
	it("reports the published peer ranges for every stablecoin client", () => {
		const peers = STABLECOIN_CATALOG.flatMap((entry) => entry.peers);
		expect(
			Object.fromEntries(peers.map(({ name, range }) => [name, range])),
		).toEqual(
			Object.fromEntries(
				chainPeers.map((name) => [name, provider.peerDependencies[name]]),
			),
		);
	});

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
					!["node:crypto", "zod", "@senly/errors", "@senly/shared"].includes(
						name,
					) && !name.startsWith("."),
			),
		).toEqual([]);
	});
});
