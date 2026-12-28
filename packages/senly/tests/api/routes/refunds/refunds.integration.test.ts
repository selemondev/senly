import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { refundCheckJobId } from "@/core/queue/queues/jobs";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";

describe.skipIf(refundUnavailable !== null)(
	"Refund reconciliation with PostgreSQL and Redis",
	() => {
		const pay = darajaRefundFixture();
		type Sale = Awaited<ReturnType<typeof pay>>;

		async function start(sale: Sale, amount: number) {
			const { id } = await sale.create(amount);
			await sale.billing.refunds.process({ id });
			expect(await sale.send(id)).toMatchObject({ status: "started" });
			return id;
		}

		test.each([
			{
				amount: 1000,
				scenario: "the replacement used the full payment",
				excess: true,
			},
			{ amount: 400, scenario: "both refunds fit the payment", excess: false },
		])(
			"posts a late reversal once when $scenario",
			async ({ amount, excess }) => {
				const sale = await pay(1000);
				const { billing, database, ctx } = sale;
				const first = await start(sale, amount);
				expect(await sale.answer(first, false)).toMatchObject({
					status: "FAILED",
				});
				const queue = ctx.internalQueues!.payment;
				const key = refundCheckJobId(first);
				await (await queue.getJob(key))?.remove();
				const second = await start(sale, amount);
				expect(await sale.answer(second, true)).toMatchObject({
					status: "SUCCEEDED",
				});

				await sale.deliver(true, 1);
				const job = await queue.getJob(key);
				expect(job?.data).toMatchObject({
					type: "refund_check",
					data: { refund_id: first },
				});
				await Promise.all([sale.check(first), sale.check(first)]);
				await sale.answer(first, true, 1);
				const settled = await billing.refunds.retrieve({ id: first });
				expect(settled).toMatchObject({
					status: "SUCCEEDED",
					currency: "KES",
					amount,
					provider_receipt: "REV0000001",
					failed_at: null,
					last_error: null,
					review_required_at: excess ? expect.any(Number) : null,
					review_reason: excess ? "late_success_exceeds_refundable" : null,
				});
				expect(
					(await billing.refunds.retrieve({ id: second })).provider_receipt,
				).toBe("REV0000002");
				expect(sale.calls).toHaveLength(2);
				const entries = await database.pool.query(
					`select direction, amount::int, currency from ledger_entries
				where source_type='refund' and source_id=$1 order by direction`,
					[stripPrefix(first)],
				);
				expect(entries.rows).toEqual([
					{ direction: "DEBIT", amount, currency: "KES" },
					{ direction: "CREDIT", amount, currency: "KES" },
				]);
				const events = await database.pool.query(
					"select type,data from events where object_id=$1 and type in ('refund.succeeded','refund.review_required') order by type",
					[stripPrefix(first)],
				);
				if (excess) {
					expect(events.rows).toMatchObject([
						{
							type: "refund.review_required",
							data: {
								review: {
									reason: "late_success_exceeds_refundable",
									refund_amount: 1000,
									refundable_amount: 0,
								},
							},
						},
						{ type: "refund.succeeded" },
					]);
					await expect(sale.create(100)).rejects.toMatchObject({
						errorCode: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
						statusCode: 409,
					});
				} else {
					expect(events.rows).toMatchObject([{ type: "refund.succeeded" }]);
					expect(await sale.create()).toMatchObject({
						amount: 200,
						currency: "KES",
					});
				}
			},
			60000,
		);

		test("a damaged earlier claim holds its amount without blocking a smaller refund already in flight", async () => {
			const sale = await pay(1000);
			const { intent, database, billing } = sale;
			const { id } = await sale.create(300);
			await billing.refunds.process({ id });
			await database.pool.query(
				`insert into refunds (currency,id,payment_intent_id,customer_id,amount,provider,status,failed_at,updated_at,provider_metadata)
				values ('KES',gen_random_uuid(),$1,$2,600,'mobile','FAILED',now(),now(),'{"awaiting_receipt":"true"}'::jsonb)`,
				[stripPrefix(intent.id), stripPrefix(intent.customer_id)],
			);
			expect(await sale.send(id)).toMatchObject({ status: "started" });
			expect(await sale.answer(id, true)).toMatchObject({
				status: "SUCCEEDED",
				amount: 300,
				currency: "KES",
			});
			await expect(sale.create(100)).rejects.toMatchObject({
				errorCode: "REFUND_REVERSAL_UNCONFIRMED",
				statusCode: 409,
			});
			expect(sale.calls).toMatchObject([
				{ Amount: 3, TransactionID: "ABC1234567" },
			]);
			expect(
				(
					await database.pool.query(
						"select status, last_error from refunds where amount=600 and currency='KES'",
					)
				).rows,
			).toEqual([{ status: "FAILED", last_error: null }]);
		}, 60000);

		test("a fractional remainder from historical refunds cannot be rounded into another reversal", async () => {
			const { database, intent, create, calls } = await pay(1000);
			await database.pool.query(
				`insert into refunds (currency,id,payment_intent_id,customer_id,amount,provider,status,succeeded_at,updated_at)
				select 'KES',gen_random_uuid(),$1,$2,amount,'mobile','SUCCEEDED',now(),now()
				from (values (334),(333)) as historical(amount)`,
				[stripPrefix(intent.id), stripPrefix(intent.customer_id)],
			);
			await expect(create()).rejects.toMatchObject({
				errorCode: "REFUND_AMOUNT_OFF_STEP",
				statusCode: 400,
			});
			expect(
				(await database.pool.query("select id from refunds")).rowCount,
			).toBe(2);
			expect(calls).toEqual([]);
		}, 60000);

		test("a final KES refund takes exactly the unreserved amount past 500 prior refunds", async () => {
			const { database, intent, create, calls } = await pay(50400);
			await database.pool.query(
				`insert into refunds (currency,id,payment_intent_id,customer_id,amount,provider,status,succeeded_at,updated_at)
				select 'KES',gen_random_uuid(),$1,$2,100,'mobile','SUCCEEDED',now(),now()
				from generate_series(1,501)`,
				[stripPrefix(intent.id), stripPrefix(intent.customer_id)],
			);
			await expect(create(400)).rejects.toMatchObject({
				errorCode: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
				statusCode: 409,
			});
			expect(await create()).toMatchObject({
				status: "PENDING",
				amount: 300,
				currency: "KES",
			});
			expect(calls).toEqual([]);
		}, 60000);
	},
);
