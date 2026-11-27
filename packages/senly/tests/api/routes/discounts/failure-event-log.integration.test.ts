import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { subscribeToLogs } from "@senly/logger/stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createDiscount } from "@/core/api/routes/discounts/index";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const passthrough = createPaymentMiddleware(async () => ({}));
// SAFETY: the create route reads only the `create` limiter.
const rateLimiters = { create: passthrough } as unknown as RateLimiters;
const REJECTED_DESCRIPTION = "Refund owed to ada@example.com, 254712345678";

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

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
			// SAFETY: the create route reads only these context fields.
			context = {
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
				logger: { debug: noop, info: noop, warn: noop, error: noop },
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 120_000);

		it("logs the SQL state, table and constraint of a refused insert, not the SQL or its values", async () => {
			await initRuntimeLogger("failure-event-log-test", { silent: true });
			const logged: Record<string, any>[] = [];
			const unsubscribe = subscribeToLogs((event) => {
				logged.push(event as Record<string, any>);
			});
			try {
				await expect(
					(createDiscount(rateLimiters) as unknown as DirectEndpoint)({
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
				(event) => event.event?.type === "discount.create_failed",
			);
			expect(failed).toHaveLength(1);
			const error = failed[0]?.event.data.error;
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
