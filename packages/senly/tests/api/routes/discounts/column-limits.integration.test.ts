import { EndpointError } from "@senly/errors";
import { Discount, DiscountDuration } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";

import { createDiscount } from "@/core/api/routes/discounts/index";
import { createRateLimiters } from "@/core/redis/rate-limit";
import type { DiscountResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const rateLimiters = createRateLimiters({ rateLimit: { enabled: false } });

const routeErrorSchema = z.object({
	statusCode: z.number(),
	errorCode: z.string().optional(),
	body: z.object({ code: z.string().optional() }).optional(),
});

const INT32_MAX = 2_147_483_647;
const FIELDS = [
	"max_uses",
	"max_uses_per_customer",
	"duration_in_months",
] as const;

describe.skipIf(skip !== null)(
	"POST /discounts integer column limits (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "discount-column-limits-test",
				plugins: [],
				pluginEvents: {},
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

		const post = async (field: (typeof FIELDS)[number], amount: number) => {
			seq += 1;
			const body = {
				code: `LIMIT${seq}`,
				type: Discount.FIXED_AMOUNT,
				amount_off: 1_000,
				currency: "KES",
				minimum_amount: 0,
				maximum_discount_amount: 0,
				duration: DiscountDuration.REPEATING,
				duration_in_months: 3,
				[field]: amount,
			};
			try {
				// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly with asResponse: true.
				const endpoint = createDiscount(rateLimiters) as DirectEndpoint;
				const response = await endpoint({ body, context, asResponse: true });
				if (!(response instanceof Response)) {
					throw new Error("expected Response");
				}
				return { status: response.status, body: await response.json() };
			} catch (error) {
				const cause = error instanceof EndpointError ? error.cause : error;
				const parsed = routeErrorSchema.safeParse(cause);
				if (!parsed.success) throw error;
				return {
					status: parsed.data.statusCode,
					body: {
						error: { code: parsed.data.errorCode ?? parsed.data.body?.code },
					},
				};
			}
		};

		test.each(FIELDS)(
			"%s at 2,147,483,648 is a 400 validation error",
			async (field) => {
				const result = await post(field, INT32_MAX + 1);

				expect(result.status).toBe(400);
				expect(result.body).toMatchObject({
					error: { code: "VALIDATION_ERROR" },
				});
				const { rows } = await kit.pool.query<{ n: string }>(
					"select count(*)::text as n from discounts where code like 'LIMIT%' and (value::bigint = $1::bigint or minimum_amount::bigint = $1::bigint or maximum_discount_amount::bigint = $1::bigint or max_uses::bigint = $1::bigint or max_uses_per_customer::bigint = $1::bigint or duration_in_months::bigint = $1::bigint)",
					[INT32_MAX + 1],
				);
				expect(rows[0]?.n).toBe("0");
			},
		);

		test.each(FIELDS)(
			"%s at 2,147,483,647 creates the discount and reads back unchanged",
			async (field) => {
				const result = await post(field, INT32_MAX);

				expect(result.status).toBe(201);
				// SAFETY: HTTP 201 from POST /discounts returns a DiscountResponse body.
				const discount = result.body as DiscountResponse;
				expect(discount[field]).toBe(INT32_MAX);
				const stored = await kit.internalAdapter.findDiscountById(discount.id);
				expect(stored?.[field]).toBe(INT32_MAX);
			},
		);
	},
);
