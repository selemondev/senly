export type PluginId = "betterAuth" | "github" | "discord" | "slack" | "local";

export interface PluginInfo {
	id: PluginId;
	label: string;
	importName: string;
	call: readonly string[];
	off: readonly [number, number];
	on: readonly [number, number];
}

const env = (name: string) => `process.env.${name}!`;

export const PLUGINS: readonly PluginInfo[] = [
	{
		id: "betterAuth",
		label: "Better Auth",
		importName: "betterAuth",
		call: ["betterAuth({ auth }),"],
		off: [181.3, 85.8],
		on: [227.1, 122.2],
	},
	{
		id: "github",
		label: "GitHub",
		importName: "github",
		call: [
			"github({",
			`\tclientId: ${env("GITHUB_CLIENT_ID")},`,
			`\tclientSecret: ${env("GITHUB_CLIENT_SECRET")},`,
			`\ttoken: ${env("GITHUB_TOKEN")},`,
			"}),",
		],
		off: [458.7, 85.8],
		on: [412.9, 122.2],
	},
	{
		id: "discord",
		label: "Discord",
		importName: "discord",
		call: [
			"discord({",
			`\tclientId: ${env("DISCORD_CLIENT_ID")},`,
			`\tclientSecret: ${env("DISCORD_CLIENT_SECRET")},`,
			`\tbotToken: ${env("DISCORD_BOT_TOKEN")},`,
			"}),",
		],
		off: [544.4, 238.1],
		on: [470.3, 224.2],
	},
	{
		id: "slack",
		label: "Slack",
		importName: "slack",
		call: [`slack({ botToken: ${env("SLACK_BOT_TOKEN")} }),`],
		off: [320, 332.2],
		on: [320, 287.2],
	},
	{
		id: "local",
		label: "Local testing",
		importName: "cloudflare",
		call: ["cloudflare(),"],
		off: [95.6, 238.1],
		on: [169.7, 224.2],
	},
];

export const PLUGIN_IDS: readonly PluginId[] = PLUGINS.map(
	(plugin) => plugin.id,
);

export const DEFAULT_PLUGINS: readonly PluginId[] = ["betterAuth", "github"];

export const HUB_WIDTH = 640;
export const HUB_HEIGHT = 420;
export const HUB_CORE = [320, 196] as const;

export interface Token {
	content: string;
	color?: string;
}

export type CodeLine = Token[];

export interface Playground {
	lines: Record<string, CodeLine>;
	pluginImport: {
		prefix: CodeLine;
		nameColor: string;
		separator: Token;
		suffix: CodeLine;
	};
}

export interface SourceLine {
	key: string;
	text: string;
	plugin?: PluginId;
	names?: { id: PluginId; name: string }[];
}

const PLUGINS_MODULE = "@senly/core/plugins";
// Matches the repo's oxfmt printWidth, so the import wraps exactly where the formatter would.
const PRINT_WIDTH = 80;

export function pluginImportLine(names: readonly string[]): string {
	return `import { ${names.join(", ")} } from "${PLUGINS_MODULE}";`;
}

export function sourceLines(enabled: ReadonlySet<PluginId>): SourceLine[] {
	const active = PLUGINS.filter((plugin) => enabled.has(plugin.id));
	const imports = active
		.map((plugin) => ({ id: plugin.id, name: plugin.importName }))
		.sort((a, b) => a.name.localeCompare(b.name));
	const lines: SourceLine[] = [];
	const push = (key: string, text: string, extra?: Partial<SourceLine>) =>
		lines.push({ key, text, ...extra });

	push("core-import", `import { createSenly } from "@senly/core";`);
	const single = pluginImportLine(imports.map((entry) => entry.name));
	if (imports.length > 0 && single.length <= PRINT_WIDTH) {
		push("plugin-import", single, { names: imports });
	} else if (imports.length > 0) {
		push("plugin-import-open", "import {");
		for (const entry of imports)
			push(`plugin-import-${entry.id}`, `\t${entry.name},`, {
				plugin: entry.id,
			});
		push("plugin-import-close", `} from "${PLUGINS_MODULE}";`);
	}
	push(
		"redis-import",
		`import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";`,
	);
	push("blank-imports", "");
	push("auth-import", `import { auth } from "./auth";`);
	push("db-import", `import { pool, redis } from "./db";`);
	push("blank-body", "");
	push("open", "export const billing = createSenly({");
	push("app-name", `\tappName: "Acme",`);
	push("database", "\tdatabase: pool,");
	push("redis", "\tredis: ioRedisAdapter({ client: redis }),");
	if (active.length > 0) {
		push("plugins-open", "\tplugins: [");
		for (const plugin of active)
			plugin.call.forEach((text, index) =>
				push(`${plugin.id}-${index}`, `\t\t${text}`, { plugin: plugin.id }),
			);
		push("plugins-close", "\t],");
	} else {
		push("plugins-empty", "\tplugins: [],");
	}
	push("close", "});");
	return lines;
}

export function subsets(): ReadonlySet<PluginId>[] {
	return Array.from(
		{ length: 2 ** PLUGIN_IDS.length },
		(_, mask) => new Set(PLUGIN_IDS.filter((_, bit) => mask & (1 << bit))),
	);
}

export const VISIBLE_CODE_LINES = sourceLines(new Set(DEFAULT_PLUGINS)).length;
