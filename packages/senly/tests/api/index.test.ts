import { APIError, createMiddleware, createRouter } from "better-call";
import { describe, expect, test } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import {
	customerCreateSchema,
	meterListSchema,
	usageEventCreateSchema,
} from "@/core/schemas";

const versionContext = () => ({ options: { version: "2026-08-27" } }) as never;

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
				// Intentionally invalid body — the test asserts validation rejects it
				// at runtime; the cast only bypasses the compile-time shape check.
				body: { name: "Acme" } as never,
				context: {
					options: {
						version: "2026-08-27",
					},
				} as any,
				asResponse: true,
			});
		} catch (caught) {
			error = caught;
		}

		expect(error).toBeInstanceOf(APIError);
		expect((error as APIError).statusCode).toBe(400);
		expect((error as APIError).body?.code).toBe("VALIDATION_ERROR");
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
			body: { ...meterEventBody, unknown_key: "strip me" } as never,
			context: versionContext(),
		});

		expect(received).toEqual({
			...meterEventBody,
			properties: {},
			timestamp: expect.any(Date),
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

		await endpoint({ query: {} as never, context: versionContext() });
		await endpoint({
			query: { limit: "5" } as never,
			context: versionContext(),
		});

		expect(received).toEqual([
			expect.objectContaining({ limit: 10 }),
			expect.objectContaining({ limit: 5 }),
		]);
	});

	test("keeps concurrent router requests on their own parsed body", async () => {
		// The router hands every request the same context object, so both requests
		// are held at a gate and resumed together to interleave their middleware.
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
