import { createHighlighter, type ThemedToken } from "shiki";
import { defineLoader } from "vitepress";

import { PLUGIN_ORDER, type PluginId } from "./plugins";

export interface Token {
	content: string;
	color?: string;
}

export type CodeLine = Token[];

export interface HomeData {
	hero: CodeLine[];
	playground: {
		coreImport: CodeLine;
		pluginImport: {
			prefix: CodeLine;
			nameColor: string;
			separator: Token;
			suffix: CodeLine;
		};
		beforePlugins: CodeLine[];
		pluginsOpen: CodeLine;
		pluginsEmpty: CodeLine;
		pluginCalls: Record<PluginId, CodeLine>;
		pluginsClose: CodeLine;
		tail: CodeLine[];
	};
}

// VitePress replaces this module on the client with `export const data = …`, so only
// `data` and type exports are usable from components. Runtime values live in ./plugins.
declare const data: HomeData;
export { data };

const THEME = "github-dark";

const HERO_CODE = `import { createSenly } from "@senly/core";
import { betterAuth } from "@senly/core/plugins";

export const senly = createSenly({
  appName: "Acme",
  database: pool,
  plugins: [betterAuth({ auth })],
});

const checkout = await senly.$api.checkout.sessions.create({
  body: {
    mode: "SUBSCRIPTION",
    customer_id: customer.id,
    line_items: [{ price_id: pro.id, quantity: 1 }],
    success_url: "/welcome",
    cancel_url: "/pricing",
  },
});`;

const PLUGIN_CALLS: Record<PluginId, string> = {
	betterAuth: "betterAuth({ auth }),",
	github: "github({ clientId, clientSecret, token }),",
	discord: "discord({ clientId, clientSecret, botToken }),",
	slack: "slack({ botToken }),",
	cloudflare: "cloudflare(),",
};

const CORE_IMPORT = `import { createSenly } from "@senly/core";`;
const PLUGIN_IMPORT = `import { ${PLUGIN_ORDER.join(", ")} } from "@senly/core/plugins";`;
const PLUGINS_OPEN = "  plugins: [";
const PLUGINS_CLOSE = "  ],";
const PLUGINS_EMPTY = "  plugins: [],";
const callText = (id: PluginId) => `    ${PLUGIN_CALLS[id]}`;

function playgroundCode(plugins: PluginId[]): string {
	const pluginLines = plugins.length
		? [PLUGINS_OPEN, ...plugins.map(callText), PLUGINS_CLOSE]
		: [PLUGINS_EMPTY];
	return [
		CORE_IMPORT,
		PLUGIN_IMPORT,
		"",
		"export const senly = createSenly({",
		`  appName: "Acme",`,
		"  database: pool,",
		...pluginLines,
		"});",
	].join("\n");
}

// The playground is assembled from slices of these lines, so a snippet edit that moves or
// drops one must fail the build instead of shipping a garbled code window.
function indexOrThrow(index: number, what: string): number {
	if (index === -1)
		throw new Error(`home.data: playground snippet is missing ${what}`);
	return index;
}

function lineIndex(code: string, line: string): number {
	return indexOrThrow(
		code.split("\n").indexOf(line),
		`the line ${JSON.stringify(line)}`,
	);
}

// Merging same-colored neighbours (whitespace takes any color) keeps the serialized data small.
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
	throw new Error(`No colored token at ${index}`);
}

export default defineLoader({
	async load(): Promise<HomeData> {
		const highlighter = await createHighlighter({
			themes: [THEME],
			langs: ["ts"],
		});
		const tokenize = (code: string) => {
			const lines = highlighter
				.codeToTokens(code, { lang: "ts", theme: THEME })
				.tokens.map(toLine);
			if (lines.length !== code.split("\n").length)
				throw new Error(
					"home.data: highlighted lines do not match the source lines",
				);
			return lines;
		};

		const fullCode = playgroundCode(PLUGIN_ORDER);
		const emptyCode = playgroundCode([]);
		const full = tokenize(fullCode);
		const empty = tokenize(emptyCode);
		const hero = tokenize(HERO_CODE);
		highlighter.dispose();

		const importIndex = lineIndex(fullCode, PLUGIN_IMPORT);
		const importLine = full[importIndex];
		const importText = importLine.map((t) => t.content).join("");
		const nameStart = (name: PluginId) =>
			indexOrThrow(importText.indexOf(name), `the import of ${name}`);
		const firstName = PLUGIN_ORDER[0];
		const lastName = PLUGIN_ORDER[PLUGIN_ORDER.length - 1];
		const firstNameStart = nameStart(firstName);
		const firstNameEnd = firstNameStart + firstName.length;
		const lastNameEnd = nameStart(lastName) + lastName.length;

		const pluginsOpen = lineIndex(fullCode, PLUGINS_OPEN);
		const pluginsClose = lineIndex(fullCode, PLUGINS_CLOSE);
		const callLine = (id: PluginId): CodeLine =>
			full[lineIndex(fullCode, callText(id))];

		return {
			hero,
			playground: {
				coreImport: full[lineIndex(fullCode, CORE_IMPORT)],
				pluginImport: {
					prefix: sliceLine(importLine, 0, firstNameStart),
					nameColor: colorAt(importLine, firstNameStart),
					separator: {
						content: ", ",
						color: colorAt(importLine, firstNameEnd),
					},
					suffix: sliceLine(importLine, lastNameEnd),
				},
				beforePlugins: full.slice(importIndex + 1, pluginsOpen),
				pluginsOpen: full[pluginsOpen],
				pluginsEmpty: empty[lineIndex(emptyCode, PLUGINS_EMPTY)],
				pluginCalls: {
					betterAuth: callLine("betterAuth"),
					github: callLine("github"),
					discord: callLine("discord"),
					slack: callLine("slack"),
					cloudflare: callLine("cloudflare"),
				},
				pluginsClose: full[pluginsClose],
				tail: full.slice(pluginsClose + 1),
			},
		};
	},
});
