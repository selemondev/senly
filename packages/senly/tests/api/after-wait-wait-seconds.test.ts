import { ApiError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import { errorResponse } from "@/core/api/error-response";
import { assertDarajaCallbackSourceNotBlocked } from "@/core/providers/daraja/callback-failure-limit";
import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";

const thrownBy = async (run: () => Promise<void>): Promise<unknown> => {
	try {
		await run();
	} catch (error) {
		return error;
	}
	throw new Error("expected a throw");
};

describe("after_wait guidance names its wait", () => {
	test("a 429 DARAJA_CALLBACK_RATE_LIMITED sends agent.wait_seconds equal to Retry-After", async () => {
		const error = await thrownBy(() =>
			assertDarajaCallbackSourceNotBlocked(
				// SAFETY: the check reads only options.redis and options.rateLimit.
				{
					options: {
						// SAFETY: the check reads only get on the Redis client.
						redis: {
							get: async () => Date.now() + 600_000,
						} as unknown as RedisClient,
					} as SenlyOptions,
				},
				new Request("https://acme.test/api/billing/payment_intents/callback", {
					method: "POST",
				}),
				"203.0.113.7",
			),
		);
		const response = errorResponse(error, "req_test");
		// SAFETY: errorResponse returns the error envelope for an ApiError.
		const body = response.body as {
			error: { agent?: { retry: string; wait_seconds?: number } };
		};

		expect(response.status).toBe(429);
		// SAFETY: the throw above is the ApiError the block check raises.
		expect((error as ApiError).headers).toEqual({ "Retry-After": "600" });
		expect(body.error.agent?.retry).toBe("after_wait");
		expect(body.error.agent?.wait_seconds).toBe(600);
	});

	test("a SUBSCRIPTION_PERIOD_PENDING_RENEWAL refusal that says after_wait sends agent.wait_seconds", () => {
		const response = errorResponse(
			new ApiError(
				"The subscription is past its period end; retry after the renewal runs.",
				"SUBSCRIPTION_PERIOD_PENDING_RENEWAL",
				409,
			),
			"req_test",
		);
		// SAFETY: errorResponse returns the error envelope for an ApiError.
		const body = response.body as {
			error: { agent?: { retry: string; wait_seconds?: number } };
		};

		expect(body.error.agent?.retry).toBe("after_wait");
		expect(body.error.agent?.wait_seconds).toEqual(expect.any(Number));
	});
});
