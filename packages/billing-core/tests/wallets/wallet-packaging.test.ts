import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const packagesRoot = fileURLToPath(new URL("../../..", import.meta.url));
const billingCore = join(packagesRoot, "billing-core");

const WALLET_LIBRARIES = /^(viem|@walletconnect\/universal-provider)(\/|$)/;
const WALLET_SUBPATHS = /^@senly\/billing-core\/wallets\//;
const SPECIFIER =
	/(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
const SOURCE_SUFFIXES = ["", ".ts", ".tsx", ".svelte", ".vue", "/index.ts"];

type Manifest = {
	name: string;
	dependencies?: Readonly<Record<string, string>>;
	peerDependencies?: Readonly<Record<string, string>>;
	peerDependenciesMeta?: Readonly<Record<string, { optional?: boolean }>>;
};

type EntrySize = { minified: number; gzipped: number };

function entrySizes(): Readonly<Record<string, EntrySize>> {
	return JSON.parse(
		readFileSync(new URL("./entry-sizes.json", import.meta.url), "utf8"),
	);
}

function manifestOf(dir: string): Manifest {
	return JSON.parse(
		readFileSync(join(packagesRoot, dir, "package.json"), "utf8"),
	);
}

function sourceFile(from: string, specifier: string): string | null {
	const base = resolve(dirname(from), specifier.replace(/\.js$/, ""));
	for (const suffix of SOURCE_SUFFIXES) {
		const candidate = `${base}${suffix}`;
		if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
	}
	return null;
}

function bareImports(entry: string): Map<string, string> {
	const found = new Map<string, string>();
	const seen = new Set<string>();
	const queue = [entry];
	while (queue.length > 0) {
		const file = queue.pop();
		if (file === undefined || seen.has(file)) continue;
		seen.add(file);
		const source = readFileSync(file, "utf8");
		for (const match of source.matchAll(SPECIFIER)) {
			const specifier = match[1] ?? match[2];
			if (specifier === undefined) continue;
			if (specifier.startsWith(".")) {
				const next = sourceFile(file, specifier);
				if (next !== null && !/\.(css|svg|json)$/.test(next)) queue.push(next);
				continue;
			}
			found.set(specifier, file);
		}
	}
	return found;
}

describe("wallet entries stay out of the main entries", () => {
	it.each([
		["@senly/billing-core", "billing-core/src/index.ts"],
		["@senly/react", "react/src/index.ts"],
		["@senly/vue", "vue/src/index.ts"],
		["@senly/svelte", "svelte/src/index.ts"],
	])(
		"%s main entry imports neither viem nor @walletconnect/universal-provider",
		(_name, entry) => {
			const imports = bareImports(join(packagesRoot, entry));
			expect(imports.size).toBeGreaterThan(0);
			const offending = [...imports].filter(
				([specifier]) =>
					WALLET_LIBRARIES.test(specifier) || WALLET_SUBPATHS.test(specifier),
			);
			expect(offending).toEqual([]);
		},
	);

	it("the EVM entry does not import the WalletConnect library", () => {
		const imports = [
			...bareImports(join(billingCore, "src/wallets/evm.ts")).keys(),
		];
		expect(imports).toContain("viem");
		expect(
			imports.filter((specifier) => specifier.startsWith("@walletconnect/")),
		).toEqual([]);
	});
});

describe("wallet packaging", () => {
	const manifests = ["senly", "billing-core", "react", "vue", "svelte"].map(
		manifestOf,
	);

	it("gives each shared library the same range in senly, billing-core and the three framework packages", () => {
		const ranges = new Map<string, Map<string, string>>();
		for (const manifest of manifests) {
			for (const [name, range] of Object.entries({
				...manifest.dependencies,
				...manifest.peerDependencies,
			})) {
				if (range.startsWith("workspace:")) continue;
				const byPackage = ranges.get(name) ?? new Map<string, string>();
				byPackage.set(manifest.name, range);
				ranges.set(name, byPackage);
			}
		}
		const mismatched = [...ranges].flatMap(([name, byPackage]) =>
			new Set(byPackage.values()).size > 1
				? [[name, Object.fromEntries(byPackage)]]
				: [],
		);
		expect(mismatched).toEqual([]);
		for (const library of ["viem", "@walletconnect/universal-provider"])
			expect(ranges.get(library)?.size ?? 0).toBeGreaterThanOrEqual(4);
	});

	it("keeps viem and the WalletConnect library optional peers, never dependencies", () => {
		for (const manifest of manifests.slice(1)) {
			for (const library of ["viem", "@walletconnect/universal-provider"]) {
				expect(manifest.dependencies?.[library]).toBeUndefined();
				expect(manifest.peerDependencies?.[library]).toBeDefined();
				expect(manifest.peerDependenciesMeta?.[library]?.optional).toBe(true);
			}
		}
	});

	it.each(Object.entries(entrySizes()))(
		"keeps %s with its peers within 10%% of the recorded minified and gzipped size",
		async (entry, recorded) => {
			const build = await Bun.build({
				entrypoints: [join(billingCore, "src", `${entry}.ts`)],
				target: "browser",
				format: "esm",
				minify: true,
			});
			expect(build.success).toBe(true);
			const code = (await build.outputs[0]?.text()) ?? "";
			expect(code.length).toBeLessThanOrEqual(recorded.minified * 1.1);
			expect(Bun.gzipSync(code).length).toBeLessThanOrEqual(
				recorded.gzipped * 1.1,
			);
		},
		60_000,
	);
});
