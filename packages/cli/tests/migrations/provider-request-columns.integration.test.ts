import { randomUUID } from "node:crypto";

import type { QueryFn, TableIR } from "@senly/schema/engine";
import { buildSchema, diffSchema, introspect } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { providerRequestColumns } from "../../src/migrations/steps/2026-11-26-04-provider-request-columns";

const WRITE = /^\s*(alter|update|insert|create|drop)\b/i;

const currentTables = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;

const stripTable = (
	key: "refundSchema" | "payoutSchema",
	addedColumns: readonly string[] = [],
	addedUniques: readonly string[] = [],
): TableIR => {
	const builder = currentTables[key];
	if (builder === undefined || !("$ir" in builder)) {
		throw new Error(`No table builder named ${key}`);
	}
	const table = builder.$ir();
	return {
		...table,
		columns: Object.fromEntries(
			Object.entries(table.columns).filter(
				([, col]) => !addedColumns.includes(col.name),
			),
		),
		uniques: table.uniques.filter(
			(unique) => !addedUniques.includes(unique.name),
		),
		mutationGuard: undefined,
	};
};

const schemaAfterProviderRequest = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...currentTables,
		refundSchema: stripTable("refundSchema"),
		payoutSchema: stripTable("payoutSchema"),
	},
	plugins: [],
});

const schemaBeforeProviderRequest = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: {
		...currentTables,
		refundSchema: stripTable(
			"refundSchema",
			["reference", "send_status", "sent_at"],
			["refunds_reference_idx"],
		),
		payoutSchema: stripTable("payoutSchema", ["send_status", "sent_at"]),
	},
	plugins: [],
});

const asUtcDate = (raw: Date | string | number | null | undefined): Date => {
	if (raw instanceof Date) return raw;
	const text = String(raw);
	return new Date(text.includes("T") ? text : `${text.replace(" ", "T")}Z`);
};

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"the provider_request columns step on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const requestedAtIso = "2026-11-25T08:30:00.000Z";
		const requestedAtMs = Date.parse(requestedAtIso);
		const ids = {
			customer: randomUUID(),
			intent: randomUUID(),
			refundSucceeded: randomUUID(),
			refundUnsent: randomUUID(),
			refundSent: randomUUID(),
			refundUnknown: randomUUID(),
			refundAnswered: randomUUID(),
			payoutSucceeded: randomUUID(),
			payoutUnsent: randomUUID(),
			payoutSent: randomUUID(),
			payoutUnknown: randomUUID(),
			payoutAnswered: randomUUID(),
			postMigrationSent: randomUUID(),
			postMigrationUnknown: randomUUID(),
			postMigrationExhausted: randomUUID(),
		};

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaBeforeProviderRequest);
			if (dialect === "mysql") {
				await db.query("SET SESSION time_zone = '+05:30'");
			}
			await db.insert("customers", {
				id: ids.customer,
				first_name: "Amina",
				email: `${ids.customer}@example.com`,
			});
			const completedAt = new Date("2026-11-25T08:00:00.000Z");
			await db.insert("payment_intents", {
				id: ids.intent,
				customer_id: ids.customer,
				amount: 500_000,
				currency: "KES",
				status: "SUCCEEDED",
				completed_at: completedAt,
			});

			await db.insert("refunds", {
				id: ids.refundSucceeded,
				payment_intent_id: ids.intent,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				provider: "DARAJA",
				status: "SUCCEEDED",
				succeeded_at: completedAt,
				provider_reference: "orig_ref_succ",
				provider_metadata: JSON.stringify({
					reversal_requested_at_ms: requestedAtMs,
				}),
			});
			await db.insert("refunds", {
				id: ids.refundUnsent,
				payment_intent_id: ids.intent,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				provider: "DARAJA",
				status: "PROCESSING",
				provider_metadata: "{}",
			});
			await db.insert("refunds", {
				id: ids.refundSent,
				payment_intent_id: ids.intent,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				provider: "DARAJA",
				status: "FAILED",
				failed_at: completedAt,
				provider_metadata: JSON.stringify({
					reversal_requested_at_ms: requestedAtMs,
				}),
			});
			await db.insert("refunds", {
				id: ids.refundUnknown,
				payment_intent_id: ids.intent,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				provider: "DARAJA",
				status: "FAILED",
				failed_at: completedAt,
				provider_metadata: JSON.stringify({
					reversal_requested_at_ms: requestedAtMs,
					initiation_outcome: { status: "unknown" },
				}),
			});
			await db.insert("refunds", {
				id: ids.refundAnswered,
				payment_intent_id: ids.intent,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				provider: "DARAJA",
				status: "FAILED",
				failed_at: completedAt,
				provider_reference: "orig_ref_ans",
				provider_metadata: JSON.stringify({
					reversal_requested_at_ms: requestedAtMs,
				}),
			});

			await db.insert("payouts", {
				id: ids.payoutSucceeded,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				recipient_identifier: "254712345678",
				provider: "DARAJA",
				status: "SUCCEEDED",
				succeeded_at: completedAt,
				originator_conversation_id: "orig_po_succ",
				conversation_id: "conv_po_succ",
				provider_metadata: JSON.stringify({
					payout_requested_at_ms: requestedAtMs,
				}),
			});
			await db.insert("payouts", {
				id: ids.payoutUnsent,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				recipient_identifier: "254712345678",
				provider: "DARAJA",
				status: "PROCESSING",
				originator_conversation_id: "orig_po_unsent",
				provider_metadata: "{}",
			});
			await db.insert("payouts", {
				id: ids.payoutSent,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				recipient_identifier: "254712345678",
				provider: "DARAJA",
				status: "PROCESSING",
				originator_conversation_id: "orig_po_sent",
				provider_metadata: JSON.stringify({
					payout_requested_at_ms: requestedAtMs,
				}),
			});
			await db.insert("payouts", {
				id: ids.payoutUnknown,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				recipient_identifier: "254712345678",
				provider: "DARAJA",
				status: "PROCESSING",
				originator_conversation_id: "orig_po_unknown",
				provider_metadata: JSON.stringify({
					payout_requested_at_ms: requestedAtMs,
					initiation_outcome: { status: "unknown" },
				}),
			});
			await db.insert("payouts", {
				id: ids.payoutAnswered,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				recipient_identifier: "254712345678",
				provider: "DARAJA",
				status: "PROCESSING",
				originator_conversation_id: "orig_po_ans",
				conversation_id: "conv_po_ans",
				provider_metadata: JSON.stringify({
					payout_requested_at_ms: requestedAtMs,
				}),
			});
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("resumes cleanly after a kill following every statement, backfills UTC timestamps, preserves post-migration payouts, and leaves zero schema diff", async () => {
			let kills = 0;
			let failure = "";
			const killing: QueryFn = async (sql, params) => {
				const result = await db.query(sql, params).catch((error: Error) => {
					failure = `${String(error)} while running ${sql}`;
					throw error;
				});
				if (WRITE.test(sql) && !sql.includes("senly_migrations")) {
					throw new Error("killed after the statement");
				}
				return result;
			};

			for (;;) {
				try {
					await runPendingSteps(
						{
							query: killing,
							dialect,
							steps: [providerRequestColumns],
							schemaTables: new Set(["refunds", "payouts"]),
							rerun: "npx @senly/cli migrate",
						},
						"before_diff",
					);
					break;
				} catch {
					kills += 1;
					expect(kills, failure).toBeLessThan(60);
				}
			}

			expect(kills).toBeGreaterThanOrEqual(5);
			expect(await providerRequestColumns.isApplied(db.query, dialect)).toBe(
				true,
			);

			const selectProviderRow = async (
				table: "refunds" | "payouts",
				id: string,
			) => {
				const rows = await db.select(table, { id });
				const row = rows[0];
				if (!row) return undefined;
				const sentAt =
					row.sent_at instanceof Date
						? row.sent_at
						: row.sent_at === null || row.sent_at === undefined
							? null
							: String(row.sent_at);
				return {
					send_status:
						row.send_status === null || row.send_status === undefined
							? null
							: String(row.send_status),
					sent_at: sentAt,
					reference:
						row.reference === null || row.reference === undefined
							? null
							: String(row.reference),
				};
			};
			const refundById = (id: string) => selectProviderRow("refunds", id);
			const payoutById = (id: string) => selectProviderRow("payouts", id);

			const rSucc = await refundById(ids.refundSucceeded);
			expect(rSucc?.send_status).toBe("answered");
			expect(rSucc?.sent_at).toBeNull();
			expect(rSucc?.reference).toBeNull();

			const rUnsent = await refundById(ids.refundUnsent);
			expect(rUnsent?.send_status).toBe("not_sent");
			expect(rUnsent?.sent_at).toBeNull();
			expect(rUnsent?.reference).toBe(`ref_${ids.refundUnsent}`);

			const rSent = await refundById(ids.refundSent);
			expect(rSent?.send_status).toBe("sent");
			expect(asUtcDate(rSent?.sent_at).toISOString()).toBe(requestedAtIso);
			expect(rSent?.reference).toBe(`ref_${ids.refundSent}`);

			const rUnknown = await refundById(ids.refundUnknown);
			expect(rUnknown?.send_status).toBe("outcome_unknown");
			expect(asUtcDate(rUnknown?.sent_at).toISOString()).toBe(requestedAtIso);

			const rAns = await refundById(ids.refundAnswered);
			expect(rAns?.send_status).toBe("answered");
			expect(asUtcDate(rAns?.sent_at).toISOString()).toBe(requestedAtIso);

			const pSucc = await payoutById(ids.payoutSucceeded);
			expect(pSucc?.send_status).toBe("answered");
			expect(pSucc?.sent_at).toBeNull();

			const pUnsent = await payoutById(ids.payoutUnsent);
			expect(pUnsent?.send_status).toBe("not_sent");
			expect(pUnsent?.sent_at).toBeNull();

			const pSent = await payoutById(ids.payoutSent);
			expect(pSent?.send_status).toBe("sent");
			expect(asUtcDate(pSent?.sent_at).toISOString()).toBe(requestedAtIso);

			const pUnknown = await payoutById(ids.payoutUnknown);
			expect(pUnknown?.send_status).toBe("outcome_unknown");
			expect(asUtcDate(pUnknown?.sent_at).toISOString()).toBe(requestedAtIso);

			const pAns = await payoutById(ids.payoutAnswered);
			expect(pAns?.send_status).toBe("answered");
			expect(asUtcDate(pAns?.sent_at).toISOString()).toBe(requestedAtIso);

			const postSentAt = new Date("2026-11-26T09:00:00.000Z");
			await db.insert("payouts", {
				id: ids.postMigrationSent,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				recipient_identifier: "254712345678",
				provider: "DARAJA",
				status: "PROCESSING",
				originator_conversation_id: "orig_po_post_sent",
				send_status: "sent",
				sent_at: postSentAt,
				provider_metadata: "{}",
			});
			await db.insert("payouts", {
				id: ids.postMigrationUnknown,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				recipient_identifier: "254712345678",
				provider: "DARAJA",
				status: "PROCESSING",
				originator_conversation_id: "orig_po_post_unknown",
				send_status: "outcome_unknown",
				sent_at: postSentAt,
				provider_metadata: "{}",
			});
			await db.insert("payouts", {
				id: ids.postMigrationExhausted,
				customer_id: ids.customer,
				amount: 10_000,
				currency: "KES",
				recipient_identifier: "254712345678",
				provider: "DARAJA",
				status: "FAILED",
				failed_at: postSentAt,
				originator_conversation_id: "orig_po_post_exhausted",
				send_status: "exhausted",
				sent_at: postSentAt,
				provider_metadata: "{}",
			});

			expect(await providerRequestColumns.isApplied(db.query, dialect)).toBe(
				true,
			);
			for (const stmt of providerRequestColumns.statements(dialect, null)) {
				if (!(await stmt.done?.(db.query))) {
					await db.query(stmt.sql, stmt.params);
				}
			}
			expect((await payoutById(ids.postMigrationSent))?.send_status).toBe(
				"sent",
			);
			expect((await payoutById(ids.postMigrationUnknown))?.send_status).toBe(
				"outcome_unknown",
			);
			expect((await payoutById(ids.postMigrationExhausted))?.send_status).toBe(
				"exhausted",
			);

			const live = await introspect({ dialect, query: db.query });
			const plan = diffSchema({
				schema: schemaAfterProviderRequest,
				live,
				dialect,
			});
			expect(plan.upToDate, JSON.stringify(plan)).toBe(true);
		}, 120_000);
	},
);
