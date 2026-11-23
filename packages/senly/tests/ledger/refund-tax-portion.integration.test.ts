import { randomUUID } from "node:crypto";

import {
	Currency,
	PaymentIntentStatus,
	PaymentProviders,
	RefundStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	setDefaultTimeout,
} from "vitest";

import { runWithTransaction } from "@/core/context";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import {
	paymentCapturedPosting,
	refundSettledPosting,
} from "@/core/ledger/postings";
import { resolveRefundTaxPortion } from "@/core/payments/refund-ledger";
import { KES_MPESA, KES_DARAJA } from "@/test-support/ledger-network";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)("refund tax portion (real PostgreSQL)", () => {
	setDefaultTimeout(60_000);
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

	const seedCapture = async (capture: {
		amount: number;
		tax: number;
		settlementExcess?: number;
	}) => {
		const customer = await kit.internalAdapter.createCustomer({
			email: `refund-tax-${randomUUID()}@example.com`,
			first_name: "Ada",
			phone_number: "+254700000000",
		});
		const intent = await kit.internalAdapter.createPaymentIntent({
			amount: capture.amount,
			currency: Currency.KES,
			phone_number: "+254700000000",
			customer_id: customer.id,
			provider: PaymentProviders.DARAJA,
		});
		await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
			intent.id,
			[PaymentIntentStatus.REQUIRES_CONFIRMATION],
			{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
		);
		await postLedgerGroup(
			kit.adapter,
			paymentCapturedPosting({ ...KES_MPESA, ...capture, sourceId: intent.id }),
		);
		return { customer, intent };
	};

	const settleRefund = async (
		seeded: { customer: { id: string }; intent: { id: string } },
		amount: number,
	) => {
		const created = await kit.internalAdapter.createRefund({
			payment_intent_id: seeded.intent.id,
			customer_id: seeded.customer.id,
			amount,
			currency: Currency.KES,
			provider: PaymentProviders.DARAJA,
		});
		await kit.internalAdapter.updateRefundStatusIfCurrent(
			created.id,
			[RefundStatus.PENDING],
			{ status: RefundStatus.PROCESSING },
		);
		await runWithTransaction(kit.adapter, async () => {
			const refund = await kit.internalAdapter.updateRefundStatusIfCurrent(
				created.id,
				[RefundStatus.PROCESSING],
				{ status: RefundStatus.SUCCEEDED, succeeded_at: new Date() },
			);
			expect(refund).toBeTruthy();
			const tax = await resolveRefundTaxPortion(
				created,
				kit.internalAdapter,
				kit.adapter,
			);
			await postLedgerGroup(
				kit.adapter,
				refundSettledPosting({
					...KES_DARAJA,
					amount,
					tax,
					sourceId: created.id,
				}),
			);
		});
	};

	const balances = async () => {
		const { rows } = await kit.pool.query<{
			account: string;
			balance: string;
		}>(
			`select account,
			        sum(case when direction = 'CREDIT' then amount else -amount end)::text as balance
			   from ledger_entries
			  where account in ('VAT_PAYABLE', 'REVENUE')
			  group by account`,
		);
		const byAccount = new Map(
			rows.map((row) => [row.account, Number(row.balance)]),
		);
		return {
			vat: byAccount.get("VAT_PAYABLE") ?? 0,
			revenue: byAccount.get("REVENUE") ?? 0,
		};
	};

	test("full refund of a whole-shilling capture with a sub-shilling tax split drains VAT_PAYABLE and REVENUE to zero", async () => {
		const seeded = await seedCapture({ amount: 11700, tax: 1614 });

		await settleRefund(seeded, 11700);

		expect(await balances()).toEqual({ vat: 0, revenue: 0 });
	});

	test("the final refund drains VAT_PAYABLE after more than 100 prior refund legs", async () => {
		const seeded = await seedCapture({ amount: 11700, tax: 1608 });

		for (let index = 0; index < 40; index += 1) {
			await settleRefund(seeded, 100);
		}
		await settleRefund(seeded, 11700 - 4000);

		expect(await balances()).toEqual({ vat: 0, revenue: 0 });
	});
});
