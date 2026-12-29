import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import { LedgerAccount, PayoutStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { toCallError } from "@/core/api";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { cancelPayout, createPayout } from "@/core/api/routes/payouts/index";
import { creditBalance } from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { settleConfiguredPayout } from "@/core/payouts/result";
import { handlePayoutSend } from "@/core/queue/workers/neutral-payouts";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { PayoutHarness } from "@/test-support/payout-harness";
import {
	API_VERSION,
	createPayoutHarness,
} from "@/test-support/payout-harness";
import { bankErrors } from "@/test-support/payout-registry";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const createPayoutRoute = createPayout(rateLimiters) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const cancelPayoutRoute = cancelPayout(rateLimiters) as DirectEndpoint;

const FUNDED = 300_000;
const PAYOUT = 100_000;

type PayoutBody = {
	id: string;
	status: string;
	from_balance: boolean;
	amount: number;
};

describe.skipIf(skip !== null)(
	"payouts from the customer balance (real PostgreSQL)",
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
		}, 180_000);

		let seq = 0;
		const fundedCustomer = async (balance = FUNDED) => {
			seq += 1;
			const customer = await h.kit.internalAdapter.createCustomer({
				email: `balance-payout-${randomUUID()}@example.com`,
				first_name: "Akinyi",
				phone_number: `0711${String(seq).padStart(6, "0")}`,
			});
			if (balance > 0) {
				await creditBalance(
					h.kit.internalAdapter,
					h.kit.adapter,
					{
						currency: "KES",
						customerId: customer.id,
						type: "ADJUSTMENT",
						amount: balance,
						description: "Seed balance",
					},
					{ apiVersion: API_VERSION },
				);
			}
			return customer;
		};

		const create = async (
			customerId: string,
			body: { from_balance?: boolean } = {},
			key: string = randomUUID(),
		) => {
			// SAFETY: calling with asResponse: true returns a Response.
			const response = (await createPayoutRoute({
				body: {
					customer_id: customerId,
					amount: PAYOUT,
					currency: "KES",
					from_balance: true,
					...body,
				},
				context: h.context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": key },
				}),
				asResponse: true,
			})) as Response;
			// SAFETY: createPayout returns PayoutBody JSON on success.
			const parsed = (await response.json()) as PayoutBody;
			return {
				status: response.status,
				body: parsed,
			};
		};

		const cancel = async (payoutId: string) => {
			// SAFETY: calling with asResponse: true returns a Response.
			const response = (await cancelPayoutRoute({
				body: {},
				params: { id: payoutId },
				context: h.context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			})) as Response;
			// SAFETY: cancelPayout returns PayoutBody JSON on success.
			return (await response.json()) as PayoutBody;
		};

		const deliver = async (
			payout: { id: string; amount: number },
			failed = false,
		) => {
			const row = await h.reload(payout.id);
			const state = await h.kit.internalAdapter.findPayoutSendState(row.id);
			if (!state?.configured) return;
			await settleConfiguredPayout(
				h.context,
				row,
				state.configured,
				"operating",
				failed
					? { type: "failed", error: bankErrors.refused() }
					: {
							type: "succeeded",
							money: { amount: payout.amount, currency: "KES" },
							providerReference: "AG_seeded",
							receipt: "receipt",
							occurredAt: new Date(),
						},
				{
					eventId: "result-" + payout.id,
					payloadHash: "hash-" + payout.id,
					evidence: null,
				},
			);
		};
		const balanceOf = async (customerId: string) =>
			Number(
				(
					await h.kit.pool.query<{ balance: string }>(
						"select balance::text as balance from customer_balances where customer_id = $1 and currency = 'KES'",
						[stripPrefix(customerId)],
					)
				).rows[0]?.balance ?? 0,
			);

		const movements = async (payoutId: string) =>
			(
				await h.kit.pool.query<{ type: string; amount: string }>(
					`select type, amount::text as amount from customer_balance_transactions
					 where payout_id = $1 order by created_at, id`,
					[stripPrefix(payoutId)],
				)
			).rows.map((row) => ({ type: row.type, amount: Number(row.amount) }));

		const process = async (payoutId: string) => {
			await h.kit.pool.query(
				"update payouts set status = 'PROCESSING', send_status='answered', conversation_id = 'AG_seeded' where id = $1",
				[stripPrefix(payoutId)],
			);
		};

		const invariants = async () =>
			(await checkLedgerConservation(h.kit.adapter)).map(
				(violation) => violation.invariant,
			);

		const refusal = async <T>(
			operation: () => Promise<T>,
		): Promise<ApiError> => {
			try {
				await operation();
			} catch (error) {
				const callError = toCallError(error);
				if (!(callError instanceof ApiError)) {
					throw new Error("Expected ApiError");
				}
				return callError;
			}
			throw new Error("Expected ApiError");
		};

		describe("creating", () => {
			test("debits the balance, records a PAYOUT movement and keeps the ledger balanced", async () => {
				const customer = await fundedCustomer();

				const { status, body } = await create(customer.id);

				expect(status).toBe(201);
				expect(body).toMatchObject({
					status: PayoutStatus.PENDING,
					from_balance: true,
					amount: PAYOUT,
				});
				expect(await balanceOf(customer.id)).toBe(FUNDED - PAYOUT);
				expect(await movements(body.id)).toEqual([
					{ type: "PAYOUT", amount: -PAYOUT },
				]);
				expect(await invariants()).toEqual([]);
			});

			test("leaves the balance alone without from_balance", async () => {
				const customer = await fundedCustomer();

				const { body } = await create(customer.id, { from_balance: false });

				expect(body.from_balance).toBe(false);
				expect(await balanceOf(customer.id)).toBe(FUNDED);
				expect(await movements(body.id)).toEqual([]);
			});

			test("refuses a payout above the balance with CUSTOMER_BALANCE_INSUFFICIENT and creates nothing", async () => {
				const customer = await fundedCustomer(PAYOUT - 100);

				const error = await refusal(() =>
					createPayoutRoute({
						body: {
							customer_id: customer.id,
							amount: PAYOUT,
							currency: "KES",
							from_balance: true,
						},
						context: h.context,
						request: new Request("https://merchant.example.com", {
							method: "POST",
							headers: { "idempotency-key": randomUUID() },
						}),
					}),
				);

				expect(error.errorCode).toBe("CUSTOMER_BALANCE_INSUFFICIENT");
				expect(await balanceOf(customer.id)).toBe(PAYOUT - 100);
				const { rows } = await h.kit.pool.query<{ count: string }>(
					"select count(*)::text as count from payouts",
				);
				expect(Number(rows[0]!.count)).toBe(0);
			});

			test("replaying the same key debits once", async () => {
				const customer = await fundedCustomer();
				const key = randomUUID();

				const first = await create(customer.id, {}, key);
				const second = await create(customer.id, {}, key);

				expect(second.body.id).toBe(first.body.id);
				expect(await balanceOf(customer.id)).toBe(FUNDED - PAYOUT);
				expect(await movements(first.body.id)).toHaveLength(1);
			});

			test("pays out the whole balance and leaves it at zero", async () => {
				const customer = await fundedCustomer(PAYOUT);

				const { body } = await create(customer.id);

				expect(body.status).toBe(PayoutStatus.PENDING);
				expect(await balanceOf(customer.id)).toBe(0);
				expect(await invariants()).toEqual([]);
			});
		});

		describe("canceling", () => {
			test("returns the amount to the balance once", async () => {
				const customer = await fundedCustomer();
				const { body } = await create(customer.id);

				const canceled = await cancel(body.id);

				expect(canceled.status).toBe(PayoutStatus.CANCELED);
				expect(await balanceOf(customer.id)).toBe(FUNDED);
				expect(await movements(body.id)).toEqual([
					{ type: "PAYOUT", amount: -PAYOUT },
					{ type: "PAYOUT_RETURNED", amount: PAYOUT },
				]);
				expect(await invariants()).toEqual([]);
			});
		});

		describe("a failed payout", () => {
			test("returns the amount when the provider reports a failure", async () => {
				const customer = await fundedCustomer();
				const { body } = await create(customer.id);
				await process(body.id);
				expect(await balanceOf(customer.id)).toBe(FUNDED - PAYOUT);
				expect(await invariants()).toEqual([]);

				await deliver(body, true);

				expect((await h.reload(body.id)).status).toBe(PayoutStatus.FAILED);
				expect(await balanceOf(customer.id)).toBe(FUNDED);
				expect(await movements(body.id)).toEqual([
					{ type: "PAYOUT", amount: -PAYOUT },
					{ type: "PAYOUT_RETURNED", amount: PAYOUT },
				]);
				expect(await invariants()).toEqual([]);
			});

			test("returns the amount once when the failure is delivered twice", async () => {
				const customer = await fundedCustomer();
				const { body } = await create(customer.id);
				await process(body.id);
				await deliver(body, true);
				await deliver(body, true);
				expect(await balanceOf(customer.id)).toBe(FUNDED);
				expect(await movements(body.id)).toHaveLength(2);
			});

			test("returns the reserved balance and emits payout.failed when neutral handlePayoutSend is refused", async () => {
				const customer = await fundedCustomer();
				const { body } = await create(customer.id);

				await h.kit.pool.query(
					"update payouts set status='PROCESSING' where id=$1",
					[stripPrefix(body.id)],
				);
				h.send.mockResolvedValueOnce({ type: "refused", providerCode: "46" });
				const outcome = await handlePayoutSend(
					{ payout_id: body.id },
					{
						context: h.context,
						adapter: h.kit.adapter,
						internalAdapter: h.kit.internalAdapter,
						apiVersion: DEFAULT_VERSION,
					},
				);

				expect(outcome.status).toBe("refused");
				expect((await h.reload(body.id)).status).toBe(PayoutStatus.FAILED);
				expect(await balanceOf(customer.id)).toBe(FUNDED);
				expect(await movements(body.id)).toEqual([
					{ type: "PAYOUT", amount: -PAYOUT },
					{ type: "PAYOUT_RETURNED", amount: PAYOUT },
				]);
				expect(await h.eventTypes(body.id)).toContain("payout.failed");
				expect(await invariants()).toEqual([]);
			});
		});

		describe("a paid payout", () => {
			test("posts the amount against CUSTOMER_BALANCE and leaves the balance debited", async () => {
				const customer = await fundedCustomer();
				const { body } = await create(customer.id);
				await process(body.id);

				await deliver(body);

				expect((await h.reload(body.id)).status).toBe(PayoutStatus.SUCCEEDED);
				expect(await balanceOf(customer.id)).toBe(FUNDED - PAYOUT);
				expect(await movements(body.id)).toEqual([
					{ type: "PAYOUT", amount: -PAYOUT },
				]);
				const settled = (await h.ledgerRows(body.id)).filter(
					(row) => row.source_type === "payout",
				);
				expect(settled).toEqual([
					{
						account: LedgerAccount.PROVIDER_PAYOUT_FLOAT,
						direction: "CREDIT",
						amount: PAYOUT,
						source_type: "payout",
					},
					{
						account: LedgerAccount.CUSTOMER_BALANCE,
						direction: "DEBIT",
						amount: PAYOUT,
						source_type: "payout",
					},
				]);
				expect(await invariants()).toEqual([]);
			});
		});

		describe("deleting the customer", () => {
			test("is refused while a payout from balance is pending", async () => {
				const customer = await fundedCustomer(PAYOUT);
				await create(customer.id);
				expect(await balanceOf(customer.id)).toBe(0);

				const error = await refusal(() =>
					h.kit.internalAdapter.deleteCustomer(customer.id),
				);

				expect(error.errorCode).toBe("CUSTOMER_HAS_BALANCE");
				expect(error.context).toMatchObject({
					balances: [],
					in_flight_payouts: [{ amount: PAYOUT, currency: "KES" }],
				});
			});

			test("is allowed once the payout succeeded", async () => {
				const customer = await fundedCustomer(PAYOUT);
				const { body } = await create(customer.id);
				await process(body.id);
				await deliver(body);

				await expect(
					h.kit.internalAdapter.deleteCustomer(customer.id),
				).resolves.toMatchObject({ deleted: true });
			});
		});
	},
);
