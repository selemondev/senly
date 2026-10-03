import pluginsSnippet from "@snippets/plugins.ts?raw";
import { codeToTokens, type ThemedToken } from "shiki";

import {
	PLUGIN_IDS,
	PLUGINS,
	pluginImportLine,
	sourceLines,
	subsets,
	type CodeLine,
	type Playground,
} from "./plugins-model";

const THEME = "github-dark";

function toLine(tokens: ThemedToken[]): CodeLine {
	const line: CodeLine = [];
	for (const { content, color } of tokens) {
		const last = line[line.length - 1];
		if (last && (last.color === color || !content.trim())) {
			last.content += content;
		} else if (last && !last.content.trim()) {
			last.content += content;
			last.color = color;
		} else {
			line.push({ content, color });
		}
	}
	return line;
}

function sliceLine(line: CodeLine, from: number, to = Infinity): CodeLine {
	const out: CodeLine = [];
	let start = 0;
	for (const token of line) {
		const end = start + token.content.length;
		const a = Math.max(from, start);
		const b = Math.min(to, end);
		if (a < b)
			out.push({
				content: token.content.slice(a - start, b - start),
				color: token.color,
			});
		start = end;
	}
	return out;
}

function colorAt(line: CodeLine, index: number): string {
	let start = 0;
	for (const token of line) {
		start += token.content.length;
		if (index < start && token.color) return token.color;
	}
	throw new Error(`plugins: no colored token at ${index}`);
}

async function tokenize(code: string): Promise<CodeLine[]> {
	const { tokens } = await codeToTokens(code, { lang: "ts", theme: THEME });
	return tokens.map(toLine);
}

// The window shows one call per line; the snippet file keeps the formatter's layout.
const normalize = (code: string) =>
	code.replace(/\s+/g, "").replace(/,([}\])])/g, "$1");

export async function buildPlayground(): Promise<Playground> {
	// The all-plugins variant is a real, type-checked snippet; the composer must reproduce it.
	const full = sourceLines(new Set(PLUGIN_IDS))
		.map((line) => line.text)
		.join("\n");
	if (normalize(full) !== normalize(pluginsSnippet))
		throw new Error(
			"plugins: snippets/plugins.ts no longer matches the playground composer",
		);

	const lines: Record<string, CodeLine> = {};
	for (const enabled of subsets()) {
		const texts = sourceLines(enabled).map((line) => line.text);
		if (texts.every((text) => text in lines)) continue;
		const tokens = await tokenize(texts.join("\n"));
		texts.forEach((text, index) => {
			lines[text] ??= tokens[index] ?? [{ content: text }];
		});
	}

	const names = PLUGINS.map((plugin) => plugin.importName).sort();
	const importText = pluginImportLine(names);
	const [importLine = []] = await tokenize(importText);
	const first = names[0] ?? "";
	const last = names[names.length - 1] ?? "";
	const firstStart = importText.indexOf(first);
	const lastEnd = importText.indexOf(last) + last.length;

	return {
		lines,
		pluginImport: {
			prefix: sliceLine(importLine, 0, firstStart),
			nameColor: colorAt(importLine, firstStart),
			separator: {
				content: ", ",
				color: colorAt(importLine, firstStart + first.length),
			},
			suffix: sliceLine(importLine, lastEnd),
		},
	};
}
