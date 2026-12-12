import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { requestHumanApproval } from "../security/elicitation-approver";
import type {
	SchemaDiffOperation,
	SchemaDiffPreview,
	SenlyMcpRuntime,
} from "./runtime";
import { parseCliJson, type CliJsonValue } from "./senly-cli";
import {
	createTextErrorResult,
	type JsonToolResultFormatter,
} from "./tool-results";

export type {
	SchemaDiffOperation,
	SchemaDiffPreview,
	SchemaDiffProvider,
} from "./runtime";

export interface AdvancedToolsContext {
	readonly runtime: SenlyMcpRuntime;
	readonly formatJsonToolResult: JsonToolResultFormatter;
}

/** The events `senly trigger` can produce against a dev app, with their real Senly names. */
export const SUPPORTED_TRIGGER_EVENTS = [
	"customer.created",
	"customer.updated",
	"customer.deleted",
	"product.created",
	"price.created",
	"payment_method.created",
	"payment_intent.created",
	"payment_intent.canceled",
	"payment_intent.succeeded",
	"payment_intent.failed",
	"subscription.created",
	"subscription.updated",
	"subscription.canceled",
	"invoice.created",
	"invoice.finalized",
	"invoice.paid",
	"invoice.payment_failed",
	"refund.created",
	"refund.succeeded",
] as const;

const DESTRUCTIVE_SQL_PATTERN =
	/\b(DROP\s+(?:TABLE|COLUMN|INDEX|SCHEMA|TYPE|CONSTRAINT)|TRUNCATE|ALTER\s+COLUMN\s+\S+\s+(?:TYPE|SET\s+DATA\s+TYPE))\b/i;

const PLAN_STATEMENT_SCHEMA = z.union([
	z.string().transform((sql) => ({
		sql,
		statement: undefined,
		text: undefined,
		table: undefined,
	})),
	z.object({
		sql: z.string().optional(),
		statement: z.string().optional(),
		text: z.string().optional(),
		table: z.string().optional(),
	}),
]);

type PlanStatement = z.infer<typeof PLAN_STATEMENT_SCHEMA>;

const MIGRATION_PLAN_SCHEMA = z.object({
	migration: z.object({
		statements: z.array(PLAN_STATEMENT_SCHEMA),
		damage: z.array(PLAN_STATEMENT_SCHEMA).optional(),
	}),
});

const statementText = (statement: PlanStatement): string =>
	statement.sql ??
	statement.statement ??
	statement.text ??
	JSON.stringify(statement);

const statementTable = (statement: PlanStatement, sql: string): string => {
	if (statement.table !== undefined) {
		return statement.table;
	}
	const match =
		/\b(?:TABLE|INTO|UPDATE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?("?[\w.]+"?)/i.exec(
			sql,
		);
	return match?.[1]?.replaceAll('"', "") ?? "unknown";
};

/** Turns the JSON of `senly migrate --dry-run --json` into a schema diff preview. */
export const schemaDiffFromMigrationPlan = (
	rawDocument: CliJsonValue,
): SchemaDiffPreview | null => {
	const parsed = MIGRATION_PLAN_SCHEMA.safeParse(rawDocument);
	if (!parsed.success) {
		return null;
	}
	const { statements, damage: rawDamage } = parsed.data.migration;
	const damage = (rawDamage ?? []).map(statementText);
	const operations: SchemaDiffOperation[] = statements.map((statement) => {
		const sql = statementText(statement);
		const destructive =
			DESTRUCTIVE_SQL_PATTERN.test(sql) ||
			damage.some((entry) => entry !== "" && sql.includes(entry));
		return {
			kind: destructive
				? "destructive"
				: /^\s*ALTER\b/i.test(sql)
					? "alter"
					: "additive",
			table: statementTable(statement, sql),
			statement: sql,
			description: destructive
				? "Drops or rewrites data."
				: "Planned schema change.",
		};
	});
	return {
		hasChanges: operations.length > 0,
		hasDestructiveChanges:
			damage.length > 0 ||
			operations.some((operation) => operation.kind === "destructive"),
		operations,
	};
};

export const registerAdvancedTools = (
	server: McpServer,
	context: AdvancedToolsContext,
): void => {
	const { runtime, formatJsonToolResult } = context;
	const { auditLog, policyGate, schemaDiffProvider, cliRunner, redactor } =
		runtime;
	const textError = createTextErrorResult(redactor);

	// 13. Tamper-evident MCP audit log inspection
	server.registerTool(
		"senly_audit_log",
		{
			title: "Inspect tamper-evident MCP audit log",
			description:
				"Lists recent hash-chained MCP tool invocations with PolicyGate decisions and monetary impacts, and verifies the chain in memory and, when an audit log file is configured, across the whole file.",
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
			return formatJsonToolResult({
				integrity: auditLog.verifyIntegrity(),
				fileIntegrity: auditLog.verifyFile(),
				entryCount: entries.length,
				entries,
			});
		},
	);

	// 14. Test event trigger through the senly CLI
	server.registerTool(
		"senly_trigger_event",
		{
			title: "Trigger a test Senly billing event",
			description:
				"Produces a real Senly event (such as invoice.paid or payment_intent.failed) against the local dev app by running `senly trigger <event> --json`, which creates the records that emit it. Requires dev or operate mode and human approval, supports dryRun, and is recorded in the audit log.",
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: true,
			},
			inputSchema: z.object({
				eventType: z
					.enum(SUPPORTED_TRIGGER_EVENTS)
					.describe("Senly event to produce."),
				currency: z
					.string()
					.length(3)
					.optional()
					.describe(
						"Optional ISO-4217 currency for events that create a payment.",
					),
				network: z
					.string()
					.optional()
					.describe("Optional stablecoin network for payment events."),
				phone: z
					.string()
					.optional()
					.describe("Optional M-Pesa phone number for payment events."),
				dryRun: z
					.boolean()
					.default(false)
					.describe("Preview the command without running it."),
			}),
		},
		async ({ eventType, currency, network, phone, dryRun }) => {
			const args = ["trigger", eventType];
			if (currency !== undefined) {
				args.push("--currency", currency.toUpperCase());
			}
			if (network !== undefined) {
				args.push("--network", network);
			}
			if (phone !== undefined) {
				args.push("--phone", phone);
			}
			const command = `senly ${args.join(" ")} --json`;
			const decision = policyGate.evaluate({
				httpMethod: "POST",
				path: `cli:${command}`,
				money: {
					kind: "unknown",
					reason: "the CLI creates billing records to trigger this event",
				},
				dryRun,
			});

			const approval =
				decision.status === "approval_required"
					? await requestHumanApproval(
							server,
							{
								actionSummary: command,
								httpMethod: "POST",
								path: "cli:trigger",
								reason: decision.reason,
								impacts: [],
								requestBodyJson: JSON.stringify(args),
							},
							runtime.redactor,
						)
					: undefined;
			if (!decision.allowedToExecute && approval?.status !== "approved") {
				auditLog.record({
					toolName: "senly_trigger_event",
					mode: policyGate.getMode(),
					policyStatus: decision.status,
					outcome:
						decision.status === "dry_run_only"
							? "dry_run"
							: approval?.status === "declined"
								? "declined_by_human"
								: "blocked",
					summary: `${command}: ${decision.reason}`,
				});
				return formatJsonToolResult(
					{
						policyDecision: decision,
						humanApproval: approval,
						plannedCommand:
							approval?.status === "incomplete" ? undefined : command,
					},
					decision.status !== "dry_run_only",
				);
			}

			try {
				const result = await cliRunner(args);
				const ok = result.exitCode === 0;
				auditLog.record({
					toolName: "senly_trigger_event",
					mode: policyGate.getMode(),
					policyStatus: decision.status,
					outcome: ok ? "approved_by_human" : "failed",
					operatorNote: approval?.operatorNote,
					summary: `${command} exited ${result.exitCode}`,
				});
				return formatJsonToolResult(
					{
						policyDecision: decision,
						humanApproval: approval,
						command,
						exitCode: result.exitCode,
						result: parseCliJson(result.stdout),
						stderr: ok ? undefined : result.stderr.slice(-4000),
					},
					!ok,
				);
			} catch (error) {
				auditLog.record({
					toolName: "senly_trigger_event",
					mode: policyGate.getMode(),
					policyStatus: decision.status,
					outcome: "failed",
					summary: `${command}: ${error instanceof Error ? error.message : String(error)}`,
				});
				return textError(
					error instanceof Error ? error.message : String(error),
				);
			}
		},
	);

	// 15. Non-destructive schema diff preview
	server.registerTool(
		"senly_schema_diff",
		{
			title: "Preview Senly database schema diff",
			description:
				"Previews pending database schema changes without applying them, from `senly migrate --dry-run --json`, and flags operations that drop or rewrite data.",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
			inputSchema: z.object({}),
		},
		async () => {
			let preview: SchemaDiffPreview | null;
			let source: "provider" | "cli";
			try {
				if (schemaDiffProvider === undefined) {
					source = "cli";
					const result = await cliRunner(["migrate", "--dry-run"]);
					if (result.exitCode !== 0) {
						return formatJsonToolResult(
							{
								source,
								exitCode: result.exitCode,
								error: "senly migrate --dry-run failed.",
								stderr: result.stderr.slice(-4000),
								result: parseCliJson(result.stdout),
							},
							true,
						);
					}
					preview = schemaDiffFromMigrationPlan(parseCliJson(result.stdout));
				} else {
					source = "provider";
					preview = await schemaDiffProvider();
				}
			} catch (error) {
				return textError(
					error instanceof Error ? error.message : String(error),
				);
			}

			if (preview === null) {
				return textError(
					"senly migrate --dry-run --json did not print a migration plan.",
				);
			}

			const operations = preview.operations.map((operation) => ({
				...operation,
				refusedDestructive:
					operation.kind === "destructive" ||
					DESTRUCTIVE_SQL_PATTERN.test(operation.statement),
			}));
			const hasDestructiveChanges =
				preview.hasDestructiveChanges ||
				operations.some((operation) => operation.refusedDestructive);

			auditLog.record({
				toolName: "senly_schema_diff",
				mode: policyGate.getMode(),
				policyStatus: "read_only",
				outcome: "succeeded",
				summary: `Previewed ${operations.length} schema operation(s) from ${source}; destructive=${String(hasDestructiveChanges)}`,
			});

			return formatJsonToolResult({
				source,
				hasChanges: preview.hasChanges,
				hasDestructiveChanges,
				operations,
			});
		},
	);
};
