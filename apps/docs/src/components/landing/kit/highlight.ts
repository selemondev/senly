import {
	createHighlighter,
	type BundledLanguage,
	type Highlighter,
} from "shiki";

import {
	installCommand,
	runCommand,
	type PackageManager,
} from "./install-command";

export type CodeLang =
	| "ts"
	| "tsx"
	| "sql"
	| "bash"
	| "json"
	| "dotenv"
	| "markdown"
	| "vue"
	| "svelte";

const THEME = "github-dark";
const LIGHT_THEME = "github-light";

let highlighter: Promise<Highlighter> | undefined;

function getHighlighter(): Promise<Highlighter> {
	highlighter ??= createHighlighter({
		themes: [THEME, LIGHT_THEME],
		langs: [
			"ts",
			"tsx",
			"sql",
			"bash",
			"json",
			"dotenv",
			"markdown",
			"vue",
			"svelte",
		],
	});
	return highlighter;
}

export function langFromName(name: string): CodeLang {
	if (name.endsWith(".tsx")) return "tsx";
	if (name.endsWith(".sql")) return "sql";
	if (name.endsWith(".sh")) return "bash";
	if (name.endsWith(".json")) return "json";
	if (name.endsWith(".md") || name.endsWith(".mdc")) return "markdown";
	if (name.endsWith(".vue")) return "vue";
	if (name.endsWith(".svelte")) return "svelte";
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

export interface CommandToken {
	content: string;
	light: string;
	dark: string;
}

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

export interface HighlightedCommand {
	text: string;
	tokens: CommandToken[];
}

async function highlightPerManager(
	command: (manager: PackageManager) => string,
): Promise<Record<PackageManager, HighlightedCommand>> {
	const highlight = async (
		manager: PackageManager,
	): Promise<HighlightedCommand> => {
		const text = command(manager);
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

export function highlightRunCommands(
	pkg: string,
	...args: string[]
): Promise<Record<PackageManager, HighlightedCommand>> {
	return highlightPerManager((manager) => runCommand(manager, pkg, ...args));
}

export function highlightInstallCommands(
	pkg: string,
): Promise<Record<PackageManager, HighlightedCommand>> {
	return highlightPerManager((manager) => installCommand(manager, pkg));
}

export interface TerminalColors {
	foreground: string;
	dim: string;
	green: string;
	yellow: string;
	magenta: string;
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
