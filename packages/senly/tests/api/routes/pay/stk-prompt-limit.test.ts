import { createHash, createHmac } from "node:crypto";

import {
	ApiError,
	EndpointError,
	PAY_LINK_PROMPT_PENDING_GUIDANCE,
	payLinkUnavailableGuidance,
	paymentPromptLimitGuidance,
} from "@senly/errors";
import { daraja } from "@senly/provider/daraja";
import { Currency, InvoiceStatus, PaymentIntentStatus } from "@senly/shared";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	initiatePaymentByToken,
	retrievePaymentAttemptByToken,
	retrievePaymentByToken,
} from "@/core/api/routes/pay";
import { ClockPrompt } from "@/core/payments/clock-prompt";
import {
	PAYMENT_PROMPT_LIMIT_EXCEEDED,
	PROMPT_LIMITS,
} from "@/core/payments/phone-prompt-limit";
import { captureProviders } from "@/core/providers/configured";
import { initializeRedis, resetRedis } from "@/core/redis";
import { deriveInstanceKey } from "@/core/security/instance-key";
import type {
	InternalAdapter,
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
import type { PaymentJobData } from "@/core/types/queues.interface";
import type { RateLimiters, RedisClient } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import {
	fakeTransactionAdapter,
	type IntentPatch,
	withInitiationClaim,
} from "@/test-support/initiation-claim";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import { installCatalog } from "@/test-support/provider-scope";

type InitiationJob = Extract<
	PaymentJobData,
	{ type: "attempt_send" | "payment_initiation" }
>;

const initiated: InitiationJob["data"][] = [];
const paymentQueue = {
	async add(_name: string, job: PaymentJobData) {
		if (job.type === "attempt_send" || job.type === "payment_initiation") {
			initiated.push(job.data);
		}
		return {};
	},
};

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

interface FakeInvoice {
	id: string;
	number: string;
	customer_id: string;
	status: InvoiceStatus;
	amount_due: number;
	currency: Currency;
	description: string;
	subscription_id: string | null;
	payment_intent_id: string | null;
	test_clock_id?: string | null;
}

interface FakePaymentIntent {
	id: string;
	status: PaymentIntentStatus;
	provider: string;
	test_clock_id: string | null;
	invoice_id?: string | null;
	customer_id?: string;
	phone_number?: string | null;
	amount?: number;
	currency?: Currency;
	description?: string | null;
	metadata?: IntentPatch["metadata"];
	provider_transaction_id?: string | null;
	provider_metadata?: IntentPatch["provider_metadata"];
	last_error?: IntentPatch["last_error"];
}

type FakeIntentUpdate = {
	status?: PaymentIntentStatus;
	amount?: number;
	phone_number?: string;
	description?: string;
	metadata?: IntentPatch["metadata"];
	provider_transaction_id?: string;
	provider_metadata?: IntentPatch["provider_metadata"];
	last_error?: IntentPatch["last_error"];
};

const applyIntentPatch = (
	intent: FakePaymentIntent,
	data: FakeIntentUpdate,
): FakePaymentIntent => {
	const updated: FakePaymentIntent = { ...intent };
	if (data.status !== undefined) updated.status = data.status;
	if (data.amount !== undefined) updated.amount = data.amount;
	if (data.phone_number !== undefined) updated.phone_number = data.phone_number;
	if (data.description !== undefined) updated.description = data.description;
	if (data.metadata !== undefined) updated.metadata = data.metadata;
	if (data.provider_transaction_id !== undefined) {
		updated.provider_transaction_id = data.provider_transaction_id;
	}
	if (data.provider_metadata !== undefined) {
		updated.provider_metadata = data.provider_metadata;
	}
	if (data.last_error !== undefined) updated.last_error = data.last_error;
	return updated;
};

const createMemoryRedis = () => {
	const hits = new Map<string, number[]>();
	const client = {
		hits,
		consumeCalls: 0,
		failing: false,
		async consumeAll(buckets: Parameters<RedisClient["consumeAll"]>[0]) {
			client.consumeCalls += 1;
			if (client.failing) throw new Error("ECONNREFUSED");
			const now = Date.now();
			const windows = buckets.map(({ key, windowSeconds }) =>
				(hits.get(key) ?? []).filter((at) => at > now - windowSeconds * 1000),
			);
			const results = buckets.map(({ maxRequests, windowSeconds }, index) => {
				const inWindow = windows[index] ?? [];
				return {
					admitted: inWindow.length < maxRequests,
					count: inWindow.length,
					remaining: Math.max(0, maxRequests - inWindow.length),
					reset: (inWindow[0] ?? now) + windowSeconds * 1000,
				};
			});
			const admitted = results.every((result) => result.admitted);
			for (const [index, { key }] of buckets.entries()) {
				const inWindow = windows[index] ?? [];
				if (admitted) inWindow.push(now);
				hits.set(key, inWindow);
			}
			return results;
		},
	};
	return client;
};

class FakeInternalAdapter {
	invoices = new Map<string, FakeInvoice>();
	paymentIntents = new Map<string, FakePaymentIntent>();
	customerClocks = new Map<string, string>();
	seq = 0;

	addInvoice(token: string, customerId = "cus_1") {
		const id = `inv_${token}`;
		this.invoices.set(token, {
			id,
			number: `INV-${token}`,
			customer_id: customerId,
			status: InvoiceStatus.OPEN,
			amount_due: 1500,
			currency: Currency.KES,
			description: "Invoice payment",
			subscription_id: null,
			payment_intent_id: null,
		});
	}

	async findInvoiceByPaymentToken(token: string) {
		return this.invoices.get(token) ?? null;
	}

	async lockInvoiceWithOwners() {}

	async findInvoiceById(id: string) {
		return (
			[...this.invoices.values()].find((invoice) => invoice.id === id) ?? null
		);
	}

	async lockPaymentIntent() {}

	async updatePaymentIntentStatusIfCurrent(
		id: string,
		currentStatuses: PaymentIntentStatus[],
		data: Parameters<InternalAdapter["updatePaymentIntentStatusIfCurrent"]>[2],
	): Promise<FakePaymentIntent | null> {
		const intent = this.paymentIntents.get(id);
		if (!intent || !currentStatuses.includes(intent.status)) {
			return null;
		}
		const updated = applyIntentPatch(intent, data);
		this.paymentIntents.set(id, updated);
		return updated;
	}

	async findPaymentIntentById(id: string) {
		return this.paymentIntents.get(id) ?? null;
	}

	async findPaymentIntentsByInvoice(invoiceId: string) {
		return [...this.paymentIntents.values()].filter(
			(intent) => intent.invoice_id === invoiceId,
		);
	}

	setInvoice(token: string, patch: Partial<FakeInvoice>) {
		const invoice = this.invoices.get(token);
		if (invoice) this.invoices.set(token, { ...invoice, ...patch });
	}

	async createPaymentIntent(
		input: Parameters<InternalAdapter["createPaymentIntent"]>[0],
	): Promise<FakePaymentIntent> {
		const open = [...this.paymentIntents.values()].some(
			(existing) =>
				existing.invoice_id === input.invoice_id &&
				existing.status !== PaymentIntentStatus.FAILED &&
				existing.status !== PaymentIntentStatus.CANCELED,
		);
		if (open) {
			throw Object.assign(new Error("duplicate key"), {
				code: "23505",
				constraint: "payment_intent_open_invoice_idx",
			});
		}
		const intent: FakePaymentIntent = {
			id: `pi_${++this.seq}`,
			status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
			provider: "daraja",
			test_clock_id: input.customer_id
				? (this.customerClocks.get(input.customer_id) ?? null)
				: null,
			...input,
		};
		this.paymentIntents.set(intent.id, intent);
		return intent;
	}

	async updateInvoice(
		id: string,
		data: Parameters<InternalAdapter["updateInvoice"]>[1],
	): Promise<Partial<FakeInvoice>> {
		for (const [token, invoice] of this.invoices) {
			if (invoice.id === id) {
				const updated: FakeInvoice = { ...invoice };
				if (data.description !== undefined) {
					updated.description = data.description;
				}
				if (data.payment_intent_id !== undefined) {
					updated.payment_intent_id = data.payment_intent_id;
				}
				this.invoices.set(token, updated);
				return updated;
			}
		}
		return {};
	}

	async updatePaymentIntent(
		id: string,
		data: IntentPatch,
	): Promise<Partial<FakePaymentIntent>> {
		const intent = this.paymentIntents.get(id);
		if (!intent) return {};
		const updated = applyIntentPatch(intent, data);
		this.paymentIntents.set(id, updated);
		return updated;
	}

	async confirmPaymentIntent(id: string) {
		const intent = this.paymentIntents.get(id);
		if (!intent) return null;
		const confirmed: FakePaymentIntent = {
			...intent,
			status: PaymentIntentStatus.PROCESSING,
		};
		this.paymentIntents.set(id, confirmed);
		return confirmed;
	}

	async createEvent(input: Parameters<InternalAdapter["createEvent"]>[0]) {
		return { id: `evt_${++this.seq}`, ...input };
	}

	async createAuditLog() {
		return {};
	}

	cancelLatestIntent() {
		const latest = [...this.paymentIntents.values()].at(-1);
		if (latest) {
			this.paymentIntents.set(latest.id, {
				...latest,
				status: PaymentIntentStatus.CANCELED,
			});
		}
	}
}

const withAttemptStore = (fake: FakeInternalAdapter) => {
	for (const [key, value] of Object.entries(withInitiationClaim(fake))) {
		if (!(key in fake)) Object.defineProperty(fake, key, { value });
	}
	return fake;
};

let redis: ReturnType<typeof createMemoryRedis>;
let internalAdapter: FakeInternalAdapter;
let context: PaymentContext;
let uninstall: () => void;

afterEach(() => {
	uninstall();
	resetRedis();
});

beforeEach(() => {
	const provider = daraja();
	uninstall = installCatalog(
		captureProviders({ providers: { daraja: provider } }),
	);
	initiated.length = 0;
	redis = createMemoryRedis();
	internalAdapter = new FakeInternalAdapter();
	internalAdapter.addInvoice("tokenA");
	internalAdapter.addInvoice("tokenB");
	context = partialFake<PaymentRequestContext>({
		options: { version: "2026-11-26", redis: partialFake<RedisClient>(redis) },
		version: "2026-11-26",
		appName: "test",
		baseURL: "https://merchant.example.com",
		adapter: {
			transaction: async (fn) => {
				const intents = new Map(internalAdapter.paymentIntents);
				try {
					return await fn(fakeTransactionAdapter);
				} catch (error) {
					internalAdapter.paymentIntents = intents;
					throw error;
				}
			},
		},
		internalAdapter: withAttemptStore(internalAdapter),
		paymentRegistry: createTestPaymentRegistry(),
		internalQueues: { payment: paymentQueue },
		runtimeEvents: { emit: <T>(value: T) => value },
		secret: "whsec_test",
		requestId: "pay-prompt-limit-test",
		plugins: [],
		pluginEvents: {},
		logger: {
			logWarning: () => {},
			info: () => {},
			warn: () => {},
			error: () => {},
		},
	});
	const twin = ClockPrompt.from("daraja", provider, context);
	if (!twin) throw new Error("Expected a simulated phone payment provider");
	context.paymentRegistry.registerTwin(twin);
});

const pay = async (token: string, phone: string) => {
	// SAFETY: better-call endpoints are callable directly with request parts and context.
	const endpoint = initiatePaymentByToken(rateLimiters) as DirectEndpoint;
	try {
		// SAFETY: `asResponse: true` makes better-call resolve with a Response.
		const response = (await endpoint({
			method: "POST",
			params: { token },
			body: { phone_number: phone },
			context,
			request: new Request(`https://merchant.example.com/pay/${token}`, {
				method: "POST",
			}),
			asResponse: true,
		})) as Response;
		return { status: response.status, error: null };
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		if (!(cause instanceof ApiError)) throw cause;
		return { status: Number(cause.statusCode), error: cause };
	}
};

const payThenCancel = async (token: string, phone: string) => {
	const result = await pay(token, phone);
	internalAdapter.cancelLatestIntent();
	return result;
};

const expectPromptLimit = (result: Awaited<ReturnType<typeof pay>>) => {
	expect(result.status).toBe(429);
	expect(result.error?.errorCode).toBe(PAYMENT_PROMPT_LIMIT_EXCEEDED);
	const retryAfter = Number(result.error?.headers?.["Retry-After"]);
	expect(retryAfter).toBeGreaterThan(0);
	expect(retryAfter).toBeLessThanOrEqual(3600);
	expect(result.error?.message).toMatch(
		/^Too many payment requests for now\. Try again in \d+ minutes?\.$/,
	);
	expect(result.error?.message).not.toMatch(/phone|number|link/i);
	expect(result.error?.guidance).toEqual(
		paymentPromptLimitGuidance(retryAfter),
	);
};

describe("STK prompt limits on /pay/:token", () => {
	test("the 6th prompt on one payment link within an hour gets 429 with Retry-After", async () => {
		const phones = ["0711000001", "0711000002", "0711000003"];
		for (
			let attempt = 0;
			attempt < PROMPT_LIMITS.perPaymentLink.maxPrompts;
			attempt++
		) {
			const phone = phones[attempt % 3];
			if (!phone) throw new Error("missing test phone");
			const result = await payThenCancel("tokenA", phone);
			expect(result.status).toBe(202);
		}
		expect(initiated).toHaveLength(5);

		expectPromptLimit(await pay("tokenA", "0711000004"));
		expect(initiated).toHaveLength(5);
	});

	test("the 4th prompt to one phone across two payment links gets 429", async () => {
		expect((await payThenCancel("tokenA", "0722000001")).status).toBe(202);
		expect((await payThenCancel("tokenA", "+254722000001")).status).toBe(202);
		expect((await payThenCancel("tokenB", "254722000001")).status).toBe(202);

		expect(redis.hits.get("stk_prompts:link:inv_tokenB")).toHaveLength(1);
		expectPromptLimit(await pay("tokenB", "0722 000 001"));
		expect(initiated).toHaveLength(3);
		expect(redis.hits.get("stk_prompts:link:inv_tokenB")).toHaveLength(1);

		expect((await pay("tokenB", "0722000002")).status).toBe(202);
		expect(initiated).toHaveLength(4);
		const keys = [...redis.hits.keys()].join();
		expect(keys).not.toMatch(/722000001/);
		expect(keys).not.toContain(
			createHash("sha256").update("+254722000001").digest("hex"),
		);
	});

	test("parallel pays on one invoice spend the phone allowance once", async () => {
		const results = await Promise.all(
			[0, 1, 2].map(() => pay("tokenA", "0755000001")),
		);

		expect(results.map((result) => result.status)).toEqual([202, 202, 202]);
		expect(initiated).toHaveLength(1);
		const phoneKey = createHmac(
			"sha256",
			deriveInstanceKey("whsec_test", "stk-prompt-limit"),
		)
			.update("+254755000001")
			.digest("hex");
		expect(redis.hits.get(`stk_prompts:phone:${phoneKey}`)).toHaveLength(1);
		expect(redis.hits.get("stk_prompts:link:inv_tokenA")).toHaveLength(1);
	});

	test("a used-up payment link does not spend the phone allowance", async () => {
		for (
			let attempt = 0;
			attempt < PROMPT_LIMITS.perPaymentLink.maxPrompts;
			attempt++
		) {
			await payThenCancel(
				"tokenA",
				`07660000${String(attempt).padStart(2, "0")}`,
			);
		}

		expectPromptLimit(await pay("tokenA", "0766000099"));
		const phoneKey = createHmac(
			"sha256",
			deriveInstanceKey("whsec_test", "stk-prompt-limit"),
		)
			.update("+254766000099")
			.digest("hex");
		expect(redis.hits.get(`stk_prompts:phone:${phoneKey}`) ?? []).toHaveLength(
			0,
		);
	});

	test("a replay while a prompt is in flight does not spend the budget", async () => {
		expect((await pay("tokenA", "0733000001")).status).toBe(202);
		for (let replay = 0; replay < 10; replay++) {
			expect((await pay("tokenA", "0733000001")).status).toBe(202);
		}
		expect(initiated).toHaveLength(1);
		expect(redis.consumeCalls).toBe(1);
	});

	test("attempt and page reads never consume the prompt budget", async () => {
		initializeRedis(
			partialFake<RedisClient>({
				consume: async () => ({
					admitted: true,
					remaining: 1,
					reset: Date.now() + 60_000,
				}),
			}),
		);
		const read = (
			endpoint:
				| ReturnType<typeof retrievePaymentAttemptByToken>
				| ReturnType<typeof retrievePaymentByToken>,
			path: string,
		) => {
			// SAFETY: better-call endpoints are callable directly with request parts and context.
			const direct = endpoint as DirectEndpoint;
			return direct({
				method: "GET",
				params: { token: "tokenA" },
				context,
				request: new Request(`https://merchant.example.com${path}`),
				asResponse: true,
			});
		};
		for (let poll = 0; poll < 20; poll++) {
			await read(
				retrievePaymentAttemptByToken(rateLimiters),
				"/pay/tokenA/attempt",
			);
			await read(retrievePaymentByToken(rateLimiters), "/pay/tokenA");
		}
		expect(redis.consumeCalls).toBe(0);
	});

	test("a Redis error yields 503 and no prompt", async () => {
		redis.failing = true;
		const result = await pay("tokenA", "0744000001");

		expect(result.status).toBe(503);
		expect(result.error?.errorCode).toBe("SERVICE_UNAVAILABLE");
		expect(initiated).toHaveLength(0);
		expect(
			[...internalAdapter.paymentIntents.values()].map(
				(intent) => intent.status,
			),
		).toEqual([PaymentIntentStatus.REQUIRES_CONFIRMATION]);
	});

	test("stores the payer's phone as +254… whatever spelling was sent", async () => {
		expect((await pay("tokenA", "0742643813")).status).toBe(202);

		const [intent] = [...internalAdapter.paymentIntents.values()];
		expect(intent?.phone_number).toBe("+254742643813");
		expect(initiated[0]).not.toHaveProperty("phone_number");
	});

	test("payments on a test clock skip both prompt limits while real payments stay limited", async () => {
		internalAdapter.addInvoice("tokenClocked", "cus_clocked");
		internalAdapter.customerClocks.set("cus_clocked", "clock_1");
		internalAdapter.setInvoice("tokenClocked", { test_clock_id: "clock_1" });
		const phone = "0700000001";

		for (let attempt = 0; attempt < 6; attempt++) {
			expect((await payThenCancel("tokenClocked", phone)).status).toBe(202);
		}
		expect(initiated).toHaveLength(6);
		expect(redis.consumeCalls).toBe(0);

		expect((await payThenCancel("tokenA", phone)).status).toBe(202);
		expect((await payThenCancel("tokenA", phone)).status).toBe(202);
		expect((await payThenCancel("tokenB", phone)).status).toBe(202);
		expectPromptLimit(await pay("tokenB", phone));
	});
});

describe("refusals on /pay/:token", () => {
	test("refuses a second phone while the first phone's prompt is open, and answers the same phone pending", async () => {
		expect((await pay("tokenA", "0742643813")).status).toBe(202);
		expect((await pay("tokenA", "254742643813")).status).toBe(202);

		const other = await pay("tokenA", "0711000001");

		expect(other.status).toBe(409);
		expect(other.error?.errorCode).toBe("PAYMENT_IN_PROGRESS");
		expect(other.error?.message).toBe(
			"A payment prompt for this invoice is already waiting on another phone (07••••3813).",
		);
		expect(other.error?.context).toEqual({ phone: "07••••3813" });
		expect(other.error?.guidance).toBe(PAY_LINK_PROMPT_PENDING_GUIDANCE);
		expect(JSON.stringify(other.error?.context)).not.toContain("742643813");
		expect(internalAdapter.paymentIntents.size).toBe(1);
		expect(initiated).toHaveLength(1);
	});

	test("lets a second phone pay once the first prompt failed", async () => {
		await payThenCancel("tokenA", "0742643813");

		expect((await pay("tokenA", "0711000001")).status).toBe(202);
		expect(initiated).toHaveLength(2);
	});

	test.each([
		[InvoiceStatus.PAID, "paid"],
		[InvoiceStatus.VOID, "void"],
		[InvoiceStatus.DRAFT, "draft"],
	] as const)(
		"names %s as the reason a link is unavailable",
		async (status, reason) => {
			internalAdapter.setInvoice("tokenA", { status });

			const result = await pay("tokenA", "0742643813");

			expect(result.status).toBe(410);
			expect(result.error?.errorCode).toBe("PAYMENT_LINK_UNAVAILABLE");
			expect(result.error?.context).toEqual({ reason });
			expect(result.error?.guidance).toEqual(
				payLinkUnavailableGuidance(reason),
			);
			expect(initiated).toHaveLength(0);
		},
	);

	test("names nothing_due when the invoice has no amount due", async () => {
		internalAdapter.setInvoice("tokenA", { amount_due: 0 });

		const result = await pay("tokenA", "0742643813");

		expect(result.status).toBe(400);
		expect(result.error?.errorCode).toBe("INVOICE_NOT_PAYABLE");
		expect(result.error?.context).toEqual({ reason: "nothing_due" });
		expect(result.error?.guidance).toEqual(
			payLinkUnavailableGuidance("nothing_due"),
		);
	});
});
