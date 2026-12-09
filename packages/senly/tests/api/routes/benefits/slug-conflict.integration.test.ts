import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createBenefit } from "@/core/api/routes/benefits/index";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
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

describe.skipIf(skip !== null)(
	"benefit slug conflict (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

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
				requestId: "benefit-slug-conflict-test",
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

		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const createBenefitRoute = createBenefit(rateLimiters) as DirectEndpoint;
		const create = (slug: string) =>
			createBenefitRoute({
				body: { type: "CUSTOM", name: "Priority support", slug },
				context,
			});

		test("a second benefit with a taken slug is a 409, not a 500", async () => {
			const slug = `support-${randomUUID().slice(0, 8)}`;
			await create(slug);

			const thrown = await create(slug).then(
				() => null,
				(caught: Error) => caught,
			);
			const error = thrown instanceof EndpointError ? thrown.cause : thrown;

			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) throw new Error("Expected ApiError");
			expect(error.statusCode).toBe(409);
			expect(error.errorCode).toBe("BENEFIT_SLUG_CONFLICT");
		});
	},
);
