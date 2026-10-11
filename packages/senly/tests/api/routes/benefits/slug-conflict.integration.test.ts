import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createBenefit } from "@/core/api/routes/benefits/index";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

describe.skipIf(skip !== null)(
	"benefit slug conflict (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = {
				options: { version: "2026-08-27" },
				version: "2026-08-27",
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
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const create = (slug: string) =>
			(createBenefit(rateLimiters) as DirectEndpoint)({
				body: { type: "CUSTOM", name: "Priority support", slug },
				context,
			});

		test("a second benefit with a taken slug is a 409, not a 500", async () => {
			const slug = `support-${randomUUID().slice(0, 8)}`;
			await create(slug);

			const error = await create(slug).then(
				() => null,
				(thrown: unknown) =>
					thrown instanceof EndpointError ? thrown.cause : thrown,
			);

			expect(error).toBeInstanceOf(ApiError);
			expect((error as ApiError).statusCode).toBe(409);
			expect((error as ApiError).errorCode).toBe("BENEFIT_SLUG_CONFLICT");
		});
	},
);
