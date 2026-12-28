import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ProviderRequestStatus } from "@senly/machines";
import { type Currency, PayoutStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { settleConfiguredPayout } from "@/core/payouts/result";
import type { PayoutRecord } from "@/core/types/context";
import {
	createPayoutHarness,
	type PayoutHarness,
	PAYOUT_AMOUNT,
	settledLegs,
	feeLegs,
} from "@/test-support/payout-harness";
import { bankErrors } from "@/test-support/payout-registry";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"configured payout settlement (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let h: PayoutHarness;
		beforeAll(async () => {
			h = await createPayoutHarness();
		}, 120000);
		afterAll(async () => {
			await h?.teardown();
		});
		beforeEach(async () => {
			await h.resetState();
		});
		const completed = new Date("2026-01-05T12:00:00Z");
		const success = (amount = PAYOUT_AMOUNT, currency: Currency = "KES") => ({
			kind: "succeeded" as const,
			receipt: "receipt",
			providerReference: "remote",
			money: { currency, amount },
			occurredAt: completed,
		});
		const failed = { kind: "failed" as const, error: bankErrors.refused() };
		const settle = async (payout: PayoutRecord) => {
			const state = await h.kit.internalAdapter.findPayoutSendState(payout.id);
			if (!state?.configured) throw new Error("Missing binding");
			const sealed = state.configured;
			return (
				result: Parameters<typeof settleConfiguredPayout>[4],
				eventId: string = randomUUID(),
			) =>
				settleConfiguredPayout(h.context, payout, sealed, "operating", result, {
					eventId,
					payloadHash: "hash-" + eventId,
					evidence: null,
				});
		};
		test("concurrent duplicate successes post one payout, one fee and one lifecycle event", async () => {
			const p = await h.seedPayout();
			h.setFee((value) => {
				expect(value).toEqual({ amount: PAYOUT_AMOUNT, currency: "KES" });
				return 2500;
			});
			const apply = await settle(p);
			await Promise.all([apply(success(), "same"), apply(success(), "same")]);
			await apply(success());
			await apply(failed);
			expect(await h.reload(p.id)).toMatchObject({
				status: PayoutStatus.SUCCEEDED,
				succeeded_at: completed.getTime() / 1000,
				provider_reference: "receipt",
				fee: 2500,
			});
			expect(await h.eventTypes(p.id)).toEqual(["payout.succeeded"]);
			expect(await h.providerEventStatuses("same")).toEqual(["processed"]);
			expect(await h.ledgerRows(p.id)).toEqual([
				...settledLegs(PAYOUT_AMOUNT),
				...feeLegs(2500),
			]);
			expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
		});
		test("verified rejection fails once and posts nothing", async () => {
			const p = await h.seedPayout();
			const apply = await settle(p);
			await Promise.all([apply(failed), apply(failed)]);
			expect((await h.reload(p.id)).status).toBe(PayoutStatus.FAILED);
			expect(await h.eventTypes(p.id)).toEqual(["payout.failed"]);
			expect(await h.ledgerRows(p.id)).toEqual([]);
		});
		test("foreign currency and amount mismatch hold funds for review", async () => {
			for (const result of [success(PAYOUT_AMOUNT, "USD"), success(2500)]) {
				const p = await h.seedPayout();
				await (
					await settle(p)
				)(result);
				expect(await h.reload(p.id)).toMatchObject({
					status: PayoutStatus.PROCESSING,
					provider_metadata: {
						reconciliation: { pending: true, reason: "payout_amount_mismatch" },
					},
				});
				expect(await h.eventTypes(p.id)).toEqual(["payout.review_required"]);
				expect(await h.ledgerRows(p.id)).toEqual([]);
			}
		});
		test("neither stale proof nor the result of a never-sent payout can move money", async () => {
			for (const p of [
				await h.seedPayout({ status: "CANCELED" }),
				await h.seedPayout({ status: "FAILED" }),
				await h.seedPayout({ sendStatus: ProviderRequestStatus.NOT_SENT }),
				await h.seedPayout({ sendStatus: ProviderRequestStatus.EXHAUSTED }),
			]) {
				await (
					await settle(p)
				)(success());
				expect((await h.reload(p.id)).status).toBe(p.status);
				expect(await h.eventTypes(p.id)).toEqual([]);
				expect(await h.ledgerRows(p.id)).toEqual([]);
			}
		});
	},
);
