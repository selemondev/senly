import {
	API_ERROR_GUIDANCE,
	ApiError,
	CHECKOUT_PROMPT_PENDING_GUIDANCE,
	guidanceForErrorCode,
} from "@senly/errors";
import {
	darajaApiErrors,
	darajaErrors,
	MPESA_PROVIDER_ERRORS,
} from "@senly/provider/daraja/errors";
import type { EndpointOptions } from "better-call";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { DatabaseError } from "pg";
import { describe, expect, test, vi } from "vitest";
import * as z from "zod";

import { createPaymentEndpoint, router, toCallError } from "@/core/api";
import { errorResponse } from "@/core/api/error-response";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import type { JsonRecordValue } from "@/core/db/adapters/internal/adapter-types";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import type { SenlyPluginEndpointTree } from "@/core/plugins/types";
import type { PaymentContext } from "@/core/types/context";
import { createInactivePaymentRegistry } from "@/test-support/inactive-payment-registry";
import { partialFake } from "@/test-support/partial-fake";
import { routeProbe } from "@/test-support/payment-registry";

type JsonBody = Record<string, JsonRecordValue>;

const BASE = "https://api.acme.test/api/billing";

const throwing = (
	path: string,
	thrown: () => Error,
	options?: { public?: boolean },
) => {
	const endpointOptions: Parameters<typeof createPaymentEndpoint>[1] = {
		method: "GET",
		use: [requestIdMiddleware],
	};
	if (options?.public) {
		endpointOptions.metadata = { public: true };
	}
	return createPaymentEndpoint(path, endpointOptions, async () => {
		throw thrown();
	});
};

const driverError = (fields: {
	message: string;
	code: string;
	table: string;
	constraint?: string;
	column?: string;
	detail?: string;
}) => {
	const { message, ...rest } = fields;
	const cause = Object.assign(new DatabaseError(message, 0, "error"), {
		severity: "ERROR",
		schema: "public",
		...rest,
	});
	return new DrizzleQueryError(
		`insert into "${fields.table}" ("id", "email", "phone") values ($1, $2, $3)`,
		["0193c0de-0000-7000-8000-000000000001", "ada@example.com", "254712345678"],
		cause,
	);
};

const DRIVER_ERRORS = {
	unique: driverError({
		message:
			'duplicate key value violates unique constraint "customers_email_lower_idx"',
		code: "23505",
		table: "customers",
		constraint: "customers_email_lower_idx",
		detail: "Key (email)=(ada@example.com) already exists.",
	}),
	check: driverError({
		message:
			'new row for relation "payment_intents" violates check constraint "payment_intents_amount_positive"',
		code: "23514",
		table: "payment_intents",
		constraint: "payment_intents_amount_positive",
		detail:
			"Failing row contains (0193c0de-0000-7000-8000-000000000001, -5, KES, 254712345678).",
	}),
	notNull: driverError({
		message:
			'null value in column "first_name" of relation "customers" violates not-null constraint',
		code: "23502",
		table: "customers",
		column: "first_name",
		detail:
			"Failing row contains (0193c0de-0000-7000-8000-000000000001, null, ada@example.com).",
	}),
	uniqueExpression: driverError({
		message:
			'duplicate key value violates unique constraint "customers_email_lower_idx"',
		code: "23505",
		table: "customers",
		constraint: "customers_email_lower_idx",
		detail: "Key (lower(email::text))=(ada@example.com) already exists.",
	}),
};

const logged = vi.fn();
const warned = vi.fn();

type ProbeEndpoint = { path: string; options: EndpointOptions };
type ProbeNamespaces = Record<
	string,
	Record<string, ProbeEndpoint> | SenlyPluginEndpointTree
>;

const asPluginNamespaces = (
	namespaces: ProbeNamespaces,
): PaymentContext["pluginNamespaces"] =>
	// SAFETY: probe endpoints are real createPaymentEndpoint instances matching SenlyPluginEndpointTree.
	namespaces as PaymentContext["pluginNamespaces"];

const pluginNamespaces = asPluginNamespaces({
	probe: {
		providerFailure: throwing("/probe/provider", () =>
			new ApiError(
				"Unreadable reply.",
				darajaApiErrors.invalidResponse().code,
				502,
			).forProvider(darajaApiErrors.providerId),
		),
		publicProviderFailure: throwing(
			"/probe/public-provider",
			() =>
				new ApiError(
					"Unreadable reply.",
					darajaApiErrors.invalidResponse().code,
					502,
				).forProvider(darajaApiErrors.providerId),
			{ public: true },
		),
		badRequest: throwing(
			"/probe/400",
			() => new ApiError("Bad.", "CHECKOUT_SESSION_NOT_PAYABLE", 400),
		),
		unauthorized: throwing(
			"/probe/401",
			() => new ApiError("No key.", "INVALID_API_KEY", 401),
		),
		notFound: throwing(
			"/probe/404",
			() => new ApiError("Missing.", "CUSTOMER_NOT_FOUND", 404),
		),
		unregistered: throwing(
			"/probe/404-unregistered",
			() => new ApiError("Missing.", "PROBE_RECORD_NOT_FOUND", 404),
		),
		conflict: throwing(
			"/probe/409",
			() => new ApiError("Busy.", "PAYMENT_INTENT_ALREADY_PROCESSING", 409),
		),
		gone: throwing(
			"/probe/410",
			() => new ApiError("Closed.", "CHECKOUT_SESSION_NOT_PAYABLE", 410),
		),
		tooMany: throwing(
			"/probe/429",
			() => new ApiError("Slow down.", "RATE_LIMIT_EXCEEDED", 429),
		),
		crash: throwing("/probe/500", () => new Error("database went away")),
		unavailable: throwing(
			"/probe/503",
			() => new ApiError("Queues off.", "SERVICE_UNAVAILABLE", 503),
		),
		uniqueViolation: throwing("/probe/23505", () => DRIVER_ERRORS.unique),
		checkViolation: throwing("/probe/23514", () => DRIVER_ERRORS.check),
		notNullViolation: throwing("/probe/23502", () => DRIVER_ERRORS.notNull),
		uniqueExpression: throwing(
			"/probe/23505-expression",
			() => DRIVER_ERRORS.uniqueExpression,
		),
		databaseDown: throwing(
			"/probe/503-database",
			() => new ApiError("Database off.", "DATABASE_UNAVAILABLE", 503),
		),
		throttledUnavailable: throwing("/probe/503-retry-after", () => {
			const error = new ApiError("Busy.", "SERVICE_UNAVAILABLE", 503);
			error.headers = { "Retry-After": "7" };
			return error;
		}),
		typed: throwing(
			"/probe/typed",
			() =>
				new ApiError("Not enough money.", "insufficient_funds", 409, {
					type: "PAYMENT_ERROR",
				}),
		),
		promptPending: throwing("/probe/prompt-pending", () => {
			const error = new ApiError(
				"A payment prompt is already waiting on another phone (07••••3813).",
				"PAYMENT_IN_PROGRESS",
				409,
				{ phone: "07••••3813" },
			);
			error.guidance = CHECKOUT_PROMPT_PENDING_GUIDANCE;
			return error;
		}),
		field: throwing(
			"/probe/field",
			() =>
				new ApiError("Unknown event type.", "INVALID_EVENT_TYPE", 400, {
					param: "enabled_events[1]",
					location: "body",
					known: 3,
				}),
		),
		fieldOnly: throwing(
			"/probe/field-only",
			() =>
				new ApiError("Bad type.", "INVALID_EVENT_TYPE", 400, {
					param: "type",
					location: "query",
				}),
		),
		bare: createPaymentEndpoint(
			"/probe/bare",
			{ method: "GET", metadata: { public: true } },
			async () => ({ ok: true }),
		),
		body: createPaymentEndpoint(
			"/probe/body",
			{
				method: "POST",
				body: z.object({
					amount: z.number(),
					currency: z.string(),
					mode: z.enum(["live", "test"]).optional(),
					note: z.string().min(2).optional(),
					lines: z.array(z.object({ qty: z.number().min(1) })).optional(),
				}),
			},
			async () => ({ ok: true }),
		),
		publicUnavailable: throwing(
			"/probe/public-503",
			() => new ApiError("Queue down.", "SERVICE_UNAVAILABLE", 503),
			{ public: true },
		),
		echo: createPaymentEndpoint(
			"/probe/echo",
			{
				method: "GET",
				use: [requestIdMiddleware],
				metadata: { public: true },
			},
			async (ctx) => ({ request_id: ctx.context.requestId }),
		),
	},
});

const testContext = partialFake<PaymentContext>({
	logger: partialFake<PaymentContext["logger"]>({
		error: logged,
		warn: warned,
	}),
	appName: "Acme",
	baseURL: BASE,
	tunnelURL: "",
	version: "0.0.0-test",
	pluginNamespaces,
	options: partialFake<PaymentContext["options"]>({
		appName: "Acme",
		baseURL: "https://api.acme.test",
		basePath: "/api/billing",
		version: "2026-11-26",
		rateLimit: { enabled: false },
	}),
	paymentRegistry: createInactivePaymentRegistry(),
	internalAdapter: partialFake<PaymentContext["internalAdapter"]>({
		findCheckoutSessionByPublicToken: async () => null,
		findInvoiceByPaymentToken: async () => ({
			id: "inv_1",
			status: "OPEN",
			currency: "KES",
		}),
	}),
});

const { handler } = router(testContext, { routeServerOnly: "all" });

const requestIdPattern = /^req_[0-9a-f-]{36}$/;

const expectEnvelope = async (
	response: Response,
	expected: { status: number; type: string; code: string },
) => {
	const header = response.headers.get("X-Request-Id");
	expect(header).toMatch(requestIdPattern);
	expect(response.status).toBe(expected.status);
	expect(await response.json()).toMatchObject({
		error: {
			type: expected.type,
			code: expected.code,
			status: expected.status,
			request_id: header,
		},
	});
};

describe("error envelope", () => {
	test("an untagged callback error uses the provider registered for that route", async () => {
		const path = "/probe/provider-callback";
		const paymentRegistry = new ProviderRegistry().register(
			routeProbe("GET", path),
		);
		const { code, message, action, agent } =
			darajaApiErrors.invalidCallbackToken();
		const callback = createPaymentEndpoint(
			path,
			{ method: "GET", metadata: { inbound: true } },
			async () => {
				throw new ApiError(message, code, 403);
			},
		);
		const endpoint = router(
			{
				...testContext,
				paymentRegistry,
				pluginNamespaces: asPluginNamespaces({ probe: { callback } }),
			},
			{ routeServerOnly: "all" },
		);
		const response = await endpoint.handler(new Request(BASE + path));
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			error: { code, action, agent },
		});
	});

	test("the router adds registered provider guidance only to private responses", async () => {
		const { error } = await (
			await handler(new Request(`${BASE}/probe/provider`))
		).json();
		const { action, agent } = darajaApiErrors.invalidResponse();
		expect(error).toMatchObject({ action, agent, status: 502 });
		expect(error).not.toHaveProperty("providerId");
		const publicBody = await (
			await handler(new Request(`${BASE}/probe/public-provider`))
		).json();
		expect(publicBody.error).not.toHaveProperty("action");
		expect(publicBody.error).not.toHaveProperty("agent");
	});

	test("API guidance follows the owner when two providers use the same code", () => {
		const paymentRegistry = createInactivePaymentRegistry();
		const { code, message, action, agent } =
			darajaApiErrors.invalidCallbackToken();
		const other = {
			action: "Check the other account.",
			agent: { ...agent, instruction: "Check the other receipt." },
		};
		paymentRegistry.registerWording({
			id: "OTHER",
			describe: () => ({
				networks: [
					{ id: "a", name: "A" },
					{ id: "b", name: "B" },
				],
			}),
			errors: {
				...MPESA_PROVIDER_ERRORS,
				providerId: "other",
				apiGuidance: { [code]: other },
			},
		});
		const read = (error: ApiError) =>
			errorResponse(error, "req", { paymentRegistry }).body.error;
		const owned = (id: string) =>
			new ApiError(message, code, 403).forProvider(id);
		expect(read(owned("daraja"))).toMatchObject({ action, agent });
		expect(read(owned("OTHER"))).toMatchObject(other);
		expect(read(owned("other"))).toMatchObject(other);
		expect(read(owned(darajaApiErrors.providerId))).toMatchObject({
			action,
			agent,
		});
		const payment = darajaErrors.insufficientFunds();
		expect(
			read(
				new ApiError(payment.message, payment.code, 402).forProvider(
					payment.providerId,
				),
			),
		).toMatchObject({
			action: payment.action,
			agent: payment.agent,
		});
		expect(() =>
			paymentRegistry.registerWording({
				id: "THIRD",
				describe: () => ({ networks: [] }),
				errors: MPESA_PROVIDER_ERRORS,
			}),
		).toThrow("provider error ID daraja belongs to daraja");
		expect(paymentRegistry.errorWording("THIRD")).toBeUndefined();
		expect(read(owned("UNKNOWN"))).not.toHaveProperty("action");
		expect(read(new ApiError(message, code, 403))).not.toHaveProperty("agent");
		const explicit = owned("OTHER");
		explicit.guidance = { action, agent };
		expect(read(explicit)).toMatchObject({ action, agent });
		expect(
			read(
				new ApiError("Unavailable.", "SERVICE_UNAVAILABLE", 503).forProvider(
					"OTHER",
				),
			).agent?.retry,
		).toBe("after_wait");
	});

	test.each([
		[400, "invalid_request_error", "CHECKOUT_SESSION_NOT_PAYABLE"],
		[401, "authentication_error", "INVALID_API_KEY"],
		[404, "invalid_request_error", "CUSTOMER_NOT_FOUND"],
		[409, "invalid_request_error", "PAYMENT_INTENT_ALREADY_PROCESSING"],
		[410, "invalid_request_error", "CHECKOUT_SESSION_NOT_PAYABLE"],
		[429, "rate_limit_error", "RATE_LIMIT_EXCEEDED"],
		[500, "api_error", "INTERNAL_SERVER_ERROR"],
		[503, "api_error", "SERVICE_UNAVAILABLE"],
	])(
		"answers a %i with type %s and the request id",
		async (status, type, code) => {
			const response = await handler(new Request(`${BASE}/probe/${status}`));

			await expectEnvelope(response, { status, type, code });
		},
	);

	test("tells an agent to wait out a 503 and send the same request", async () => {
		const { error } = await (
			await handler(new Request(`${BASE}/probe/503`))
		).json();

		expect(error.action).toBe(API_ERROR_GUIDANCE.SERVICE_UNAVAILABLE?.action);
		expect(error.agent).toMatchObject({
			retry: "after_wait",
			wait_seconds: 30,
			needs_customer: false,
		});
	});

	test.each([
		["/probe/503", "SERVICE_UNAVAILABLE"],
		["/probe/503-database", "DATABASE_UNAVAILABLE"],
	])("sends Retry-After 30 on %s (%s)", async (path, code) => {
		const response = await handler(new Request(`${BASE}${path}`));
		const { error } = await response.json();

		expect(response.status).toBe(503);
		expect(error.code).toBe(code);
		expect(response.headers.get("Retry-After")).toBe("30");
		expect(error.agent.wait_seconds).toBe(30);
	});

	test("keeps the Retry-After a 503 was thrown with", async () => {
		const response = await handler(
			new Request(`${BASE}/probe/503-retry-after`),
		);

		expect(response.headers.get("Retry-After")).toBe("7");
	});

	test("sends no Retry-After on a 409 or a 500", async () => {
		for (const status of [409, 500]) {
			const response = await handler(new Request(`${BASE}/probe/${status}`));
			expect(response.headers.get("Retry-After"), String(status)).toBeNull();
		}
	});

	const DRIVER_TEXT = [
		"customers_email_lower_idx",
		"payment_intents_amount_positive",
		"customers",
		"payment_intents",
		"public",
		"relation",
		"Key (",
		"Failing row",
		"ada@example.com",
		"254712345678",
		"insert into",
		"params",
		'"table"',
		'"constraint"',
		'"detail"',
		'"schema"',
	];

	test.each([
		[
			"23505",
			409,
			{
				code: "CUSTOMER_ALREADY_EXISTS",
				message: "Customer with this email already exists",
				context: { field: "email" },
			},
		],
		[
			"23514",
			400,
			{
				code: "DATABASE_CONSTRAINT_VIOLATION",
				message: "The request violates a database constraint",
			},
		],
		[
			"23502",
			400,
			{
				code: "REQUIRED_FIELD_MISSING",
				message: "Missing required field 'first_name'",
				context: { field: "first_name" },
			},
		],
		[
			"23505-expression",
			409,
			{
				code: "CUSTOMER_ALREADY_EXISTS",
				message: "Customer already exists",
			},
		],
	])(
		"answers Postgres %s with %i and no table, constraint, detail or SQL",
		async (sqlState, status, expected) => {
			const response = await handler(new Request(`${BASE}/probe/${sqlState}`));
			const { error } = JSON.parse(await response.text());
			const { action, agent, ...envelope } = error;
			const text = JSON.stringify(envelope);

			expect(response.status).toBe(status);
			expect(error).toMatchObject({ status, ...expected });
			expect(Object.keys(error.context ?? {}).sort()).toEqual(
				"context" in expected ? ["field"] : [],
			);
			const guidance = guidanceForErrorCode(expected.code);
			expect(action).toBe(guidance?.action);
			expect(agent).toEqual(guidance?.agent);
			for (const fragment of DRIVER_TEXT) {
				expect(text, fragment).not.toContain(fragment);
			}
		},
	);

	test("logs the table and constraint of a Postgres refusal, not the row values", async () => {
		warned.mockClear();

		const response = await handler(new Request(`${BASE}/probe/23505`));
		const { error } = await response.json();

		expect(warned).toHaveBeenCalledTimes(1);
		const [message, fields] = warned.mock.calls[0] ?? [];
		expect(message).toBe(
			"The database refused the write with 23505; answered 409 CUSTOMER_ALREADY_EXISTS.",
		);
		expect(fields).toEqual({
			request_id: error.request_id,
			route: "GET /probe/23505",
			outcome: "failed",
			error: { code: "CUSTOMER_ALREADY_EXISTS", statusCode: 409 },
			details: {
				sql_state: "23505",
				table: "customers",
				constraint: "customers_email_lower_idx",
				key: "email",
			},
		});
		expect(JSON.stringify(fields)).not.toContain("ada@example.com");
	});

	test("carries the action and agent block an error was thrown with", async () => {
		const response = await handler(new Request(`${BASE}/probe/prompt-pending`));

		expect(response.status).toBe(409);
		expect((await response.json()).error).toMatchObject({
			code: "PAYMENT_IN_PROGRESS",
			context: { phone: "07••••3813" },
			action: CHECKOUT_PROMPT_PENDING_GUIDANCE.action,
			agent: CHECKOUT_PROMPT_PENDING_GUIDANCE.agent,
		});
	});

	test("leaves the action and agent block off a code with no next step", async () => {
		const { error } = await (
			await handler(new Request(`${BASE}/probe/404-unregistered`))
		).json();

		expect(error).not.toHaveProperty("action");
		expect(error).not.toHaveProperty("agent");
	});

	test("logs an unexpected error once with the request id and route", async () => {
		logged.mockClear();

		const response = await handler(
			new Request(`${BASE}/probe/500?token=secret`),
		);
		const { error } = await response.json();

		expect(error.message).toBe("An unexpected error occurred");
		expect(logged).toHaveBeenCalledTimes(1);
		const [thrown, fields] = logged.mock.calls[0] ?? [];
		expect(thrown).toBeInstanceOf(Error);
		if (!(thrown instanceof Error)) {
			throw new Error("Expected Error");
		}
		expect(thrown.message).toBe("database went away");
		expect(fields).toEqual({
			request_id: error.request_id,
			route: "GET /probe/500",
		});
	});

	test("logs nothing for an error with a code", async () => {
		logged.mockClear();

		await handler(new Request(`${BASE}/probe/409`));

		expect(logged).not.toHaveBeenCalled();
	});

	test("answers a 500 when the logger itself throws", async () => {
		logged.mockImplementationOnce(() => {
			throw new Error("log sink closed");
		});

		const response = await handler(new Request(`${BASE}/probe/500`));

		await expectEnvelope(response, {
			status: 500,
			type: "api_error",
			code: "INTERNAL_SERVER_ERROR",
		});
	});

	test("takes the type from an error that carries one", async () => {
		const response = await handler(new Request(`${BASE}/probe/typed`));

		await expectEnvelope(response, {
			status: 409,
			type: "payment_error",
			code: "insufficient_funds",
		});
	});

	test("lifts a field error's param and location to the top of the error", async () => {
		const response = await handler(new Request(`${BASE}/probe/field`));

		expect((await response.json()).error).toMatchObject({
			code: "INVALID_EVENT_TYPE",
			param: "enabled_events[1]",
			location: "body",
			context: { known: 3 },
		});
	});

	test("drops a context that held only the field", async () => {
		const { error } = await (
			await handler(new Request(`${BASE}/probe/field-only`))
		).json();

		expect(error).toMatchObject({ param: "type", location: "query" });
		expect(error).not.toHaveProperty("context");
	});

	test("answers a malformed path id with a typed validation error", async () => {
		const response = await handler(
			new Request(`${BASE}/payment_intents/pi_doesnotexist`),
		);

		await expectEnvelope(response, {
			status: 400,
			type: "invalid_request_error",
			code: "VALIDATION_ERROR",
		});
	});

	const post = (path: string, body: JsonBody) =>
		handler(
			new Request(`${BASE}${path}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
		);

	test("lists every invalid field and names the first in the message", async () => {
		const response = await post("/customers", { email: "not-an-email" });

		expect(response.status).toBe(400);
		expect((await response.json()).error).toMatchObject({
			code: "VALIDATION_ERROR",
			action: API_ERROR_GUIDANCE.VALIDATION_ERROR?.action,
			agent: API_ERROR_GUIDANCE.VALIDATION_ERROR?.agent,
			message: "first_name is required.",
			param: "first_name",
			location: "body",
			errors: [
				{
					param: "first_name",
					location: "body",
					message: "first_name is required.",
				},
				{
					param: "email",
					location: "body",
					message: "email: Enter a valid email address.",
				},
			],
		});
	});

	test("words a schema the router validates the same way", async () => {
		const response = await post("/probe/body", { amount: "5", note: "x" });

		expect((await response.json()).error).toMatchObject({
			code: "VALIDATION_ERROR",
			message: "amount must be a number.",
			param: "amount",
			location: "body",
			errors: [
				{
					param: "amount",
					location: "body",
					message: "amount must be a number.",
				},
				{
					param: "currency",
					location: "body",
					message: "currency is required.",
				},
				{
					param: "note",
					location: "body",
					message: "note must be at least 2 characters.",
				},
			],
		});
	});

	test("words a wrong option and an index in the field path", async () => {
		const response = await post("/probe/body", {
			amount: 5,
			currency: "KES",
			mode: "demo",
			lines: [{ qty: 1 }, { qty: 0 }],
		});

		expect((await response.json()).error.errors).toEqual([
			{
				param: "mode",
				location: "body",
				message: "mode must be live or test.",
			},
			{
				param: "lines[1].qty",
				location: "body",
				message: "lines[1].qty must be at least 1.",
			},
		]);
	});

	test("answers malformed JSON with INVALID_JSON", async () => {
		const response = await handler(
			new Request(`${BASE}/customers`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: "{",
			}),
		);

		await expectEnvelope(response, {
			status: 400,
			type: "invalid_request_error",
			code: "INVALID_JSON",
		});
	});
});

describe("in-process database refusals", () => {
	test.each(Object.entries(DRIVER_ERRORS))(
		"serializes the %s refusal without the driver's row values or SQL",
		(_name, thrown) => {
			const error = toCallError(thrown);
			expect(error).toBeInstanceOf(ApiError);
			if (!(error instanceof ApiError)) {
				throw new Error("Expected ApiError");
			}
			expect(error.cause).toBe(thrown.cause);
			const text = JSON.stringify(error);
			for (const leaked of [
				"ada@example.com",
				"254712345678",
				"Failing row",
				"insert into",
				'"detail"',
				'"constraint"',
			]) {
				expect(text).not.toContain(leaked);
			}
		},
	);
});

describe("request id", () => {
	test("tags a route that runs no request id middleware", async () => {
		const response = await handler(new Request(`${BASE}/probe/bare`));

		expect(response.status).toBe(200);
		expect(response.headers.get("X-Request-Id")).toMatch(requestIdPattern);
	});

	test("hands the handler the id the response header carries", async () => {
		const response = await handler(new Request(`${BASE}/probe/echo`));

		expect(await response.json()).toEqual({
			request_id: response.headers.get("X-Request-Id"),
		});
	});

	test("tags a path no route matches", async () => {
		const response = await handler(new Request(`${BASE}/no/such/route`));

		expect(response.status).toBe(404);
		expect(response.headers.get("X-Request-Id")).toMatch(requestIdPattern);
	});

	test("gives each request its own id", async () => {
		const first = await handler(new Request(`${BASE}/probe/bare`));
		const second = await handler(new Request(`${BASE}/probe/bare`));

		expect(first.headers.get("X-Request-Id")).not.toBe(
			second.headers.get("X-Request-Id"),
		);
	});
});

describe("public pay routes", () => {
	const pay = (path: string, body: { phone_number?: string }) =>
		handler(
			new Request(`${BASE}${path}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
		);

	test.each(["/checkout/sessions/public/tok_1/pay", "/pay/tok_1"])(
		"%s answers a malformed phone number with INVALID_PHONE_NUMBER",
		async (path) => {
			await expectEnvelope(await pay(path, { phone_number: "0712" }), {
				status: 400,
				type: "invalid_request_error",
				code: "INVALID_PHONE_NUMBER",
			});
		},
	);

	test.each(["/checkout/sessions/public/tok_1/pay", "/pay/tok_1"])(
		"%s answers a missing phone number with PHONE_NUMBER_REQUIRED and omits server guidance",
		async (path) => {
			const response = await pay(path, {});
			const body = await response.clone().json();
			await expectEnvelope(response, {
				status: 400,
				type: "invalid_request_error",
				code: "PHONE_NUMBER_REQUIRED",
			});
			expect(body.error).not.toHaveProperty("action");
			expect(body.error).not.toHaveProperty("agent");
		},
	);

	test("public probe route omits action and agent guidance while server route includes them", async () => {
		const publicBody = await (
			await handler(new Request(`${BASE}/probe/public-503`))
		).json();
		expect(publicBody.error.code).toBe("SERVICE_UNAVAILABLE");
		expect(publicBody.error).not.toHaveProperty("action");
		expect(publicBody.error).not.toHaveProperty("agent");

		const serverBody = await (
			await handler(new Request(`${BASE}/probe/503`))
		).json();
		expect(serverBody.error.action).toBe(
			API_ERROR_GUIDANCE.SERVICE_UNAVAILABLE?.action,
		);
		expect(serverBody.error.agent).toBeDefined();
	});
});
