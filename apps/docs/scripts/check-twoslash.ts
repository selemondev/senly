import { readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";

import {
	codeToHtml,
	getSingletonHighlighter,
	type ShikiTransformer,
} from "shiki";

import {
	createTwoslashTransformer,
	POPUP_LANGUAGES,
	twoslashOptions,
} from "../src/lib/twoslash.ts";

const CONTENT_DIR = "content/docs";
const FENCE = /^([ \t]*)```(ts|tsx|vue|svelte)\b[^\n]*\n([\s\S]*?)\n\1```/gm;
const INCLUDE = /<include\b[^>]*>\s*([^<\s]+)\s*<\/include>/g;

function* examples(file: string) {
	const source = readFileSync(file, "utf8");
	for (const match of source.matchAll(FENCE)) {
		const [, indent = "", lang = "ts", body = ""] = match;
		const code = body
			.split("\n")
			.map((line) =>
				line.startsWith(indent) ? line.slice(indent.length) : line,
			)
			.join("\n");
		yield { code, lang, line: source.slice(0, match.index).split("\n").length };
	}
	for (const match of source.matchAll(INCLUDE)) {
		const path = join(dirname(file), match[1]!);
		yield {
			code: readFileSync(path, "utf8"),
			lang: extname(path).slice(1),
			line: source.slice(0, match.index).split("\n").length,
		};
	}
}

await getSingletonHighlighter({ langs: POPUP_LANGUAGES, themes: [] });
const transformer = createTwoslashTransformer({
	...twoslashOptions,
	throws: true,
});
const only = process.argv.slice(2);
let blocks = 0;
let failures = 0;
let hovers = 0;

const check: ShikiTransformer = {
	name: "check-snippet-types",
	code() {
		const result = this.meta.twoslash;
		if (!result) throw new Error("Missing Twoslash analysis");
		const hints = result.nodes.filter((node) => node.type === "hover");
		hovers += hints.length;
		const positions = new Set(hints.map((node) => node.start));
		for (const match of result.code.matchAll(
			/import (?:type )?\{([^{}]+)\}\s+from\s+["'](@senlys?\/[^"']+)["']/g,
		)) {
			for (const entry of match[1]!.split(",")) {
				const name = entry.trim().split(/\s+/).pop();
				if (name && !hints.some((hint) => hint.target === name))
					throw new Error(`Missing type for ${name} from ${match[2]}`);
			}
		}
		for (const hint of hints) {
			if (
				hint.text.includes("/*unresolved*/") ||
				/^[^\n:]+: any(?:\n|$)/.test(hint.text)
			)
				throw new Error(`Unresolved type for ${hint.target}`);
			if (hint.target !== "billing") continue;
			const chain = /^billing(?:\.\w+)+/.exec(
				result.code.slice(hint.start),
			)?.[0];
			if (!chain) continue;
			for (const member of chain.matchAll(/\.(\w+)/g)) {
				if (!positions.has(hint.start + member.index + 1))
					throw new Error(`Missing type for ${member[1]} in ${chain}`);
			}
		}
	},
};

for (const name of readdirSync(CONTENT_DIR, {
	recursive: true,
	encoding: "utf8",
})) {
	if (!name.endsWith(".mdx")) continue;
	if (only.length && !only.some((filter) => name.includes(filter))) continue;
	for (const { code, lang, line } of examples(join(CONTENT_DIR, name))) {
		if ((lang === "vue" || lang === "svelte") && !code.includes("<script"))
			continue;
		if (/^\s*import ["'][^"']+\.css["'];?\s*$/.test(code)) continue;
		blocks++;
		try {
			const html = await codeToHtml(code, {
				lang,
				theme: "github-light",
				transformers: [transformer, check],
			});
			if (!html.includes("<PopupTrigger")) throw new Error("No hover targets");
		} catch (error) {
			failures++;
			console.log(`${name}:${line} ${String(error).split("\n")[0]}`);
		}
	}
}

console.log(`\n${blocks} blocks, ${hovers} hovers, ${failures} failures`);
process.exitCode = failures > 0 ? 1 : 0;
