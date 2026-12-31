import { createHttpCheckoutTransport } from "@senly/billing-core";
import { expect } from "vitest";

import type { createSenly } from "@/core/init";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import type { SenlyOptions } from "@/core/types/init";
import type { JsonValue } from "@/core/utils/metadata";

export const checkout = (
	billing: ReturnType<typeof createSenly<SenlyOptions>>,
	token: string | null,
) => {
	if (!token) throw new Error("Expected checkout link");
	const apiURL = "https://merchant.example/billing";
	const base = apiURL + "/checkout/sessions/public/" + token;
	const call = async (route: string, body?: JsonValue, key?: string) => {
		const res = await billing.handler(
			new Request(
				base + "/" + route,
				body
					? {
							method: "POST",
							headers: {
								"content-type": "application/json",
								...(key && { "idempotency-key": key }),
							},
							body: JSON.stringify(body),
						}
					: {},
			),
		);
		const data = await res.json();
		if (!res.ok)
			throw Object.assign(new Error(JSON.stringify(data)), {
				statusCode: res.status,
				errorCode: data.error?.code,
			});
		return data;
	};
	return {
		base,
		options: () => call("payment_options"),
		attempt: () => call("attempt"),
		pay: (body: JsonValue, key: string) => call("pay", body, key),
		transport: createHttpCheckoutTransport({
			apiURL,
			token,
			fetch: (url, init) => billing.handler(new Request(url, init)),
		}),
	};
};

export const buy = async (
	billing: ReturnType<typeof createSenly<SenlyOptions>>,
	alias: string,
	currency: "KES" | "JPY",
	unit_amount = 351,
) => {
	const product = await billing.products.create({ name: "Guide-" + alias });
	const price = await billing.prices.create({
		product_id: product.id,
		unit_amount,
		currency,
	});
	const session = await billing.checkout.sessions.create(
		{
			mode: "PAYMENT",
			customer_email: "buyer@example.test",
			line_items: [{ price_id: price.id, quantity: 2 }],
			checkout: { base_url: "https://shop.example" },
			success_url: "/thanks",
			cancel_url: "/cancel",
		},
		{ idempotencyKey: "test-session-" + alias },
	);
	const { id } = session;
	expect(session.url).toBe(
		"https://shop.example/checkout/" + session.public_token,
	);
	const buyer = checkout(billing, session.public_token);
	const { options } = await buyer.options();
	const input = {
		selection: { type: "hosted", id: options[0].id },
		customer: { email: "pay@example.test" },
	};
	const ctx = await billing.$context;
	const pay = (key = "first") => buyer.pay(input, key);
	const check = async () => {
		const current = await billing.checkout.sessions.retrieve({ id });
		const intent = await ctx.internalAdapter.findPaymentIntentById(
			current.payment_intent_id!,
		);
		return handleAttemptCheck(
			{ attempt_id: intent!.latest_attempt!.id, network: "card" },
			{
				context: ctx,
				internalAdapter: ctx.internalAdapter,
				adapter: ctx.adapter,
				apiVersion: ctx.options.version,
			},
		);
	};
	return { buyer, id, billing, ctx, input, pay, check, base: buyer.base };
};
