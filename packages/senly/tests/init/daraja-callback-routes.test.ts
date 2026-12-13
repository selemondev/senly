import { InvoiceStatus, ProviderCallbackOutcome } from "@senly/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { initSenly } from "@/core/init/base";
import { issuedTransactionStatusQueryKey } from "@/core/providers/daraja/status-query";
import {
	resolveC2BUrls,
	resolveCallbackUrl,
	resolveReversalUrls,
	resolveTransactionStatusUrls,
} from "@/core/providers/daraja/utils";
import type { JsonValue } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";
import { createPaybillRegistry } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";

const BASE_URL = "https://acme.test/api/billing";
const SAFARICOM_IP = "196.201.214.200";
const SHORT_CODE = "600638";
const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIjRSB9AYP6x6BH4KW8n0";

const STK_CALLBACK = {
	Body: {
		stkCallback: {
			MerchantRequestID: "29115-34620561-1",
			CheckoutRequestID: "ws_CO_191220191020363925",
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			CallbackMetadata: {
				Item: [
					{ Name: "Amount", Value: 1 },
					{ Name: "MpesaReceiptNumber", Value: "NLJ7RT61SV" },
					{ Name: "TransactionDate", Value: 20191219102115 },
					{ Name: "PhoneNumber", Value: 254708374149 },
				],
			},
		},
	},
};

const C2B_PAYMENT = {
	TransactionType: "Pay Bill",
	TransID: "RKTQDM7W6S",
	TransTime: "20191122063845",
	TransAmount: "10",
	BusinessShortCode: SHORT_CODE,
	BillRefNumber: "INV-0008",
	InvoiceNumber: "",
	OrgAccountBalance: "",
	ThirdPartyTransID: "",
	MSISDN: "254708374149",
	FirstName: "John",
	MiddleName: "",
	LastName: "Doe",
};

const RESULT = {
	Result: {
		ResultType: 0,
		ResultCode: 0,
		ResultDesc: "The service request is processed successfully.",
		OriginatorConversationID: "10571-7910404-1",
		ConversationID: "AG_20191219_00004e48cf7e3533f581",
		TransactionID: "NLJ41HAY6Q",
	},
};

type AdapterCall = { method: string; args: unknown[] };
type AdapterAnswers = Record<string, JsonValue>;

const startSenly = (
	calls: AdapterCall[],
	answers: AdapterAnswers = {},
	overrides: Partial<SenlyOptions> = {},
	contextExtras: Partial<PaymentContext> = {},
) => {
	const options: SenlyOptions = Object.assign(
		partialFake<SenlyOptions>({
			version: "2026-11-26",
			database: {},
			redis: {},
			trustedIpHeaders: ["x-real-ip"],
		}),
		overrides,
	);
	const internalAdapter = new Proxy(
		partialFake<PaymentContext["internalAdapter"]>({}),
		{
			get:
				(_target, method) =>
				async (...args: unknown[]) => {
					calls.push({ method: String(method), args });
					return (
						{ findPaymentIntentsAwaitingStkResult: [], ...answers }[
							String(method)
						] ?? null
					);
				},
		},
	);
	const context: PaymentContext = Object.assign(
		partialFake<PaymentContext>({
			baseURL: BASE_URL,
			secret: SECRET,
			pluginNamespaces: {},
			adapter: {},
			runtimeEvents: { emit: <T>(event: T) => event },
			logger: { info() {}, warn() {}, error() {}, logWarning() {} },
		}),
		{
			options: { ...options, baseURL: "https://acme.test" },
			internalAdapter,
			paymentRegistry: createPaybillRegistry(SHORT_CODE),
		},
		contextExtras,
	);
	return initSenly(options, async () => context);
};

const post = (
	senly: Payment,
	url: string,
	body: JsonValue,
	ip = SAFARICOM_IP,
) =>
	senly.handler(
		new Request(url, {
			method: "POST",
			headers: { "content-type": "application/json", "x-real-ip": ip },
			body: JSON.stringify(body),
		}),
	);

const lookedUp = (calls: AdapterCall[], method: string) =>
	calls.flatMap((call) => (call.method === method ? [call.args] : []));

const CALLBACK_LOG_METHODS = new Set([
	"createProviderCallback",
	"updateProviderCallback",
]);

const withoutCallbackLog = (calls: AdapterCall[]) =>
	calls.filter((call) => !CALLBACK_LOG_METHODS.has(call.method));

const createMemoryRedis = () => {
	const values = new Map<string, unknown>();
	const counts = new Map<string, number>();
	return partialFake<RedisClient>({
		async get<T>(key: string) {
			// SAFETY: tests only read each key with the same type they stored under it.
			return (values.get(key) ?? null) as T | null;
		},
		async set<T>(key: string, value: T) {
			values.set(key, value);
		},
		async setIfAbsent<T>(key: string, value: T) {
			if (values.has(key)) return false;
			values.set(key, value);
			return true;
		},
		async consume(key: string, maxRequests: number, windowSeconds: number) {
			const count = (counts.get(key) ?? 0) + 1;
			counts.set(key, count);
			return {
				admitted: count <= maxRequests,
				count: Math.min(count, maxRequests),
				remaining: Math.max(0, maxRequests - count),
				reset: Date.now() + windowSeconds * 1000,
			};
		},
	});
};

describe("Daraja callback routes over HTTP", () => {
	const savedStudio = process.env.SENLY_STUDIO;

	beforeEach(() => {
		process.env.SENLY_STUDIO = "1";
		vi.stubEnv("SENLY_SECRET", SECRET);
		vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
		vi.stubEnv("DARAJA_PASS_KEY", "pass");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", SHORT_CODE);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	test("accepts an STK result from Safaricom and looks up its prompt", async () => {
		const calls: AdapterCall[] = [];
		const senly = startSenly(calls);

		const response = await post(
			senly,
			resolveCallbackUrl(BASE_URL),
			STK_CALLBACK,
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ ResultCode: 0 });
		expect(lookedUp(calls, "findPaymentAttemptByProviderReference")).toEqual([
			["DARAJA", "ws_CO_191220191020363925"],
		]);
	});

	test("accepts a C2B payment that pays an open invoice in full", async () => {
		const calls: AdapterCall[] = [];
		const senly = startSenly(calls, {
			findInvoiceByNumber: { status: InvoiceStatus.OPEN, amount_due: 1000 },
		});

		const response = await post(
			senly,
			resolveC2BUrls(BASE_URL).validation_url,
			C2B_PAYMENT,
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			ResultCode: "0",
			ResultDesc: "Accepted",
		});
		expect(lookedUp(calls, "findInvoiceByNumber")).toEqual([["INV-0008"]]);
	});

	test("rejects a C2B payment whose bill reference names no invoice", async () => {
		const senly = startSenly([]);

		const response = await post(
			senly,
			resolveC2BUrls(BASE_URL).validation_url,
			C2B_PAYMENT,
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			ResultCode: "C2B00012",
			ResultDesc: "Rejected",
		});
	});

	test("rejects a C2B payment sent to another shortcode as an invalid short code", async () => {
		const calls: AdapterCall[] = [];
		const senly = startSenly(calls, {
			findInvoiceByNumber: { status: InvoiceStatus.OPEN, amount_due: 1000 },
		});

		const response = await post(
			senly,
			resolveC2BUrls(BASE_URL).validation_url,
			{ ...C2B_PAYMENT, BusinessShortCode: "999999" },
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			ResultCode: "C2B00015",
			ResultDesc: "Rejected",
		});
		expect(lookedUp(calls, "findInvoiceByNumber")).toEqual([]);
	});

	test("without Pull, stores a C2B confirmation as a DETECTED receipt and queues a Daraja status check instead of settling it", async () => {
		vi.stubEnv("DARAJA_INITIATOR_NAME", "senly-initiator");
		vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "encrypted-credential");
		const calls: AdapterCall[] = [];
		const add = vi.fn(async () => ({}));
		const senly = startSenly(
			calls,
			{ findInvoiceByNumber: { status: InvoiceStatus.OPEN, amount_due: 1000 } },
			{ redis: createMemoryRedis() },
			{
				// SAFETY: the confirmation route only calls payment.add on the queues.
				internalQueues: { payment: { add } } as never,
				// SAFETY: runWithTransaction only calls transaction on this adapter; the fake internal adapter ignores the handle.
				adapter: {
					transaction: <T>(run: (trx: Record<string, never>) => Promise<T>) =>
						run({}),
				} as never,
			},
		);

		const response = await post(
			senly,
			resolveC2BUrls(BASE_URL).confirmation_url,
			C2B_PAYMENT,
		);

		expect(response.status).toBe(200);
		expect(withoutCallbackLog(calls).map((call) => call.method)).toEqual([
			"findProviderEventRecord",
			"findPaymentReceiptByProviderTransactionId",
			"createPaymentReceipt",
		]);
		expect(add).toHaveBeenCalledWith(
			"payment:receipt_verify",
			{
				type: "receipt_verify",
				data: {
					receipt_id: "RKTQDM7W6S",
					attempt: 1,
					flow: "UNSOLICITED",
					network: undefined,
				},
			},
			{ jobId: "receipt-verify-rktqdm7w6s", delay: 30_000 },
		);
	});

	test("settles nothing from a C2B confirmation for another shortcode", async () => {
		const calls: AdapterCall[] = [];
		const senly = startSenly(calls, {
			findInvoiceByNumber: { status: InvoiceStatus.OPEN, amount_due: 1000 },
		});

		const response = await post(
			senly,
			resolveC2BUrls(BASE_URL).confirmation_url,
			{ ...C2B_PAYMENT, BusinessShortCode: "999999" },
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			ResultCode: 0,
			ResultDesc: "Accepted",
		});
		expect(withoutCallbackLog(calls)).toEqual([]);
	});

	test("with Pull configured, queues a C2B confirmation for verification instead of settling it", async () => {
		vi.stubEnv("DARAJA_PULL_NOMINATED_NUMBER", "254700000000");
		const calls: AdapterCall[] = [];
		const add = vi.fn(async () => ({}));
		const senly = startSenly(
			calls,
			{ findInvoiceByNumber: { status: InvoiceStatus.OPEN, amount_due: 1000 } },
			{},
			{ internalQueues: partialFake<InternalQueues>({ payment: { add } }) },
		);

		const response = await post(
			senly,
			resolveC2BUrls(BASE_URL).confirmation_url,
			C2B_PAYMENT,
		);

		expect(response.status).toBe(200);
		expect(withoutCallbackLog(calls).map((call) => call.method)).toEqual([
			"findProviderEventRecord",
			"findPaymentReceiptByProviderTransactionId",
		]);
		expect(add).toHaveBeenCalledWith(
			"payment:receipt_verify",
			{
				type: "receipt_verify",
				data: {
					receipt_id: "RKTQDM7W6S",
					attempt: 0,
					flow: "UNSOLICITED",
					network: undefined,
				},
			},
			{ jobId: "receipt-verify-rktqdm7w6s" },
		);
	});

	test.each([
		["reversal", resolveReversalUrls(BASE_URL).result_url],
		["transaction-status", resolveTransactionStatusUrls(BASE_URL).result_url],
	])(
		"delivers %s results to the shared callback handler",
		async (_kind, url) => {
			const calls: AdapterCall[] = [];
			const redis = createMemoryRedis();
			await redis.set(
				issuedTransactionStatusQueryKey(RESULT.Result.OriginatorConversationID),
				{ original_conversation_id: null },
			);
			const senly = startSenly(calls, {}, { redis });

			const response = await post(senly, url, RESULT);

			expect(response.status).toBe(200);
			expect(lookedUp(calls, "findTransactionByProviderReference")).toEqual([
				["NLJ41HAY6Q"],
			]);
		},
	);

	test("refuses callbacks from outside the Safaricom allowlist", async () => {
		const calls: AdapterCall[] = [];
		const senly = startSenly(calls);
		const urls = [
			resolveReversalUrls(BASE_URL).result_url,
			resolveC2BUrls(BASE_URL).validation_url,
			resolveC2BUrls(BASE_URL).confirmation_url,
		];

		for (const url of urls) {
			const response = await post(senly, url, C2B_PAYMENT, "203.0.113.7");
			expect(response.status).toBe(403);
		}
		expect(withoutCallbackLog(calls)).toEqual([]);
	});

	test("refuses callbacks in production when no trustedIpHeaders are configured", async () => {
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
		vi.stubEnv("DARAJA_PASS_KEY", "pass");
		vi.stubEnv("SENLY_URL", "https://acme.test");
		const calls: AdapterCall[] = [];
		const senly = startSenly(
			calls,
			{},
			{ trustedIpHeaders: undefined, trustSocketAddress: true },
		);
		const urls = [
			resolveCallbackUrl(BASE_URL),
			resolveC2BUrls(BASE_URL).validation_url,
			resolveC2BUrls(BASE_URL).confirmation_url,
		];

		for (const url of urls) {
			const response = await post(senly, url, C2B_PAYMENT);
			expect(response.status).toBe(403);
			const body = JSON.stringify(await response.json());
			expect(body).toContain("CALLBACK_SOURCE_IP_MISSING");
			expect(body).toContain(
				"https://senly.dev/docs/mpesa-callbacks#proxy-only-access",
			);
		}
		expect(withoutCallbackLog(calls)).toEqual([]);
	});

	test("accepts a callback forwarded in-process with its request", async () => {
		const calls: AdapterCall[] = [];
		const senly = startSenly(calls);
		const request = new Request(resolveCallbackUrl(BASE_URL), {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-real-ip": SAFARICOM_IP,
			},
			body: JSON.stringify(STK_CALLBACK),
		});

		const response = await senly.$api.paymentIntents.callback({ request });
		if (!(response instanceof Response)) {
			throw new Error("the callback route answers with a Response");
		}

		expect(await response.json()).toMatchObject({ ResultCode: 0 });
		expect(lookedUp(calls, "findPaymentAttemptByProviderReference")).toEqual([
			["DARAJA", "ws_CO_191220191020363925"],
		]);
		expect(senly.providers.daraja.c2b.validation).toBeInstanceOf(Function);
		expect(senly.providers.daraja.c2b.confirmation).toBeInstanceOf(Function);
	});

	test("counts each untrusted callback and answers the 11th from that source with 429 and no row", async () => {
		const calls: AdapterCall[] = [];
		const senly = startSenly(calls, {}, { redis: createMemoryRedis() });
		const urls = [
			resolveCallbackUrl(BASE_URL),
			resolveC2BUrls(BASE_URL).validation_url,
			resolveC2BUrls(BASE_URL).confirmation_url,
		];

		const forged = [...urls, ...urls, ...urls, ...urls].slice(0, 10);
		for (const url of forged) {
			const response = await post(senly, url, C2B_PAYMENT, "203.0.113.7");
			expect(response.status).toBe(403);
		}
		expect(lookedUp(calls, "createProviderCallback")).toHaveLength(10);
		for (const url of urls) {
			const response = await post(senly, url, C2B_PAYMENT, "203.0.113.7");
			expect(response.status).toBe(429);
			expect(response.headers.get("retry-after")).toBe("600");
			expect(JSON.stringify(await response.json())).toContain(
				"CALLBACK_RATE_LIMITED",
			);
		}
		expect(lookedUp(calls, "createProviderCallback")).toHaveLength(10);

		const genuine = await post(
			senly,
			resolveCallbackUrl(BASE_URL),
			STK_CALLBACK,
		);
		expect(genuine.status).toBe(200);
		expect(lookedUp(calls, "findPaymentAttemptByProviderReference")).toEqual([
			["DARAJA", "ws_CO_191220191020363925"],
		]);
	});

	test("never throttles a Safaricom IP, even for STK callbacks that match no prompt", async () => {
		const calls: AdapterCall[] = [];
		const senly = startSenly(calls, {}, { redis: createMemoryRedis() });
		const url = resolveCallbackUrl(BASE_URL);

		for (let i = 0; i < 15; i += 1) {
			const response = await post(senly, url, STK_CALLBACK);
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({ ResultCode: 0 });
		}
		expect(
			lookedUp(calls, "findPaymentAttemptByProviderReference"),
		).toHaveLength(15);
	});

	test("closes a repeated STK callback as duplicate and looks up no payment", async () => {
		const calls: AdapterCall[] = [];
		const senly = startSenly(calls, {
			createProviderCallback: { id: "pcb_1" },
			updateProviderCallback: true,
			findProviderEventRecord: { id: "per_1", payment_intent_id: "pi_1" },
		});

		const response = await post(
			senly,
			resolveCallbackUrl(BASE_URL),
			STK_CALLBACK,
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			ResultCode: 0,
			ResultDesc: "Accepted",
		});
		expect(withoutCallbackLog(calls).map((call) => call.method)).toEqual([
			"findProviderEventRecord",
		]);
		expect(lookedUp(calls, "findProviderEventRecord")[0]?.slice(0, 2)).toEqual([
			"DARAJA",
			"default",
		]);
		expect(lookedUp(calls, "updateProviderCallback").at(-1)).toEqual([
			"pcb_1",
			expect.objectContaining({
				outcome: ProviderCallbackOutcome.DUPLICATE,
				http_status: 200,
			}),
			expect.anything(),
		]);
	});

	test("refuses an untrusted callback with 403 and keeps no body on its row", async () => {
		const calls: AdapterCall[] = [];
		const senly = startSenly(calls, {
			createProviderCallback: { id: "pcb_1" },
			updateProviderCallback: true,
		});

		const response = await post(
			senly,
			resolveCallbackUrl(BASE_URL),
			STK_CALLBACK,
			"203.0.113.7",
		);

		expect(response.status).toBe(403);
		expect(lookedUp(calls, "createProviderCallback")).toEqual([
			[
				expect.objectContaining({
					provider: "DARAJA",
					currency: "KES",
					source_ip: "203.0.113.7",
					body: null,
					body_sha256: null,
				}),
			],
		]);
		expect(lookedUp(calls, "updateProviderCallback")).toEqual([
			[
				"pcb_1",
				expect.objectContaining({
					outcome: ProviderCallbackOutcome.REFUSED,
					outcome_code: "CALLBACK_SOURCE_IP_FORBIDDEN",
					http_status: 403,
					body: null,
					body_sha256: null,
				}),
				expect.anything(),
			],
		]);
	});

	test("reads the body once and hands the adapter only its bytes", async () => {
		const paymentRegistry = createPaybillRegistry(SHORT_CODE);
		const route = paymentRegistry.adapter("DARAJA").inbound?.routes.stk;
		if (!route) throw new Error("the M-PESA adapter has no STK callback route");
		const handle = vi.spyOn(route, "handle");
		const senly = startSenly([], {}, {}, { paymentRegistry });
		const sent = JSON.stringify(STK_CALLBACK);
		const request = new Request(resolveCallbackUrl(BASE_URL), {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-real-ip": SAFARICOM_IP,
			},
			body: sent,
		});

		const response = await senly.handler(request);

		expect(response.status).toBe(200);
		expect(request.bodyUsed).toBe(true);
		expect(handle.mock.calls).toEqual([
			[
				{
					route: "stk",
					method: "POST",
					sourceIp: SAFARICOM_IP,
					headers: expect.objectContaining({ "x-real-ip": SAFARICOM_IP }),
					query: {},
					body: new TextEncoder().encode(sent),
				},
				expect.any(AbortSignal),
			],
		]);
	});

	test("closes a callback it cannot parse with provider_code unparseable", async () => {
		const calls: AdapterCall[] = [];
		const senly = startSenly(calls, {
			createProviderCallback: { id: "pcb_1" },
			updateProviderCallback: true,
		});

		const response = await senly.handler(
			new Request(resolveCallbackUrl(BASE_URL), {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-real-ip": SAFARICOM_IP,
				},
				body: '{"Body": {"stkCallback"',
			}),
		);

		expect(response.status).toBe(400);
		expect(withoutCallbackLog(calls)).toEqual([]);
		expect(lookedUp(calls, "updateProviderCallback")).toEqual([
			[
				"pcb_1",
				expect.objectContaining({
					outcome: ProviderCallbackOutcome.FAILED,
					outcome_code: "BODY_NOT_JSON",
					provider_code: "unparseable",
					http_status: 400,
				}),
				expect.anything(),
			],
		]);
	});
});
