import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import { CollectionMethod, Currency } from "@senly/shared";
import type { Job } from "bullmq";
import { vi } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { finalizeInvoice, payInvoice } from "@/core/api/routes/invoices/index";
import {
	cancelPaymentIntent,
	confirmPaymentIntent,
	retrievePaymentIntent,
	updatePaymentIntent,
} from "@/core/api/routes/payment-intents/index";
import { stripPrefix } from "@/core/db/utils";
import type { ProviderRegistry } from "@/core/payments/provider-registry";
import { DARAJA_PROVIDER_ID } from "@/core/providers/daraja";
import { processStkCallback } from "@/core/providers/daraja/process";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	handlePaymentCallbackDurable,
	handlePaymentInitiation,
	handlePaymentStatusCheck,
	resolveUnconfirmedPaymentInitiations,
} from "@/core/queue/workers/payments";
import { resolveDunningConfig } from "@/core/subscriptions/retry-policy";
import type { PaymentContext } from "@/core/types/context";
import type {
	AttemptSendJobData,
	InternalQueues,
	PaymentCallbackJobData,
	PaymentStatusCheckJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createDarajaBreakers,
	NO_CANCEL,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import type {
	MigratedDatabase,
	MigratedEngine,
} from "@/test-support/migrated-database";
import {
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

export const SHORT_CODE = "600000";
export const AMOUNT = 150_000;

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type Deferred = PromiseWithResolvers<{
	MerchantRequestID: string;
	CheckoutRequestID: string;
	ResponseCode: string;
	ResponseDescription: string;
	CustomerMessage: string;
}>;

export type StkPushPlan =
	| {
			kind: "accept";
			checkoutRequestId: string;
			beforeAnswer?: () => Promise<void>;
	  }
	| { kind: "hang_up"; beforeAnswer?: () => Promise<void> }
	| { kind: "refuse"; beforeAnswer?: () => Promise<void> }
	| { kind: "time_out"; late: Deferred };

export const acceptedPush = (checkoutRequestId: string) => ({
	MerchantRequestID: `mr_${checkoutRequestId}`,
	CheckoutRequestID: checkoutRequestId,
	ResponseCode: "0",
	ResponseDescription: "Success. Request accepted for processing",
	CustomerMessage: "Success. Request accepted for processing",
});

type StkCallbackPayload = {
	MerchantRequestID: string;
	CheckoutRequestID: string;
	ResultCode: number;
	ResultDesc: string;
	CallbackMetadata?: {
		Item: Array<{ Name: string; Value: string | number }>;
	};
};

export const stkCallbackBody = (
	checkoutRequestId: string,
	resultCode: number,
	phone: string,
	receipt?: string,
) => {
	const stkCallback: StkCallbackPayload = {
		MerchantRequestID: `mr_${checkoutRequestId}`,
		CheckoutRequestID: checkoutRequestId,
		ResultCode: resultCode,
		ResultDesc:
			resultCode === 0
				? "The service request is processed successfully."
				: "Request cancelled by user",
	};
	if (resultCode === 0) {
		stkCallback.CallbackMetadata = {
			Item: [
				{ Name: "Amount", Value: AMOUNT / 100 },
				{ Name: "MpesaReceiptNumber", Value: receipt ?? "TKA0000001" },
				{ Name: "TransactionDate", Value: 20261120090000 },
				{ Name: "PhoneNumber", Value: Number(phone.replace("+", "")) },
			],
		};
	}
	return { Body: { stkCallback } };
};

export const startStkHarness = async (
	engine: MigratedEngine,
	label: string,
	paymentRegistry: ProviderRegistry = createTestPaymentRegistry(),
) => {
	stubDarajaCollectEnv(SHORT_CODE);
	const db: MigratedDatabase = await startMigratedDatabase(
		engine,
		schemaWithout([]),
		{ paymentRegistry: () => paymentRegistry },
	);
	const redis: TestRedis = await createTestRedis();
	const queues: InternalQueues = createQueues({
		email: true,
		connection: redis.connection,
		prefix: `${label}-${engine.replace(/\W/g, "")}-${Math.trunc(process.hrtime()[1]).toString(36)}`,
	});
	const context = partialFake<PaymentContext & { requestId: string }>({
		options: {
			version: DEFAULT_VERSION,
			redis: {
				consumeAll: async (buckets) =>
					buckets.map(() => ({
						admitted: true,
						count: 0,
						remaining: 1,
						reset: Date.now(),
					})),
			},
		},
		dunning: resolveDunningConfig({
			retryHours: { start: 0, end: 24 },
			spreadMinutes: 0,
		}),
		secret: "attempt-dual-write-secret-0123456789abcdef",
		version: DEFAULT_VERSION,
		appName: "test",
		baseURL: "https://merchant.example.com",
		tunnelURL: "",
		adapter: db.adapter,
		internalAdapter: db.internal,
		internalQueues: queues,
		paymentRegistry,
		runtimeEvents: { emit: <T>(value: T) => value },
		plugins: [],
		pluginEvents: {},
		requestId: "req_attempt_dual_write",
		logger: {
			info: () => {},
			warn: () => {},
			error: () => {},
			logWarning: () => {},
		},
	});

	const pushPlans: StkPushPlan[] = [];
	const queryResults = new Map<string, string>();
	const daraja = testDarajaAdapterFor({
		stkPush: async () => {
			const plan = pushPlans.shift();
			if (!plan) throw new Error("no STK push was expected");
			if (plan.kind === "accept") {
				await plan.beforeAnswer?.();
				return acceptedPush(plan.checkoutRequestId);
			}
			if (plan.kind === "hang_up") {
				await plan.beforeAnswer?.();
				throw new Error("socket hang up");
			}
			if (plan.kind === "refuse") {
				await plan.beforeAnswer?.();
				throw new ApiError(
					"Bad Request - Invalid PhoneNumber",
					"DARAJA_ERROR",
					400,
				);
			}
			return plan.late.promise;
		},
		stkQuery: async ({
			checkout_request_id,
		}: {
			checkout_request_id: string;
		}) => {
			const resultCode = queryResults.get(checkout_request_id) ?? "0";
			return {
				ResponseCode: "0",
				ResponseDescription:
					"The service request has been accepted successsfully",
				MerchantRequestID: `mr_${checkout_request_id}`,
				CheckoutRequestID: checkout_request_id,
				ResultCode: resultCode,
				ResultDesc:
					resultCode === "0"
						? "The service request is processed successfully."
						: "Request cancelled by user",
			};
		},
	});
	const breakers = createDarajaBreakers();
	vi.spyOn(
		breakers.providers.calls(DARAJA_PROVIDER_ID),
		"callThroughBreaker",
	).mockImplementation(async (_network, _method, run) => {
		const timesOut = pushPlans[0]?.kind === "time_out";
		const call = run(NO_CANCEL.signal);
		if (!timesOut) return call;
		call.catch(() => {});
		throw new Error("socket hang up");
	});
	const verifier = { queues, breakers, darajaAdapterFor: daraja };

	// STRUCTURAL: type-erased direct-call wrapper for payment-intent and invoice route builders.
	const callRoute = (endpoint: unknown, input: DirectEndpointInput) =>
		// SAFETY: every payment-intent route builder returns a better-call endpoint callable with its input.
		(endpoint as DirectEndpoint)({ context, ...input });

	const jobsOf = async <T>(type: string) => {
		const jobs = (
			await queues.payment.getJobs(["waiting", "delayed", "prioritized"])
		)
			.filter((job) => job?.data.type === type)
			.sort((a, b) => a!.timestamp - b!.timestamp);
		// SAFETY: the filter keeps only jobs whose data.type names T's job kind.
		return jobs as Job<{
			type: string;
			data: T;
		}>[];
	};

	const runInitiations = async () => {
		for (const job of await jobsOf<AttemptSendJobData>("attempt_send")) {
			await job.remove();
			const attempt = await db.internal.findPaymentAttempt(
				job.data.data.attempt_id,
			);
			if (!attempt) continue;
			const intent = await db.internal.findPaymentIntentById(
				attempt.payment_intent_id,
			);
			if (!intent) continue;
			await handlePaymentInitiation(
				{
					payment_intent_id: intent.id,
					provider: attempt.provider,
					provider_account_id: attempt.account,
					amount: attempt.amount,
					currency: intent.currency,
					initiation_attempt: attempt.id,
					explicit_confirmation: job.data.data.explicit_confirmation,
				},
				context,
				db.internal,
				queues,
				breakers,
				daraja,
			);
		}
	};

	const drainCallbacks = async () => {
		for (const job of await jobsOf<PaymentCallbackJobData>("callback")) {
			await job.remove();
			await handlePaymentCallbackDurable(
				job.data.data,
				context,
				db.internal,
				db.adapter,
				DEFAULT_VERSION,
				verifier,
			);
		}
	};

	const runStatusChecks = async () => {
		for (const job of await jobsOf<PaymentStatusCheckJobData>("status_check")) {
			await job.remove();
			await handlePaymentStatusCheck(
				job.data.data,
				context,
				db.internal,
				queues,
				breakers,
				daraja,
			);
		}
	};

	let seq = 0;
	const createCustomer = async (phone?: string) => {
		seq += 1;
		const input: Parameters<typeof db.internal.createCustomer>[0] = {
			email: `dual-write-${Date.now()}-${seq}@example.com`,
			first_name: "Amina",
		};
		if (phone !== undefined) {
			input.phone_number = phone;
		}
		return db.internal.createCustomer(input);
	};

	const openInvoice = async (phone: string) => {
		const customer = await createCustomer(phone);
		const method = await db.internal.createPaymentMethod({
			customer_id: customer.id,
			payer: { type: "phone", value: phone },
			provider: "DARAJA",
		});
		const draft = await db.internal.createInvoice({
			currency: Currency.KES,
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
		});
		await db.internal.createInvoiceItem({
			invoice_id: draft.id,
			description: "Consulting",
			quantity: 1,
			unit_amount: AMOUNT,
			currency: Currency.KES,
		});
		await callRoute(finalizeInvoice(rateLimiters), {
			method: "POST",
			params: { id: draft.id },
			body: {},
			headers: { "idempotency-key": randomUUID() },
		});
		return { invoiceId: draft.id, methodId: method.id };
	};

	const payOpenInvoice = (invoiceId: string, methodId: string) =>
		callRoute(payInvoice(rateLimiters), {
			method: "POST",
			params: { id: invoiceId },
			body: { payment_method_id: methodId },
			headers: { "idempotency-key": randomUUID() },
		});

	const createIntent = async (phone: string) => {
		const customer = await createCustomer();
		const intent = await db.internal.createPaymentIntent({
			amount: AMOUNT,
			currency: Currency.KES,
			phone_number: phone,
			customer_id: customer.id,
			provider: "DARAJA",
		});
		return intent.id;
	};

	const confirm = (id: string) =>
		callRoute(confirmPaymentIntent(rateLimiters), {
			method: "POST",
			params: { id },
			query: {},
			body: {},
			headers: { "idempotency-key": randomUUID() },
		});

	const cancel = (id: string) =>
		callRoute(cancelPaymentIntent(rateLimiters), {
			method: "POST",
			params: { id },
			body: {},
			headers: { "idempotency-key": randomUUID() },
		});

	const retrieve = (id: string) =>
		callRoute(retrievePaymentIntent(rateLimiters), {
			method: "GET",
			params: { id },
		});

	const patch = (
		id: string,
		body: {
			phone_number?: string;
			description?: string;
			metadata?: Record<string, string>;
		},
	) =>
		callRoute(updatePaymentIntent(rateLimiters), {
			method: "POST",
			params: { id },
			body,
		});

	const deliverStkCallback = async (
		body: ReturnType<typeof stkCallbackBody>,
	) => {
		await processStkCallback(
			// SAFETY: processStkCallback reads only these context fields for an STK callback.
			{
				internalAdapter: db.internal,
				internalQueues: queues,
				options: { version: DEFAULT_VERSION },
				logger: context.logger,
			} as never,
			body,
		);
		await drainCallbacks();
	};

	const sweepUnconfirmed = async (id: string) => {
		await db.update(
			"payment_intents",
			{ updated_at: new Date(Date.now() - 10 * 60_000) },
			{ id: stripPrefix(id) },
		);
		await resolveUnconfirmedPaymentInitiations(context, db.internal, queues, {
			before: new Date(Date.now() - 5 * 60_000),
			limit: 100,
		});
		await drainCallbacks();
	};

	const intentOf = async (id: string) =>
		(await db.internal.findPaymentIntentById(id))!;

	const attemptsOf = (id: string) =>
		db.internal.listPaymentAttemptsForIntent(id);

	const intentRow = async (id: string) =>
		(await db.select("payment_intents", { id: stripPrefix(id) }))[0]!;

	const reset = async () => {
		pushPlans.length = 0;
		queryResults.clear();
		await Promise.all(
			Object.values(queues).map((queue) => queue.obliterate({ force: true })),
		);
	};

	const teardown = async () => {
		vi.unstubAllEnvs();
		await Promise.allSettled(
			Object.values(queues ?? {}).map((queue) => queue.close()),
		);
		await redis?.teardown();
		await db?.teardown();
	};

	return {
		db,
		queues,
		context,
		pushPlans,
		queryResults,
		runInitiations,
		drainCallbacks,
		runStatusChecks,
		createCustomer,
		createIntent,
		openInvoice,
		payOpenInvoice,
		confirm,
		cancel,
		retrieve,
		patch,
		deliverStkCallback,
		sweepUnconfirmed,
		intentOf,
		attemptsOf,
		intentRow,
		reset,
		teardown,
	};
};

export type StkHarness = Awaited<ReturnType<typeof startStkHarness>>;
