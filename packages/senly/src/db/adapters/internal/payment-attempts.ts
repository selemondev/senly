import { SenlyError } from "@senly/errors";

import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import { addPrefix } from "@/core/db/utils";
import type {
	InternalAdapter,
	PaymentAttemptFlow,
	PaymentAttemptRecord,
	PaymentAttemptStatus,
} from "@/core/types/context";
import type { DbPaymentAttempt } from "@/core/types/db/schema/db";

type PaymentAttemptsMethodKeys =
	| "createPaymentAttempt"
	| "findPaymentAttempt"
	| "findPaymentAttemptByProviderReference"
	| "listPaymentAttemptsForIntent"
	| "updatePaymentAttemptStatusIfCurrent";

type AssetAmountColumn =
	| "asset_amount"
	| "asset_offset"
	| "asset_amount_received";

const INTEGER_STRING = /^-?\d+$/;

const assetAmount = (row: DbPaymentAttempt, column: AssetAmountColumn) => {
	const value: unknown = row[column];
	if (typeof value === "string" && INTEGER_STRING.test(value)) {
		return BigInt(value);
	}
	const received =
		typeof value === "string" ? "a non-integer string" : typeof value;
	throw new SenlyError(
		`payment_attempts.${column} arrived as ${received}; decimal(38, 0) columns must reach Senly as integer strings. Remove any custom pg NUMERIC type parser and the mysql2 \`decimalNumbers\` option.`,
	);
};

export const paymentAttemptRecord = (
	row: DbPaymentAttempt,
): PaymentAttemptRecord => ({
	id: addPrefix("payment_attempts", row.id),
	payment_intent_id: addPrefix("payment_intents", row.payment_intent_id),
	provider: row.provider,
	network: row.network,
	account: row.account,
	// SAFETY: the payment_attempt_flow enum allows only PaymentAttemptFlow values.
	flow: row.flow as PaymentAttemptFlow,
	// SAFETY: the payment_attempt_status enum allows only PaymentAttemptStatus values.
	status: row.status as PaymentAttemptStatus,
	reference: row.reference,
	provider_reference: row.provider_reference,
	link_reference: row.link_reference,
	payer_type: row.payer_type,
	payer_identifier: row.payer_identifier,
	payer_hash: row.payer_hash,
	amount: row.amount,
	currency: row.currency,
	asset_id: row.asset_id,
	asset_symbol: row.asset_symbol,
	asset_decimals: row.asset_decimals,
	asset_unit: row.asset_unit,
	asset_amount: assetAmount(row, "asset_amount"),
	asset_offset: assetAmount(row, "asset_offset"),
	asset_amount_received: assetAmount(row, "asset_amount_received"),
	next_action: row.next_action,
	last_error: row.last_error,
	raw: row.raw,
	receipt_id:
		row.receipt_id === null
			? null
			: addPrefix("payment_receipts", row.receipt_id),
	hint_reference: row.hint_reference,
	hint_checked_at: row.hint_checked_at,
	dunning_attempt: row.dunning_attempt,
	sent_at: row.sent_at,
	checked_at: row.checked_at,
	reconciliation_required_at: row.reconciliation_required_at,
	expires_at: row.expires_at,
	watch_until: row.watch_until,
	next_check_at: row.next_check_at,
	created_at: row.created_at,
	updated_at: row.updated_at,
});

export const createPaymentAttemptsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, PaymentAttemptsMethodKeys> => {
	const { create, findAll, findOne, update } = ctx;

	return {
		createPaymentAttempt: async (data) => {
			const { asset_amount, asset_offset, asset_amount_received, ...rest } =
				data;
			const row = await create("payment_attempts", {
				...rest,
				asset_amount: asset_amount.toString(),
				asset_offset: asset_offset?.toString(),
				asset_amount_received: asset_amount_received?.toString(),
				...createTimestampPair(),
			});
			return paymentAttemptRecord(row);
		},

		findPaymentAttempt: async (attemptId) => {
			const row = await findOne("payment_attempts", [
				{ field: "id", value: attemptId },
			]);
			return row ? paymentAttemptRecord(row) : null;
		},

		findPaymentAttemptByProviderReference: async (
			provider,
			providerReference,
		) => {
			const row = await findOne("payment_attempts", [
				{ field: "provider", value: provider },
				{ field: "provider_reference", value: providerReference },
			]);
			return row ? paymentAttemptRecord(row) : null;
		},

		listPaymentAttemptsForIntent: async (paymentIntentId) => {
			const rows = await findAll("payment_attempts", [
				{ field: "payment_intent_id", value: paymentIntentId },
			]);
			return rows.map(paymentAttemptRecord);
		},

		updatePaymentAttemptStatusIfCurrent: async (
			attemptId,
			currentStatuses,
			data,
		) => {
			const row = await update(
				"payment_attempts",
				[
					{ field: "id", value: attemptId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				data,
			);
			return row ? paymentAttemptRecord(row) : null;
		},
	};
};
