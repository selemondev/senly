import { APIError, createMiddleware, createRouter } from "better-call";
import { describe, expect, test } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import {
	customerCreateSchema,
	meterListSchema,
	usageEventCreateSchema,
} from "@/core/schemas";

// SAFETY: version middleware reads only context.options.version.
const versionContext = () => ({ options: { version: "2026-11-26" } }) as never;

const meterEventBody = {
	external_customer_id: "cus_ext_1",
	event_name: "api_call",
	idempotency_key: "idem_1",
};

describe("versioned endpoint validation", () => {
	test("rejects invalid current-version request bodies before handlers run", async () => {
		const endpoint = createPaymentEndpoint(
			"/customers",
			{
				method: "POST",
				body: customerCreateSchema,
			},
			async () => {
				throw new Error("handler should not run for invalid input");
			},
		);

		let error: unknown;
		try {
			await endpoint({
				// SAFETY: intentionally passes an incomplete customer body to trigger validation.
				body: { name: "Acme" } as never,
				context: versionContext(),
				asResponse: true,
			});
		} catch (caught) {
			error = caught;
		}

		expect(error).toBeInstanceOf(APIError);
		if (!(error instanceof APIError)) throw new Error("Expected APIError");
		expect(error.statusCode).toBe(400);
		expect(error.body?.code).toBe("VALIDATION_ERROR");
	});

	test("hands the handler the body the version schema parsed", async () => {
		let received: unknown;
		const endpoint = createPaymentEndpoint(
			"/meter_events",
			{ method: "POST", body: usageEventCreateSchema },
			async (ctx) => {
				received = ctx.body;
				return {};
			},
		);

		await endpoint({
			// SAFETY: intentionally passes an undeclared key to verify schema stripping.
			body: { ...meterEventBody, unknown_key: "strip me" } as never,
			context: versionContext(),
		});

		expect(received).toEqual({
			...meterEventBody,
			properties: {},
		});
	});

	test("hands the handler coerced body values", async () => {
		let received: unknown;
		const endpoint = createPaymentEndpoint(
			"/meter_events",
			{ method: "POST", body: usageEventCreateSchema },
			async (ctx) => {
				received = ctx.body;
				return {};
			},
		);

		await endpoint({
			// SAFETY: intentionally passes an ISO string to verify timestamp coercion.
			body: {
				...meterEventBody,
				timestamp: "2026-09-01T00:00:00.000Z",
			} as never,
			context: versionContext(),
		});

		expect(received).toMatchObject({
			timestamp: new Date("2026-09-01T00:00:00.000Z"),
		});
	});

	test("hands the handler the query the version schema parsed", async () => {
		const received: unknown[] = [];
		const endpoint = createPaymentEndpoint(
			"/meters",
			{ method: "GET", query: meterListSchema },
			async (ctx) => {
				received.push(ctx.query);
				return {};
			},
		);

		// SAFETY: intentionally passes an empty query to verify schema defaults.
		await endpoint({ query: {} as never, context: versionContext() });
		await endpoint({
			// SAFETY: intentionally passes a string limit to verify query coercion.
			query: { limit: "5" } as never,
			context: versionContext(),
		});

		expect(received).toEqual([
			expect.objectContaining({ limit: 10 }),
			expect.objectContaining({ limit: 5 }),
		]);
	});

	test("keeps concurrent router requests on their own parsed body", async () => {
		const gate = Promise.withResolvers<void>();
		let arrived = 0;
		const holdUntilBothArrive = createMiddleware(async () => {
			arrived += 1;
			if (arrived === 2) gate.resolve();
			await gate.promise;
			return {};
		});
		const endpoint = createPaymentEndpoint(
			"/meter_events",
			{
				method: "POST",
				body: usageEventCreateSchema,
				use: [holdUntilBothArrive],
				metadata: { public: true },
			},
			async (ctx) => ({ idempotency_key: ctx.body.idempotency_key }),
		);
		const { handler } = createRouter(
			{ endpoint },
			{ routerContext: versionContext() },
		);

		const send = async (idempotencyKey: string) => {
			const response = await handler(
				new Request("http://localhost/meter_events", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						...meterEventBody,
						idempotency_key: idempotencyKey,
					}),
				}),
			);
			return response.json();
		};

		await expect(
			Promise.all([send("idem_a"), send("idem_b")]),
		).resolves.toEqual([
			{ idempotency_key: "idem_a" },
			{ idempotency_key: "idem_b" },
		]);
	});
});
