import { randomBytes } from "node:crypto";

import { ApiError } from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import { money, parseCurrency } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import type { ConfirmPaymentMethod } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";

import { toBaseUnits } from "../asset-amount";
import type { NextActionBody } from "../contract";
import { refuseUnchargeableAmount } from "../money-scale";
import type { PaymentRoute, PaymentSelection } from "../payment-method-router";
import type { ProviderRegistry, RefusalAudience } from "../provider-registry";
import {
	isLivePaymentAttempt,
	readAttemptRound,
	type AttemptRoundReader,
} from "./attempt-rounds";

export type LegacyWirePaymentMethod = {
	provider: string;
	phone: string | null;
};

export type WirePaymentMethod = ConfirmPaymentMethod | LegacyWirePaymentMethod;

export type ConfirmTarget = {
	id: string | null;
	customer_id?: string | null;
	amount: number;
	currency: string;
	test_clock_id?: string | null;
};

export type ResolveConfirmContext = {
	paymentRegistry: ProviderRegistry;
	internalAdapter: AttemptRoundReader &
		Partial<Pick<InternalAdapter, "findPaymentMethodPayer">>;
};

export type ResolveConfirmInput = {
	intent: ConfirmTarget;
	paymentMethod: WirePaymentMethod;
	audience?: RefusalAudience;
};

export type PreparedConfirm = PaymentRoute & {
	readonly prepared: {
		readonly expectedAmount: bigint;
		readonly offset: bigint;
		readonly amount: bigint;
		readonly account: string;
		readonly matchKeys: readonly string[];
		readonly nextAction: NextActionBody;
	} | null;
};

const isSavedMethodRef = (
	method: WirePaymentMethod,
): method is { id: string } => "id" in method;

const isLegacyMethod = (
	method: WirePaymentMethod,
): method is LegacyWirePaymentMethod => "provider" in method;

const legacySelection = (
	registry: ProviderRegistry,
	input: {
		provider: string;
		phone: string | null;
		testClockId: string | null;
		audience?: RefusalAudience;
	},
): PaymentSelection => {
	const { provider, phone, testClockId } = input;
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

const wireSelection = async (
	context: ResolveConfirmContext,
	input: ResolveConfirmInput,
): Promise<PaymentSelection> => {
	const testClockId = input.intent.test_clock_id ?? null;
	const method = input.paymentMethod;
	if (isLegacyMethod(method)) {
		return legacySelection(context.paymentRegistry, {
			provider: method.provider,
			phone: method.phone,
			testClockId,
			audience: input.audience,
		});
	}
	if (isSavedMethodRef(method)) {
		const saved = await context.internalAdapter.findPaymentMethodPayer?.(
			method.id,
		);
		if (!saved) {
			throw new ApiError(
				`Payment method ${method.id} not found`,
				"PAYMENT_METHOD_NOT_FOUND",
				404,
			);
		}
		if (
			input.intent.customer_id &&
			saved.customer_id &&
			stripPrefix(saved.customer_id) !== stripPrefix(input.intent.customer_id)
		) {
			throw new ApiError(
				`Payment method ${method.id} does not belong to customer ${input.intent.customer_id}`,
				"PAYMENT_METHOD_NOT_FOUND",
				404,
			);
		}
		return legacySelection(context.paymentRegistry, {
			provider: saved.provider,
			phone: saved.payer?.value ?? null,
			testClockId,
			audience: input.audience,
		});
	}
	if (method.type === "mobile_money") {
		return {
			type: "mobile_money",
			network: method.network,
			asset: null,
			payer: method.phone,
			channel: "checkout",
		};
	}
	return {
		type: "stablecoin",
		network: method.network,
		asset: method.asset,
		payer: null,
		channel: "checkout",
	};
};

const refuseUnavailableNetwork = (
	registry: ProviderRegistry,
	selection: PaymentSelection,
): void => {
	const owner = registry.router().byNetwork(selection.network);
	if (
		owner?.network.flow === "PAYER_TRANSFER" &&
		registry.has(owner.adapter.id) &&
		registry.callsFor(owner.adapter).breaker(owner.network.id).opened
	) {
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
): Promise<PreparedConfirm> => {
	const selection = await wireSelection(context, input);
	refuseUnavailableNetwork(context.paymentRegistry, selection);
	const route = context.paymentRegistry.router().route(selection, {
		currency: input.intent.currency,
		testClock: Boolean(input.intent.test_clock_id),
	});
	refuseUnchargeableAmount(input.intent.amount, route.asset);
	if (input.intent.id !== null) {
		await refuseLiveAttempt(context.internalAdapter, input.intent.id);
	}
	let prepared: PreparedConfirm["prepared"] = null;
	if (route.network.flow === "PAYER_TRANSFER" && route.adapter.collect) {
		const expectedAmount = toBaseUnits(
			money(input.intent.amount, parseCurrency(input.intent.currency)),
			route.asset,
		);
		const offset = 0n;
		const outcome = route.adapter.collect.prepare({
			reference: input.intent.id ?? "",
			network: route.network.id,
			assetId: route.asset.id,
			payer: route.payer,
			expectedAmount,
			offset,
			entropy: randomBytes(16),
		});
		if (outcome.kind === "refused") {
			throw new ApiError(
				`Payment could not be prepared on ${route.network.name}`,
				outcome.code,
				400,
				{ network: route.network.id, asset: route.asset.id },
			);
		}
		prepared = {
			expectedAmount,
			offset,
			amount: outcome.amount,
			account: outcome.account,
			matchKeys: outcome.matchKeys,
			nextAction: outcome.nextAction,
		};
	}
	return Object.freeze({ ...route, prepared });
};
