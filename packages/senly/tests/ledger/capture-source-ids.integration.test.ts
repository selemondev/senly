import { randomUUID } from "node:crypto";

import { Currency, LedgerAccount, LedgerDirection } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import {
	balanceFundedPosting,
	paymentCapturedPosting,
} from "@/core/ledger/postings";
import { KES_MPESA } from "@/test-support/ledger-network";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)("capture source ids (real Postgres)", () => {
	let kit: TestDatabase;

	beforeAll(async () => {
		kit = await createTestDatabase();
	}, 120_000);
	afterAll(async () => {
		await kit?.teardown();
	});
	beforeEach(async () => {
		await kit.reset();
	});

	const createIntent = async () => {
		const phone = "+254700300002";
		const customer = await kit.internalAdapter.createCustomer({
			email: `capture-${randomUUID()}@example.com`,
			first_name: "Akinyi",
			phone_number: phone,
		});
		return kit.internalAdapter.createPaymentIntent({
			amount: 1_000,
			currency: Currency.KES,
			phone_number: phone,
			customer_id: customer.id,
			provider: "DARAJA",
		});
	};

	const paybillCapture = (intentId: string) =>
		postLedgerGroup(
			kit.adapter,
			balanceFundedPosting({ ...KES_MPESA, amount: 1_000, sourceId: intentId }),
		);

	const promptCapture = (intentId: string) =>
		postLedgerGroup(
			kit.adapter,
			paymentCapturedPosting({
				...KES_MPESA,
				amount: 1_000,
				sourceId: stripPrefix(intentId),
			}),
		);

	test("a prompt capture after a paybill capture of one intent collides on the unique key", async () => {
		const intent = await createIntent();
		await paybillCapture(intent.id);
		await expect(promptCapture(intent.id)).rejects.toThrow();
	});

	test("a paybill capture after a prompt capture of one intent collides on the unique key", async () => {
		const intent = await createIntent();
		await promptCapture(intent.id);
		await expect(paybillCapture(intent.id)).rejects.toThrow();
	});

	test("stores a paybill capture under the bare intent id", async () => {
		const intent = await createIntent();
		const [entry] = await paybillCapture(intent.id);
		expect(entry?.source_id).toBe(stripPrefix(intent.id));
	});

	test("flags a capture left under the prefixed id for review", async () => {
		const intent = await createIntent();
		await promptCapture(intent.id);
		await kit.unguardedQuery(
			["ledger_entries"],
			"insert into ledger_entries (id, entry_group_id, account, direction, amount, currency, source_type, source_id, provider) values ($1, $2, $3, $4, $5, $6, 'payment_intent', $7, 'DARAJA')",
			[
				randomUUID(),
				randomUUID(),
				LedgerAccount.PROVIDER_CLEARING,
				LedgerDirection.DEBIT,
				1_000,
				Currency.KES,
				intent.id,
			],
		);

		const violations = await checkLedgerConservation(kit.adapter);

		expect(violations).toContainEqual(
			expect.objectContaining({
				invariant: "I11_CAPTURES_POSTED",
				evidence: {
					paymentIntentId: stripPrefix(intent.id),
					sourceId: intent.id,
				},
			}),
		);
	});
});
