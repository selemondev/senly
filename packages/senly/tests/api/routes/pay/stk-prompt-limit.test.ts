import { createHash, createHmac } from "node:crypto";

import {
	ApiError,
	EndpointError,
	PAY_LINK_PROMPT_PENDING_GUIDANCE,
	payLinkUnavailableGuidance,
	paymentPromptLimitGuidance,
} from "@senly/errors";
import { Currency, InvoiceStatus, PaymentIntentStatus } from "@senly/shared";
import { beforeEach, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	initiatePaymentByToken,
	retrievePaymentAttemptByToken,
	retrievePaymentByToken,
} from "@/core/api/routes/pay";
import {
	PAYMENT_PROMPT_LIMIT_EXCEEDED,
	STK_PROMPT_LIMITS,
} from "@/core/payments/stk-prompt-limit";
import { deriveInstanceKey } from "@/core/security/instance-key";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters, RedisClient } from "@/core/types/redis";
import {
	type IntentPatch,
	withInitiationClaim,
} from "@/test-support/initiation-claim";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

type InitiationJob = {
	type: string;
	data: {
		attempt_id?: string;
		payment_intent_id?: string;
		phone_number?: string;
	};
};

const initiated: InitiationJob["data"][] = [];
const paymentQueue = {
	async add(_name: string, job: InitiationJob) {
		if (job.type === "attempt_send" || job.type === "payment_initiation") {
			initiated.push(job.data);
		}
	},
};

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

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
				const inWindow = windows[index] as number[];
				return {
					admitted: inWindow.length < maxRequests,
					count: inWindow.length,
					remaining: Math.max(0, maxRequests - inWindow.length),
					reset: (inWindow[0] ?? now) + windowSeconds * 1000,
				};
			});
			const admitted = results.every((result) => result.admitted);
			for (const [index, { key }] of buckets.entries()) {
				const inWindow = windows[index] as number[];
				if (admitted) inWindow.push(now);
				hits.set(key, inWindow);
			}
			return results;
		},
	};
	return client;
};

class FakeInternalAdapter {
	invoices = new Map<string, Record<string, unknown>>();
	paymentIntents = new Map<string, Record<string, unknown>>();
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
		currentStatuses: string[],
		data: Record<string, unknown>,
	) {
		const intent = this.paymentIntents.get(id);
		if (!intent || !currentStatuses.includes(intent.status as string)) {
			return null;
		}
		const updated = { ...intent, ...data };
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

	setInvoice(token: string, patch: Record<string, unknown>) {
		const invoice = this.invoices.get(token);
		if (invoice) this.invoices.set(token, { ...invoice, ...patch });
	}

	async createPaymentIntent(input: Record<string, unknown>) {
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
		const intent = {
			id: `pi_${++this.seq}`,
			status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
			provider: "daraja",
			test_clock_id:
				this.customerClocks.get(input.customer_id as string) ?? null,
			...input,
		};
		this.paymentIntents.set(intent.id, intent);
		return intent;
	}

	async updateInvoice(id: string, data: Record<string, unknown>) {
		for (const [token, invoice] of this.invoices) {
			if (invoice.id === id) this.invoices.set(token, { ...invoice, ...data });
		}
	}

	async updatePaymentIntent(id: string, data: IntentPatch) {
		const intent = this.paymentIntents.get(id);
		if (!intent) return null;
		const updated = { ...intent, ...data };
		this.paymentIntents.set(id, updated);
		return updated;
	}

	async confirmPaymentIntent(id: string) {
		const intent = this.paymentIntents.get(id);
		if (!intent) return null;
		const confirmed = { ...intent, status: PaymentIntentStatus.PROCESSING };
		this.paymentIntents.set(id, confirmed);
		return confirmed;
	}

	async createEvent(input: Record<string, unknown>) {
		return { id: `evt_${++this.seq}`, ...input };
	}

	async createAuditLog() {}

	cancelLatestIntent() {
		const latest = [...this.paymentIntents.values()].at(-1);
		if (latest) {
			this.paymentIntents.set(latest.id as string, {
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

beforeEach(() => {
	initiated.length = 0;
	redis = createMemoryRedis();
	internalAdapter = new FakeInternalAdapter();
	internalAdapter.addInvoice("tokenA");
	internalAdapter.addInvoice("tokenB");
	context = {
		options: { version: "2026-11-26", redis: partialFake<RedisClient>(redis) },
		version: "2026-11-26",
		appName: "test",
		baseURL: "https://merchant.example.com",
		adapter: {
			transaction: async <T>(fn: (trx: unknown) => Promise<T>) => {
				const intents = new Map(internalAdapter.paymentIntents);
				try {
					return await fn({});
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
			debug: () => {},
			info: () => {},
			warn: () => {},
			error: () => {},
		},
	} as unknown as PaymentContext;
});

const pay = (token: string, phone: string) =>
	(initiatePaymentByToken(rateLimiters) as unknown as DirectEndpoint)({
		method: "POST",
		params: { token },
		body: { phone_number: phone },
		context,
		request: new Request(`https://merchant.example.com/pay/${token}`, {
			method: "POST",
		}),
		asResponse: true,
	}).then(
		(response) => ({ status: (response as Response).status, error: null }),
		(error: unknown) => {
			const cause = error instanceof EndpointError ? error.cause : error;
			if (!(cause instanceof ApiError)) throw cause;
			return { status: cause.statusCode as number, error: cause };
		},
	);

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
			attempt < STK_PROMPT_LIMITS.perPaymentLink.maxPrompts;
			attempt++
		) {
			const result = await payThenCancel(
				"tokenA",
				phones[attempt % 3] as string,
			);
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
			attempt < STK_PROMPT_LIMITS.perPaymentLink.maxPrompts;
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
		const read = (endpoint: unknown, path: string) =>
			(endpoint as DirectEndpoint)({
				method: "GET",
				params: { token: "tokenA" },
				context,
				request: new Request(`https://merchant.example.com${path}`),
				asResponse: true,
			});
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
