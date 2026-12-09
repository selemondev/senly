import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { RateLimitResult } from "@/core/api/middlewares/rate-limit";
import { listBenefits } from "@/core/api/routes/benefits";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";

const passthrough = createPaymentMiddleware(
	async (): Promise<RateLimitResult> => ({}),
);
const rateLimiters: RateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
	validate: passthrough,
};

type ListBenefitsFilter = Parameters<
	PaymentContext["internalAdapter"]["listBenefits"]
>[3];

const listWith = async (query: Record<string, string>) => {
	const filters: Array<ListBenefitsFilter> = [];
	const context = partialFake<PaymentContext>({
		options: { version: "2026-11-26" },
		internalAdapter: {
			listBenefits: async (_limit, _startingAfter, _endingBefore, filter) => {
				filters.push(filter);
				return { object: "list", data: [], has_more: false };
			},
		},
	});
	// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
	const endpoint = listBenefits(rateLimiters) as DirectEndpoint;
	await endpoint({ query, context });
	return filters[0];
};

describe("GET /benefits active filter", () => {
	it.each([
		["false", false],
		["true", true],
	])("reaches the adapter as a boolean for %s", async (value, expected) => {
		await expect(listWith({ active: value })).resolves.toEqual({
			type: undefined,
			active: expected,
		});
	});

	it("answers 400 VALIDATION_ERROR for a value other than true or false", async () => {
		await expect(listWith({ active: "yes" })).rejects.toMatchObject({
			statusCode: 400,
			body: {
				code: "VALIDATION_ERROR",
				message: "active must be true or false.",
				errors: [
					{
						param: "active",
						location: "query",
						message: "active must be true or false.",
					},
				],
			},
		});
	});
});
