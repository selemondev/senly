import { randomBytes } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";

import {
	createSandbox,
	SANDBOX_PASSKEY,
	SANDBOX_SHORTCODE,
} from "../../sandbox/src";
import type { TestDatabase } from "../../senly/tests/support/pg-harness";
import {
	BillingInterval,
	CheckoutSessionMode,
	Currency,
	Model,
	type Money,
	Price,
	Product,
	TaxBehavior,
} from "../../shared/src";
import config from "../playground/billing";

async function createPortal(origin: string, priceId: string) {
	const billing = await config.create();
	try {
		const customer = await billing.customers.create({
			first_name: "Amina",
			last_name: "Jones",
			email: `portal-${crypto.randomUUID()}@example.com`,
		});
		await billing.subscriptions.create(
			{
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: "SEND_INVOICE",
				days_until_due: 30,
			},
			{ idempotencyKey: crypto.randomUUID() },
		);
		for (const phone_number of ["+254708000012", "+254708000001"]) {
			await billing.paymentMethods.create({
				customer_id: customer.id,
				phone_number,
			});
		}
		const session = await billing.customerPortal.sessions.create({
			customer_id: customer.id,
			portal: { base_url: origin },
			expires_in: 600,
		});
		return { path: new URL(session.url).pathname };
	} finally {
		await billing.close();
	}
}

export const startSandbox = async (database: TestDatabase, origin: string) => {
	const adapter = database.internalAdapter;
	const plan = await adapter.createProduct({
		name: "Monthly pass",
		type: Product.SERVICE,
		active: true,
	});
	const monthly = await adapter.createPrice({
		product_id: plan.id,
		type: Price.RECURRING,
		unit_amount: 12_500,
		currency: Currency.KES,
		billing_interval: BillingInterval.MONTH,
		billing_interval_count: 1,
		pricing_model: Model.FLAT,
		active: true,
		tax_behavior: TaxBehavior.EXCLUSIVE,
	});
	const checkout = async ({ currency, amount }: Money<Currency>) => {
		const customer = await adapter.createCustomer({
			email: `buyer-${currency}@example.com`,
			first_name: "Amina",
		});
		const product = await adapter.createProduct({
			name: `Pass (${currency})`,
			type: Product.SERVICE,
			active: true,
		});
		const price = await adapter.createPrice({
			product_id: product.id,
			unit_amount: amount,
			currency,
			type: Price.ONE_TIME,
			pricing_model: Model.FLAT,
			active: true,
			tax_behavior: TaxBehavior.EXCLUSIVE,
		});
		return adapter.createCheckoutSession({
			customer_id: customer.id,
			customer_email: customer.email,
			mode: CheckoutSessionMode.PAYMENT,
			currency,
			success_url: "/thanks",
			cancel_url: "/cancel",
			line_items: [{ price_id: price.id, quantity: 1 }],
			checkout: { base_url: origin },
		});
	};

	const sessions = new Map([
		[
			"/fixture/mpesa",
			await checkout({ currency: Currency.KES, amount: 50_000 }),
		],
		["/fixture/usdc", await checkout({ currency: Currency.USD, amount: 775 })],
	]);
	const sandbox = createSandbox({
		deliver(request) {
			if (new URL(request.url).origin !== origin)
				throw new Error("Cannot send a sandbox callback outside the test app.");
			return fetch(request, { redirect: "error" });
		},
	});
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === "/fixture/portal" && request.method === "POST") {
				return Response.json(await createPortal(origin, monthly.id));
			}
			const session = sessions.get(path);
			if (!session) return sandbox.fetch(request);
			const stored = await adapter.findCheckoutSessionById(session.id);
			const payment = stored?.payment_intent_id
				? await adapter.findPaymentIntentById(stored.payment_intent_id)
				: null;
			return Response.json({
				token: session.public_token,
				status: stored?.status,
				payment: payment && {
					status: payment.status,
					amount: payment.amount,
					currency: payment.currency,
				},
			});
		},
	});
	const file = `.e2e/sandbox-${new URL(origin).port}`;
	await writeFile(file, server.url.origin);
	return {
		env: {
			NODE_ENV: "test",
			DARAJA_API_URL: server.url.origin,
			DARAJA_CONSUMER_KEY: randomBytes(16).toString("hex"),
			DARAJA_CONSUMER_SECRET: randomBytes(32).toString("hex"),
			DARAJA_CALLBACK_TOKEN_SECRET: randomBytes(32).toString("hex"),
			DARAJA_BUSINESS_SHORT_CODE: SANDBOX_SHORTCODE,
			DARAJA_PASS_KEY: SANDBOX_PASSKEY,
			SENLY_EVM_LOCAL_ADDRESS: "0x8ba1f109551bD432803012645Ac136ddd64DBA72",
			SENLY_EVM_LOCAL_RPC_URLS: `${server.url.origin}/evm`,
		},
		async close() {
			sandbox.close();
			await server.stop(true);
			await rm(file, { force: true });
		},
	};
};
