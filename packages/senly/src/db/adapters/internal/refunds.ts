import type { PaymentError } from "@senly/errors/types";
import { ProviderRequestStatus } from "@senly/machines";
import { RefundStatus } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import * as z from "zod";

import { realClock } from "@/core/context/clock";
import { REFUND_PAGE_SIZE } from "@/core/db/adapters/internal/adapter-constants";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import type { RefundResponse } from "@/core/db/adapters/internal/adapter-types";
import { refundResponse } from "@/core/db/adapters/internal/responses/billing";
import {
	hydrateReporting,
	hydrateReportingMap,
} from "@/core/db/adapters/internal/responses/reporting";
import { getAdapterOperations } from "@/core/db/hooks";
import { joinSql, sqlQuery } from "@/core/db/sql-query";
import { addPrefix } from "@/core/db/utils";
import { formatSqlTimestamp } from "@/core/ledger/ledger-reconciliation";
import { minorUnitsToStepUnits } from "@/core/payments/money-scale";
import { payerHash } from "@/core/security/instance-key";
import type { InternalAdapter, ProviderMetadata } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import { exactInteger } from "@/core/utils/exact-integer";
import { type Metadata } from "@/core/utils/metadata";

type RefundsMethodKeys =
	| "createRefund"
	| "findRefundDestination"
	| "findRefundSendState"
	| "findRefundById"
	| "findRefundByIdempotencyKey"
	| "findRefundByProviderReference"
	| "findRefundsByPaymentIntent"
	| "sumRefundAmountByPaymentIntent"
	| "sumReversedStepUnitsByPaymentIntent"
	| "lockRefund"
	| "findStaleProcessingRefunds"
	| "findCheckingRecordedRefunds"
	| "findRefundTransferClock"
	| "setRefundTransferClock"
	| "touchProcessingRefunds"
	| "updateRefund"
	| "updateRefundStatusIfCurrent"
	| "listRefunds";

export const createRefundsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, RefundsMethodKeys> => {
	const {
		adapter,
		countBy,
		create,
		cursorPage,
		customerTestClockId,
		findMany,
		findOne,
		update,
		updateMany,
	} = ctx;

	const configuredState = z.object({ configured_refund: z.string().min(1) });
	const toRefund = (row: Parameters<typeof refundResponse>[0]) =>
		refundResponse(row, ctx.options.runningPaymentMode);

	const hydrateOne = async (row: Parameters<typeof refundResponse>[0]) =>
		refundResponse(
			row,
			ctx.options.runningPaymentMode,
			await hydrateReporting(adapter, "refund", row.id),
		);

	const hydrateMany = async (
		rows: readonly Parameters<typeof refundResponse>[0][],
	) => {
		const reportingMap = await hydrateReportingMap(
			adapter,
			"refund",
			rows.map((row) => row.id),
		);
		return rows.map((row) =>
			refundResponse(
				row,
				ctx.options.runningPaymentMode,
				reportingMap.get(row.id) ?? null,
			),
		);
	};

	return {
		createRefund: async (
			refund: Parameters<InternalAdapter["createRefund"]>[0],
		) => {
			const {
				currency,
				provider,
				reason,
				configured_refund,
				external_reversal,
				resolution_correction,
				reference,
				recorded,
				...rest
			} = refund;
			const timestamps = createTimestampPair();
			const id = uuidv7();

			const prepared =
				!configured_refund &&
				!external_reversal &&
				!resolution_correction &&
				!recorded
					? await ctx.options.prepareRefund?.({
							intentId: refund.payment_intent_id,
							provider,
							amount: refund.amount,
						})
					: undefined;
			const sealed = configured_refund ?? prepared?.configured_refund;
			const result = await create("refunds", {
				id,
				...rest,
				test_clock_id: await customerTestClockId(refund.customer_id),
				currency,
				reference: prepared?.reference ?? reference ?? addPrefix("refunds", id),
				reason: external_reversal
					? (external_reversal.reason ?? "EXTERNAL_REVERSAL")
					: resolution_correction
						? "RESOLUTION_CORRECTION"
						: (reason ?? "OTHER"),
				...(external_reversal
					? {
							status: RefundStatus.SUCCEEDED,
							provider_reference: external_reversal.provider_reference,
							send_status: ProviderRequestStatus.ANSWERED,
							sent_at: external_reversal.reversed_at,
							succeeded_at: external_reversal.reversed_at,
						}
					: resolution_correction
						? {
								status: RefundStatus.SUCCEEDED,
								send_status: ProviderRequestStatus.ANSWERED,
								sent_at: resolution_correction.succeeded_at,
								succeeded_at: resolution_correction.succeeded_at,
							}
						: {
								status: RefundStatus.PENDING,
								send_status: ProviderRequestStatus.NOT_SENT,
								sent_at: null,
							}),
				provider,
				provider_metadata: sealed ? { configured_refund: sealed } : null,
				...recorded,
				payer_type: recorded === undefined ? null : "address",
				payer_hash:
					recorded !== undefined && ctx.options.instanceSecret
						? payerHash(ctx.options.instanceSecret, {
								type: "address",
								value: recorded.payer_identifier,
							})
						: null,
				metadata: refund.metadata ?? {},
				...timestamps,
			});
			return toRefund(result);
		},

		findRefundDestination: async (refundId: string) => {
			const result = await findOne("refunds", [
				{ field: "id", value: refundId },
			]);
			return result?.payer_type === "address"
				? (result.payer_identifier ?? null)
				: null;
		},

		findRefundSendState: async (refundId: string) => {
			const result = await findOne("refunds", [
				{ field: "id", value: refundId },
			]);
			if (!result) return null;
			return {
				// SAFETY: refunds.send_status is constrained to provider_request_status enum values.
				send_status: result.send_status as ProviderRequestStatus,
				sent_at: result.sent_at ?? null,
				configured: configuredState.safeParse(result.provider_metadata).data
					?.configured_refund,
				reference: result.reference ?? addPrefix("refunds", result.id),
			};
		},

		findRefundById: async (refundId: string) => {
			const result = await findOne("refunds", [
				{ field: "id", value: refundId },
			]);
			if (!result) return null;
			return hydrateOne(result);
		},

		findRefundByIdempotencyKey: async (key: string) => {
			const result = await findOne("refunds", [
				{ field: "idempotency_key", value: key },
			]);
			if (!result) return null;
			return hydrateOne(result);
		},

		findRefundByProviderReference: async ({ provider, reference }) => {
			const result = await findOne("refunds", [
				{ field: "provider", value: provider },
				{ field: "provider_reference", value: reference },
			]);
			if (!result) return null;
			return hydrateOne(result);
		},

		findRefundsByPaymentIntent: async (paymentIntentId: string) => {
			const refunds: RefundResponse[] = [];
			for (let offset = 0; ; offset += REFUND_PAGE_SIZE) {
				const page = await findMany(
					"refunds",
					[{ field: "payment_intent_id", value: paymentIntentId }],
					{
						limit: REFUND_PAGE_SIZE,
						offset,
						sortBy: { field: "id", direction: "asc" },
					},
				);
				refunds.push(...(await hydrateMany(page)));
				if (page.length < REFUND_PAGE_SIZE) return refunds;
			}
		},

		sumRefundAmountByPaymentIntent: async (
			paymentIntentId,
			statuses,
			excludeRefundId,
		) => {
			const [group] = await getAdapterOperations(adapter).sumBy(
				"refunds",
				"payment_intent_id",
				"amount",
				[
					{ field: "payment_intent_id", value: paymentIntentId },
					{ field: "status", value: statuses, operator: "in" },
					...(excludeRefundId
						? [{ field: "id", value: excludeRefundId, operator: "ne" as const }]
						: []),
				],
			);
			return exactInteger(group?.sum ?? 0);
		},

		sumReversedStepUnitsByPaymentIntent: async (
			paymentIntentId,
			excludeRefundId,
			step,
		) => {
			const groups = await countBy("refunds", "amount", [
				{ field: "payment_intent_id", value: paymentIntentId },
				{ field: "status", value: RefundStatus.SUCCEEDED },
				{ field: "id", value: excludeRefundId, operator: "ne" },
			]);
			return groups.reduce(
				(sum, group) =>
					exactInteger(
						sum +
							group.count *
								minorUnitsToStepUnits(exactInteger(group.key), step),
					),
				0,
			);
		},

		lockRefund: async (refundId) => {
			const [row] = await findMany(
				"refunds",
				[{ field: "id", value: refundId }],
				{ limit: 1, lock: "update" },
			);
			return row ? toRefund(row) : null;
		},

		findStaleProcessingRefunds: async (before, limit, providers) => {
			if (limit <= 0 || !providers.length) return [];
			const registrations = joinSql(
				providers.map((provider) => sqlQuery`${provider}`),
				", ",
			);
			const rows = await getAdapterOperations(adapter).selectRows((dialect) => {
				const configured =
					dialect === "postgres"
						? sqlQuery`jsonb_typeof(provider_metadata -> 'configured_refund') = 'string'
						AND length(provider_metadata ->> 'configured_refund') > 0`
						: sqlQuery`json_type(json_extract(provider_metadata,'$.configured_refund')) = 'STRING'
						AND length(json_unquote(json_extract(provider_metadata,'$.configured_refund'))) > 0`;
				return sqlQuery`SELECT id, send_status
					FROM refunds
					WHERE status = ${RefundStatus.PROCESSING}
						AND provider IN (${registrations})
						AND updated_at <= ${formatSqlTimestamp(before, dialect)}
						AND test_clock_id IS NULL
						AND transfer_status IS NULL
						AND review_required_at IS NULL
						AND send_status <> ${ProviderRequestStatus.EXHAUSTED}
						AND ${configured}
					ORDER BY updated_at ASC, id ASC
					LIMIT ${limit}`;
			});
			return rows.map((row) => ({
				id: addPrefix("refunds", z.string().parse(row.id)),
				action:
					row.send_status === ProviderRequestStatus.NOT_SENT
						? ("send" as const)
						: ("check" as const),
			}));
		},
		findCheckingRecordedRefunds: async (limit) => {
			const results = await findMany(
				"refunds",
				[
					{ field: "status", value: RefundStatus.PROCESSING },
					{ field: "transfer_status", value: "checking" },
					{ field: "test_clock_id", value: null },
				],
				{
					limit,
					sortBy: { field: "updated_at", direction: "asc" },
				},
			);
			return results.map(toRefund);
		},

		findRefundTransferClock: async (refundId) => {
			const result = await findOne("refunds", [
				{ field: "id", value: refundId },
			]);
			if (!result) return null;
			return {
				not_found_since: result.transfer_not_found_since ?? null,
				checked_at: result.transfer_checked_at ?? null,
			};
		},

		setRefundTransferClock: async (refundId, clock) =>
			(await updateMany(
				"refunds",
				[
					{ field: "id", value: refundId },
					{ field: "status", value: RefundStatus.PROCESSING },
					{ field: "transfer_status", value: "checking" },
				],
				{
					transfer_not_found_since: clock.not_found_since,
					transfer_checked_at: clock.checked_at,
				},
			)) > 0,

		touchProcessingRefunds: async (refundIds) => {
			if (refundIds.length === 0) return 0;
			return updateMany(
				"refunds",
				[
					{ field: "id", value: refundIds, operator: "in" },
					{ field: "status", value: RefundStatus.PROCESSING },
				],
				{ updated_at: realClock.now() },
			);
		},

		updateRefund: async (
			refundId: string,
			data: {
				transaction_id?: string | null;
				reference?: string | null;
				provider_reference?: string | null;
				send_status?: ProviderRequestStatus;
				sent_at?: Date | null;
				provider_metadata?: ProviderMetadata;
				last_error?: PaymentError | null;
				metadata?: Metadata;
			},
		) => {
			const result = await update(
				"refunds",
				[{ field: "id", value: refundId }],
				data,
			);
			if (!result) {
				throw new Error(`Refund ${refundId} not found`);
			}
			return hydrateOne(result);
		},

		updateRefundStatusIfCurrent: async (
			refundId: string,
			currentStatuses: RefundStatus[],
			data: Parameters<InternalAdapter["updateRefundStatusIfCurrent"]>[2],
		) => {
			const result = await update(
				"refunds",
				[
					{ field: "id", value: refundId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				data,
			);
			return result ? hydrateOne(result) : null;
		},

		listRefunds: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						payment_intent_id?: string;
						customer_id?: string;
						status?: RefundStatus;
						created_gt?: Date;
						created_gte?: Date;
						created_lt?: Date;
						created_lte?: Date;
				  }
				| undefined,
		) => {
			const filters: Where[] = [];

			if (where?.payment_intent_id)
				filters.push({
					field: "payment_intent_id",
					value: where.payment_intent_id,
				});
			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.status) filters.push({ field: "status", value: where.status });
			if (where?.created_gt)
				filters.push({
					field: "created_at",
					value: where.created_gt,
					operator: "gt",
				});
			if (where?.created_gte)
				filters.push({
					field: "created_at",
					value: where.created_gte,
					operator: "gte",
				});
			if (where?.created_lt)
				filters.push({
					field: "created_at",
					value: where.created_lt,
					operator: "lt",
				});
			if (where?.created_lte)
				filters.push({
					field: "created_at",
					value: where.created_lte,
					operator: "lte",
				});
			const { rows: results, hasMore } = await cursorPage("refunds", filters, {
				limit,
				startingAfter: starting_after,
				endingBefore: ending_before,
			});

			return {
				object: "list" as const,
				data: await hydrateMany(results),
				has_more: hasMore,
			};
		},
	};
};
