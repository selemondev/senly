import {
	createHighlighter,
	type BundledLanguage,
	type Highlighter,
} from "shiki";

export type CodeLang = "ts" | "tsx" | "sql" | "bash";

const THEME = "github-dark";

let highlighter: Promise<Highlighter> | undefined;

function getHighlighter(): Promise<Highlighter> {
	highlighter ??= createHighlighter({
		themes: [THEME],
		langs: ["ts", "tsx", "sql", "bash"],
	});
	return highlighter;
}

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

export interface CommandToken {
	content: string;
	color: string;
}

/** A one-line shell command as coloured tokens, for text that reveals or swaps token by token. */
export async function highlightCommand(
	command: string,
): Promise<CommandToken[]> {
	const shiki = await getHighlighter();
	const { tokens, fg } = shiki.codeToTokens(command, {
		lang: "bash",
		theme: THEME,
	});
	return tokens
		.flat()
		.map(({ content, color }) => ({ content, color: color ?? fg ?? "" }));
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
	};
}
