import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { prompt } from "@/test-support/configured-stk";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	callbackFixture,
	expectNoCapture,
} from "./attempt-dual-write/callback-fixture";
import { stkCallbackBody } from "./attempt-dual-write/stk-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"binding unrecorded STK prompts",
	() => {
		const merchant = callbackFixture();
		test.each([
			["PROCESSING", "OUTCOME_UNKNOWN", 48],
			["FAILED", "FAILED", 23],
			["CANCELED", "SUPERSEDED", 25],
		] as const)(
			"501 %s prompts in %s at age %i hours never hide the accepted prompt",
			async (status, attemptStatus, hours) => {
				const h = merchant();
				const charge = await prompt(
					h,
					"TKBULK00" + (hours < 24 ? "01" : hours === 25 ? "02" : "03"),
				);
				const others = await h.db.query(
					`with candidates as (
insert into payment_intents(id, customer_id, amount, currency, status, created_at, canceled_at)
select gen_random_uuid(), p.customer_id,p.amount,p.currency,$2::payment_intent_status,now()-make_interval(hours => $3),case when $2::text='CANCELED' then now() end
from payment_intents p cross join generate_series(1,501) where p.id=$1 returning id)
insert into payment_attempts (id,payment_intent_id,provider,network,account,flow,status,reference,payer_type,payer_identifier,amount,currency,asset_id,asset_symbol,asset_decimals,asset_unit,asset_amount,sent_at)
select gen_random_uuid(), c.id, a.provider,a.network,a.account,a.flow,$4,c.id::text,a.payer_type,a.payer_identifier,a.amount,a.currency,a.asset_id,a.asset_symbol,a.asset_decimals,a.asset_unit,a.asset_amount,now()-make_interval(hours => $3)
from payment_attempts a cross join candidates c where a.id=$5 returning id`,
					[
						stripPrefix(charge.id),
						status,
						hours,
						attemptStatus,
						stripPrefix(charge.attempt.id),
					],
				);
				expect(others.rows).toHaveLength(501);
				await charge.accept();
				await charge.check();
				await charge.verifyCapture();
				const affected = await h.db.query(
					"select count(*)::int as touched from payment_attempts where id=any($1::uuid[]) and (receipt_id is not null or provider_reference is not null)",
					[others.rows.map((row) => row.id)],
				);
				expect(affected.rows).toEqual([{ touched: 0 }]);
			},
		);
		test.each([
			["same phone", "+254712345678"],
			["another phone", "+254711000001"],
		] as const)(
			"a callback signed for a different prompt with %s cannot settle either intent",
			async (_, phone) => {
				const h = merchant();
				const first = await prompt(
					h,
					phone === "+254712345678" ? "TKLEFT0001" : "TKLEFT0002",
				);
				const second = await prompt(
					h,
					phone === "+254712345678" ? "TKRIGHT001" : "TKRIGHT002",
					phone,
				);
				await first.accept(second.success());
				await first.check();
				await second.check();
				await expectNoCapture(h, first.id);
				await expectNoCapture(h, second.id);
				await second.accept();
				await second.check();
				await second.verifyCapture();
				await expectNoCapture(h, first.id);
			},
		);
		test.each([23, 25])(
			"a %i-hour old unacknowledged prompt cannot be identified by phone or amount",
			async (hours) => {
				const h = merchant();
				const phone = "+254712345678";
				const id = await h.createIntent(phone);
				await h.confirm(id);
				h.pushPlans.push({ kind: "hang_up" });
				await h.runInitiations();
				await h.db.update(
					"payment_intents",
					{ created_at: new Date(Date.now() - hours * 3600000) },
					{ id: stripPrefix(id) },
				);
				await h.deliverStkCallback(
					stkCallbackBody("ws_CO_UNREC_" + hours, 0, phone, "TKMISS00" + hours),
				);
				await expectNoCapture(h, id);
				expect(await h.attemptsOf(id)).toMatchObject([
					{
						provider_reference: null,
						receipt_id: null,
						reconciliation_required_at: expect.any(Date),
					},
				]);
			},
		);
	},
);
