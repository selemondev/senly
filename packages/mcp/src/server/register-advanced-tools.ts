import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { AuditLog } from "../security/audit-log";
import type { CredentialProxy } from "../security/credential-proxy";
import type { PolicyGate } from "../security/policy-gate";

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

export interface AdvancedToolsContext {
	readonly auditLog: AuditLog;
	readonly credentialProxy: CredentialProxy | null;
	readonly policyGate: PolicyGate;
	readonly schemaDiffProvider?: SchemaDiffProvider;
	readonly formatJsonToolResult: (payload: unknown) => {
		content: Array<{ type: "text"; text: string }>;
	};
}

const SUPPORTED_TEST_EVENTS = [
	"checkout.session.completed",
	"invoice.created",
	"invoice.paid",
	"invoice.payment_failed",
	"payment.succeeded",
	"payment.failed",
	"subscription.created",
	"subscription.updated",
	"subscription.past_due",
	"subscription.canceled",
	"refund.succeeded",
] as const;

const DESTRUCTIVE_SQL_PATTERN = /\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE)\b/i;

export const registerAdvancedTools = (
	server: McpServer,
	context: AdvancedToolsContext,
): void => {
	const {
		auditLog,
		credentialProxy,
		policyGate,
		schemaDiffProvider,
		formatJsonToolResult,
	} = context;

	// 16. Tamper-evident MCP audit log inspection
	server.registerTool(
		"senly_audit_log",
		{
			title: "Inspect tamper-evident MCP audit log",
			description:
				"Lists recent hash-chained MCP tool invocations with PolicyGate decisions, monetary impacts, and cryptographic chain integrity verification.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			inputSchema: z.object({
				limit: z
					.number()
					.int()
					.min(1)
					.max(200)
					.default(50)
					.describe("Maximum number of recent entries to return."),
				toolName: z
					.string()
					.optional()
					.describe("Optional filter by MCP tool name."),
				policyStatus: z
					.string()
					.optional()
					.describe("Optional filter by policy decision status."),
			}),
		},
		async ({ limit, toolName, policyStatus }) => {
			const entries = auditLog.listEntries({ limit, toolName, policyStatus });
			const integrity = auditLog.verifyIntegrity();
			return formatJsonToolResult({
				integrity,
				entryCount: entries.length,
				entries,
			});
		},
	);

	// 17. Simulated billing event trigger (dev mode)
	server.registerTool(
		"senly_trigger_event",
		{
			title: "Trigger a test Senly billing event",
			description:
				"Simulates a billing lifecycle event (such as invoice.paid or payment.failed) against /test-events/trigger. Gated by PolicyGate (requires dev or operate mode) and supports dryRun.",
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: true,
			},
			inputSchema: z.object({
				eventType: z
					.enum(SUPPORTED_TEST_EVENTS)
					.describe("Canonical Senly billing event to simulate."),
				customerId: z.string().optional().describe("Optional customer ID."),
				subscriptionId: z
					.string()
					.optional()
					.describe("Optional subscription ID."),
				invoiceId: z.string().optional().describe("Optional invoice ID."),
				amountMinorUnits: z
					.number()
					.int()
					.nonnegative()
					.optional()
					.describe("Optional integer amount in minor units."),
				currency: z
					.string()
					.length(3)
					.optional()
					.describe("Optional ISO-4217 currency code."),
				dryRun: z
					.boolean()
					.default(false)
					.describe("Preview the event payload without dispatching it."),
			}),
		},
		async ({
			eventType,
			customerId,
			subscriptionId,
			invoiceId,
			amountMinorUnits,
			currency,
			dryRun,
		}) => {
			const targetPath = "/test-events/trigger";
			const decision = policyGate.evaluate({
				httpMethod: "POST",
				path: targetPath,
				dryRun,
			});

			const payload = {
				type: eventType,
				...(customerId !== undefined ? { customerId } : {}),
				...(subscriptionId !== undefined ? { subscriptionId } : {}),
				...(invoiceId !== undefined ? { invoiceId } : {}),
				...(amountMinorUnits !== undefined ? { amountMinorUnits } : {}),
				...(currency !== undefined ? { currency: currency.toUpperCase() } : {}),
			};

			if (decision.status !== "allowed") {
				auditLog.record({
					toolName: "senly_trigger_event",
					mode: policyGate.getMode(),
					policyStatus: decision.status,
					outcome: decision.status === "dry_run_only" ? "dry_run" : "blocked",
					httpMethod: "POST",
					path: targetPath,
					summary: `Event ${eventType}: ${decision.reason}`,
				});
				return formatJsonToolResult({
					policyDecision: decision,
					plannedRequest: { method: "POST", path: targetPath, body: payload },
				});
			}

			if (credentialProxy === null) {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: "senly_trigger_event requires a configured Senly API base URL (SENLY_BASE_URL or --base-url).",
						},
					],
				};
			}

			const response = await credentialProxy.execute({
				method: "POST",
				path: targetPath,
				body: payload,
			});

			auditLog.record({
				toolName: "senly_trigger_event",
				mode: policyGate.getMode(),
				policyStatus: decision.status,
				outcome: response.ok ? "succeeded" : "failed",
				httpMethod: "POST",
				path: targetPath,
				summary: `Triggered ${eventType} (HTTP ${response.status})`,
			});

			return formatJsonToolResult({
				policyDecision: decision,
				response,
			});
		},
	);

	// 18. Non-destructive schema diff preview
	server.registerTool(
		"senly_schema_diff",
		{
			title: "Preview Senly database schema diff",
			description:
				"Previews pending database schema changes without applying them and flags any destructive operations (such as DROP TABLE or DROP COLUMN) for refusal.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
			inputSchema: z.object({}),
		},
		async () => {
			if (schemaDiffProvider !== undefined) {
				const preview = await schemaDiffProvider();
				const normalizedOps = preview.operations.map((operation) => ({
					...operation,
					refusedDestructive:
						operation.kind === "destructive" ||
						DESTRUCTIVE_SQL_PATTERN.test(operation.statement),
				}));
				const hasDestructiveChanges = normalizedOps.some(
					(operation) => operation.refusedDestructive,
				);

				auditLog.record({
					toolName: "senly_schema_diff",
					mode: policyGate.getMode(),
					policyStatus: "read_only",
					outcome: "succeeded",
					summary: `Previewed ${normalizedOps.length} schema operation(s); destructive=${String(hasDestructiveChanges)}`,
				});

				return formatJsonToolResult({
					source: "provider",
					hasChanges: preview.hasChanges,
					hasDestructiveChanges,
					operations: normalizedOps,
				});
			}

			if (credentialProxy !== null) {
				const response = await credentialProxy.execute({
					method: "GET",
					path: "/schema/diff",
				});
				auditLog.record({
					toolName: "senly_schema_diff",
					mode: policyGate.getMode(),
					policyStatus: "read_only",
					outcome: response.ok ? "succeeded" : "failed",
					httpMethod: "GET",
					path: "/schema/diff",
					summary: `Fetched live schema diff (HTTP ${response.status})`,
				});
				return formatJsonToolResult({
					source: "live_api",
					response,
				});
			}

			return {
				isError: true,
				content: [
					{
						type: "text",
						text: "No schemaDiffProvider or SENLY_BASE_URL is configured. Supply schemaDiffProvider in createSenlyMcpServer() or start via `npx @senly/cli mcp`.",
					},
				],
			};
		},
	);
};
