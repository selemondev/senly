import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { parseSync, Visitor } from "oxc-parser";

import {
	boundaryViolation,
	loadBaseline,
	providerNames,
	SOURCE_ROOT,
} from "./provider-import-boundary.ts";

const SOURCE_EXTENSION = /\.tsx?$/;

const currentPairs = (): Set<string> => {
	const providers = providerNames();
	const pairs = new Set<string>();
	const files = readdirSync(SOURCE_ROOT, { recursive: true, encoding: "utf8" });
	for (const file of files) {
		if (!SOURCE_EXTENSION.test(file)) continue;
		const importer = file.replaceAll("\\", "/");
		const record = (specifier: string) => {
			const violation = boundaryViolation(importer, specifier, providers);
			if (violation !== null) pairs.add(`${importer} -> ${violation.module}`);
		};
		const { program } = parseSync(
			file,
			readFileSync(join(SOURCE_ROOT, file), "utf8"),
		);
		new Visitor({
			ImportDeclaration: (node) => record(node.source.value),
			ExportNamedDeclaration: (node) => {
				if (node.source !== null) record(node.source.value);
			},
			ExportAllDeclaration: (node) => record(node.source.value),
			ImportExpression: (node) => {
				if (node.source.type === "Literal") record(String(node.source.value));
			},
			TSImportType: (node) => record(node.source.value),
		}).visit(program);
	}
	return pairs;
};

test("the provider import baseline lists only imports that still exist", () => {
	const current = currentPairs();
	const stale = [...loadBaseline()].flatMap(([file, modules]) =>
		[...modules].flatMap((module) =>
			current.has(`${file} -> ${module}`) ? [] : [`${file} -> ${module}`],
		),
	);
	assert.deepStrictEqual(stale, []);
});
