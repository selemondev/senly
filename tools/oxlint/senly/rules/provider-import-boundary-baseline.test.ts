import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { parseSync, Visitor } from "oxc-parser";

import {
	baselineEntry,
	boundaryViolation,
	loadBaseline,
	moduleRequestVisitor,
	readLayout,
	SOURCE_ROOT,
} from "./provider-import-boundary.ts";

const SOURCE_EXTENSION = /\.tsx?$/;

export const currentPairs = (): Set<string> => {
	const layout = readLayout();
	const pairs = new Set<string>();
	const files = readdirSync(SOURCE_ROOT, { recursive: true, encoding: "utf8" });
	for (const file of files) {
		if (!SOURCE_EXTENSION.test(file)) continue;
		const importer = file.replaceAll("\\", "/");
		const { program } = parseSync(
			file,
			readFileSync(join(SOURCE_ROOT, file), "utf8"),
		);
		new Visitor(
			moduleRequestVisitor(({ specifier, typeOnly }) => {
				const violation = boundaryViolation(importer, specifier, layout);
				if (violation === null) return;
				pairs.add(
					`${importer} -> ${baselineEntry(violation.module, typeOnly)}`,
				);
			}),
		).visit(program);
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
