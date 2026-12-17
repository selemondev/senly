import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
	auditLedgerEntries,
	type LedgerEntryInput,
} from "../billing/ledger-auditor";
import type { CredentialProxyResponse } from "../security/credential-proxy";
import { ReadOnlySqlGuard } from "../security/sql-guard";
import type { GuardedRequester } from "./guarded-request";
import type { SenlyMcpRuntime } from "./runtime";
import {
	createTextErrorResult,
	type JsonToolResultFormatter,
	type ToolTextResult,
} from "./tool-results";

export interface OperationalToolsContext {
	readonly runtime: SenlyMcpRuntime;
	readonly guardedRequest: GuardedRequester;
	readonly formatJsonToolResult: JsonToolResultFormatter;
}

interface DiagnosticAnomaly {
	readonly severity: "info" | "warning" | "error";
	readonly resource: string;
	readonly message: string;
}

/** Senly ledger accounts, as `GET /ledger/entries?account=` accepts them. */
const LEDGER_ACCOUNTS = [
	"PROVIDER_CLEARING",
	"CUSTOMER_RECEIVABLE",
	"REVENUE",
	"DEFERRED_REVENUE",
	"REFUNDS_PAYABLE",
	"CREDITS_LIABILITY",
	"VAT_PAYABLE",
	"CUSTOMER_BALANCE",
	"PROVIDER_PAYOUT_FLOAT",
	"PAYOUTS_PAYABLE",
	"PROVIDER_FEES",
	"ROUNDING_DIFFERENCES",
] as const;

/** The largest page `GET /ledger/entries` serves. */
export const LEDGER_PAGE_LIMIT = 100;

const WEBHOOK_DELIVERY_STATUSES = [
	"PENDING",
	"PROCESSING",
	"SUCCEEDED",
	"FAILED",
	"RETRYING",
] as const;

const STATUS_ITEM_SCHEMA = z.object({
	id: z.string().optional(),
	status: z.string().optional(),
});

type StatusItem = z.infer<typeof STATUS_ITEM_SCHEMA>;

const STATUS_LIST_SCHEMA = z.union([
	z.array(STATUS_ITEM_SCHEMA),
	z.object({ data: z.array(STATUS_ITEM_SCHEMA) }),
]);

const LEDGER_API_ITEM_SCHEMA = z.object({
	id: z.string().optional(),
	entry_group_id: z.string().optional(),
	account: z.string().optional(),
	direction: z.string().optional(),
	amount: z.number().optional(),
	currency: z.string().optional(),
});

export type LedgerApiItem = z.infer<typeof LEDGER_API_ITEM_SCHEMA>;

const LEDGER_LIST_RESPONSE_SCHEMA = z.object({
	data: z.array(LEDGER_API_ITEM_SCHEMA),
	has_more: z.boolean().optional(),
});

const parseStatusList = (
	body: z.infer<typeof STATUS_LIST_SCHEMA> | null,
): readonly StatusItem[] => {
	if (body === null) {
		return [];
	}
	return Array.isArray(body) ? body : body.data;
};

/** Turns one `GET /ledger/entries` item into an auditor input without hiding bad data. */
export const toLedgerEntryInput = (item: LedgerApiItem): LedgerEntryInput => ({
	id: item.id,
	journalEntryId: item.entry_group_id,
	accountId: item.account,
	direction:
		item.direction === undefined ? "undefined" : item.direction.toLowerCase(),
	amountMinorUnits: item.amount ?? Number.NaN,
	currency: item.currency ?? "",
});

/**
 * Accepts an ISO-8601 time or unix seconds and returns unix seconds, as the
 * Senly test clock API expects.
 */
export const toUnixSeconds = (value: string): number | null => {
	const trimmed = value.trim();
	if (/^\d{1,12}$/.test(trimmed)) {
		return Number(trimmed);
	}
	const milliseconds = Date.parse(trimmed);
	return Number.isNaN(milliseconds) ? null : Math.floor(milliseconds / 1000);
};

interface DiagnosticSnapshotEntry {
	readonly status?: number;
	readonly ok: boolean;
	readonly body?: unknown;
	readonly error?: string;
}

export const registerOperationalTools = (
	server: McpServer,
	context: OperationalToolsContext,
): void => {
	const { runtime, guardedRequest, formatJsonToolResult } = context;
	const { credentialProxy, redactor, sqlExecutor } = runtime;
	const sqlGuard = new ReadOnlySqlGuard({ redactor });
	const textError = createTextErrorResult(redactor);

	const missingProxy = (toolName: string): ToolTextResult =>
		textError(
			`${toolName} requires a configured Senly API base URL (SENLY_URL or --base-url).`,
		);

	const read = (
		toolName: string,
		path: string,
		query?: Readonly<Record<string, string | number | boolean>>,
	): Promise<ToolTextResult> =>
		guardedRequest({ toolName, method: "GET", path, query, dryRun: false });

	// 8. Correlated billing diagnostics
	server.registerTool(
		"senly_diagnose",
		{
			title: "Diagnose Senly billing entity",
			description:
				"Correlates a customer's subscriptions, invoices, and payment intents, or one subscription or invoice, into one redacted diagnostic report with detected anomalies.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
			inputSchema: z.object({
				customerId: z
					.string()
					.optional()
					.describe("Customer identifier (e.g. cus_...)."),
				subscriptionId: z
					.string()
					.optional()
					.describe("Subscription identifier (e.g. sub_...)."),
				invoiceId: z
					.string()
					.optional()
					.describe("Invoice identifier (e.g. in_...)."),
			}),
		},
		async ({ customerId, subscriptionId, invoiceId }) => {
			if (
				customerId === undefined &&
				subscriptionId === undefined &&
				invoiceId === undefined
			) {
				return textError(
					"Provide at least one of customerId, subscriptionId, or invoiceId.",
				);
			}
			if (credentialProxy === null) {
				return missingProxy("senly_diagnose");
			}

			const snapshot = new Map<string, DiagnosticSnapshotEntry>();
			const anomalies: DiagnosticAnomaly[] = [];

			const fetchInto = async <T>(
				label: string,
				path: string,
				schema: z.ZodType<T>,
				query?: Readonly<Record<string, string | number>>,
			): Promise<T | null> => {
				try {
					const response = await credentialProxy.execute({
						method: "GET",
						path,
						query,
					});
					snapshot.set(label, {
						status: response.status,
						ok: response.ok,
						body: response.body,
					});
					if (!response.ok) {
						anomalies.push({
							severity: "error",
							resource: label,
							message: `GET ${path} answered HTTP ${response.status}.`,
						});
						return null;
					}
					const parsed = schema.safeParse(response.body);
					return parsed.success ? parsed.data : null;
				} catch (error) {
					snapshot.set(label, {
						ok: false,
						error: error instanceof Error ? error.message : String(error),
					});
					anomalies.push({
						severity: "error",
						resource: label,
						message: error instanceof Error ? error.message : String(error),
					});
					return null;
				}
			};

			const flagSubscription = (subscription: StatusItem): void => {
				const status = (subscription.status ?? "").toUpperCase();
				if (
					status === "PAST_DUE" ||
					status === "UNPAID" ||
					status === "INCOMPLETE_EXPIRED"
				) {
					anomalies.push({
						severity: "warning",
						resource: `subscription:${subscription.id ?? "unknown"}`,
						message: `Subscription is ${status}.`,
					});
				}
			};

			const flagInvoice = (invoice: StatusItem): void => {
				const status = (invoice.status ?? "").toUpperCase();
				if (status === "OPEN" || status === "UNCOLLECTIBLE") {
					anomalies.push({
						severity: status === "UNCOLLECTIBLE" ? "error" : "warning",
						resource: `invoice:${invoice.id ?? "unknown"}`,
						message: `Invoice is ${status}.`,
					});
				}
			};

			if (customerId !== undefined) {
				const filter = { customer_id: customerId, limit: 100 };
				await fetchInto(
					"customer",
					`/customers/${encodeURIComponent(customerId)}`,
					STATUS_ITEM_SCHEMA,
				);
				for (const subscription of parseStatusList(
					await fetchInto(
						"subscriptions",
						"/subscriptions",
						STATUS_LIST_SCHEMA,
						filter,
					),
				)) {
					flagSubscription(subscription);
				}
				for (const invoice of parseStatusList(
					await fetchInto("invoices", "/invoices", STATUS_LIST_SCHEMA, filter),
				)) {
					flagInvoice(invoice);
				}
				for (const intent of parseStatusList(
					await fetchInto(
						"paymentIntents",
						"/payment_intents",
						STATUS_LIST_SCHEMA,
						filter,
					),
				)) {
					if ((intent.status ?? "").toUpperCase() === "FAILED") {
						anomalies.push({
							severity: "error",
							resource: `payment_intent:${intent.id ?? "unknown"}`,
							message: "Payment intent failed.",
						});
					}
				}
			}

			if (subscriptionId !== undefined) {
				const subscription = await fetchInto(
					"subscription",
					`/subscriptions/${encodeURIComponent(subscriptionId)}`,
					STATUS_ITEM_SCHEMA,
				);
				if (subscription !== null) {
					flagSubscription(subscription);
				}
			}

			if (invoiceId !== undefined) {
				const invoice = await fetchInto(
					"invoice",
					`/invoices/${encodeURIComponent(invoiceId)}`,
					STATUS_ITEM_SCHEMA,
				);
				if (invoice !== null) {
					flagInvoice(invoice);
				}
			}

			return formatJsonToolResult({
				target: { customerId, subscriptionId, invoiceId },
				anomalyCount: anomalies.length,
				anomalies,
				snapshot: Object.fromEntries(snapshot),
			});
		},
	);

	// 9. Double-entry ledger auditor (strictly per currency in integer minor units)
	server.registerTool(
		"senly_ledger_audit",
		{
			title: "Audit double-entry ledger balance",
			description:
				"Verifies that every ledger entry group balances, debits against credits, per ISO-4217 currency in integer minor units with zero currency conversion. Audits inline entries, or pages through live entries from /ledger/entries and leaves out a group the last page may have cut.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
			inputSchema: z.object({
				entries: z
					.array(
						z.object({
							id: z.string().optional(),
							journalEntryId: z.string().optional(),
							accountId: z.string().optional(),
							direction: z.string(),
							amountMinorUnits: z.number(),
							currency: z.string(),
						}),
					)
					.optional()
					.describe(
						"Optional inline ledger entries to verify offline. When omitted, fetches live entries from /ledger/entries.",
					),
				currency: z
					.string()
					.length(3)
					.optional()
					.describe(
						"Optional ISO-4217 currency: audits only the live entries in it.",
					),
				account: z
					.enum(LEDGER_ACCOUNTS)
					.optional()
					.describe(
						"Optional ledger account filter. With it, groups are incomplete by design, so only entry checks run.",
					),
				maxEntries: z
					.number()
					.int()
					.min(1)
					.max(1000)
					.default(500)
					.describe(
						"Maximum number of live entries to read (1-1000), 100 per page.",
					),
			}),
		},
		async ({ entries, currency, account, maxEntries }) => {
			if (entries !== undefined) {
				return formatJsonToolResult({
					source: "inline",
					report: auditLedgerEntries(entries),
				});
			}
			if (credentialProxy === null) {
				return missingProxy("senly_ledger_audit");
			}

			const items: LedgerApiItem[] = [];
			let startingAfter: string | undefined;
			let hasMore = true;
			let pages = 0;
			while (hasMore && items.length < maxEntries) {
				const query = new Map<string, string | number>([
					["limit", Math.min(LEDGER_PAGE_LIMIT, maxEntries - items.length)],
				]);
				if (account !== undefined) {
					query.set("account", account);
				}
				if (startingAfter !== undefined) {
					query.set("starting_after", startingAfter);
				}
				let response: CredentialProxyResponse;
				try {
					response = await credentialProxy.execute({
						method: "GET",
						path: "/ledger/entries",
						query: Object.fromEntries(query),
					});
				} catch (error) {
					return formatJsonToolResult(
						{
							source: "live_api",
							error: error instanceof Error ? error.message : String(error),
						},
						true,
					);
				}
				const parsedPage = response.ok
					? LEDGER_LIST_RESPONSE_SCHEMA.safeParse(response.body)
					: null;
				if (parsedPage === null || !parsedPage.success) {
					return formatJsonToolResult(
						{
							source: "live_api",
							httpStatus: response.status,
							error:
								"GET /ledger/entries did not answer with a ledger entry list, so nothing was audited.",
							body: response.body,
						},
						true,
					);
				}
				const page = parsedPage.data.data;
				items.push(...page);
				pages += 1;
				hasMore = parsedPage.data.has_more === true && page.length > 0;
				const last = page.at(-1);
				startingAfter = last?.id;
				if (startingAfter === undefined) {
					hasMore = false;
				}
			}

			// Entries come newest first. If more entries remain, the oldest
			// group read may have legs on the next page, so it is left out.
			const cutGroup =
				hasMore && account === undefined
					? items.at(-1)?.entry_group_id
					: undefined;
			const normalized: LedgerEntryInput[] = [];
			const upperCurrency = currency?.toUpperCase();
			for (const item of items) {
				if (cutGroup !== undefined && item.entry_group_id === cutGroup) {
					continue;
				}
				const entry = toLedgerEntryInput(item);
				if (
					upperCurrency !== undefined &&
					entry.currency.toUpperCase() !== upperCurrency
				) {
					continue;
				}
				normalized.push(entry);
			}

			const report = auditLedgerEntries(
				account === undefined
					? normalized
					: normalized.map((entry) => ({
							...entry,
							journalEntryId: undefined,
						})),
				{ checkBalances: account === undefined },
			);
			return formatJsonToolResult({
				source: "live_api",
				pagesRead: pages,
				entriesRead: items.length,
				moreEntriesRemain: hasMore,
				excludedPossiblyCutGroup: cutGroup ?? null,
				balanceChecks:
					account === undefined ? "applied" : "skipped: filtered by account",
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
				"Lists, inspects, creates, or advances Senly test clocks through /test_clocks. Read actions work in read-only mode; create and advance require dev or operate mode, support dryRun, and are recorded in the audit log.",
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: true,
			},
			inputSchema: z.object({
				action: z.enum(["list", "get", "create", "advance"]),
				clockId: z
					.string()
					.optional()
					.describe("Test clock ID (required for get and advance)."),
				name: z
					.string()
					.min(1)
					.max(100)
					.optional()
					.describe("Clock name (required for create)."),
				frozenTime: z
					.string()
					.optional()
					.describe(
						"Start time for create, as ISO-8601 or unix seconds (required for create).",
					),
				advanceTo: z
					.string()
					.optional()
					.describe("Target time for advance, as ISO-8601 or unix seconds."),
				nextEvent: z
					.boolean()
					.optional()
					.describe(
						"For advance: jump to the clock's next scheduled event instead of advanceTo.",
					),
				dryRun: z
					.boolean()
					.default(false)
					.describe("Preview mutating actions without executing them."),
			}),
		},
		async ({
			action,
			clockId,
			name,
			frozenTime,
			advanceTo,
			nextEvent,
			dryRun,
		}) => {
			if (action === "list") {
				return read("senly_test_clock", "/test_clocks");
			}
			if (action === "get") {
				if (clockId === undefined) {
					return textError("clockId is required for action 'get'.");
				}
				return read(
					"senly_test_clock",
					`/test_clocks/${encodeURIComponent(clockId)}`,
				);
			}
			if (action === "create") {
				if (name === undefined || frozenTime === undefined) {
					return textError(
						"name and frozenTime are required for action 'create'.",
					);
				}
				const frozen = toUnixSeconds(frozenTime);
				if (frozen === null) {
					return textError(
						"frozenTime must be an ISO-8601 time or unix seconds.",
					);
				}
				return guardedRequest({
					toolName: "senly_test_clock",
					method: "POST",
					path: "/test_clocks",
					body: { name, frozen_time: frozen },
					dryRun,
				});
			}
			if (clockId === undefined) {
				return textError("clockId is required for action 'advance'.");
			}
			if ((advanceTo === undefined) === (nextEvent !== true)) {
				return textError(
					"Send exactly one of advanceTo and nextEvent for action 'advance'.",
				);
			}
			let body: { readonly to: number } | { readonly next_event: true } = {
				next_event: true,
			};
			if (advanceTo !== undefined) {
				const target = toUnixSeconds(advanceTo);
				if (target === null) {
					return textError(
						"advanceTo must be an ISO-8601 time or unix seconds.",
					);
				}
				body = { to: target };
			}
			return guardedRequest({
				toolName: "senly_test_clock",
				method: "POST",
				path: `/test_clocks/${encodeURIComponent(clockId)}/advance`,
				body,
				dryRun,
			});
		},
	);

	// 11. Webhook inspection & replay
	server.registerTool(
		"senly_webhooks",
		{
			title: "Inspect or replay Senly webhooks",
			description:
				"Lists webhook endpoints, inspects delivery attempts with redacted secrets, or replays a delivery (gated by PolicyGate and dryRun, and recorded in the audit log).",
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: true,
			},
			inputSchema: z.object({
				action: z.enum([
					"list_endpoints",
					"list_deliveries",
					"replay_delivery",
				]),
				endpointId: z
					.string()
					.optional()
					.describe("Optional webhook endpoint ID filter (we_...)."),
				eventId: z
					.string()
					.optional()
					.describe("Optional event ID filter (evt_...)."),
				deliveryId: z
					.string()
					.optional()
					.describe("Delivery ID (required for replay_delivery)."),
				status: z
					.enum(WEBHOOK_DELIVERY_STATUSES)
					.optional()
					.describe("Optional delivery status filter."),
				limit: z.number().int().min(1).max(100).default(20),
				dryRun: z
					.boolean()
					.default(false)
					.describe("Preview replay without dispatching it."),
			}),
		},
		async ({
			action,
			endpointId,
			eventId,
			deliveryId,
			status,
			limit,
			dryRun,
		}) => {
			if (action === "list_endpoints") {
				return read("senly_webhooks", "/webhook-endpoints", { limit });
			}
			if (action === "list_deliveries") {
				const query = new Map<string, string | number>([["limit", limit]]);
				if (endpointId !== undefined) {
					query.set("endpoint_id", endpointId);
				}
				if (eventId !== undefined) {
					query.set("event_id", eventId);
				}
				if (status !== undefined) {
					query.set("status", status);
				}
				return read(
					"senly_webhooks",
					"/webhook-deliveries",
					Object.fromEntries(query),
				);
			}
			if (deliveryId === undefined) {
				return textError(
					"deliveryId is required for action 'replay_delivery'.",
				);
			}
			return guardedRequest({
				toolName: "senly_webhooks",
				method: "POST",
				path: `/webhook-deliveries/${encodeURIComponent(deliveryId)}/replay`,
				dryRun,
			});
		},
	);

	// 12. Scoped operational reports
	server.registerTool(
		"senly_query_sql",
		{
			title: "Read daily billing counts",
			description:
				"Select day, currency, status and records from senly_mcp.payment_counts or senly_mcp.invoice_counts. Supports equality filters, day ranges, ORDER BY one column and LIMIT.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			inputSchema: z.object({
				sql: z
					.string()
					.describe(
						"SELECT * FROM senly_mcp.payment_counts WHERE currency = 'KES' ORDER BY day DESC",
					),
				maxRows: z.number().int().min(1).max(500).default(100),
			}),
		},
		async ({ sql, maxRows }) => {
			const audit = (
				outcome: "succeeded" | "failed" | "blocked",
				summary: string,
			) =>
				runtime.auditLog.record({
					toolName: "senly_query_sql",
					mode: runtime.policyGate.getMode(),
					policyStatus: "read_only",
					outcome,
					summary,
				});
			const validation = sqlGuard.validate(sql);
			if (!validation.allowed) {
				audit("blocked", "Outside the reporting scope.");
				return textError(validation.reason);
			}
			if (sqlExecutor === undefined) {
				audit("blocked", "SQL reports are disabled.");
				return textError(
					"SQL reports require SENLY_MCP_DATABASE_URL or a scoped sqlExecutor.",
				);
			}
			const report = validation.normalizedSql.includes(
				"senly_mcp.payment_counts",
			)
				? "payment_counts"
				: "invoice_counts";
			try {
				const result = await sqlGuard.execute(sqlExecutor, sql, maxRows);
				audit("succeeded", report + " returned " + result.rowCount + " rows.");
				return formatJsonToolResult(result);
			} catch {
				audit("failed", report + " failed.");
				return textError(
					"Report unavailable. Check the reporting role, views and timeout.",
				);
			}
		},
	);
};
