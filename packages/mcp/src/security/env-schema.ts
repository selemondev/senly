export type EnvValueType =
	| "string"
	| "url"
	| "databaseUrl"
	| "postgresUrl"
	| "redisUrl"
	| "secret"
	| "boolean"
	| "enum";

export type SenlyProviderGroup =
	| "core"
	| "database"
	| "redis"
	| "daraja"
	| "evm"
	| "solana"
	| "tron"
	| "x402"
	| "email"
	| "mcp";

export const SENLY_PROVIDER_GROUPS = [
	"core",
	"database",
	"redis",
	"daraja",
	"evm",
	"solana",
	"tron",
	"x402",
	"email",
	"mcp",
] as const;

export interface EnvVariableSpecification {
	readonly name: string;
	readonly description: string;
	readonly group: SenlyProviderGroup;
	readonly valueType: EnvValueType;
	readonly required: boolean;
	readonly sensitive: boolean;
	readonly allowedValues?: readonly string[];
	readonly exampleValue?: string;
}

const evmNetworkSpecs = (
	prefix: string,
	label: string,
): readonly EnvVariableSpecification[] => [
	{
		name: `${prefix}_ADDRESS`,
		description: `Merchant receiving address on ${label}.`,
		group: "evm",
		valueType: "string",
		required: false,
		sensitive: false,
	},
	{
		name: `${prefix}_RPC_URLS`,
		description: `Comma-separated RPC endpoint URLs for ${label}.`,
		group: "evm",
		valueType: "string",
		required: false,
		sensitive: true,
	},
];

export const SENLY_ENV_SPECIFICATIONS: readonly EnvVariableSpecification[] = [
	{
		name: "SENLY_SECRET",
		description:
			"Primary 32+ character signing and encryption secret for Senly core.",
		group: "core",
		valueType: "secret",
		required: true,
		sensitive: true,
	},
	{
		name: "SENLY_URL",
		description: "Public base URL where the Senly API is mounted.",
		group: "core",
		valueType: "url",
		required: true,
		sensitive: false,
		exampleValue: "https://billing.example.com",
	},
	{
		name: "DATABASE_URL",
		description:
			"PostgreSQL or MySQL connection string for Senly billing tables.",
		group: "database",
		valueType: "databaseUrl",
		required: true,
		sensitive: true,
	},
	{
		name: "REDIS_URL",
		description:
			"Redis connection string for BullMQ job queues and rate limits.",
		group: "redis",
		valueType: "redisUrl",
		required: false,
		sensitive: true,
	},
	{
		name: "UPSTASH_REDIS_REST_URL",
		description: "Upstash Redis REST endpoint URL.",
		group: "redis",
		valueType: "url",
		required: false,
		sensitive: true,
	},
	{
		name: "UPSTASH_REDIS_REST_TOKEN",
		description: "Upstash Redis REST bearer token.",
		group: "redis",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "SENLY_MCP_MODE",
		description: "Execution policy mode for @senly/mcp.",
		group: "mcp",
		valueType: "enum",
		required: false,
		sensitive: false,
		allowedValues: ["read-only", "dev", "operate"],
		exampleValue: "read-only",
	},
	{
		name: "SENLY_MCP_AGENT_TOKEN",
		description:
			"Scoped bearer token for outbound requests from the MCP credential proxy.",
		group: "mcp",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "SENLY_MCP_SERVER_TOKEN",
		description:
			"Bearer token required when binding the MCP HTTP server beyond loopback.",
		group: "mcp",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_ENVIRONMENT",
		description: "Daraja environment for M-PESA requests.",
		group: "daraja",
		valueType: "enum",
		required: false,
		sensitive: false,
		allowedValues: ["sandbox", "production"],
		exampleValue: "sandbox",
	},
	{
		name: "DARAJA_CONSUMER_KEY",
		description: "Daraja application consumer key.",
		group: "daraja",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_CONSUMER_SECRET",
		description: "Daraja application consumer secret.",
		group: "daraja",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_PASS_KEY",
		description: "Daraja STK Push online passkey.",
		group: "daraja",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_BUSINESS_SHORT_CODE",
		description: "Daraja business paybill or store shortcode.",
		group: "daraja",
		valueType: "string",
		required: false,
		sensitive: false,
	},
	{
		name: "DARAJA_TRANSACTION_TYPE",
		description: "Daraja STK Push transaction type.",
		group: "daraja",
		valueType: "enum",
		required: false,
		sensitive: false,
		allowedValues: ["CustomerPayBillOnline", "CustomerBuyGoodsOnline"],
	},
	{
		name: "DARAJA_TILL_NUMBER",
		description: "Daraja buy-goods till number.",
		group: "daraja",
		valueType: "string",
		required: false,
		sensitive: false,
	},
	{
		name: "DARAJA_API_URL",
		description: "Override base URL for Daraja API requests.",
		group: "daraja",
		valueType: "url",
		required: false,
		sensitive: false,
	},
	{
		name: "DARAJA_CALLBACK_SOURCE_IPS",
		description: "Comma-separated source IP allowlist for Daraja callbacks.",
		group: "daraja",
		valueType: "string",
		required: false,
		sensitive: false,
	},
	{
		name: "DARAJA_CALLBACK_TOKEN_SECRET",
		description: "Signing secret for Daraja callback route tokens.",
		group: "daraja",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_INITIATOR_NAME",
		description: "Daraja initiator username for reversals and queries.",
		group: "daraja",
		valueType: "string",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_INITIATOR_PASSWORD",
		description: "Daraja initiator password encrypted at runtime.",
		group: "daraja",
		valueType: "string",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_SECURITY_CREDENTIAL",
		description: "Pre-encrypted Daraja security credential.",
		group: "daraja",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_B2C_SHORT_CODE",
		description: "Separate Daraja shortcode used for B2C payouts.",
		group: "daraja",
		valueType: "string",
		required: false,
		sensitive: false,
	},
	{
		name: "DARAJA_B2C_CONSUMER_KEY",
		description: "Daraja B2C application consumer key.",
		group: "daraja",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_B2C_CONSUMER_SECRET",
		description: "Daraja B2C application consumer secret.",
		group: "daraja",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_B2C_INITIATOR_NAME",
		description: "Daraja B2C initiator username.",
		group: "daraja",
		valueType: "string",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_B2C_INITIATOR_PASSWORD",
		description: "Daraja B2C initiator password.",
		group: "daraja",
		valueType: "string",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_B2C_SECURITY_CREDENTIAL",
		description: "Pre-encrypted Daraja B2C security credential.",
		group: "daraja",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_PULL_NOMINATED_NUMBER",
		description: "Nominated phone number for Daraja Pull Transactions API.",
		group: "daraja",
		valueType: "string",
		required: false,
		sensitive: true,
	},
	{
		name: "DARAJA_PULL_LOOKBACK_HOURS",
		description: "Lookback window in hours for Daraja Pull Transactions.",
		group: "daraja",
		valueType: "string",
		required: false,
		sensitive: false,
	},
	...evmNetworkSpecs("SENLY_ETHEREUM", "Ethereum"),
	...evmNetworkSpecs("SENLY_BASE", "Base"),
	...evmNetworkSpecs("SENLY_ARBITRUM", "Arbitrum"),
	...evmNetworkSpecs("SENLY_OPTIMISM", "Optimism"),
	...evmNetworkSpecs("SENLY_POLYGON", "Polygon"),
	...evmNetworkSpecs("SENLY_SEPOLIA", "Ethereum Sepolia"),
	...evmNetworkSpecs("SENLY_BASE_SEPOLIA", "Base Sepolia"),
	...evmNetworkSpecs("SENLY_ARBITRUM_SEPOLIA", "Arbitrum Sepolia"),
	...evmNetworkSpecs("SENLY_OPTIMISM_SEPOLIA", "Optimism Sepolia"),
	...evmNetworkSpecs("SENLY_POLYGON_AMOY", "Polygon Amoy"),
	...evmNetworkSpecs("SENLY_EVM_LOCAL", "local Anvil EVM"),
	{
		name: "SENLY_SOLANA_ADDRESS",
		description: "Merchant receiving address on Solana mainnet.",
		group: "solana",
		valueType: "string",
		required: false,
		sensitive: false,
	},
	{
		name: "SENLY_SOLANA_RPC_URLS",
		description: "Comma-separated RPC endpoint URLs for Solana mainnet.",
		group: "solana",
		valueType: "string",
		required: false,
		sensitive: true,
	},
	{
		name: "SENLY_SOLANA_DEVNET_ADDRESS",
		description: "Merchant receiving address on Solana devnet.",
		group: "solana",
		valueType: "string",
		required: false,
		sensitive: false,
	},
	{
		name: "SENLY_SOLANA_DEVNET_RPC_URLS",
		description: "Comma-separated RPC endpoint URLs for Solana devnet.",
		group: "solana",
		valueType: "string",
		required: false,
		sensitive: true,
	},
	{
		name: "SENLY_SOLANA_LOCAL_ADDRESS",
		description: "Merchant receiving address on local Solana validator.",
		group: "solana",
		valueType: "string",
		required: false,
		sensitive: false,
	},
	{
		name: "SENLY_SOLANA_LOCAL_RPC_URLS",
		description:
			"Comma-separated RPC endpoint URLs for local Solana validator.",
		group: "solana",
		valueType: "string",
		required: false,
		sensitive: true,
	},
	{
		name: "SENLY_TRON_ADDRESS",
		description: "Merchant receiving address on Tron mainnet.",
		group: "tron",
		valueType: "string",
		required: false,
		sensitive: false,
	},
	{
		name: "SENLY_TRON_API_KEY",
		description: "TronGrid API key for Tron mainnet.",
		group: "tron",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "SENLY_TRON_API_URL",
		description: "Primary HTTP API URL for Tron mainnet.",
		group: "tron",
		valueType: "url",
		required: false,
		sensitive: true,
	},
	{
		name: "SENLY_TRON_VERIFY_URL",
		description: "Independent verification API URL for Tron mainnet.",
		group: "tron",
		valueType: "url",
		required: false,
		sensitive: true,
	},
	{
		name: "SENLY_TRON_NILE_ADDRESS",
		description: "Merchant receiving address on Tron Nile testnet.",
		group: "tron",
		valueType: "string",
		required: false,
		sensitive: false,
	},
	{
		name: "SENLY_TRON_NILE_API_KEY",
		description: "TronGrid API key for Tron Nile testnet.",
		group: "tron",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "SENLY_TRON_NILE_API_URL",
		description: "Primary HTTP API URL for Tron Nile testnet.",
		group: "tron",
		valueType: "url",
		required: false,
		sensitive: true,
	},
	{
		name: "SENLY_TRON_NILE_VERIFY_URL",
		description: "Independent verification API URL for Tron Nile testnet.",
		group: "tron",
		valueType: "url",
		required: false,
		sensitive: true,
	},
	{
		name: "SENLY_X402_FACILITATOR_URL",
		description: "Facilitator endpoint URL for x402 HTTP payments.",
		group: "x402",
		valueType: "url",
		required: false,
		sensitive: true,
	},
	{
		name: "SENLY_X402_FACILITATOR_TOKEN",
		description: "Bearer token for the x402 facilitator.",
		group: "x402",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "RESEND_API_KEY",
		description: "Resend API key for transactional billing emails.",
		group: "email",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
];

export const PUBLIC_ENVIRONMENT_NAMES: ReadonlySet<string> = new Set(
	SENLY_ENV_SPECIFICATIONS.flatMap((specification) =>
		specification.sensitive ? [] : [specification.name],
	),
);

export type EnvVariableStatus = "configured" | "missing" | "invalid";

export interface EnvVariableAuditEntry {
	readonly name: string;
	readonly group: SenlyProviderGroup;
	readonly required: boolean;
	readonly sensitive: boolean;
	readonly status: EnvVariableStatus;
	readonly publicPreview?: string;
	readonly validationIssue?: string;
}

export interface EnvironmentAuditReport {
	readonly healthy: boolean;
	readonly totalChecked: number;
	readonly configuredCount: number;
	readonly missingRequiredCount: number;
	readonly invalidCount: number;
	readonly entries: readonly EnvVariableAuditEntry[];
}

const validateEnvironmentValue = (
	specification: EnvVariableSpecification,
	rawValue: string,
): string | undefined => {
	switch (specification.valueType) {
		case "url": {
			try {
				const parsedUrl = new URL(rawValue);
				if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
					return "Expected an http:// or https:// URL.";
				}
				return undefined;
			} catch {
				return "Expected a valid URL.";
			}
		}
		case "databaseUrl": {
			if (!/^(?:postgres(?:ql)?|mysql):\/\/.+/i.test(rawValue)) {
				return "Expected a postgres://, postgresql://, or mysql:// connection string.";
			}
			return undefined;
		}
		case "postgresUrl": {
			if (!/^postgres(?:ql)?:\/\/.+/i.test(rawValue)) {
				return "Expected a postgres:// or postgresql:// connection string.";
			}
			return undefined;
		}
		case "redisUrl": {
			if (!/^rediss?:\/\/.+/i.test(rawValue)) {
				return "Expected a redis:// or rediss:// connection string.";
			}
			return undefined;
		}
		case "secret": {
			if (rawValue.length < 16) {
				return "Secret must be at least 16 characters long.";
			}
			return undefined;
		}
		case "boolean": {
			if (rawValue !== "true" && rawValue !== "false") {
				return "Expected 'true' or 'false'.";
			}
			return undefined;
		}
		case "enum": {
			if (
				specification.allowedValues !== undefined &&
				!specification.allowedValues.includes(rawValue)
			) {
				return `Expected one of: ${specification.allowedValues.join(", ")}.`;
			}
			return undefined;
		}
		case "string":
			return undefined;
	}
};

export const auditEnvironment = (
	environmentMap: Readonly<Record<string, string | undefined>>,
	specifications: readonly EnvVariableSpecification[] = SENLY_ENV_SPECIFICATIONS,
): EnvironmentAuditReport => {
	const entries: EnvVariableAuditEntry[] = [];
	let configuredCount = 0;
	let missingRequiredCount = 0;
	let invalidCount = 0;

	for (const specification of specifications) {
		const sensitive =
			specification.sensitive ||
			!PUBLIC_ENVIRONMENT_NAMES.has(specification.name);
		const rawValue = environmentMap[specification.name]?.trim();
		if (rawValue === undefined || rawValue === "") {
			if (specification.required) {
				missingRequiredCount += 1;
			}
			entries.push({
				name: specification.name,
				group: specification.group,
				required: specification.required,
				sensitive,
				status: "missing",
				validationIssue: specification.required
					? "Required environment variable is not set."
					: undefined,
			});
			continue;
		}

		const validationIssue = validateEnvironmentValue(specification, rawValue);
		if (validationIssue !== undefined) {
			invalidCount += 1;
			entries.push({
				name: specification.name,
				group: specification.group,
				required: specification.required,
				sensitive,
				status: "invalid",
				validationIssue,
			});
			continue;
		}

		configuredCount += 1;
		entries.push({
			name: specification.name,
			group: specification.group,
			required: specification.required,
			sensitive,
			status: "configured",
			publicPreview: sensitive ? undefined : rawValue,
		});
	}

	return {
		healthy: missingRequiredCount === 0 && invalidCount === 0,
		totalChecked: specifications.length,
		configuredCount,
		missingRequiredCount,
		invalidCount,
		entries,
	};
};

const SENSITIVE_ENVIRONMENT_NAME_PATTERN =
	/(?:SECRET|TOKEN|PASSWORD|PASSWD|PASS_?KEY|PASSPHRASE|PRIVATE|CREDENTIAL|API_?KEY|ACCESS_?KEY|AUTH|SESSION|COOKIE|SIGNING|ENCRYPTION|SALT|DSN|DATABASE_URL|REDIS_URL|_RPC_URLS$|_KEY$|^KEY$)/i;

const CREDENTIAL_URL_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i;

export const isSensitiveEnvironmentName = (name: string): boolean =>
	SENSITIVE_ENVIRONMENT_NAME_PATTERN.test(name);

export const collectSensitiveEnvironmentValues = (
	environmentMap: Readonly<Record<string, string | undefined>>,
	specifications: readonly EnvVariableSpecification[] = SENLY_ENV_SPECIFICATIONS,
): string[] => {
	const sensitiveNames = new Set(
		specifications.flatMap((specification) =>
			specification.sensitive ? [specification.name] : [],
		),
	);
	const sensitiveValues = new Set<string>();
	for (const [name, value] of Object.entries(environmentMap)) {
		const rawValue = value?.trim();
		if (
			rawValue === undefined ||
			rawValue === "" ||
			PUBLIC_ENVIRONMENT_NAMES.has(name)
		) {
			continue;
		}
		if (
			sensitiveNames.has(name) ||
			isSensitiveEnvironmentName(name) ||
			CREDENTIAL_URL_PATTERN.test(rawValue)
		) {
			sensitiveValues.add(rawValue);
		}
	}
	return [...sensitiveValues];
};

export const parseVarlockEnvSchema = (
	schemaContent: string,
): EnvVariableSpecification[] => {
	const parsedSpecifications: EnvVariableSpecification[] = [];
	const lines = schemaContent.split(/\r?\n/);

	let defaultSensitive = false;
	let pendingDescription: string[] = [];
	let pendingRequired = false;
	let pendingSensitive: boolean | undefined;
	let pendingType: EnvValueType = "string";

	for (const rawLine of lines) {
		const trimmedLine = rawLine.trim();
		if (trimmedLine === "") {
			pendingDescription = [];
			pendingRequired = false;
			pendingSensitive = undefined;
			pendingType = "string";
			continue;
		}

		if (trimmedLine.startsWith("#")) {
			const commentBody = trimmedLine.slice(1).trim();
			if (commentBody.includes("@defaultSensitive=true")) {
				defaultSensitive = true;
			} else if (commentBody.includes("@defaultSensitive=false")) {
				defaultSensitive = false;
			}
			if (/@required\b/.test(commentBody)) {
				pendingRequired = true;
			}
			if (/@sensitive(?:=true)?\b/.test(commentBody)) {
				pendingSensitive = true;
			} else if (/@sensitive=false\b/.test(commentBody)) {
				pendingSensitive = false;
			}
			const typeMatch = /@type=([a-zA-Z]+)/.exec(commentBody);
			if (typeMatch !== null) {
				const matchedType = typeMatch[1];
				if (
					matchedType === "url" ||
					matchedType === "databaseUrl" ||
					matchedType === "postgresUrl" ||
					matchedType === "redisUrl" ||
					matchedType === "secret" ||
					matchedType === "boolean" ||
					matchedType === "enum"
				) {
					pendingType = matchedType;
				}
			}
			if (!commentBody.startsWith("@")) {
				pendingDescription.push(commentBody);
			}
			continue;
		}

		const assignmentMatch = /^([A-Z][A-Z0-9_]*)=/.exec(trimmedLine);
		if (assignmentMatch !== null) {
			const variableName = assignmentMatch[1] ?? "";
			parsedSpecifications.push({
				name: variableName,
				description:
					pendingDescription.join(" ") ||
					`Environment variable ${variableName}`,
				group: "core",
				valueType: pendingType,
				required: pendingRequired,
				sensitive: pendingSensitive ?? defaultSensitive,
			});
			pendingDescription = [];
			pendingRequired = false;
			pendingSensitive = undefined;
			pendingType = "string";
		}
	}

	return parsedSpecifications;
};

export const renderVarlockEnvSchema = (
	groups: readonly SenlyProviderGroup[] = ["core", "database", "redis", "mcp"],
): string => {
	const includedGroups = new Set<SenlyProviderGroup>(groups);
	const selectedSpecifications = SENLY_ENV_SPECIFICATIONS.filter((spec) =>
		includedGroups.has(spec.group),
	);

	const outputLines: string[] = [
		"# This env file uses @env-spec (https://varlock.dev) — safe to commit and share with AI agents.",
		"# Never put real secret values in this file; load them via Varlock, a vault, or process env.",
		"# @defaultSensitive=false",
		"",
	];

	for (const specification of selectedSpecifications) {
		outputLines.push(`# ${specification.description}`);
		const decorators: string[] = [];
		if (specification.required) {
			decorators.push("@required");
		}
		if (specification.sensitive) {
			decorators.push("@sensitive");
		}
		decorators.push(`@type=${specification.valueType}`);
		outputLines.push(`# ${decorators.join(" ")}`);
		const placeholderValue =
			!specification.sensitive && specification.exampleValue !== undefined
				? specification.exampleValue
				: "";
		outputLines.push(`${specification.name}=${placeholderValue}`);
		outputLines.push("");
	}

	return outputLines.join("\n");
};
