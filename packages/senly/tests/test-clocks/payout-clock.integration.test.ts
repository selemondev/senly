import {
	Currency,
	EventsEnum,
	LedgerAccount,
	LedgerDirection,
	PayoutStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { PAYOUT_STATUS_STALE_AFTER_MS } from "@/core/payouts/send-state";
import { handlePayoutSend } from "@/core/queue/workers/neutral-payouts";
import type { TestClockOutcomeName } from "@/core/test-clocks/outcomes";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { testDarajaProvider, darajaFixtureEnv } from "@/test-support/daraja";
import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const AMOUNT = 250_000;
const at = (offsetMs: number) => new Date(START.getTime() + offsetMs);

type Payout = {
	id: string;
	status: string;
	amount: number;
	conversation_id: string | null;
	provider_reference: string | null;
	receiver_party_public_name: string | null;
	originator_conversation_id: string;
	failed_at: number | null;
	canceled_at: number | null;
	updated_at: number | null;
	last_error: { code: string; provider_code: string | null } | null;
	provider_metadata: unknown;
};

type Reconciliation = {
	pending?: boolean;
	reason?: string;
	status_query_initiated?: boolean;
	last_reconcile_attempt_at_ms?: number;
};

type QueuedOutcome = {
	kind: "payment" | "refund" | "payout";
	outcome: TestClockOutcomeName;
};

const reconciliation = (payout: Payout): Reconciliation | undefined =>
	// SAFETY: the worker stores the reconciliation block as a plain object in provider_metadata.
	(payout.provider_metadata as { reconciliation?: Reconciliation } | null)
		?.reconciliation;

describe.skipIf(unavailable !== null)(
	"payouts on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let phoneSeq = 0;

		beforeAll(async () => {
			app = await createTestClockApp({
				providers: {
					mobile: testDarajaProvider({
						...darajaFixtureEnv(),
						DARAJA_B2C_INITIATOR_NAME: "payout-test",
						DARAJA_B2C_SECURITY_CREDENTIAL: "encrypted",
					}),
				},
			});
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const phone = () => `2547082${String((phoneSeq += 1)).padStart(5, "0")}`;

		const clockWithCustomer = async (name: string) => {
			const clock = await app.clock(name, START);
			const customer = await app.customer(clock.id, phone());
			return { clock, customer };
		};

		const queue = (clockId: string, outcomes: QueuedOutcome[]) =>
			app.senly.testClocks.queueOutcomes({
				id: clockId,
				outcomes: outcomes.map((item) => ({ ...item, network: "mpesa" })),
			});

		const createPayout = async (customerId: string) => {
			const created = await app.request<Payout>("POST", "/payouts", {
				customer_id: customerId,
				amount: AMOUNT,
				currency: Currency.KES,
			});
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			expect(created.json.status).toBe(PayoutStatus.PENDING);
			return created.json;
		};

		const processPayout = async (payoutId: string) => {
			const processed = await app.request<Payout>(
				"POST",
				`/payouts/${payoutId}/process`,
				{},
			);
			expect(processed.status, JSON.stringify(processed.json)).toBe(200);
			expect(processed.json.status).toBe(PayoutStatus.PROCESSING);
			return processed.json;
		};

		const retrieve = async (payoutId: string) =>
			(await app.request<Payout>("GET", `/payouts/${payoutId}`)).json;

		const settled = (payoutId: string) =>
			app.waitFor(
				() => retrieve(payoutId),
				(payout) =>
					payout.status === PayoutStatus.SUCCEEDED ||
					payout.status === PayoutStatus.FAILED,
			);

		const acknowledged = (payoutId: string) =>
			app.waitFor(
				() => retrieve(payoutId),
				(payout) => payout.conversation_id !== null,
			);

		const sendPayout = async (customerId: string) => {
			const payout = await createPayout(customerId);
			await processPayout(payout.id);
			return payout;
		};

		const payoutEvents = async (type: string, payoutId: string) =>
			(await app.events(type)).filter(
				(event) => stripPrefix(event.object_id ?? "") === stripPrefix(payoutId),
			);

		const ledgerLegs = async (payoutId: string) => {
			const { rows } = await app.database.pool.query<{
				account: string;
				direction: string;
				amount: string;
			}>(
				`select account, direction, amount from ledger_entries
				  where source_type = 'payout' and source_id = any($1::text[])
				  order by account`,
				[[payoutId, stripPrefix(payoutId)]],
			);
			return rows.map((row) => ({
				account: row.account,
				direction: row.direction,
				amount: Number(row.amount),
			}));
		};

		const deliverPayoutJob = (id: string) =>
			handlePayoutSend(
				{ payout_id: id },
				{
					context: app.context,
					adapter: app.context.adapter,
					internalAdapter: app.context.internalAdapter,
					apiVersion: DEFAULT_VERSION,
				},
			);

		it("cannot dispatch a simulated payout if its clock is removed or replaced", async () => {
			const { clock, customer } = await clockWithCustomer("payout identity");
			const other = await app.clock("unrelated clock", START);
			const payout = await createPayout(customer.id);
			await app.context.internalAdapter.updatePayoutStatusIfCurrent(
				payout.id,
				[PayoutStatus.PENDING],
				{ status: PayoutStatus.PROCESSING },
			);
			const move = async (id: string | null) =>
				app.database.pool.query(
					"update payouts set test_clock_id=$1 where id=$2",
					[id ? stripPrefix(id) : null, stripPrefix(payout.id)],
				);
			for (const id of [other.id, null]) {
				await move(id);
				await expect(deliverPayoutJob(payout.id)).rejects.toThrow();
				expect(
					await app.context.internalAdapter.findPayoutSendState(payout.id),
				).toMatchObject({ sent_at: null });
			}
			await move(clock.id);
			expect(app.safaricomCalls()).toEqual([]);
			expect(await ledgerLegs(payout.id)).toEqual([]);
		}, 120000);

		it("a real payout cannot be sent after its customer is moved onto a clock", async () => {
			const clock = await app.clock("changed payout owner", START);
			const customer = await app.request<{ id: string }>("POST", "/customers", {
				email: crypto.randomUUID() + "@example.com",
				first_name: "Test",
				phone_number: "+" + phone(),
			});
			const payout = await createPayout(customer.json.id);
			await app.context.internalAdapter.updatePayoutStatusIfCurrent(
				payout.id,
				[PayoutStatus.PENDING],
				{ status: PayoutStatus.PROCESSING },
			);
			await app.database.pool.query(
				"update customers set test_clock_id=$1 where id=$2",
				[stripPrefix(clock.id), stripPrefix(customer.json.id)],
			);
			await expect(deliverPayoutJob(payout.id)).rejects.toThrow();
			expect(app.safaricomCalls()).toEqual([]);
			expect(await ledgerLegs(payout.id)).toEqual([]);
		}, 120000);

		it("concurrent deliveries consume one queued outcome and post one balanced payout", async () => {
			const { clock, customer } = await clockWithCustomer("duplicate send");
			await queue(clock.id, [
				{ kind: "payout", outcome: "success" },
				{ kind: "payout", outcome: "wrong_pin" },
			]);
			const payout = await createPayout(customer.id);
			await app.context.internalAdapter.updatePayoutStatusIfCurrent(
				payout.id,
				[PayoutStatus.PENDING],
				{ status: PayoutStatus.PROCESSING },
			);
			await Promise.all([
				deliverPayoutJob(payout.id),
				deliverPayoutJob(payout.id),
			]);
			expect((await retrieve(payout.id)).status).toBe(PayoutStatus.SUCCEEDED);
			expect(await ledgerLegs(payout.id)).toHaveLength(2);
			expect(
				await payoutEvents(EventsEnum.PAYOUT_SUCCEEDED, payout.id),
			).toHaveLength(1);
			expect(
				(await app.context.internalAdapter.findTestClockById(clock.id))
					?.outcome_queue,
			).toEqual([{ kind: "payout", network: "mpesa", outcome: "wrong_pin" }]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120000);

		it("a simulated B2C success settles the payout, posts the ledger and emits payout.succeeded", async () => {
			const { clock, customer } = await clockWithCustomer("payout success");
			const payout = await sendPayout(customer.id);

			await app.advance(clock.id, at(MINUTE_MS));
			const succeeded = await app.waitFor(
				() => retrieve(payout.id),
				(row) => row.status === PayoutStatus.SUCCEEDED,
			);

			expect(succeeded).toMatchObject({
				id: payout.id,
				amount: AMOUNT,
				originator_conversation_id: payout.originator_conversation_id,
				last_error: null,
				failed_at: null,
			});
			expect(succeeded.conversation_id).toEqual(expect.any(String));
			expect(succeeded.provider_reference).toEqual(expect.any(String));
			expect(succeeded.receiver_party_public_name).toContain("Test Customer");

			expect(await ledgerLegs(payout.id)).toEqual([
				{
					account: LedgerAccount.PROVIDER_PAYOUT_FLOAT,
					direction: LedgerDirection.CREDIT,
					amount: AMOUNT,
				},
				{
					account: LedgerAccount.PAYOUTS_PAYABLE,
					direction: LedgerDirection.DEBIT,
					amount: AMOUNT,
				},
			]);
			expect(
				await payoutEvents(EventsEnum.PAYOUT_CREATED, payout.id),
			).toHaveLength(1);
			expect(
				await payoutEvents(EventsEnum.PAYOUT_PROCESSING, payout.id),
			).toHaveLength(1);
			const succeededEvents = await payoutEvents(
				EventsEnum.PAYOUT_SUCCEEDED,
				payout.id,
			);
			expect(succeededEvents).toHaveLength(1);
			expect(succeededEvents[0]?.data.payout).toMatchObject({
				id: payout.id,
				status: PayoutStatus.SUCCEEDED,
			});
			expect(await payoutEvents(EventsEnum.PAYOUT_FAILED, payout.id)).toEqual(
				[],
			);
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120_000);

		it("an advance returns only after the payout's initiation and result jobs finish", async () => {
			const { clock, customer } = await clockWithCustomer("payout drain");
			const payout = await sendPayout(customer.id);

			await app.advance(clock.id, at(MINUTE_MS));

			expect((await retrieve(payout.id)).status).toBe(PayoutStatus.SUCCEEDED);
		}, 120_000);

		it("a queued insufficient_funds outcome fails the payout with the mapped B2C error", async () => {
			const { clock, customer } = await clockWithCustomer("payout no funds");
			await queue(clock.id, [
				{ kind: "payout", outcome: "insufficient_funds" },
			]);
			const payout = await sendPayout(customer.id);

			const failed = await settled(payout.id);

			expect(failed.status).toBe(PayoutStatus.FAILED);
			expect(failed.failed_at).toEqual(expect.any(Number));
			expect(failed.last_error).toMatchObject({
				code: "payout_insufficient_balance",
				provider_code: "1",
			});
			const failedEvents = await payoutEvents(
				EventsEnum.PAYOUT_FAILED,
				payout.id,
			);
			expect(failedEvents).toHaveLength(1);
			expect(failedEvents[0]?.data.error).toEqual(failed.last_error);
			expect(
				await payoutEvents(EventsEnum.PAYOUT_SUCCEEDED, payout.id),
			).toEqual([]);
			expect(await ledgerLegs(payout.id)).toEqual([]);
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120_000);

		it("a queued wrong_pin outcome fails the payout as a rejected initiator", async () => {
			const { clock, customer } = await clockWithCustomer("payout wrong pin");
			await queue(clock.id, [{ kind: "payout", outcome: "wrong_pin" }]);
			const payout = await sendPayout(customer.id);

			const failed = await settled(payout.id);

			expect(failed.status).toBe(PayoutStatus.FAILED);
			expect(failed.last_error).toMatchObject({
				code: "payout_initiator_rejected",
				provider_code: "2001",
			});
			expect(
				await payoutEvents(EventsEnum.PAYOUT_FAILED, payout.id),
			).toHaveLength(1);
			expect(await ledgerLegs(payout.id)).toEqual([]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		it("a no_response payout stays PROCESSING, is flagged for reconciliation at the status check and is never failed by age", async () => {
			const { clock, customer } = await clockWithCustomer("payout silence");
			await queue(clock.id, [{ kind: "payout", outcome: "no_response" }]);
			const payout = await sendPayout(customer.id);
			await acknowledged(payout.id);

			await app.advance(clock.id, at(29 * MINUTE_MS));
			const early = await retrieve(payout.id);
			expect(early.status).toBe(PayoutStatus.PROCESSING);
			expect(reconciliation(early)?.pending).toBeFalsy();

			await app.advance(clock.id, at(31 * MINUTE_MS));
			const flagged = await app.waitFor(
				() => retrieve(payout.id),
				(row) => reconciliation(row)?.pending === true,
			);
			expect(flagged.status).toBe(PayoutStatus.PROCESSING);
			expect(reconciliation(flagged)).toMatchObject({
				pending: true,
				reason: "payout_result_not_received",
				status_query_initiated: true,
			});
			const attemptedAt = reconciliation(flagged)?.last_reconcile_attempt_at_ms;

			await app.advance(clock.id, at(3 * DAY_MS));
			const later = await retrieve(payout.id);
			expect(later).toMatchObject({
				status: PayoutStatus.PROCESSING,
				failed_at: null,
				canceled_at: null,
			});
			expect(reconciliation(later)?.last_reconcile_attempt_at_ms).toBe(
				attemptedAt,
			);
			expect(await payoutEvents(EventsEnum.PAYOUT_FAILED, payout.id)).toEqual(
				[],
			);
			expect(
				await payoutEvents(EventsEnum.PAYOUT_SUCCEEDED, payout.id),
			).toEqual([]);
			expect(await ledgerLegs(payout.id)).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 120_000);

		it("the status check is due only once the stale age has passed since the simulated send", async () => {
			const { clock, customer } = await clockWithCustomer("payout due");
			await queue(clock.id, [{ kind: "payout", outcome: "no_response" }]);
			const payout = await sendPayout(customer.id);
			await acknowledged(payout.id);
			const { internalAdapter } = app.context;

			expect(
				await internalAdapter.findNextTestClockEvent(
					clock.id,
					at(PAYOUT_STATUS_STALE_AFTER_MS - MINUTE_MS),
				),
			).toBeNull();

			const due = await internalAdapter.findNextTestClockEvent(
				clock.id,
				at(PAYOUT_STATUS_STALE_AFTER_MS + MINUTE_MS),
			);
			expect(due).toMatchObject({
				type: "payout_status_check",
				payout_id: payout.id,
			});
			expect(due?.at.getTime()).toBe(
				START.getTime() + PAYOUT_STATUS_STALE_AFTER_MS,
			);

			await app.advance(clock.id, at(PAYOUT_STATUS_STALE_AFTER_MS + MINUTE_MS));
			await app.waitFor(
				() => retrieve(payout.id),
				(row) => reconciliation(row)?.pending === true,
			);
			expect(
				await internalAdapter.findNextTestClockEvent(clock.id, at(2 * DAY_MS)),
			).toBeNull();
		}, 120_000);

		it("no status check is due for payouts that never recorded a simulated result", async () => {
			const { clock, customer } = await clockWithCustomer("payout unsent");
			const { internalAdapter } = app.context;
			const pending = await createPayout(customer.id);
			const adopted = await createPayout(customer.id);
			await internalAdapter.updatePayoutStatusIfCurrent(
				adopted.id,
				[PayoutStatus.PENDING],
				{ status: PayoutStatus.PROCESSING, conversation_id: "AG_adopted" },
			);

			expect(
				await internalAdapter.findNextTestClockEvent(clock.id, at(10 * DAY_MS)),
			).toBeNull();
			expect((await retrieve(pending.id)).status).toBe(PayoutStatus.PENDING);
			expect((await retrieve(adopted.id)).status).toBe(PayoutStatus.PROCESSING);
		}, 120_000);

		it("queued payout outcomes are used in order, one per payout", async () => {
			const { clock, customer } = await clockWithCustomer("payout order");
			await queue(clock.id, [
				{ kind: "payout", outcome: "insufficient_funds" },
				{ kind: "payout", outcome: "success" },
			]);

			const first = await sendPayout(customer.id);
			const firstSettled = await settled(first.id);
			const second = await sendPayout(customer.id);
			const secondSettled = await settled(second.id);

			expect(firstSettled.status).toBe(PayoutStatus.FAILED);
			expect(firstSettled.last_error?.code).toBe("payout_insufficient_balance");
			expect(secondSettled.status).toBe(PayoutStatus.SUCCEEDED);
			const remaining = await app.context.internalAdapter.findTestClockById(
				clock.id,
			);
			expect(remaining?.outcome_queue).toEqual([]);
		}, 120_000);

		it("payment and refund outcomes in the queue are left for their own kinds", async () => {
			const { clock, customer } = await clockWithCustomer("payout kinds");
			await queue(clock.id, [
				{ kind: "payment", outcome: "insufficient_funds" },
				{ kind: "refund", outcome: "insufficient_funds" },
				{ kind: "payout", outcome: "wrong_pin" },
			]);

			const payout = await sendPayout(customer.id);
			const failed = await settled(payout.id);

			expect(failed.last_error?.code).toBe("payout_initiator_rejected");
			const remaining = await app.context.internalAdapter.findTestClockById(
				clock.id,
			);
			expect(remaining?.outcome_queue).toEqual([
				{ kind: "payment", network: "mpesa", outcome: "insufficient_funds" },
				{ kind: "refund", network: "mpesa", outcome: "insufficient_funds" },
			]);
		}, 120_000);

		it("deleting a clock cancels its PENDING payouts with payout.canceled", async () => {
			const { clock, customer } = await clockWithCustomer("payout cancel");
			const payout = await createPayout(customer.id);

			const deleted = await app.request("DELETE", `/test_clocks/${clock.id}`);

			expect(deleted.json).toEqual({
				id: clock.id,
				object: "test_clock",
				deleted: true,
			});
			const canceled = await app.context.internalAdapter.findPayoutById(
				payout.id,
			);
			expect(canceled?.status).toBe(PayoutStatus.CANCELED);
			expect(canceled?.canceled_at).toEqual(expect.any(Number));
			const events = await payoutEvents(EventsEnum.PAYOUT_CANCELED, payout.id);
			expect(events).toHaveLength(1);
			expect(events[0]?.data.payout).toMatchObject({
				id: payout.id,
				status: PayoutStatus.CANCELED,
			});
			expect(await ledgerLegs(payout.id)).toEqual([]);
		}, 120_000);

		it("deleting a clock fails an unanswered PROCESSING payout with payout_no_response and payout.failed", async () => {
			const { clock, customer } = await clockWithCustomer("payout delete");
			await queue(clock.id, [{ kind: "payout", outcome: "no_response" }]);
			const payout = await sendPayout(customer.id);
			await acknowledged(payout.id);
			await app.advance(clock.id, at(31 * MINUTE_MS));
			await app.waitFor(
				() => retrieve(payout.id),
				(row) => reconciliation(row)?.pending === true,
			);

			const deleted = await app.request("DELETE", `/test_clocks/${clock.id}`);

			expect(deleted.status, JSON.stringify(deleted.json)).toBe(200);
			const failed = await app.context.internalAdapter.findPayoutById(
				payout.id,
			);
			expect(failed?.status).toBe(PayoutStatus.FAILED);
			expect(failed?.failed_at).toEqual(expect.any(Number));
			expect(failed?.last_error).toMatchObject({ code: "payout_no_response" });
			const events = await payoutEvents(EventsEnum.PAYOUT_FAILED, payout.id);
			expect(events).toHaveLength(1);
			expect(events[0]?.data.error).toEqual(failed?.last_error);
			expect(await ledgerLegs(payout.id)).toEqual([]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 120_000);

		it("deleting a clock is refused while a PROCESSING payout has not been flagged as unanswered", async () => {
			const { clock, customer } = await clockWithCustomer("payout blocked");
			await queue(clock.id, [{ kind: "payout", outcome: "no_response" }]);
			const payout = await sendPayout(customer.id);
			await acknowledged(payout.id);

			const refused = await app.request<{
				error: { code: string; context: JsonObject };
			}>("DELETE", `/test_clocks/${clock.id}`);

			expect(refused.status).toBe(409);
			expect(refused.json.error.code).toBe("PAYMENT_IN_PROGRESS");
			expect(refused.json.error.context).toMatchObject({
				test_clock_id: clock.id,
				object_type: "payout",
				object_id: payout.id,
			});
			expect((await retrieve(payout.id)).status).toBe(PayoutStatus.PROCESSING);
			expect(
				(await app.request("GET", `/test_clocks/${clock.id}`)).status,
			).toBe(200);
			expect(await payoutEvents(EventsEnum.PAYOUT_FAILED, payout.id)).toEqual(
				[],
			);
		}, 120_000);

		it("real-time payouts are never touched by a clock advance or a clock deletion", async () => {
			const { clock, customer } = await clockWithCustomer("payout isolation");
			await queue(clock.id, [{ kind: "payout", outcome: "no_response" }]);
			const realCustomer = await app.request<{ id: string }>(
				"POST",
				"/customers",
				{
					email: `real-${crypto.randomUUID().slice(0, 8)}@example.com`,
					first_name: "Achieng",
					phone_number: `+${phone()}`,
				},
			);
			expect(realCustomer.status).toBe(201);
			const realPending = await createPayout(realCustomer.json.id);
			const realProcessing = await createPayout(realCustomer.json.id);
			await app.context.internalAdapter.updatePayoutStatusIfCurrent(
				realProcessing.id,
				[PayoutStatus.PENDING],
				{ status: PayoutStatus.PROCESSING, conversation_id: "AG_real" },
			);
			const before = {
				pending: await retrieve(realPending.id),
				processing: await retrieve(realProcessing.id),
			};

			const clocked = await sendPayout(customer.id);
			await acknowledged(clocked.id);
			await app.advance(clock.id, at(3 * DAY_MS));
			await app.waitFor(
				() => retrieve(clocked.id),
				(row) => reconciliation(row)?.pending === true,
			);
			await app.request("DELETE", `/test_clocks/${clock.id}`);

			expect(await retrieve(realPending.id)).toEqual(before.pending);
			expect(await retrieve(realProcessing.id)).toEqual(before.processing);
			expect(reconciliation(await retrieve(realProcessing.id))).toBeUndefined();
		}, 120_000);
	},
);
