import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseSync, Visitor } from "oxc-parser";

import {
	isCurrencyLiteral,
	isCurrencyMember,
	literalAllowlisted,
	loadCurrencyLiteralBaseline,
	strictCurrencyLiterals,
} from "./currency-boundary.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SOURCE_ROOTS = [
	"packages/senly/src",
	"packages/shared/src",
	"packages/errors/src",
	"packages/studio/src",
	"packages/studio/ui/src",
];
const SOURCE_EXTENSION = /\.tsx?$/;

const currentCounts = (): Map<string, number> => {
	const counts = new Map<string, number>();
	for (const root of SOURCE_ROOTS) {
		const files = readdirSync(join(REPO_ROOT, root), {
			recursive: true,
			encoding: "utf8",
		});
		for (const relative of files) {
			if (!SOURCE_EXTENSION.test(relative)) continue;
			const file = `${root}/${relative.replaceAll("\\", "/")}`;
			if (literalAllowlisted(file)) continue;
			const { program } = parseSync(
				file,
				readFileSync(join(REPO_ROOT, file), "utf8"),
			);
			const embedded = strictCurrencyLiterals(file);
			let count = 0;
			new Visitor({
				Literal(node) {
					if (isCurrencyLiteral(node, embedded)) count += 1;
				},
				TemplateLiteral(node) {
					if (isCurrencyLiteral(node, embedded)) count += 1;
				},
				MemberExpression(node) {
					if (isCurrencyMember(node)) count += 1;
				},
			}).visit(program);
			if (count > 0) counts.set(file, count);
		}
	}
	return counts;
};

test("the currency literal baseline matches the literals still in the sources", () => {
	assert.deepStrictEqual(
		Object.fromEntries(currentCounts()),
		Object.fromEntries(loadCurrencyLiteralBaseline()),
	);
});
