import { describe, expect, it } from "vitest";

import { attemptIntentParity, checkInvariants } from "@/core/invariants";
import type {
	PaymentAttemptParityRow,
	PaymentIntentAttemptsRow,
} from "@/core/invariants";
import { paymentIntentAttemptsRow } from "@/core/payments/attempts/parity-snapshot";

const PHONE = "254708374149";
const CHECKED = Date.parse("2026-11-20T09:00:00.000Z");

const superseded: PaymentAttemptParityRow = {
	id: "pat_01",
	status: "SUPERSEDED",
	provider: "DARAJA",
	providerReference: "ws_CO_0",
	heldProviderReference: null,
	payerIdentifier: "254711000111",
	lastError: null,
	dunningAttempt: null,
	checkedAt: null,
	reconciliationRequiredAt: null,
};

const pending: PaymentAttemptParityRow = {
	id: "pat_02",
	status: "PENDING",
	provider: "DARAJA",
	providerReference: "ws_CO_1",
	heldProviderReference: null,
	payerIdentifier: PHONE,
	lastError: null,
	dunningAttempt: 2,
	checkedAt: CHECKED,
	reconciliationRequiredAt: null,
};

const livePending: PaymentIntentAttemptsRow = {
	id: "pi_b",
	status: "PROCESSING",
	paymentProvider: "DARAJA",
	phoneNumber: PHONE,
	providerTransactionId: "ws_CO_1",
	lastError: null,
	dunningAttempt: 2,
	statusCheckedAt: CHECKED,
	reconciliationRequiredAt: null,
	sendPhase: "prompt_stored",
	earlierCheckoutRequestIds: ["ws_CO_0"],
	promptPhoneNumbers: { ws_CO_0: "254711000111", ws_CO_1: PHONE },
	latestAttemptId: "pat_02",
	attempts: [superseded, pending],
};

const findings = (...intents: PaymentIntentAttemptsRow[]) =>
	checkInvariants({ paymentIntentAttempts: intents }, [attemptIntentParity]);

const columns = (...intents: PaymentIntentAttemptsRow[]) =>
	findings(...intents).map((finding) => [
		finding.evidence.paymentIntentId,
		finding.evidence.column,
	]);

describe("attemptIntentParity", () => {
	it("finds nothing when the intent columns equal its live attempt", () => {
		expect(findings(livePending)).toEqual([]);
	});

	it("finds nothing for an intent without attempt rows", () => {
		expect(
			findings({
				...livePending,
				phoneNumber: "254799999999",
				latestAttemptId: null,
				attempts: [],
			}),
		).toEqual([]);
	});

	it.each([
		[
			"phone_number",
			{
				phoneNumber: "254799999999",
				promptPhoneNumbers: { ws_CO_0: "254711000111" },
			},
		],
		["payment_provider", { paymentProvider: "OTHER" }],
		["provider_transaction_id", { providerTransactionId: "ws_CO_9" }],
		["last_error", { lastError: { code: "1032" } }],
		["dunning_attempt", { dunningAttempt: 3 }],
		["status_checked_at", { statusCheckedAt: CHECKED + 1 }],
		["reconciliation_required_at", { reconciliationRequiredAt: CHECKED }],
		["provider_metadata", { sendPhase: "sent_without_prompt" }],
		[
			"provider_metadata",
			{ earlierCheckoutRequestIds: ["ws_CO_0", "ws_CO_1"] },
		],
		["provider_metadata", { promptPhoneNumbers: { ws_CO_1: "254799999999" } }],
		["status", { status: "REQUIRES_CONFIRMATION" }],
	] satisfies [string, Partial<PaymentIntentAttemptsRow>][])(
		"names the intent and %s when it drifts from the live attempt",
		(column, drift) => {
			expect(columns({ ...livePending, ...drift })).toEqual([["pi_b", column]]);
		},
	);

	it("holds a sent live attempt to its prompt's phone, not the intent's edited phone", () => {
		expect(findings({ ...livePending, phoneNumber: "254799999999" })).toEqual(
			[],
		);
	});

	it("serves the intent's own columns once its latest attempt is no longer live", () => {
		expect(
			findings({
				...livePending,
				status: "FAILED",
				phoneNumber: "254799999999",
				lastError: { code: "1032" },
				statusCheckedAt: null,
				attempts: [superseded, { ...pending, status: "FAILED" }],
			}),
		).toEqual([]);
	});

	it("names latest_attempt_id and status when the progress row points past the live attempt", () => {
		expect(columns({ ...livePending, latestAttemptId: "pat_01" })).toEqual([
			["pi_b", "latest_attempt_id"],
			["pi_b", "status"],
		]);
	});

	it("names status when a processing intent with a sent prompt has no live attempt", () => {
		expect(
			columns({
				...livePending,
				attempts: [superseded, { ...pending, status: "FAILED" }],
			}),
		).toEqual([["pi_b", "status"]]);
	});

	it("names status when a succeeded intent has no succeeded attempt", () => {
		expect(
			columns({
				...livePending,
				status: "SUCCEEDED",
				attempts: [superseded, { ...pending, status: "FAILED" }],
			}),
		).toEqual([["pi_b", "status"]]);
	});

	it("names provider_transaction_id when no succeeded attempt carries the intent's reference", () => {
		expect(
			columns({
				...livePending,
				status: "SUCCEEDED",
				providerTransactionId: "ws_CO_9",
				attempts: [superseded, { ...pending, status: "SUCCEEDED" }],
			}),
		).toEqual([["pi_b", "provider_transaction_id"]]);
	});

	it("reads a reference held in raw as the attempt's reference", () => {
		const heldSuccess: PaymentIntentAttemptsRow = {
			...livePending,
			status: "SUCCEEDED",
			providerTransactionId: "ws_CO_old_x",
			earlierCheckoutRequestIds: ["ws_CO_0"],
			promptPhoneNumbers: { ws_CO_0: "254711000111", ws_CO_old_x: PHONE },
			attempts: [
				{
					...superseded,
					providerReference: null,
					heldProviderReference: "ws_CO_0",
				},
				{
					...pending,
					status: "SUCCEEDED",
					providerReference: null,
					heldProviderReference: "ws_CO_old_x",
				},
			],
		};

		expect(findings(heldSuccess)).toEqual([]);
		expect(
			columns({
				...heldSuccess,
				promptPhoneNumbers: { ws_CO_old_x: "254799999999" },
			}),
		).toEqual([["pi_b", "provider_metadata"]]);
	});

	it("names status when an intent that is not succeeded has a succeeded attempt", () => {
		expect(
			columns({
				...livePending,
				status: "FAILED",
				attempts: [superseded, { ...pending, status: "SUCCEEDED_LATE" }],
			}),
		).toEqual([["pi_b", "status"]]);
	});

	it("reports one finding per intent and column, ordered by intent id", () => {
		const drifted = {
			...livePending,
			earlierCheckoutRequestIds: ["ws_CO_0", "ws_CO_1", "ws_CO_7"],
		};
		expect(
			columns(
				{ ...drifted, id: "pi_c" },
				{
					...livePending,
					id: "pi_a",
					phoneNumber: "254799999999",
					promptPhoneNumbers: { ws_CO_0: "254711000111" },
				},
				drifted,
			),
		).toEqual([
			["pi_a", "phone_number"],
			["pi_b", "provider_metadata"],
			["pi_c", "provider_metadata"],
		]);
	});

	it("finds nothing for a retried intent whose new STARTED attempt has no reference yet", () => {
		expect(
			findings({
				...livePending,
				sendPhase: "not_sent",
				earlierCheckoutRequestIds: ["ws_CO_0", "ws_CO_1"],
				latestAttemptId: "pat_03",
				attempts: [
					superseded,
					{ ...pending, status: "SUPERSEDED" },
					{
						...pending,
						id: "pat_03",
						status: "STARTED",
						providerReference: null,
					},
				],
			}),
		).toEqual([]);
	});

	it.each([
		["a live STARTED attempt", "STARTED"],
		["no live attempt", "FAILED"],
	])(
		"finds nothing when the intent's send state is unreadable and it has %s",
		(_, status) => {
			const intent = paymentIntentAttemptsRow(
				{
					id: "0001",
					status: "PROCESSING",
					payment_provider: "DARAJA",
					phone_number: PHONE,
					provider_transaction_id: null,
					provider_metadata: {
						initiation_attempt: "k2",
						initiation_sent_attempt: 7,
					},
					last_error: null,
					dunning_attempt: null,
					status_checked_at: null,
					reconciliation_required_at: null,
				},
				"0003",
				[
					{
						id: "0003",
						status,
						provider: "DARAJA",
						provider_reference: null,
						payer_identifier: PHONE,
						last_error: null,
						dunning_attempt: null,
						checked_at: null,
						reconciliation_required_at: null,
						raw: null,
					},
				],
			);

			expect(intent.sendPhase).toBeNull();
			expect(findings(intent)).toEqual([]);
		},
	);
});
