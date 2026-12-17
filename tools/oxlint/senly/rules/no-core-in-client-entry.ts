import { posix } from "node:path";

import type { ESTree } from "@oxlint/plugins";
import { defineRule } from "@oxlint/plugins";

import { moduleRequestVisitor } from "./provider-import-boundary.ts";

const CLIENT_SOURCE_FILE =
	/(?:^|\/)packages\/(react|vue|svelte|billing-core|ui)\/src\/(.+)$/;
const SERVER_SUBPATH = /^server(?:\.[^./]+|\/|$)/;
const CORE_PACKAGE = "@senly/core";

export interface ClientSourceFile {
	packageName: string;
	file: string;
}

export const clientSourceFile = (filename: string): ClientSourceFile | null => {
	const match = CLIENT_SOURCE_FILE.exec(filename.replaceAll("\\", "/"));
	if (!match) return null;
	const packageDir = match[1];
	const file = match[2];
	if (packageDir === undefined || file === undefined) return null;
	if (SERVER_SUBPATH.test(file)) return null;
	return { packageName: `@senly/${packageDir}`, file };
};

const isRelativeCoreImport = (
	packageDir: string,
	file: string,
	specifier: string,
): boolean => {
	if (!specifier.startsWith(".")) return false;
	const resolved = posix.normalize(
		posix.join("packages", packageDir, "src", posix.dirname(file), specifier),
	);
	return (
		resolved === "packages/senly" || resolved.startsWith("packages/senly/")
	);
};

export const isCoreImport = (
	source: ClientSourceFile,
	specifier: string,
): boolean => {
	if (specifier === CORE_PACKAGE || specifier.startsWith(`${CORE_PACKAGE}/`)) {
		return true;
	}
	const packageDir = source.packageName.slice("@senly/".length);
	return isRelativeCoreImport(packageDir, source.file, specifier);
};

const requireLiteralSpecifier = (
	node: ESTree.CallExpression,
): string | null => {
	if (
		node.callee.type !== "Identifier" ||
		node.callee.name !== "require" ||
		node.arguments.length === 0
	) {
		return null;
	}
	const first = node.arguments[0];
	if (
		first !== undefined &&
		first.type === "Literal" &&
		(first.raw.startsWith('"') || first.raw.startsWith("'"))
	) {
		return String(first.value);
	}
	if (
		first !== undefined &&
		first.type === "TemplateLiteral" &&
		first.expressions.length === 0
	) {
		return first.quasis[0]?.value.cooked ?? null;
	}
	return null;
};

export const noCoreInClientEntryRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description:
				"Disallow importing @senly/core from client entries of @senly/react, @senly/vue, @senly/svelte, @senly/billing-core, and @senly/ui.",
		},
		messages: {
			coreImport:
				"`{{packageName}}` client source `{{file}}` imports `{{specifier}}`. Browser entries must not pull in `@senly/core`; move shared browser types or helpers to `@senly/shared` or `@senly/billing-core`.",
		},
	},
	createOnce(context) {
		let source: ClientSourceFile | null = null;
		const reportImport = (node: ESTree.Node, specifier: string) => {
			if (source === null || !isCoreImport(source, specifier)) return;
			context.report({
				node,
				messageId: "coreImport",
				data: {
					packageName: source.packageName,
					file: source.file,
					specifier,
				},
			});
		};
		const visitor = moduleRequestVisitor(({ node, specifier }) => {
			reportImport(node, specifier);
		});
		return {
			before() {
				source = clientSourceFile(context.filename);
				return source !== null;
			},
			...visitor,
			CallExpression(node) {
				const specifier = requireLiteralSpecifier(node);
				if (specifier !== null) reportImport(node, specifier);
			},
		};
	},
});
