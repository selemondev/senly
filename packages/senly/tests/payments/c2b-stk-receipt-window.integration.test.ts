import { setDefaultTimeout } from "bun:test";

import { money } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { claimProof } from "@/core/payments/configured-settlement";
import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"STK and Paybill proof ownership",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		test.each([0, 3600000])(
			"an STK proof issued %s ms after intent creation cannot also credit a Paybill balance",
			async (delay) => {
				const { kit, context, customer, time, counts, ledger, receive, post } =
					fixture();
				const owner = await customer();
				const body = paybill("QKSTK00001", owner.account_reference!);
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: 10000,
					currency: "KES",
					provider: "mobile",
					customer_id: owner.id,
					phone_number: "+254711333444",
				});
				await kit.pool.query(
					"update payment_intents set status='SUCCEEDED',created_at=$2,completed_at=$3,updated_at=$3 where id=$1",
					[stripPrefix(intent.id), new Date(time.getTime() - delay), time],
				);
				const source = context.paymentRegistry.configured!.sources.find(
					(s) => s.registration === "mobile",
				)!;
				await claimProof(
					context,
					source,
					{
						status: "succeeded",
						reference: "STK_ORDER",
						providerReference: "ws_CO_123",
						transactionId: body.TransID,
						account: source.account,
						occurredAt: time,
						money: money(10000, "KES"),
					},
					stripPrefix(intent.id),
					null,
				);
				ledger.set(body.TransID, body);
				const { verify, row } = await receive(body);
				expect(await verify()).toEqual({ status: "unchanged" });
				await post(body);
				expect(await verify()).toEqual({ status: "unchanged" });
				expect(
					await kit.internalAdapter.findPaymentReceiptById(row.id),
				).toMatchObject({ status: "NEEDS_REVIEW", payment_intent_id: null });
				expect(await counts()).toEqual({
					receipts: 1,
					intents: 1,
					credits: 0,
					transactions: 0,
					paid: 0,
				});
				expect(
					(
						await kit.pool.query(
							"select payment_intent_id from provider_event_records where event_type='provider.payment'",
						)
					).rows,
				).toEqual([{ payment_intent_id: stripPrefix(intent.id) }]);
			},
		);
	},
);
