import { SenlyError } from "@senly/errors";
import { ProviderRequestStatus } from "@senly/machines";
import { PayoutStatus } from "@senly/shared";
import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { objectMode } from "@/core/db/adapters/internal/adapter-shared";
import {
	hydrateReporting,
	hydrateReportingMap,
	type ReportingValue,
} from "@/core/db/adapters/internal/responses/reporting";
import type { AdapterOperations } from "@/core/db/hooks";
import { addPrefix, toUnix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { InternalAdapter, PayoutRecord } from "@/core/types/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type { DbPayout } from "@/core/types/db/schema/db";
import type { Metadata } from "@/core/utils/metadata";

import { createCursorPager } from "./pagination";

type PayoutMethodKeys =
	| "createPayout"
	| "findPayoutSendState"
	| "findPayoutById"
	| "findPayoutByIdempotencyKey"
	| "findPayoutByOriginatorConversationId"
	| "lockPayout"
	| "lockPayoutLimit"
	| "findStaleProcessingPayouts"
	| "touchProcessingPayouts"
	| "updatePayout"
	| "updatePayoutStatusIfCurrent"
	| "listPayouts"
	| "sumPayoutAmountSince";

export interface PayoutMethodDeps {
	adapter: DBAdapter;
	ops: Pick<
		AdapterOperations,
		"create" | "findOne" | "findMany" | "update" | "updateMany" | "sumBy"
	>;
	customerTestClockId: (customerId: string) => Promise<string | null>;
	createTimestampPair: () => { created_at: Date; updated_at: Date };
	now: () => Date;
	runningPaymentMode?: () => "live" | "test" | "none";
}

const privatePayout = z.looseObject({ configured_payout: z.string().min(1) });
const publicMetadata = (raw: DbPayout["provider_metadata"]) => {
	const metadata = z.looseObject({}).safeParse(raw);
	if (!metadata.success || !Object.hasOwn(metadata.data, "configured_payout"))
		return raw;
	const { configured_payout: _, ...rest } = privatePayout.parse(metadata.data);
	return Object.keys(rest).length ? rest : null;
};
export const payoutResponse = (
	result: DbPayout,
	runningMode?: () => "live" | "test" | "none",
	reporting: ReportingValue | null = null,
): PayoutRecord => ({
	id: addPrefix("payouts", result.id),
	object: "payout" as const,
	customer_id: addPrefix("customers", result.customer_id),
	amount: result.amount,
	currency: result.currency,
	status: result.status,
	provider: result.provider,
	from_balance: result.from_balance,
	phone_number: result.recipient_identifier,
	receiver_party_public_name: result.receiver_party_public_name,
	originator_conversation_id: result.originator_conversation_id,
	conversation_id: result.conversation_id,
	provider_reference: result.provider_reference,
	fee: result.fee,
	provider_metadata: publicMetadata(result.provider_metadata),
	idempotency_key: result.idempotency_key,
	last_error: result.last_error,
	description: result.description,
	// SAFETY: payouts.metadata is validated by metadataSchema before write.
	metadata: (result.metadata ?? {}) as Metadata,
	reporting,
	succeeded_at: toUnix(result.succeeded_at),
	failed_at: toUnix(result.failed_at),
	canceled_at: toUnix(result.canceled_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
	mode: objectMode(result.test_clock_id, runningMode),
	test_clock_id: result.test_clock_id
		? addPrefix("test_clocks", result.test_clock_id)
		: null,
});

export const createPayoutMethods = (
	deps: PayoutMethodDeps,
): Pick<InternalAdapter, PayoutMethodKeys> => {
	const { create, findOne, findMany, update, updateMany, sumBy } = deps.ops;
	const cursorPage = createCursorPager(deps.ops);
	const toPayout = (row: DbPayout) =>
		payoutResponse(row, deps.runningPaymentMode);
	const hydrateOne = async (row: DbPayout) =>
		payoutResponse(
			row,
			deps.runningPaymentMode,
			await hydrateReporting(deps.adapter, "payout", row.id),
		);
	const hydrateMany = async (rows: readonly DbPayout[]) => {
		const reportingMap = await hydrateReportingMap(
			deps.adapter,
			"payout",
			rows.map((row) => row.id),
		);
		return rows.map((row) =>
			payoutResponse(
				row,
				deps.runningPaymentMode,
				reportingMap.get(row.id) ?? null,
			),
		);
	};

	return {
		createPayout: async (payout) => {
			const result = await create("payouts", {
				customer_id: payout.customer_id,
				amount: payout.amount,
				currency: payout.currency,
				recipient_identifier: payout.recipient_identifier,
				from_balance: payout.from_balance ?? false,
				originator_conversation_id: payout.originator_conversation_id,
				send_status: ProviderRequestStatus.NOT_SENT,
				sent_at: null,
				description: payout.description ?? null,
				idempotency_key: payout.idempotency_key ?? null,
				metadata: payout.metadata ?? {},
				status: "PENDING",
				provider: payout.provider,
				provider_metadata: payout.configured_payout
					? { configured_payout: payout.configured_payout }
					: null,
				test_clock_id: await deps.customerTestClockId(payout.customer_id),
				...deps.createTimestampPair(),
			});
			return toPayout(result);
		},

		findPayoutSendState: async (payoutId) => {
			const result = await findOne("payouts", [
				{ field: "id", value: payoutId },
			]);
			if (!result) return null;
			return {
				// SAFETY: payouts.send_status is constrained to provider_request_status enum values.
				send_status: result.send_status as ProviderRequestStatus,
				sent_at: result.sent_at ?? null,
				reference: result.originator_conversation_id,
				configured: privatePayout.safeParse(result.provider_metadata).data
					?.configured_payout,
			};
		},

		findPayoutById: async (payoutId) => {
			const result = await findOne("payouts", [
				{ field: "id", value: payoutId },
			]);
			return result ? hydrateOne(result) : null;
		},

		findPayoutByIdempotencyKey: async (key) => {
			const result = await findOne("payouts", [
				{ field: "idempotency_key", value: key },
			]);
			return result ? hydrateOne(result) : null;
		},

		findPayoutByOriginatorConversationId: async (
			originatorConversationId,
			provider,
		) => {
			const result = await findOne("payouts", [
				{ field: "provider", value: provider },
				{
					field: "originator_conversation_id",
					value: originatorConversationId,
				},
			]);
			return result ? hydrateOne(result) : null;
		},

		lockPayout: async (payoutId) => {
			const [row] = await findMany(
				"payouts",
				[{ field: "id", value: payoutId }],
				{ limit: 1, lock: "update" },
			);
			return row ? hydrateOne(row) : null;
		},

		lockPayoutLimit: async (currency) =>
			runWithTransaction(
				deps.adapter,
				async () => {
					const lockRow = async () => {
						const [row] = await findMany(
							"payout_limit_locks",
							[{ field: "currency", value: currency }],
							{ limit: 1, lock: "update" },
						);
						return row;
					};
					if (await lockRow()) return;
					try {
						await runWithTransaction(
							deps.adapter,
							() =>
								create("payout_limit_locks", {
									currency,
									updated_at: deps.now(),
								}),
							{ nested: "savepoint", requireTransaction: true },
						);
					} catch (error) {
						if (!isUniqueConstraintViolation(error)) throw error;
					}
					if (!(await lockRow())) {
						throw new SenlyError(
							`payout_limit_locks has no row for ${currency} after inserting it; check that nothing deletes payout limit locks.`,
						);
					}
				},
				{ requireTransaction: true },
			),

		findStaleProcessingPayouts: async (before, limit) => {
			const rows = await findMany(
				"payouts",
				[
					{ field: "status", value: PayoutStatus.PROCESSING },
					{ field: "updated_at", value: before, operator: "lte" },
					{ field: "test_clock_id", value: null },
				],
				{ limit, sortBy: { field: "updated_at", direction: "asc" } },
			);
			return rows.map(toPayout);
		},

		touchProcessingPayouts: async (payoutIds) => {
			if (payoutIds.length === 0) return 0;
			return updateMany(
				"payouts",
				[
					{ field: "id", value: payoutIds, operator: "in" },
					{ field: "status", value: PayoutStatus.PROCESSING },
				],
				{ updated_at: deps.now() },
			);
		},

		updatePayout: async (payoutId, data) => {
			const result = await update(
				"payouts",
				[{ field: "id", value: payoutId }],
				data,
			);
			if (!result) throw new Error(`Payout ${payoutId} not found`);
			return hydrateOne(result);
		},

		updatePayoutStatusIfCurrent: async (payoutId, currentStatuses, data) => {
			const result = await update(
				"payouts",
				[
					{ field: "id", value: payoutId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				data,
			);
			return result ? hydrateOne(result) : null;
		},

		listPayouts: async (limit, startingAfter, endingBefore, where) => {
			const filters: Where[] = [];
			if (where?.customer_id) {
				filters.push({ field: "customer_id", value: where.customer_id });
			}
			if (where?.status) {
				filters.push({ field: "status", value: where.status });
			}
			const created = [
				["gt", where?.created_gt],
				["gte", where?.created_gte],
				["lt", where?.created_lt],
				["lte", where?.created_lte],
			] as const;
			for (const [operator, value] of created) {
				if (value) {
					filters.push({ field: "created_at", value, operator });
				}
			}
			const { rows, hasMore } = await cursorPage("payouts", filters, {
				limit,
				startingAfter,
				endingBefore,
			});
			return {
				object: "list" as const,
				data: await hydrateMany(rows),
				has_more: hasMore,
			};
		},

		sumPayoutAmountSince: async (since, statuses, currency) => {
			const [group] = await sumBy("payouts", "currency", "amount", [
				{ field: "currency", value: currency },
				{ field: "created_at", value: since, operator: "gte" },
				{ field: "status", value: statuses, operator: "in" },
			]);
			return group?.sum ?? 0;
		},
	};
};
