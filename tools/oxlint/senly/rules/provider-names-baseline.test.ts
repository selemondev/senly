import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
	fileTerms,
	loadProviderNamesBaseline,
	SOURCE_ROOTS,
} from "./provider-names.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SOURCE_EXTENSION = /\.tsx?$/;

export const currentTerms = (): Map<string, Set<string>> => {
	const terms = new Map<string, Set<string>>();
	for (const root of SOURCE_ROOTS) {
		const files = readdirSync(join(REPO_ROOT, root), {
			recursive: true,
			encoding: "utf8",
		});
		for (const relative of files) {
			if (!SOURCE_EXTENSION.test(relative)) continue;
			const file = `${root}/${relative.replaceAll("\\", "/")}`;
			const hits = fileTerms(file, readFileSync(join(REPO_ROOT, file), "utf8"));
			if (hits.length > 0)
				terms.set(file, new Set(hits.map((hit) => hit.word)));
		}
	}
	return terms;
};

const sorted = (terms: ReadonlyMap<string, ReadonlySet<string>>) =>
	Object.fromEntries(
		[...terms]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([file, words]) => [file, [...words].sort()]),
	);

test("the provider names baseline matches the terms in the sources", () => {
	assert.deepStrictEqual(
		sorted(currentTerms()),
		sorted(loadProviderNamesBaseline()),
	);
});
