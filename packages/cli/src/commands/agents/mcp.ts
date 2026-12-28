import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type PackageManager, runCommand } from "../../core/project";
import { providerSecrets } from "../../core/provider-environment";

const SENSITIVE_BILLING_ENV_KEYS = new Set([
	...providerSecrets,
	"SENLY_SECRET",
	"SENLY_MCP_AGENT_TOKEN",
	"SENLY_MCP_SERVER_TOKEN",
	"DATABASE_URL",
	"DIRECT_URL",
	"REDIS_URL",
	"UPSTASH_REDIS_REST_TOKEN",
	"STRIPE_SECRET_KEY",
	"STRIPE_WEBHOOK_SECRET",
	"MPESA_CONSUMER_KEY",
	"MPESA_CONSUMER_SECRET",
	"MPESA_PASSKEY",
	"RESEND_API_KEY",
	"SENDGRID_API_KEY",
	"POSTMARK_API_TOKEN",
	"MAILERSEND_API_KEY",
	"AWS_SECRET_ACCESS_KEY",
	"DOTENV_PRIVATE_KEY",
]);

const SENSITIVE_BILLING_ENV_PATTERN =
	/^(SENLY_|MPESA_|STRIPE_|PAYSTACK_|FLUTTERWAVE_|RESEND_|POSTMARK_|SENDGRID_|MAILERSEND_|SMTP_|DB_|POSTGRES_|MYSQL_|REDIS_).*(SECRET|KEY|TOKEN|PASSWORD|PASSKEY|URL)$/i;

/**
 * Removes sensitive Senly, database, Redis, email, and payment provider
 * credentials from the environment inherited by a spawned coding agent.
 * The coding agent's own LLM credentials (for example ANTHROPIC_API_KEY,
 * OPENAI_API_KEY, GEMINI_API_KEY) remain intact.
 */
export const sanitizeAgentEnvironment = (
	sourceEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => {
	const sanitizedEnv: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(sourceEnv)) {
		if (value === undefined) continue;
		if (
			SENSITIVE_BILLING_ENV_KEYS.has(key.toUpperCase()) ||
			SENSITIVE_BILLING_ENV_PATTERN.test(key)
		) {
			continue;
		}
		sanitizedEnv[key] = value;
	}
	return sanitizedEnv;
};

export interface McpServerEntry {
	readonly command: string;
	readonly args: readonly string[];
	readonly env?: Readonly<Record<string, string>>;
}

export const buildSenlyMcpEntry = (
	pm: PackageManager,
	options?: {
		readonly baseUrl?: string;
		readonly workspace?: string;
		readonly env?: Readonly<Record<string, string>>;
	},
): McpServerEntry => {
	const mcpArgs = ["--mode", "read-only"];
	if (options?.baseUrl !== undefined && options.baseUrl.trim() !== "") {
		mcpArgs.push("--base-url", options.baseUrl.trim());
	}
	if (options?.workspace !== undefined && options.workspace.trim() !== "") {
		mcpArgs.push("--workspace", options.workspace.trim());
	}
	const [command, ...args] = runCommand(pm, "@senly/mcp", mcpArgs);
	if (options?.env !== undefined && Object.keys(options.env).length > 0) {
		return {
			command: command ?? "npx",
			args,
			env: options.env,
		};
	}
	return {
		command: command ?? "npx",
		args,
	};
};

type JsonConfigValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonConfigValue[]
	| { readonly [key: string]: JsonConfigValue };

type JsonConfigObject = Readonly<Record<string, JsonConfigValue>>;

const parseJsonObject = (existingText: string | null): JsonConfigObject => {
	if (existingText === null || existingText.trim() === "") {
		return {};
	}
	try {
		const parsed = JSON.parse(existingText);
		if (parsed instanceof Object && !Array.isArray(parsed)) {
			// SAFETY: verified non-null non-array JSON object above.
			return parsed as JsonConfigObject;
		}
	} catch {
		return {};
	}
	return {};
};

const readNestedObject = (
	root: JsonConfigObject,
	key: string,
): JsonConfigObject => {
	const value = root[key];
	if (value instanceof Object && !Array.isArray(value)) {
		// SAFETY: verified non-null non-array JSON object above.
		return value as JsonConfigObject;
	}
	return {};
};

export const mergeMcpJsonConfig = (
	existingText: string | null,
	pm: PackageManager,
	baseUrl?: string,
): string => {
	const rootObject = parseJsonObject(existingText);
	const existingServers = readNestedObject(rootObject, "mcpServers");

	const updated = {
		...rootObject,
		mcpServers: {
			...existingServers,
			senly: buildSenlyMcpEntry(pm, { baseUrl }),
		},
	};
	return `${JSON.stringify(updated, null, 2)}\n`;
};

export const mergeZedSettingsConfig = (
	existingText: string | null,
	pm: PackageManager,
	baseUrl?: string,
): string => {
	const rootObject = parseJsonObject(existingText);
	const existingServers = readNestedObject(rootObject, "context_servers");

	const updated = {
		...rootObject,
		context_servers: {
			...existingServers,
			senly: buildSenlyMcpEntry(pm, { baseUrl }),
		},
	};
	return `${JSON.stringify(updated, null, 2)}\n`;
};

export interface TemporaryMcpConfigHandle {
	readonly path: string;
	readonly cleanup: () => Promise<void>;
}

/**
 * Creates a short-lived MCP configuration file for a headless agent run.
 * Only the @senly/mcp process receives Senly's base URL and agent token;
 * the coding agent itself runs with a sanitized environment.
 */
export const createTemporaryMcpConfig = async (
	pm: PackageManager,
	options: {
		readonly cwd: string;
		readonly baseUrl?: string;
		readonly sourceEnv: NodeJS.ProcessEnv;
	},
): Promise<TemporaryMcpConfigHandle> => {
	const tempDirectory = await mkdtemp(join(tmpdir(), "senly-mcp-config-"));
	const configPath = join(tempDirectory, "mcp.json");

	const sealedMcpEnv: Record<string, string> = {};
	for (const key of [
		"SENLY_BASE_URL",
		"SENLY_MCP_AGENT_TOKEN",
		"SENLY_SECRET",
		"DATABASE_URL",
		"REDIS_URL",
	]) {
		const value = options.sourceEnv[key];
		if (value !== undefined && value.trim() !== "") {
			sealedMcpEnv[key] = value;
		}
	}

	const payload = {
		mcpServers: {
			senly: buildSenlyMcpEntry(pm, {
				baseUrl: options.baseUrl ?? options.sourceEnv.SENLY_BASE_URL,
				workspace: options.cwd,
				env: sealedMcpEnv,
			}),
		},
	};

	await writeFile(configPath, `${JSON.stringify(payload, null, 2)}\n`, {
		mode: 0o600,
	});

	return {
		path: configPath,
		cleanup: async () => {
			await rm(tempDirectory, { recursive: true, force: true }).catch(
				() => undefined,
			);
		},
	};
};
