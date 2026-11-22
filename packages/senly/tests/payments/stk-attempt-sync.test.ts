import { paymentAttemptLifecycle } from "@senly/machines/payment_attempt/payment_attempt.transition.machine";
import { describe, expect, test } from "vitest";

import {
	planStkAttemptSync,
	STK_PHASE_ATTEMPT_STATUS,
	type StkAttemptIntent,
	type StkAttemptStep,
} from "@/core/payments/attempts/stk-attempts";
import type { PaymentAttemptRecord } from "@/core/types/context";

const INTENT_ID = "0193a8b0-5f2e-7000-8000-000000000001";
const PHONE = "254708374149";
const SENT_AT = "2026-11-20T09:00:00.000Z";
const PROMPTED_AT = "2026-11-20T09:00:02.000Z";

const intent = (fields: Partial<StkAttemptIntent> = {}): StkAttemptIntent => ({
	id: INTENT_ID,
	status: "PROCESSING",
	amount: 150_000,
	currency: "KES",
	phone_number: PHONE,
	provider_transaction_id: null,
	provider_metadata: { initiation_attempt: "a1" },
	last_error: null,
	dunning_attempt: null,
	status_checked_at: null,
	reconciliation_required_at: null,
	metadata: {},
	...fields,
});

const attempt = (
	id: string,
	fields: Partial<PaymentAttemptRecord> = {},
): PaymentAttemptRecord => ({
	id,
	payment_intent_id: `pi_${INTENT_ID}`,
	provider: "DARAJA",
	network: "mpesa",
	account: "174379",
	flow: "PUSH_PROMPT",
	status: "STARTED",
	reference: `pi_${INTENT_ID}`,
	provider_reference: null,
	link_reference: null,
	payer_type: "phone",
	payer_identifier: PHONE,
	payer_hash: null,
	amount: 150_000,
	currency: "KES",
	asset_id: "KES",
	asset_symbol: "KES",
	asset_decimals: 2,
	asset_unit: "KES",
	asset_amount: 150_000n,
	asset_offset: 0n,
	asset_amount_received: 0n,
	next_action: null,
	last_error: null,
	raw: { initiation_attempt: "a1" },
	receipt_id: null,
	hint_reference: null,
	hint_checked_at: null,
	dunning_attempt: null,
	sent_at: null,
	checked_at: null,
	reconciliation_required_at: null,
	expires_at: null,
	watch_until: null,
	next_check_at: null,
	created_at: new Date("2026-11-20T08:59:59.000Z"),
	updated_at: new Date("2026-11-20T08:59:59.000Z"),
	...fields,
});

const ATTEMPT_GRAPH = paymentAttemptLifecycle.graph();

const outcome = (steps: StkAttemptStep[]) =>
	steps.map((step) => {
		const from =
			step.kind === "move" ? step.attempt.status : step.insert.status;
		const legal =
			(step.kind === "move" || ATTEMPT_GRAPH.createdIn.includes(from)) &&
			(from === step.to ||
				ATTEMPT_GRAPH.states
					.find((state) => state.status === from)
					?.on.some((edge) => edge.target === step.to) === true);
		const move = `${from}→${step.to}${legal ? "" : " (illegal)"}`;
		return step.kind === "move"
			? `${step.attempt.id} ${move}`
			: `new ${step.insert.flow} ${move}`;
	});

const SENT = {
	initiation_attempt: "a1",
	initiation_sent_attempt: "a1",
	initiation_sent_at: SENT_AT,
};

const PROMPTED = {
	...SENT,
	prompt_attempt: "a1",
	prompt_sent_at: PROMPTED_AT,
	checkout_request_id: "ws_CO_1",
	merchant_request_id: "m1",
};

describe("planning payment attempt rows from the STK send state", () => {
	test.each<
		[string, Partial<StkAttemptIntent>, PaymentAttemptRecord[], string[]]
	>([
		["not_sent keeps the attempt STARTED", {}, [attempt("pat_1")], []],
		[
			"sent_without_prompt keeps it STARTED and records sent_at",
			{ provider_metadata: SENT },
			[attempt("pat_1")],
			["pat_1 STARTED→STARTED"],
		],
		[
			"outcome_unknown moves it to OUTCOME_UNKNOWN",
			{
				provider_metadata: { ...SENT, initiation_outcome: "unknown" },
			},
			[attempt("pat_1", { sent_at: new Date(SENT_AT) })],
			["pat_1 STARTED→OUTCOME_UNKNOWN"],
		],
		[
			"prompt_stored moves it to PENDING",
			{ provider_transaction_id: "ws_CO_1", provider_metadata: PROMPTED },
			[attempt("pat_1", { sent_at: new Date(SENT_AT) })],
			["pat_1 STARTED→PENDING"],
		],
		[
			"prompt_stored after outcome_unknown moves it to PENDING",
			{ provider_transaction_id: "ws_CO_1", provider_metadata: PROMPTED },
			[
				attempt("pat_1", {
					status: "OUTCOME_UNKNOWN",
					sent_at: new Date(SENT_AT),
				}),
			],
			["pat_1 OUTCOME_UNKNOWN→PENDING"],
		],
		[
			"a new initiation supersedes the live attempt and starts one row",
			{ provider_metadata: { initiation_attempt: "a2" } },
			[attempt("pat_1")],
			["pat_1 STARTED→SUPERSEDED", "new PUSH_PROMPT STARTED→STARTED"],
		],
		[
			"a confirm with no attempt starts exactly one row",
			{},
			[],
			["new PUSH_PROMPT STARTED→STARTED"],
		],
		[
			"a replaced prompt in earlier_checkout_request_ids is superseded",
			{
				provider_transaction_id: "ws_CO_2",
				provider_metadata: {
					initiation_attempt: "a2",
					initiation_sent_attempt: "a2",
					initiation_sent_at: SENT_AT,
					prompt_attempt: "a2",
					prompt_sent_at: PROMPTED_AT,
					checkout_request_id: "ws_CO_2",
					earlier_checkout_request_ids: ["ws_CO_1"],
				},
			},
			[attempt("pat_1", { status: "PENDING", provider_reference: "ws_CO_1" })],
			["pat_1 PENDING→SUPERSEDED", "new PUSH_PROMPT STARTED→PENDING"],
		],
		[
			"a late prompt from a failed initiation names that failed attempt",
			{
				provider_transaction_id: "ws_CO_2",
				provider_metadata: {
					initiation_attempt: "a2",
					initiation_sent_attempt: "a2",
					initiation_sent_at: SENT_AT,
					prompt_attempt: "a2",
					prompt_sent_at: PROMPTED_AT,
					checkout_request_id: "ws_CO_2",
					earlier_checkout_request_ids: ["ws_CO_1"],
				},
			},
			[
				attempt("pat_1", { status: "FAILED" }),
				attempt("pat_2", {
					status: "PENDING",
					provider_reference: "ws_CO_2",
					raw: { initiation_attempt: "a2" },
					sent_at: new Date(SENT_AT),
				}),
			],
			["pat_1 FAILED→FAILED"],
		],
		[
			"an unreadable send state leaves the status alone",
			{ provider_metadata: { initiation_attempt: 7 } },
			[attempt("pat_1")],
			[],
		],
		[
			"INITIATION_UNSENT back to REQUIRES_CONFIRMATION fails the attempt",
			{ status: "REQUIRES_CONFIRMATION" },
			[attempt("pat_1")],
			["pat_1 STARTED→FAILED"],
		],
		[
			"a failed STK result fails the live attempt",
			{
				status: "FAILED",
				provider_transaction_id: "ws_CO_1",
				provider_metadata: {
					checkout_request_id: "ws_CO_1",
					result_code: 1032,
					result_desc: "Request cancelled by user",
				},
			},
			[attempt("pat_1", { status: "PENDING", provider_reference: "ws_CO_1" })],
			["pat_1 PENDING→FAILED"],
		],
		[
			"a canceled intent supersedes the live attempt",
			{ status: "CANCELED" },
			[attempt("pat_1", { status: "OUTCOME_UNKNOWN" })],
			["pat_1 OUTCOME_UNKNOWN→SUPERSEDED"],
		],
		[
			"a successful STK result settles the prompt's attempt",
			{
				status: "SUCCEEDED",
				provider_transaction_id: "ws_CO_1",
				provider_metadata: {
					checkout_request_id: "ws_CO_1",
					merchant_request_id: "m1",
					result_code: 0,
					result_desc: "The service request is processed successfully.",
				},
			},
			[attempt("pat_1", { status: "PENDING", provider_reference: "ws_CO_1" })],
			["pat_1 PENDING→SUCCEEDED"],
		],
		[
			"a success after the attempt failed settles it late",
			{
				status: "SUCCEEDED",
				provider_transaction_id: "ws_CO_1",
				provider_metadata: { checkout_request_id: "ws_CO_1", result_code: 0 },
			},
			[attempt("pat_1", { status: "FAILED", provider_reference: "ws_CO_1" })],
			["pat_1 FAILED→SUCCEEDED_LATE"],
		],
		[
			"a paybill payment supersedes the prompt and adds a settled UNSOLICITED attempt",
			{
				status: "SUCCEEDED",
				provider_transaction_id: "TJK4H2Q9XZ",
				provider_metadata: { provider_receipt_number: "TJK4H2Q9XZ" },
			},
			[attempt("pat_1", { status: "PENDING", provider_reference: "ws_CO_1" })],
			["pat_1 PENDING→SUPERSEDED", "new UNSOLICITED SUCCEEDED→SUCCEEDED"],
		],
		[
			"a settled intent written again changes nothing",
			{
				status: "SUCCEEDED",
				provider_transaction_id: "ws_CO_1",
				provider_metadata: {
					checkout_request_id: "ws_CO_1",
					provider_receipt_number: "TJK4H2Q9XZ",
				},
			},
			[
				attempt("pat_1", {
					status: "SUCCEEDED",
					provider_reference: "ws_CO_1",
				}),
			],
			[],
		],
		[
			"REQUIRES_ACTION with a stored prompt moves it to PENDING",
			{
				status: "REQUIRES_ACTION",
				provider_transaction_id: "ws_CO_1",
				provider_metadata: PROMPTED,
			},
			[attempt("pat_1", { sent_at: new Date(SENT_AT) })],
			["pat_1 STARTED→PENDING"],
		],
		[
			"a release after outcome_unknown fails that attempt and starts a new one",
			{
				provider_metadata: {
					initiation_attempt: "a1",
					initiation_outcome: "unknown",
				},
			},
			[
				attempt("pat_1", {
					status: "OUTCOME_UNKNOWN",
					sent_at: new Date(SENT_AT),
				}),
			],
			["pat_1 OUTCOME_UNKNOWN→FAILED", "new PUSH_PROMPT STARTED→STARTED"],
		],
		[
			"a successful STK result with no attempt row inserts a settled one",
			{
				status: "SUCCEEDED",
				provider_transaction_id: "ws_CO_1",
				provider_metadata: { checkout_request_id: "ws_CO_1", result_code: 0 },
			},
			[],
			["new PUSH_PROMPT SUCCEEDED→SUCCEEDED"],
		],
		[
			"a failed STK result names and fails the unnamed live attempt",
			{
				status: "FAILED",
				provider_transaction_id: "ws_CO_1",
				provider_metadata: {
					initiation_attempt: "a1",
					checkout_request_id: "ws_CO_1",
					result_code: 1032,
				},
			},
			[attempt("pat_1", { status: "OUTCOME_UNKNOWN" })],
			["pat_1 OUTCOME_UNKNOWN→FAILED"],
		],
		[
			"a late success for a failed attempt whose prompt was never recorded settles it late",
			{
				status: "SUCCEEDED",
				provider_transaction_id: "ws_CO_1",
				provider_metadata: {
					initiation_attempt: "a1",
					checkout_request_id: "ws_CO_1",
					result_code: 0,
				},
			},
			[attempt("pat_1", { status: "FAILED" })],
			["pat_1 FAILED→SUCCEEDED_LATE"],
		],
	])("%s", (_, fields, attempts, expected) => {
		expect(
			outcome(planStkAttemptSync(intent(fields), attempts, "174379")),
		).toEqual(expected);
	});

	test("each STK send phase maps to one payment attempt status", () => {
		expect(STK_PHASE_ATTEMPT_STATUS).toEqual({
			not_sent: "STARTED",
			sent_without_prompt: "STARTED",
			outcome_unknown: "OUTCOME_UNKNOWN",
			prompt_stored: "PENDING",
			superseded: "SUPERSEDED",
		});
	});

	test("a late success whose result replaced the send state names the failed attempt with the CheckoutRequestID and result", () => {
		const [step] = planStkAttemptSync(
			intent({
				status: "SUCCEEDED",
				provider_transaction_id: "ws_CO_1",
				provider_metadata: {
					checkout_request_id: "ws_CO_1",
					merchant_request_id: "m1",
					result_code: 0,
				},
			}),
			[attempt("pat_1", { status: "FAILED" })],
			"174379",
		);
		expect(step).toMatchObject({
			kind: "move",
			to: "SUCCEEDED_LATE",
			change: {
				provider_reference: "ws_CO_1",
				raw: {
					initiation_attempt: "a1",
					merchant_request_id: "m1",
					result_code: 0,
				},
			},
		});
	});

	test("a failed intent gives every live attempt its last_error and keeps another prompt's result off it", () => {
		const lastError = { code: "payment_expired", provider: "daraja" };
		const steps = planStkAttemptSync(
			intent({
				status: "FAILED",
				provider_transaction_id: "ws_CO_1",
				last_error: lastError,
				provider_metadata: {
					initiation_attempt: "a2",
					checkout_request_id: "ws_CO_1",
					result_code: 1032,
					result_desc: "Request cancelled by user",
				},
			}),
			[
				attempt("pat_1", { status: "FAILED", provider_reference: "ws_CO_1" }),
				attempt("pat_2", {
					status: "OUTCOME_UNKNOWN",
					raw: { initiation_attempt: "a2" },
				}),
			],
			"174379",
		);
		expect(outcome(steps)).toEqual(["pat_2 OUTCOME_UNKNOWN→FAILED"]);
		expect(steps[0]?.change).toEqual({ last_error: lastError });
	});

	test("a re-confirmed attempt's stored prompt keeps the earlier failure's result out of raw", () => {
		const [step] = planStkAttemptSync(
			intent({
				provider_transaction_id: "ws_CO_2",
				provider_metadata: {
					initiation_attempt: "a2",
					initiation_sent_attempt: "a2",
					initiation_sent_at: SENT_AT,
					prompt_attempt: "a2",
					prompt_sent_at: PROMPTED_AT,
					checkout_request_id: "ws_CO_2",
					merchant_request_id: "m2",
					result_code: 1032,
					result_desc: "Request cancelled by user",
					provider_callback_id: "pcb_1",
				},
			}),
			[
				attempt("pat_1", { status: "FAILED", provider_reference: "ws_CO_1" }),
				attempt("pat_2", { raw: { initiation_attempt: "a2" } }),
			],
			"174379",
		);
		expect(step).toMatchObject({ kind: "move", to: "PENDING" });
		expect(step?.change.raw).toEqual({
			initiation_attempt: "a2",
			merchant_request_id: "m2",
		});
	});

	test("a stored prompt gives the attempt its CheckoutRequestID, sent time and MerchantRequestID", () => {
		const [step] = planStkAttemptSync(
			intent({
				provider_transaction_id: "ws_CO_1",
				provider_metadata: PROMPTED,
			}),
			[attempt("pat_1")],
			"174379",
		);
		expect(step).toMatchObject({
			kind: "move",
			to: "PENDING",
			change: {
				provider_reference: "ws_CO_1",
				sent_at: new Date(SENT_AT),
				raw: { initiation_attempt: "a1", merchant_request_id: "m1" },
			},
		});
	});

	test("a confirm inserts the attempt with the intent's phone, amount and dunning attempt", () => {
		const [step] = planStkAttemptSync(
			intent({ dunning_attempt: 2 }),
			[],
			"174379",
		);
		expect(step).toMatchObject({
			kind: "create",
			insert: {
				payment_intent_id: `pi_${INTENT_ID}`,
				reference: `pi_${INTENT_ID}`,
				provider: "DARAJA",
				network: "mpesa",
				account: "174379",
				flow: "PUSH_PROMPT",
				status: "STARTED",
				payer_type: "phone",
				payer_identifier: PHONE,
				amount: 150_000,
				asset_amount: 150_000n,
				dunning_attempt: 2,
				raw: { initiation_attempt: "a1" },
			},
		});
	});

	test("a success on an earlier prompt with no rows creates one prompt row with that prompt's phone", () => {
		const steps = planStkAttemptSync(
			intent({
				status: "SUCCEEDED",
				phone_number: "254722000111",
				provider_transaction_id: "ws_CO_1",
				provider_metadata: {
					initiation_attempt: "a2",
					checkout_request_id: "ws_CO_2",
					earlier_checkout_request_ids: ["ws_CO_1"],
					prompt_phone_numbers: {
						ws_CO_1: "254712345678",
						ws_CO_2: "254722000111",
					},
				},
			}),
			[],
			"174379",
		);
		expect(
			steps.flatMap((step) =>
				step.kind === "create"
					? [
							[
								step.insert.flow,
								step.insert.provider_reference,
								step.insert.payer_identifier,
								step.to,
							],
						]
					: [],
			),
		).toEqual([["PUSH_PROMPT", "ws_CO_1", "254712345678", "SUCCEEDED"]]);
	});

	const successOnEarlierPrompt = intent({
		status: "SUCCEEDED",
		phone_number: "254722000111",
		provider_transaction_id: "ws_CO_1",
		provider_metadata: {
			initiation_attempt: "a2",
			checkout_request_id: "ws_CO_2",
			earlier_checkout_request_ids: ["ws_CO_1"],
			prompt_phone_numbers: {
				ws_CO_1: "254712345678",
				ws_CO_2: "254722000111",
			},
		},
	});

	const referencedSteps = (steps: StkAttemptStep[]) =>
		steps.map((step) =>
			step.kind === "create"
				? ["new", step.insert.provider_reference, step.to]
				: [
						step.attempt.id,
						step.change.provider_reference ?? step.attempt.provider_reference,
						step.to,
					],
		);

	test("a success on an earlier prompt leaves an older unnamed row unnamed and creates one row for the prompt", () => {
		const steps = planStkAttemptSync(
			successOnEarlierPrompt,
			[
				attempt("pat_0", {
					status: "FAILED",
					raw: { initiation_attempt: "a0" },
				}),
			],
			"174379",
		);
		expect(referencedSteps(steps)).toEqual([["new", "ws_CO_1", "SUCCEEDED"]]);
	});

	test("a success on an earlier prompt supersedes the live row of the current prompt", () => {
		const steps = planStkAttemptSync(
			successOnEarlierPrompt,
			[
				attempt("pat_2", {
					status: "PENDING",
					provider_reference: "ws_CO_2",
					raw: { initiation_attempt: "a2" },
				}),
			],
			"174379",
		);
		expect(referencedSteps(steps)).toEqual([
			["pat_2", "ws_CO_2", "SUPERSEDED"],
			["new", "ws_CO_1", "SUCCEEDED"],
		]);
	});

	test("a success on an earlier prompt supersedes an unnamed live row of the current send", () => {
		const steps = planStkAttemptSync(
			successOnEarlierPrompt,
			[attempt("pat_2", { raw: { initiation_attempt: "a2" } })],
			"174379",
		);
		expect(referencedSteps(steps)).toEqual([
			["pat_2", null, "SUPERSEDED"],
			["new", "ws_CO_1", "SUCCEEDED"],
		]);
	});

	test("a success on an earlier prompt settles the live row that holds it once", () => {
		const steps = planStkAttemptSync(
			successOnEarlierPrompt,
			[
				attempt("pat_1", {
					status: "PENDING",
					provider_reference: "ws_CO_1",
					raw: { initiation_attempt: "a1" },
				}),
			],
			"174379",
		);
		expect(referencedSteps(steps)).toEqual([["pat_1", "ws_CO_1", "SUCCEEDED"]]);
	});
});
