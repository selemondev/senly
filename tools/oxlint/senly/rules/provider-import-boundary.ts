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
const PACKAGE_NAME = "@senly/core";
const NEUTRAL_SUBPATHS = new Set([
	"@senly/provider/client",
	"@senly/provider/transfer-contract",
]);
const SOURCE_FILE = /(?:^|\/)packages\/senly\/src\/(.+)$/;
const MODULE_SUFFIX = /(?:\/index)?(?:\.[cm]?[jt]sx?)?\/?$/;

export interface ModuleRequest {
	node: ESTree.Node;
	specifier: string;
	typeOnly: boolean;
}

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

export const readLayout = () => ({
	entries: packageEntries(),
	neutral: new Set(
		readdirSync(join(SOURCE_ROOT, "providers"), { withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => "providers/" + entry.name.replace(MODULE_SUFFIX, "")),
	),
});

type Layout = ReturnType<typeof readLayout>;

const violatesBoundary = (
	importer: string,
	specifier: string,
	layout: Layout,
): boolean => {
	if (specifier.startsWith("@senly/provider/"))
		return !NEUTRAL_SUBPATHS.has(specifier);
	if (
		specifier.startsWith(PACKAGE_NAME + "/") &&
		!layout.entries.has(specifier)
	)
		return true;
	const local = specifier.startsWith("@/core/")
		? specifier.slice("@/core/".length)
		: specifier.startsWith("@/")
			? specifier.slice("@/".length)
			: specifier.startsWith(".")
				? posix.join(posix.dirname(importer), specifier)
				: layout.entries.get(specifier);
	if (!local) return false;
	const resolved = posix.normalize(local).replace(MODULE_SUFFIX, "");
	if (resolved === "../../provider" || resolved.startsWith("../../provider/"))
		return true;
	return resolved.startsWith("providers/") && !layout.neutral.has(resolved);
};

export const literalSpecifier = (node: ESTree.Expression): string | null => {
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

export const providerImportVisitor = (
	getImporter: () => string | null,
	layout: Layout,
	report: (node: ESTree.Node, module: string) => void,
) => {
	const check = (node: ESTree.Node, specifier: string) => {
		const importer = getImporter();
		if (importer && violatesBoundary(importer, specifier, layout))
			report(node, specifier);
	};
	const dynamic = (node: ESTree.Expression) => {
		const specifier = literalSpecifier(node);
		if (specifier !== null) return check(node, specifier);
		if (
			getImporter() === "utils/optional-package.ts" &&
			node.type === "Identifier" &&
			node.name === "specifier"
		)
			return;
		report(node, "computed module name");
	};
	return {
		...moduleRequestVisitor(({ node, specifier }) => check(node, specifier)),
		ImportExpression(node: ESTree.ImportExpression) {
			dynamic(node.source);
		},
		CallExpression(node: ESTree.CallExpression) {
			const callee = node.callee;
			if (
				callee.type !== "Identifier" ||
				(callee.name !== "require" && callee.name !== "importPeer")
			)
				return;
			const arg = node.arguments[0];
			if (arg && arg.type !== "SpreadElement") dynamic(arg);
		},
	};
};

export const providerImportBoundaryRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description: "Keep concrete provider implementations out of core.",
		},
		messages: {
			providerImport:
				"Core cannot import `{{module}}`. Use a static module name and the shared @senly/provider contracts. Register concrete providers in the application.",
		},
	},
	createOnce(context) {
		let importer: string | null = null;
		return {
			before() {
				importer = sourceFile(context.filename);
				return importer !== null;
			},
			...providerImportVisitor(
				() => importer,
				readLayout(),
				(node, module) =>
					context.report({
						node,
						messageId: "providerImport",
						data: { module },
					}),
			),
		};
	},
});
