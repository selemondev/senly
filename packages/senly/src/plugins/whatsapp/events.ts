import * as z from "zod";

import { defineSenlyEvents } from "@/core/plugins";

export const whatsappEvents = defineSenlyEvents({
	messageReceived: {
		name: "whatsapp.message.received",
		webhook: true,
		schema: z.object({
			providerMessageId: z.string(),
			waId: z.string(),
			phoneNumber: z.string(),
			customerId: z.string().nullable(),
			kind: z.enum(["text", "interactive", "button", "order", "other"]),
			text: z.string().nullable(),
			buttonId: z.string().nullable(),
		}),
	},
	messageFailed: {
		name: "whatsapp.message.failed",
		webhook: true,
		schema: z.object({
			deliveryId: z.string(),
			providerMessageId: z.string().nullable(),
			toPhone: z.string(),
			failureCode: z.string(),
		}),
	},
	checkoutPrompted: {
		name: "whatsapp.checkout.prompted",
		webhook: true,
		schema: z.object({
			customerId: z.string(),
			invoiceId: z.string(),
			paymentIntentId: z.string().nullable(),
			phoneNumber: z.string(),
		}),
	},
	orderUnmapped: {
		name: "whatsapp.order.unmapped",
		webhook: true,
		schema: z.object({
			providerMessageId: z.string(),
			catalogId: z.string(),
			waId: z.string(),
			customerId: z.string().nullable(),
			unmappedRetailerIds: z.array(z.string()),
		}),
	},
	customerOptedOut: {
		name: "whatsapp.customer.opted_out",
		webhook: true,
		schema: z.object({
			customerId: z.string().nullable(),
			waId: z.string(),
			phoneNumber: z.string(),
		}),
	},
});
