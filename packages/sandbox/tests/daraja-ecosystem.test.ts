import { describe, expect, it } from "bun:test";

import * as z from "zod";

import { createSandbox, SANDBOX_SHORTCODE } from "../src/index";

const readJson = async <Schema extends z.ZodType>(
	response: Response,
	schema: Schema,
): Promise<z.output<Schema>> => schema.parse(await response.json());

const issueToken = async (
	sandbox: ReturnType<typeof createSandbox>,
): Promise<string> => {
	const response = await sandbox.fetch(
		new Request(
			"http://127.0.0.1:8989/oauth/v1/generate?grant_type=client_credentials",
			{
				headers: {
					authorization: `Basic ${btoa("local:local")}`,
				},
			},
		),
	);
	const payload = await readJson(
		response,
		z.object({ access_token: z.string() }),
	);
	return payload.access_token;
};

interface DeliveredDarajaCallback {
	readonly url: string;
	readonly body: {
		readonly Result?: { readonly ResultCode?: number };
		readonly TransID?: string;
		readonly BillRefNumber?: string;
		readonly TransactionType?: string;
	};
}

const parseDeliveredBody = async (
	request: Request,
): Promise<DeliveredDarajaCallback["body"]> => {
	// SAFETY: sandbox delivers JSON callback objects matching Daraja webhook envelopes.
	return (await request.json()) as DeliveredDarajaCallback["body"];
};

describe("Daraja ecosystem (C2B, B2C, reversal, status, balance, and wallet ledger)", () => {
	it("registers C2B URLs, validates/rejects at ValidationURL, moves KES wallet balances, and delivers ConfirmationURL", async () => {
		const deliveredCallbacks: DeliveredDarajaCallback[] = [];
		let rejectValidation = false;

		const sandbox = createSandbox({
			now: () => new Date("2026-12-31T23:59:59Z"),
			callbackDelayMs: 0,
			deliver: async (request) => {
				const body = await parseDeliveredBody(request);
				deliveredCallbacks.push({ url: request.url, body });
				if (request.url.endsWith("/c2b/validate")) {
					return Response.json({
						ResultCode: rejectValidation ? "C2B00012" : 0,
						ResultDesc: rejectValidation ? "Rejected" : "Accepted",
					});
				}
				return Response.json({ ResultCode: 0, ResultDesc: "Accepted" });
			},
		});

		const token = await issueToken(sandbox);

		// 1. Register C2B URLs
		const regRes = await sandbox.fetch(
			new Request("http://127.0.0.1:8989/mpesa/c2b/v2/registerurl", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					ShortCode: SANDBOX_SHORTCODE,
					ResponseType: "Cancelled",
					ValidationURL: "http://127.0.0.1:3000/c2b/validate",
					ConfirmationURL: "http://127.0.0.1:3000/c2b/confirm",
				}),
			}),
		);
		expect(regRes.status).toBe(200);

		// 2. Rejected by ValidationURL -> no balance change, no confirmation callback
		rejectValidation = true;
		const rejectedSim = await sandbox.fetch(
			new Request("http://127.0.0.1:8989/mpesa/c2b/v1/simulate", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					ShortCode: SANDBOX_SHORTCODE,
					CommandID: "CustomerPayBillOnline",
					Amount: 1500,
					Msisdn: "254712345678",
					BillRefNumber: "INV-001",
				}),
			}),
		);
		const rejectedJson = await readJson(
			rejectedSim,
			z.object({ ResponseCode: z.string() }),
		);
		expect(rejectedJson.ResponseCode).toBe("1");
		expect(sandbox.daraja.listLedger()).toHaveLength(0);

		// 3. Accepted by ValidationURL -> moves KES 1500 (150,000 minor units) and delivers ConfirmationURL
		rejectValidation = false;
		const acceptedSim = await sandbox.fetch(
			new Request("http://127.0.0.1:8989/mpesa/c2b/v1/simulate", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					ShortCode: SANDBOX_SHORTCODE,
					CommandID: "CustomerPayBillOnline",
					Amount: 1500,
					Msisdn: "254712345678",
					BillRefNumber: "INV-001",
				}),
			}),
		);
		const acceptedJson = await readJson(
			acceptedSim,
			z.object({
				ResponseCode: z.string(),
				TransID: z.string(),
			}),
		);
		expect(acceptedJson.ResponseCode).toBe("0");
		await sandbox.callbacksSettled();

		const confirmEvent = deliveredCallbacks.find((entry) =>
			entry.url.endsWith("/c2b/confirm"),
		);
		expect(confirmEvent).toBeDefined();
		expect(confirmEvent?.body.TransID).toBe(acceptedJson.TransID);
		expect(confirmEvent?.body).toMatchObject({ TransTime: "20270101025959" });
		expect(confirmEvent?.body.BillRefNumber).toBe("INV-001");

		// 4. Insufficient customer balance fails cleanly
		await sandbox.fetch(
			new Request("http://127.0.0.1:8989/sandbox/wallets/fund", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					accountId: "254700000001",
					amountMinorUnits: 5000, // KES 50
					kind: "customer",
				}),
			}),
		);
		const lowBalRes = await sandbox.fetch(
			new Request("http://127.0.0.1:8989/sandbox/c2b/simulate", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					ShortCode: SANDBOX_SHORTCODE,
					Amount: 500, // KES 500 > KES 50
					Msisdn: "254700000001",
				}),
			}),
		);
		expect(lowBalRes.status).toBe(400);
	});

	it("handles B2C disbursements, reversals, duplicate reversal refusal, transaction status, and account balance", async () => {
		const deliveredCallbacks: DeliveredDarajaCallback[] = [];
		const sandbox = createSandbox({
			now: () => new Date("2026-12-31T23:59:59Z"),
			callbackDelayMs: 0,
			deliver: async (request) => {
				const body = await parseDeliveredBody(request);
				deliveredCallbacks.push({ url: request.url, body });
				return Response.json({ ok: true });
			},
		});
		const token = await issueToken(sandbox);

		// 1. Seed a C2B payment so we have a transaction to query and reverse
		const c2bRes = await sandbox.fetch(
			new Request("http://127.0.0.1:8989/sandbox/c2b/simulate", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					ShortCode: SANDBOX_SHORTCODE,
					Amount: 2000,
					Msisdn: "254799000111",
					BillRefNumber: "ACC-42",
				}),
			}),
		);
		const { TransID } = await readJson(
			c2bRes,
			z.object({ TransID: z.string() }),
		);

		// 2. B2C payout disbursement
		const b2cRes = await sandbox.fetch(
			new Request("http://127.0.0.1:8989/mpesa/b2c/v3/paymentrequest", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					PartyA: SANDBOX_SHORTCODE,
					PartyB: "254799000222",
					Amount: 1000,
					ResultURL: "http://127.0.0.1:3000/b2c/result",
				}),
			}),
		);
		expect(b2cRes.status).toBe(200);

		// 3. Transaction status query on the C2B receipt
		const statusRes = await sandbox.fetch(
			new Request("http://127.0.0.1:8989/mpesa/transactionstatus/v1/query", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					TransactionID: TransID,
					ResultURL: "http://127.0.0.1:3000/status/result",
				}),
			}),
		);
		expect(statusRes.status).toBe(200);

		// 4. Reverse the C2B payment, then attempt a duplicate reversal
		await sandbox.fetch(
			new Request("http://127.0.0.1:8989/mpesa/reversal/v1/request", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					TransactionID: TransID,
					Amount: 2000,
					ResultURL: "http://127.0.0.1:3000/reversal/result",
				}),
			}),
		);
		await sandbox.fetch(
			new Request("http://127.0.0.1:8989/mpesa/reversal/v1/request", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					TransactionID: TransID,
					Amount: 2000,
					ResultURL: "http://127.0.0.1:3000/reversal/duplicate",
				}),
			}),
		);

		// 5. Account balance inquiry
		await sandbox.fetch(
			new Request("http://127.0.0.1:8989/mpesa/accountbalance/v1/query", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					PartyA: SANDBOX_SHORTCODE,
					ResultURL: "http://127.0.0.1:3000/balance/result",
				}),
			}),
		);

		await sandbox.callbacksSettled();

		const b2cCb = deliveredCallbacks.find((c) => c.url.endsWith("/b2c/result"));
		const statusCb = deliveredCallbacks.find((c) =>
			c.url.endsWith("/status/result"),
		);
		const revCb = deliveredCallbacks.find((c) =>
			c.url.endsWith("/reversal/result"),
		);
		const dupRevCb = deliveredCallbacks.find((c) =>
			c.url.endsWith("/reversal/duplicate"),
		);
		const balCb = deliveredCallbacks.find((c) =>
			c.url.endsWith("/balance/result"),
		);

		expect(b2cCb?.body.Result?.ResultCode).toBe(0);
		expect(statusCb?.body.Result?.ResultCode).toBe(0);
		expect(revCb?.body.Result?.ResultCode).toBe(0);
		expect(dupRevCb?.body.Result?.ResultCode).toBe(21);
		expect(balCb?.body.Result).toMatchObject({
			ResultParameters: {
				ResultParameter: expect.arrayContaining([
					{ Key: "BOCompletedTime", Value: 20270101025959 },
				]),
			},
		});
		expect(JSON.stringify(balCb?.body)).toContain("Working Account|KES|");

		// 6. Reset clears ledger
		await sandbox.fetch(
			new Request("http://127.0.0.1:8989/sandbox/reset", { method: "POST" }),
		);
		expect(sandbox.daraja.listLedger()).toHaveLength(0);
	});
});
