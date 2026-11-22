import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as z from "zod";

import { shutdownBreakers } from "@/test-support/daraja";

const recordedUpdate = z.looseObject({
	provider_metadata: z
		.looseObject({ initiation_outcome: z.string().optional() })
		.optional(),
});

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
	const worker = await import("@/core/queue/workers/worker");
	const events = await import("@/core/runtime/events");
	const claim = await import("@/test-support/initiation-claim");
	return { token, client, http, daraja, worker, events, claim };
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
		const { token, client, http, daraja, worker, events, claim } = await load();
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
		const updates = new Map<string, Array<z.infer<typeof recordedUpdate>>>();
		const intents = new Map<string, Record<string, unknown>>();
		const adapter = claim.withInitiationClaim({
			findPaymentIntentById: async (id: string) =>
				structuredClone(intents.get(id) ?? null),
			updatePaymentIntent: async (
				id: string,
				data: Record<string, unknown>,
			) => {
				updates.get(id)?.push(recordedUpdate.parse(data));
				Object.assign(intents.get(id)!, data);
			},
			findPaymentIntentByProviderTransactionId: async () => null,
		});
		const initiate = async (id: string) => {
			intents.set(id, {
				id,
				status: "PROCESSING",
				phone_number: "254712345678",
				provider_metadata: {},
				provider_transaction_id: null,
			});
			updates.set(id, []);
			const run = worker
				.handlePaymentInitiation(
					{
						payment_intent_id: id,
						phone_number: "254712345678",
						amount: 100,
						provider: "DARAJA",
						provider_account_id: "600000",
					} as never,
					{
						runtimeEvents: events.createRuntimeEvents(),
						options: {},
						logger: console,
					} as never,
					adapter as never,
					{
						payment: {
							add: async () => ({ id: "job" }),
							getJob: async () => null,
						},
					} as never,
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
		return { breakers, initiate, intents, updates };
	};

	test("one OAuth request serves 4 queued jobs during the cooldown, and each job fails as a definitive token failure", async () => {
		const { breakers, initiate, updates } = await setup();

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
		for (const list of updates.values()) {
			for (const update of list) {
				expect(update.provider_metadata?.initiation_outcome).not.toBe(
					"unknown",
				);
			}
		}
	});

	test("a job retried after the 30-second cooldown requests a new token once and sends its prompt", async () => {
		const { breakers, initiate, intents } = await setup();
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
		expect(intents.get("pi_3")?.provider_transaction_id).toBe(
			"ws_CO_191220191020363925",
		);
	});
});
