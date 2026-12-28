import { ProviderRequestStatus } from "@senly/machines";
import {
	createProviderRegistry,
	type PaymentProvider,
	type RefundInput,
} from "@senly/provider";
import { daraja } from "@senly/provider/daraja";
import { describe, expect, test, vi } from "vitest";

import { createPaymentRegistry } from "@/core/payments/provider-registry";
import { inspectConfigured } from "@/core/providers/configured";
import { handlePayoutSend } from "@/core/queue/workers/neutral-payouts";
import { handleRefundSend } from "@/core/queue/workers/neutral-refunds";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";
import { createPayoutHarness } from "@/test-support/payout-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import { disconnected, promptJob } from "./configured-prompt";

test("a second worker leaves a disconnected prompt for reconciliation", async () => {
	const { send, attempt, pushes, context } = await promptJob({
		push: disconnected,
	});
	try {
		expect((await send()).status).toBe("outcome_unknown");
		expect((await send()).status).toBe("already_sent");
		expect(attempt.status).toBe("OUTCOME_UNKNOWN");
		expect(pushes).toHaveLength(1);
	} finally {
		vi.unstubAllGlobals();
		context.paymentRegistry.shutdown();
		await context.paymentRegistry.configured?.shutdown();
	}
});

describe.skipIf(refundUnavailable !== null)("configured refund sends", () => {
	const pay = darajaRefundFixture();

	test("a lost acknowledgement keeps the refund claim and blocks another send", async () => {
		const sale = await pay(10000);
		const id = await sale.start(5000);
		sale.transport.reply = disconnected;
		const send = () => handleRefundSend({ refund_id: id }, sale.deps);
		expect((await send()).status).toBe("outcome_unknown");
		expect((await send()).status).toBe("skipped");
		expect(
			await sale.ctx.internalAdapter.findRefundSendState(id),
		).toMatchObject({
			send_status: ProviderRequestStatus.OUTCOME_UNKNOWN,
			sent_at: expect.any(Date),
		});
		expect(sale.calls).toHaveLength(1);
	}, 60000);

	test("an unsent refund retries with its original reference and the settled receipt", async () => {
		const sale = await pay(10000);
		const id = await sale.start(5000);
		const store = sale.ctx.internalAdapter;
		const original = await store.findRefundSendState(id);
		const requests: RefundInput[] = [];
		const provider = daraja();
		const mobile: PaymentProvider = {
			...provider,
			async connect(connection) {
				const connected = await provider.connect(connection);
				const refund = connected.refund;
				if (!refund) throw new Error("Missing reversal capability");
				return {
					...connected,
					refund: {
						...refund,
						async send(request, signal) {
							requests.push(request);
							if (requests.length === 1)
								return { kind: "not_sent", reason: "request_not_sent" };
							return refund.send(request, signal);
						},
					},
				};
			},
		};
		const { input, report, baseURL } = inspectConfigured({
			providers: { mobile },
			mode: "test",
			baseURL: "https://merchant.example",
			basePath: "/billing",
		});
		const registry = await createProviderRegistry({
			providers: input.providers,
			mode: "test",
			baseURL,
		});
		const paymentRegistry = createPaymentRegistry(
			{ registry, report },
			input.providers,
		);
		try {
			const context = { ...sale.ctx, paymentRegistry };
			const send = () =>
				handleRefundSend({ refund_id: id }, { ...sale.deps, context });
			expect((await send()).status).toBe("not_sent");
			expect(await store.findRefundSendState(id)).toMatchObject({
				send_status: ProviderRequestStatus.NOT_SENT,
				sent_at: null,
			});
			expect((await send()).status).toBe("started");
			expect((await send()).status).toBe("skipped");
			const request = {
				reference: original?.reference,
				idempotencyKey: original?.reference,
				originalTransactionId: sale.receipt,
				money: { amount: 5000, currency: "KES" },
			};
			expect(requests).toMatchObject([request, request]);
			expect(sale.calls).toMatchObject([{ TransactionID: sale.receipt }]);
		} finally {
			paymentRegistry.shutdown();
			await registry.shutdown();
		}
	}, 60000);
});

describe.skipIf(integrationUnavailableReason() !== null)(
	"configured payout sends",
	() => {
		test("an unsent payout retries with one reference and stops after acceptance", async () => {
			const h = await createPayoutHarness();
			try {
				await h.resetState();
				const payout = await h.seedPayout({
					sendStatus: ProviderRequestStatus.NOT_SENT,
				});
				const send = () =>
					handlePayoutSend(
						{ payout_id: payout.id },
						{
							context: h.context,
							adapter: h.kit.adapter,
							internalAdapter: h.kit.internalAdapter,
							queues: h.queues,
							apiVersion: DEFAULT_VERSION,
						},
					);
				h.send.mockResolvedValueOnce({
					kind: "not_sent",
					reason: "request_not_sent",
				});
				expect((await send()).status).toBe("not_sent");
				expect(
					await h.kit.internalAdapter.findPayoutSendState(payout.id),
				).toMatchObject({
					send_status: ProviderRequestStatus.NOT_SENT,
					sent_at: null,
				});
				expect((await send()).status).toBe("started");
				expect((await send()).status).toBe("skipped");
				const reference = payout.originator_conversation_id;
				const request = { reference, idempotencyKey: reference };
				expect(h.send.mock.calls.map(([input]) => input)).toMatchObject([
					request,
					request,
				]);
				expect((await h.reload(payout.id)).conversation_id).toBe("remote");
			} finally {
				await h.teardown();
			}
		}, 120000);
	},
);
