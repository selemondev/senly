import { ApiError } from "@senly/errors";
import { type Currency, DEFAULT_CURRENCY } from "@senly/shared";
import * as z from "zod";

import { toPaymentEndpoints } from "@/core/api/payment-endpoints";
import { createInvoice, payInvoice } from "@/core/api/routes/invoices";
import { createPaymentLink } from "@/core/api/routes/payment-links";
import { tryNormalizePhoneNumber } from "@/core/payments/receipt-payer-phone";
import type { SenlyPluginContext } from "@/core/plugins/types";
import { createRateLimiters } from "@/core/redis/rate-limit";
import { PUBLISHED_PROVIDER } from "@/core/schemas/versions/2026-11-26/api/published-provider";
import type { PaymentContext } from "@/core/types/context";
import type { Metadata } from "@/core/utils/metadata";

export interface ChatCheckoutItem {
	priceId: string;
	quantity?: number | undefined;
}

const invoiceIdResponseSchema = z.object({
	id: z.string(),
	amount_due: z.number(),
	payment_intent_id: z.string().nullable().optional(),
});

const paymentLinkResponseSchema = z.object({
	id: z.string(),
	url: z.string(),
});

export const normalizeChatPhoneNumber = (raw: string): string | null =>
	tryNormalizePhoneNumber(raw);

export const resolveOrCreatePhoneCustomer = async (
	ctx: SenlyPluginContext,
	normalizedPhone: string,
	metadata?: Metadata,
): Promise<{ customerId: string; created: boolean }> => {
	const existing =
		await ctx.internalAdapter.findCustomerByPhone(normalizedPhone);
	if (existing) {
		await ctx.lifecycle.customerResolved({ customerId: existing.id });
		return { customerId: existing.id, created: false };
	}

	const created = await ctx.internalAdapter.createCustomer({
		first_name: normalizedPhone,
		email: `${normalizedPhone}@chat.senly.invalid`,
		phone_number: normalizedPhone,
		metadata: metadata ?? {},
	});
	await ctx.lifecycle.customerCreated({ customerId: created.id });
	return { customerId: created.id, created: true };
};

export const ensureMobileMoneyPaymentMethod = async (
	ctx: SenlyPluginContext,
	customerId: string,
	normalizedPhone: string,
): Promise<{ id: string }> => {
	const existing = await ctx.internalAdapter.findPaymentMethodByCustomerPayer(
		customerId,
		{ type: "phone", value: normalizedPhone },
	);
	if (existing) {
		return { id: existing.id };
	}

	const created = await ctx.internalAdapter.createPaymentMethod({
		customer_id: customerId,
		provider: PUBLISHED_PROVIDER,
		payer: { type: "phone", value: normalizedPhone },
	});
	return { id: created.id };
};

export const createAndPayInvoiceForPhone = async (
	paymentCtx: PaymentContext,
	pluginCtx: SenlyPluginContext,
	input: {
		normalizedPhone: string;
		items: readonly ChatCheckoutItem[];
		currency?: Currency | undefined;
		metadata?: Metadata | undefined;
		externalReference?: {
			reference: string;
			status?: string | undefined;
		};
		idempotencyKey: string;
		customerId?: string | undefined;
	},
): Promise<{
	customerId: string;
	invoiceId: string;
	paymentIntentId: string | null;
}> => {
	const customerId =
		input.customerId ??
		(
			await resolveOrCreatePhoneCustomer(
				pluginCtx,
				input.normalizedPhone,
				input.metadata,
			)
		).customerId;

	const paymentMethod = await ensureMobileMoneyPaymentMethod(
		pluginCtx,
		customerId,
		input.normalizedPhone,
	);

	const rateLimiters = createRateLimiters(paymentCtx.options);
	const endpoints = toPaymentEndpoints(
		{
			createInvoice: createInvoice(rateLimiters),
			payInvoice: payInvoice(rateLimiters),
		},
		paymentCtx,
	);

	const rawCreated = await endpoints.createInvoice({
		body: {
			customer_id: customerId,
			currency: input.currency ?? DEFAULT_CURRENCY,
			lines: input.items.map((item) => ({
				price_id: item.priceId,
				quantity: item.quantity ?? 1,
			})),
			finalize: true,
			metadata: input.metadata ?? {},
		},
		headers: new Headers({
			"idempotency-key": `${input.idempotencyKey}:create`,
		}),
	});
	const createdInvoice = invoiceIdResponseSchema.parse(rawCreated);

	if (input.externalReference) {
		await pluginCtx.invoices.setExternalReference(createdInvoice.id, {
			id: input.externalReference.reference,
			status: input.externalReference.status ?? "open",
		});
	}

	if (createdInvoice.amount_due <= 0) {
		return {
			customerId,
			invoiceId: createdInvoice.id,
			paymentIntentId: createdInvoice.payment_intent_id ?? null,
		};
	}

	const rawPaid = await endpoints.payInvoice({
		params: { id: createdInvoice.id },
		body: { payment_method_id: paymentMethod.id },
		headers: new Headers({
			"idempotency-key": `${input.idempotencyKey}:pay`,
		}),
	});
	const paidInvoice = invoiceIdResponseSchema.parse(rawPaid);

	return {
		customerId,
		invoiceId: paidInvoice.id,
		paymentIntentId: paidInvoice.payment_intent_id ?? null,
	};
};

export const payExistingInvoiceForPhone = async (
	paymentCtx: PaymentContext,
	pluginCtx: SenlyPluginContext,
	input: {
		invoiceId: string;
		normalizedPhone: string;
		expectedCustomerId?: string | undefined;
		idempotencyKey: string;
	},
): Promise<{
	customerId: string;
	invoiceId: string;
	paymentIntentId: string | null;
}> => {
	const invoice = await pluginCtx.internalAdapter.findInvoiceById(
		input.invoiceId,
	);
	if (!invoice) {
		throw new ApiError(
			`No invoice found with id: '${input.invoiceId}'`,
			"INVOICE_NOT_FOUND",
			404,
		);
	}

	if (
		input.expectedCustomerId &&
		invoice.customer_id !== input.expectedCustomerId
	) {
		throw new ApiError(
			`Invoice '${input.invoiceId}' does not belong to this customer.`,
			"INVOICE_OWNERSHIP_MISMATCH",
			403,
		);
	}

	const paymentMethod = await ensureMobileMoneyPaymentMethod(
		pluginCtx,
		invoice.customer_id,
		input.normalizedPhone,
	);

	const rateLimiters = createRateLimiters(paymentCtx.options);
	const endpoints = toPaymentEndpoints(
		{
			payInvoice: payInvoice(rateLimiters),
		},
		paymentCtx,
	);

	const rawPaid = await endpoints.payInvoice({
		params: { id: invoice.id },
		body: { payment_method_id: paymentMethod.id },
		headers: new Headers({
			"idempotency-key": input.idempotencyKey,
		}),
	});
	const paidInvoice = invoiceIdResponseSchema.parse(rawPaid);

	return {
		customerId: invoice.customer_id,
		invoiceId: paidInvoice.id,
		paymentIntentId: paidInvoice.payment_intent_id ?? null,
	};
};

export const createCorePaymentLink = async (
	paymentCtx: PaymentContext,
	input: {
		items: readonly ChatCheckoutItem[];
		currency?: Currency | undefined;
		baseUrl: string;
		successUrl?: string | undefined;
		cancelUrl?: string | undefined;
		metadata?: Metadata | undefined;
		idempotencyKey: string;
	},
): Promise<{
	paymentLinkId: string;
	paymentLinkUrl: string;
}> => {
	const rateLimiters = createRateLimiters(paymentCtx.options);
	const endpoints = toPaymentEndpoints(
		{
			createPaymentLink: createPaymentLink(rateLimiters),
		},
		paymentCtx,
	);

	const rawLink = await endpoints.createPaymentLink({
		body: {
			line_items: input.items.map((item) => ({
				price_id: item.priceId,
				quantity: item.quantity ?? 1,
			})),
			currency: input.currency ?? DEFAULT_CURRENCY,
			success_url: input.successUrl ?? "/checkout/success",
			cancel_url: input.cancelUrl ?? "/checkout/cancel",
			checkout: {
				base_url: input.baseUrl,
			},
			metadata: input.metadata ?? {},
		},
		headers: new Headers({
			"idempotency-key": input.idempotencyKey,
		}),
	});
	const parsed = paymentLinkResponseSchema.parse(rawLink);
	return {
		paymentLinkId: parsed.id,
		paymentLinkUrl: parsed.url,
	};
};
