import { setDefaultTimeout } from "bun:test";

import { ProviderRequestStatus } from "@senly/machines";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { handlePayoutSend } from "@/core/queue/workers/neutral-payouts";
import {
	API_VERSION,
	createPayoutHarness,
	type PayoutHarness,
	PAYOUT_AMOUNT,
	PAYOUT_PHONE,
} from "@/test-support/payout-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"configured payout sends (real PostgreSQL)",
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
		const start = () =>
			h.seedPayout({ sendStatus: ProviderRequestStatus.NOT_SENT });
		const send = (id: string) =>
			handlePayoutSend(
				{ payout_id: id },
				{
					context: h.context,
					internalAdapter: h.kit.internalAdapter,
					adapter: h.kit.adapter,
					queues: h.queues,
					apiVersion: API_VERSION,
				},
			);
		test("concurrent and repeated workers send the original amount, recipient and reference once", async () => {
			const p = await start();
			await Promise.all([send(p.id), send(p.id)]);
			await send(p.id);
			expect(h.send).toHaveBeenCalledTimes(1);
			expect(h.send.mock.calls[0]?.[0]).toMatchObject({
				reference: p.originator_conversation_id,
				idempotencyKey: p.originator_conversation_id,
				money: { currency: "KES", amount: PAYOUT_AMOUNT },
				destination: PAYOUT_PHONE,
			});
			expect(await h.reload(p.id)).toMatchObject({
				status: "PROCESSING",
				conversation_id: "remote",
			});
		});

		test("a stale send job cannot repeat a payout with an acknowledgement, a prior send timestamp or an operator hold", async () => {
			const acknowledged = await h.seedPayout({
				sendStatus: ProviderRequestStatus.NOT_SENT,
				conversationId: "accepted",
			});
			const dispatched = await start();
			await h.kit.pool.query("update payouts set sent_at=now() where id=$1", [
				stripPrefix(dispatched.id),
			]);
			const held = await h.seedPayout({
				sendStatus: ProviderRequestStatus.NOT_SENT,
				providerMetadata: { reconciliation: { pending: true } },
			});
			for (const row of [acknowledged, dispatched, held]) await send(row.id);
			expect(h.send).not.toHaveBeenCalled();
			expect((await h.reload(acknowledged.id)).conversation_id).toBe(
				"accepted",
			);
		});
		test("a saved provider acknowledgement survives reset send columns without another transfer", async () => {
			const p = await start();
			h.send.mockResolvedValueOnce({
				type: "started",
				providerReference: "already-accepted",
				evidence: "signed-acceptance",
			});
			await send(p.id);
			await h.kit.pool.query(
				"update payouts set conversation_id=null,sent_at=null,send_status='not_sent' where id=$1",
				[stripPrefix(p.id)],
			);
			await send(p.id);
			expect(h.send).toHaveBeenCalledTimes(1);
		});
		test("a lost response holds the payout for verification without repeating the transfer", async () => {
			const p = await start();
			h.send.mockRejectedValueOnce(new Error("response lost"));
			await send(p.id);
			await send(p.id);
			expect(h.send).toHaveBeenCalledTimes(1);
			expect(
				await h.kit.internalAdapter.findPayoutSendState(p.id),
			).toMatchObject({ send_status: ProviderRequestStatus.OUTCOME_UNKNOWN });
			expect(await h.ledgerRows(p.id)).toEqual([]);
		});
		test("only a provider's explicit not-sent result releases the send claim", async () => {
			const p = await h.seedPayout({
				sendStatus: ProviderRequestStatus.NOT_SENT,
				providerMetadata: { review_reference: "review-1" },
			});
			h.send.mockResolvedValueOnce({
				type: "not_sent",
				reason: "request_not_sent",
			});
			await send(p.id);
			expect(
				await h.kit.internalAdapter.findPayoutSendState(p.id),
			).toMatchObject({
				send_status: ProviderRequestStatus.NOT_SENT,
				sent_at: null,
			});
			expect((await h.reload(p.id)).provider_metadata).toEqual({
				review_reference: "review-1",
			});
			await send(p.id);
			expect(h.send).toHaveBeenCalledTimes(2);
			expect((await h.reload(p.id)).conversation_id).toBe("remote");
		});
	},
);
