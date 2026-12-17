import * as z from "zod";

import { defineSenlyEvents } from "@/core/plugins";

export const telegramEvents = defineSenlyEvents({
	accountLinked: {
		name: "telegram.account.linked",
		webhook: true,
		schema: z.object({
			customerId: z.string(),
			telegramUserId: z.string(),
			username: z.string().nullable(),
		}),
	},
	memberInvited: {
		name: "telegram.member.invited",
		webhook: true,
		schema: z.object({
			grantId: z.string(),
			benefitGrantId: z.string(),
			customerId: z.string(),
			chatId: z.string(),
			telegramUserId: z.string(),
		}),
	},
	memberJoined: {
		name: "telegram.member.joined",
		webhook: true,
		schema: z.object({
			grantId: z.string(),
			benefitGrantId: z.string(),
			customerId: z.string(),
			chatId: z.string(),
			telegramUserId: z.string(),
		}),
	},
	memberRevoked: {
		name: "telegram.member.revoked",
		webhook: true,
		schema: z.object({
			grantId: z.string(),
			benefitGrantId: z.string(),
			customerId: z.string(),
			chatId: z.string(),
			telegramUserId: z.string().nullable(),
			kicked: z.boolean(),
		}),
	},
	checkoutPrompted: {
		name: "telegram.checkout.prompted",
		webhook: true,
		schema: z.object({
			customerId: z.string(),
			invoiceId: z.string(),
			paymentIntentId: z.string().nullable(),
			telegramUserId: z.string(),
		}),
	},
	updateReceived: {
		name: "telegram.update.received",
		webhook: true,
		schema: z.object({
			updateId: z.number().int(),
			kind: z.enum(["message", "chat_member", "other"]),
			telegramUserId: z.string().nullable(),
			customerId: z.string().nullable(),
			chatId: z.string().nullable(),
			text: z.string().nullable(),
		}),
	},
});
