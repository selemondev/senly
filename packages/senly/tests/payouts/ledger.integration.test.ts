import { setDefaultTimeout } from "bun:test";

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { violatesConstraint } from "@/core/idempotency";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { payoutFeePosting } from "@/core/ledger/postings";
import { postSettledPayout } from "@/core/payouts/payout-ledger";
import type { PayoutRecord } from "@/core/types/context";
import { KES_DARAJA, KES_MPESA } from "@/test-support/ledger-network";
import type { PayoutHarness } from "@/test-support/payout-harness";
import {
	createPayoutHarness,
	feeLegs,
	PAYOUT_AMOUNT,
	settledLegs,
} from "@/test-support/payout-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const FEE = 2_500;

const B2C_UTILITY_ONCE_ONLY_INDEX = "ledger_entries_source_b2c_utility_idx";

describe.skipIf(skip !== null)(
	"payout ledger postings (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let h: PayoutHarness;

		beforeAll(async () => {
			h = await createPayoutHarness();
		}, 120_000);

		afterAll(async () => {
			await h?.teardown();
		});

		beforeEach(async () => {
			await h.resetState();
		}, 60_000);

		const markPaid = async (
			payout: PayoutRecord,
			paid: { fee: number | null; status?: "SUCCEEDED" | "CANCELED" },
		) => {
			const status = paid.status ?? "SUCCEEDED";
			await h.kit.pool.query(
				`update payouts set status = $2::payout_status, succeeded_at = now(),
				   fee = $3, canceled_at = $4 where id = $1`,
				[
					stripPrefix(payout.id),
					status,
					paid.fee,
					status === "CANCELED" ? new Date() : null,
				],
			);
		};

		const post = (payout: PayoutRecord, fee: number | null = null) =>
			postSettledPayout(h.kit.adapter, {
				...KES_DARAJA,
				id: payout.id,
				amount: payout.amount,
				fee,
			});

		const invariants = async () =>
			(await checkLedgerConservation(h.kit.adapter)).map(
				(violation) => violation.invariant,
			);

		describe("postSettledPayout", () => {
			test("debits PAYOUTS_PAYABLE and credits PROVIDER_PAYOUT_FLOAT for the payout amount", async () => {
				const payout = await h.seedPayout();

				await post(payout);

				expect(await h.ledgerRows(payout.id)).toEqual(
					settledLegs(PAYOUT_AMOUNT),
				);
			});

			test("books the fee as a second group that debits PROVIDER_FEES and credits PROVIDER_PAYOUT_FLOAT", async () => {
				const payout = await h.seedPayout();

				await post(payout, FEE);

				expect(await h.ledgerRows(payout.id)).toEqual([
					...settledLegs(PAYOUT_AMOUNT),
					...feeLegs(FEE),
				]);
			});

			test.each([null, 0])(
				"books no fee group for a fee of %s",
				async (fee) => {
					const payout = await h.seedPayout();

					await post(payout, fee);

					expect(await h.ledgerRows(payout.id)).toEqual(
						settledLegs(PAYOUT_AMOUNT),
					);
				},
			);

			test("books two payouts independently", async () => {
				const first = await h.seedPayout();
				const second = await h.seedPayout({ amount: 120_000 });

				await post(first, FEE);
				await post(second);

				expect(await h.ledgerRows(first.id)).toEqual([
					...settledLegs(PAYOUT_AMOUNT),
					...feeLegs(FEE),
				]);
				expect(await h.ledgerRows(second.id)).toEqual(settledLegs(120_000));
			});

			test("refuses a second posting for the same payout and keeps the first", async () => {
				const payout = await h.seedPayout();
				await post(payout, FEE);

				const error = await post(payout, FEE).then(
					() => null,
					(cause: unknown) => cause,
				);

				expect(violatesConstraint(error, B2C_UTILITY_ONCE_ONLY_INDEX)).toBe(
					true,
				);
				expect(await h.ledgerRows(payout.id)).toEqual([
					...settledLegs(PAYOUT_AMOUNT),
					...feeLegs(FEE),
				]);
			});

			test("refuses a second fee posting for the same payout", async () => {
				const payout = await h.seedPayout();
				await postLedgerGroup(
					h.kit.adapter,
					payoutFeePosting({ ...KES_MPESA, amount: FEE, sourceId: payout.id }),
				);

				const error = await postLedgerGroup(
					h.kit.adapter,
					payoutFeePosting({ ...KES_MPESA, amount: FEE, sourceId: payout.id }),
				).then(
					() => null,
					(cause: unknown) => cause,
				);

				expect(violatesConstraint(error, B2C_UTILITY_ONCE_ONLY_INDEX)).toBe(
					true,
				);
				expect(await h.ledgerRows(payout.id)).toEqual(feeLegs(FEE));
			});

			test("refuses to post a payout of zero", async () => {
				const payout = await h.seedPayout();

				await expect(
					postSettledPayout(h.kit.adapter, {
						...KES_DARAJA,
						id: payout.id,
						amount: 0,
						fee: null,
					}),
				).rejects.toThrow();

				expect(await h.ledgerRows(payout.id)).toEqual([]);
			});
		});

		describe("checkLedgerConservation", () => {
			test("reports nothing for a settled payout without a fee", async () => {
				const payout = await h.seedPayout();
				await markPaid(payout, { fee: null });
				await post(payout);

				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});

			test("reports nothing for a settled payout with a fee", async () => {
				const payout = await h.seedPayout();
				await markPaid(payout, { fee: FEE });
				await post(payout, FEE);

				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});

			test("reports nothing for several settled payouts with and without fees", async () => {
				const withFee = await h.seedPayout();
				const withoutFee = await h.seedPayout({ amount: 120_000 });
				const zeroFee = await h.seedPayout({ amount: 30_000 });
				await markPaid(withFee, { fee: FEE });
				await markPaid(withoutFee, { fee: null });
				await markPaid(zeroFee, { fee: 0 });
				await post(withFee, FEE);
				await post(withoutFee);
				await post(zeroFee, 0);

				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});

			test("reports nothing for a canceled payout that was paid late and posted", async () => {
				const payout = await h.seedPayout({ status: "CANCELED" });
				await markPaid(payout, { fee: FEE, status: "CANCELED" });
				await post(payout, FEE);

				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});

			test("reports nothing for payouts that were never paid", async () => {
				await h.seedPayout();
				await h.seedPayout({ status: "FAILED" });
				await h.seedPayout({ status: "CANCELED" });

				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});

			test("reports I15 when a payout has succeeded_at but no posting", async () => {
				const payout = await h.seedPayout();
				await markPaid(payout, { fee: null });

				const violations = await checkLedgerConservation(h.kit.adapter);

				expect(violations.map((violation) => violation.invariant)).toEqual([
					"I15_PAYOUTS_POSTED",
				]);
				expect(violations[0]).toMatchObject({
					severity: "CRITICAL",
					evidence: { paidOperational: PAYOUT_AMOUNT, paidPosted: 0 },
				});
			});

			test("reports I15 when a payout is posted without having been paid", async () => {
				const payout = await h.seedPayout();
				await post(payout);

				const violations = await checkLedgerConservation(h.kit.adapter);

				expect(violations.map((violation) => violation.invariant)).toEqual([
					"I15_PAYOUTS_POSTED",
				]);
				expect(violations[0]?.evidence).toMatchObject({
					paidOperational: 0,
					paidPosted: PAYOUT_AMOUNT,
				});
			});

			test("reports I15 when the posted amount differs from the paid amount", async () => {
				const payout = await h.seedPayout();
				await markPaid(payout, { fee: null });
				await postSettledPayout(h.kit.adapter, {
					...KES_DARAJA,
					id: payout.id,
					amount: 40_000,
					fee: null,
				});

				const violations = await checkLedgerConservation(h.kit.adapter);

				expect(violations.map((violation) => violation.invariant)).toEqual([
					"I15_PAYOUTS_POSTED",
				]);
				expect(violations[0]?.evidence).toMatchObject({
					paidOperational: PAYOUT_AMOUNT,
					paidPosted: 40_000,
				});
			});

			test("reports I16 when a payout records a fee that was never posted", async () => {
				const payout = await h.seedPayout();
				await markPaid(payout, { fee: FEE });
				await post(payout);

				const violations = await checkLedgerConservation(h.kit.adapter);

				expect(violations.map((violation) => violation.invariant)).toEqual([
					"I16_PAYOUT_FEES_POSTED",
				]);
				expect(violations[0]).toMatchObject({
					severity: "CRITICAL",
					evidence: { feesOperational: FEE, feesPosted: 0 },
				});
			});

			test("reports I16 when a fee is posted for a payout that records none", async () => {
				const payout = await h.seedPayout();
				await markPaid(payout, { fee: null });
				await post(payout, FEE);

				expect(await invariants()).toEqual(["I16_PAYOUT_FEES_POSTED"]);
			});

			test("reports I15 and I16 together when a paid payout with a fee has no postings", async () => {
				const payout = await h.seedPayout();
				await markPaid(payout, { fee: FEE });

				expect(await invariants()).toEqual([
					"I15_PAYOUTS_POSTED",
					"I16_PAYOUT_FEES_POSTED",
				]);
			});
		});
	},
);
