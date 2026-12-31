import {
	parseStkCallbackBody,
	redactCallbackBody,
} from "@senly/provider/daraja/contracts";
import { afterEach, describe, expect, test, vi } from "vitest";

import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";

const stkSuccessWithBalanceItem = {
	Body: {
		stkCallback: {
			MerchantRequestID: "21605-295434-4",
			CheckoutRequestID: "ws_CO_04112017184930742",
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			CallbackMetadata: {
				Item: [
					{ Name: "Amount", Value: 1 },
					{ Name: "MpesaReceiptNumber", Value: "LK451H35OP" },
					{ Name: "Balance" },
					{ Name: "TransactionDate", Value: 20171104184944 },
					{ Name: "PhoneNumber", Value: 254706506361 },
				],
			},
		},
	},
};

const documentedReversalSuccess = {
	Result: {
		ResultType: 0,
		ResultCode: 0,
		ResultDesc: "The service request is processed successfully.",
		OriginatorConversationID: "dad6-4c34-8787-c8cb963a496d1268232",
		ConversationID: "AG_20211114_201018edbbf9f1582eaa",
		TransactionID: "SKE52PAWR9",
		ResultParameters: {
			ResultParameter: [
				{
					Key: "DebitAccountBalance",
					Value: "Utility Account|KES|7722179.62|7722179.62|0.00|0.00",
				},
				{ Key: "Amount", Value: 1.0 },
				{ Key: "TransCompletedTime", Value: 20211114132711 },
				{ Key: "OriginalTransactionID", Value: "SKC82PACB8" },
				{ Key: "Charge", Value: 0.0 },
				{
					Key: "CreditPartyPublicName",
					Value: "254705912645 - NICHOLAS JOHN SONGOK",
				},
				{
					Key: "DebitPartyPublicName",
					Value: "600992 - Safaricom Daraja 992",
				},
			],
		},
		ReferenceData: {
			ReferenceItem: {
				Key: "QueueTimeoutURL",
				Value:
					"https://internalsandbox.safaricom.co.ke/mpesa/reversalresults/v1/submit",
			},
		},
	},
};

const signal = new AbortController().signal;
const payment = {
	reference: "attempt-sample",
	idempotencyKey: "once",
	money: { amount: 100, currency: "KES" as const },
};
const callback = stkSuccessWithBalanceItem.Body.stkCallback;
const items = callback.CallbackMetadata.Item;
const stkBodyWith = (
	Item: readonly { Name: string; Value?: string | number | null }[],
) => ({ Body: { stkCallback: { ...callback, CallbackMetadata: { Item } } } });
type StkSample = ReturnType<typeof stkBodyWith>;
const capture = async () => {
	const addresses = new Map<string, string>();
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		if (init.method === "GET")
			return Response.json({ access_token: "test", expires_in: 3599 });
		const data = JSON.parse(String(init.body));
		if (url.endsWith("/mpesa/reversal/v1/request")) {
			addresses.set("reversal", data.ResultURL);
			const { ConversationID, OriginatorConversationID } =
				documentedReversalSuccess.Result;
			return Response.json({
				ResponseCode: "0",
				ConversationID,
				OriginatorConversationID,
			});
		}
		if (url.endsWith("/mpesa/stkpush/v1/processrequest"))
			addresses.set("stk", data.CallBackURL);
		const { MerchantRequestID, CheckoutRequestID } = callback;
		return Response.json({
			MerchantRequestID,
			CheckoutRequestID,
			ResponseCode: "0",
			ResultCode: "0",
		});
	});
	const provider = await testDarajaProvider(darajaFixtureEnv()).connect({
		mode: "test",
		key: "shop",
		baseURL: "https://shop.example/billing",
	});
	const receive = (
		name: "stk" | "reversal",
		payload: StkSample | typeof documentedReversalSuccess,
	) => {
		const route = provider.callbacks.find((item) => item.name === name);
		const address = addresses.get(name);
		if (!route || !address) throw new Error("Missing callback address");
		expect(address.split("?")[0]).toBe(route.url);
		return route.dispatch(
			{
				query: new URL(address).searchParams,
				headers: new Headers(),
				sourceIp: "196.201.214.200",
				receivedAt: new Date(),
				body: new TextEncoder().encode(JSON.stringify(payload)),
			},
			signal,
		);
	};
	return { provider, receive };
};
async function prompt() {
	const { provider, receive } = await capture();
	const port = provider.collect!;
	const accepted = await port.send(
		{ ...payment, method: "mpesa", payer: { phone: "254706506361" } },
		signal,
	);
	if (accepted.type !== "started" || !accepted.evidence)
		throw new Error("Missing acceptance");
	const { evidence, providerReference } = accepted;
	return {
		receive: (body: StkSample) => receive("stk", body),
		query: (notice: string) =>
			port.query(
				{
					reference: payment.reference,
					providerReference,
					evidence: [evidence, notice],
				},
				signal,
			),
	};
}
afterEach(() => vi.unstubAllGlobals());

describe("Safaricom callback samples", () => {
	test("an authenticated STK callback with a valueless Balance item agrees with the independent query", async () => {
		const { receive, query } = await prompt();
		const event = await receive(stkSuccessWithBalanceItem);
		if (event.type !== "event" || !event.evidence)
			throw new Error("Missing callback evidence");
		expect(event.reference).toBe("attempt-sample");
		expect(await query(event.evidence)).toMatchObject({
			status: "succeeded",
			money: { amount: 100, currency: "KES" },
			transactionId: "LK451H35OP",
		});
	});
	test("the documented reversal result matches the signed request and the original receipt", async () => {
		const { provider, receive } = await capture();
		const port = provider.refund!;
		const accepted = await port.send(
			{ ...payment, originalTransactionId: "SKC82PACB8" },
			signal,
		);
		if (accepted.type !== "started" || !accepted.evidence)
			throw new Error("Missing reversal acceptance");
		const event = await receive("reversal", documentedReversalSuccess);
		if (event.type !== "event" || !event.evidence)
			throw new Error("Missing callback evidence");
		expect(event.reference).toBe("attempt-sample");
		expect(
			await port.query(
				{
					reference: payment.reference,
					providerReference: accepted.providerReference,
					evidence: [accepted.evidence, event.evidence],
				},
				signal,
			),
		).toMatchObject({
			status: "succeeded",
			transactionId: "SKE52PAWR9",
			originalTransactionId: "SKC82PACB8",
			money: { amount: 100, currency: "KES" },
		});
	});
	test.each(["Amount", "MpesaReceiptNumber"])(
		"refuses a success whose %s item has a missing or null value",
		async (name) => {
			const { receive } = await prompt();
			for (const Value of [undefined, null]) {
				const body = stkBodyWith(
					items.map((item) =>
						item.Name === name ? { Name: name, Value } : item,
					),
				);
				expect(await receive(body)).toEqual({ type: "untrusted" });
			}
		},
	);
	test.each(["PhoneNumber", "TransactionDate"])(
		"a valueless %s preserves amount and receipt but cannot independently prove a success",
		async (name) => {
			const { receive, query } = await prompt();
			const body = stkBodyWith(
				items.map((item) => (item.Name === name ? { Name: name } : item)),
			);
			const parsed = parseStkCallbackBody(body);
			expect(parsed).toMatchObject({
				amount: 100,
				provider_receipt_number: "LK451H35OP",
			});
			expect(JSON.stringify(parsed)).not.toContain("undefined");
			const event = await receive(body);
			if (event.type !== "event" || !event.evidence)
				throw new Error("Missing evidence");
			expect(await query(event.evidence)).toMatchObject({
				status: "review",
				reason: "incomplete_evidence",
			});
		},
	);
	test("a null Balance item preserves amount and receipt", () => {
		const body = stkBodyWith(
			items.map((item) =>
				item.Name === "Balance" ? { Name: "Balance", Value: null } : item,
			),
		);
		expect(parseStkCallbackBody(body)).toMatchObject({
			amount: 100,
			provider_receipt_number: "LK451H35OP",
		});
	});
});

describe("callback redaction", () => {
	test("keeps the receipt and only the last three digits of a nested STK phone", () => {
		expect(redactCallbackBody(stkSuccessWithBalanceItem)).toEqual(
			stkBodyWith(
				items.map((item) =>
					item.Name === "PhoneNumber" ? { ...item, Value: "****361" } : item,
				),
			),
		);
	});
	test.each([
		["254700000001", "****001"],
		["a".repeat(64), "[redacted]"],
	])("protects Paybill names and the payer's MSISDN %s", (MSISDN, expected) => {
		const posted = {
			TransID: "QKTRANS002",
			MSISDN,
			FirstName: "Wanjiru",
			MiddleName: "Njeri",
			LastName: "Kamau",
		};
		expect(redactCallbackBody(posted)).toEqual({
			TransID: "QKTRANS002",
			MSISDN: expected,
			FirstName: "[redacted]",
			MiddleName: "[redacted]",
			LastName: "[redacted]",
		});
	});
});
