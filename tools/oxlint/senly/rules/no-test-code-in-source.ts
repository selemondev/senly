import { posix } from "node:path";

import type { ESTree } from "@oxlint/plugins";
import { defineRule } from "@oxlint/plugins";

import { moduleRequestVisitor } from "./provider-import-boundary.ts";

const SOURCE_FILE = /(?:^|\/)packages\/senly\/src\/(.+)$/;
const TEST_FILE = /\.(?:test|spec)\.[^./]+$/;
const TESTING_FOLDER = /(?:^|\/)(?:testing|__tests__)(?:\/|$)/;

const BANNED_TEST_SPECIFIERS = new Set([
	"vitest",
	"bun:test",
	"node:test",
	"@/test-support",
]);

const BANNED_TEST_PREFIXES = [
	"vitest/",
	"@vitest/",
	"node:test/",
	"@/test-support/",
] as const;

export const coreSourceFile = (filename: string): string | null =>
	SOURCE_FILE.exec(filename.replaceAll("\\", "/"))?.[1] ?? null;

export const isTestSourcePath = (
	file: string,
): "testFolder" | "testFile" | null => {
	if (TESTING_FOLDER.test(file)) return "testFolder";
	if (TEST_FILE.test(file)) return "testFile";
	return null;
};

const isRelativeTestsImport = (file: string, specifier: string): boolean => {
	if (!specifier.startsWith(".")) return false;
	const resolved = posix.normalize(
		posix.join("src", posix.dirname(file), specifier),
	);
	return resolved === "tests" || resolved.startsWith("tests/");
};

export const isBannedTestImport = (file: string, specifier: string): boolean =>
	BANNED_TEST_SPECIFIERS.has(specifier) ||
	BANNED_TEST_PREFIXES.some((prefix) => specifier.startsWith(prefix)) ||
	isRelativeTestsImport(file, specifier);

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

export const noTestCodeInSourceRule = defineRule({
	meta: {
		type: "problem",
		docs: {
			description:
				"Disallow test files, testing folders, and test-runner imports inside packages/senly/src.",
		},
		messages: {
			testFile:
				"`{{file}}` is a test file inside `packages/senly/src`. Move tests under `packages/senly/tests/`.",
			testFolder:
				"`{{file}}` lives in a test directory inside `packages/senly/src`. Move test harnesses and fixtures under `packages/senly/tests/support/`.",
			testImport:
				"`{{file}}` imports `{{specifier}}` inside `packages/senly/src`. Production source never imports test runners or test support.",
		},
	},
	createOnce(context) {
		let file: string | null = null;
		const reportImport = (node: ESTree.Node, specifier: string) => {
			if (file === null || !isBannedTestImport(file, specifier)) return;
			context.report({
				node,
				messageId: "testImport",
				data: { file, specifier },
			});
		};
		const visitor = moduleRequestVisitor(({ node, specifier }) => {
			reportImport(node, specifier);
		});
		return {
			before() {
				file = coreSourceFile(context.filename);
				return file !== null;
			},
			Program(node) {
				if (file === null) return;
				const pathViolation = isTestSourcePath(file);
				if (pathViolation !== null) {
					context.report({
						node,
						messageId: pathViolation,
						data: { file },
					});
				}
			},
			...visitor,
			CallExpression(node) {
				const specifier = requireLiteralSpecifier(node);
				if (specifier !== null) reportImport(node, specifier);
			},
		};
	},
});
