import { setDefaultTimeout } from "bun:test";

import { describe, expect, test } from "vitest";

import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Retrying interrupted Paybill verification",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		test.each([17, 26, 100000001, 100000002, "SFC_IC0003"])(
			"does not consume a receipt on a failed lookup with code %s",
			async (code) => {
				const { pull, ledger, invoice, receive, counts } = fixture();
				const body = paybill("QKSTATUS02", (await invoice()).number);
				const { verify } = await receive(body);
				pull.respond = () =>
					Response.json({
						ResponseCode: String(code),
						ResponseMessage: "Service unavailable",
						Response: [],
					});
				await expect(verify()).rejects.toThrow();
				expect(await counts()).toMatchObject({
					receipts: 1,
					paid: 0,
					transactions: 0,
				});
				pull.respond = undefined;
				ledger.set(body.TransID, body);
				expect(await verify()).toEqual({ status: "credited" });
				expect(await verify()).toEqual({ status: "unchanged" });
				expect(await counts()).toEqual({
					receipts: 1,
					transactions: 1,
					intents: 1,
					credits: 1,
					paid: 1,
				});
			},
		);
	},
);
