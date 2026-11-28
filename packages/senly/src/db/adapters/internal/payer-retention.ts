import { RefundStatus } from "@senly/shared";

import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import {
	type PayerIdentifierType,
	removePayer,
} from "@/core/payments/payer-identifier";
import { payerHash } from "@/core/security/instance-key";
import type { InternalAdapter, RefundPartyRecord } from "@/core/types/context";
import type {
	DbPaymentReceipt,
	DbRefundParty,
} from "@/core/types/db/schema/db";

type PayerRetentionMethodKeys =
	| "createRefundParty"
	| "listRefundPartiesForRefunds"
	| "purgeExpiredPayerAddresses";

const FINAL_ATTEMPT_STATUSES = [
	"SUCCEEDED",
	"SUCCEEDED_LATE",
	"FAILED",
	"SUPERSEDED",
] as const;

const TERMINAL_UNSETTLED_RECEIPT_STATUSES = ["IGNORED", "DROPPED"] as const;

const FINAL_REFUND_STATUSES: ReadonlySet<string> = new Set([
	RefundStatus.SUCCEEDED,
	RefundStatus.FAILED,
	RefundStatus.CANCELED,
]);

const REFUND_PARTY_SCAN_PAGE = 200;
const MAX_REFUND_PARTY_SCAN_PAGES = 10;
const REFUND_LOOKUP_CHUNK = 500;

const toRefundPartyRecord = (row: DbRefundParty): RefundPartyRecord => ({
	id: addPrefix("refund_parties", row.id),
	refund_id: addPrefix("refunds", row.refund_id),
	role: row.role,
	payer_type: row.payer_type,
	payer_identifier: row.payer_identifier,
	payer_hash: row.payer_hash,
	created_at: toUnix(row.created_at)!,
});

export const createPayerRetentionMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, PayerRetentionMethodKeys> => {
	const { adapter, create, findMany, options } = ctx;

	return {
		createRefundParty: async (input) => {
			const payerType: PayerIdentifierType | null =
				input.payer_type === "phone" || input.payer_type === "address"
					? input.payer_type
					: null;
			const hash =
				input.payer_hash !== undefined
					? input.payer_hash
					: options.instanceSecret && payerType
						? payerHash(options.instanceSecret, {
								type: payerType,
								value: input.payer_identifier,
							})
						: null;
			const row = await create("refund_parties", {
				refund_id: stripPrefix(input.refund_id),
				role: input.role,
				payer_type: input.payer_type,
				payer_identifier: input.payer_identifier,
				payer_hash: hash,
				created_at: realClock.now(),
			});
			return toRefundPartyRecord(row);
		},

		listRefundPartiesForRefunds: async (refundIds) => {
			const unique = [...new Set(refundIds.map(stripPrefix))];
			if (unique.length === 0) return [];
			const collected: RefundPartyRecord[] = [];
			for (let at = 0; at < unique.length; at += REFUND_LOOKUP_CHUNK) {
				const chunk = unique.slice(at, at + REFUND_LOOKUP_CHUNK);
				const rows = await findMany(
					"refund_parties",
					[{ field: "refund_id", value: chunk, operator: "in" }],
					{
						limit: chunk.length * 4,
						sortBy: { field: "created_at", direction: "asc" },
					},
				);
				collected.push(...rows.map(toRefundPartyRecord));
			}
			return collected;
		},

		purgeExpiredPayerAddresses: async (before, limit, now) => {
			if (limit <= 0) return 0;
			let remaining = limit;

			const receiptIds: string[] = [];
			const seenReceipts = new Set<string>();
			const collectReceiptRows = (rows: readonly DbPaymentReceipt[]) => {
				for (const row of rows) {
					const id = String(row.id);
					if (seenReceipts.has(id)) continue;
					seenReceipts.add(id);
					receiptIds.push(id);
					if (receiptIds.length >= limit) break;
				}
			};

			const settledReceipts = await findMany(
				"payment_receipts",
				[
					{ field: "payer_type", value: "address" },
					{ field: "payer_removed_at", value: null },
					{ field: "status", value: "SETTLED" },
					{ field: "settled_at", value: before, operator: "lte" },
				],
				{
					limit: remaining,
					sortBy: { field: "settled_at", direction: "asc" },
				},
			);
			collectReceiptRows(settledReceipts);

			if (receiptIds.length < limit) {
				const settledWithoutTimestamp = await findMany(
					"payment_receipts",
					[
						{ field: "payer_type", value: "address" },
						{ field: "payer_removed_at", value: null },
						{ field: "status", value: "SETTLED" },
						{ field: "settled_at", value: null },
						{ field: "updated_at", value: before, operator: "lte" },
					],
					{
						limit: limit - receiptIds.length,
						sortBy: { field: "updated_at", direction: "asc" },
					},
				);
				collectReceiptRows(settledWithoutTimestamp);
			}

			if (receiptIds.length < limit) {
				const closedReceipts = await findMany(
					"payment_receipts",
					[
						{ field: "payer_type", value: "address" },
						{ field: "payer_removed_at", value: null },
						{
							field: "status",
							value: [...TERMINAL_UNSETTLED_RECEIPT_STATUSES],
							operator: "in",
						},
						{ field: "updated_at", value: before, operator: "lte" },
					],
					{
						limit: limit - receiptIds.length,
						sortBy: { field: "updated_at", direction: "asc" },
					},
				);
				collectReceiptRows(closedReceipts);
			}

			remaining = limit - receiptIds.length;
			const attemptIds: string[] = [];
			if (remaining > 0) {
				const attempts = await findMany(
					"payment_attempts",
					[
						{ field: "payer_type", value: "address" },
						{ field: "payer_removed_at", value: null },
						{
							field: "status",
							value: [...FINAL_ATTEMPT_STATUSES],
							operator: "in",
						},
						{ field: "updated_at", value: before, operator: "lte" },
					],
					{
						limit: remaining,
						sortBy: { field: "updated_at", direction: "asc" },
					},
				);
				for (const row of attempts) attemptIds.push(row.id);
			}

			remaining = limit - receiptIds.length - attemptIds.length;
			const refundPartyIds: string[] = [];
			if (remaining > 0) {
				const seenParties = new Set<string>();
				let afterCreatedAt: Date | undefined;
				for (let page = 0; page < MAX_REFUND_PARTY_SCAN_PAGES; page += 1) {
					const candidates = await findMany(
						"refund_parties",
						[
							{ field: "payer_type", value: "address" },
							{ field: "created_at", value: before, operator: "lte" },
							...(afterCreatedAt
								? [
										{
											field: "created_at",
											value: afterCreatedAt,
											operator: "gt" as const,
										},
									]
								: []),
						],
						{
							limit: REFUND_PARTY_SCAN_PAGE,
							sortBy: { field: "created_at", direction: "asc" },
						},
					);
					if (candidates.length === 0) break;
					const refundIds = [
						...new Set(candidates.map((row) => String(row.refund_id))),
					];
					const refunds = await findMany(
						"refunds",
						[{ field: "id", value: refundIds, operator: "in" }],
						{ limit: refundIds.length },
					);
					const refundById = new Map(
						refunds.map((row) => [String(row.id), row]),
					);
					for (const party of candidates) {
						const partyId = String(party.id);
						if (seenParties.has(partyId)) continue;
						seenParties.add(partyId);
						const refund = refundById.get(String(party.refund_id));
						if (!refund || !FINAL_REFUND_STATUSES.has(refund.status)) continue;
						const finalAt =
							refund.succeeded_at ??
							refund.failed_at ??
							refund.canceled_at ??
							refund.updated_at;
						if (finalAt.getTime() <= before.getTime()) {
							refundPartyIds.push(partyId);
							if (refundPartyIds.length >= remaining) break;
						}
					}
					if (
						refundPartyIds.length >= remaining ||
						candidates.length < REFUND_PARTY_SCAN_PAGE
					) {
						break;
					}
					const lastCreatedAt = candidates.at(-1)?.created_at;
					if (!(lastCreatedAt instanceof Date)) break;
					afterCreatedAt = lastCreatedAt;
				}
			}

			if (
				receiptIds.length === 0 &&
				attemptIds.length === 0 &&
				refundPartyIds.length === 0
			) {
				return 0;
			}

			const removed = await removePayer(
				adapter,
				{
					receiptIds,
					attemptIds,
					refundPartyIds,
					instanceSecret: options.instanceSecret,
				},
				now,
			);
			return removed.attempts + removed.receipts + removed.refundParties;
		},
	};
};
