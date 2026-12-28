import { readFileSync } from "node:fs";

import { PROVIDER_SECRET_NAMES } from "@senly/provider/catalog";

import { DocsIndex, resolveDocsDirectory } from "../docs/docs-index";
import { OperationIndex } from "../openapi/operation-index";
import { AuditLog } from "../security/audit-log";
import {
	CredentialProxy,
	type HttpFetchFunction,
} from "../security/credential-proxy";
import { DailyBudget, type DailyBudgetOptions } from "../security/daily-budget";
import { collectSensitiveEnvironmentValues } from "../security/env-schema";
import { PolicyGate, type McpExecutionMode } from "../security/policy-gate";
import { SecretRedactor } from "../security/secret-redactor";
import type { SqlQueryExecutor } from "../security/sql-guard";
import { createSenlyCliRunner, type SenlyCliRunner } from "./senly-cli";

export interface SchemaDiffOperation {
	readonly kind: "additive" | "alter" | "destructive";
	readonly table: string;
	readonly statement: string;
	readonly description: string;
}

export interface SchemaDiffPreview {
	readonly hasChanges: boolean;
	readonly hasDestructiveChanges: boolean;
	readonly operations: readonly SchemaDiffOperation[];
}

export type SchemaDiffProvider = () => Promise<SchemaDiffPreview>;

/**
 * How clients reach this server. Human approval uses MCP elicitation, which
 * needs a channel from the server back to the client: stdio and stateful
 * HTTP sessions have one, stateless HTTP requests do not.
 */
export type McpSessionKind = "stdio" | "stateful-http" | "stateless-http";

export interface CreateSenlyMcpServerOptions {
	readonly serverName?: string;
	readonly serverVersion?: string;
	readonly workspaceDirectory?: string;
	readonly environment?: Readonly<Record<string, string | undefined>>;
	readonly mode?: McpExecutionMode;
	readonly baseUrl?: string;
	readonly bearerToken?: string;
	readonly dailyBudget?: DailyBudgetOptions;
	readonly currencyCapsMinorUnits?: Readonly<Record<string, number>>;
	readonly openApiDocument?: unknown;
	/** A local OpenAPI JSON file, used instead of fetching `openApiPath`. */
	readonly openApiFile?: string;
	readonly openApiPath?: string;
	readonly docsDirectory?: string;
	readonly auditLogPath?: string;
	readonly fetchImplementation?: HttpFetchFunction;
	readonly requestTimeoutMilliseconds?: number;
	readonly sqlExecutor?: SqlQueryExecutor;
	readonly schemaDiffProvider?: SchemaDiffProvider;
	readonly cliRunner?: SenlyCliRunner;
	readonly sessionKind?: McpSessionKind;
}

/**
 * Everything that must outlive one MCP connection: the audit chain, the
 * redactor, the policy, the credential proxy and the indexes. A stateless
 * HTTP handler builds one runtime and shares it with the server it creates
 * for each request, so every request extends the same audit chain.
 */
export interface SenlyMcpRuntime {
	readonly mode: McpExecutionMode;
	readonly environment: Readonly<Record<string, string | undefined>>;
	readonly workspaceDirectory: string;
	readonly redactor: SecretRedactor;
	readonly policyGate: PolicyGate;
	readonly dailyBudget: DailyBudget | null;
	readonly auditLog: AuditLog;
	readonly credentialProxy: CredentialProxy | null;
	readonly docsIndex: DocsIndex;
	readonly resolveOperationIndex: () => Promise<OperationIndex>;
	readonly sqlExecutor: SqlQueryExecutor | undefined;
	readonly schemaDiffProvider: SchemaDiffProvider | undefined;
	readonly cliRunner: SenlyCliRunner;
	readonly sessionKind: McpSessionKind;
}

const resolveMode = (
	options: CreateSenlyMcpServerOptions,
	environment: Readonly<Record<string, string | undefined>>,
): McpExecutionMode => {
	if (options.mode !== undefined) {
		return options.mode;
	}
	const fromEnvironment = environment.SENLY_MCP_MODE;
	return fromEnvironment === "dev" || fromEnvironment === "operate"
		? fromEnvironment
		: "read-only";
};

export const createSenlyMcpRuntime = (
	options: CreateSenlyMcpServerOptions = {},
): SenlyMcpRuntime => {
	const environment = options.environment ?? process.env;
	const workspaceDirectory = options.workspaceDirectory ?? process.cwd();
	const mode = resolveMode(options, environment);

	const redactor = new SecretRedactor({
		sensitiveValues: collectSensitiveEnvironmentValues(environment),
		extraSensitiveFieldNames: [...PROVIDER_SECRET_NAMES],
	});

	const dailyBudget =
		options.dailyBudget === undefined
			? null
			: new DailyBudget(options.dailyBudget);
	const policyGate = new PolicyGate({
		requireKnownImpact: dailyBudget !== null,
		mode,
		currencyCapsMinorUnits: options.currencyCapsMinorUnits,
	});

	const auditLog = new AuditLog({
		redactor,
		filePath: options.auditLogPath ?? environment.SENLY_MCP_AUDIT_LOG,
	});

	const configuredBaseUrl =
		options.baseUrl ?? environment.SENLY_URL ?? environment.SENLY_BASE_URL;
	const configuredBearerToken =
		options.bearerToken ?? environment.SENLY_MCP_AGENT_TOKEN;
	const credentialProxy =
		configuredBaseUrl !== undefined && configuredBaseUrl.trim() !== ""
			? new CredentialProxy({
					baseUrl: configuredBaseUrl,
					bearerToken: configuredBearerToken,
					redactor,
					fetchImplementation: options.fetchImplementation,
					requestTimeoutMilliseconds: options.requestTimeoutMilliseconds,
				})
			: null;

	let cachedOperationIndex: OperationIndex | null =
		options.openApiDocument !== undefined
			? new OperationIndex(options.openApiDocument)
			: null;
	const openApiPath = options.openApiPath ?? "/openapi.json";
	const openApiFile = options.openApiFile ?? environment.SENLY_MCP_OPENAPI_FILE;

	const resolveOperationIndex = async (): Promise<OperationIndex> => {
		if (cachedOperationIndex !== null) {
			return cachedOperationIndex;
		}
		if (openApiFile !== undefined && openApiFile.trim() !== "") {
			const parsed: unknown = JSON.parse(readFileSync(openApiFile, "utf8"));
			cachedOperationIndex = new OperationIndex(parsed);
			return cachedOperationIndex;
		}
		if (credentialProxy === null) {
			throw new Error(
				"No Senly base URL is configured. Set SENLY_URL or pass --base-url, or pass --openapi-file.",
			);
		}
		const response = await credentialProxy.execute({
			method: "GET",
			path: openApiPath,
		});
		if (!response.ok) {
			throw new Error(
				`Failed to load the OpenAPI document from ${openApiPath} (HTTP ${response.status}). Senly serves it outside production; in production pass --openapi-file with a saved copy.`,
			);
		}
		cachedOperationIndex = new OperationIndex(response.body);
		return cachedOperationIndex;
	};

	return {
		mode,
		environment,
		workspaceDirectory,
		redactor,
		policyGate,
		dailyBudget,
		auditLog,
		credentialProxy,
		docsIndex: new DocsIndex(
			resolveDocsDirectory(workspaceDirectory, options.docsDirectory),
		),
		resolveOperationIndex,
		sqlExecutor: options.sqlExecutor,
		schemaDiffProvider: options.schemaDiffProvider,
		cliRunner:
			options.cliRunner ??
			createSenlyCliRunner({ workspaceDirectory, environment }),
		sessionKind: options.sessionKind ?? "stdio",
	};
};
