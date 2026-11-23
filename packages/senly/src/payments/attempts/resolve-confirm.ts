import { ApiError } from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";

import { refuseUnchargeableAmount } from "../money-scale";
import type { PaymentRoute, PaymentSelection } from "../payment-method-router";
import type { ProviderRegistry, RefusalAudience } from "../provider-registry";
import {
	isLivePaymentAttempt,
	readAttemptRound,
	type AttemptRoundReader,
} from "./attempt-rounds";

export type WirePaymentMethod = {
	provider: string;
	phone: string | null;
};

export type ConfirmTarget = {
	id: string | null;
	amount: number;
	currency: string;
	test_clock_id?: string | null;
};

export type ResolveConfirmContext = {
	paymentRegistry: ProviderRegistry;
	internalAdapter: AttemptRoundReader;
};

export type ResolveConfirmInput = {
	intent: ConfirmTarget;
	paymentMethod: WirePaymentMethod;
	audience?: RefusalAudience;
};

const wireSelection = (
	registry: ProviderRegistry,
	input: ResolveConfirmInput,
): PaymentSelection => {
	const { provider, phone } = input.paymentMethod;
	const testClockId = input.intent.test_clock_id ?? null;
	if (!registry.has(provider, testClockId)) {
		throw registry.refusal(provider, input.audience ?? "buyer");
	}
	const network = registry
		.adapter(provider, testClockId)
		.describe()
		.networks.find(
			(candidate) =>
				candidate.flow === "PUSH_PROMPT" && candidate.payer.type === "phone",
		);
	if (!network) {
		throw new ApiError(
			SENLY_BASE_ERROR_CODES.PAYMENT_METHOD_INACTIVE.message,
			"PAYMENT_METHOD_INACTIVE",
			400,
			{ provider },
		);
	}
	return {
		type: network.methodType,
		network: network.id,
		asset: null,
		payer: phone,
		channel: "checkout",
	};
};

const refuseUnavailableNetwork = (
	registry: ProviderRegistry,
	selection: PaymentSelection,
): void => {
	const owner = registry.router().byNetwork(selection.network);
	if (owner?.network.flow === "PAYER_TRANSFER") {
		throw new ApiError(
			`${owner.network.name} is not reachable right now, so Senly cannot watch for the transfer. Choose another payment method.`,
			"PAYMENT_NETWORK_UNAVAILABLE",
			400,
			{ network: owner.network.id },
		);
	}
};

const refuseLiveAttempt = async (
	reader: AttemptRoundReader,
	intentId: string,
): Promise<void> => {
	const { attempts } = await readAttemptRound(reader, intentId);
	const prompted = attempts.find(
		(attempt) =>
			isLivePaymentAttempt(attempt) &&
			attempt.status !== "OUTCOME_UNKNOWN" &&
			attempt.sent_at !== null,
	);
	if (prompted) {
		throw new ApiError(
			`Payment intent ${intentId} has a payment prompt in progress on attempt ${prompted.id}`,
			"PAYMENT_INTENT_ALREADY_PROCESSING",
			409,
			{ payment_attempt: prompted.id },
		);
	}
};

export const resolveConfirm = async (
	context: ResolveConfirmContext,
	input: ResolveConfirmInput,
): Promise<PaymentRoute> => {
	const selection = wireSelection(context.paymentRegistry, input);
	refuseUnavailableNetwork(context.paymentRegistry, selection);
	const route = context.paymentRegistry.router().route(selection, {
		currency: input.intent.currency,
		testClock: Boolean(input.intent.test_clock_id),
	});
	refuseUnchargeableAmount(input.intent.amount, route.asset);
	if (input.intent.id !== null) {
		await refuseLiveAttempt(context.internalAdapter, input.intent.id);
	}
	return route;
};
