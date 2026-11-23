import { randomUUID } from "node:crypto";

import { Currency, PaymentProviders } from "@senly/shared";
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
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { KES_MPESA } from "@/test-support/ledger-network";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"capture postings without a succeeded payment (real Postgres)",
	() => {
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

		test("reports a capture posting for a payment that never succeeded", async () => {
			const phone = "+254700300001";
			const customer = await kit.internalAdapter.createCustomer({
				email: `capture-${randomUUID()}@example.com`,
				first_name: "Otieno",
				phone_number: phone,
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: phone,
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			await postLedgerGroup(
				kit.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 1_000,
					sourceId: stripPrefix(intent.id),
				}),
			);

			const invariants = (await checkLedgerConservation(kit.adapter)).map(
				(violation) => violation.invariant,
			);

			expect(invariants).toContain("I11_CAPTURES_POSTED");
		});
	},
);
