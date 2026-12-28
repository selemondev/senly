import { setDefaultTimeout } from "bun:test";

import { parseTransactionStatusResultBody } from "@senly/provider/daraja/contracts";
import { describe, expect, test } from "vitest";

import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";

describe.skipIf(paybillUnavailable !== null)(
	"Daraja result codes in Paybill proof",
	() => {
		setDefaultTimeout(60000);
		const fixture = usePaybill();

		test.each([
			[2001, "The initiator information is invalid."],
			[2028, "The request is not permitted according to product assignment."],
			[8006, "The security credential is locked."],
			[21, "The initiator is not allowed to initiate this request."],
			[100000011, "System is busy. Please try again later."],
			[1, "The balance is insufficient for the transaction."],
			[500, "Transaction not found."],
			["SFC_IC0001", "The transaction does not exist."],
			["R000001", "The transaction is not available for reversal."],
		] as const)(
			"keeps a receipt pending on ResultCode %s despite an otherwise matching row",
			async (code, description) => {
				const status = parseTransactionStatusResultBody({
					Result: {
						ConversationID: "AG_1",
						OriginatorConversationID: "OC_1",
						ResultType: 0,
						TransactionID: "",
						ResultCode: code,
						ResultDesc: description,
					},
				});
				expect(status).toMatchObject({
					result_code: code,
					result_desc: description,
				});
				const { receive, pull, invoice, counts, time } = fixture();
				const { number } = await invoice();
				const body = paybill("QKSTATUS01", number);
				const { verify } = await receive(body);
				pull.respond = (offset) =>
					offset === 0
						? Response.json({
								ResponseCode: "1000",
								ResponseMessage: "Success",
								Response: [
									[
										{
											transactionId: body.TransID,
											billreference: number,
											amount: body.TransAmount,
											trxDate: time.toISOString(),
											transactiontype: "c2b-pay-bill-debit",
											ResultCode: status.result_code,
										},
									],
								],
							})
						: undefined;
				expect(await verify()).toEqual({ status: "unchanged" });
				expect(await counts()).toEqual({
					receipts: 1,
					transactions: 0,
					intents: 0,
					credits: 0,
					paid: 0,
				});
			},
		);
	},
);
