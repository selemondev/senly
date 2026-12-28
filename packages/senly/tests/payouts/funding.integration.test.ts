import { randomUUID } from "node:crypto";

import { ProviderRequestStatus } from "@senly/machines";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
	assertProviderFunding,
	replayConfiguredEvent,
} from "@/core/payments/inbound/configured";
import {
	preflightPayout,
	resolveConfiguredPayout,
} from "@/core/payouts/provider";
import { sealSecret } from "@/core/security/secret-box";
import {
	createPayoutHarness,
	type PayoutHarness,
	PAYOUT_AMOUNT,
} from "@/test-support/payout-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"provider funding checks (real PostgreSQL)",
	() => {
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
		const seed = () =>
			h.seedPayout({
				status: "PENDING",
				sendStatus: ProviderRequestStatus.NOT_SENT,
			});
		async function report(
			...facts: {
				name: string;
				currency: "KES" | "USD";
				amount: number;
				age?: number;
			}[]
		) {
			const source = h.context.paymentRegistry.configured!.sources[0]!;
			const payload = JSON.stringify({
				source,
				route: "report",
				eventId: randomUUID(),
				reference: null,
				evidence: null,
				facts: facts.map(({ name, currency, amount, age = 1000 }) => ({
					kind: "balance",
					account: source.account,
					name,
					money: { currency, amount },
					asOf: new Date(Date.now() - age),
				})),
			});
			await replayConfiguredEvent(
				{ ...h.context, serving: { ...h.context.serving, status: "ready" } },
				sealSecret(payload, h.context.secret, "callback-intake"),
			);
		}
		it("a recent report for another account or currency cannot renew an old payout balance", async () => {
			const p = await seed();
			await preflightPayout(h.context, p);
			await report(
				{ name: "Withdrawals", currency: "KES", amount: 0, age: 20 * 60000 },
				{ name: "Withdrawals", currency: "USD", amount: 0 },
				{ name: "Returns", currency: "KES", amount: 0 },
			);
			await preflightPayout(h.context, p);
			const state = await h.kit.internalAdapter.findPayoutSendState(p.id);
			const { attempt } = await resolveConfiguredPayout(
				h.context,
				p,
				state!.configured!,
			);
			await expect(
				assertProviderFunding(h.context, {
					...attempt,
					originalTransactionId: "receipt",
					binding: { ...attempt.binding, operation: "refund" },
				}),
			).rejects.toMatchObject({
				errorCode: "REFUND_PROVIDER_BALANCE_INSUFFICIENT",
				context: { account: "Returns", available_amount: 0 },
			});
			await report({
				name: "Withdrawals",
				currency: "KES",
				amount: PAYOUT_AMOUNT - 1,
			});
			await expect(preflightPayout(h.context, p)).rejects.toMatchObject({
				errorCode: "PAYOUT_PROVIDER_BALANCE_INSUFFICIENT",
				context: {
					account: "Withdrawals",
					available_amount: PAYOUT_AMOUNT - 1,
				},
			});
			await report({
				name: "Withdrawals",
				currency: "KES",
				amount: PAYOUT_AMOUNT,
				age: 100,
			});
			await preflightPayout(h.context, p);
			expect(h.send).not.toHaveBeenCalled();
		});
	},
);
