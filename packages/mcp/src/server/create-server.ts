import {
	McpServer,
	ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import { z } from "zod";

import { DocsIndex, resolveDocsDirectory } from "../docs/docs-index";
import { OperationIndex } from "../openapi/operation-index";
import { AuditLog } from "../security/audit-log";
import {
	CredentialProxy,
	type HttpFetchFunction,
} from "../security/credential-proxy";
import { requestHumanApproval } from "../security/elicitation-approver";
import {
	auditEnvironment,
	collectSensitiveEnvironmentValues,
	parseVarlockEnvSchema,
	renderVarlockEnvSchema,
	SENLY_ENV_SPECIFICATIONS,
	type SenlyProviderGroup,
} from "../security/env-schema";
import { scanDirectoryForSecretLeaks } from "../security/leak-scanner";
import {
	PolicyGate,
	type McpExecutionMode,
	type MonetaryAmount,
} from "../security/policy-gate";
import { SecretRedactor } from "../security/secret-redactor";
import type { SqlQueryExecutor } from "../security/sql-guard";
import {
	registerAdvancedTools,
	type SchemaDiffProvider,
} from "./register-advanced-tools";
import { registerOperationalTools } from "./register-operational-tools";

export interface CreateSenlyMcpServerOptions {
	readonly serverName?: string;
	readonly serverVersion?: string;
	readonly workspaceDirectory?: string;
	readonly environment?: Readonly<Record<string, string | undefined>>;
	readonly mode?: McpExecutionMode;
	readonly baseUrl?: string;
	readonly bearerToken?: string;
	readonly currencyCapsMinorUnits?: Readonly<Record<string, number>>;
	readonly openApiDocument?: unknown;
	readonly openApiPath?: string;
	readonly docsDirectory?: string;
	readonly auditLogPath?: string;
	readonly fetchImplementation?: HttpFetchFunction;
	readonly sqlExecutor?: SqlQueryExecutor;
	readonly schemaDiffProvider?: SchemaDiffProvider;
}

const PROVIDER_GROUP_ENUM = z.enum([
	"core",
	"database",
	"redis",
	"mpesa",
	"stripe",
	"email",
	"mcp",
]);

const HTTP_METHOD_ENUM = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]);

const ERROR_CODE_CATALOG: Readonly<Record<string, string>> =
	SENLY_BASE_ERROR_CODES as unknown as Readonly<Record<string, string>>;

export interface SenlyMcpServerHandle {
	readonly server: McpServer;
	readonly redactor: SecretRedactor;
	readonly policyGate: PolicyGate;
	readonly credentialProxy: CredentialProxy | null;
	readonly auditLog: AuditLog;
}

export const createSenlyMcpServer = (
	options: CreateSenlyMcpServerOptions = {},
): SenlyMcpServerHandle => {
	const runtimeEnvironment = options.environment ?? process.env;
	const workspaceDirectory = options.workspaceDirectory ?? process.cwd();
	const mode: McpExecutionMode =
		options.mode ??
		(runtimeEnvironment.SENLY_MCP_MODE === "dev" ||
		runtimeEnvironment.SENLY_MCP_MODE === "operate"
			? runtimeEnvironment.SENLY_MCP_MODE
			: "read-only");

	const redactor = new SecretRedactor({
		sensitiveValues: collectSensitiveEnvironmentValues(runtimeEnvironment),
	});

	const policyGate = new PolicyGate({
		mode,
		currencyCapsMinorUnits: options.currencyCapsMinorUnits,
	});

	const auditLog = new AuditLog({
		redactor,
		filePath: options.auditLogPath ?? runtimeEnvironment.SENLY_MCP_AUDIT_LOG,
	});

	const configuredBaseUrl =
		options.baseUrl ?? runtimeEnvironment.SENLY_BASE_URL;
	const configuredBearerToken =
		options.bearerToken ?? runtimeEnvironment.SENLY_MCP_AGENT_TOKEN;

	const credentialProxy =
		configuredBaseUrl !== undefined && configuredBaseUrl.trim() !== ""
			? new CredentialProxy({
					baseUrl: configuredBaseUrl,
					bearerToken: configuredBearerToken,
					redactor,
					fetchImplementation: options.fetchImplementation,
				})
			: null;

	let cachedOperationIndex: OperationIndex | null =
		options.openApiDocument !== undefined
			? new OperationIndex(options.openApiDocument)
			: null;

	const openApiPath = options.openApiPath ?? "/openapi.json";

	const resolveOperationIndex = async (): Promise<OperationIndex> => {
		if (cachedOperationIndex !== null) {
			return cachedOperationIndex;
		}
		if (credentialProxy === null) {
			throw new Error(
				"No Senly base URL is configured. Set SENLY_BASE_URL or pass --base-url to inspect live OpenAPI operations.",
			);
		}
		const response = await credentialProxy.execute({
			method: "GET",
			path: openApiPath,
		});
		if (!response.ok) {
			throw new Error(
				`Failed to load OpenAPI specification from ${openApiPath} (HTTP ${response.status}).`,
			);
		}
		cachedOperationIndex = new OperationIndex(response.body);
		return cachedOperationIndex;
	};

	const formatJsonToolResult = (payload: unknown, isError = false) => ({
		isError,
		content: [
			{
				type: "text" as const,
				text: JSON.stringify(redactor.redactValue(payload), null, 2),
			},
		],
	});

	const server = new McpServer({
		name: options.serverName ?? "@senly/mcp",
		version: options.serverVersion ?? "0.1.0",
	});

	// 1. Varlock-native environment audit (zero secret values ever returned)
	server.registerTool(
		"senly_env_check",
		{
			title: "Audit Senly environment configuration",
			description:
				"Validates Senly environment variables against the typed @env-spec schema and reports configured, missing, or invalid status without ever exposing @sensitive secret values.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			inputSchema: z.object({
				groups: z
					.array(PROVIDER_GROUP_ENUM)
					.optional()
					.describe(
						"Optional subset of provider groups to audit (defaults to all Senly groups).",
					),
				customSchema: z
					.string()
					.optional()
					.describe(
						"Optional Varlock .env.schema text to validate against instead of the built-in Senly schema.",
					),
			}),
		},
		async ({ groups, customSchema }) => {
			const specifications =
				customSchema !== undefined
					? parseVarlockEnvSchema(customSchema)
					: groups !== undefined && groups.length > 0
						? SENLY_ENV_SPECIFICATIONS.filter((spec) =>
								groups.includes(spec.group),
							)
						: SENLY_ENV_SPECIFICATIONS;

			const auditReport = auditEnvironment(runtimeEnvironment, specifications);
			return formatJsonToolResult(auditReport);
		},
	);

	// 2. Varlock `.env.schema` scaffolder
	server.registerTool(
		"senly_env_scaffold",
		{
			title: "Generate Varlock .env.schema",
			description:
				"Generates an AI-safe, Varlock-compatible .env.schema file with @required, @sensitive, and @type decorators for the selected Senly providers.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			inputSchema: z.object({
				groups: z
					.array(PROVIDER_GROUP_ENUM)
					.default(["core", "database", "redis", "mcp"])
					.describe("Provider groups to include in the generated .env.schema."),
			}),
		},
		async ({ groups }) => {
			const schemaText = renderVarlockEnvSchema(
				groups as readonly SenlyProviderGroup[],
			);
			return {
				content: [{ type: "text" as const, text: schemaText }],
			};
		},
	);

	// 3. Proactive workspace secret leak scanner
	server.registerTool(
		"senly_scan_leaks",
		{
			title: "Scan workspace for hardcoded secret leaks",
			description:
				"Scans files in the workspace for accidentally hardcoded SENLY_SECRET values, webhook secrets, provider API keys, inline DB passwords, or private keys. Returns redacted previews only.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			inputSchema: z.object({
				maxFiles: z
					.number()
					.int()
					.min(1)
					.max(5000)
					.optional()
					.describe("Maximum number of files to inspect (default 1000)."),
			}),
		},
		async ({ maxFiles }) => {
			const report = await scanDirectoryForSecretLeaks(workspaceDirectory, {
				maxFiles,
			});
			return formatJsonToolResult(report);
		},
	);

	// 4. Error code lookup backed directly by @senly/errors
	server.registerTool(
		"senly_lookup_error",
		{
			title: "Look up Senly error codes",
			description:
				"Searches Senly's canonical error code registry by exact code or keyword and returns the official error message.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			inputSchema: z.object({
				query: z
					.string()
					.min(1)
					.describe(
						"Exact error code (e.g. OPERATOR_APPROVAL_SECOND_ACTOR_REQUIRED) or search term.",
					),
				limit: z.number().int().min(1).max(50).default(10),
			}),
		},
		async ({ query, limit }) => {
			const normalizedQuery = query.trim().toLowerCase();
			const exactMatch = ERROR_CODE_CATALOG[query.trim().toUpperCase()];
			if (exactMatch !== undefined) {
				return formatJsonToolResult({
					matches: [
						{ code: query.trim().toUpperCase(), message: exactMatch },
					],
				});
			}
			const matches = Object.entries(ERROR_CODE_CATALOG)
				.filter(
					([code, message]) =>
						code.toLowerCase().includes(normalizedQuery) ||
						message.toLowerCase().includes(normalizedQuery),
				)
				.slice(0, limit)
				.map(([code, message]) => ({ code, message }));
			return formatJsonToolResult({ matches });
		},
	);

	// 5. Dynamic OpenAPI search (core + plugin routes)
	server.registerTool(
		"senly_search_api",
		{
			title: "Search Senly OpenAPI operations",
			description:
				"Searches all core and custom plugin endpoints exposed by the connected Senly instance without loading hundreds of raw tool schemas into context.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
			inputSchema: z.object({
				query: z
					.string()
					.default("")
					.describe(
						"Keyword, resource name, path fragment, or operationId to search.",
					),
				tag: z.string().optional().describe("Optional OpenAPI tag filter."),
				method: HTTP_METHOD_ENUM.optional().describe(
					"Optional HTTP method filter.",
				),
				limit: z.number().int().min(1).max(50).default(15),
			}),
		},
		async ({ query, tag, method, limit }) => {
			try {
				const operationIndex = await resolveOperationIndex();
				const results = operationIndex.search(query, { tag, method, limit });
				return formatJsonToolResult({
					totalIndexedOperations: operationIndex.totalCount,
					results,
				});
			} catch (error) {
				return formatJsonToolResult(
					{ error: error instanceof Error ? error.message : String(error) },
					true,
				);
			}
		},
	);

	// 6. Inspect a single OpenAPI operation
	server.registerTool(
		"senly_describe_api",
		{
			title: "Describe a Senly API operation",
			description:
				"Returns the full parameter list, request body schema, and response schemas for a single OpenAPI operationId.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
			inputSchema: z.object({
				operationId: z
					.string()
					.min(1)
					.describe("The operationId returned by senly_search_api."),
			}),
		},
		async ({ operationId }) => {
			try {
				const operationIndex = await resolveOperationIndex();
				const operation = operationIndex.getById(operationId);
				if (operation === undefined) {
					return formatJsonToolResult(
						{ error: `Unknown operationId '${operationId}'.` },
						true,
					);
				}
				return formatJsonToolResult(operation);
			} catch (error) {
				return formatJsonToolResult(
					{ error: error instanceof Error ? error.message : String(error) },
					true,
				);
			}
		},
	);

	// 7. Policy-gated, credential-proxied API executor with dry-run & per-currency caps
	server.registerTool(
		"senly_call_api",
		{
			title: "Execute a Senly API request through the credential proxy",
			description:
				"Calls a Senly API endpoint through the zero-secret CredentialProxy and PolicyGate. Enforces read-only mode, per-currency spend caps, dry-run previews, automatic idempotency keys, and full response redaction.",
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: true,
			},
			inputSchema: z.object({
				method: HTTP_METHOD_ENUM.describe("HTTP method to execute."),
				path: z
					.string()
					.min(1)
					.describe("Relative API path on the configured Senly base URL."),
				query: z
					.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
					.optional()
					.describe("Optional query parameters."),
				body: z
					.unknown()
					.optional()
					.describe("Optional JSON request body for mutating calls."),
				dryRun: z
					.boolean()
					.default(false)
					.describe(
						"When true, evaluates policy and returns a preview without sending a mutating request.",
					),
				monetaryImpact: z
					.object({
						amountMinorUnits: z
							.number()
							.int()
							.nonnegative()
							.describe("Integer amount in minor units."),
						currency: z
							.string()
							.length(3)
							.describe("ISO-4217 currency code (e.g. USD, KES, EUR)."),
					})
					.optional()
					.describe(
						"Declare monetary impact for money-moving requests so per-currency spend caps are enforced.",
					),
				idempotencyKey: z
					.string()
					.optional()
					.describe("Optional explicit Idempotency-Key override."),
			}),
		},
		async ({
			method,
			path,
			query,
			body,
			dryRun,
			monetaryImpact,
			idempotencyKey,
		}) => {
			if (credentialProxy === null) {
				return formatJsonToolResult(
					{
						error:
							"No Senly base URL is configured. Set SENLY_BASE_URL or pass --base-url.",
					},
					true,
				);
			}

			const policyDecision = policyGate.evaluate({
				httpMethod: method,
				path,
				dryRun,
				monetaryImpact: monetaryImpact as MonetaryAmount | undefined,
			});

			let humanApprovalStatus: "not_needed" | "approved" | "declined" | "unsupported" =
				"not_needed";
			let operatorNote: string | undefined;

			if (!policyDecision.allowedToExecute) {
				if (policyDecision.status === "approval_required" && !dryRun) {
					const approval = await requestHumanApproval(server, {
						actionSummary: `${method} ${path}`,
						httpMethod: method,
						path,
						reason: policyDecision.reason,
						monetaryImpact: monetaryImpact as MonetaryAmount | undefined,
					});
					humanApprovalStatus = approval.status;
					operatorNote = approval.operatorNote;

					if (approval.status !== "approved") {
						auditLog.record({
							toolName: "senly_call_api",
							mode: policyGate.getMode(),
							policyStatus: policyDecision.status,
							outcome:
								approval.status === "declined"
									? "declined_by_human"
									: "blocked",
							httpMethod: method,
							path,
							monetaryImpact: monetaryImpact as MonetaryAmount | undefined,
							operatorNote,
							summary: policyDecision.reason,
						});
						return formatJsonToolResult(
							{
								policyDecision,
								humanApproval: approval,
								preview: {
									origin: credentialProxy.getOriginSummary(),
									method,
									path,
									query: query ?? null,
									body: body ?? null,
								},
							},
							true,
						);
					}
				} else {
					auditLog.record({
						toolName: "senly_call_api",
						mode: policyGate.getMode(),
						policyStatus: policyDecision.status,
						outcome:
							policyDecision.status === "dry_run_only" ? "dry_run" : "blocked",
						httpMethod: method,
						path,
						monetaryImpact: monetaryImpact as MonetaryAmount | undefined,
						summary: policyDecision.reason,
					});
					return formatJsonToolResult(
						{
							policyDecision,
							preview: {
								origin: credentialProxy.getOriginSummary(),
								method,
								path,
								query: query ?? null,
								body: body ?? null,
							},
						},
						policyDecision.status !== "dry_run_only",
					);
				}
			}

			try {
				const response = await credentialProxy.execute({
					method,
					path,
					query,
					body,
					idempotencyKey,
				});
				auditLog.record({
					toolName: "senly_call_api",
					mode: policyGate.getMode(),
					policyStatus: policyDecision.status,
					outcome:
						humanApprovalStatus === "approved"
							? "approved_by_human"
							: response.ok
								? "succeeded"
								: "failed",
					httpMethod: method,
					path,
					monetaryImpact: monetaryImpact as MonetaryAmount | undefined,
					operatorNote,
					summary: `${method} ${path} -> HTTP ${response.status}`,
				});
				return formatJsonToolResult(
					{
						policyDecision,
						...(humanApprovalStatus === "approved"
							? {
									humanApproval: {
										status: "approved",
										operatorNote,
									},
								}
							: {}),
						response,
					},
					!response.ok,
				);
			} catch (error) {
				const errorMessage =
					error instanceof Error ? error.message : String(error);
				auditLog.record({
					toolName: "senly_call_api",
					mode: policyGate.getMode(),
					policyStatus: policyDecision.status,
					outcome: "failed",
					httpMethod: method,
					path,
					monetaryImpact: monetaryImpact as MonetaryAmount | undefined,
					summary: errorMessage,
				});
				return formatJsonToolResult({ error: errorMessage }, true);
			}
		},
	);

	// MCP Resources (read-only contextual endpoints per official MCP specification)
	registerOperationalTools(server, {
		credentialProxy,
		policyGate,
		redactor,
		sqlExecutor: options.sqlExecutor,
		formatJsonToolResult,
	});

	registerAdvancedTools(server, {
		auditLog,
		credentialProxy,
		policyGate,
		schemaDiffProvider: options.schemaDiffProvider,
		formatJsonToolResult,
	});

	server.registerResource(
		"senly-env-schema",
		"senly://env/schema",
		{
			title: "Senly Varlock .env.schema",
			description:
				"AI-safe @env-spec configuration schema for Senly with @sensitive and @required decorators.",
			mimeType: "text/plain",
		},
		async (uri) => ({
			contents: [
				{
					uri: uri.href,
					mimeType: "text/plain",
					text: renderVarlockEnvSchema([
						"core",
						"database",
						"redis",
						"mcp",
						"mpesa",
						"stripe",
						"email",
					]),
				},
			],
		}),
	);

	server.registerResource(
		"senly-error-code",
		new ResourceTemplate("senly://errors/{code}", {
			list: async () => ({
				resources: Object.keys(ERROR_CODE_CATALOG).map((code) => ({
					uri: `senly://errors/${code}`,
					name: code,
					description: ERROR_CODE_CATALOG[code],
					mimeType: "application/json",
				})),
			}),
		}),
		{
			title: "Senly Error Code",
			description: "Canonical Senly error code definition and guidance.",
			mimeType: "application/json",
		},
		async (uri, variables) => {
			const requestedCode = String(variables.code ?? "").toUpperCase();
			const message = ERROR_CODE_CATALOG[requestedCode];
			return {
				contents: [
					{
						uri: uri.href,
						mimeType: "application/json",
						text: JSON.stringify(
							message === undefined
								? { code: requestedCode, found: false }
								: { code: requestedCode, found: true, message },
							null,
							2,
						),
					},
				],
			};
		},
	);

	server.registerResource(
		"senly-openapi-summary",
		"senly://openapi/summary",
		{
			title: "Senly OpenAPI Tag Summary",
			description:
				"Compact grouped index of all live core and plugin OpenAPI operations.",
			mimeType: "application/json",
		},
		async (uri) => {
			const operationIndex = await resolveOperationIndex();
			return {
				contents: [
					{
						uri: uri.href,
						mimeType: "application/json",
						text: JSON.stringify(
							{
								totalOperations: operationIndex.totalCount,
								tags: operationIndex.listTags(),
							},
							null,
							2,
						),
					},
				],
			};
		},
	);

	const docsIndex = new DocsIndex(
		resolveDocsDirectory(workspaceDirectory, options.docsDirectory),
	);

	// 14. Search Senly documentation
	server.registerTool(
		"senly_search_docs",
		{
			title: "Search Senly documentation",
			description:
				"Searches the latest Senly documentation pages (billing, subscriptions, checkout, webhooks, CLI, Studio, MCP, schema, and frameworks) and returns ranked snippets and slugs.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			inputSchema: z.object({
				query: z.string().min(1).describe("Search keywords or topic."),
				limit: z
					.number()
					.int()
					.min(1)
					.max(25)
					.default(8)
					.describe("Maximum number of results to return."),
			}),
		},
		async ({ query, limit }) => {
			const matches = docsIndex.search(query, limit);
			return formatJsonToolResult({
				query,
				totalIndexedDocuments: docsIndex.totalCount,
				matchCount: matches.length,
				matches,
			});
		},
	);

	// 15. Read a specific Senly documentation page
	server.registerTool(
		"senly_read_doc",
		{
			title: "Read Senly documentation page",
			description:
				"Reads the full Markdown content of a specific Senly documentation page by slug (for example 'subscriptions', 'mcp/zero-secret-env', or 'webhooks').",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			inputSchema: z.object({
				slug: z
					.string()
					.min(1)
					.describe("Documentation page slug returned by senly_search_docs."),
				maxCharacters: z
					.number()
					.int()
					.min(500)
					.max(40_000)
					.default(12_000)
					.describe("Maximum character length to return."),
			}),
		},
		async ({ slug, maxCharacters }) => {
			const doc = docsIndex.readDocument(slug, maxCharacters);
			if (doc === null) {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `Documentation page '${slug}' not found. Call senly_search_docs to list matching slugs.`,
						},
					],
				};
			}
			return formatJsonToolResult(doc);
		},
	);

	server.registerResource(
		"senly-doc-page",
		new ResourceTemplate("senly://docs/{slug}", {
			list: async () => ({
				resources: docsIndex.listDocuments().map((doc) => ({
					uri: `senly://docs/${doc.slug}`,
					name: doc.title,
					description: doc.url,
					mimeType: "text/markdown",
				})),
			}),
		}),
		{
			title: "Senly Documentation Page",
			description: "Latest Senly documentation page served by slug.",
			mimeType: "text/markdown",
		},
		async (uri, variables) => {
			const slug = String(variables.slug ?? "");
			const doc = docsIndex.readDocument(slug);
			return {
				contents: [
					{
						uri: uri.href,
						mimeType: "text/markdown",
						text:
							doc !== null
								? `# ${doc.title}\n\n${doc.content}`
								: `Documentation page '${slug}' not found.`,
					},
				],
			};
		},
	);

	// MCP Prompts
	server.registerPrompt(
		"audit-env-safety",
		{
			title: "Audit Environment & Secret Safety",
			description:
				"Checks the project's Varlock .env.schema compliance and scans the workspace for accidentally hardcoded secrets.",
		},
		async () => ({
			messages: [
				{
					role: "user",
					content: {
						type: "text",
						text: "Run senly_env_check and senly_scan_leaks. Report any missing required variables, invalid formats, or hardcoded secrets, and suggest a Varlock .env.schema update using senly_env_scaffold without ever printing raw secret values.",
					},
				},
			],
		}),
	);

	server.registerPrompt(
		"diagnose-billing-error",
		{
			title: "Diagnose a Senly Billing Error",
			description:
				"Looks up a Senly error code and locates the relevant OpenAPI endpoints to inspect safely in read-only mode.",
			argsSchema: {
				errorCode: z.string().describe("Senly error code or symptom."),
			},
		},
		async ({ errorCode }) => ({
			messages: [
				{
					role: "user",
					content: {
						type: "text",
						text: `Investigate the Senly billing error "${errorCode}". First call senly_lookup_error to get the canonical meaning, then use senly_search_api to find read-only inspection endpoints to diagnose the root cause safely.`,
					},
				},
			],
		}),
	);

	return {
		server,
		redactor,
		policyGate,
		credentialProxy,
		auditLog,
	};
};
