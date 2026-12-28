import { randomUUID } from "node:crypto";

import { Currency, EventsEnum } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { handleRefundSend } from "@/core/queue/workers/neutral-refunds";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

describe
	.skipIf(testClockUnavailable() !== null)
	.each(["active", "inactive"] as const)(
	"simulated phone refunds with %s refund credentials",
	(mode) => {
		let app: TestClockApp;
		beforeAll(async () => {
			app = await createTestClockApp({
				baseURL: "https://merchant.example",
				providers: {
					mobile: testDarajaProvider(
						mode === "active"
							? darajaFixtureEnv()
							: {
									...darajaFixtureEnv(),
									DARAJA_INITIATOR_NAME: undefined,
									DARAJA_SECURITY_CREDENTIAL: undefined,
								},
					),
				},
			});
		}, 120000);
		afterAll(async () => {
			const requests = app?.safaricomCalls();
			await app?.teardown();
			expect(requests).toHaveLength(0);
		}, 60000);
		async function payment(phone: string) {
			const clock = await app.clock("refund", new Date("2030-06-01T00:00:00Z"));
			const customer = await app.customer(clock.id, phone);
			const store = app.context.internalAdapter;
			const method = await store.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: phone },
				provider: "mobile",
			});
			const intent = await app.senly.paymentIntents.create(
				{ customer_id: customer.id, currency: Currency.KES, amount: 10000 },
				{ idempotencyKey: randomUUID() },
			);
			await app.senly.paymentIntents.confirm(
				{ id: intent.id, payment_method: { id: method.id } },
				{ idempotencyKey: randomUUID() },
			);
			const paid = await app.waitFor(
				() => store.findPaymentIntentById(intent.id),
				(row) => row?.status === "SUCCEEDED",
			);
			expect(paid?.test_clock_id).toBe(clock.id);
			const attempt = await store.findPaymentAttempt(paid!.latest_attempt!.id);
			expect({
				amount: paid?.amount_received,
				currency: paid?.currency,
				asset: attempt?.asset_id,
				units: attempt?.asset_amount_received,
			}).toEqual({
				amount: 10000,
				currency: "KES",
				asset: "KES",
				units: 10000n,
			});
			return { store, clock, intent };
		}
		it("posts one partial refund on the original clock and rejects over-refunding", async () => {
			const { store, intent, clock } = await payment("+254708000111");
			const create = (amount: number) =>
				app.request<{ id: string }>("POST", "/refunds", {
					payment_intent_id: intent.id,
					amount,
				});
			const invalid = await create(150);
			expect(invalid.status, JSON.stringify(invalid.json)).toBe(400);
			const created = await create(4000);
			expect([200, 201], JSON.stringify(created.json)).toContain(
				created.status,
			);
			const id = created.json.id;
			const processing = await app.request(
				"POST",
				"/refunds/" + id + "/process",
				{},
			);
			expect([200, 201], JSON.stringify(processing.json)).toContain(
				processing.status,
			);
			const refund = await app.waitFor(
				() => store.findRefundById(id),
				(row) => row?.status === "SUCCEEDED",
				10000,
			);
			expect(refund).toMatchObject({
				amount: 4000,
				currency: "KES",
				test_clock_id: clock.id,
				succeeded_at: clock.frozen_time,
			});
			const replay = () =>
				handleRefundSend(
					{ refund_id: id },
					{
						adapter: app.context.adapter,
						context: app.context,
						internalAdapter: store,
						apiVersion: DEFAULT_VERSION,
					},
				);
			await Promise.all([replay(), replay()]);
			expect(
				(await app.events(EventsEnum.REFUND_SUCCEEDED)).filter(
					(event) => event.object_id === stripPrefix(id),
				),
			).toHaveLength(1);
			expect((await create(6100)).status).toBe(409);
			expect(await app.ledgerBalanced()).toBe(true);
		}, 60000);
		it("cannot enlarge an approved simulated refund by changing its amount", async () => {
			const { store, intent } = await payment("+254708000113");
			const created = await app.request<{ id: string }>("POST", "/refunds", {
				payment_intent_id: intent.id,
				amount: 3000,
			});
			expect([200, 201], JSON.stringify(created.json)).toContain(
				created.status,
			);
			await app.database.pool.query(
				"update refunds set amount=4000 where id=$1",
				[stripPrefix(created.json.id)],
			);
			const processed = await app.request(
				"POST",
				"/refunds/" + created.json.id + "/process",
				{},
			);
			expect(processed.status, JSON.stringify(processed.json)).toBe(409);
			expect((await store.findRefundById(created.json.id))?.status).toBe(
				"PENDING",
			);
		}, 60000);
		it("refuses a prepared refund moved to a different clock", async () => {
			const { store, intent } = await payment("+254708000112");
			const created = await app.request<{ id: string }>("POST", "/refunds", {
				payment_intent_id: intent.id,
				amount: 5000,
			});
			expect([200, 201], JSON.stringify(created.json)).toContain(
				created.status,
			);
			const other = await app.clock("unrelated");
			await app.database.pool.query(
				"update refunds set test_clock_id=$1 where id=$2",
				[stripPrefix(other.id), stripPrefix(created.json.id)],
			);
			const processed = await app.request(
				"POST",
				"/refunds/" + created.json.id + "/process",
				{},
			);
			expect(processed.status, JSON.stringify(processed.json)).toBe(409);
			expect((await store.findRefundById(created.json.id))?.status).toBe(
				"PENDING",
			);
		}, 60000);
	},
);
