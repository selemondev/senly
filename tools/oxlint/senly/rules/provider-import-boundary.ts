import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import type { ESTree } from "@oxlint/plugins";
import { defineRule } from "@oxlint/plugins";

export const SOURCE_ROOT = fileURLToPath(
	new URL("../../../../packages/senly/src/", import.meta.url),
);
const PACKAGE_FILE = fileURLToPath(
	new URL("../../../../packages/senly/package.json", import.meta.url),
);
const BASELINE_FILE = fileURLToPath(
	new URL("../provider-import-boundary-baseline.json", import.meta.url),
);

const PACKAGE_NAME = "@senly/core";
const TYPE_ONLY = "type:";
const COMPOSITION_ROOTS = new Set(["context/init.ts", "index.ts"]);
const PROVIDER_OFF_LIMITS = new Set(["db", "queue", "ledger"]);
const SOURCE_FILE = /(?:^|\/)packages\/senly\/src\/(.+)$/;
const MODULE_SUFFIX = /(?:\/index)?(?:\.[cm]?[jt]sx?)?\/?$/;

export interface Violation {
	messageId: "providerImport" | "crossProvider" | "providerInfrastructure";
	module: string;
	owner: string;
	provider: string;
}

export interface ModuleRequest {
	node: ESTree.Node;
	specifier: string;
	typeOnly: boolean;
}

export type Baseline = ReadonlyMap<string, ReadonlySet<string>>;

interface PackageManifest {
	exports: Readonly<Record<string, { "dev-source"?: { types?: string } }>>;
}

const sourceFile = (filename: string): string | null =>
	SOURCE_FILE.exec(filename.replaceAll("\\", "/"))?.[1] ?? null;

const packageEntries = (): ReadonlyMap<string, string> => {
	// SAFETY: packages/senly/package.json is checked in and maps each export to a dev-source entry.
	const manifest = JSON.parse(
		readFileSync(PACKAGE_FILE, "utf8"),
	) as PackageManifest;
	return new Map(
		Object.entries(manifest.exports).flatMap(([subpath, entry]) => {
			const types = entry["dev-source"]?.types;
			return types?.startsWith("./src/")
				? [[posix.join(PACKAGE_NAME, subpath), types.slice("./src/".length)]]
				: [];
		}),
	);
};

const sourceModule = (
	importer: string,
	specifier: string,
	entries: ReadonlyMap<string, string>,
): string | null => {
	const resolved = specifier.startsWith("@/core/")
		? specifier.slice("@/core/".length)
		: specifier.startsWith("@/test-support/")
			? null
			: specifier.startsWith("@/")
				? specifier.slice("@/".length)
				: specifier.startsWith(".")
					? posix.join(posix.dirname(importer), specifier)
					: (entries.get(specifier) ?? null);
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

export interface Layout {
	providers: ReadonlySet<string>;
	entries: ReadonlyMap<string, string>;
}

export const readLayout = (): Layout => ({
	providers: new Set(
		readdirSync(join(SOURCE_ROOT, "providers"), {
			withFileTypes: true,
		}).flatMap((entry) => (entry.isDirectory() ? [entry.name] : [])),
	),
	entries: packageEntries(),
});

export const boundaryViolation = (
	importer: string,
	specifier: string,
	layout: Layout,
): Violation | null => {
	const module = sourceModule(importer, specifier, layout.entries);
	if (module === null) return null;
	const provider = providerOf(module, layout.providers);
	const owner = providerOf(importer, layout.providers);
	if (owner === null) {
		if (provider === null || COMPOSITION_ROOTS.has(importer)) return null;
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

export const baselineEntry = (module: string, typeOnly: boolean): string =>
	typeOnly ? `${TYPE_ONLY}${module}` : module;

export const loadBaseline = (): Baseline => {
	// SAFETY: the baseline file is checked in and maps importer files to imported modules.
	const pairs = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Readonly<
		Record<string, readonly string[]>
	>;
	return new Map(
		Object.entries(pairs).map(([file, modules]) => [file, new Set(modules)]),
	);
};

const literalSpecifier = (node: ESTree.Expression): string | null => {
	if (node.type === "Literal") return String(node.value);
	if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
		return node.quasis[0]?.value.cooked ?? null;
	}
	return null;
};

export const moduleRequestVisitor = (
	onRequest: (request: ModuleRequest) => void,
) => ({
	ImportDeclaration(node: ESTree.ImportDeclaration) {
		onRequest({
			node: node.source,
			specifier: node.source.value,
			typeOnly: node.importKind === "type",
		});
	},
	ExportNamedDeclaration(node: ESTree.ExportNamedDeclaration) {
		if (node.source === null) return;
		onRequest({
			node: node.source,
			specifier: node.source.value,
			typeOnly: node.exportKind === "type",
		});
	},
	ExportAllDeclaration(node: ESTree.ExportAllDeclaration) {
		onRequest({
			node: node.source,
			specifier: node.source.value,
			typeOnly: node.exportKind === "type",
		});
	},
	ImportExpression(node: ESTree.ImportExpression) {
		const specifier = literalSpecifier(node.source);
		if (specifier === null) return;
		onRequest({ node: node.source, specifier, typeOnly: false });
	},
	TSImportType(node: ESTree.TSImportType) {
		onRequest({
			node: node.source,
			specifier: node.source.value,
			typeOnly: true,
		});
	},
	TSImportEqualsDeclaration(node: ESTree.TSImportEqualsDeclaration) {
		if (node.moduleReference.type !== "TSExternalModuleReference") return;
		const source = node.moduleReference.expression;
		onRequest({
			node: source,
			specifier: source.value,
			typeOnly: node.importKind === "type",
		});
	},
});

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
				runtimeImport:
					"`{{owner}}` imports `{{module}}` at runtime. The provider import baseline allows only a type import here.",
			},
		},
		createOnce(context) {
			let importer: string | null = null;
			let layout: Layout | null = null;
			const visitor = moduleRequestVisitor(({ node, specifier, typeOnly }) => {
				if (importer === null || layout === null) return;
				const violation = boundaryViolation(importer, specifier, layout);
				if (violation === null) return;
				const allowed = baseline.get(importer);
				if (allowed?.has(violation.module)) return;
				const typeAllowed = allowed?.has(baselineEntry(violation.module, true));
				if (typeOnly && typeAllowed) return;
				context.report({
					node,
					messageId: typeAllowed ? "runtimeImport" : violation.messageId,
					data: {
						module: violation.module,
						owner: violation.owner,
						provider: violation.provider,
					},
				});
			});
			return {
				before() {
					importer = sourceFile(context.filename);
					if (importer === null) return false;
					layout ??= readLayout();
					return true;
				},
				...visitor,
			};
		},
	});
