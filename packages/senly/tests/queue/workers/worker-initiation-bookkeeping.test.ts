import { ApiError } from "@senly/errors";
import { UnrecoverableError } from "bullmq";
import { describe, expect, test } from "vitest";

import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { PaymentProgress } from "@/core/payments/progress-events";
import { processStkCallback } from "@/core/providers/daraja/process";
import type {
	DarajaClient,
	STKPushRequest,
	STKPushResponse,
	STKQueryRequest,
} from "@/core/providers/daraja/types";
import {
	handlePaymentInitiation,
	handlePaymentStatusCheck,
} from "@/core/queue/workers/payments";
import { createRuntimeEvents } from "@/core/runtime/events";
import type {
	InternalAdapter,
	PaymentAttemptStatusChange,
	PaymentContext,
} from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type {
	InternalQueues,
	PaymentInitiationJobData,
} from "@/core/types/queues.interface";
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
	type IntentPatch,
	withInitiationClaim,
} from "@/test-support/initiation-claim";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const makeWorkerContext = (
	runtimeEvents = createRuntimeEvents(),
): PaymentContext =>
	partialFake<PaymentContext>({
		runtimeEvents,
		options: {},
		logger: { info() {}, warn() {}, error() {} },
		adapter: fakeTransactionAdapter,
		paymentRegistry: createTestPaymentRegistry(),
	});

const workerContext = makeWorkerContext();
const callbackOptions = partialFake<SenlyOptions>({ version: DEFAULT_VERSION });

type RecordedJobData = {
	attempt_id?: string;
	payment_intent_id?: string;
	provider_transaction_id?: string;
};
type RecordedJob = { type: string; data: RecordedJobData };

const asPaymentQueues = (
	add: (name: string, job: RecordedJob) => Promise<Record<string, never>>,
): InternalQueues =>
	// SAFETY: payment initiation, status check and callback paths invoke only queues.payment.add().
	({ payment: { add } }) as never;

const asBreakers = (
	breaker: ReturnType<typeof fakeDarajaBreaker>,
): ProviderCircuitBreakers =>
	// SAFETY: Daraja worker calls only invoke breakers.providers.has/calls().callThroughBreaker.
	breaker as never;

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
	failAttemptWrite: (change: PaymentAttemptStatusChange) => boolean = () =>
		false,
) => {
	const intent = {
		id: "pi_1",
		status: "PROCESSING",
		amount: 10_000,
		currency: "KES",
		phone_number: "+254712345678",
		test_clock_id: null,
	};
	const store = withInitiationClaim({
		findPaymentIntentById: async () => structuredClone(intent),
		updatePaymentIntent: async (_id: string, data: IntentPatch) => {
			Object.assign(intent, data);
			return structuredClone(intent);
		},
		findPaymentIntentsAwaitingStkResult: async () => [structuredClone(intent)],
	});
	const writeAttempt = store.updatePaymentAttemptStatusIfCurrent;
	store.updatePaymentAttemptStatusIfCurrent = async (
		attemptId,
		statuses,
		change,
	) => {
		if (failAttemptWrite(change)) throw new Error("Connection terminated");
		return writeAttempt(attemptId, statuses, change);
	};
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
	const latest = () => store.paymentAttempts.at(-1);
	return {
		store,
		latest,
		adapter: asInternalAdapter(store),
		sentRound,
		promptRound,
		attemptStates,
	};
};

const recordingQueues = () => {
	const added: RecordedJob[] = [];
	return {
		added,
		queues: asPaymentQueues(async (_name, job) => {
			added.push(job);
			return {};
		}),
	};
};

const countingClient = () => {
	const pushes: STKPushRequest[] = [];
	return {
		pushes,
		client: {
			stkPush: async (input: STKPushRequest) => {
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
		const { adapter, promptRound, latest } = storedIntent();
		const round = await promptRound("ws_CO_1");
		const { added, queues } = recordingQueues();
		const { pushes, client } = countingClient();

		await handlePaymentInitiation(
			{ ...jobData, initiation_attempt: round },
			workerContext,
			adapter,
			queues,
			passThroughBreaker,
			testDarajaAdapterFor(client),
		);

		expect({
			pushes: pushes.length,
			stored: latest()?.provider_reference,
			queued: added.map((job) => [job.type, job.data.attempt_id]),
		}).toEqual({
			pushes: 0,
			stored: "ws_CO_1",
			queued: [["attempt_check", round]],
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
			queues,
			passThroughBreaker,
			testDarajaAdapterFor(client),
		);

		expect(pushes).toHaveLength(0);
		expect(attemptStates()).toEqual([["OUTCOME_UNKNOWN", true, null]]);
	});

	test("a database error while storing the prompt keeps its CheckoutRequestID matchable for the callback", async () => {
		let failNextPromptWrite = true;
		const { store, adapter, latest } = storedIntent((change) => {
			if (!failNextPromptWrite || !change.provider_reference) return false;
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
			queues,
			passThroughBreaker,
			testDarajaAdapterFor(client),
		);
		expect(latest()?.provider_reference).toBeNull();
		expect(added.map((job) => [job.type, job.data.attempt_id])).toEqual([
			["attempt_check", round],
		]);

		const settlement = recordingQueues();
		const callback = await processStkCallback(
			{
				internalAdapter: adapter,
				internalQueues: settlement.queues,
				options: callbackOptions,
			},
			stkSuccessCallback(1),
		);

		expect({
			pushes: pushes.length,
			matched: callback.matched,
			settles: settlement.added.map((job) => [
				job.type,
				job.data.payment_intent_id,
				job.data.provider_transaction_id,
			]),
		}).toEqual({
			pushes: 1,
			matched: true,
			settles: [["callback", "pi_1", "ws_CO_1"]],
		});
	});
});

describe("payment initiation after a definitive STK rejection", () => {
	test("a definitive STK rejection fails without retry and records no unknown outcome", async () => {
		const { store, adapter, attemptStates, latest } = storedIntent();
		const round = await store.openStkRound("pi_1");
		const { queues } = recordingQueues();
		const pushes: STKPushRequest[] = [];
		const client = {
			stkPush: async (input: STKPushRequest) => {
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
				queues,
				passThroughBreaker,
				testDarajaAdapterFor(client),
			);

		await expect(run()).rejects.toBeInstanceOf(UnrecoverableError);
		await expect(run()).rejects.toBeInstanceOf(UnrecoverableError);

		expect({
			pushes: pushes.length,
			attempts: attemptStates(),
		}).toEqual({
			pushes: 2,
			attempts: [["STARTED", false, null]],
		});
		expect(latest()).toMatchObject({
			last_error: {
				code: expect.not.stringMatching("provider_outcome_unknown"),
			},
		});
	});
});

describe("status check left over from an earlier confirm attempt", () => {
	const reconfirmed = async () => {
		const seeded = storedIntent();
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
			},
			workerContext,
			adapter,
			queues,
			passThroughBreaker,
			testDarajaAdapterFor(client),
		);

		expect({ queried, queued: added }).toEqual({ queried: [], queued: [] });
	});

	test("the current attempt's check stores its CheckoutRequestID over the previous one", async () => {
		const { adapter, current, latest } = await reconfirmed();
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
			},
			workerContext,
			adapter,
			queues,
			passThroughBreaker,
			testDarajaAdapterFor(client),
		);

		expect(latest()).toMatchObject({
			provider_reference: "ws_CO_B",
			raw: { merchant_request_id: "mr_B" },
		});
	});

	test("an earlier attempt's first check keeps its CheckoutRequestID matchable and queries nothing", async () => {
		const { adapter, sentRound, attemptStates } = storedIntent();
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
			},
			workerContext,
			adapter,
			queues,
			passThroughBreaker,
			testDarajaAdapterFor(client),
		);

		expect({
			attempts: attemptStates(),
			queried,
			queued: added,
		}).toEqual({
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
		breaker: ProviderCircuitBreakers = passThroughBreaker,
	) =>
		handlePaymentInitiation(
			{ ...jobData, initiation_attempt: replaced },
			workerContext,
			adapter,
			recordingQueues().queues,
			breaker,
			testDarajaAdapterFor(client),
		);

	const replacedDuringPush = [
		["SUPERSEDED", true, null],
		["STARTED", true, null],
	];

	test("a definitive rejection leaves the new attempt's claim and error alone", async () => {
		const { adapter, replaced, reconfirm, attemptStates, latest } =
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

		expect({ attempts: attemptStates(), error: latest()?.last_error }).toEqual({
			attempts: replacedDuringPush,
			error: null,
		});
	});

	test("an open breaker leaves the new attempt's claim alone", async () => {
		const { adapter, replaced, reconfirm, attemptStates } =
			await reconfirmDuringPush();
		const openBreaker = asBreakers(
			fakeDarajaBreaker(async () => {
				await reconfirm();
				throw Object.assign(new Error("Breaker is open"), {
					code: "EOPENBREAKER",
				});
			}),
		);

		await expect(run(adapter, replaced, {}, openBreaker)).rejects.toMatchObject(
			{
				code: "EOPENBREAKER",
			},
		);

		expect(attemptStates()).toEqual(replacedDuringPush);
	});

	test("an unanswered push records no unknown outcome on the new attempt", async () => {
		const { adapter, replaced, reconfirm, attemptStates, latest } =
			await reconfirmDuringPush();
		const client = {
			stkPush: async () => {
				await reconfirm();
				throw new TypeError("socket hang up");
			},
		};

		await run(adapter, replaced, client);

		expect({ attempts: attemptStates(), error: latest()?.last_error }).toEqual({
			attempts: replacedDuringPush,
			error: null,
		});
	});

	test("an accepted push keeps its CheckoutRequestID matchable without stamping the new attempt", async () => {
		const { adapter, replaced, reconfirm, attemptStates } =
			await reconfirmDuringPush();
		const client = {
			stkPush: async () => {
				await reconfirm();
				return ack(1);
			},
		};

		await run(adapter, replaced, client);

		expect(attemptStates()).toEqual([
			["SUPERSEDED", true, "ws_CO_1"],
			["STARTED", true, null],
		]);
	});

	test("a prompt that arrives after the push timed out stays matchable and schedules no status check", async () => {
		const { adapter, replaced, reconfirm, attemptStates } =
			await reconfirmDuringPush();
		const { added, queues } = recordingQueues();
		const late = Promise.withResolvers<STKPushResponse>();
		const pushes: Array<Promise<unknown>> = [];
		const timingOutBreaker = asBreakers(
			fakeDarajaBreaker(async (run) => {
				pushes.push(run(NO_CANCEL.signal));
				throw new TypeError("socket hang up");
			}),
		);

		await handlePaymentInitiation(
			{ ...jobData, initiation_attempt: replaced },
			workerContext,
			adapter,
			queues,
			timingOutBreaker,
			testDarajaAdapterFor({ stkPush: () => late.promise }),
		);
		await reconfirm();
		late.resolve(ack(1));
		await Promise.all(pushes);

		const settlement = recordingQueues();
		const callback = await processStkCallback(
			{
				internalAdapter: adapter,
				internalQueues: settlement.queues,
				options: callbackOptions,
			},
			stkSuccessCallback(1),
			{ attestedIntentId: "pi_1" },
		);

		expect({
			pushes: pushes.length,
			attempts: attemptStates(),
			queued: added,
			matched: callback.matched,
			settles: settlement.added.map((job) => [
				job.type,
				job.data.payment_intent_id,
			]),
		}).toEqual({
			pushes: 1,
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
			makeWorkerContext(runtimeEvents),
			adapter,
			recordingQueues().queues,
			passThroughBreaker,
			testDarajaAdapterFor(client),
		).catch(() => {});

		const promptOutcomes: readonly string[] = [
			PaymentProgress.PROMPT_REJECTED,
			PaymentProgress.PROMPT_ACCEPTED,
			PaymentProgress.PROMPT_UNCONFIRMED,
		];
		expect(emitted.filter((type) => promptOutcomes.includes(type))).toEqual([]);
	});
});

describe("status-check scheduling fails after the prompt was stored", () => {
	test("the success callback for the stored prompt still matches the intent", async () => {
		const { store, adapter, latest } = storedIntent();
		const round = await store.openStkRound("pi_1");
		const queues = asPaymentQueues(async () => {
			throw new Error("Connection is closed.");
		});

		await handlePaymentInitiation(
			{ ...jobData, initiation_attempt: round },
			workerContext,
			adapter,
			queues,
			passThroughBreaker,
			testDarajaAdapterFor({ stkPush: async () => ack(1) }),
		);

		const callback = await processStkCallback(
			{
				internalAdapter: adapter,
				internalQueues: recordingQueues().queues,
				options: callbackOptions,
			},
			stkSuccessCallback(1),
		);
		expect({
			matched: callback.matched,
			rejection: callback.rejection,
		}).toEqual({
			matched: true,
			rejection: undefined,
		});
		expect(latest()).toMatchObject({
			provider_reference: "ws_CO_1",
			raw: { merchant_request_id: "mr_1" },
		});
	});
});
