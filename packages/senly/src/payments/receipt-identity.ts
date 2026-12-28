import { createHash } from "node:crypto";

import { ProviderEventRecordStatus } from "@senly/machines";
import type { CallbackSource } from "@senly/provider";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { sealSecret } from "@/core/security/secret-box";
import type {
	PaymentContext,
	PaymentReceiptInsert,
} from "@/core/types/context";

const digest = (value: string) =>
	createHash("sha256").update(value).digest("hex");

export async function receiptOwnedElsewhere(
	ctx: PaymentContext,
	source: CallbackSource,
	network: string,
	receipt: string,
) {
	const [existing] = await getAdapterOperations(ctx.adapter).findMany(
		"payment_receipts",
		[
			{ field: "network", value: network },
			{ field: "provider_transaction_id", value: receipt },
			{
				field: "account",
				operator: "in",
				value: [source.account, "", "default"],
			},
			{ field: "simulated", value: false },
			{ field: "provider", operator: "ne", value: source.registration },
		],
		{ limit: 1, select: ["id"] },
	);
	return !!existing;
}

export async function createConfiguredReceipt(
	ctx: PaymentContext,
	source: CallbackSource,
	input: Omit<PaymentReceiptInsert, "provider" | "account" | "simulated">,
) {
	const { registration, providerId, account } = source;
	const { network, provider_transaction_id: receipt } = input;
	const store = ctx.internalAdapter;
	if (await receiptOwnedElsewhere(ctx, source, network, receipt)) return null;
	const payload = JSON.stringify([registration, network, account, receipt]);
	try {
		return await runWithTransaction(
			ctx.adapter,
			async () => {
				await store.createProviderEventRecord({
					provider: providerId,
					provider_account_id: digest(
						JSON.stringify(["receipt", network, account]),
					),
					event_id: digest(receipt),
					event_type: "provider.receipt",
					payload_hash: digest(payload),
					raw_payload: sealSecret(payload, ctx.secret, "field-encryption"),
					status: ProviderEventRecordStatus.PROCESSED,
					processed_at: realClock.now(),
				});
				return store.createPaymentReceipt({
					...input,
					provider: registration,
					account,
				});
			},
			{ requireTransaction: true, nested: "savepoint" },
		);
	} catch (error) {
		if (
			isUniqueConstraintViolation(error) &&
			(await receiptOwnedElsewhere(ctx, source, network, receipt))
		)
			return null;
		throw error;
	}
}
