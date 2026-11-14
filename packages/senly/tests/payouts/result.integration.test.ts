import { randomUUID } from "node:crypto";

import { PayoutStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { addPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import {
	handlePayoutResult,
	markPayoutResultExhausted,
} from "@/core/payouts/result";
import type { PayoutRecord } from "@/core/types/context";
import type { PayoutResultJobData } from "@/core/types/queues.interface";
import type { PayoutHarness } from "@/test-support/payout-harness";
import {
	API_VERSION,
	createPayoutHarness,
	feeLegs,
	PAYOUT_AMOUNT,
	settledLegs,
} from "@/test-support/payout-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const FEE = 2_500;

const meta = (payout: PayoutRecord) =>
	(payout.provider_metadata ?? {}) as Record<string, unknown>;

describe.skipIf(skip !== null)(
	"payout results (real PostgreSQL)",
	{ timeout: 60_000 },
	() => {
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

		const deliver = (job: PayoutResultJobData) =>
			handlePayoutResult(
				job,
				h.context,
				h.kit.internalAdapter,
				h.kit.adapter,
				API_VERSION,
			);

		const succeededPayout = async () => {
			const payout = await h.seedPayout({ conversationId: "AG_seeded" });
			await deliver(h.resultJob(payout));
			return h.reload(payout.id);
		};

		describe("a success Result", () => {
			test("settles a PROCESSING payout, books the ledger and emits payout.succeeded", async () => {
				h.setFee(() => FEE);
				const payout = await h.seedPayout();
				const job = h.resultJob(payout, {
					provider_transaction_id: "QGR1A2B3C4",
					receiver_party_public_name: "254712345678 - AKINYI OTIENO",
				});

				await deliver(job);

				const settled = await h.reload(payout.id);
				expect(settled.status).toBe(PayoutStatus.SUCCEEDED);
				expect(settled.succeeded_at).not.toBeNull();
				expect(settled.failed_at).toBeNull();
				expect(settled.last_error).toBeNull();
				expect(settled.provider_reference).toBe("QGR1A2B3C4");
				expect(settled.receiver_party_public_name).toBe(
					"254712345678 - AKINYI OTIENO",
				);
				expect(settled.fee).toBe(FEE);
				expect(meta(settled).payout_result).toMatchObject({
					source: "result",
					result_code: 0,
					transaction_id: "QGR1A2B3C4",
					paid_amount: PAYOUT_AMOUNT,
				});
				expect(await h.ledgerRows(payout.id)).toEqual([
					...settledLegs(PAYOUT_AMOUNT),
					...feeLegs(FEE),
				]);
				expect(await h.eventTypes(payout.id)).toEqual(["payout.succeeded"]);
				expect(await h.providerEventStatuses(job.provider_event_id)).toEqual([
					"processed",
				]);
				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});

			test("books no fee when no fee function is configured", async () => {
				const payout = await h.seedPayout();

				await deliver(h.resultJob(payout));

				const settled = await h.reload(payout.id);
				expect(settled.status).toBe(PayoutStatus.SUCCEEDED);
				expect(settled.fee).toBeNull();
				expect(await h.ledgerRows(payout.id)).toEqual(
					settledLegs(PAYOUT_AMOUNT),
				);
				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});

			test.each<[number, number | null]>([
				[0, 0],
				[12.5, null],
				[-1, null],
			])(
				"stores fee %s as %s and books no fee posting",
				async (configured, stored) => {
					h.setFee(() => configured);
					const payout = await h.seedPayout();

					await deliver(h.resultJob(payout));

					const settled = await h.reload(payout.id);
					expect(settled.status).toBe(PayoutStatus.SUCCEEDED);
					expect(settled.fee).toBe(stored);
					expect(await h.ledgerRows(payout.id)).toEqual(
						settledLegs(PAYOUT_AMOUNT),
					);
					expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
				},
			);

			test("settles a payout whose acknowledgement was recorded", async () => {
				const payout = await h.seedPayout({
					conversationId: "AG_acknowledged",
					providerMetadata: { payout_requested_at_ms: Date.now() - 5_000 },
				});

				await deliver(h.resultJob(payout));

				const settled = await h.reload(payout.id);
				expect(settled.status).toBe(PayoutStatus.SUCCEEDED);
				expect(settled.conversation_id).toBe("AG_acknowledged");
				expect(await h.ledgerRows(payout.id)).toEqual(
					settledLegs(PAYOUT_AMOUNT),
				);
			});

			test("settles a payout already flagged for reconciliation", async () => {
				const payout = await h.seedPayout({
					conversationId: "AG_acknowledged",
					providerMetadata: {
						reconciliation: {
							pending: true,
							reason: "payout_result_not_received",
						},
					},
				});

				await deliver(h.resultJob(payout));

				expect((await h.reload(payout.id)).status).toBe(PayoutStatus.SUCCEEDED);
				expect(await h.ledgerRows(payout.id)).toHaveLength(2);
			});

			test("settles a payout held as outcome_unknown", async () => {
				const payout = await h.seedPayout({
					providerMetadata: {
						payout_requested_at_ms: Date.now() - 5_000,
						initiation_outcome: "unknown",
					},
				});

				await deliver(h.resultJob(payout));

				expect((await h.reload(payout.id)).status).toBe(PayoutStatus.SUCCEEDED);
			});

			test("settles a payout when the Result carries no paid amount", async () => {
				const payout = await h.seedPayout();

				await deliver(h.resultJob(payout, { paid_amount: undefined }));

				expect((await h.reload(payout.id)).status).toBe(PayoutStatus.SUCCEEDED);
				expect(await h.ledgerRows(payout.id)).toHaveLength(2);
			});

			test("keeps the receiver name empty when the Result has none", async () => {
				const payout = await h.seedPayout();

				await deliver(
					h.resultJob(payout, { receiver_party_public_name: undefined }),
				);

				const settled = await h.reload(payout.id);
				expect(settled.status).toBe(PayoutStatus.SUCCEEDED);
				expect(settled.receiver_party_public_name).toBeNull();
			});
		});

		describe("a duplicate or concurrent delivery", () => {
			test("ignores a redelivery of the same provider event and posts once", async () => {
				h.setFee(() => FEE);
				const payout = await h.seedPayout();
				const job = h.resultJob(payout);

				await deliver(job);
				await deliver(job);

				expect(await h.ledgerRows(payout.id)).toHaveLength(4);
				expect(await h.eventTypes(payout.id)).toEqual(["payout.succeeded"]);
				expect(await h.providerEventStatuses(job.provider_event_id)).toEqual([
					"processed",
				]);
				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});

			test("settles once when the same provider event is delivered twice at the same time", async () => {
				h.setFee(() => FEE);
				const payout = await h.seedPayout();
				const job = h.resultJob(payout);

				await Promise.all([deliver(job), deliver(job)]);

				expect((await h.reload(payout.id)).status).toBe(PayoutStatus.SUCCEEDED);
				expect(await h.ledgerRows(payout.id)).toHaveLength(4);
				expect(await h.eventTypes(payout.id)).toEqual(["payout.succeeded"]);
			});

			test("settles once when a Result and a Transaction Status result arrive at the same time", async () => {
				h.setFee(() => FEE);
				const payout = await h.seedPayout();

				await Promise.all([
					deliver(h.resultJob(payout)),
					deliver(h.resultJob(payout, { source: "status" })),
				]);

				const settled = await h.reload(payout.id);
				expect(settled.status).toBe(PayoutStatus.SUCCEEDED);
				expect(await h.ledgerRows(payout.id)).toEqual([
					...settledLegs(PAYOUT_AMOUNT),
					...feeLegs(FEE),
				]);
				expect(await h.eventTypes(payout.id)).toEqual(["payout.succeeded"]);
				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});

			test("ignores a second success with a new event id after the payout succeeded", async () => {
				const settled = await succeededPayout();
				const second = h.resultJob(settled);

				await deliver(second);

				expect(await h.ledgerRows(settled.id)).toHaveLength(2);
				expect(await h.eventTypes(settled.id)).toEqual(["payout.succeeded"]);
				expect(await h.providerEventStatuses(second.provider_event_id)).toEqual(
					["ignored"],
				);
			});
		});

		describe("a failure Result", () => {
			test.each([
				["2001", "payout_initiator_rejected"],
				["1", "payout_insufficient_balance"],
				["2040", "payout_recipient_rejected"],
			])(
				"fails a PROCESSING payout with the mapped error for result code %s",
				async (resultCode, expectedCode) => {
					const payout = await h.seedPayout({
						conversationId: "AG_acknowledged",
					});
					const job = h.resultJob(payout, {
						result_code: resultCode,
						result_description: "The initiator information is invalid.",
						provider_transaction_id: undefined,
						paid_amount: undefined,
					});

					await deliver(job);

					const failed = await h.reload(payout.id);
					expect(failed.status).toBe(PayoutStatus.FAILED);
					expect(failed.failed_at).not.toBeNull();
					expect(failed.succeeded_at).toBeNull();
					expect(failed.fee).toBeNull();
					expect(failed.last_error).toMatchObject({
						code: expectedCode,
						provider_code: resultCode,
					});
					expect(meta(failed).payout_result).toMatchObject({
						source: "result",
						result_code: resultCode,
					});
					expect(await h.ledgerRows(payout.id)).toEqual([]);
					expect(await h.eventTypes(payout.id)).toEqual(["payout.failed"]);
					expect(await h.providerEventStatuses(job.provider_event_id)).toEqual([
						"processed",
					]);
					expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
				},
			);

			test("fails a payout from a Transaction Status result that reports Failed", async () => {
				const payout = await h.seedPayout({
					conversationId: "AG_acknowledged",
				});

				await deliver(
					h.resultJob(payout, {
						source: "status",
						result_code: "Failed",
						paid_amount: undefined,
					}),
				);

				const failed = await h.reload(payout.id);
				expect(failed.status).toBe(PayoutStatus.FAILED);
				expect(failed.last_error?.provider_code).toBe("Failed");
				expect(meta(failed).payout_result).toMatchObject({ source: "status" });
				expect(await h.ledgerRows(payout.id)).toEqual([]);
				expect(await h.eventTypes(payout.id)).toEqual(["payout.failed"]);
			});

			test("ignores a failure Result for a payout that was canceled", async () => {
				const payout = await h.seedPayout({ status: "CANCELED" });
				const job = h.resultJob(payout, { result_code: "2001" });

				await deliver(job);

				const unchanged = await h.reload(payout.id);
				expect(unchanged.status).toBe(PayoutStatus.CANCELED);
				expect(unchanged.failed_at).toBeNull();
				expect(unchanged.last_error).toBeNull();
				expect(await h.eventTypes(payout.id)).toEqual([]);
				expect(await h.providerEventStatuses(job.provider_event_id)).toEqual([
					"ignored",
				]);
			});

			test("ignores a failure Result for a payout that succeeded", async () => {
				const settled = await succeededPayout();
				const job = h.resultJob(settled, { result_code: "2001" });

				await deliver(job);

				const unchanged = await h.reload(settled.id);
				expect(unchanged.status).toBe(PayoutStatus.SUCCEEDED);
				expect(unchanged.failed_at).toBeNull();
				expect(unchanged.last_error).toBeNull();
				expect(await h.ledgerRows(settled.id)).toHaveLength(2);
				expect(await h.eventTypes(settled.id)).toEqual(["payout.succeeded"]);
			});

			test("ignores a second failure Result for a payout that already failed", async () => {
				const payout = await h.seedPayout();
				await deliver(h.resultJob(payout, { result_code: "2001" }));

				await deliver(h.resultJob(payout, { result_code: "1" }));

				const failed = await h.reload(payout.id);
				expect(failed.last_error?.code).toBe("payout_initiator_rejected");
				expect(await h.eventTypes(payout.id)).toEqual(["payout.failed"]);
			});
		});

		describe("a late success", () => {
			test("settles a payout that failed, clears the error and books the ledger", async () => {
				h.setFee(() => FEE);
				const payout = await h.seedPayout({
					conversationId: "AG_acknowledged",
				});
				await deliver(h.resultJob(payout, { result_code: "2001" }));

				await deliver(h.resultJob(payout, { source: "status" }));

				const settled = await h.reload(payout.id);
				expect(settled.status).toBe(PayoutStatus.SUCCEEDED);
				expect(settled.succeeded_at).not.toBeNull();
				expect(settled.failed_at).toBeNull();
				expect(settled.last_error).toBeNull();
				expect(await h.ledgerRows(payout.id)).toEqual([
					...settledLegs(PAYOUT_AMOUNT),
					...feeLegs(FEE),
				]);
				expect(await h.eventTypes(payout.id)).toEqual([
					"payout.failed",
					"payout.succeeded",
				]);
				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});

			test("keeps a canceled payout CANCELED, books the ledger and asks for review", async () => {
				h.setFee(() => FEE);
				const payout = await h.seedPayout({ status: "CANCELED" });
				const job = h.resultJob(payout);

				await deliver(job);

				const canceled = await h.reload(payout.id);
				expect(canceled.status).toBe(PayoutStatus.CANCELED);
				expect(canceled.canceled_at).not.toBeNull();
				expect(canceled.succeeded_at).not.toBeNull();
				expect(canceled.fee).toBe(FEE);
				expect(canceled.last_error?.code).toBe("payout_late_success");
				expect(meta(canceled).reconciliation).toMatchObject({
					pending: true,
					reason: "payout_succeeded_after_cancel",
				});
				expect(await h.ledgerRows(payout.id)).toEqual([
					...settledLegs(PAYOUT_AMOUNT),
					...feeLegs(FEE),
				]);
				expect(await h.eventTypes(payout.id)).toEqual([
					"payout.review_required",
				]);
				const [review] = await h.reviewEvents(payout.id);
				expect(review?.data.review).toEqual({
					reason: "payout_succeeded_after_cancel",
					payout_amount: PAYOUT_AMOUNT,
					paid_amount: PAYOUT_AMOUNT,
				});
				expect(await h.providerEventStatuses(job.provider_event_id)).toEqual([
					"processed",
				]);
				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});

			test("posts nothing more when a second success reaches a payout canceled before it was paid", async () => {
				const payout = await h.seedPayout({ status: "CANCELED" });
				await deliver(h.resultJob(payout));
				const first = await h.reload(payout.id);
				const second = h.resultJob(payout, { source: "status" });

				await deliver(second);

				const unchanged = await h.reload(payout.id);
				expect(unchanged.status).toBe(PayoutStatus.CANCELED);
				expect(unchanged.succeeded_at).toBe(first.succeeded_at);
				expect(await h.ledgerRows(payout.id)).toEqual(
					settledLegs(PAYOUT_AMOUNT),
				);
				expect(await h.eventTypes(payout.id)).toEqual([
					"payout.review_required",
				]);
				expect(await h.providerEventStatuses(second.provider_event_id)).toEqual(
					[],
				);
				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});
		});

		describe("an amount mismatch", () => {
			test("flags a PROCESSING payout for review, books nothing and keeps the status", async () => {
				const payout = await h.seedPayout({
					conversationId: "AG_acknowledged",
				});
				const job = h.resultJob(payout, { paid_amount: 40_000 });

				await deliver(job);

				const flagged = await h.reload(payout.id);
				expect(flagged.status).toBe(PayoutStatus.PROCESSING);
				expect(flagged.succeeded_at).toBeNull();
				expect(flagged.fee).toBeNull();
				expect(flagged.last_error?.code).toBe("payout_amount_mismatch");
				expect(meta(flagged).reconciliation).toMatchObject({
					pending: true,
					reason: "payout_amount_mismatch",
				});
				expect(meta(flagged).payout_result).toMatchObject({
					paid_amount: 40_000,
				});
				expect(await h.ledgerRows(payout.id)).toEqual([]);
				expect(await h.eventTypes(payout.id)).toEqual([
					"payout.review_required",
				]);
				const [review] = await h.reviewEvents(payout.id);
				expect(review?.data.review).toEqual({
					reason: "payout_amount_mismatch",
					payout_amount: PAYOUT_AMOUNT,
					paid_amount: 40_000,
				});
				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});

			test("keeps a FAILED payout FAILED when a late success reports another amount", async () => {
				const payout = await h.seedPayout();
				await deliver(h.resultJob(payout, { result_code: "2001" }));

				await deliver(
					h.resultJob(payout, { paid_amount: PAYOUT_AMOUNT + 100 }),
				);

				const flagged = await h.reload(payout.id);
				expect(flagged.status).toBe(PayoutStatus.FAILED);
				expect(flagged.succeeded_at).toBeNull();
				expect(flagged.last_error?.code).toBe("payout_amount_mismatch");
				expect(await h.ledgerRows(payout.id)).toEqual([]);
				expect(await h.eventTypes(payout.id)).toEqual([
					"payout.failed",
					"payout.review_required",
				]);
			});

			test("keeps a CANCELED payout CANCELED and books nothing when a late success reports another amount", async () => {
				const payout = await h.seedPayout({ status: "CANCELED" });

				await deliver(h.resultJob(payout, { paid_amount: 100 }));

				const flagged = await h.reload(payout.id);
				expect(flagged.status).toBe(PayoutStatus.CANCELED);
				expect(flagged.succeeded_at).toBeNull();
				expect(flagged.last_error?.code).toBe("payout_amount_mismatch");
				expect(await h.ledgerRows(payout.id)).toEqual([]);
				expect(await checkLedgerConservation(h.kit.adapter)).toEqual([]);
			});
		});

		describe("a Transaction Status result", () => {
			test("settles a payout from a completed status", async () => {
				h.setFee(() => FEE);
				const payout = await h.seedPayout({
					conversationId: "AG_acknowledged",
					providerMetadata: {
						reconciliation: {
							pending: true,
							reason: "payout_result_not_received",
							status_query_initiated: true,
						},
					},
				});

				await deliver(h.resultJob(payout, { source: "status" }));

				const settled = await h.reload(payout.id);
				expect(settled.status).toBe(PayoutStatus.SUCCEEDED);
				expect(meta(settled).payout_result).toMatchObject({ source: "status" });
				expect(await h.ledgerRows(payout.id)).toEqual([
					...settledLegs(PAYOUT_AMOUNT),
					...feeLegs(FEE),
				]);
				expect(await h.eventTypes(payout.id)).toEqual(["payout.succeeded"]);
			});
		});

		describe("a Result that cannot be applied", () => {
			test("rejects a job for a payout that does not exist", async () => {
				const job = h.resultJob({
					id: addPrefix("payouts", randomUUID()),
					amount: PAYOUT_AMOUNT,
				});

				await expect(deliver(job)).rejects.toThrow(/not found/);
				expect(await h.providerEventStatuses(job.provider_event_id)).toEqual(
					[],
				);
			});

			test.each([
				["a success", 0],
				["a failure", "2001"],
			])(
				"ignores %s Result for a payout that was never sent",
				async (_label, resultCode) => {
					const payout = await h.seedPayout({ status: "PENDING" });
					const job = h.resultJob(payout, { result_code: resultCode });

					await deliver(job);

					const unchanged = await h.reload(payout.id);
					expect(unchanged.status).toBe(PayoutStatus.PENDING);
					expect(unchanged.succeeded_at).toBeNull();
					expect(unchanged.failed_at).toBeNull();
					expect(await h.ledgerRows(payout.id)).toEqual([]);
					expect(await h.eventTypes(payout.id)).toEqual([]);
					expect(await h.providerEventStatuses(job.provider_event_id)).toEqual([
						"ignored",
					]);
				},
			);
		});

		describe("an exhausted Result job", () => {
			const exhaust = (payoutId: string, eventId: string) =>
				markPayoutResultExhausted(
					h.kit.internalAdapter,
					h.kit.adapter,
					payoutId,
					eventId,
				);

			test("flags a PROCESSING payout for reconciliation without changing its status", async () => {
				const payout = await h.seedPayout({
					conversationId: "AG_acknowledged",
				});

				await exhaust(payout.id, "evt_exhausted");

				const flagged = await h.reload(payout.id);
				expect(flagged.status).toBe(PayoutStatus.PROCESSING);
				expect(flagged.last_error?.code).toBe("payout_result_unapplied");
				expect(meta(flagged)).toMatchObject({
					exhausted_result_event_id: "evt_exhausted",
					reconciliation: { pending: true, reason: "payout_result_unapplied" },
				});
				expect(await h.ledgerRows(payout.id)).toEqual([]);
			});

			test.each(["FAILED", "CANCELED", "PENDING"] as const)(
				"leaves a %s payout untouched",
				async (status) => {
					const payout = await h.seedPayout({ status });

					await exhaust(payout.id, "evt_exhausted");

					const unchanged = await h.reload(payout.id);
					expect(unchanged.status).toBe(status);
					expect(unchanged.last_error).toBeNull();
					expect(meta(unchanged).exhausted_result_event_id).toBeUndefined();
				},
			);

			test("leaves a succeeded payout untouched", async () => {
				const settled = await succeededPayout();

				await exhaust(settled.id, "evt_exhausted");

				const unchanged = await h.reload(settled.id);
				expect(unchanged.status).toBe(PayoutStatus.SUCCEEDED);
				expect(unchanged.last_error).toBeNull();
			});
		});
	},
);
