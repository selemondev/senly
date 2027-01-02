import { ApiError } from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import { parseCurrency } from "@senly/shared";
import * as z from "zod";

import {
	collectCheckoutPayment,
	requireChargeable,
} from "@/core/checkout/configured-payment";
import { filterBuyerPaymentOptions } from "@/core/payments/observe/network-availability";
import type {
	BuyerPaymentOption,
	CheckoutSessionResponse,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

import {
	buildBuyerPaymentOptions,
	buyerStablecoinSelection,
} from "../pay/buyer-views";

const phone = z.string().trim().min(1).max(64);
export const transferSelection = z.object({
	selection: buyerStablecoinSelection,
	payment_method: z.never().optional(),
});
export const freeSelection = z.object({
	selection: z.strictObject({ type: z.literal("free") }),
});
const hostedSelection = z.strictObject({
	type: z.literal("hosted"),
	id: z.string().regex(/^[a-f0-9]{64}$/),
});
export const buyerInput = z.strictObject({
	selection: z.discriminatedUnion("type", [
		z.strictObject({
			type: z.literal("mobile_money"),
			channel: z.literal("prompt"),
			network: z.string().min(1),
			quote: z.string().regex(/^[a-f0-9]{64}$/),
			phone,
		}),
		hostedSelection,
	]),
	phone_number: phone.optional(),
	customer: z
		.strictObject({
			email: z.union([z.email().max(254), z.literal("")]).optional(),
			firstName: z.string().optional(),
			lastName: z.string().optional(),
			address: z.string().trim().min(1).max(255).optional(),
		})
		.optional(),
});

export const hostedInvoiceInput = z.strictObject({
	selection: hostedSelection,
	customer: buyerInput.shape.customer,
});

export function configuredCheckout(
	context: PaymentContext,
	session: CheckoutSessionResponse,
) {
	return (
		context.version === "2026-12-27" &&
		!!context.paymentRegistry.configured &&
		!session.test_clock_id &&
		session.mode === "PAYMENT"
	);
}

export async function checkoutOptions(
	ctx: PaymentContext,
	session: CheckoutSessionResponse,
	currency: string,
	amount: number,
) {
	const configured = configuredCheckout(ctx, session);
	if (configured && !amount)
		return session.discounts.length
			? [{ type: "free" as const, currency: session.currency }]
			: [];
	const router = ctx.paymentRegistry.router();
	const testClock = Boolean(session.test_clock_id);
	const routed = buildBuyerPaymentOptions(
		router,
		{ currency, alternateCurrencies: session.alternate_currencies, testClock },
		{ walletConnectProjectId: ctx.options.walletConnectProjectId },
	);
	const options = configured
		? [
				...(await configuredOptions(ctx, session, amount)),
				...routed.filter((option) => option.type === "stablecoin"),
			]
		: routed;
	return filterBuyerPaymentOptions(ctx, router, options, { testClock });
}

async function configuredOptions(
	ctx: PaymentContext,
	session: CheckoutSessionResponse,
	amount: number,
): Promise<BuyerPaymentOption[]> {
	const payments = await requireChargeable(ctx, session);
	const currency = parseCurrency(session.currency);
	const choices = payments.options({
		sessionId: session.id,
		money: { amount, currency },
		collectOnly: true,
	});
	const result: BuyerPaymentOption[] = [];
	const networks: { id: string; name: string; quote: string }[] = [];
	for (const option of choices) {
		if (option.flow === "PUSH_PROMPT" && option.network) {
			if (!networks.length)
				result.push({ type: "mobile_money", currency, networks });
			networks.push({
				id: option.network,
				name: option.label,
				quote: option.id,
			});
		} else {
			result.push({
				type: "hosted",
				currency,
				id: option.id,
				label: option.label,
				...(option.provider && { provider: option.provider }),
			});
		}
	}
	return result;
}

export async function submitConfiguredCheckout(
	ctx: PaymentContext,
	session: CheckoutSessionResponse,
	body: unknown,
	key: string | undefined,
	requestId?: string,
) {
	const parsed = buyerInput.safeParse(body);
	if (!parsed.success)
		throw new ApiError(
			SENLY_BASE_ERROR_CODES.INVALID_PAYMENT_METHOD.message,
			SENLY_BASE_ERROR_CODES.INVALID_PAYMENT_METHOD.code,
			400,
		);
	const { selection, customer, phone_number } = parsed.data;
	if (
		phone_number &&
		(selection.type !== "mobile_money" || phone_number !== selection.phone)
	)
		throw new ApiError(
			"Check the phone number.",
			SENLY_BASE_ERROR_CODES.INVALID_PAYMENT_METHOD.code,
			400,
		);
	const result = await collectCheckoutPayment(
		ctx,
		session.id,
		{
			selection,
			payer: {
				email: customer?.email || session.customer_email,
				...(selection.type === "mobile_money" && { phone: selection.phone }),
				...(customer?.address && { address: customer.address }),
			},
		},
		key,
		requestId,
	);
	return { object: "payment_attempt" as const, ...result };
}
