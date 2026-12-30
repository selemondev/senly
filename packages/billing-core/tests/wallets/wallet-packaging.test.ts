import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const packagesRoot = fileURLToPath(new URL("../../..", import.meta.url));
const billingCore = join(packagesRoot, "billing-core");

const SOLANA_LIBRARIES = [
	"@solana/kit",
	"@solana-program/token",
	"@wallet-standard/app",
	"@solana/wallet-standard-features",
	"@solana-mobile/wallet-standard-mobile",
];
const OPTIONAL_PEERS = [
	"viem",
	"@walletconnect/universal-provider",
	...SOLANA_LIBRARIES,
];
const WALLET_LIBRARIES = new RegExp(
	`^(${OPTIONAL_PEERS.map((name) => name.replace("/", "\\/")).join("|")})(\\/|$)`,
);
const WALLET_SUBPATHS = /^@senly\/billing-core\/wallets\//;
const typescript = new Bun.Transpiler({ loader: "ts" });
const tsx = new Bun.Transpiler({ loader: "tsx" });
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

function runtimeImports(file: string) {
	const source = readFileSync(file, "utf8");
	if (file.endsWith(".tsx")) return tsx.scanImports(source);
	if (!/\.(vue|svelte)$/.test(file)) return typescript.scanImports(source);
	const scripts = source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g);
	return Array.from(scripts).flatMap(([, script]) =>
		typescript.scanImports(script!),
	);
}

function bareImports(entry: string): Map<string, string> {
	const found = new Map<string, string>();
	const seen = new Set<string>();
	const queue = [entry];
	while (queue.length > 0) {
		const file = queue.pop();
		if (file === undefined || seen.has(file)) continue;
		seen.add(file);
		for (const { path: specifier } of runtimeImports(file)) {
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
	])("%s main entry imports none of the wallet libraries", (_name, entry) => {
		const imports = bareImports(join(packagesRoot, entry));
		expect(imports.size).toBeGreaterThan(0);
		const offending = [...imports].filter(
			([specifier]) =>
				WALLET_LIBRARIES.test(specifier) || WALLET_SUBPATHS.test(specifier),
		);
		expect(offending).toEqual([]);
	});

	it("the EVM entry does not import the WalletConnect library", () => {
		const imports = [
			...bareImports(join(billingCore, "src/wallets/evm.ts")).keys(),
		];
		expect(imports).toContain("viem");
		expect(
			imports.filter((specifier) => specifier.startsWith("@walletconnect/")),
		).toEqual([]);
	});

	it("the Solana entry imports the five Solana libraries and not the WalletConnect library or viem", () => {
		const imports = [
			...bareImports(join(billingCore, "src/wallets/solana.ts")).keys(),
		];
		expect(imports.sort()).toEqual([...SOLANA_LIBRARIES].sort());
	});

	it("the Tron entry imports no package at all", () => {
		expect([
			...bareImports(join(billingCore, "src/wallets/tron.ts")).keys(),
		]).toEqual([]);
	});
});

const RE_EXPORT = /export\s+(?:\*|\{[^}]*\})\s+from\s+["']([^"']+)["']/g;
const SFC_COMPONENT =
	/export\s+\{\s*default\s+as\s+(\w+)\s*\}\s+from\s+["'][^"']+\.(?:vue|svelte)["']/g;
const TSX_COMPONENT = /export\s+(?:function|const)\s+([A-Z]\w*)/g;

function exportedComponents(entry: string): string[] {
	const components: string[] = [];
	const seen = new Set<string>();
	const queue = [entry];
	while (queue.length > 0) {
		const file = queue.pop();
		if (file === undefined || seen.has(file)) continue;
		seen.add(file);
		const source = readFileSync(file, "utf8");
		for (const match of source.matchAll(SFC_COMPONENT))
			components.push(match[1]!);
		if (file.endsWith(".tsx"))
			for (const match of source.matchAll(TSX_COMPONENT))
				components.push(match[1]!);
		for (const [, specifier] of source.matchAll(RE_EXPORT)) {
			if (specifier === undefined || /\.(vue|svelte)$/.test(specifier))
				continue;
			const next = specifier.startsWith("@senly/billing-core/")
				? sourceFile(
						join(billingCore, "src", "index.ts"),
						`./${specifier.slice("@senly/billing-core/".length)}`,
					)
				: specifier.startsWith(".")
					? sourceFile(file, specifier)
					: null;
			if (next !== null) queue.push(next);
		}
	}
	return components;
}

describe("wallet connection exists only inside Checkout", () => {
	it.each(["react", "vue", "svelte"])(
		"@senly/%s exports Checkout and no component that connects a wallet",
		(dir) => {
			const entries = [
				"index.ts",
				"wallets/evm.ts",
				"wallets/walletconnect.ts",
				"wallets/solana.ts",
				"wallets/tron.ts",
			];
			const components = entries.flatMap((entry) =>
				exportedComponents(join(packagesRoot, dir, "src", entry)),
			);
			expect(components).toContain("Checkout");
			expect(components.filter((name) => /wallet|connect/i.test(name))).toEqual(
				[],
			);
		},
	);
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
		for (const library of OPTIONAL_PEERS)
			expect(ranges.get(library)?.size ?? 0).toBeGreaterThanOrEqual(4);
	});

	it("keeps viem, the WalletConnect library and the Solana libraries optional peers, never dependencies", () => {
		for (const manifest of manifests.slice(1)) {
			for (const library of OPTIONAL_PEERS) {
				expect(manifest.dependencies?.[library]).toBeUndefined();
				expect(manifest.peerDependencies?.[library]).toBeDefined();
				expect(manifest.peerDependenciesMeta?.[library]?.optional).toBe(true);
			}
		}
	});

	it("adds no peer for the Tron entry: every peer is a framework or a library another wallet entry imports", () => {
		const frameworks = ["react", "vue", "svelte"];
		for (const manifest of manifests.slice(1))
			for (const peer of Object.keys(manifest.peerDependencies ?? {}))
				expect([...OPTIONAL_PEERS, ...frameworks]).toContain(peer);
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
