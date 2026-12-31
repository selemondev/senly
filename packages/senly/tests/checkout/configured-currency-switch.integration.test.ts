import { definePaymentProvider } from "@senly/provider";
import { createProviderSandbox } from "@senly/provider/testing";
import { expect, it, vi } from "vitest";

import { checkCharge } from "@/core/payments/configured-charge";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

it.skipIf(testClockUnavailable() !== null)(
	"charges the selected currency once after a switch and settles the linked checkout",
	async () => {
		const sandbox = createProviderSandbox({
			account: "shop",
			nextAction: { type: "redirect", url: "https://checkout.example/pay" },
		});
		const send = vi.spyOn(sandbox.collect, "send");
		const gateway = definePaymentProvider({
			id: "shop",
			name: "Shop",
			version: 1,
			methods: {
				card: {
					type: "card",
					name: "Card",
					flow: "HOSTED",
					currencies: ["KES", "USD"],
				},
			},
			create: () => sandbox,
		});
		const app = await createTestClockApp({
			providers: { shop: gateway() },
			env: { SENLY_STUDIO: "1" },
		});
		try {
			const { senly, context } = app;
			const product = await senly.products.create({ name: "Guide" });
			const price = await senly.prices.create({
				product_id: product.id,
				unit_amount: 50_000,
				currency: "KES",
				currency_options: { USD: { unit_amount: 400 } },
			});
			const session = await senly.checkout.sessions.create(
				{
					mode: "PAYMENT",
					customer_email: "buyer@example.test",
					line_items: [{ price_id: price.id, quantity: 2 }],
					checkout: { base_url: "https://shop.example" },
					success_url: "/thanks",
					cancel_url: "/cancel",
				},
				{ idempotencyKey: "session" },
			);
			const path = "/checkout/sessions/public/" + session.public_token;
			const read = () => senly.checkout.sessions.retrieve({ id: session.id });
			const switched = await app.request("POST", path + "/currency", {
				currency: "USD",
			});
			expect(switched.status, JSON.stringify(switched.json)).toBe(200);
			const prior = (await read()).payment_intent_id;
			expect(prior).toBeTruthy();
			const quote = await app.request<{ options: { id: string }[] }>(
				"GET",
				path + "/payment_options",
			);
			const selection = { type: "hosted", id: quote.json.options[0]!.id };
			const pay = (key: string) =>
				app.request("POST", path + "/pay", { selection }, key);
			const started = await pay("first");
			expect(started.status, JSON.stringify(started.json)).toBe(202);
			expect((await pay("first")).json).toEqual(started.json);
			expect((await pay("second")).status).toBe(409);
			expect(send).toHaveBeenCalledTimes(1);
			const request = send.mock.calls[0]![0];
			expect(request.money).toEqual({ currency: "USD", amount: 800 });
			const store = context.internalAdapter;
			const id = (await read()).payment_intent_id!;
			const intent = await store.findPaymentIntentById(id);
			const attempt = await store.findPaymentAttempt(
				intent!.latest_attempt!.id,
			);
			sandbox.confirm(request.reference, "receipt", new Date());
			await checkCharge(context, attempt!);
			expect(await read()).toMatchObject({
				status: "COMPLETE",
				currency: "USD",
				payment_intent_id: id,
			});
			expect(await store.findPaymentIntentById(id)).toMatchObject({
				status: "SUCCEEDED",
				amount_received: 800,
				currency: "USD",
			});
			if (id !== prior)
				expect((await store.findPaymentIntentById(prior!))?.status).toBe(
					"CANCELED",
				);
		} finally {
			await app.teardown();
		}
	},
	120_000,
);
