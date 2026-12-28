import { setDefaultTimeout } from "bun:test";

import { describe, expect, test } from "vitest";

import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Payer identity on independent Paybill transfers",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		test.each(["254712345678", "2547***678", "a".repeat(64)])(
			"does not report the beneficiary’s phone as the payer for %s",
			async (msisdn) => {
				const { customer, settle, kit } = fixture();
				const owner = await customer("+254711333444");
				const receipt = await settle(
					paybill("QKPHONE001", owner.account_reference!, "500", msisdn),
				);
				expect(receipt).toMatchObject({
					status: "SETTLED",
					normalized_payer_phone_number: null,
					payer_is_masked: true,
				});
				const intent = receipt!.payment_intent_id!;
				const payer = await kit.internalAdapter.findPaymentIntentPayer(intent);
				const attempts =
					await kit.internalAdapter.listPaymentAttemptsForIntent(intent);
				expect({
					intentPhone: payer?.phone_number,
					attemptPayers: attempts.map((a) => a.payer_identifier),
				}).toEqual({ intentPhone: null, attemptPayers: [null] });
			},
		);
	},
);
