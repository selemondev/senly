import { EventsEnum } from "@senly/shared";
import { APIError, createMiddleware, createRouter } from "better-call";
import { describe, expect, test } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import { operatorApprovalOpenApiSchema } from "@/core/api/routes/operator-approvals";
import { refundResponseOpenApiSchema } from "@/core/api/routes/refunds";
import { openapi } from "@/core/api/utils/openapi";
import {
	customerCreateSchema,
	meterListSchema,
	priceCreateSchema,
	usageEventCreateSchema,
} from "@/core/schemas";
import { getSchema } from "@/core/utils/schemas";
import type { ApiVersion } from "@/core/utils/version";

// SAFETY: version middleware reads only context.options.version.
const versionContext = (version: ApiVersion = "2026-11-26") =>
	({ options: { version } }) as never;

const meterEventBody = {
	external_customer_id: "cus_ext_1",
	event_name: "api_call",
	idempotency_key: "idem_1",
};

describe("versioned endpoint validation", () => {
	test("validates a pending reversal against the 202 schema on direct calls", async () => {
		const approval = {
			id: "oap_0198d6b2-4c1e-7a3f-9b2d-6e8f1a2c3d4e",
			object: "operator_approval",
			object_type: "payment_intent",
			object_id: "intent",
			action: "payment_intent.external_reversal",
			payload: { provider_reference: "receipt" },
			reasons: ["transfer_missing"],
			amount: 1751,
			currency: "USD",
			status: "pending",
			approval_kind: null,
			requested_by: "ops",
			requested_at: 100,
			self_approve_after: 86500,
			decided_by: null,
			decided_at: null,
			result: null,
			created_at: 100,
			updated_at: 100,
		};
		const endpoint = createPaymentEndpoint(
			"/reversals",
			{
				method: "POST",
				metadata: {
					openapi: openapi({
						responses: {
							201: {
								description: "Refund",
								content: {
									"application/json": { schema: refundResponseOpenApiSchema },
								},
							},
							202: {
								description: "Approval",
								content: {
									"application/json": { schema: operatorApprovalOpenApiSchema },
								},
							},
						},
					}),
				},
			},
			async (ctx) => ctx.json({ ...approval, internal: true }, { status: 202 }),
		);
		expect(await endpoint({ context: versionContext("2026-12-27") })).toEqual(
			approval,
		);
	});

	test("applies the pinned currency set to prices and their optional currencies before creating them", async () => {
		const created: string[] = [];
		const endpoint = createPaymentEndpoint(
			"/prices",
			{ method: "POST", body: priceCreateSchema, metadata: { public: true } },
			async ({ body }) => {
				created.push(body.currency);
				return body;
			},
		);
		const send = (version: ApiVersion, currency: string, other: string) => {
			const { handler } = createRouter(
				{ endpoint },
				{ routerContext: versionContext(version) },
			);
			return handler(
				new Request("http://localhost/prices", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						product_id: "prod_0198d6b2-4c1e-7a3f-9b2d-6e8f1a2c3d4e",
						unit_amount: 3500,
						currency,
						currency_options: { [other]: { unit_amount: 900 } },
					}),
				}),
			);
		};
		expect((await send("2026-11-26", "NGN", "KES")).status).toBe(400);
		expect((await send("2026-11-26", "USD", "NGN")).status).toBe(400);
		expect((await send("2026-11-26", "USD", "KES")).status).toBe(200);
		expect((await send("2026-12-27", "NGN", "ZZZ")).status).toBe(400);
		expect((await send("2026-12-27", "NGN", "NGN")).status).toBe(400);
		const accepted = await send("2026-12-27", "NGN", "JPY");
		expect(await accepted.json()).toMatchObject({
			currency: "NGN",
			unit_amount: 3500,
			currency_options: { JPY: { unit_amount: 900 } },
		});
		expect(created).toEqual(["USD", "NGN"]);
	});

	test("selects payment attempt flows and provider error codes by event version", () => {
		for (const version of ["2026-11-26", "2026-12-27"] as const) {
			const failed = getSchema(version, "eventDataSchemaByType")[
				EventsEnum.PAYMENT_INTENT_FAILED
			];
			const flow =
				failed.shape.payment_intent.shape.latest_attempt.unwrap().shape.flow;
			const code = failed.shape.error.shape.code;
			for (const entry of ["HOSTED", "POPUP"]) {
				expect(flow.safeParse(entry).success).toBe(version === "2026-12-27");
			}
			expect(code.safeParse("acme_card_declined").success).toBe(
				version === "2026-12-27",
			);
			expect(code.safeParse("").success).toBe(false);
		}
	});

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
