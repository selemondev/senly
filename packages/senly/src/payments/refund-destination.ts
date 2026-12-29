import { ApiError } from "@senly/errors";
import * as z from "zod";

import { now } from "@/core/context/clock";
import type { RefundDestinationRefusal } from "@/core/payments/contract";
import { maskRefundAddress } from "@/core/payments/recorded-refund";
import type { RefundScreeningResult } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { ScreenTransferInput, SenlyOptions } from "@/core/types/init";

export const REFUND_SCREENING_TIMEOUT_MS = 5_000;

export interface RefundScreening {
	result: RefundScreeningResult;
	screenedAt: Date;
}

export interface RefundDestinationTarget {
	network: string;
	assetId: string;
	address: string;
}

const REFUSAL_MESSAGES: Record<RefundDestinationRefusal, string> = {
	invalid: "is not an address on this network",
	checksum:
		"does not carry a valid checksum; copy it exactly as the customer's wallet shows it",
	zero_address: "is the zero address",
	token_contract: "is the token contract of an asset on this network",
	receiving_account: "is this server's own receiving account",
	look_alike:
		"differs from the paying address but shares its first 4 and last 4 characters, so it may be a look-alike address",
};

export const checkRefundDestination = async (
	context: Pick<PaymentContext, "internalAdapter" | "paymentRegistry">,
	input: {
		intent: { id: string; test_clock_id?: string | null };
		destination: string;
		destinationOverride: boolean;
	},
): Promise<RefundDestinationTarget> => {
	const { internalAdapter, paymentRegistry } = context;
	const attempt = (
		await internalAdapter.listPaymentAttemptsForIntent(input.intent.id)
	).find(
		(candidate) =>
			candidate.status === "SUCCEEDED" || candidate.status === "SUCCEEDED_LATE",
	);
	if (attempt === undefined) {
		throw new ApiError(
			`Payment intent ${input.intent.id} has no settled payment attempt to refund`,
			"REFUND_PAYMENT_INTENT_NOT_SUCCEEDED",
			400,
		);
	}
	const owner = paymentRegistry.router().byNetwork(attempt.network, {
		testClock: (input.intent.test_clock_id ?? null) !== null,
	});
	const check = owner?.adapter.collect?.refundDestination;
	if (check === undefined) {
		throw new ApiError(
			`Network ${attempt.network} cannot check refund destinations on this server`,
			"PAYMENT_CAPABILITY_UNSUPPORTED",
			409,
		);
	}
	const payer =
		(await internalAdapter.findSettledReceiptForPaymentIntent(input.intent.id))
			?.payer_identifier ??
		attempt.payer_identifier ??
		null;
	const verdict = check({
		network: attempt.network,
		destination: input.destination,
		payer,
	});
	if (verdict.type === "refused") {
		throw new ApiError(
			`Refund destination ${maskRefundAddress(input.destination)} ${REFUSAL_MESSAGES[verdict.reason]}`,
			"REFUND_DESTINATION_REFUSED",
			400,
			{ param: "destination", location: "body", reason: verdict.reason },
		);
	}
	if (!verdict.matchesPayer && !input.destinationOverride) {
		throw new ApiError(
			payer === null
				? `No paying address is on record for payment intent ${input.intent.id}, so refund destination ${maskRefundAddress(input.destination)} cannot be matched to it; confirm it with the customer and send destination_override: true`
				: `Refund destination ${maskRefundAddress(input.destination)} is not the address that paid; confirm it with the customer and send destination_override: true`,
			"REFUND_DESTINATION_OVERRIDE_REQUIRED",
			400,
			{ param: "destination_override", location: "body" },
		);
	}
	return {
		network: attempt.network,
		assetId: attempt.asset_id,
		address: verdict.address,
	};
};

const verdictSchema = z.enum(["clear", "review"]);

export const screenRefundDestination = async (
	screen: SenlyOptions["screenTransfer"],
	input: Omit<ScreenTransferInput, "kind">,
): Promise<RefundScreening | null> => {
	if (screen === undefined) return null;
	const signal = AbortSignal.timeout(REFUND_SCREENING_TIMEOUT_MS);
	const timedOut = Promise.withResolvers<RefundScreeningResult>();
	signal.addEventListener("abort", () => timedOut.resolve("unavailable"), {
		once: true,
	});
	const answered = (async (): Promise<RefundScreeningResult> => {
		const parsed = verdictSchema.safeParse(
			await screen({ kind: "refund_destination", ...input }, signal),
		);
		return parsed.success ? parsed.data : "unavailable";
	})();
	const result = await Promise.race([answered, timedOut.promise]).catch(
		(): RefundScreeningResult => "unavailable",
	);
	return { result, screenedAt: now() };
};
