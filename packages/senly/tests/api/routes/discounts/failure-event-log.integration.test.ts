import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { type LogStreamListener, subscribeToLogs } from "@senly/logger/stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createDiscount } from "@/core/api/routes/discounts/index";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({ create: passthrough });
const REJECTED_DESCRIPTION = "Refund owed to ada@example.com, 254712345678";

type LoggedEvent = Parameters<LogStreamListener>[0];

interface DiscountFailureEnvelope {
	type?: string;
	data?: { error?: unknown };
}

const failureEnvelope = (
	entry: LoggedEvent,
): DiscountFailureEnvelope | null => {
	if (!(entry.event instanceof Object)) return null;
	// SAFETY: runtime log entries store the event envelope as a plain object.
	return entry.event as DiscountFailureEnvelope;
};

describe.skipIf(integrationUnavailableReason() !== null)(
	"discount.create_failed log (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			await kit.pool.query(
				`alter table discounts add constraint discounts_description_probe
				   check (description is distinct from '${REJECTED_DESCRIPTION}')`,
			);
			const noop = () => {};
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "failure-event-log-test",
				plugins: [],
				pluginEvents: {},
				logger: { info: noop, warn: noop, error: noop },
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 120_000);

		it("logs the SQL state, table and constraint of a refused insert, not the SQL or its values", async () => {
			await initRuntimeLogger("failure-event-log-test", { silent: true });
			const logged: LoggedEvent[] = [];
			const unsubscribe = subscribeToLogs((event) => {
				logged.push(event);
			});
			// SAFETY: better-call endpoints are callable directly with request parts and context.
			const createDiscountEndpoint = createDiscount(
				rateLimiters,
			) as DirectEndpoint;
			try {
				await expect(
					createDiscountEndpoint({
						body: {
							code: "SPRING10",
							description: REJECTED_DESCRIPTION,
							type: "FIXED_AMOUNT",
							amount_off: 500,
							currency: "KES",
							minimum_amount: 0,
							maximum_discount_amount: 500,
						},
						context,
					}),
				).rejects.toThrow();
				await flushRuntimeLogs();
			} finally {
				unsubscribe();
			}

			const failed = logged.filter(
				(entry) => failureEnvelope(entry)?.type === "discount.create_failed",
			);
			expect(failed).toHaveLength(1);
			const error = failed[0]
				? failureEnvelope(failed[0])?.data?.error
				: undefined;
			expect(error).toEqual({
				name: "Error",
				message: "An unexpected error occurred",
				code: "INTERNAL_SERVER_ERROR",
				statusCode: 500,
				sqlState: "23514",
				table: "discounts",
				constraint: "discounts_description_probe",
			});
			const serialized = JSON.stringify(failed[0]);
			expect(serialized).not.toContain("insert into");
			expect(serialized).not.toContain("ada@example.com");
			expect(serialized).not.toContain("254712345678");
			expect(serialized).not.toContain("Failing row");
		});
	},
);
