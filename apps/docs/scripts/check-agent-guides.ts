import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { listApiVersions } from "@senly/core/openapi";

import {
	publicScope,
	publishablePackages,
} from "../../../tools/release/packages";
import { SITE_ORIGIN } from "../src/lib/site";
import { agentGuides } from "./agent-guides";

const output = "dist/public";
const read = (file: string) => readFileSync(join(output, file), "utf8");
const { current, versions } = listApiVersions();
const packages = new Map(
	publishablePackages().map(({ manifest }) => [
		publicScope(manifest.name ?? ""),
		manifest.version,
	]),
);

function checkReferences(file: string, content: string) {
	for (const [name] of content.matchAll(/@senlys?\/[\w-]+/g))
		assert(packages.has(name), `${file} references unknown package ${name}`);
	for (const [, href] of content.matchAll(/\]\(([^)\s]+)\)/g)) {
		if (!href) continue;
		const url = new URL(href, SITE_ORIGIN);
		assert.equal(
			url.origin,
			SITE_ORIGIN,
			`${file} links outside the docs: ${href}`,
		);
		assert(
			existsSync(join(output, url.pathname)),
			`${file} links to missing ${href}`,
		);
	}
}

const directory = read("llms.txt");
for (const [file, expected] of Object.entries(agentGuides(current))) {
	const body = read(file);
	assert(
		file === "llms.txt" ? body.startsWith(expected) : body === expected,
		`Stale ${file}`,
	);
	assert(
		!body.includes("{{") && /^(?:# |---\nname: senly\n)/.test(body),
		`Invalid ${file}`,
	);
	if (file !== "llms.txt")
		assert(
			directory.includes(`(${SITE_ORIGIN}/${file})`),
			`Missing ${file} in llms.txt`,
		);
	checkReferences(file, body);
}

for (const version of versions) {
	const base = `docs/${version}`;
	const index = read(`${base}/llms.txt`);
	const full = read(`${base}/llms-full.txt`);
	checkReferences(`${base}/llms.txt`, index);
	assert(
		!/\0|<(?:DocsHero|CodeBlockTab|ApiEndpoint|ApiStatusBadge|Callout|PreviewGrid)\b/.test(
			full,
		),
		`Unprocessed MDX in ${base}`,
	);
	const paths = new Set([
		`${base}.md`,
		...readdirSync(join(output, base), { recursive: true, encoding: "utf8" })
			.filter((path) => path.endsWith(".md"))
			.map((path) => join(base, path)),
	]);
	const pages = [];
	for (const [, href] of index.matchAll(/^- \[.*?\]\(([^)]+)\)/gm)) {
		assert(href);
		const path = new URL(href).pathname.slice(1);
		assert(paths.delete(path), `Unexpected or duplicate page ${path}`);
		const page = read(path);
		assert(
			page.startsWith("# ") && page.includes(`(/${path.slice(0, -3)})`),
			`Incomplete export for ${path}`,
		);
		assert(
			!page.includes("[](/studio/shots/"),
			`Missing Studio screenshot description in ${path}`,
		);
		pages.push(page);
	}
	assert.equal(
		paths.size,
		0,
		`Missing index entries: ${[...paths].join(", ")}`,
	);
	assert(
		pages.length && pages.join("\n\n") === full,
		`Incomplete full export for ${base}`,
	);
	if (version === current) {
		assert(
			directory.endsWith(index.slice(index.indexOf("\n\n"))),
			"Stale root directory",
		);
		assert(read("llms-full.txt") === full, "Stale root export");
		assert(
			full.includes("**Warning · Production safety**") &&
				full.includes("Remove it before connecting to Safaricom."),
			"Missing sandbox warning",
		);
		assert(
			full.includes("`billing.agents.identities.create()`") &&
				full.includes("`POST /payment_links/public/{token}/sessions`") &&
				full.includes("| 422 |"),
			"Missing API contracts",
		);
		for (const [name] of full.matchAll(/@senlys?\/[\w-]+/g))
			assert(packages.has(name), `Unknown package ${name} in llms-full.txt`);
	}
	console.log(`Verified ${pages.length} Markdown pages for ${version}`);
}

for (const [file, name, result] of [
	["quickstart.md", "@senlys/webhooks", "Verified"],
	["sandbox.md", "@senlys/sandbox", "0x7a69"],
] as const) {
	const guide = read(file);
	const install = `${name}@${packages.get(name)}`;
	assert(
		guide.split(install).length === 5,
		`Expected four install commands for ${install} in ${file}`,
	);
	const example = /^```js title="[^"]+"\n([\s\S]*?)^```$/m.exec(guide)?.[1];
	assert(example, `Missing executable example in ${file}`);
	const stdout = execFileSync("node", ["--input-type=module"], {
		input: example.replaceAll("@senlys/", "@senly/"),
		encoding: "utf8",
		timeout: 15000,
	});
	assert.equal(stdout.trim(), result, file);
}
