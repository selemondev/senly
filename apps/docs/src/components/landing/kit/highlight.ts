import {
	createHighlighter,
	type BundledLanguage,
	type Highlighter,
} from "shiki";

export type CodeLang = "ts" | "tsx" | "sql" | "bash";

let highlighter: Promise<Highlighter> | undefined;

export function langFromName(name: string): CodeLang {
	if (name.endsWith(".tsx")) return "tsx";
	if (name.endsWith(".sql")) return "sql";
	if (name.endsWith(".sh")) return "bash";
	return "ts";
}

export async function highlightCode(
	code: string,
	lang: CodeLang,
	highlightLines: readonly number[] = [],
): Promise<string> {
	highlighter ??= createHighlighter({
		themes: ["github-dark"],
		langs: ["ts", "tsx", "sql", "bash"],
	});
	const shiki = await highlighter;
	return shiki.codeToHtml(code, {
		lang: lang satisfies BundledLanguage,
		theme: "github-dark",
		transformers: [
			{
				pre(node) {
					delete node.properties.tabindex;
					delete node.properties.style;
				},
				line(node, line) {
					if (highlightLines.includes(line))
						this.addClassToHast(node, "highlighted");
				},
			},
		],
	});
}
