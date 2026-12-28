import { randomUUID } from "node:crypto";

import { Currency } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { addPortalPaymentMethod } from "@/core/customer-portal/payment-method-confirmation";
import { createPortalSession } from "@/core/customer-portal/session";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { MIGRATED_ENGINES } from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { redisUnavailableReason } from "@/test-support/redis-harness";

import { promptMerchant } from "./configured-stk";

describe
	.skipIf((integrationUnavailableReason() ?? redisUnavailableReason()) !== null)
	.each(MIGRATED_ENGINES)(
	"a till merchant's M-PESA rows carry the business short code on %s",
	(engine) => {
		const merchant = promptMerchant(engine, "600321", "5123456");
		test("an invoice prompt and its verified callback receipt carry the business short code", async () => {
			await merchant().settle("invoice", "+254708374149", "TKTILLCB01");
		}, 60000);
		test("an API confirm and its query-confirmed receipt carry the business short code", async () => {
			await merchant().settle("intent", "+254708374150", "TKTILLSQ01");
		}, 60000);
		test("a verified portal prompt saves one new default and a retry respects a later change", async () => {
			const { context, createCustomer, answer, deps } = merchant();
			const store = context.internalAdapter;
			const customer = await createCustomer("+254708374151");
			const old = await store.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: "+254708374151" },
				provider: "daraja",
			});
			await store.updateCustomer(customer.id, {
				default_payment_method: old.id,
			});
			const current = async () =>
				(await store.findCustomerById(customer.id))?.default_payment_method;
			const session = await createPortalSession(
				{ context },
				{
					customer_id: customer.id,
					expires_in: 900,
				},
			);
			const phone = "+254708374152";
			const pending = await addPortalPaymentMethod(
				{ context },
				{ customer, sessionId: session.id, expiresAt: session.expires_at },
				{ phone_number: phone },
			);
			if (pending.status !== 202)
				throw new Error("Missing confirmation prompt");
			expect(await current()).toBe(old.id);
			const id = pending.body.payment_intent_id;
			await answer(id, "ws_CO_TILLPORTAL", phone, "TKTILLPM01");
			const saved = await store.findPaymentMethodByCustomerPayer(customer.id, {
				type: "phone",
				value: phone,
			});
			expect(saved?.provider).toBe("daraja");
			expect(await current()).toBe(saved?.id);
			await store.updateCustomer(customer.id, {
				default_payment_method: old.id,
			});
			const attempt = (await store.findPaymentIntentById(id))!.latest_attempt!;
			await handleAttemptCheck(
				{ attempt_id: attempt.id, network: "mpesa" },
				deps,
			);
			expect(await current()).toBe(old.id);
			expect(
				await store.findPaymentMethodsByCustomer(customer.id),
			).toHaveLength(2);
		}, 60000);
		test("API payments cannot impersonate portal confirmations through metadata", async () => {
			const { billing, createCustomer } = merchant();
			const customer = await createCustomer("+254708374153");
			const intent = await billing.paymentIntents.create(
				{
					customer_id: customer.id,
					currency: Currency.KES,
					amount: 100,
					metadata: { kind: "payment_method_confirmation", order: "A-7" },
				},
				{ idempotencyKey: randomUUID() },
			);
			expect(intent.metadata).toEqual({ order: "A-7" });
		}, 60000);
	},
);
