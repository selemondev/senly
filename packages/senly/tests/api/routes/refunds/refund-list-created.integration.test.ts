import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { Currency, PaymentIntentStatus, RefundStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { listRefunds } from "@/core/api/routes/refunds/index";
import { stripPrefix } from "@/core/db/utils";
import { createRuntimeEvents } from "@/core/runtime/events";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	refundFixture,
	refundNetwork,
} from "@/test-support/configured-refunds";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const unix = (iso: string) => Date.parse(iso) / 1000;

describe.skipIf(skip !== null)(
	"refund list creation-time filters (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let fixture: Awaited<ReturnType<typeof refundFixture>>;
		let context: PaymentContext;

		beforeAll(async () => {
			fixture = await refundFixture();
			kit = await createTestDatabase(
				DEFAULT_VERSION,
				() => fixture.paymentRegistry,
			);
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				paymentRegistry: fixture.paymentRegistry,
				secret: fixture.secret,
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: createRuntimeEvents(),
				requestId: "refund-list-created",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					logWarning: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
			await fixture?.close();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seedRefundsCreatedAt = async (createdAt: string[]) => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `refund-list-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: "+254700000001",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 100_000,
				currency: Currency.KES,
				customer_id: customer.id,
				provider: refundNetwork.provider,
			});
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					completed_at: new Date(),
				},
			);
			const ids = new Map<string, string>();
			for (const at of createdAt) {
				const id = randomUUID();
				await kit.pool.query(
					`insert into refunds
					   (currency, id, payment_intent_id, customer_id, amount, provider, status, succeeded_at, created_at, updated_at)
					 values ('KES', $1, $2, $3, 1000, $6, $4, $5, $5, $5)`,
					[
						id,
						stripPrefix(intent.id),
						stripPrefix(customer.id),
						RefundStatus.SUCCEEDED,
						new Date(at),
						refundNetwork.provider,
					],
				);
				ids.set(at, `ref_${id}`);
			}
			return ids;
		};

		const list = async (query: Record<string, number>) => {
			// SAFETY: listRefunds returns a callable endpoint matching DirectEndpoint.
			const listRefundsRoute = listRefunds(rateLimiters) as DirectEndpoint;
			// SAFETY: asResponse: true makes the direct endpoint return a Web Response.
			const response = (await listRefundsRoute({
				query: { limit: 100, ...query },
				context,
				request: new Request("https://merchant.example.com/refunds"),
				asResponse: true,
			})) as Response;
			// SAFETY: listRefunds responds with a `{ data }` list of refund summaries.
			const body = (await response.json()) as {
				data: { id: string; created_at: number }[];
			};
			return body.data.map((refund) => refund.id).sort();
		};

		test("a list filtered to one day returns only the refunds created that day", async () => {
			const at = {
				dayBeforeLast: "2026-03-09T23:59:59.000Z",
				dayStart: "2026-03-10T00:00:00.000Z",
				noon: "2026-03-10T12:00:00.000Z",
				dayLast: "2026-03-10T23:59:59.000Z",
				nextDayStart: "2026-03-11T00:00:00.000Z",
			};
			const ids = await seedRefundsCreatedAt(Object.values(at));
			const id = (key: keyof typeof at) => ids.get(at[key])!;
			const thatDay = [id("dayStart"), id("noon"), id("dayLast")].sort();

			expect(
				await list({
					"created[gte]": unix("2026-03-10T00:00:00Z"),
					"created[lt]": unix("2026-03-11T00:00:00Z"),
				}),
			).toEqual(thatDay);
			expect(
				await list({
					"created[gt]": unix("2026-03-09T23:59:59Z"),
					"created[lte]": unix("2026-03-10T23:59:59Z"),
				}),
			).toEqual(thatDay);
		});

		test("each bound keeps or drops a refund created exactly on it", async () => {
			const at = "2026-03-10T00:00:00.000Z";
			const ids = await seedRefundsCreatedAt([at]);
			const only = [ids.get(at)!];
			const bound = unix(at);

			expect(await list({ "created[gte]": bound })).toEqual(only);
			expect(await list({ "created[lte]": bound })).toEqual(only);
			expect(await list({ "created[gt]": bound })).toEqual([]);
			expect(await list({ "created[lt]": bound })).toEqual([]);
		});
	},
);
