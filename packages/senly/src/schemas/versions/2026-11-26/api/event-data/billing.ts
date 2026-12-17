import { EventsEnum, WebhookEndpointDisabledReason } from "@senly/shared";
import * as z from "zod";

import { TEST_CLOCK_OUTCOMES } from "@/core/test-clocks/outcomes";

import { auditLogResponseSchema } from "../audit-log.schema";
import { CheckoutSessionResponseSchema } from "../checkout-session.schema";
import { EventResponseSchema } from "../event.schema";
import { invoiceItemsResponseSchema } from "../invoice-items.schema";
import {
	invoiceResponseSchema,
	vatBadDebtReliefResponseSchema,
} from "../invoice.schema";
import { ledgerFindingResponseSchema } from "../ledger-finding.schema";
import { paymentLinkResponseSchema } from "../payment-link.schema";
import { subscriptionResponseSchema } from "../subscription.schema";
import { testClockResponseSchema } from "../test-clock.schema";
import { webhookDeliveryResponseSchema } from "../webHook-delivery.schema";
import { webhookEndpointResponseSchema } from "../webHook.schema";
import {
	deletedSchema as deletedStub,
	previousAttributesSchema as previousAttributes,
} from "./shared";

const invoiceData = z.object({ invoice: invoiceResponseSchema });
const checkoutSessionData = z.object({
	checkout_session: CheckoutSessionResponseSchema,
});

const eventDataSchema = EventResponseSchema.extend({
	data: z.record(z.string(), z.unknown()),
});

const testClockDataSchema = testClockResponseSchema.extend({
	outcome_queue: z.array(
		z.object({
			kind: z.enum(["payment", "refund", "payout"]),
			network: z.string().min(1),
			outcome: z.enum(TEST_CLOCK_OUTCOMES),
		}),
	),
});

export const billingEventDataSchemas = {
	[EventsEnum.LEDGER_FINDING_DETECTED]: z.object({
		ledger_finding: ledgerFindingResponseSchema,
	}),

	[EventsEnum.INVOICE_CREATED]: invoiceData,
	[EventsEnum.INVOICE_UPDATED]: z.object({
		invoice: invoiceResponseSchema,
		previous_attributes: previousAttributes,
	}),
	[EventsEnum.INVOICE_DELETED]: z.object({ invoice: deletedStub("invoice") }),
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
		previous_attributes: previousAttributes,
	}),
	[EventsEnum.INVOICE_ITEM_DELETED]: z.object({
		invoice_item: deletedStub("invoice_item"),
	}),

	[EventsEnum.CHECKOUT_SESSION_CREATED]: checkoutSessionData,
	[EventsEnum.CHECKOUT_SESSION_COMPLETED]: checkoutSessionData,
	[EventsEnum.CHECKOUT_SESSION_EXPIRED]: checkoutSessionData,
	[EventsEnum.CHECKOUT_SESSION_UPDATED]: z.object({
		checkout_session: CheckoutSessionResponseSchema,
		previous_attributes: previousAttributes,
	}),
	[EventsEnum.PAYMENT_LINK_CREATED]: z.object({
		payment_link: paymentLinkResponseSchema,
	}),
	[EventsEnum.PAYMENT_LINK_UPDATED]: z.object({
		payment_link: paymentLinkResponseSchema,
		previous_attributes: previousAttributes,
	}),

	[EventsEnum.WEBHOOK_ENDPOINT_CREATED]: z.object({
		webhook_endpoint: webhookEndpointResponseSchema,
	}),
	[EventsEnum.WEBHOOK_ENDPOINT_UPDATED]: z.object({
		webhook_endpoint: webhookEndpointResponseSchema,
		previous_attributes: previousAttributes,
	}),
	[EventsEnum.WEBHOOK_ENDPOINT_DELETED]: z.object({
		webhook_endpoint: webhookEndpointResponseSchema,
	}),
	[EventsEnum.WEBHOOK_ENDPOINT_DELIVERY_FAILING]: z.object({
		webhook_endpoint: webhookEndpointResponseSchema,
		failing_since: z.number(),
		last_status_code: z.number().nullable(),
	}),
	[EventsEnum.WEBHOOK_ENDPOINT_DISABLED]: z.object({
		webhook_endpoint: webhookEndpointResponseSchema,
		reason: z.enum(WebhookEndpointDisabledReason),
		failing_since: z.number().nullable(),
		last_status_code: z.number().nullable(),
	}),
	[EventsEnum.WEBHOOK_ENDPOINT_TEST]: z.object({
		webhook_endpoint: webhookEndpointResponseSchema,
	}),

	[EventsEnum.WEBHOOK_DELIVERY_CREATED]: z.object({
		webhook_delivery: webhookDeliveryResponseSchema,
	}),
	[EventsEnum.WEBHOOK_DELIVERY_UPDATED]: z.object({
		webhook_delivery: webhookDeliveryResponseSchema,
	}),

	[EventsEnum.EVENT_CREATED]: z.object({ event: eventDataSchema }),

	[EventsEnum.AUDIT_LOG_CREATED]: z.object({
		audit_log: auditLogResponseSchema,
	}),

	[EventsEnum.TEST_CLOCK_CREATED]: testClockDataSchema,
	[EventsEnum.TEST_CLOCK_ADVANCING]: testClockDataSchema,
	[EventsEnum.TEST_CLOCK_READY]: testClockDataSchema,
	[EventsEnum.TEST_CLOCK_FAILED]: testClockDataSchema,
	[EventsEnum.TEST_CLOCK_DELETED]: deletedStub("test_clock"),
} satisfies { [K in EventsEnum]?: z.ZodType };
