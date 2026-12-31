import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { parseSync, Visitor } from "oxc-parser";

import {
	providerImportVisitor,
	readLayout,
	SOURCE_ROOT,
} from "./provider-import-boundary.ts";

test("all core source files use only shared provider contracts", () => {
	const layout = readLayout();
	const violations: string[] = [];
	for (const file of readdirSync(SOURCE_ROOT, {
		recursive: true,
		encoding: "utf8",
	})) {
		if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
		const importer = file.replaceAll("\\", "/");
		const { program } = parseSync(
			file,
			readFileSync(join(SOURCE_ROOT, file), "utf8"),
		);
		new Visitor(
			providerImportVisitor(
				() => importer,
				layout,
				(_node, module) => violations.push(`${importer} -> ${module}`),
			),
		).visit(program);
	}
	assert.deepStrictEqual(violations, []);
});
