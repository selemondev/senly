import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
	auditLedgerEntries,
	type LedgerEntryRecord,
} from "../billing/ledger-auditor";
import type { CredentialProxy } from "../security/credential-proxy";
import type { PolicyGate } from "../security/policy-gate";
import type { SecretRedactor } from "../security/secret-redactor";
import {
	ReadOnlySqlGuard,
	type SqlQueryExecutor,
} from "../security/sql-guard";

export interface OperationalToolsContext {
	readonly credentialProxy: CredentialProxy | null;
	readonly policyGate: PolicyGate;
	readonly redactor: SecretRedactor;
	readonly sqlExecutor?: SqlQueryExecutor;
	readonly formatJsonToolResult: (payload: unknown) => {
		content: Array<{ type: "text"; text: string }>;
	};
}

interface DiagnosticAnomaly {
	readonly severity: "info" | "warning" | "error";
	readonly resource: string;
	readonly message: string;
}

const extractCollectionItems = (
	responseBody: unknown,
): ReadonlyArray<Record<string, unknown>> => {
	if (Array.isArray(responseBody)) {
		return responseBody.filter(
			(item): item is Record<string, unknown> =>
				typeof item === "object" && item !== null,
		);
	}
	if (typeof responseBody === "object" && responseBody !== null) {
		const record = responseBody as Record<string, unknown>;
		for (const collectionKey of ["data", "items", "entries", "rows", "results"]) {
			const candidate = record[collectionKey];
			if (Array.isArray(candidate)) {
				return candidate.filter(
					(item): item is Record<string, unknown> =>
						typeof item === "object" && item !== null,
				);
			}
		}
	}
	return [];
};

const normalizeLedgerEntries = (
	rawItems: ReadonlyArray<Record<string, unknown>>,
): readonly LedgerEntryRecord[] =>
	rawItems.map((item) => {
		const rawAmount =
			item.amountMinorUnits ?? item.amount_minor_units ?? item.amount ?? 0;
		const rawDirection = String(item.direction ?? "").toLowerCase();
		return {
			id: typeof item.id === "string" ? item.id : undefined,
			journalEntryId:
				typeof item.journalEntryId === "string"
					? item.journalEntryId
					: typeof item.journal_entry_id === "string"
						? item.journal_entry_id
						: undefined,
			transactionId:
				typeof item.transactionId === "string"
					? item.transactionId
					: typeof item.transaction_id === "string"
						? item.transaction_id
						: undefined,
			accountId:
				typeof item.accountId === "string"
					? item.accountId
					: typeof item.account_id === "string"
						? item.account_id
						: undefined,
			direction: rawDirection === "credit" ? "credit" : "debit",
			amountMinorUnits: Number(rawAmount),
			currency: typeof item.currency === "string" ? item.currency : "",
		};
	});

const LEDGER_ENTRY_INPUT_SCHEMA = z.object({
	id: z.string().optional(),
	journalEntryId: z.string().optional(),
	transactionId: z.string().optional(),
	accountId: z.string().optional(),
	direction: z.enum(["debit", "credit"]),
	amountMinorUnits: z.number().int().nonnegative(),
	currency: z.string().length(3),
});

export const registerOperationalTools = (
	server: McpServer,
	context: OperationalToolsContext,
): void => {
	const { credentialProxy, policyGate, redactor, sqlExecutor, formatJsonToolResult } =
		context;
	const sqlGuard = new ReadOnlySqlGuard({ redactor });

	const createMissingProxyResult = (toolName: string) => ({
		isError: true as const,
		content: [
			{
				type: "text" as const,
				text: `${toolName} requires a configured Senly API base URL (SENLY_BASE_URL or --base-url).`,
			},
		],
	});

	// 8. Correlated billing diagnostics
	server.registerTool(
		"senly_diagnose",
		{
			title: "Diagnose Senly billing entity",
			description:
				"Correlates customer, subscription, invoice, payment, and webhook delivery records into one redacted diagnostic report with detected anomalies.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
			inputSchema: z.object({
				customerId: z.string().optional().describe("Customer identifier (e.g. cus_...)."),
				subscriptionId: z
					.string()
					.optional()
					.describe("Subscription identifier (e.g. sub_...)."),
				invoiceId: z.string().optional().describe("Invoice identifier (e.g. inv_...)."),
			}),
		},
		async ({ customerId, subscriptionId, invoiceId }) => {
			if (
				customerId === undefined &&
				subscriptionId === undefined &&
				invoiceId === undefined
			) {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: "Provide at least one of customerId, subscriptionId, or invoiceId.",
						},
					],
				};
			}

			if (credentialProxy === null) {
				return createMissingProxyResult("senly_diagnose");
			}

			const snapshot: Record<string, unknown> = {};
			const anomalies: DiagnosticAnomaly[] = [];

			const safeFetch = async (
				label: string,
				path: string,
				query?: Readonly<Record<string, string>>,
			): Promise<unknown> => {
				try {
					const response = await credentialProxy.execute({
						method: "GET",
						path,
						query,
					});
					snapshot[label] = {
						status: response.status,
						ok: response.ok,
						body: response.body,
					};
					return response.body;
				} catch (error) {
					const message =
						error instanceof Error ? error.message : String(error);
					snapshot[label] = {
						ok: false,
						error: redactor.redactText(message),
					};
					return null;
				}
			};

			if (customerId !== undefined) {
				await safeFetch("customer", `/customers/${encodeURIComponent(customerId)}`);
				const subscriptionsBody = await safeFetch("subscriptions", "/subscriptions", {
					customerId,
				});
				const invoicesBody = await safeFetch("invoices", "/invoices", {
					customerId,
				});
				const paymentsBody = await safeFetch("payments", "/payments", {
					customerId,
				});

				for (const sub of extractCollectionItems(subscriptionsBody)) {
					const status = String(sub.status ?? "");
					if (status === "past_due" || status === "unpaid") {
						anomalies.push({
							severity: "warning",
							resource: `subscription:${String(sub.id ?? "unknown")}`,
							message: `Subscription is in '${status}' state.`,
						});
					}
				}

				for (const inv of extractCollectionItems(invoicesBody)) {
					const status = String(inv.status ?? "");
					if (status === "open" || status === "uncollectible") {
						anomalies.push({
							severity: status === "uncollectible" ? "error" : "warning",
							resource: `invoice:${String(inv.id ?? "unknown")}`,
							message: `Invoice is '${status}'.`,
						});
					}
				}

				for (const payment of extractCollectionItems(paymentsBody)) {
					const status = String(payment.status ?? "");
					if (status === "failed") {
						anomalies.push({
							severity: "error",
							resource: `payment:${String(payment.id ?? "unknown")}`,
							message: "Payment attempt failed.",
						});
					}
				}
			}

			if (subscriptionId !== undefined) {
				await safeFetch(
					"subscription",
					`/subscriptions/${encodeURIComponent(subscriptionId)}`,
				);
			}

			if (invoiceId !== undefined) {
				await safeFetch("invoice", `/invoices/${encodeURIComponent(invoiceId)}`);
			}

			return formatJsonToolResult({
				target: { customerId, subscriptionId, invoiceId },
				anomalyCount: anomalies.length,
				anomalies,
				snapshot,
			});
		},
	);

	// 9. Double-entry ledger auditor (strictly per currency in integer minor units)
	server.registerTool(
		"senly_ledger_audit",
		{
			title: "Audit double-entry ledger balance",
			description:
				"Verifies double-entry debit/credit balance per ISO-4217 currency in integer minor units with zero currency conversion. Audits either inline entries or live entries from /ledger/entries.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
			inputSchema: z.object({
				entries: z
					.array(LEDGER_ENTRY_INPUT_SCHEMA)
					.optional()
					.describe(
						"Optional inline ledger entries to verify offline. When omitted, fetches live entries from /ledger/entries.",
					),
				currency: z
					.string()
					.length(3)
					.optional()
					.describe("Optional ISO-4217 currency filter when fetching live entries."),
				accountId: z
					.string()
					.optional()
					.describe("Optional ledger account ID filter when fetching live entries."),
				limit: z
					.number()
					.int()
					.min(1)
					.max(1000)
					.default(200)
					.describe("Maximum number of live entries to fetch (1-1000)."),
			}),
		},
		async ({ entries, currency, accountId, limit }) => {
			if (entries !== undefined) {
				const report = auditLedgerEntries(entries);
				return formatJsonToolResult({ source: "inline", report });
			}

			if (credentialProxy === null) {
				return createMissingProxyResult("senly_ledger_audit");
			}

			const query: Record<string, string | number> = { limit };
			if (currency !== undefined) {
				query.currency = currency.toUpperCase();
			}
			if (accountId !== undefined) {
				query.accountId = accountId;
			}

			const response = await credentialProxy.execute({
				method: "GET",
				path: "/ledger/entries",
				query,
			});

			const normalizedEntries = normalizeLedgerEntries(
				extractCollectionItems(response.body),
			);
			const report = auditLedgerEntries(normalizedEntries);
			return formatJsonToolResult({
				source: "live_api",
				httpStatus: response.status,
				report,
			});
		},
	);

	// 10. Test clock inspection & controlled advancement
	server.registerTool(
		"senly_test_clock",
		{
			title: "Inspect or advance Senly test clocks",
			description:
				"Lists, inspects, creates, or advances Senly test clocks. Read actions work in read-only mode; mutations require dev or operate mode and support dryRun.",
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: true,
			},
			inputSchema: z.object({
				action: z.enum(["list", "get", "create", "advance"]),
				clockId: z.string().optional().describe("Test clock ID (required for get and advance)."),
				frozenTimeIso: z
					.string()
					.optional()
					.describe("ISO-8601 target timestamp for create or advance."),
				name: z.string().optional().describe("Optional name for create."),
				dryRun: z
					.boolean()
					.default(false)
					.describe("Preview mutating actions without executing them."),
			}),
		},
		async ({ action, clockId, frozenTimeIso, name, dryRun }) => {
			if (credentialProxy === null) {
				return createMissingProxyResult("senly_test_clock");
			}

			if (action === "list") {
				const response = await credentialProxy.execute({
					method: "GET",
					path: "/test-clocks",
				});
				return formatJsonToolResult(response);
			}

			if (action === "get") {
				if (clockId === undefined) {
					return {
						isError: true,
						content: [{ type: "text", text: "clockId is required for action 'get'." }],
					};
				}
				const response = await credentialProxy.execute({
					method: "GET",
					path: `/test-clocks/${encodeURIComponent(clockId)}`,
				});
				return formatJsonToolResult(response);
			}

			const targetPath =
				action === "create"
					? "/test-clocks"
					: `/test-clocks/${encodeURIComponent(clockId ?? "")}/advance`;

			if (action === "advance" && (clockId === undefined || frozenTimeIso === undefined)) {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: "Both clockId and frozenTimeIso are required for action 'advance'.",
						},
					],
				};
			}

			const decision = policyGate.evaluate({
				httpMethod: "POST",
				path: targetPath,
				dryRun,
			});

			if (decision.status !== "allowed") {
				return formatJsonToolResult({
					policyDecision: decision,
					plannedRequest: {
						method: "POST",
						path: targetPath,
						body: { frozenTime: frozenTimeIso, name },
					},
				});
			}

			const response = await credentialProxy.execute({
				method: "POST",
				path: targetPath,
				body:
					action === "create"
						? { frozenTime: frozenTimeIso, name }
						: { frozenTime: frozenTimeIso },
			});
			return formatJsonToolResult({ policyDecision: decision, response });
		},
	);

	// 11. Webhook inspection & replay
	server.registerTool(
		"senly_webhooks",
		{
			title: "Inspect or replay Senly webhooks",
			description:
				"Lists webhook endpoints, inspects delivery attempts with redacted secrets, or replays a failed delivery (gated by PolicyGate and dryRun).",
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: true,
			},
			inputSchema: z.object({
				action: z.enum(["list_endpoints", "list_deliveries", "replay_delivery"]),
				endpointId: z.string().optional().describe("Optional webhook endpoint ID filter."),
				deliveryId: z
					.string()
					.optional()
					.describe("Delivery ID (required for replay_delivery)."),
				status: z
					.enum(["pending", "succeeded", "failed"])
					.optional()
					.describe("Optional delivery status filter."),
				dryRun: z
					.boolean()
					.default(false)
					.describe("Preview replay without dispatching it."),
			}),
		},
		async ({ action, endpointId, deliveryId, status, dryRun }) => {
			if (credentialProxy === null) {
				return createMissingProxyResult("senly_webhooks");
			}

			if (action === "list_endpoints") {
				const response = await credentialProxy.execute({
					method: "GET",
					path: "/webhook-endpoints",
				});
				return formatJsonToolResult(response);
			}

			if (action === "list_deliveries") {
				const query: Record<string, string> = {};
				if (endpointId !== undefined) {
					query.endpointId = endpointId;
				}
				if (status !== undefined) {
					query.status = status;
				}
				const response = await credentialProxy.execute({
					method: "GET",
					path: "/webhook-deliveries",
					query,
				});
				return formatJsonToolResult(response);
			}

			if (deliveryId === undefined) {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: "deliveryId is required for action 'replay_delivery'.",
						},
					],
				};
			}

			const replayPath = `/webhook-deliveries/${encodeURIComponent(deliveryId)}/replay`;
			const decision = policyGate.evaluate({
				httpMethod: "POST",
				path: replayPath,
				dryRun,
			});

			if (decision.status !== "allowed") {
				return formatJsonToolResult({
					policyDecision: decision,
					plannedRequest: { method: "POST", path: replayPath },
				});
			}

			const response = await credentialProxy.execute({
				method: "POST",
				path: replayPath,
			});
			return formatJsonToolResult({ policyDecision: decision, response });
		},
	);

	// 12. Background job queue inspection & failed job retry
	server.registerTool(
		"senly_jobs",
		{
			title: "Inspect or retry Senly background jobs",
			description:
				"Inspects background queue depths and failed jobs, or retries a specific failed job (gated by PolicyGate and dryRun).",
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: true,
			},
			inputSchema: z.object({
				action: z.enum(["list_queues", "list_failed", "retry_job"]),
				queueName: z.string().optional().describe("Optional queue name filter."),
				jobId: z.string().optional().describe("Job ID (required for retry_job)."),
				dryRun: z
					.boolean()
					.default(false)
					.describe("Preview retry without enqueueing it."),
			}),
		},
		async ({ action, queueName, jobId, dryRun }) => {
			if (credentialProxy === null) {
				return createMissingProxyResult("senly_jobs");
			}

			if (action === "list_queues") {
				const response = await credentialProxy.execute({
					method: "GET",
					path: "/jobs/queues",
				});
				return formatJsonToolResult(response);
			}

			if (action === "list_failed") {
				const query: Record<string, string> = {};
				if (queueName !== undefined) {
					query.queue = queueName;
				}
				const response = await credentialProxy.execute({
					method: "GET",
					path: "/jobs/failed",
					query,
				});
				return formatJsonToolResult(response);
			}

			if (jobId === undefined) {
				return {
					isError: true,
					content: [
						{ type: "text", text: "jobId is required for action 'retry_job'." },
					],
				};
			}

			const retryPath = `/jobs/${encodeURIComponent(jobId)}/retry`;
			const decision = policyGate.evaluate({
				httpMethod: "POST",
				path: retryPath,
				dryRun,
			});

			if (decision.status !== "allowed") {
				return formatJsonToolResult({
					policyDecision: decision,
					plannedRequest: {
						method: "POST",
						path: retryPath,
						body: queueName !== undefined ? { queue: queueName } : undefined,
					},
				});
			}

			const response = await credentialProxy.execute({
				method: "POST",
				path: retryPath,
				body: queueName !== undefined ? { queue: queueName } : undefined,
			});
			return formatJsonToolResult({ policyDecision: decision, response });
		},
	);

	// 13. Read-only, secret-redacted SQL inspection
	server.registerTool(
		"senly_query_sql",
		{
			title: "Execute read-only redacted SQL query",
			description:
				"Executes a strictly validated read-only SQL query (SELECT, WITH, EXPLAIN, SHOW) through a host-supplied read-only executor and redacts all sensitive columns and secret values before returning rows.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			inputSchema: z.object({
				sql: z
					.string()
					.min(1)
					.describe("Single read-only SQL statement (SELECT, WITH, EXPLAIN, or SHOW)."),
				maxRows: z
					.number()
					.int()
					.min(1)
					.max(500)
					.default(100)
					.describe("Maximum number of rows to return (1-500)."),
			}),
		},
		async ({ sql, maxRows }) => {
			const validation = sqlGuard.validate(sql);
			if (!validation.allowed) {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `SQL query rejected by ReadOnlySqlGuard: ${validation.reason}`,
						},
					],
				};
			}

			if (sqlExecutor === undefined) {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: "No read-only sqlExecutor is configured on this @senly/mcp server. Supply sqlExecutor in createSenlyMcpServer() backed by a read-only database role; never inspect DATABASE_URL directly.",
						},
					],
				};
			}

			try {
				const queryResult = await sqlGuard.execute(sqlExecutor, sql, maxRows);
				return formatJsonToolResult(queryResult);
			} catch (error) {
				const message =
					error instanceof Error ? error.message : String(error);
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `SQL query execution failed: ${redactor.redactText(message)}`,
						},
					],
				};
			}
		},
	);
};
