import { PaymentIntentStatus, RefundStatus } from "@senly/shared";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	test,
	vi,
	setDefaultTimeout,
} from "vitest";
import * as z from "zod";

import type {
	PaymentIntentResponse,
	RefundResponse,
} from "@/core/db/adapters/internal/adapter-types";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	PaymentInitiationJobData,
	RefundInitiationJobData,
} from "@/core/types/queues.interface";
import { partialFake } from "@/test-support/partial-fake";
import type { Fake } from "@/test-support/partial-fake";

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
	const worker = await import("@/core/queue/workers/worker");
	const events = await import("@/core/runtime/events");
	const provider = await import("@/core/payments/providers/daraja-provider");
	const registry = await import("@/core/payments/registry");
	const claim = await import("@/test-support/initiation-claim");
	return {
		token,
		client,
		http,
		circuit,
		worker,
		events,
		provider,
		registry,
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
		const { token, client, http, circuit, worker, events, claim } =
			await loadWorker();
		const oauthRequests: string[] = [];
		vi.stubGlobal("fetch", stalledOAuthFetch(oauthRequests));
		http.initFetch({
			baseURL: "https://sandbox.safaricom.test",
			getToken: token.getToken,
			invalidateToken: token.invalidateToken,
		});
		const breakers = circuit.createProviderCircuitBreakers();
		const darajaClient = client.createDarajaClient({
			baseURL: "https://acme.test/api/billing",
		});
		const updates: Array<z.infer<typeof recordedUpdate>> = [];
		const intent = {
			id: "pi_1",
			status: PaymentIntentStatus.PROCESSING,
			phone_number: "254712345678",
			provider_metadata: {},
			provider_transaction_id: null,
		} satisfies Fake<PaymentIntentResponse>;
		const adapter = claim.withInitiationClaim({
			updates,
			findPaymentIntentById: async () => structuredClone(intent),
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
		} satisfies PaymentInitiationJobData;
		const outcome = worker
			.handlePaymentInitiation(
				job,
				partialFake<PaymentContext>({
					runtimeEvents: events.createRuntimeEvents(),
					options: {},
					logger: console,
				}),
				partialFake<InternalAdapter>(adapter),
				partialFake<InternalQueues>({}),
				breakers,
				() => darajaClient,
			)
			.then(
				() => null,
				(cause: unknown) => cause,
			);
		await vi.advanceTimersByTimeAsync(60_000);
		const cause = await outcome;
		breakers.darajaFn.shutdown();
		breakers.webhook.shutdown();

		expect(oauthRequests.length).toBeGreaterThan(0);
		expect(cause).toMatchObject({ errorCode: "[TOKEN_FETCH_FAILURE]" });
		for (const update of updates) {
			expect(update.provider_metadata?.initiation_outcome).not.toBe("unknown");
			expect(update.last_error?.code).not.toBe("provider_outcome_unknown");
		}
	});

	test("a refund reversal is released as a definitive failure, not recorded as reversal_outcome_unknown", async () => {
		const { token, client, http, circuit, worker, provider, registry } =
			await loadWorker();
		vi.stubGlobal("fetch", stalledOAuthFetch([]));
		http.initFetch({
			baseURL: "https://sandbox.safaricom.test",
			getToken: token.getToken,
			invalidateToken: token.invalidateToken,
		});
		const breakers = circuit.createProviderCircuitBreakers();
		const darajaClient = client.createDarajaClient({
			baseURL: "https://acme.test/api/billing",
			initiator: { name: "testapi", credential: "pre-computed-credential" },
		});
		const paymentRegistry = new registry.ProviderRegistry().register(
			provider.createDarajaProvider(darajaClient),
		);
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
				provider_transaction_id: "ws_CO_1",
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
		});
		const job = {
			refund_id: "ref_1",
			provider: "DARAJA",
			provider_account_id: "600000",
		} satisfies RefundInitiationJobData;

		const outcome = worker
			.handleRefundInitiation(
				job,
				partialFake<PaymentContext>({ paymentRegistry }),
				adapter,
				db,
				"2026-08-27",
				breakers,
				() => darajaClient,
			)
			.then(
				() => null,
				(cause: unknown) => cause,
			);
		await vi.advanceTimersByTimeAsync(60_000);
		const cause = await outcome;
		breakers.darajaFn.shutdown();
		breakers.webhook.shutdown();

		expect(cause).toMatchObject({ errorCode: "[TOKEN_FETCH_FAILURE]" });
		for (const update of refundUpdates) {
			expect(update.provider_metadata?.initiation_outcome).not.toBe("unknown");
			expect(update.last_error?.code).not.toBe("reversal_outcome_unknown");
		}
		expect(refundUpdates.length).toBeGreaterThan(0);
	});
});
