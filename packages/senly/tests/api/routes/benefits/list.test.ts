import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { listBenefits } from "@/core/api/routes/benefits";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

const listWith = async (query: Record<string, string>) => {
	const filters: unknown[] = [];
	const context = {
		options: { version: "2026-11-26" },
		internalAdapter: {
			listBenefits: async (...args: unknown[]) => {
				filters.push(args[3]);
				return { object: "list", data: [], has_more: false, url: "/benefits" };
			},
		},
	} as unknown as PaymentContext;
	await listBenefits(rateLimiters)({ query: query as never, context });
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
