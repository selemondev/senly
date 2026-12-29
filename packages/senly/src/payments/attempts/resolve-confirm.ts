import { randomBytes } from "node:crypto";

import { ApiError } from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import { money, parseCurrency } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";
import type { ConfirmPaymentMethod } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { RedisClient } from "@/core/types/redis";

import { toBaseUnits } from "../asset-amount";
import { ConfiguredPrompt } from "../configured-prompt";
import type { NextActionBody } from "../contract";
import { refuseUnchargeableAmount } from "../money-scale";
import { isNetworkAvailableForPayment } from "../observe/network-availability";
import type { PaymentRoute, PaymentSelection } from "../payment-method-router";
import type { ProviderRegistry, RefusalAudience } from "../provider-registry";
import {
	isLivePaymentAttempt,
	readAttemptRound,
	type AttemptRoundReader,
} from "./attempt-rounds";

export type ProviderPhoneMethod = {
	provider: string;
	phone: string | null;
};

export type WirePaymentMethod = ConfirmPaymentMethod | ProviderPhoneMethod;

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
		Partial<
			Pick<
				InternalAdapter,
				"findPaymentMethodPayer" | "findProviderNetworkHealth"
			>
		>;
	redis?: RedisClient | null;
};

export type ResolveConfirmInput = {
	intent: ConfirmTarget;
	paymentMethod: WirePaymentMethod;
	audience?: RefusalAudience;
	prepare?: boolean;
	payWithReference?: boolean;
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

const isProviderPhoneMethod = (
	method: WirePaymentMethod,
): method is ProviderPhoneMethod => "provider" in method;

const providerPhoneSelection = (
	registry: ProviderRegistry,
	input: {
		provider: string;
		currency: string;
		phone: string | null;
		testClockId: string | null;
		audience?: RefusalAudience;
	},
): PaymentSelection => {
	const { provider, phone, testClockId } = input;
	if (!registry.has(provider, testClockId)) {
		throw registry.refusal(provider, input.audience ?? "buyer");
	}
	const [network, other] = registry
		.adapter(provider, testClockId)
		.describe()
		.networks.filter(
			(candidate) =>
				candidate.flow === "PUSH_PROMPT" &&
				candidate.payer.type === "phone" &&
				candidate.assets.some((asset) => asset.unit === input.currency),
		);
	if (!network || other) {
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
	if (isProviderPhoneMethod(method)) {
		return providerPhoneSelection(context.paymentRegistry, {
			provider: method.provider,
			currency: input.intent.currency,
			phone: method.phone,
			testClockId,
			audience: input.audience,
		});
	}
	if (isSavedMethodRef(method)) {
		const saved = await context.internalAdapter.findPaymentMethodPayer?.(
			method.id,
		);
		const ownedByIntentCustomer =
			saved !== null &&
			saved !== undefined &&
			Boolean(input.intent.customer_id) &&
			Boolean(saved.customer_id) &&
			stripPrefix(saved.customer_id!) ===
				stripPrefix(input.intent.customer_id!);
		if (!ownedByIntentCustomer) {
			const message =
				input.audience === "buyer"
					? "Payment method not found"
					: saved &&
						  input.intent.customer_id &&
						  saved.customer_id &&
						  stripPrefix(saved.customer_id) !==
								stripPrefix(input.intent.customer_id)
						? `Payment method ${method.id} does not belong to customer ${input.intent.customer_id}`
						: `Payment method ${method.id} not found`;
			throw new ApiError(message, "PAYMENT_METHOD_NOT_FOUND", 404);
		}
		return providerPhoneSelection(context.paymentRegistry, {
			provider: saved.provider,
			currency: input.intent.currency,
			phone: saved.payer?.type === "phone" ? saved.payer.value : null,
			testClockId,
			audience: input.audience,
		});
	}
	if (method.type === "mobile_money") {
		return {
			type: "mobile_money",
			network: method.network,
			asset: null,
			payer: method.phone ?? null,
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

const availableNetwork = async (
	context: ResolveConfirmContext,
	selection: PaymentSelection,
	testClock: boolean,
) => {
	const registry = context.paymentRegistry;
	const router = registry.router();
	const owner = router.byNetwork(selection.network, { testClock });
	if (owner?.network.flow === "PAYER_TRANSFER") {
		const stream = owner.adapter.observe
			?.streams()
			.find((candidate) => candidate.network === owner.network.id);
		const observable =
			testClock ||
			(stream !== undefined &&
				router.byStream(owner.adapter.id, stream.id) !== null);
		const breakerOpen =
			!testClock &&
			registry.has(owner.adapter.id) &&
			registry.callsFor(owner.adapter).breaker(owner.network.id).opened;
		const available = await isNetworkAvailableForPayment(context, owner, {
			testClock,
		});
		if (!observable || breakerOpen || !available) {
			throw new ApiError(
				`${owner.network.name} is not reachable right now, so Senly cannot watch for the transfer. Choose another payment method.`,
				"PAYMENT_NETWORK_UNAVAILABLE",
				400,
				{ network: owner.network.id },
			);
		}
	}
	return owner;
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

export const prepareConfirmRoute = (
	route: PaymentRoute,
	intent: Pick<ConfirmTarget, "id" | "amount" | "currency">,
): PreparedConfirm["prepared"] => {
	if (route.flow !== "PAYER_TRANSFER" || !route.adapter.collect) {
		return null;
	}
	const expectedAmount = toBaseUnits(
		money(intent.amount, parseCurrency(intent.currency)),
		route.asset,
	);
	const offset = 0n;
	const outcome = route.adapter.collect.prepare({
		reference: intent.id ?? "",
		network: route.network.id,
		assetId: route.asset.id,
		payer: route.payer,
		expectedAmount,
		offset,
		entropy: randomBytes(16),
	});
	if (outcome.type === "refused") {
		throw new ApiError(
			`Payment could not be prepared on ${route.network.name}`,
			outcome.code,
			400,
			{ network: route.network.id, asset: route.asset.id },
		);
	}
	return {
		expectedAmount,
		offset,
		amount: outcome.amount,
		account: outcome.account,
		matchKeys: outcome.matchKeys,
		nextAction: outcome.nextAction,
	};
};

export const confirmAccount = (
	route: PaymentRoute,
	prepared: PreparedConfirm["prepared"],
): string => prepared?.account ?? route.network.accounts[0] ?? "";

export const resolveConfirm = async (
	context: ResolveConfirmContext,
	input: ResolveConfirmInput,
): Promise<PreparedConfirm> => {
	const testClock = Boolean(input.intent.test_clock_id);
	const selection = await wireSelection(context, input);
	const owner = await availableNetwork(context, selection, testClock);
	const asset =
		owner?.adapter instanceof ConfiguredPrompt
			? input.intent.currency
			: selection.asset;
	const route = context.paymentRegistry.router().route(
		{
			...selection,
			asset,
			payWithReference: input.payWithReference === true,
		},
		{ currency: input.intent.currency, testClock },
	);
	refuseUnchargeableAmount(input.intent.amount, route.asset);
	if (input.intent.id !== null) {
		await refuseLiveAttempt(context.internalAdapter, input.intent.id);
	}
	const prepared =
		input.prepare !== false ? prepareConfirmRoute(route, input.intent) : null;
	return Object.freeze({ ...route, prepared });
};
