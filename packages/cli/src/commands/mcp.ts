import { spawn } from "node:child_process";

import { runSignal } from "../core/abort";
import { discoverConfig } from "../core/config";
import { CliError } from "../core/errors";
import { detectProject, runCommand } from "../core/project";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";
import {
	buildSenlyMcpEntry,
	mergeMcpJsonConfig,
	mergeZedSettingsConfig,
} from "./agents/mcp";

const VALID_MODES = new Set(["read-only", "dev", "operate"]);
const VALID_TRANSPORTS = new Set(["stdio", "http"]);

export const buildMcpLaunchArgs = (options: {
	readonly mode: string;
	readonly transport: string;
	readonly baseUrl?: string;
	readonly workspace: string;
	readonly host?: string;
	readonly port?: string;
	readonly path?: string;
	readonly stateful?: boolean;
	readonly auditLog?: string;
	readonly openApiFile?: string;
	readonly allowedOrigin?: string;
}): string[] => {
	const args = [
		"--mode",
		options.mode,
		"--transport",
		options.transport,
		"--workspace",
		options.workspace,
	];
	if (options.baseUrl !== undefined && options.baseUrl.trim() !== "") {
		args.push("--base-url", options.baseUrl.trim());
	}
	if (options.transport === "http") {
		if (options.host !== undefined) args.push("--host", options.host);
		if (options.port !== undefined) args.push("--port", options.port);
		if (options.path !== undefined) args.push("--path", options.path);
		if (options.stateful) args.push("--stateful");
		if (
			options.allowedOrigin !== undefined &&
			options.allowedOrigin.trim() !== ""
		) {
			args.push("--allowed-origin", options.allowedOrigin.trim());
		}
	}
	if (options.auditLog !== undefined && options.auditLog.trim() !== "") {
		args.push("--audit-log", options.auditLog.trim());
	}
	if (options.openApiFile !== undefined && options.openApiFile.trim() !== "") {
		args.push("--openapi-file", options.openApiFile.trim());
	}
	return args;
};

export default defineCommand({
	name: "mcp",
	summary: "Start @senly/mcp auto-configured for this project",
	options: {
		mode: {
			type: "string",
			hint: "<MODE>",
			summary: "Execution mode: read-only (default), dev, or operate",
		},
		transport: {
			type: "string",
			hint: "<TRANSPORT>",
			summary: "MCP transport: stdio (default) or http",
		},
		"base-url": {
			type: "string",
			hint: "<URL>",
			summary: "Override the discovered Senly API base URL",
		},
		host: {
			type: "string",
			hint: "<HOST>",
			summary:
				"HTTP bind host when --transport http is set (default 127.0.0.1)",
		},
		port: {
			type: "string",
			hint: "<PORT>",
			summary: "HTTP bind port when --transport http is set (default 3845)",
		},
		path: {
			type: "string",
			hint: "<PATH>",
			summary: "HTTP endpoint path when --transport http is set (default /mcp)",
		},
		stateful: {
			type: "boolean",
			summary: "Enable mcp-session-id session tracking in HTTP mode",
		},
		"audit-log": {
			type: "string",
			hint: "<FILE>",
			summary: "Append hash-chained JSONL audit entries to this file path",
		},
		"openapi-file": {
			type: "string",
			hint: "<FILE>",
			summary:
				"Read the Senly OpenAPI document from this JSON file (production apps do not serve it)",
		},
		"allowed-origin": {
			type: "string",
			hint: "<ORIGIN>",
			summary:
				"Browser Origin allowed to call the HTTP transport, such as an MCP inspector",
		},
		"print-config": {
			type: "string",
			hint: "<EDITOR>",
			summary: "Print ready-to-paste MCP config for zed, cursor, or claude",
		},
	},
	examples: [
		"npx @senly/cli mcp",
		"npx @senly/cli mcp --mode dev --transport http --port 3845",
		"npx @senly/cli mcp --print-config zed",
	],
	notes: [
		"Automatically discovers your billing file and baseURL from the current project.",
		"Use --print-config zed, cursor, or claude to print a copyable editor config.",
	],
	context: ["billing-file", "project"],
	result: t.object({
		mode: t.string(),
		transport: t.string(),
		baseUrl: t.nullable(t.string()),
		config: t.nullable(t.string()),
	}),
	run: async ({ options, cwd }) => {
		const executionMode = options.mode ?? "read-only";
		if (!VALID_MODES.has(executionMode)) {
			throw new CliError({
				reason: "invalid_arguments",
				message: `Invalid --mode '${executionMode}'. Expected read-only, dev, or operate.`,
			});
		}

		const transport = options.transport ?? "stdio";
		if (!VALID_TRANSPORTS.has(transport)) {
			throw new CliError({
				reason: "invalid_arguments",
				message: `Invalid --transport '${transport}'. Expected stdio or http.`,
			});
		}

		let discoveredBaseUrl: string | undefined;
		try {
			const loaded = await discoverConfig({ cwd, config: options.config });
			discoveredBaseUrl = loaded.baseURL;
		} catch {
			discoveredBaseUrl = undefined;
		}

		const resolvedBaseUrl =
			options["base-url"] ?? discoveredBaseUrl ?? process.env.SENLY_BASE_URL;
		const { packageManager } = await detectProject(cwd);

		if (options["print-config"] !== undefined) {
			const editor = options["print-config"].trim().toLowerCase();
			let renderedConfig: string;
			if (editor === "zed") {
				renderedConfig = mergeZedSettingsConfig(
					null,
					packageManager,
					resolvedBaseUrl,
				);
			} else if (editor === "cursor" || editor === "claude") {
				renderedConfig = mergeMcpJsonConfig(
					null,
					packageManager,
					resolvedBaseUrl,
				);
			} else {
				throw new CliError({
					reason: "invalid_arguments",
					message: `Unknown --print-config editor '${editor}'. Expected zed, cursor, or claude.`,
				});
			}

			return {
				json: {
					mode: executionMode,
					transport,
					baseUrl: resolvedBaseUrl ?? null,
					config: renderedConfig,
				},
				text: renderedConfig.trimEnd(),
			};
		}

		const mcpArgs = buildMcpLaunchArgs({
			mode: executionMode,
			transport,
			baseUrl: resolvedBaseUrl,
			workspace: cwd,
			host: options.host,
			port: options.port,
			path: options.path,
			stateful: options.stateful,
			auditLog: options["audit-log"],
			openApiFile: options["openapi-file"],
			allowedOrigin: options["allowed-origin"],
		});

		const [cmd, ...args] = runCommand(packageManager, "@senly/mcp", mcpArgs);
		const commandName =
			cmd ??
			buildSenlyMcpEntry(packageManager, { baseUrl: resolvedBaseUrl }).command;

		const exitCode = await new Promise<number>((resolve, reject) => {
			const child = spawn(commandName, args, {
				cwd,
				env: process.env,
				stdio: "inherit",
				shell: process.platform === "win32",
				signal: runSignal(),
			});
			child.on("error", reject);
			child.on("close", (code) => resolve(code ?? 0));
		});

		if (exitCode !== 0) {
			throw new CliError({
				reason: "spawn_failed",
				message: `@senly/mcp exited with code ${exitCode}.`,
			});
		}

		return {
			json: {
				mode: executionMode,
				transport,
				baseUrl: resolvedBaseUrl ?? null,
				config: null,
			},
		};
	},
});
