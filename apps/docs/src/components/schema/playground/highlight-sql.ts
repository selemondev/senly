import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

let highlighter: Promise<HighlighterCore> | undefined;

/** SQL in github-light; the server snapshot and the browser use this same setup, so both match. */
export async function highlightSql(code: string): Promise<string> {
	highlighter ??= createHighlighterCore({
		themes: [import("shiki/themes/github-light.mjs")],
		langs: [import("shiki/langs/sql.mjs")],
		engine: createJavaScriptRegexEngine(),
	});
	return (await highlighter).codeToHtml(code, {
		lang: "sql",
		theme: "github-light",
		transformers: [
			{
				pre(node) {
					delete node.properties.tabindex;
					delete node.properties.style;
					delete node.properties.class;
				},
			},
		],
	});
}
