import { providerPaymentError } from "@senly/errors";
import { MPESA_ERROR_SOURCE } from "@senly/provider/daraja/errors";
import { afterEach, expect, test, vi } from "vitest";

import { accepted, callOptions } from "./client-fixture";
import { connectDaraja, token } from "./token-provider-fixture";

const ids = { CheckoutRequestID: "ws_CO_1", MerchantRequestID: "mr_1" };
const code = "SFC_IC0003";

async function acceptedPrompt() {
	let address = "";
	const { provider, prompt } = await connectDaraja((url, init) => {
		if (init.method === "GET") return token();
		if (url.endsWith("/mpesa/stkpush/v1/processrequest")) {
			address = JSON.parse(String(init.body)).CallBackURL;
			return accepted();
		}
		return Response.json({
			...ids,
			ResponseCode: "0",
			ResultCode: code,
			ResultDesc: "The operator does not exist.",
		});
	});
	const sent = await prompt("pi_1");
	if (sent.kind !== "started" || !sent.evidence)
		throw new Error("Expected a signed STK acceptance");
	const { evidence, providerReference } = sent;
	const query = (...callbacks: string[]) =>
		provider.collect!.query(
			{
				reference: "pi_1",
				providerReference,
				evidence: [evidence, ...callbacks],
			},
			callOptions.signal,
		);
	return { provider, address, query };
}

afterEach(() => vi.unstubAllGlobals());

test("a final STK query failure keeps SFC_IC0003 through payment error mapping", async () => {
	const { query } = await acceptedPrompt();
	const result = await query();
	if (result.status !== "failed") throw new Error("Expected a failed payment");
	expect(result).toMatchObject({
		providerCode: code,
		providerReference: ids.CheckoutRequestID,
		money: { amount: 10_000, currency: "KES" },
	});
	expect(
		providerPaymentError(
			"collect",
			result.providerCode,
			new Date(),
			MPESA_ERROR_SOURCE,
		).error.provider_code,
	).toBe(code);
});

test("a verified STK success conflicting with SFC_IC0003 requires review", async () => {
	const { provider, address, query } = await acceptedPrompt();
	const route = provider.callbacks.find((item) => item.name === "stk");
	if (!route) throw new Error("Missing STK route");
	const stkCallback = {
		...ids,
		ResultCode: 0,
		ResultDesc: "Success",
		CallbackMetadata: {
			Item: [
				{ Name: "Amount", Value: 100 },
				{ Name: "MpesaReceiptNumber", Value: "LK451H35OP" },
				{ Name: "TransactionDate", Value: 20171104184944 },
				{ Name: "PhoneNumber", Value: 254712345678 },
			],
		},
	};
	const event = await route.dispatch(
		{
			query: new URL(address).searchParams,
			headers: new Headers(),
			sourceIp: "196.201.214.200",
			receivedAt: new Date(),
			body: new TextEncoder().encode(JSON.stringify({ Body: { stkCallback } })),
		},
		callOptions.signal,
	);
	if (event.kind !== "event" || !event.evidence)
		throw new Error("Expected verified STK evidence");
	expect(await query(event.evidence)).toEqual({
		status: "review",
		reason: "conflicting_evidence",
	});
});
