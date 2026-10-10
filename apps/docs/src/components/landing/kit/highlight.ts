import {
	createHighlighter,
	type BundledLanguage,
	type Highlighter,
} from "shiki";

import { runCommand, type PackageManager } from "./install-command";

export type CodeLang =
	| "ts"
	| "tsx"
	| "sql"
	| "bash"
	| "json"
	| "dotenv"
	| "markdown";

const THEME = "github-dark";
/** The same palette for light surfaces, such as the install card on the light page. */
const LIGHT_THEME = "github-light";

let highlighter: Promise<Highlighter> | undefined;

function getHighlighter(): Promise<Highlighter> {
	highlighter ??= createHighlighter({
		themes: [THEME, LIGHT_THEME],
		langs: ["ts", "tsx", "sql", "bash", "json", "dotenv", "markdown"],
	});
	return highlighter;
}

export function langFromName(name: string): CodeLang {
	if (name.endsWith(".tsx")) return "tsx";
	if (name.endsWith(".sql")) return "sql";
	if (name.endsWith(".sh")) return "bash";
	if (name.endsWith(".json")) return "json";
	if (name.endsWith(".md") || name.endsWith(".mdc")) return "markdown";
	if (/(^|\/)\.env(\.|$)/.test(name)) return "dotenv";
	return "ts";
}

export async function highlightCode(
	code: string,
	lang: CodeLang,
	highlightLines: readonly number[] = [],
): Promise<string> {
	const shiki = await getHighlighter();
	return shiki.codeToHtml(code, {
		lang: lang satisfies BundledLanguage,
		theme: THEME,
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

/** A token with the colours the code theme gives it on a light and on a dark surface. */
export interface CommandToken {
	content: string;
	light: string;
	dark: string;
}

/** A one-line shell command as coloured tokens, for text that reveals or swaps token by token. */
export async function highlightCommand(
	command: string,
): Promise<CommandToken[]> {
	const shiki = await getHighlighter();
	return shiki
		.codeToTokensWithThemes(command, {
			lang: "bash",
			themes: { light: LIGHT_THEME, dark: THEME },
		})
		.flat()
		.map(({ content, variants }) => ({
			content,
			light: variants.light?.color ?? "",
			dark: variants.dark?.color ?? "",
		}));
}

/** A command as the text to copy and the tokens to paint. */
export interface HighlightedCommand {
	text: string;
	tokens: CommandToken[];
}

/** `npx <pkg> <args>` and its pnpm, yarn and bun forms, each highlighted. */
export async function highlightRunCommands(
	pkg: string,
	...args: string[]
): Promise<Record<PackageManager, HighlightedCommand>> {
	const highlight = async (
		manager: PackageManager,
	): Promise<HighlightedCommand> => {
		const text = runCommand(manager, pkg, ...args);
		return { text, tokens: await highlightCommand(text) };
	};
	const [npm, pnpm, yarn, bun] = await Promise.all([
		highlight("npm"),
		highlight("pnpm"),
		highlight("yarn"),
		highlight("bun"),
	]);
	return { npm, pnpm, yarn, bun };
}

/** The colours clack paints with, as the code theme draws them in a terminal. */
export interface TerminalColors {
	foreground: string;
	/** ANSI bright black: clack's bars and gutters. */
	dim: string;
	/** ANSI green: steps and successes. */
	green: string;
	/** ANSI yellow: warnings. */
	yellow: string;
	/** ANSI magenta: the spinner. */
	magenta: string;
	/** ANSI red: errors. */
	red: string;
}

export async function terminalColors(): Promise<TerminalColors> {
	const { colors = {} } = (await getHighlighter()).getTheme(THEME);
	const pick = (key: string): string => {
		const value = colors[key];
		if (value === undefined) throw new Error(`${THEME} has no ${key}`);
		return value;
	};
	return {
		foreground: pick("terminal.foreground"),
		dim: pick("terminal.ansiBrightBlack"),
		green: pick("terminal.ansiGreen"),
		yellow: pick("terminal.ansiYellow"),
		magenta: pick("terminal.ansiMagenta"),
		red: pick("terminal.ansiRed"),
	};
}
