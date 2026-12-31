import { EventsEnum } from "@senly/shared";
import * as z from "zod";

import * as previous from "../../../2026-11-26/api/event-data/billing";
import { previousAttributesSchema } from "../../../2026-11-26/api/event-data/shared";
import { CheckoutSessionResponseSchema } from "../checkout-session.schema";
import { invoiceItemsResponseSchema } from "../invoice-items.schema";
import {
	invoiceResponseSchema,
	vatBadDebtReliefResponseSchema,
} from "../invoice.schema";
import { paymentLinkResponseSchema } from "../payment-link.schema";
import { subscriptionResponseSchema } from "../subscription.schema";

const invoiceData = z.object({ invoice: invoiceResponseSchema });

const checkoutSessionData = z.object({
	checkout_session: CheckoutSessionResponseSchema,
});

export const billingEventDataSchemas = {
	...previous.billingEventDataSchemas,
	[EventsEnum.INVOICE_CREATED]: invoiceData,
	[EventsEnum.INVOICE_UPDATED]: z.object({
		invoice: invoiceResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.INVOICE_FINALIZED]: invoiceData,
	[EventsEnum.INVOICE_PAID]: invoiceData,
	[EventsEnum.INVOICE_PAYMENT_SUCCEEDED]: z.object({
		invoice: invoiceResponseSchema,
		payment: z.object({
			payment_intent_id: z.string(),
			amount: z.number(),
			partial: z.boolean(),
		}),
	}),
	[EventsEnum.INVOICE_PAYMENT_FAILED]: z.object({
		invoice: invoiceResponseSchema,
		error: z.object({ code: z.string(), message: z.string() }),
	}),
	[EventsEnum.INVOICE_PAYMENT_RETRY_UPCOMING]: z.object({
		invoice: invoiceResponseSchema,
		attempt: z.number(),
		max_attempts: z.number(),
		next_payment_attempt: z.number(),
		final_attempt: z.boolean(),
	}),
	[EventsEnum.INVOICE_PAYMENT_REMINDER]: z
		.object({
			invoice: invoiceResponseSchema,
			stage: z.string(),
			attempt: z.number(),
			due_date: z.number(),
		})
		.or(
			z.object({
				invoice: invoiceResponseSchema,
				reminder_number: z.number().int().positive(),
				final_reminder: z.boolean(),
			}),
		),
	[EventsEnum.INVOICE_VOIDED]: invoiceData,
	[EventsEnum.INVOICE_MARKED_UNCOLLECTIBLE]: invoiceData,
	[EventsEnum.INVOICE_VAT_RELIEF_RECORDED]: z.object({
		invoice: invoiceResponseSchema,
		vat_bad_debt_relief: vatBadDebtReliefResponseSchema,
	}),
	[EventsEnum.INVOICE_SENT]: invoiceData,
	[EventsEnum.INVOICE_UPCOMING]: z.object({
		subscription: subscriptionResponseSchema,
		amount_due: z.number(),
		currency: z.string(),
		renews_at: z.number(),
	}),
	[EventsEnum.INVOICE_ITEM_CREATED]: z.object({
		invoice_item: invoiceItemsResponseSchema,
	}),
	[EventsEnum.INVOICE_ITEM_UPDATED]: z.object({
		invoice_item: invoiceItemsResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.CHECKOUT_SESSION_CREATED]: checkoutSessionData,
	[EventsEnum.CHECKOUT_SESSION_COMPLETED]: checkoutSessionData,
	[EventsEnum.CHECKOUT_SESSION_EXPIRED]: checkoutSessionData,
	[EventsEnum.CHECKOUT_SESSION_UPDATED]: z.object({
		checkout_session: CheckoutSessionResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
	[EventsEnum.PAYMENT_LINK_CREATED]: z.object({
		payment_link: paymentLinkResponseSchema,
	}),
	[EventsEnum.PAYMENT_LINK_UPDATED]: z.object({
		payment_link: paymentLinkResponseSchema,
		previous_attributes: previousAttributesSchema,
	}),
} satisfies { [K in EventsEnum]?: z.ZodType };
