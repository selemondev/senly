import { createHash } from "node:crypto";

import {
	ProviderEventRecordStatus,
	type SettledProviderCallbackOutcome,
} from "@senly/machines";
import { type Currency, ProviderCallbackOutcome } from "@senly/shared";
import * as z from "zod";

import { isUniqueConstraintViolation } from "@/core/idempotency";
import { fromBaseUnits } from "@/core/payments/asset-amount";
import type {
	ProviderAsset,
	ProviderFact,
	TransferFact,
} from "@/core/payments/contract";
import type { WindowStreamStoreResult } from "@/core/payments/observe/window-stream";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";

import {
	type CallbackLogContext,
	receiptLinks,
	recordPulledCallback,
} from "./callback-log";
import { INBOUND_EVENT_ACCOUNT } from "./pipeline";

export type ObservedTransferOutcome = "recovered" | "duplicate" | "unmatched";

const OBSERVED_CALLBACK_OUTCOMES: Readonly<
	Record<
		Exclude<ObservedTransferOutcome, "duplicate">,
		SettledProviderCallbackOutcome
	>
> = {
	recovered: ProviderCallbackOutcome.PROCESSED,
	unmatched: ProviderCallbackOutcome.UNMATCHED,
};

const SHA256_HEX = /^[0-9a-f]{64}$/i;

const redactPayer = (payer: string | null): string | null => {
	if (payer === null || payer === "") return null;
	if (SHA256_HEX.test(payer)) return "[redacted]";
	return `****${payer.slice(-3)}`;
};

const callbackFactValue = z.union([z.string(), z.number(), z.null()]);

const redactedTransferBody = (fact: TransferFact, minorAmount: number) => {
	const extra = Object.fromEntries(
		Object.entries(fact.facts).flatMap(([key, value]) => {
			const parsed = callbackFactValue.safeParse(value);
			return parsed.success ? [[key, parsed.data]] : [];
		}),
	);
	return {
		...extra,
		transaction_id: fact.transaction,
		receipt: fact.receipt,
		network: fact.network,
		asset_id: fact.assetId,
		from: redactPayer(fact.from),
		to: fact.to,
		amount: minorAmount,
		occurred_at: fact.occurredAt.toISOString(),
		match_key: fact.matchKeys[0] ?? null,
	};
};

export type ObservedTransferContext = CallbackLogContext & {
	internalAdapter: Pick<
		InternalAdapter,
		| "findProviderEventRecord"
		| "createProviderEventRecord"
		| "findPaymentReceiptByProviderTransactionId"
	>;
	logger?: Pick<PaymentContext["logger"], "warn">;
};

export interface IngestObservedTransfersInput {
	context: ObservedTransferContext;
	provider: string;
	kind: string;
	asset: Pick<ProviderAsset, "decimals" | "step" | "unit">;
	currency: Currency;
	now: Date;
	facts: readonly ProviderFact[];
	apply: (fact: TransferFact) => Promise<ObservedTransferOutcome>;
}

const recordObservedEvent = async (
	context: ObservedTransferContext,
	input: {
		provider: string;
		eventId: string;
		redactedBody: Record<string, string | number | null>;
		paymentIntentId: string | null;
		now: Date;
	},
): Promise<string | null> => {
	const rawPayload = JSON.stringify(input.redactedBody);
	const payloadHash = createHash("sha256").update(rawPayload).digest("hex");
	try {
		const record = await context.internalAdapter.createProviderEventRecord({
			provider: input.provider,
			provider_account_id: INBOUND_EVENT_ACCOUNT,
			event_id: input.eventId,
			event_type: "transfer.observed",
			raw_payload: rawPayload,
			payload_hash: payloadHash,
			status: ProviderEventRecordStatus.PROCESSED,
			payment_intent_id: input.paymentIntentId,
			processed_at: input.now,
		});
		return record.id;
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) throw error;
		const existing = await context.internalAdapter.findProviderEventRecord(
			input.provider,
			INBOUND_EVENT_ACCOUNT,
			input.eventId,
		);
		return existing?.id ?? null;
	}
};

export const ingestObservedTransfers = async (
	input: IngestObservedTransfersInput,
): Promise<WindowStreamStoreResult> => {
	const summary: WindowStreamStoreResult = {
		transactions: 0,
		recovered: 0,
		duplicates: 0,
		unmatched: 0,
		errors: 0,
	};

	for (const fact of input.facts) {
		if (fact.kind !== "transfer") continue;
		summary.transactions += 1;
		try {
			const seen = await input.context.internalAdapter.findProviderEventRecord(
				input.provider,
				INBOUND_EVENT_ACCOUNT,
				fact.transaction,
			);
			if (seen) {
				summary.duplicates += 1;
				continue;
			}

			const outcome = await input.apply(fact);
			if (outcome === "duplicate") {
				summary.duplicates += 1;
				continue;
			}
			if (outcome === "recovered") summary.recovered += 1;
			else summary.unmatched += 1;

			const minorAmount = fromBaseUnits(fact.amount, input.asset).value.amount;
			const redactedBody = redactedTransferBody(fact, minorAmount);
			const links = await receiptLinks(
				input.context,
				input.provider,
				fact.receipt,
			);
			const eventRecordId = await recordObservedEvent(input.context, {
				provider: input.provider,
				eventId: fact.transaction,
				redactedBody,
				paymentIntentId: links.payment_intent_id ?? null,
				now: input.now,
			});
			await recordPulledCallback(input.context, {
				provider: input.provider,
				kind: input.kind,
				redactedBody,
				receipt: fact.receipt,
				amount: minorAmount,
				currency: input.currency,
				outcome: OBSERVED_CALLBACK_OUTCOMES[outcome],
				provider_event_record_id: eventRecordId,
			});
		} catch (error) {
			summary.errors += 1;
			input.context.logger?.warn(
				"Observed stream: failed to store a transfer fact (skipped)",
				{
					provider: {
						provider: input.provider,
						providerTransactionId: fact.transaction,
					},
					error: {
						name: error instanceof Error ? error.name : "Error",
						message: error instanceof Error ? error.message : String(error),
					},
				},
			);
		}
	}

	return summary;
};
