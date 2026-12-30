import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { OFFICIAL_PACKAGES } from "../../../packages/cli/src/core/official-packages.ts";
import provider from "../../../packages/provider/package.json" with { type: "json" };
import core from "../../../packages/senly/package.json" with { type: "json" };
import snippets from "../tsconfig.snippets.json" with { type: "json" };

const publishedTypes = new Map<string, string | undefined>();
const publicPackages = new Set(OFFICIAL_PACKAGES);
const failures = new Set<string>();
const packages = [
	["senly", core],
	["provider", provider],
] as const;

for (const [directory, manifest] of packages) {
	const name = manifest.name.replace("@senly/", "@senlys/");
	for (const [path, entry] of Object.entries(manifest.exports)) {
		publishedTypes.set(
			name + path.slice(1),
			entry instanceof Object
				? resolve("../../packages", directory, entry.types)
				: undefined,
		);
	}
}

function checkReferences(file: string) {
	const source = readFileSync(file, "utf8");
	for (const [name] of source.matchAll(/@senly\/[\w-]+/g)) {
		if (publicPackages.has(name))
			failures.add(
				`${file}: use ${name.replace("@senly/", "@senlys/")} instead of ${name}`,
			);
	}
	const reference =
		/@senlys?\/(?:core|provider)(?![\w-])(?:\/[\w-]+(?:\.[\w-]+)*)*/g;
	for (const [name] of source.matchAll(reference)) {
		if (!publishedTypes.has(name))
			failures.add(`${file}: no export for ${name}`);
	}
}

for (const [directory] of packages)
	checkReferences(`../../packages/${directory}/README.md`);

for (const file of globSync(
	["content/docs/**/*.mdx", "snippets/**/*.{ts,tsx,js,jsx,svelte,vue,css}"],
	{ exclude: ["**/node_modules/**"] },
))
	checkReferences(file);

for (const [name, targets] of Object.entries(snippets.compilerOptions.paths)) {
	if (!/^@senlys?\/(?:core|provider)(?:\/|$)/.test(name)) continue;
	if (targets.length !== 1 || resolve(targets[0]!) !== publishedTypes.get(name))
		failures.add(
			`tsconfig.snippets.json: type path does not match the export for ${name}`,
		);
}

if (failures.size) throw new Error([...failures].join("\n"));
