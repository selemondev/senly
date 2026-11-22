import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import type { ESTree } from "@oxlint/plugins";
import { defineRule } from "@oxlint/plugins";

export const SOURCE_ROOT = fileURLToPath(
	new URL("../../../../packages/senly/src/", import.meta.url),
);
const BASELINE_FILE = fileURLToPath(
	new URL("../provider-import-boundary-baseline.json", import.meta.url),
);

const COMPOSITION_ROOTS = new Set(["context/init.ts", "index.ts"]);
const PROVIDER_OFF_LIMITS = new Set(["db", "queue", "ledger"]);
const SOURCE_FILE = /(?:^|\/)packages\/senly\/src\/(.+)$/;
const MODULE_SUFFIX = /(?:\.[cm]?[jt]sx?)?(?:\/index)?\/?$/;

export interface Violation {
	messageId: "providerImport" | "crossProvider" | "providerInfrastructure";
	module: string;
	owner: string;
	provider: string;
}

export type Baseline = ReadonlyMap<string, ReadonlySet<string>>;

const sourceFile = (filename: string): string | null =>
	SOURCE_FILE.exec(filename.replaceAll("\\", "/"))?.[1] ?? null;

const sourceModule = (importer: string, specifier: string): string | null => {
	const resolved = specifier.startsWith("@/core/")
		? specifier.slice("@/core/".length)
		: specifier.startsWith("@/test-support/")
			? null
			: specifier.startsWith("@/")
				? specifier.slice("@/".length)
				: specifier.startsWith(".")
					? posix.join(posix.dirname(importer), specifier)
					: null;
	if (resolved === null || resolved.startsWith("..")) return null;
	return resolved.replace(MODULE_SUFFIX, "");
};

const providerOf = (
	path: string,
	providers: ReadonlySet<string>,
): string | null => {
	const [root, name, ...rest] = path.split("/");
	if (root !== "providers" || name === undefined) return null;
	return rest.length > 0 || providers.has(name) ? name : null;
};

export const providerNames = (): ReadonlySet<string> =>
	new Set(
		readdirSync(join(SOURCE_ROOT, "providers"), {
			withFileTypes: true,
		}).flatMap((entry) => (entry.isDirectory() ? [entry.name] : [])),
	);

export const boundaryViolation = (
	importer: string,
	specifier: string,
	providers: ReadonlySet<string>,
): Violation | null => {
	const module = sourceModule(importer, specifier);
	if (module === null) return null;
	const provider = providerOf(module, providers);
	const owner = providerOf(importer, providers);
	if (owner === null) {
		if (
			provider === null ||
			importer.startsWith("providers/") ||
			COMPOSITION_ROOTS.has(importer)
		) {
			return null;
		}
		return { messageId: "providerImport", module, owner: importer, provider };
	}
	if (provider !== null && provider !== owner) {
		return { messageId: "crossProvider", module, owner, provider };
	}
	const layer = module.split("/")[0] ?? "";
	if (PROVIDER_OFF_LIMITS.has(layer)) {
		return {
			messageId: "providerInfrastructure",
			module,
			owner,
			provider: layer,
		};
	}
	return null;
};

export const loadBaseline = (): Baseline => {
	// SAFETY: the baseline file is checked in and maps importer files to imported modules.
	const pairs = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Readonly<
		Record<string, readonly string[]>
	>;
	return new Map(
		Object.entries(pairs).map(([file, modules]) => [file, new Set(modules)]),
	);
};

type LiteralNode = Extract<ESTree.Expression, { type: "Literal" }>;

export const createProviderImportBoundaryRule = (baseline: Baseline) =>
	defineRule({
		meta: {
			type: "problem",
			docs: {
				description:
					"Keep provider modules behind the composition root so core code never names a payment provider.",
			},
			messages: {
				providerImport:
					"`{{owner}}` imports `{{module}}` from the {{provider}} provider. Only context/init.ts and the package root import providers; core code calls the provider port.",
				crossProvider:
					"The {{owner}} provider imports `{{module}}` from the {{provider}} provider. Providers never import each other.",
				providerInfrastructure:
					"The {{owner}} provider imports `{{module}}` from the {{provider}} layer. Providers never import the database layer, the queue or the ledger.",
			},
		},
		createOnce(context) {
			let importer: string | null = null;
			let providers: ReadonlySet<string> | null = null;
			const check = (source: LiteralNode) => {
				if (importer === null || providers === null) return;
				const violation = boundaryViolation(
					importer,
					String(source.value),
					providers,
				);
				if (violation === null) return;
				if (baseline.get(importer)?.has(violation.module)) return;
				context.report({
					node: source,
					messageId: violation.messageId,
					data: {
						module: violation.module,
						owner: violation.owner,
						provider: violation.provider,
					},
				});
			};
			return {
				before() {
					importer = sourceFile(context.filename);
					if (importer === null) return false;
					providers ??= providerNames();
					return true;
				},
				ImportDeclaration(node) {
					check(node.source);
				},
				ExportNamedDeclaration(node) {
					if (node.source !== null) check(node.source);
				},
				ExportAllDeclaration(node) {
					check(node.source);
				},
				ImportExpression(node) {
					if (node.source.type === "Literal") check(node.source);
				},
				TSImportType(node) {
					check(node.source);
				},
			};
		},
	});
