/**
 * The differential fixture — the same tenant-payment semantics as
 * `tenant-payments.ts`'s `TENANT_PAYMENT_CASES`, but expressed as abstract
 * `Statement[]` so a single description feeds the in-memory oracle AND both
 * live renderings (see `differential-runner.ts`).
 *
 * These are not derived from the SQL cases — they are the same intent written
 * in the abstract operation language. Keeping the two fixtures parallel but
 * independent is deliberate: the SQL cases prove the *strings* the harness
 * renders are accepted/rejected as declared; the differential cases prove the
 * *abstract* operation is decided identically by the plan, the in-memory model,
 * PostgreSQL and MySQL. A bug in either encoding fails its own leg.
 */

import type { DifferentialCase } from "@/harness/conformance/differential-runner";
import type { Statement } from "@/harness/write-sequences";

const intent = (id: string, merchantId: number): Statement => ({
	kind: "insert",
	table: "payment_intents",
	values: { id, merchant_id: merchantId },
});

const attempt = (
	id: string,
	merchantId: number,
	intentId: string,
	number: number,
	amount: number,
	status: string,
	extras: Record<string, string | number | boolean | null> = {},
): Statement => ({
	kind: "insert",
	table: "payment_attempts",
	values: {
		id,
		merchant_id: merchantId,
		payment_intent_id: intentId,
		attempt_number: number,
		requested_amount: amount,
		status,
		...extras,
	},
});

export const TENANT_PAYMENT_DIFFERENTIAL_CASES: readonly DifferentialCase[] = [
	{
		name: "correct merchant and intent",
		setup: [intent("00000000-0000-0000-0000-000000000001", 1)],
		attack: attempt(
			"10000000-0000-0000-0000-000000000001",
			1,
			"00000000-0000-0000-0000-000000000001",
			1,
			1000,
			"failed",
		),
		expected: "accept",
	},
	{
		name: "wrong merchant with existing intent ID is rejected",
		setup: [intent("00000000-0000-0000-0000-000000000002", 1)],
		attack: attempt(
			"10000000-0000-0000-0000-000000000002",
			2,
			"00000000-0000-0000-0000-000000000002",
			1,
			1000,
			"failed",
		),
		expected: "reject",
	},
	{
		name: "duplicate active attempt number is rejected",
		setup: [
			intent("00000000-0000-0000-0000-000000000003", 1),
			attempt(
				"10000000-0000-0000-0000-000000000003",
				1,
				"00000000-0000-0000-0000-000000000003",
				1,
				1000,
				"failed",
			),
		],
		attack: attempt(
			"10000000-0000-0000-0000-000000000004",
			1,
			"00000000-0000-0000-0000-000000000003",
			1,
			1000,
			"failed",
		),
		expected: "reject",
	},
	{
		name: "duplicate deleted attempt number is accepted",
		setup: [
			intent("00000000-0000-0000-0000-000000000004", 1),
			attempt(
				"10000000-0000-0000-0000-000000000005",
				1,
				"00000000-0000-0000-0000-000000000004",
				1,
				1000,
				"failed",
				{ deleted: true },
			),
		],
		attack: attempt(
			"10000000-0000-0000-0000-000000000006",
			1,
			"00000000-0000-0000-0000-000000000004",
			1,
			1000,
			"failed",
			{ deleted: true },
		),
		expected: "accept",
	},
	{
		name: "restoring a conflicting deleted attempt is rejected",
		setup: [
			intent("00000000-0000-0000-0000-000000000005", 1),
			attempt(
				"10000000-0000-0000-0000-000000000007",
				1,
				"00000000-0000-0000-0000-000000000005",
				1,
				1000,
				"failed",
			),
			attempt(
				"10000000-0000-0000-0000-000000000008",
				1,
				"00000000-0000-0000-0000-000000000005",
				1,
				1000,
				"failed",
				{ deleted: true },
			),
		],
		attack: {
			kind: "update",
			table: "payment_attempts",
			set: { deleted: false },
			whereColumn: "id",
			whereValue: "10000000-0000-0000-0000-000000000008",
		},
		expected: "reject",
	},
	{
		name: "multiple active NULL provider references are accepted",
		setup: [
			intent("00000000-0000-0000-0000-000000000006", 1),
			attempt(
				"10000000-0000-0000-0000-000000000009",
				1,
				"00000000-0000-0000-0000-000000000006",
				1,
				1000,
				"failed",
			),
		],
		attack: attempt(
			"10000000-0000-0000-0000-000000000010",
			1,
			"00000000-0000-0000-0000-000000000006",
			2,
			1000,
			"failed",
		),
		expected: "accept",
	},
	{
		name: "duplicate active non-null provider reference is rejected",
		setup: [
			intent("00000000-0000-0000-0000-000000000007", 1),
			attempt(
				"10000000-0000-0000-0000-000000000011",
				1,
				"00000000-0000-0000-0000-000000000007",
				1,
				1000,
				"failed",
				{ provider: "stripe", provider_reference: "pi_ref_1" },
			),
		],
		attack: attempt(
			"10000000-0000-0000-0000-000000000012",
			1,
			"00000000-0000-0000-0000-000000000007",
			2,
			1000,
			"failed",
			{ provider: "stripe", provider_reference: "pi_ref_1" },
		),
		expected: "reject",
	},
	{
		name: "same reference under different providers is accepted",
		setup: [
			intent("00000000-0000-0000-0000-000000000008", 1),
			attempt(
				"10000000-0000-0000-0000-000000000013",
				1,
				"00000000-0000-0000-0000-000000000008",
				1,
				1000,
				"failed",
				{ provider: "stripe", provider_reference: "pi_ref_2" },
			),
		],
		attack: attempt(
			"10000000-0000-0000-0000-000000000014",
			1,
			"00000000-0000-0000-0000-000000000008",
			2,
			1000,
			"failed",
			{ provider: "adyen", provider_reference: "pi_ref_2" },
		),
		expected: "accept",
	},
	{
		name: "a successful attempt without a provider reference is rejected",
		setup: [intent("00000000-0000-0000-0000-000000000009", 1)],
		attack: attempt(
			"10000000-0000-0000-0000-000000000015",
			1,
			"00000000-0000-0000-0000-000000000009",
			1,
			1000,
			"succeeded",
		),
		expected: "reject",
	},
	{
		name: "transitioning to successful after assigning a reference is accepted",
		setup: [
			intent("00000000-0000-0000-0000-000000000010", 1),
			attempt(
				"10000000-0000-0000-0000-000000000016",
				1,
				"00000000-0000-0000-0000-000000000010",
				1,
				1000,
				"failed",
			),
		],
		attack: {
			kind: "update",
			table: "payment_attempts",
			set: { status: "succeeded", provider_reference: "pi_ref_3" },
			whereColumn: "id",
			whereValue: "10000000-0000-0000-0000-000000000016",
		},
		expected: "accept",
	},
	{
		name: "a successful attempt may not lose its provider reference",
		setup: [
			intent("00000000-0000-0000-0000-000000000011", 1),
			attempt(
				"10000000-0000-0000-0000-000000000017",
				1,
				"00000000-0000-0000-0000-000000000011",
				1,
				1000,
				"succeeded",
				{ provider_reference: "pi_ref_4" },
			),
		],
		attack: {
			kind: "update",
			table: "payment_attempts",
			set: { provider_reference: null },
			whereColumn: "id",
			whereValue: "10000000-0000-0000-0000-000000000017",
		},
		expected: "reject",
	},
];
