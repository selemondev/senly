import { Currency, PayoutStatus } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { creditBalance } from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { handlePayoutSend } from "@/core/queue/workers/neutral-payouts";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();

describe.skipIf(unavailable !== null)(
	"payout currency mismatch guard against Daraja KES-only disbursement (real PostgreSQL)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const createCustomerWithUsdBalance = async (amount: number) => {
			seq += 1;
			const phone = `254716${String(100_000 + seq).slice(-6)}`;
			const clock = await app.clock(
				`step4-${seq}`,
				new Date("2030-06-01T00:00:00.000Z"),
			);
			const customer = await app.customer(clock.id, phone);
			await creditBalance(
				app.database.internalAdapter,
				app.database.adapter,
				{
					customerId: customer.id,
					type: "ADJUSTMENT",
					amount,
					currency: Currency.USD,
					idempotencyKey: `usd-seed:${seq}`,
					description: "Seed USD balance",
				},
				{ apiVersion: DEFAULT_VERSION, requestId: `seed-${seq}` },
			);
			return { clock, customer, phone };
		};

		const readBalance = async (customerId: string, currency: Currency) =>
			Number(
				(
					await app.database.pool.query<{ balance: string }>(
						"select balance from customer_balances where customer_id = $1 and currency = $2",
						[stripPrefix(customerId), currency],
					)
				).rows[0]?.balance ?? 0,
			);

		it("refuses POST /payouts/:id/process for a USD payout on Daraja with 409 PAYMENT_CAPABILITY_UNSUPPORTED and returns USD balance on cancel", async () => {
			const { customer } = await createCustomerWithUsdBalance(10_000);

			const created = await app.request<{
				id: string;
				status: string;
				currency: string;
			}>("POST", "/payouts", {
				customer_id: customer.id,
				amount: 10_000,
				currency: Currency.USD,
				from_balance: true,
			});
			expect(created.status).toBe(201);
			expect(await readBalance(customer.id, Currency.USD)).toBe(0);

			const processed = await app.request<{
				error?: { code?: string };
			}>("POST", `/payouts/${created.json.id}/process`, {});
			expect(processed.status).toBe(409);
			expect(processed.json.error?.code).toBe("PAYMENT_CAPABILITY_UNSUPPORTED");

			const fetched = await app.request<{ status: string }>(
				"GET",
				`/payouts/${created.json.id}`,
			);
			expect(fetched.json.status).toBe(PayoutStatus.PENDING);

			const canceled = await app.request<{ status: string }>(
				"POST",
				`/payouts/${created.json.id}/cancel`,
				{},
			);
			expect(canceled.status).toBe(200);
			expect(canceled.json.status).toBe(PayoutStatus.CANCELED);
			expect(await readBalance(customer.id, Currency.USD)).toBe(10_000);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});

		it("handlePayoutSend returns unsupported and never calls Daraja for a seeded PROCESSING USD payout", async () => {
			const { customer } = await createCustomerWithUsdBalance(10_000);
			const created = await app.request<{ id: string }>("POST", "/payouts", {
				customer_id: customer.id,
				amount: 10_000,
				currency: Currency.USD,
				from_balance: false,
			});
			expect(created.status).toBe(201);
			await app.database.pool.query(
				"update payouts set status = 'PROCESSING' where id = $1",
				[stripPrefix(created.json.id)],
			);

			const paymentContext = await app.senly.$context;
			const outcome = await handlePayoutSend(
				{ payout_id: created.json.id },
				{
					context: paymentContext,
					adapter: app.database.adapter,
					internalAdapter: app.database.internalAdapter,
					apiVersion: DEFAULT_VERSION,
					signal: new AbortController().signal,
				},
			);
			expect(outcome).toEqual({ status: "unsupported" });

			const sendState = await app.database.internalAdapter.findPayoutSendState(
				created.json.id,
			);
			expect(sendState?.send_status).toBe("not_sent");
		});
	},
);
