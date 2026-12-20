import { setDefaultTimeout } from "bun:test";

import { Currency, PaymentIntentStatus, RefundStatus } from "@senly/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as z from "zod";

import type {
	PaymentIntentResponse,
	RefundResponse,
} from "@/core/db/adapters/internal/adapter-types";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentContext,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	PaymentInitiationJobData,
	RefundInitiationJobData,
} from "@/core/types/queues.interface";
import { shutdownBreakers } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";
import type { Fake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const recordedUpdate = z.looseObject({
	provider_metadata: z
		.looseObject({ initiation_outcome: z.string().optional() })
		.optional(),
	last_error: z.looseObject({ code: z.string().optional() }).nullish(),
});

const stalledOAuthFetch = (requests: string[]) =>
	vi.fn((input: string | URL | Request, init?: RequestInit) => {
		requests.push(String(input));
		const hung = Promise.withResolvers<Response>();
		init?.signal?.addEventListener("abort", () => {
			hung.reject(init.signal?.reason);
		});
		return hung.promise;
	});

const loadWorker = async () => {
	vi.resetModules();
	const token = await import("@/core/providers/daraja/constant");
	const client = await import("@/core/providers/daraja/client");
	const http = await import("@/core/utils/fetch");
	const circuit = await import("@/core/circuit-breaker");
	const daraja = await import("@/test-support/daraja");
	const worker = await import("@/core/queue/workers/payments");
	const refunds = await import("@/core/queue/workers/refunds");
	const events = await import("@/core/runtime/events");
	const claim = await import("@/test-support/initiation-claim");
	return {
		token,
		client,
		http,
		circuit,
		daraja,
		worker,
		refunds,
		events,
		claim,
	};
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
		const controller = new AbortController();
		setTimeout(
			() => controller.abort(new DOMException("timed out", "TimeoutError")),
			ms,
		);
		return controller.signal;
	});
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
	vi.stubEnv("DARAJA_CONSUMER_KEY", "stall-consumer-key");
	vi.stubEnv("DARAJA_CONSUMER_SECRET", "stall-secret");
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("a token stall under the real Daraja breaker", () => {
	setDefaultTimeout(30_000);
	test("a payment initiation is released as a definitive failure, not recorded as an unknown outcome", async () => {
		const { token, client, http, daraja, worker, events, claim } =
			await loadWorker();
		const oauthRequests: string[] = [];
		vi.stubGlobal("fetch", stalledOAuthFetch(oauthRequests));
		http.initFetch({
			baseURL: "https://sandbox.safaricom.test",
			getToken: token.getToken,
			invalidateToken: token.invalidateToken,
		});
		const darajaAdapter = daraja.createTestDarajaAdapter(
			client.createDarajaClient({
				baseURL: "https://acme.test/api/billing",
			}),
		);
		const breakers = daraja.createDarajaBreakers(darajaAdapter);
		const updates: Array<z.infer<typeof recordedUpdate>> = [];
		const intent = {
			id: "pi_1",
			status: PaymentIntentStatus.PROCESSING,
			amount: 100,
			currency: Currency.KES,
			latest_attempt: null,
			next_action: null,
		} satisfies Fake<PaymentIntentResponse>;
		const adapter = claim.withInitiationClaim({
			updates,
			findPaymentIntentById: async () => structuredClone(intent),
			findPaymentIntentPayer: async () => ({
				phone_number: "254712345678",
				provider: "DARAJA",
			}),
			updatePaymentIntent: async (_id, data) => {
				updates.push(recordedUpdate.parse(data));
				Object.assign(intent, data);
				return structuredClone(intent);
			},
		});

		const job = {
			payment_intent_id: "pi_1",
			amount: 100,
			currency: "KES",
			provider: "DARAJA",
			provider_account_id: "600000",
			initiation_attempt: await adapter.openStkRound("pi_1"),
		} satisfies PaymentInitiationJobData;
		const outcome = worker
			.handlePaymentInitiation(
				job,
				partialFake<PaymentContext>({
					runtimeEvents: events.createRuntimeEvents(),
					options: {},
					logger: console,
					adapter: claim.fakeTransactionAdapter,
					paymentRegistry: createTestPaymentRegistry(),
				}),
				partialFake<InternalAdapter>(adapter),
				partialFake<InternalQueues>({}),
				breakers,
				() => darajaAdapter,
			)
			.then(
				() => null,
				(cause: unknown) => cause,
			);
		await vi.advanceTimersByTimeAsync(60_000);
		const cause = await outcome;
		shutdownBreakers(breakers);

		expect(oauthRequests.length).toBeGreaterThan(0);
		expect(cause).toMatchObject({ errorCode: "[TOKEN_FETCH_FAILURE]" });
		expect(
			adapter.paymentAttempts.map((attempt) => [
				attempt.status,
				attempt.sent_at,
			]),
		).toEqual([["STARTED", null]]);
		for (const update of updates) {
			expect(update.last_error?.code).not.toBe("provider_outcome_unknown");
		}
	});

	test("a refund reversal is released as a definitive failure, not recorded as reversal_outcome_unknown", async () => {
		const { token, client, http, circuit, daraja, refunds } =
			await loadWorker();
		vi.stubGlobal("fetch", stalledOAuthFetch([]));
		http.initFetch({
			baseURL: "https://sandbox.safaricom.test",
			getToken: token.getToken,
			invalidateToken: token.invalidateToken,
		});
		const darajaAdapter = daraja.createTestDarajaAdapter(
			client.createDarajaClient({
				baseURL: "https://acme.test/api/billing",
				settings: () => ({
					...daraja.TEST_DARAJA_SETTINGS,
					refund: {
						initiator: {
							name: "testapi",
							securityCredential: "pre-computed-credential",
							password: undefined,
						},
					},
				}),
			}),
		);
		const paymentRegistry = daraja.createDarajaRegistry(darajaAdapter);
		const breakers = circuit.createProviderCircuitBreakers(paymentRegistry);
		const refundUpdates: Array<z.infer<typeof recordedUpdate>> = [];
		const refund = {
			id: "ref_1",
			status: RefundStatus.PROCESSING,
			provider: "DARAJA",
			payment_intent_id: "pi_1",
			amount: 100,
			description: null,
			provider_metadata: {},
		} satisfies Fake<RefundResponse>;
		const adapter = partialFake<InternalAdapter>({
			findRefundById: async () => structuredClone(refund),
			lockRefund: async () => structuredClone(refund),
			findPaymentIntentById: async () => ({
				id: "pi_1",
				amount: 100,
			}),
			findLatestPaymentAttempts: async () =>
				new Map<string, PaymentAttemptRecord>([
					[
						"pi_1",
						partialFake<PaymentAttemptRecord>({
							id: "pat_1",
							payment_intent_id: "pi_1",
							provider: "DARAJA",
							network: "mpesa",
							flow: "PUSH_PROMPT",
							status: "SUCCEEDED",
							provider_reference: "ws_CO_1",
							payer_type: "phone",
							payer_identifier: "254712345678",
							raw: { provider_receipt_number: "MPESA12345" },
						}),
					],
				]),
			findPaymentIntentPayer: async () => ({
				phone_number: "254712345678",
				provider: "DARAJA",
			}),
			findRefundsByPaymentIntent: async () => [],
			sumReversedShillingsByPaymentIntent: async () => 0,
			updateRefund: async (_id, data) => {
				refundUpdates.push(recordedUpdate.parse(data));
				Object.assign(refund, data);
				return structuredClone(refund);
			},
			updateRefundStatusIfCurrent: async () => null,
		});
		const db = partialFake<DBAdapter>({
			transaction: async (fn) => fn(partialFake<DBAdapter>({})),
			findMany: async () => [],
		});
		const job = {
			refund_id: "ref_1",
			provider: "DARAJA",
			provider_account_id: "600000",
		} satisfies RefundInitiationJobData;

		const outcome = refunds
			.handleRefundInitiation(
				job,
				partialFake<PaymentContext>({ paymentRegistry }),
				adapter,
				db,
				"2026-11-26",
				breakers,
				() => darajaAdapter,
			)
			.then(
				() => null,
				(cause: unknown) => cause,
			);
		await vi.advanceTimersByTimeAsync(60_000);
		const cause = await outcome;
		shutdownBreakers(breakers);

		expect(cause).toMatchObject({ errorCode: "[TOKEN_FETCH_FAILURE]" });
		for (const update of refundUpdates) {
			expect(update.provider_metadata?.initiation_outcome).not.toBe("unknown");
			expect(update.last_error?.code).not.toBe("reversal_outcome_unknown");
		}
		expect(refundUpdates.length).toBeGreaterThan(0);
	});
});
