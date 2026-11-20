import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import { PaymentProviders, PayoutStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { violatesConstraint } from "@/core/idempotency";
import {
	handlePayoutInitiation,
	markPayoutInitiationExhausted,
} from "@/core/payouts/initiation";
import { handlePayoutResult } from "@/core/payouts/result";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import { refuseDarajaRequests } from "@/core/providers/daraja/inactive-client";
import { markRequestNotSent } from "@/core/providers/daraja/initiation-outcome";
import { issuedRequestKey } from "@/core/providers/daraja/issued-requests";
import type { PayoutRecord } from "@/core/types/context";
import { createInactivePaymentRegistry } from "@/test-support/inactive-payment-registry";
import type { PayoutHarness } from "@/test-support/payout-harness";
import {
	ack,
	API_VERSION,
	b2cRefusal,
	breakerRefusal,
	createPayoutHarness,
	PAYOUT_AMOUNT,
	PAYOUT_PHONE,
} from "@/test-support/payout-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const meta = (payout: PayoutRecord) =>
	(payout.provider_metadata ?? {}) as Record<string, unknown>;

describe.skipIf(skip !== null)(
	"payout initiation (real PostgreSQL)",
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

		const initiate = (payoutId: string) =>
			handlePayoutInitiation(
				{
					payout_id: payoutId,
					provider: PaymentProviders.DARAJA,
					provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
				},
				h.context,
				h.kit.internalAdapter,
				h.kit.adapter,
				API_VERSION,
				h.breakers,
				h.darajaClientFor,
			);

		const settle = (payout: PayoutRecord, overrides = {}) =>
			handlePayoutResult(
				h.resultJob(payout, overrides),
				h.context,
				h.kit.internalAdapter,
				h.kit.adapter,
				API_VERSION,
			);

		const statusChecks = () =>
			h.jobs.filter((job) => job.name === "payout:status_check");

		describe("sending", () => {
			test("sends one B2C BusinessPayment with the committed originator id, amount and phone", async () => {
				const payout = await h.seedPayout();

				await initiate(payout.id);

				expect(h.client.b2cPayment).toHaveBeenCalledTimes(1);
				expect(h.client.b2cPayment).toHaveBeenCalledWith({
					originator_conversation_id: payout.originator_conversation_id,
					phone_number: PAYOUT_PHONE,
					amount: PAYOUT_AMOUNT,
					command_id: "BusinessPayment",
					remarks: "Payout",
				});
			});

			test("sends the payout description as the B2C remarks", async () => {
				const payout = await h.seedPayout({ description: "March salary" });

				await initiate(payout.id);

				expect(h.client.b2cPayment).toHaveBeenCalledWith(
					expect.objectContaining({ remarks: "March salary" }),
				);
			});

			test("records the conversation id and the acknowledgement on the payout", async () => {
				const payout = await h.seedPayout();
				const accepted = ack(payout);
				h.client.b2cPayment.mockResolvedValue(accepted);

				await initiate(payout.id);

				const sent = await h.reload(payout.id);
				expect(sent.status).toBe(PayoutStatus.PROCESSING);
				expect(sent.conversation_id).toBe(accepted.ConversationID);
				expect(sent.last_error).toBeNull();
				expect(sent.originator_conversation_id).toBe(
					payout.originator_conversation_id,
				);
				expect(meta(sent)).toMatchObject({
					payout_attempts: 1,
					payout_ack: {
						response_code: "0",
						response_description: accepted.ResponseDescription,
					},
				});
				expect(
					h.redisStore.get(issuedRequestKey(payout.originator_conversation_id)),
				).toEqual({
					kind: "b2c",
					conversation_id: accepted.ConversationID,
				});
			});

			test.each([
				PayoutStatus.PENDING,
				PayoutStatus.FAILED,
				PayoutStatus.CANCELED,
			] as const)("sends nothing for a %s payout", async (status) => {
				const payout = await h.seedPayout({ status });

				await initiate(payout.id);

				expect(h.client.b2cPayment).not.toHaveBeenCalled();
				const unchanged = await h.reload(payout.id);
				expect(unchanged.status).toBe(status);
				expect(unchanged.conversation_id).toBeNull();
			});

			test("sends nothing for a payout that already has a conversation id", async () => {
				const payout = await h.seedPayout({
					conversationId: "AG_existing",
					providerMetadata: { payout_requested_at_ms: Date.now() },
				});

				await initiate(payout.id);

				expect(h.client.b2cPayment).not.toHaveBeenCalled();
			});

			test("sends nothing when the job is retried while a request is outstanding", async () => {
				const payout = await h.seedPayout({
					providerMetadata: { payout_requested_at_ms: Date.now() - 1_000 },
				});

				await initiate(payout.id);

				expect(h.client.b2cPayment).not.toHaveBeenCalled();
				expect(statusChecks()).toHaveLength(0);
				const unchanged = await h.reload(payout.id);
				expect(unchanged.conversation_id).toBeNull();
				expect(unchanged.last_error).toBeNull();
			});

			test("sends once when two initiation jobs run at the same time", async () => {
				const payout = await h.seedPayout();

				await Promise.all([initiate(payout.id), initiate(payout.id)]);

				expect(h.client.b2cPayment).toHaveBeenCalledTimes(1);
				const sent = await h.reload(payout.id);
				expect(sent.conversation_id).not.toBeNull();
				expect(meta(sent).payout_attempts).toBe(1);
			});

			test("sends nothing from a second job while the first request is still in flight", async () => {
				const payout = await h.seedPayout();
				const entered = Promise.withResolvers<void>();
				const gate = Promise.withResolvers<void>();
				h.client.b2cPayment.mockImplementation(async (request) => {
					entered.resolve();
					await gate.promise;
					return ack(request);
				});

				const first = initiate(payout.id);
				await entered.promise;
				await initiate(payout.id);
				gate.resolve();
				await first;

				expect(h.client.b2cPayment).toHaveBeenCalledTimes(1);
				const sent = await h.reload(payout.id);
				expect(sent.conversation_id).not.toBeNull();
				expect(meta(sent).payout_attempts).toBe(1);
			});

			test("rejects a job for a payout that does not exist", async () => {
				await expect(
					initiate(addPrefix("payouts", randomUUID())),
				).rejects.toThrow(/not found/);
				expect(h.client.b2cPayment).not.toHaveBeenCalled();
			});
		});

		describe("an unknown outcome", () => {
			const causes: Array<[string, () => unknown]> = [
				[
					"an HTTP 503 answer",
					() => new ApiError("Daraja answered 503", "DARAJA_HTTP_ERROR", 503),
				],
				[
					"an aborted request",
					() =>
						Object.assign(new Error("This operation was aborted"), {
							name: "AbortError",
						}),
				],
				[
					"provider code 500.002.1001",
					() =>
						new ApiError(
							"Duplicate OriginatorConversationID",
							"duplicate_transaction",
							502,
							{ provider_code: "500.002.1001" },
						),
				],
			];

			test.each(causes)(
				"holds the payout as outcome_unknown and queues a status check after %s",
				async (_label, makeCause) => {
					const payout = await h.seedPayout();
					h.client.b2cPayment.mockRejectedValue(makeCause());

					await initiate(payout.id);

					const held = await h.reload(payout.id);
					expect(held.status).toBe(PayoutStatus.PROCESSING);
					expect(held.conversation_id).toBeNull();
					expect(held.last_error?.code).toBe("payout_outcome_unknown");
					expect(meta(held)).toMatchObject({
						initiation_outcome: "unknown",
						payout_attempts: 1,
					});
					expect(held.originator_conversation_id).toBe(
						payout.originator_conversation_id,
					);
					expect(statusChecks()).toEqual([
						expect.objectContaining({
							data: {
								type: "payout_status_check",
								data: { payout_id: payout.id },
							},
						}),
					]);
				},
			);

			test.each(causes)(
				"sends no second request when the job is retried after %s",
				async (_label, makeCause) => {
					const payout = await h.seedPayout();
					h.client.b2cPayment.mockRejectedValue(makeCause());

					await initiate(payout.id);
					await initiate(payout.id);

					expect(h.client.b2cPayment).toHaveBeenCalledTimes(1);
					const held = await h.reload(payout.id);
					expect(held.originator_conversation_id).toBe(
						payout.originator_conversation_id,
					);
					expect(meta(held).payout_attempts).toBe(1);
				},
			);

			test("settles a held payout when the Result arrives later", async () => {
				const payout = await h.seedPayout();
				h.client.b2cPayment.mockRejectedValue(new Error("socket hang up"));
				await initiate(payout.id);

				await settle(payout);

				const settled = await h.reload(payout.id);
				expect(settled.status).toBe(PayoutStatus.SUCCEEDED);
				expect(settled.last_error).toBeNull();
			});
		});

		describe("a definitive refusal", () => {
			test.each([
				["2001", "payout_initiator_rejected"],
				["1", "payout_insufficient_balance"],
			])(
				"fails the payout with the mapped error when M-PESA answers ResponseCode %s",
				async (responseCode, expectedCode) => {
					const payout = await h.seedPayout();
					h.client.b2cPayment.mockRejectedValue(b2cRefusal(responseCode));

					await initiate(payout.id);

					const failed = await h.reload(payout.id);
					expect(failed.status).toBe(PayoutStatus.FAILED);
					expect(failed.failed_at).not.toBeNull();
					expect(failed.conversation_id).toBeNull();
					expect(failed.last_error).toMatchObject({
						code: expectedCode,
						provider_code: responseCode,
					});
					expect(meta(failed).payout_requested_at_ms).toBeUndefined();
					expect(await h.eventTypes(payout.id)).toEqual(["payout.failed"]);
					expect(statusChecks()).toHaveLength(0);
				},
			);

			test("never retries a refused payout", async () => {
				const payout = await h.seedPayout();
				h.client.b2cPayment.mockRejectedValue(b2cRefusal("2001"));

				await initiate(payout.id);
				await initiate(payout.id);

				expect(h.client.b2cPayment).toHaveBeenCalledTimes(1);
				expect(await h.eventTypes(payout.id)).toEqual(["payout.failed"]);
				expect((await h.reload(payout.id)).status).toBe(PayoutStatus.FAILED);
			});
		});

		describe("a failure before the request left", () => {
			const releasedAndRetried = async (
				payout: PayoutRecord,
				cause: unknown,
			) => {
				h.client.b2cPayment.mockRejectedValueOnce(cause);
				await expect(initiate(payout.id)).rejects.toBe(cause);
				const released = await h.reload(payout.id);

				await initiate(payout.id);

				return { released, retried: await h.reload(payout.id) };
			};

			test("releases the claim and rethrows when the circuit breaker refuses the call", async () => {
				const payout = await h.seedPayout();
				const refusal = breakerRefusal();
				h.breakers.darajaFn.fire = async () => {
					throw refusal;
				};

				await expect(initiate(payout.id)).rejects.toBe(refusal);

				const released = await h.reload(payout.id);
				expect(h.client.b2cPayment).not.toHaveBeenCalled();
				expect(released.status).toBe(PayoutStatus.PROCESSING);
				expect(released.conversation_id).toBeNull();
				expect(released.last_error).toBeNull();
				expect(meta(released).payout_requested_at_ms).toBeUndefined();
				expect(meta(released).initiation_outcome).toBeUndefined();
				expect(statusChecks()).toHaveLength(0);

				h.breakers.darajaFn.fire = async (fn: () => Promise<unknown>) => fn();
				await initiate(payout.id);
				expect(h.client.b2cPayment).toHaveBeenCalledTimes(1);
				expect((await h.reload(payout.id)).conversation_id).not.toBeNull();
			});

			test("releases the claim and rethrows when the token fetch fails, then sends on the retry", async () => {
				const payout = await h.seedPayout();
				const cause = new ApiError(
					"Could not fetch a Daraja access token",
					"[TOKEN_FETCH_FAILURE]",
					502,
				);

				const { released, retried } = await releasedAndRetried(payout, cause);

				expect(released.status).toBe(PayoutStatus.PROCESSING);
				expect(released.conversation_id).toBeNull();
				expect(released.last_error?.code).toBe("payout_initiation_failed");
				expect(meta(released).payout_requested_at_ms).toBeUndefined();
				expect(meta(released).initiation_outcome).toBeUndefined();
				expect(statusChecks()).toHaveLength(0);
				expect(h.client.b2cPayment).toHaveBeenCalledTimes(2);
				expect(retried.conversation_id).not.toBeNull();
				expect(retried.last_error).toBeNull();
			});

			test("releases the claim and rethrows when no initiator is configured", async () => {
				const payout = await h.seedPayout();
				const cause = new Error(
					"Daraja B2C requires an initiator name and a security credential.",
				);
				markRequestNotSent(cause);

				const { released, retried } = await releasedAndRetried(payout, cause);

				expect(released.status).toBe(PayoutStatus.PROCESSING);
				expect(released.conversation_id).toBeNull();
				expect(meta(released).payout_requested_at_ms).toBeUndefined();
				expect(meta(released).initiation_outcome).toBeUndefined();
				expect(retried.conversation_id).not.toBeNull();
			});

			test("releases the claim and rethrows when M-PESA answers a retry-later 429", async () => {
				const payout = await h.seedPayout();
				const cause = new ApiError(
					"Too many requests",
					"DARAJA_HTTP_ERROR",
					429,
				);

				const { released, retried } = await releasedAndRetried(payout, cause);

				expect(released.status).toBe(PayoutStatus.PROCESSING);
				expect(meta(released).payout_requested_at_ms).toBeUndefined();
				expect(retried.conversation_id).not.toBeNull();
			});
		});

		describe("a Result before the acknowledgement", () => {
			test("settles the payout, and the late acknowledgement writes nothing to the frozen row", async () => {
				h.setFee(() => 1_100);
				const payout = await h.seedPayout();
				const lateAck = ack(payout);
				h.client.b2cPayment.mockImplementation(async () => {
					await settle(payout);
					return lateAck;
				});

				await initiate(payout.id);

				const settled = await h.reload(payout.id);
				expect(settled.status).toBe(PayoutStatus.SUCCEEDED);
				expect(settled.succeeded_at).not.toBeNull();
				expect(settled.conversation_id).toBeNull();
				expect(h.client.b2cPayment).toHaveBeenCalledTimes(1);
				expect(await h.ledgerRows(payout.id)).toHaveLength(4);
				expect(await h.eventTypes(payout.id)).toEqual(["payout.succeeded"]);
			});

			test("fails the payout from a failure Result, and the late acknowledgement only stores the conversation id", async () => {
				const payout = await h.seedPayout();
				const lateAck = ack(payout);
				h.client.b2cPayment.mockImplementation(async () => {
					await settle(payout, { result_code: "2001", paid_amount: undefined });
					return lateAck;
				});

				await initiate(payout.id);

				const failed = await h.reload(payout.id);
				expect(failed.status).toBe(PayoutStatus.FAILED);
				expect(failed.last_error?.code).toBe("payout_initiator_rejected");
				expect(failed.conversation_id).toBe(lateAck.ConversationID);
				expect(await h.ledgerRows(payout.id)).toEqual([]);
			});
		});

		describe("the originator conversation id", () => {
			test("rejects a second payout that reuses an originator conversation id", async () => {
				const first = await h.seedPayout();

				const error = await h
					.seedPayout({
						originatorConversationId: first.originator_conversation_id,
					})
					.then(
						() => null,
						(cause: unknown) => cause,
					);

				expect(
					violatesConstraint(error, "payouts_originator_conversation_idx"),
				).toBe(true);
				const { rows } = await h.kit.pool.query(
					"select id from payouts where originator_conversation_id = $1",
					[first.originator_conversation_id],
				);
				expect(rows).toEqual([{ id: stripPrefix(first.id) }]);
			});
		});

		describe("an exhausted initiation job", () => {
			const exhaust = (
				payoutId: string,
				cause: unknown = new Error("stalled"),
			) =>
				markPayoutInitiationExhausted(
					h.context,
					h.kit.internalAdapter,
					h.kit.adapter,
					API_VERSION,
					payoutId,
					cause,
				);

			test("marks a payout whose request was claimed as outcome_unknown", async () => {
				const payout = await h.seedPayout({
					providerMetadata: { payout_requested_at_ms: Date.now() - 5_000 },
				});

				await exhaust(payout.id);

				const held = await h.reload(payout.id);
				expect(held.status).toBe(PayoutStatus.PROCESSING);
				expect(held.last_error?.code).toBe("payout_outcome_unknown");
				expect(meta(held).initiation_outcome).toBe("unknown");
				expect(await h.eventTypes(payout.id)).toEqual([]);
			});

			test("fails a payout whose request was never sent", async () => {
				const payout = await h.seedPayout();

				await exhaust(payout.id);

				const failed = await h.reload(payout.id);
				expect(failed.status).toBe(PayoutStatus.FAILED);
				expect(failed.failed_at).not.toBeNull();
				expect(failed.last_error?.code).toBe("payout_initiation_failed");
				expect(await h.eventTypes(payout.id)).toEqual(["payout.failed"]);
				expect(h.client.b2cPayment).not.toHaveBeenCalled();
			});

			test("fails an unsent payout with the mapped error when the cause is a provider refusal", async () => {
				const payout = await h.seedPayout();

				await exhaust(payout.id, b2cRefusal("2001"));

				const failed = await h.reload(payout.id);
				expect(failed.status).toBe(PayoutStatus.FAILED);
				expect(failed.last_error).toMatchObject({
					code: "payout_initiator_rejected",
					provider_code: "2001",
				});
			});

			test("fails a payout queued while M-PESA is inactive with payment_method_inactive, sends nothing and leaves the breaker closed", async () => {
				const payout = await h.seedPayout();
				const inactive = createInactivePaymentRegistry();
				// SAFETY: the harness client mocks only the methods the payout path calls, and the wrapper replaces b2cPayment before any call.
				const refusing = refuseDarajaRequests(h.client as never, () =>
					inactive.refusal(PaymentProviders.DARAJA, "operator"),
				);
				const breakers = createProviderCircuitBreakers();

				let cause: unknown = null;
				for (let attempt = 1; attempt <= 6; attempt += 1) {
					await handlePayoutInitiation(
						{
							payout_id: payout.id,
							provider: PaymentProviders.DARAJA,
							provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
						},
						h.context,
						h.kit.internalAdapter,
						h.kit.adapter,
						API_VERSION,
						breakers,
						() => refusing,
					).catch((error: unknown) => {
						cause = error;
					});
				}
				const { opened, closed } = breakers.darajaFn;
				breakers.darajaFn.shutdown();
				breakers.webhook.shutdown();
				await exhaust(payout.id, cause);

				const failed = await h.reload(payout.id);
				expect(cause).toMatchObject({ errorCode: "PAYMENT_METHOD_INACTIVE" });
				expect({ opened, closed }).toEqual({ opened: false, closed: true });
				expect(failed.status).toBe(PayoutStatus.FAILED);
				expect(failed.last_error?.code).toBe("payment_method_inactive");
				expect(h.client.b2cPayment).not.toHaveBeenCalled();
			});

			test("leaves an acknowledged payout untouched", async () => {
				const payout = await h.seedPayout({
					conversationId: "AG_acknowledged",
					providerMetadata: { payout_requested_at_ms: Date.now() - 5_000 },
				});

				await exhaust(payout.id);

				const unchanged = await h.reload(payout.id);
				expect(unchanged.status).toBe(PayoutStatus.PROCESSING);
				expect(unchanged.last_error).toBeNull();
				expect(meta(unchanged).initiation_outcome).toBeUndefined();
			});

			test.each([PayoutStatus.PENDING, PayoutStatus.CANCELED] as const)(
				"leaves a %s payout untouched",
				async (status) => {
					const payout = await h.seedPayout({ status });

					await exhaust(payout.id);

					const unchanged = await h.reload(payout.id);
					expect(unchanged.status).toBe(status);
					expect(unchanged.last_error).toBeNull();
					expect(await h.eventTypes(payout.id)).toEqual([]);
				},
			);
		});

		describe("an unreadable send state", () => {
			test("holds the payout and sends nothing", async () => {
				const payout = await h.seedPayout({
					providerMetadata: { payout_requested_at_ms: "soon" },
				});

				await initiate(payout.id);

				expect(h.client.b2cPayment).not.toHaveBeenCalled();
				const held = await h.reload(payout.id);
				expect(held.status).toBe(PayoutStatus.PROCESSING);
				expect(held.last_error?.code).toBe("send_state_unreadable");
				expect(held.conversation_id).toBeNull();
				expect(h.logged.error).toHaveLength(1);
			});

			test("logs the hold once when the job runs again", async () => {
				const payout = await h.seedPayout({
					providerMetadata: { payout_attempts: "two" },
				});

				await initiate(payout.id);
				await initiate(payout.id);

				expect(h.client.b2cPayment).not.toHaveBeenCalled();
				expect((await h.reload(payout.id)).last_error?.code).toBe(
					"send_state_unreadable",
				);
				expect(h.logged.error).toHaveLength(1);
			});
		});
	},
);
