import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { transformerTwoslash } from "fumadocs-twoslash";
import { codeToHtml } from "shiki";

import { twoslashOptions } from "../src/lib/twoslash.ts";

const CONTENT_DIR = "content/docs";
const FENCE = /^([ \t]*)```(ts|tsx)\b[^\n]*\n([\s\S]*?)\n\1```/gm;
const HOVER =
	/<code class="twoslash-popup-code">([\s\S]*?)<\/code>[\s\S]*?<PopupTrigger[^>]*>([\s\S]*?)<\/PopupTrigger>/g;
const ANY = /(?<!["'])\bany\b(?!["'])/;
const LIBRARY_SIGNATURE =
	/^(function |type |class |interface |namespace |module |var [A-Z]\w*: any$|[\w$]+\.[\w$]+\()/;
const UNRESOLVED = /unresolved|\(property\) unknown/;

const isSnippetAny = (type: string) =>
	UNRESOLVED.test(type) || (ANY.test(type) && !LIBRARY_SIGNATURE.test(type));

const ENTITIES = new Map([
	["&#x3C;", "<"],
	["&#x26;", "&"],
	["&lt;", "<"],
	["&gt;", ">"],
	["&amp;", "&"],
	["&quot;", '"'],
	["&#x27;", "'"],
]);

const text = (markup: string) =>
	markup
		.replace(/<[^>]+>/g, "")
		.replace(
			/&#x3C;|&#x26;|&lt;|&gt;|&amp;|&quot;|&#x27;/g,
			(entity) => ENTITIES.get(entity) ?? entity,
		);

function mdxFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			return entry.name === "api" || entry.name === "errors"
				? []
				: mdxFiles(path);
		}
		return entry.name.endsWith(".mdx") ? [path] : [];
	});
}

const { filterNode: _filterNode, ...twoslasherOptions } =
	twoslashOptions.twoslashOptions ?? {};
const transformer = transformerTwoslash({
	...twoslashOptions,
	throws: true,
	twoslashOptions: twoslasherOptions,
});
const only = process.argv.slice(2);
let blocks = 0;
let failures = 0;

for (const file of mdxFiles(CONTENT_DIR)) {
	const name = relative(CONTENT_DIR, file);
	if (only.length > 0 && !only.some((filter) => name.includes(filter)))
		continue;
	const source = readFileSync(file, "utf8");
	for (const match of source.matchAll(FENCE)) {
		const [, indent = "", lang = "ts", body = ""] = match;
		const code = body
			.split("\n")
			.map((line) =>
				line.startsWith(indent) ? line.slice(indent.length) : line,
			)
			.join("\n");
		const line = source.slice(0, match.index).split("\n").length;
		blocks += 1;
		let html: string;
		try {
			html = await codeToHtml(code, {
				lang,
				theme: "github-light",
				transformers: [transformer],
			});
		} catch (error) {
			failures += 1;
			console.log(
				`${name}:${line} twoslash failed: ${String(error).split("\n")[0]}`,
			);
			continue;
		}
		const anys = [...html.matchAll(HOVER)].flatMap(
			([, popup = "", trigger = ""]) => {
				const type = text(popup).replace(/\s+/g, " ").trim();
				return isSnippetAny(type) ? [{ token: text(trigger), type }] : [];
			},
		);
		if (anys.length === 0) continue;
		failures += 1;
		const tokens = [
			...new Set(
				anys.map(({ token, type }) => `${token} → ${type.slice(0, 90)}`),
			),
		];
		console.log(`${name}:${line}\n  ${tokens.join("\n  ")}`);
	}
}

console.log(`\n${blocks} blocks, ${failures} with any or errors`);
process.exitCode = failures > 0 ? 1 : 0;
