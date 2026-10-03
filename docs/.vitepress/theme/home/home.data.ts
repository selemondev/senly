import { createHighlighter, type ThemedToken } from "shiki";
import { defineLoader } from "vitepress";

import { PLUGIN_ORDER, type PluginId } from "./plugins";

export type { PluginId };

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

function playgroundCode(plugins: string[]): string {
	const pluginLines = plugins.length
		? ["  plugins: [", ...plugins.map((call) => `    ${call}`), "  ],"]
		: ["  plugins: [],"];
	return [
		`import { createSenly } from "@senly/core";`,
		`import { ${PLUGIN_ORDER.join(", ")} } from "@senly/core/plugins";`,
		"",
		"export const senly = createSenly({",
		`  appName: "Acme",`,
		"  database: pool,",
		...pluginLines,
		"});",
	].join("\n");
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
		const tokenize = (code: string) =>
			highlighter
				.codeToTokens(code, { lang: "ts", theme: THEME })
				.tokens.map(toLine);

		const full = tokenize(
			playgroundCode(PLUGIN_ORDER.map((id) => PLUGIN_CALLS[id])),
		);
		const empty = tokenize(playgroundCode([]));
		const hero = tokenize(HERO_CODE);
		highlighter.dispose();

		const importLine = full[1];
		const importText = importLine.map((t) => t.content).join("");
		const firstName = importText.indexOf(PLUGIN_ORDER[0]);
		const firstNameEnd = firstName + PLUGIN_ORDER[0].length;
		const lastName = PLUGIN_ORDER[PLUGIN_ORDER.length - 1];
		const lastNameEnd = importText.indexOf(lastName) + lastName.length;

		const callsStart = 7;
		const callsEnd = callsStart + PLUGIN_ORDER.length;
		const callLine = (id: PluginId): CodeLine =>
			full[callsStart + PLUGIN_ORDER.indexOf(id)];

		return {
			hero,
			playground: {
				coreImport: full[0],
				pluginImport: {
					prefix: sliceLine(importLine, 0, firstName),
					nameColor: colorAt(importLine, firstName),
					separator: {
						content: ", ",
						color: colorAt(importLine, firstNameEnd),
					},
					suffix: sliceLine(importLine, lastNameEnd),
				},
				beforePlugins: full.slice(2, 6),
				pluginsOpen: full[6],
				pluginsEmpty: empty[6],
				pluginCalls: {
					betterAuth: callLine("betterAuth"),
					github: callLine("github"),
					discord: callLine("discord"),
					slack: callLine("slack"),
					cloudflare: callLine("cloudflare"),
				},
				pluginsClose: full[callsEnd],
				tail: full.slice(callsEnd + 1),
			},
		};
	},
});
