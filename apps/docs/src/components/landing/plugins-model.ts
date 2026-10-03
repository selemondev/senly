export type PluginId = "betterAuth" | "github" | "discord" | "slack" | "local";

export interface PluginInfo {
	id: PluginId;
	label: string;
	description?: string;
	importName: string;
	call: string;
	off: readonly [number, number];
	on: readonly [number, number];
}

export const PLUGINS: readonly PluginInfo[] = [
	{
		id: "betterAuth",
		label: "Better Auth",
		importName: "betterAuth",
		call: "betterAuth({ auth }),",
		off: [181.3, 85.8],
		on: [227.1, 122.2],
	},
	{
		id: "github",
		label: "GitHub",
		importName: "github",
		call: "github({ clientId: env.GITHUB_ID!, clientSecret: env.GITHUB_SECRET!, token: env.GITHUB_TOKEN! }),",
		off: [458.7, 85.8],
		on: [412.9, 122.2],
	},
	{
		id: "discord",
		label: "Discord",
		importName: "discord",
		call: "discord({ clientId: env.DISCORD_ID!, clientSecret: env.DISCORD_SECRET!, botToken: env.DISCORD_TOKEN! }),",
		off: [544.4, 238.1],
		on: [470.3, 224.2],
	},
	{
		id: "slack",
		label: "Slack",
		importName: "slack",
		call: "slack({ botToken: env.SLACK_TOKEN! }),",
		off: [320, 332.2],
		on: [320, 287.2],
	},
	{
		id: "local",
		label: "Cloudflare Tunnel",
		description: "Test the full checkout on your laptop.",
		importName: "cloudflare",
		call: "cloudflare(),",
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

interface Token {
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
	names?: { id: PluginId; name: string }[];
}

export function pluginImportLine(names: readonly string[]): string {
	return `import { ${names.join(", ")} } from "@senly/core/plugins";`;
}

// One call per line keeps the all-on file short enough to show without scrolling; the
// type-checked snippets/plugins.ts holds the same code in formatter layout.
export function sourceLines(enabled: ReadonlySet<PluginId>): SourceLine[] {
	const active = PLUGINS.filter((plugin) => enabled.has(plugin.id));
	const names = active
		.map((plugin) => ({ id: plugin.id, name: plugin.importName }))
		.sort((a, b) => a.name.localeCompare(b.name));
	const lines: SourceLine[] = [];
	const push = (key: string, text: string, extra?: Partial<SourceLine>) =>
		lines.push({ key, text, ...extra });

	if (active.some((plugin) => plugin.call.includes("env.")))
		push("env-import", `import { env } from "node:process";`);
	push("core-import", `import { createSenly } from "@senly/core";`);
	if (names.length > 0)
		push("plugin-import", pluginImportLine(names.map((entry) => entry.name)), {
			names,
		});
	push(
		"redis-import",
		`import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";`,
	);
	push("blank-imports", "");
	if (enabled.has("betterAuth"))
		push("auth-import", `import { auth } from "./auth";`);
	push("db-import", `import { pool, redis } from "./db";`);
	push("blank-body", "");
	push("open", "export const billing = createSenly({");
	push("app-name", `\tappName: "Acme",`);
	push("database", "\tdatabase: pool,");
	push("redis", "\tredis: ioRedisAdapter({ client: redis }),");
	// One key for both forms, so the empty array turns into the open bracket in place.
	push("plugins-open", active.length > 0 ? "\tplugins: [" : "\tplugins: [],");
	if (active.length > 0) {
		for (const plugin of active) push(plugin.id, `\t\t${plugin.call}`);
		push("plugins-close", "\t],");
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

export const MAX_CODE_LINES = sourceLines(new Set(PLUGIN_IDS)).length;
