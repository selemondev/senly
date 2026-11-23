import { ApiError } from "@senly/errors";
import { UnrecoverableError } from "bullmq";
import { describe, expect, test } from "vitest";

import { PaymentProgress } from "@/core/payments/progress-events";
import { processStkCallback } from "@/core/providers/daraja/process";
import type {
	DarajaClient,
	STKPushResponse,
	STKQueryRequest,
} from "@/core/providers/daraja/types";
import {
	handlePaymentInitiation,
	handlePaymentStatusCheck,
} from "@/core/queue/workers/worker";
import { createRuntimeEvents } from "@/core/runtime/events";
import type { InternalAdapter } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { PaymentInitiationJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createPassThroughBreakers,
	fakeDarajaBreaker,
	NO_CANCEL,
	testDarajaAdapterFor,
} from "@/test-support/daraja";
import {
	asInternalAdapter,
	fakeTransactionAdapter,
	withInitiationClaim,
} from "@/test-support/initiation-claim";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const workerContext = {
	runtimeEvents: createRuntimeEvents(),
	options: {},
	logger: { debug() {}, info() {}, warn() {}, error() {} },
	adapter: fakeTransactionAdapter,
	paymentRegistry: createTestPaymentRegistry(),
} as never;

const jobData: PaymentInitiationJobData = {
	payment_intent_id: "pi_1",
	amount: 10_000,
	currency: "KES",
	provider: "DARAJA",
	provider_account_id: "default",
};

const passThroughBreaker = createPassThroughBreakers();

const ack = (n: number) => ({
	MerchantRequestID: `mr_${n}`,
	CheckoutRequestID: `ws_CO_${n}`,
	ResponseCode: "0",
	ResponseDescription: "Success. Request accepted for processing",
	CustomerMessage: "Success. Request accepted for processing",
});

const stkSuccessCallback = (n: number) => ({
	Body: {
		stkCallback: {
			MerchantRequestID: `mr_${n}`,
			CheckoutRequestID: `ws_CO_${n}`,
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			CallbackMetadata: {
				Item: [
					{ Name: "Amount", Value: 100 },
					{ Name: "MpesaReceiptNumber", Value: "TJK1234ABC" },
					{ Name: "TransactionDate", Value: 20261105120000 },
					{ Name: "PhoneNumber", Value: 254712345678 },
				],
			},
		},
	},
});

const storedIntent = (
	seed: {
		provider_transaction_id?: string | null;
		provider_metadata?: Record<string, unknown>;
	} = {},
	failUpdate: (data: Record<string, unknown>) => boolean = () => false,
) => {
	const intent = {
		id: "pi_1",
		status: "PROCESSING",
		amount: 10_000,
		currency: "KES",
		phone_number: "+254712345678",
		test_clock_id: null,
		provider_transaction_id: null as string | null,
		provider_metadata: {} as Record<string, unknown>,
		last_error: null as { code?: string } | null,
		...seed,
	};
	const store = withInitiationClaim({
		findPaymentIntentById: async () => structuredClone(intent),
		updatePaymentIntent: async (_id: string, data: Record<string, unknown>) => {
			if (failUpdate(data)) throw new Error("Connection terminated");
			Object.assign(intent, data);
			return structuredClone(intent);
		},
		findPaymentIntentByProviderTransactionId: async (id: string) =>
			intent.provider_transaction_id === id ? structuredClone(intent) : null,
	});
	const sentRound = async () => {
		const round = await store.openStkRound("pi_1");
		await store.claimPaymentInitiationAttempt("pi_1", round);
		return round;
	};
	const promptRound = async (reference: string) => {
		const round = await store.openStkRound("pi_1");
		await store.updatePaymentAttemptStatusIfCurrent(round, ["STARTED"], {
			status: "PENDING",
			provider_reference: reference,
			sent_at: new Date("2026-11-05T12:00:00.000Z"),
		});
		return round;
	};
	const attemptStates = () =>
		store.paymentAttempts.map((attempt) => [
			attempt.status,
			attempt.sent_at !== null,
			attempt.provider_reference,
		]);
	return {
		intent,
		store,
		adapter: asInternalAdapter(store),
		sentRound,
		promptRound,
		attemptStates,
	};
};

const recordingQueues = () => {
	const added: Array<{ type: string; data: Record<string, unknown> }> = [];
	return {
		added,
		queues: {
			payment: {
				add: async (
					_name: string,
					job: { type: string; data: Record<string, unknown> },
				) => {
					added.push(job);
					return {};
				},
			},
		},
	};
};

const countingClient = () => {
	const pushes: unknown[] = [];
	return {
		pushes,
		client: {
			stkPush: async (input: unknown) => {
				pushes.push(input);
				return ack(pushes.length);
			},
			stkQuery: async () => ({
				ResponseCode: "0",
				ResponseDescription: "accepted",
				MerchantRequestID: "mr_1",
				CheckoutRequestID: "ws_CO_1",
				ResultCode: "4999",
				ResultDesc: "The transaction is still under processing",
			}),
		},
	};
};

describe("payment initiation job re-run", () => {
	test("a re-run after the prompt was stored schedules a status check instead of a second prompt", async () => {
		const { intent, adapter, promptRound } = storedIntent({
			provider_transaction_id: "ws_CO_1",
			provider_metadata: {
				merchant_request_id: "mr_1",
				checkout_request_id: "ws_CO_1",
			},
		});
		const round = await promptRound("ws_CO_1");
		const { added, queues } = recordingQueues();
		const { pushes, client } = countingClient();

		await handlePaymentInitiation(
			{ ...jobData, initiation_attempt: round },
			workerContext,
			adapter,
			queues as never,
			passThroughBreaker as never,
			testDarajaAdapterFor(client),
		);

		expect({
			pushes: pushes.length,
			stored: intent.provider_transaction_id,
			queued: added.map((job) => [job.type, job.data.provider_transaction_id]),
		}).toEqual({
			pushes: 0,
			stored: "ws_CO_1",
			queued: [["status_check", "ws_CO_1"]],
		});
	});

	test("a re-run after a push whose reference was never stored sends no second prompt", async () => {
		const { adapter, sentRound, attemptStates } = storedIntent();
		const round = await sentRound();
		const { queues } = recordingQueues();
		const { pushes, client } = countingClient();

		await handlePaymentInitiation(
			{ ...jobData, initiation_attempt: round },
			workerContext,
			adapter,
			queues as never,
			passThroughBreaker as never,
			testDarajaAdapterFor(client),
		);

		expect(pushes).toHaveLength(0);
		expect(attemptStates()).toEqual([["OUTCOME_UNKNOWN", true, null]]);
	});

	test("a database error while storing the prompt keeps its CheckoutRequestID for the status check", async () => {
		let failNextPromptWrite = true;
		const { intent, store, adapter } = storedIntent({}, (data) => {
			if (!failNextPromptWrite || !data.provider_transaction_id) return false;
			failNextPromptWrite = false;
			return true;
		});
		const round = await store.openStkRound("pi_1");
		const { added, queues } = recordingQueues();
		const { pushes, client } = countingClient();

		await handlePaymentInitiation(
			{ ...jobData, initiation_attempt: round },
			workerContext,
			adapter,
			queues as never,
			passThroughBreaker as never,
			testDarajaAdapterFor(client),
		);
		expect(intent.provider_transaction_id).toBeNull();
		const [statusCheck] = added;
		expect(statusCheck).toMatchObject({
			type: "status_check",
			data: { provider_transaction_id: "ws_CO_1", merchant_request_id: "mr_1" },
		});

		await handlePaymentStatusCheck(
			statusCheck!.data as never,
			workerContext,
			adapter,
			queues as never,
			passThroughBreaker as never,
			testDarajaAdapterFor(client),
		);
		const callback = await processStkCallback(
			{
				internalAdapter: adapter,
				internalQueues: { payment: { add: async () => ({}) } } as never,
				options: { version: DEFAULT_VERSION } as SenlyOptions,
			},
			stkSuccessCallback(1),
		);

		expect({
			pushes: pushes.length,
			stored: intent.provider_transaction_id,
			matched: callback.matched,
		}).toEqual({ pushes: 1, stored: "ws_CO_1", matched: true });
	});
});

describe("payment initiation after a definitive STK rejection", () => {
	test("a definitive STK rejection fails without retry and records no unknown outcome", async () => {
		const { intent, store, adapter, attemptStates } = storedIntent();
		const round = await store.openStkRound("pi_1");
		const { queues } = recordingQueues();
		const pushes: unknown[] = [];
		const client = {
			stkPush: async (input: unknown) => {
				pushes.push(input);
				throw Object.assign(
					new ApiError("Invalid PhoneNumber", "invalid_phone_number", 400),
					{ context: { provider_code: "400.002.02" } },
				);
			},
		};
		const run = () =>
			handlePaymentInitiation(
				{ ...jobData, initiation_attempt: round },
				workerContext,
				adapter,
				queues as never,
				passThroughBreaker as never,
				testDarajaAdapterFor(client),
			);

		await expect(run()).rejects.toBeInstanceOf(UnrecoverableError);
		await expect(run()).rejects.toBeInstanceOf(UnrecoverableError);

		expect({
			pushes: pushes.length,
			attempts: attemptStates(),
			error: intent.last_error?.code,
		}).toEqual({
			pushes: 2,
			attempts: [["STARTED", false, null]],
			error: expect.not.stringMatching("provider_outcome_unknown"),
		});
	});
});

describe("status check left over from an earlier confirm attempt", () => {
	const reconfirmed = async () => {
		const seeded = storedIntent({
			provider_transaction_id: "ws_CO_A",
			provider_metadata: {
				merchant_request_id: "mr_A",
				checkout_request_id: "ws_CO_A",
			},
		});
		const earlier = await seeded.promptRound("ws_CO_A");
		const current = await seeded.sentRound();
		return { ...seeded, earlier, current };
	};

	test("queries nothing and enqueues no result for the new attempt", async () => {
		const { adapter, earlier } = await reconfirmed();
		const { added, queues } = recordingQueues();
		const queried: unknown[] = [];
		const client = {
			stkQuery: async (input: { checkout_request_id: string }) => {
				queried.push(input.checkout_request_id);
				return {
					ResponseCode: "0",
					ResponseDescription: "accepted",
					MerchantRequestID: "mr_A",
					CheckoutRequestID: "ws_CO_A",
					ResultCode: "1032",
					ResultDesc: "Request cancelled by user",
				};
			},
		};

		await handlePaymentStatusCheck(
			{
				payment_intent_id: "pi_1",
				provider: "DARAJA",
				provider_account_id: "default",
				provider_transaction_id: "ws_CO_A",
				merchant_request_id: "mr_A",
				initiation_attempt: earlier,
				attempt: 1,
				max_attempts: 5,
			} as never,
			workerContext,
			adapter,
			queues as never,
			passThroughBreaker as never,
			testDarajaAdapterFor(client),
		);

		expect({ queried, queued: added }).toEqual({ queried: [], queued: [] });
	});

	test("the current attempt's check stores its CheckoutRequestID over the previous one", async () => {
		const { intent, adapter, current } = await reconfirmed();
		const { queues } = recordingQueues();
		const { client } = countingClient();

		await handlePaymentStatusCheck(
			{
				payment_intent_id: "pi_1",
				provider: "DARAJA",
				provider_account_id: "default",
				provider_transaction_id: "ws_CO_B",
				merchant_request_id: "mr_B",
				initiation_attempt: current,
				attempt: 1,
				max_attempts: 5,
			} as never,
			workerContext,
			adapter,
			queues as never,
			passThroughBreaker as never,
			testDarajaAdapterFor(client),
		);

		expect({
			stored: intent.provider_transaction_id,
			merchantRequestId: intent.provider_metadata.merchant_request_id,
		}).toEqual({
			stored: "ws_CO_B",
			merchantRequestId: "mr_B",
		});
	});

	test("an earlier attempt's first check keeps its CheckoutRequestID matchable and queries nothing", async () => {
		const { intent, adapter, sentRound, attemptStates } = storedIntent();
		const earlier = await sentRound();
		await sentRound();
		const { added, queues } = recordingQueues();
		const queried: STKQueryRequest[] = [];
		const client: Partial<DarajaClient> = {
			stkQuery: async (input) => {
				queried.push(input);
				return {
					ResponseCode: "0",
					ResponseDescription: "",
					MerchantRequestID: "mr_A",
					CheckoutRequestID: "ws_CO_A",
					ResultCode: "4999",
					ResultDesc: "",
				};
			},
		};

		await handlePaymentStatusCheck(
			{
				payment_intent_id: "pi_1",
				provider: "DARAJA",
				provider_account_id: "default",
				provider_transaction_id: "ws_CO_A",
				merchant_request_id: "mr_A",
				initiation_attempt: earlier,
				attempt: 1,
				max_attempts: 5,
			} as never,
			workerContext,
			adapter,
			queues as never,
			passThroughBreaker as never,
			testDarajaAdapterFor(client),
		);

		expect({
			stored: intent.provider_transaction_id,
			attempts: attemptStates(),
			queried,
			queued: added,
		}).toEqual({
			stored: null,
			attempts: [
				["SUPERSEDED", true, "ws_CO_A"],
				["STARTED", true, null],
			],
			queried: [],
			queued: [],
		});
	});
});

describe("an initiation job whose attempt a newer confirm replaced during the push", () => {
	const reconfirmDuringPush = async () => {
		const seeded = storedIntent();
		const replaced = await seeded.store.openStkRound("pi_1");
		const reconfirm = async () => {
			await seeded.sentRound();
		};
		return { ...seeded, replaced, reconfirm };
	};

	const run = (
		adapter: InternalAdapter,
		replaced: string,
		client: Partial<DarajaClient>,
		breaker: unknown = passThroughBreaker,
	) =>
		handlePaymentInitiation(
			{ ...jobData, initiation_attempt: replaced },
			workerContext,
			adapter,
			recordingQueues().queues as never,
			breaker as never,
			testDarajaAdapterFor(client),
		);

	const replacedDuringPush = [
		["SUPERSEDED", true, null],
		["STARTED", true, null],
	];

	test("a definitive rejection leaves the new attempt's claim and error alone", async () => {
		const { intent, adapter, replaced, reconfirm, attemptStates } =
			await reconfirmDuringPush();
		const client = {
			stkPush: async () => {
				await reconfirm();
				throw Object.assign(
					new ApiError("Invalid PhoneNumber", "invalid_phone_number", 400),
					{ context: { provider_code: "400.002.02" } },
				);
			},
		};

		await expect(run(adapter, replaced, client)).rejects.toThrow(
			"Invalid PhoneNumber",
		);

		expect({ attempts: attemptStates(), error: intent.last_error }).toEqual({
			attempts: replacedDuringPush,
			error: null,
		});
	});

	test("an open breaker leaves the new attempt's claim alone", async () => {
		const { adapter, replaced, reconfirm, attemptStates } =
			await reconfirmDuringPush();
		const openBreaker = fakeDarajaBreaker(async () => {
			await reconfirm();
			throw Object.assign(new Error("Breaker is open"), {
				code: "EOPENBREAKER",
			});
		});

		await expect(run(adapter, replaced, {}, openBreaker)).rejects.toMatchObject(
			{
				code: "EOPENBREAKER",
			},
		);

		expect(attemptStates()).toEqual(replacedDuringPush);
	});

	test("an unanswered push records no unknown outcome on the new attempt", async () => {
		const { intent, adapter, replaced, reconfirm, attemptStates } =
			await reconfirmDuringPush();
		const client = {
			stkPush: async () => {
				await reconfirm();
				throw new TypeError("socket hang up");
			},
		};

		await run(adapter, replaced, client);

		expect({ attempts: attemptStates(), error: intent.last_error }).toEqual({
			attempts: replacedDuringPush,
			error: null,
		});
	});

	test("an accepted push keeps its CheckoutRequestID matchable without stamping the new attempt", async () => {
		const { intent, adapter, replaced, reconfirm, attemptStates } =
			await reconfirmDuringPush();
		const client = {
			stkPush: async () => {
				await reconfirm();
				return ack(1);
			},
		};

		await run(adapter, replaced, client);

		expect({
			stored: intent.provider_transaction_id,
			attempts: attemptStates(),
		}).toEqual({
			stored: null,
			attempts: [
				["SUPERSEDED", true, "ws_CO_1"],
				["STARTED", true, null],
			],
		});
	});

	test("a prompt that arrives after the push timed out stays matchable and schedules no status check", async () => {
		const { intent, adapter, replaced, reconfirm, attemptStates } =
			await reconfirmDuringPush();
		const { added, queues } = recordingQueues();
		const late = Promise.withResolvers<STKPushResponse>();
		const pushes: Array<Promise<unknown>> = [];
		const timingOutBreaker = fakeDarajaBreaker(async (run) => {
			pushes.push(run(NO_CANCEL.signal));
			throw new TypeError("socket hang up");
		});

		await handlePaymentInitiation(
			{ ...jobData, initiation_attempt: replaced },
			workerContext,
			adapter,
			queues as never,
			timingOutBreaker as never,
			testDarajaAdapterFor({ stkPush: () => late.promise }),
		);
		await reconfirm();
		late.resolve(ack(1));
		await Promise.all(pushes);

		const settlement = recordingQueues();
		// SAFETY: STK callback processing reads only payment.add from the queues and version from the options.
		const callback = await processStkCallback(
			{
				internalAdapter: adapter,
				internalQueues: settlement.queues as never,
				options: { version: DEFAULT_VERSION } as SenlyOptions,
			},
			stkSuccessCallback(1),
			{ attestedIntentId: "pi_1" },
		);

		expect({
			pushes: pushes.length,
			stored: intent.provider_transaction_id,
			attempts: attemptStates(),
			queued: added,
			matched: callback.matched,
			settles: settlement.added.map((job) => [
				job.type,
				job.data.payment_intent_id,
			]),
		}).toEqual({
			pushes: 1,
			stored: null,
			attempts: replacedDuringPush,
			queued: [],
			matched: true,
			settles: [["callback", "pi_1"]],
		});
	});

	test.each([
		[
			"a definitive rejection",
			async () => {
				throw Object.assign(
					new ApiError("Invalid PhoneNumber", "invalid_phone_number", 400),
					{ context: { provider_code: "400.002.02" } },
				);
			},
		],
		[
			"an unanswered push",
			async () => {
				throw new TypeError("socket hang up");
			},
		],
		["an accepted push", async () => ack(1)],
	])("%s emits no prompt outcome for the replaced attempt", async (_, push) => {
		const { adapter, replaced, reconfirm } = await reconfirmDuringPush();
		const runtimeEvents = createRuntimeEvents();
		const emitted: string[] = [];
		runtimeEvents.subscribe((event) => emitted.push(event.type));
		const client = {
			stkPush: async () => {
				await reconfirm();
				return push();
			},
		};

		await handlePaymentInitiation(
			{ ...jobData, initiation_attempt: replaced },
			{ ...(workerContext as object), runtimeEvents } as never,
			adapter,
			recordingQueues().queues as never,
			passThroughBreaker as never,
			testDarajaAdapterFor(client),
		).catch(() => {});

		expect(
			emitted.filter((type) =>
				(
					[
						PaymentProgress.PROMPT_REJECTED,
						PaymentProgress.PROMPT_ACCEPTED,
						PaymentProgress.PROMPT_UNCONFIRMED,
					] as string[]
				).includes(type),
			),
		).toEqual([]);
	});
});

describe("status-check scheduling fails after the prompt was stored", () => {
	test("the success callback for the stored prompt still matches the intent", async () => {
		const { intent, store, adapter } = storedIntent();
		const round = await store.openStkRound("pi_1");
		const queues = {
			payment: {
				add: async () => {
					throw new Error("Connection is closed.");
				},
			},
		};

		await handlePaymentInitiation(
			{ ...jobData, initiation_attempt: round },
			workerContext,
			adapter,
			queues as never,
			passThroughBreaker as never,
			testDarajaAdapterFor({ stkPush: async () => ack(1) }),
		);

		const callback = await processStkCallback(
			{
				internalAdapter: adapter,
				internalQueues: { payment: { add: async () => ({}) } } as never,
				options: { version: DEFAULT_VERSION } as SenlyOptions,
			},
			stkSuccessCallback(1),
		);
		expect({
			stored: intent.provider_transaction_id,
			merchantRequestId: intent.provider_metadata.merchant_request_id,
			matched: callback.matched,
			rejection: callback.rejection,
		}).toEqual({
			stored: "ws_CO_1",
			merchantRequestId: "mr_1",
			matched: true,
			rejection: undefined,
		});
	});
});
