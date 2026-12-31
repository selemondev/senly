import { setDefaultTimeout } from "bun:test";

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createPaymentMethod } from "@/core/api/routes/payment-methods/index";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"payment method phone conflicts (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			const registry = createTestPaymentRegistry();
			kit = await createTestDatabase(undefined, () => registry);
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				paymentRegistry: registry,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				requestId: "req_pm_phone",
				secret: "whsec_test",
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const passthrough = createPaymentMiddleware(async () => ({}));
		const rateLimiters = partialFake<RateLimiters>({
			read: passthrough,
			create: passthrough,
			update: passthrough,
			delete: passthrough,
		});
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const createPaymentMethodRoute = createPaymentMethod(
			rateLimiters,
		) as DirectEndpoint;
		const create = (body: { customer_id: string; phone_number: string }) =>
			createPaymentMethodRoute({ context, body }).then(
				(value) => ({ ok: true as const, value }),
				(error: Error) => ({ ok: false as const, error }),
			);

		test("a duplicate payment method error does not repeat the full phone number", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `pm-phone-${Date.now()}@example.com`,
				first_name: "Wanjiru",
			});
			const body = { customer_id: customer.id, phone_number: "+254712345678" };

			const first = await create(body);
			expect(first.ok).toBe(true);
			const second = await create(body);

			expect(second).toMatchObject({
				ok: false,
				error: { cause: { errorCode: "PAYMENT_METHOD_ALREADY_EXISTS" } },
			});
			expect(second).toMatchObject({
				error: { cause: { message: expect.not.stringContaining("712345678") } },
			});
		});

		test("a payment method created with a phone number stores a hashed phone payer and serves it back masked", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `pm-payer-${Date.now()}@example.com`,
				first_name: "Wanjiru",
			});

			const created = await create({
				customer_id: customer.id,
				phone_number: "+254712345678",
			});

			expect(created).toMatchObject({
				ok: true,
				value: { payer: { type: "phone", display: "07••••5678" } },
			});
			expect(created).not.toMatchObject({
				value: { phone_number: expect.anything() },
			});
			const { rows } = await kit.pool.query(
				"select payer_type, payer_identifier, payer_hash from payment_methods",
			);
			expect(rows).toEqual([
				{
					payer_type: "phone",
					payer_identifier: "+254712345678",
					payer_hash:
						"886a750f6b8b82229fe22160e9659892d9496679ab1907cc422b14f4b4eb9565",
				},
			]);
		});
	},
);
