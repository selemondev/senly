import { typescriptLanguage } from "@codemirror/lang-javascript";
import { highlightCode, tagHighlighter, tags as t } from "@lezer/highlight";

/**
 * Token classes for TypeScript in github-light, the site's light code theme (playground.css paints
 * them). Fixed class names let the server snapshot and the live editor share one highlighter.
 */
export const sourceHighlighter = tagHighlighter([
	{
		tag: [t.keyword, t.operator, t.function(t.punctuation)],
		class: "tok-keyword",
	},
	{ tag: [t.derefOperator, t.punctuation], class: "tok-plain" },
	{ tag: [t.string, t.special(t.string), t.regexp], class: "tok-string" },
	{ tag: t.comment, class: "tok-comment" },
	{
		tag: [
			t.function(t.variableName),
			t.function(t.propertyName),
			t.typeName,
			t.className,
		],
		class: "tok-entity",
	},
	{
		tag: [t.number, t.bool, t.null, t.atom, t.self, t.constant(t.variableName)],
		class: "tok-constant",
	},
]);

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

/** TypeScript as `<pre><code>` with one `.line` per line, the markup shiki produces for SQL. */
export function highlightSource(code: string): string {
	const lines: string[] = [];
	let line = "";
	highlightCode(
		code,
		typescriptLanguage.parser.parse(code),
		sourceHighlighter,
		(text, classes) => {
			const html = escapeHtml(text);
			line += classes ? `<span class="${classes}">${html}</span>` : html;
		},
		() => {
			lines.push(line);
			line = "";
		},
	);
	lines.push(line);
	return `<pre><code>${lines
		.map((html) => `<span class="line">${html}</span>`)
		.join("\n")}</code></pre>`;
}
