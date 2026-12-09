import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	PaymentInitiationJobData,
} from "@/core/types/queues.interface";
import { shutdownBreakers } from "@/test-support/daraja";
import type { IntentPatch } from "@/test-support/initiation-claim";
import { partialFake } from "@/test-support/partial-fake";

type StoredIntent = Omit<IntentPatch, "provider_transaction_id"> & {
	id: string;
	status: string;
	amount: number;
	currency: string;
	phone_number: string;
	provider_transaction_id: string | null;
};

const COOLDOWN_MS = 30_000;

const invalidAuthentication = {
	requestId: "13414-24560566-1",
	errorCode: "400.008.01",
	errorMessage: "Invalid Authentication passed",
};

const stkAck = {
	MerchantRequestID: "29115-34620561-1",
	CheckoutRequestID: "ws_CO_191220191020363925",
	ResponseCode: "0",
	ResponseDescription: "Success. Request accepted for processing",
	CustomerMessage: "Success. Request accepted for processing",
};

const load = async () => {
	vi.resetModules();
	const token = await import("@/core/providers/daraja/constant");
	const client = await import("@/core/providers/daraja/client");
	const http = await import("@/core/utils/fetch");
	const daraja = await import("@/test-support/daraja");
	const worker = await import("@/core/queue/workers/payments");
	const events = await import("@/core/runtime/events");
	const claim = await import("@/test-support/initiation-claim");
	const registry = await import("@/test-support/payment-registry");
	return { token, client, http, daraja, worker, events, claim, registry };
};

let oauthRequests = 0;
let stkRequests = 0;
let oauthRefused = true;

beforeEach(() => {
	oauthRequests = 0;
	stkRequests = 0;
	oauthRefused = true;
	vi.useFakeTimers();
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
	vi.stubEnv("DARAJA_CONSUMER_KEY", "cooldown-consumer-key");
	vi.stubEnv("DARAJA_CONSUMER_SECRET", "cooldown-secret");
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request) => {
			if (String(input).includes("/oauth/v1/generate")) {
				oauthRequests += 1;
				return oauthRefused
					? Response.json(invalidAuthentication, { status: 400 })
					: Response.json({ access_token: "fresh", expires_in: "3599" });
			}
			stkRequests += 1;
			return Response.json(stkAck);
		}),
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("STK jobs queued behind a refused OAuth token request", () => {
	const setup = async () => {
		const { token, client, http, daraja, worker, events, claim, registry } =
			await load();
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
		const intents = new Map<string, StoredIntent>();
		const adapter = claim.withInitiationClaim({
			findPaymentIntentById: async (id: string) =>
				structuredClone(intents.get(id) ?? null),
			updatePaymentIntent: async (id: string, data: IntentPatch) => {
				Object.assign(intents.get(id)!, data);
				return structuredClone(intents.get(id));
			},
			findPaymentIntentByProviderTransactionId: async () => null,
		});
		const initiate = async (id: string) => {
			intents.set(id, {
				id,
				status: "PROCESSING",
				amount: 100,
				currency: "KES",
				phone_number: "254712345678",
				last_error: null,
				provider_metadata: {},
				provider_transaction_id: null,
			});
			const round = await adapter.openStkRound(id);
			const run = worker
				.handlePaymentInitiation(
					partialFake<PaymentInitiationJobData>({
						payment_intent_id: id,
						amount: 100,
						currency: "KES",
						provider: "DARAJA",
						provider_account_id: "600000",
						initiation_attempt: round,
					}),
					partialFake<PaymentContext>({
						runtimeEvents: events.createRuntimeEvents(),
						options: {},
						logger: {
							info: () => {},
							warn: () => {},
							error: () => {},
						},
						adapter: claim.fakeTransactionAdapter,
						paymentRegistry: registry.createTestPaymentRegistry(),
					}),
					claim.asInternalAdapter(adapter),
					partialFake<InternalQueues>({
						payment: {
							add: async () => ({ id: "job" }),
							getJob: async () => undefined,
						},
					}),
					breakers,
					() => darajaAdapter,
				)
				.then(
					() => null,
					(cause: unknown) => cause,
				);
			await vi.advanceTimersByTimeAsync(0);
			return run;
		};
		return { adapter, breakers, initiate, intents };
	};

	test("one OAuth request serves 4 queued jobs during the cooldown, and each job fails as a definitive token failure", async () => {
		const { adapter, breakers, initiate } = await setup();

		const causes = [];
		for (const id of ["pi_1", "pi_2", "pi_3", "pi_4"]) {
			causes.push(await initiate(id));
		}
		shutdownBreakers(breakers);

		expect(oauthRequests).toBe(1);
		expect(stkRequests).toBe(0);
		expect(causes).toEqual(
			Array.from({ length: 4 }, () =>
				expect.objectContaining({ errorCode: "[TOKEN_FETCH_FAILURE]" }),
			),
		);
		expect(
			adapter.paymentAttempts.map((attempt) => [
				attempt.status,
				attempt.sent_at,
			]),
		).toEqual(Array.from({ length: 4 }, () => ["STARTED", null]));
	});

	test("a job retried after the 30-second cooldown requests a new token once and sends its prompt", async () => {
		const { adapter, breakers, initiate } = await setup();
		await initiate("pi_1");
		await initiate("pi_2");
		expect(oauthRequests).toBe(1);
		oauthRefused = false;

		await vi.advanceTimersByTimeAsync(COOLDOWN_MS);
		const retried = await initiate("pi_3");
		const second = await initiate("pi_4");
		shutdownBreakers(breakers);

		expect({ retried, second }).toEqual({ retried: null, second: null });
		expect(oauthRequests).toBe(2);
		expect(stkRequests).toBe(2);
		expect(
			(await adapter.findLatestPaymentAttempts(["pi_3"])).get("pi_3")
				?.provider_reference,
		).toBe("ws_CO_191220191020363925");
	});
});
