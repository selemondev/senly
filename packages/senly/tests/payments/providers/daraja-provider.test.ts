import type { STKQueryResponse } from "@senly/provider/daraja/contracts";
import { afterEach, expect, test, vi } from "vitest";

import { accepted, callOptions } from "../../providers/daraja/client-fixture";
import {
	connectDaraja,
	token,
} from "../../providers/daraja/token-provider-fixture";
afterEach(() => vi.unstubAllGlobals());
const response = (overrides: Partial<STKQueryResponse>): STKQueryResponse => ({
	ResponseCode: "0",
	ResponseDescription: "ok",
	MerchantRequestID: "mr_1",
	CheckoutRequestID: "ws_CO_1",
	ResultCode: "0",
	ResultDesc: "ok",
	...overrides,
});

const FINAL_FAILURE_CODES = [
	"1",
	"2",
	"3",
	"4",
	"8",
	"17",
	"1019",
	"1025",
	"1032",
	"1037",
	"2001",
	"2028",
	"8006",
	"SFC_IC0003",
];

async function query(reply: Response) {
	const { provider, prompt } = await connectDaraja((url, init) =>
		init.method === "GET"
			? token()
			: url.endsWith("/query")
				? reply
				: accepted(),
	);
	const started = await prompt("pi1");
	if (started.kind !== "started" || !started.evidence)
		throw new Error("Missing accepted prompt");
	return provider.collect!.query!(
		{
			reference: "pi1",
			providerReference: started.providerReference,
			evidence: [started.evidence],
		},
		callOptions.signal,
	);
}
test.each(FINAL_FAILURE_CODES)(
	"a verified refusal with code %s fails the attempt",
	async (ResultCode) => {
		expect(await query(Response.json(response({ ResultCode })))).toMatchObject({
			status: "failed",
			providerCode: ResultCode,
			money: { amount: 10000, currency: "KES" },
		});
	},
);
test.each([
	[{ CheckoutRequestID: "ws_CO_other" }, "review"],
	[{ MerchantRequestID: "another_merchant_request" }, "review"],
	[{ ResponseCode: "1" }, "pending"],
	[{ ResultCode: "4999" }, "pending"],
	[{ ResultCode: "0" }, "review"],
] as const)(
	"an unreceipted query with %j requires %s",
	async (overrides, status) => {
		expect(await query(Response.json(response(overrides)))).toMatchObject({
			status,
		});
	},
);
test("a query error cannot settle the intent", async () => {
	await expect(
		query(
			Response.json(
				{
					errorCode: "500.001.1001",
					errorMessage: "The transaction does not Exist",
				},
				{ status: 500 },
			),
		),
	).rejects.toMatchObject({ context: { provider_code: "500.001.1001" } });
});
