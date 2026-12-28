import { randomUUID } from "node:crypto";

import { Currency, EventsEnum, TransactionStatus } from "@senly/shared";
import { beforeEach, describe, expect, test } from "vitest";

import { lateCheckoutCreditKey } from "@/core/checkout/late-payment-credit";
import { creditBalance } from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import { recordExternalReversal } from "@/core/payments/external-reversal";
import type { InternalAdapter } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";
describe.skipIf(refundUnavailable !== null)(
	"recordExternalReversal (real PostgreSQL)",
	() => {
		const pay = darajaRefundFixture();
		let sale: Awaited<ReturnType<typeof pay>>;
		const writer = {
			apiVersion: DEFAULT_VERSION,
			requestId: "external-reversal",
		};
		beforeEach(async () => {
			sale = await pay(1000);
		}, 60000);
		async function paid() {
			const { intent } = sale;
			const [payment] =
				await sale.ctx.internalAdapter.findTransactionsByPaymentIntent(
					intent.id,
				);
			if (!payment) throw new Error("Expected a captured payment");
			return { intent, payment };
		}
		const transactionStatus = async (id: string) => {
			const { rows } = await sale.database.pool.query<{ status: string }>(
				"select status from transactions where id = $1",
				[stripPrefix(id)],
			);
			return rows[0]?.status;
		};

		test("uses the latest attempt provider and keeps the updated payer phone", async () => {
			const { intent } = await paid();
			await sale.database.unguardedQuery(
				["payment_intents"],
				`update payment_intents set metadata=coalesce(metadata, '{}'::jsonb) || $2::jsonb where id=$1`,
				[
					stripPrefix(intent.id),
					JSON.stringify({
						_senly_provider: "previous",
						_senly_phone_number: "+254711111222",
					}),
				],
			);
			const store = sale.ctx.internalAdapter;
			expect(await store.findPaymentIntentPayer(intent.id)).toEqual({
				provider: "mobile",
				phone_number: "+254711111222",
			});
			const result = await recordExternalReversal(
				store,
				sale.ctx.adapter,
				{ paymentIntentId: intent.id, providerReference: "RVS_OWNER" },
				writer,
			);
			expect(result.refund.provider).toBe("mobile");
		});

		test("keeps an external reversal local to the provider that owns its reference", async () => {
			const first = await paid();
			const second = await sale.purchase(1000);
			const reference = "shared-reference";
			await sale.database.pool.query(
				`insert into refunds (id,payment_intent_id,customer_id,provider,provider_reference,reason,amount,currency,status,succeeded_at) values ($1,$2,$3,'other',$4,'EXTERNAL_REVERSAL',1000,'KES','SUCCEEDED',now())`,
				[
					randomUUID(),
					stripPrefix(first.intent.id),
					stripPrefix(first.intent.customer_id),
					reference,
				],
			);
			const record = () =>
				recordExternalReversal(
					sale.ctx.internalAdapter,
					sale.ctx.adapter,
					{ paymentIntentId: second.intent.id, providerReference: reference },
					writer,
				);
			const reversal = await record();
			expect(reversal.created).toBe(true);
			expect(reversal.refund.provider).toBe("mobile");
			expect(await record()).toMatchObject({
				created: false,
				refund: { id: reversal.refund.id },
			});
			expect(
				await sale.ctx.internalAdapter.findRefundByProviderReference({
					provider: "other",
					reference,
				}),
			).toMatchObject({ payment_intent_id: first.intent.id });
			expect(
				await sale.ctx.internalAdapter.findRefundByProviderReference({
					provider: "missing",
					reference,
				}),
			).toBeNull();
		});
		test("marks the completed payment REVERSED when the reversal covers the whole intent", async () => {
			const { intent, payment } = await paid();

			const reversal = await recordExternalReversal(
				sale.ctx.internalAdapter,
				sale.ctx.adapter,
				{ paymentIntentId: intent.id, providerReference: "RVS_FULL" },
				writer,
			);

			expect(reversal.reversedTransaction?.status).toBe(
				TransactionStatus.REVERSED,
			);
			expect(await transactionStatus(payment.id)).toBe(
				TransactionStatus.REVERSED,
			);
			expect(reversal.events.map((event) => event.type)).toContain(
				EventsEnum.TRANSACTION_REVERSED,
			);
		});

		test("leaves the payment alone when another writer moved it off COMPLETED after the read", async () => {
			const { intent, payment } = await paid();
			const racing: InternalAdapter = {
				...sale.ctx.internalAdapter,
				findTransactionsByPaymentIntent: async (paymentIntentId) => {
					const rows =
						await sale.ctx.internalAdapter.findTransactionsByPaymentIntent(
							paymentIntentId,
						);
					await sale.database.pool.query(
						"update transactions set status = 'FAILED' where id = $1",
						[stripPrefix(payment.id)],
					);
					return rows;
				},
			};

			const reversal = await recordExternalReversal(
				racing,
				sale.ctx.adapter,
				{ paymentIntentId: intent.id, providerReference: "RVS_RACE" },
				writer,
			);

			expect(reversal.reversedTransaction).toBeNull();
			expect(await transactionStatus(payment.id)).toBe(
				TransactionStatus.FAILED,
			);
			expect(reversal.events.map((event) => event.type)).not.toContain(
				EventsEnum.TRANSACTION_REVERSED,
			);
		});

		test("reverses only what a late-payment credit left refundable", async () => {
			const { intent } = await paid();
			await creditBalance(
				sale.ctx.internalAdapter,
				sale.ctx.adapter,
				{
					customerId: intent.customer_id,
					type: "ADJUSTMENT",
					amount: 600,
					currency: Currency.KES,
					paymentIntentId: intent.id,
					idempotencyKey: lateCheckoutCreditKey("expired_checkout", intent.id),
				},
				writer,
			);

			const whole = await recordExternalReversal(
				sale.ctx.internalAdapter,
				sale.ctx.adapter,
				{
					paymentIntentId: intent.id,
					providerReference: "RVS_WHOLE",
					amount: 1000,
				},
				writer,
			).then(
				() => null,
				(error: { errorCode?: string }) => error.errorCode,
			);
			const rest = await recordExternalReversal(
				sale.ctx.internalAdapter,
				sale.ctx.adapter,
				{ paymentIntentId: intent.id, providerReference: "RVS_REST" },
				writer,
			);

			expect({ whole, rest: rest.refund.amount }).toEqual({
				whole: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
				rest: 400,
			});
		});
	},
);
