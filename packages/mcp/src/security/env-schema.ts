export type EnvValueType =
	| "string"
	| "url"
	| "postgresUrl"
	| "redisUrl"
	| "secret"
	| "boolean"
	| "enum";

export type SenlyProviderGroup =
	| "core"
	| "database"
	| "redis"
	| "mpesa"
	| "stripe"
	| "email"
	| "mcp";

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
		name: "SENLY_BASE_URL",
		description: "Public base URL where the Senly API is mounted.",
		group: "core",
		valueType: "url",
		required: true,
		sensitive: false,
		exampleValue: "https://billing.example.com",
	},
	{
		name: "DATABASE_URL",
		description: "PostgreSQL connection string for Senly billing tables.",
		group: "database",
		valueType: "postgresUrl",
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
		name: "MPESA_CONSUMER_KEY",
		description: "M-Pesa Daraja consumer key.",
		group: "mpesa",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "MPESA_CONSUMER_SECRET",
		description: "M-Pesa Daraja consumer secret.",
		group: "mpesa",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "MPESA_PASSKEY",
		description: "M-Pesa Lipa Na M-Pesa Online passkey.",
		group: "mpesa",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "MPESA_SHORTCODE",
		description: "M-Pesa business shortcode (non-sensitive identifier).",
		group: "mpesa",
		valueType: "string",
		required: false,
		sensitive: false,
		exampleValue: "174379",
	},
	{
		name: "STRIPE_SECRET_KEY",
		description: "Stripe API secret key (sk_test_... or sk_live_...).",
		group: "stripe",
		valueType: "secret",
		required: false,
		sensitive: true,
	},
	{
		name: "STRIPE_WEBHOOK_SECRET",
		description: "Stripe webhook signing secret (whsec_...).",
		group: "stripe",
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

/** The built-in Senly variables whose values are safe to show. */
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
		// A caller-supplied schema cannot mark a variable public: only the
		// built-in non-sensitive Senly variables ever show their value.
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

/**
 * Environment variable names whose values are secrets even when no schema
 * names them, such as `GITHUB_TOKEN` or `AWS_SECRET_ACCESS_KEY`.
 */
const SENSITIVE_ENVIRONMENT_NAME_PATTERN =
	/(?:SECRET|TOKEN|PASSWORD|PASSWD|PASSKEY|PASSPHRASE|PRIVATE|CREDENTIAL|API_?KEY|ACCESS_?KEY|AUTH|SESSION|COOKIE|SIGNING|ENCRYPTION|SALT|DSN|DATABASE_URL|REDIS_URL|_KEY$|^KEY$)/i;

const CREDENTIAL_URL_PATTERN = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i;

export const isSensitiveEnvironmentName = (name: string): boolean =>
	SENSITIVE_ENVIRONMENT_NAME_PATTERN.test(name);

/**
 * Collects every environment value the redactor must hide: the values of
 * sensitive schema variables, of variables whose names look secret, and of
 * any URL that carries a password.
 */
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
