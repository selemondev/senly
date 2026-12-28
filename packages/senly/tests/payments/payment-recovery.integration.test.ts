import { randomUUID } from "node:crypto";

import { describe, expect, test, afterEach, vi } from "vitest";

import { startInvoiceTokenPayment } from "@/core/api/routes/pay/index";
import { collectCheckoutPayment } from "@/core/checkout/configured-payment";
import { stripPrefix } from "@/core/db/utils";
import {
	handleAttemptCheck,
	handleAttemptSend,
} from "@/core/queue/workers/neutral-payment-jobs";
import {
	discountCreateRequestSchema,
	productCreateRequestSchema,
	priceCreateSchema,
} from "@/core/schemas";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import { callbackFixture } from "./attempt-dual-write/callback-fixture";
import {
	AMOUNT,
	setupPromptMerchant,
} from "./attempt-dual-write/configured-stk";
import {
	acceptedPush,
	stkCallbackBody,
} from "./attempt-dual-write/stk-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"payment recovery on PostgreSQL and Redis",
	() => {
		const merchant = callbackFixture();
		afterEach(() => {
			vi.restoreAllMocks();
		});
		test.each(["invoice", "standalone"] as const)(
			"an unrelated checkout ID in %s metadata cannot divert the payment",
			async (kind) => {
				const h = merchant();
				const phone = "+254712345678";
				const invoice = kind === "invoice" ? await h.openInvoice(phone) : null;
				const id = invoice
					? await h.payOpenInvoice(invoice.invoiceId, invoice.methodId)
					: await h.createIntent(phone);
				if (!invoice) await h.confirm(id);
				const store = h.db.internal;
				const customer = await store.findCustomerById(
					(await h.intentOf(id)).customer_id,
				);
				if (!customer) throw new Error("Missing customer");
				const product = await store.createProduct(
					productCreateRequestSchema.parse({
						name: `Separate course ${kind}`,
						type: "service",
					}),
				);
				const price = await store.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: AMOUNT,
						currency: "KES",
						type: "ONE_TIME",
					}),
				);
				const session = await store.createCheckoutSession({
					mode: "PAYMENT",
					currency: "KES",
					customer_id: stripPrefix(customer.id),
					customer_email: customer.email,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: stripPrefix(price.id), quantity: 1 }],
				});

				await h.db.update(
					"payment_intents",
					{
						metadata: JSON.stringify({
							checkout_session_id: invoice ? session.id : "ord_8842",
						}),
					},
					{ id: stripPrefix(id) },
				);
				const reference = "ws_CO_RECOVERY_" + kind;
				h.pushPlans.push({ kind: "accept", checkoutRequestId: reference });
				await h.runInitiations();
				const receipt = invoice ? "TKRECOVER1" : "TKRECOVER2";
				const body = stkCallbackBody(reference, 0, phone, receipt);
				await h.deliverStkCallback(body);
				await h.deliverStkCallback(body);
				expect(await store.findCheckoutSessionById(session.id)).toMatchObject({
					status: "OPEN",
					payment_intent_id: null,
				});
				expect(await h.intentOf(id)).toMatchObject({
					status: "SUCCEEDED",
					amount_received: AMOUNT,
					currency: "KES",
				});
				expect(
					await h.db.select("refunds", { payment_intent_id: stripPrefix(id) }),
				).toEqual([]);
				expect(
					await h.db.select("ledger_entries", {
						source_type: "payment_intent",
						source_id: stripPrefix(id),
						account: "PROVIDER_CLEARING",
						direction: "DEBIT",
						currency: "KES",
					}),
				).toHaveLength(1);
				if (invoice)
					expect(
						await h.db.internal.findInvoiceById(invoice.invoiceId),
					).toMatchObject({
						status: "PAID",
						amount_paid: AMOUNT,
						currency: "KES",
					});
			},
		);

		test("a pay-link enqueue failure allows a single new prompt on the payer’s next action", async () => {
			const h = merchant();
			const phone = "+254711222333";
			const { invoiceId } = await h.openInvoice(phone);
			const pay = async () => {
				const invoice = await h.db.internal.findInvoiceById(invoiceId);
				await startInvoiceTokenPayment(
					{ context: h.context },
					invoice!,
					{ provider: "daraja", phone },
					{ scope: "pay.token.initiate" },
				);
			};
			vi.spyOn(h.queues.payment, "add").mockRejectedValueOnce(
				new Error("Connection is closed."),
			);
			await expect(pay()).rejects.toThrow();
			await pay();
			await pay();
			const invoice = await h.db.internal.findInvoiceById(invoiceId);
			const id = invoice!.payment_intent_id!;
			expect((await h.intentOf(id)).status).toBe("PROCESSING");
			h.pushPlans.push({ kind: "accept", checkoutRequestId: "ws_CO_PAY_LINK" });
			await h.runInitiations();
			expect(h.sends).toHaveLength(1);
			await h.deliverStkCallback(
				stkCallbackBody("ws_CO_PAY_LINK", 0, phone, "TKPAYLINK1"),
			);
			expect(await h.db.internal.findInvoiceById(invoiceId)).toMatchObject({
				status: "PAID",
				amount_paid: AMOUNT,
				currency: "KES",
			});
		});
		test("a stale job after refusal cannot replace a new amount or send another prompt", async () => {
			const h = merchant();
			const phone = "+254711444555";
			const id = await h.createIntent(phone);
			await h.confirm(id);
			const first = await h.sendJob(id);
			h.pushPlans.push({ kind: "refuse" });
			await handleAttemptSend(first, h.deps);
			const amount = 10000;
			await h.db.internal.updatePaymentIntent(id, { amount });
			await h.confirm(id);
			const second = await h.sendJob(id);
			h.pushPlans.push({
				kind: "accept",
				checkoutRequestId: "ws_CO_NEW_AMOUNT",
			});
			await handleAttemptSend(first, h.deps);
			await handleAttemptSend(second, h.deps);
			expect(h.sends).toHaveLength(2);
			expect(await h.attemptsOf(id)).toMatchObject([
				{ status: "FAILED", amount: AMOUNT },
				{ status: "PENDING", amount },
			]);
			const body = stkCallbackBody("ws_CO_NEW_AMOUNT", 0, phone, "TKREVISED1");
			body.Body.stkCallback.CallbackMetadata!.Item.find(
				(item) => item.Name === "Amount",
			)!.Value = 100;
			await h.deliverStkCallback(body);
			expect(await h.intentOf(id)).toMatchObject({
				status: "SUCCEEDED",
				amount,
				amount_received: amount,
				currency: "KES",
			});
		});
	},
);

describe.skipIf(integrationUnavailableReason() !== null)(
	"configured checkout recovery",
	() => {
		test("a provider refusal allows one fresh payer action and a superseded charge cannot complete twice", async () => {
			const requests: { url: string; id: string }[] = [];
			const outcomes = new Map<string, string>();
			const h = await setupPromptMerchant(
				"postgres:16",
				"600000",
				undefined,
				async (url, init) => {
					if (!url.startsWith("https://sandbox.safaricom.co.ke/"))
						throw new Error("Unexpected host");
					if (init.method === "GET")
						return Response.json({ access_token: "token", expires_in: 3600 });
					const body = JSON.parse(String(init.body));
					if (url.endsWith("/query"))
						return Response.json({
							...acceptedPush(body.CheckoutRequestID),
							ResultCode: outcomes.get(body.CheckoutRequestID) ?? "0",
						});
					const id = "ws_CO_CHECKOUT_" + requests.length;
					requests.push({ url: body.CallBackURL, id });
					return Response.json(acceptedPush(id));
				},
			);
			try {
				const product = await h.billing.products.create({ name: "Course" });
				const price = await h.billing.prices.create({
					product_id: product.id,
					unit_amount: AMOUNT,
					currency: "KES",
				});
				const session = await h.billing.checkout.sessions.create(
					{
						mode: "PAYMENT",
						checkout: { base_url: "https://shop.example" },
						customer_email: "buyer@example.test",
						line_items: [{ price_id: price.id }],
						success_url: "/thanks",
						cancel_url: "/cancel",
					},
					{ idempotencyKey: randomUUID() },
				);
				const store = h.db.internal;
				const payments = h.context.paymentRegistry.configured!.payments;
				const option = payments.options({
					sessionId: session.id,
					money: { amount: AMOUNT, currency: "KES" },
					collectOnly: true,
				})[0]!;
				const phone = "+254712345678";
				const pay = (key: string) =>
					collectCheckoutPayment(
						h.context,
						session.id,
						{
							selection: {
								type: "mobile_money",
								network: "mpesa",
								quote: option.id,
							},
							payer: { phone, email: "buyer@example.test" },
						},
						key,
					);
				const check = async () => {
					const current = await store.findCheckoutSessionById(session.id);
					const intent = await store.findPaymentIntentById(
						current!.payment_intent_id!,
					);
					const data = {
						attempt_id: intent!.latest_attempt!.id,
						network: "mpesa",
					};
					return {
						id: intent!.id,
						run: () => handleAttemptCheck(data, h.deps),
					};
				};
				const callback = async (index: number, receipt: string) => {
					const request = requests[index]!;
					const response = await h.billing.handler(
						new Request(request.url, {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify(
								stkCallbackBody(request.id, 0, phone, receipt),
							),
						}),
						{ remoteAddress: "203.0.113.8" },
					);
					expect(await response.json()).toMatchObject({ ResultCode: 0 });
				};
				expect(await pay("one")).toMatchObject({ status: "pending" });
				const original = await check();
				outcomes.set(requests[0]!.id, "1032");
				await original.run();
				expect(await pay("one")).toMatchObject({ status: "failed" });
				expect(await pay("two")).toMatchObject({ status: "pending" });
				expect(await pay("two")).toMatchObject({ status: "pending" });
				expect(requests).toHaveLength(2);
				const current = await check();
				await callback(1, "TKCURRENT1");
				await current.run();
				outcomes.set(requests[0]!.id, "0");
				await callback(0, "TKSTALE001");
				await original.run();
				await original.run();
				expect(await store.findCheckoutSessionById(session.id)).toMatchObject({
					status: "COMPLETE",
					payment_intent_id: current.id,
				});
				expect(
					await h.db.select("payment_receipts", {
						payment_intent_id: stripPrefix(original.id),
					}),
				).toMatchObject([
					{ status: "NEEDS_REVIEW", provider_transaction_id: "TKSTALE001" },
				]);
				expect(
					await h.db.select("ledger_entries", {
						account: "PROVIDER_CLEARING",
						currency: "KES",
						direction: "DEBIT",
					}),
				).toHaveLength(1);
			} finally {
				await h.close();
				vi.unstubAllEnvs();
				vi.unstubAllGlobals();
			}
		}, 120000);
		test("a promotion applied after reading checkout invalidates the old quote before any prompt", async () => {
			const h = await setupPromptMerchant("postgres:16", "600000");
			try {
				const product = await h.billing.products.create({ name: "Course" });
				const price = await h.billing.prices.create({
					product_id: product.id,
					unit_amount: AMOUNT,
					currency: "KES",
				});
				const session = await h.billing.checkout.sessions.create(
					{
						mode: "PAYMENT",
						checkout: { base_url: "https://shop.example" },
						customer_email: "buyer@example.test",
						line_items: [{ price_id: price.id }],
						success_url: "/thanks",
						cancel_url: "/cancel",
					},
					{ idempotencyKey: randomUUID() },
				);
				const payments = h.context.paymentRegistry.configured!.payments;
				const option = payments.options({
					sessionId: session.id,
					money: { amount: AMOUNT, currency: "KES" },
					collectOnly: true,
				})[0]!;
				const discount = await h.db.internal.createDiscount(
					discountCreateRequestSchema.parse({
						code: "LATE50",
						percent_off: 50,
						minimum_amount: 0,
						maximum_discount_amount: 0,
						max_uses_per_customer: 10,
					}),
				);
				await h.db.update(
					"checkout_sessions",
					{ discount_id: stripPrefix(discount.id) },
					{ id: stripPrefix(session.id) },
				);
				await expect(
					collectCheckoutPayment(
						h.context,
						session.id,
						{
							selection: {
								type: "mobile_money",
								network: "mpesa",
								quote: option.id,
							},
							payer: { phone: "+254712345678", email: "buyer@example.test" },
						},
						"first",
					),
				).rejects.toMatchObject({ errorCode: "PAYMENT_OPTION_UNAVAILABLE" });
				expect(
					await h.db.internal.findCheckoutSessionById(session.id),
				).toMatchObject({ payment_intent_id: null, discount_id: discount.id });
			} finally {
				await h.close();
				vi.unstubAllEnvs();
				vi.unstubAllGlobals();
			}
		}, 120000);
	},
);
