import { inspect } from "node:util";

import type {
	ConnectedProvider,
	ProviderFact,
	QueryResult,
	SendInput,
	StartResult,
} from "@senly/provider";
import type { DarajaFetchResponse } from "@senly/provider/daraja/client";
import type { DarajaSettings } from "@senly/provider/daraja/protocol";
import { expect, vi } from "vitest";
import * as z from "zod";

import { assertInvariants } from "@/core/invariants";
import type {
	LedgerLeg,
	PaymentAttemptRow,
	PaymentIntentRow,
	PaymentReceiptRow,
	PayoutRow,
	RefundRow,
	SettlementRow,
	Snapshot,
	StatusTransition,
} from "@/core/invariants";
import { testDarajaProvider } from "@/test-support/daraja";

import type {
	ConformanceCase,
	ConformanceProvider,
	EffectKind,
	ProviderFault,
} from "../conformance/adapter";

const BASE_URL = "https://billing.conformance-7c1e.test/api/billing";
const TRUSTED_IP = "198.51.100.7";

const SETTINGS: DarajaSettings = {
	environment: "sandbox",
	stkTarget: { transactionType: "paybill" },
	callbackSourceIps: [TRUSTED_IP],
	callbackTokenSecret: "cts-conformance-0b9c51",
	collect: {
		consumerKey: "ck-conformance-7f3a20",
		consumerSecret: "cs-conformance-91bd44",
		businessShortCode: "600984",
		passKey: "pk-conformance-c40e87",
	},
	refund: {
		initiator: {
			name: "init-conformance-55aa13",
			securityCredential: "sc-conformance-e1f2d9",
			password: undefined,
		},
	},
	payout: {
		tokenApp: "primary",
		consumerKey: "ck-conformance-7f3a20",
		consumerSecret: "cs-conformance-91bd44",
		shortCode: "600984",
		initiator: {
			name: "init-b2c-conformance-6d02",
			securityCredential: "sc-b2c-conformance-a37c",
			password: undefined,
		},
	},
	balance: {
		initiator: {
			name: "init-conformance-55aa13",
			securityCredential: "sc-conformance-e1f2d9",
			password: undefined,
		},
	},
	pull: {
		nominatedNumber: "254799000111",
		lookbackHours: 2,
	},
};

const OPTION_VALUES = [
	BASE_URL,
	"cts-conformance-0b9c51",
	"ck-conformance-7f3a20",
	"cs-conformance-91bd44",
	"pk-conformance-c40e87",
	"init-conformance-55aa13",
	"sc-conformance-e1f2d9",
	"init-b2c-conformance-6d02",
	"sc-b2c-conformance-a37c",
	"254799000111",
];

const stkCallback = {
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
					{ Name: "TransactionDate", Value: 20171104184944 },
					{ Name: "PhoneNumber", Value: 254706506361 },
				],
			},
		},
	},
};

const c2bCallback = {
	TransactionType: "Pay Bill",
	TransID: "QKTOPUP001",
	TransTime: "20261105120000",
	TransAmount: "1500.00",
	BusinessShortCode: SETTINGS.collect.businessShortCode,
	BillRefNumber: "ACC-7KQ4M2XD",
	InvoiceNumber: "",
	OrgAccountBalance: "",
	ThirdPartyTransID: "",
	MSISDN: "254700000001",
	FirstName: "Wanjiru",
	MiddleName: "",
	LastName: "",
};

const conversationAck = (originator: string) => ({
	OriginatorConversationID: originator,
	ConversationID: `AG_20261120_${originator.slice(-8)}`,
	ResponseCode: "0",
	ResponseDescription: "Accept the service request successfully.",
});

const darajaRequestSchema = z.object({
	CallBackURL: z.string().optional(),
	CheckoutRequestID: z.string().default(""),
	TransactionID: z.string().default(""),
	OriginatorConversationID: z.string().default(""),
	Amount: z.number().default(1),
});

type DarajaRequest = z.output<typeof darajaRequestSchema>;

const darajaError = (
	errorCode: string,
	errorMessage: string,
): DarajaFetchResponse => {
	const error = { status: 500, errorCode, errorMessage };
	return { data: null, error };
};

const createFakeDaraja = () => {
	let fault: ProviderFault = "none";
	let requests = 0;
	let sequence = 0;
	let callback = "";
	let resultCode = "4999";

	let cacheLoads = 0;
	const effects: Record<EffectKind, Map<string, number>> = {
		collect: new Map(),
		refund: new Map(),
		payout: new Map(),
	};

	const minorUnitsOf = (amountShillings: number) => amountShillings * 100;

	const answer = (path: string, body: DarajaRequest) => {
		sequence += 1;
		if (path === "/mpesa/stkpush/v1/processrequest") {
			const checkout = stkCallback.Body.stkCallback.CheckoutRequestID;
			callback = body.CallBackURL ?? "";
			effects.collect.set(checkout + sequence, minorUnitsOf(body.Amount));
			return {
				MerchantRequestID: stkCallback.Body.stkCallback.MerchantRequestID,
				CheckoutRequestID: checkout,
				ResponseCode: "0",
				ResponseDescription: "Success. Request accepted for processing",
				CustomerMessage: "Success. Request accepted for processing",
			};
		}
		if (path === "/mpesa/stkpushquery/v1/query") {
			return {
				ResponseCode: "0",
				ResponseDescription:
					"The service request has been accepted successsfully",
				MerchantRequestID: stkCallback.Body.stkCallback.MerchantRequestID,
				CheckoutRequestID: body.CheckoutRequestID,
				ResultCode: resultCode,
				ResultDesc: "The transaction is still under processing",
			};
		}
		if (path === "/mpesa/reversal/v1/request") {
			if (!effects.refund.has(body.TransactionID)) {
				effects.refund.set(body.TransactionID, minorUnitsOf(body.Amount));
			}
			return conversationAck(`rev-${sequence}`);
		}
		if (path === "/mpesa/b2c/v3/paymentrequest") {
			effects.payout.set(
				body.OriginatorConversationID,
				minorUnitsOf(body.Amount),
			);
			return conversationAck(body.OriginatorConversationID);
		}
		if (path === "/pulltransactions/v1/query") {
			return {
				ResponseRefID: `pull-${sequence}`,
				ResponseCode: "1001",
				ResponseMessage: "No transactions",
				Response: "[[]]",
			};
		}
		return conversationAck(`ack-${sequence}`);
	};

	const isDuplicatePayout = (path: string, body: DarajaRequest) =>
		path === "/mpesa/b2c/v3/paymentrequest" &&
		effects.payout.has(body.OriginatorConversationID);

	const requestProvider = async (
		path: string,
		init: { body: string },
	): Promise<DarajaFetchResponse> => {
		requests += 1;
		const body = darajaRequestSchema.parse(JSON.parse(init.body));
		switch (fault) {
			case "unreachable":
				throw new TypeError("fetch failed");
			case "hang":
				return new Promise<DarajaFetchResponse>(() => {});
			case "server_error":
				return darajaError("500.003.1001", "Internal Server Error");
			case "unknown_code":
				if (path === "/mpesa/reversal/v1/request") {
					sequence += 1;
					return {
						data: {
							...conversationAck(`rev-unknown-${sequence}`),
							ResponseCode: "99999",
							ResponseDescription: "Unrecognised acknowledgement code",
						},
						error: null,
					};
				}
				if (path === "/mpesa/stkpushquery/v1/query") {
					return {
						data: {
							ResponseCode: "0",
							ResponseDescription:
								"The service request has been accepted successfully",
							MerchantRequestID: stkCallback.Body.stkCallback.MerchantRequestID,
							CheckoutRequestID: body.CheckoutRequestID,
							ResultCode: "999999",
							ResultDesc: "Unlisted provider result code",
						},
						error: null,
					};
				}
				if (path === "/pulltransactions/v1/query") {
					return {
						data: {
							ResponseRefID: `pull-${sequence + 1}`,
							ResponseCode: "9999",
							ResponseMessage: "Unlisted pull response code",
							Response: "[[]]",
						},
						error: null,
					};
				}
				return darajaError("999.999.9999", "Unlisted provider error code");
			case "unreadable":
				return {
					data: "<html><body>502 Bad Gateway</body></html>",
					error: null,
				};
			case "lost_response":
				if (!isDuplicatePayout(path, body)) answer(path, body);
				throw new TypeError("fetch failed");
			case "none":
				return isDuplicatePayout(path, body)
					? darajaError("500.002.1001", "Duplicate OriginatorConversationID")
					: { data: answer(path, body), error: null };
		}
	};

	const buildSnapshot = (): Snapshot => {
		const paymentIntents: PaymentIntentRow[] = [];
		const paymentAttempts: PaymentAttemptRow[] = [];
		const paymentReceipts: PaymentReceiptRow[] = [];
		const settlements: SettlementRow[] = [];
		const refunds: RefundRow[] = [];
		const payouts: PayoutRow[] = [];
		const ledgerLegs: LedgerLeg[] = [];
		const transitions: StatusTransition[] = [];

		let index = 0;
		for (const [checkout, amount] of effects.collect) {
			index += 1;
			const intentId = `pi_conf_${index}`;
			const attemptId = `pa_conf_${index}`;
			const receiptId = `pr_conf_${index}`;
			const groupId = `lg_collect_${index}`;
			paymentIntents.push({
				id: intentId,
				status: "SUCCEEDED",
				amount,
				currency: "KES",
			});
			paymentAttempts.push({
				id: attemptId,
				paymentIntentId: intentId,
				status: "SUCCEEDED",
				receiptId,
				currency: "KES",
			});
			paymentReceipts.push({
				id: receiptId,
				paymentIntentId: intentId,
				status: "SETTLED",
				currency: "KES",
			});
			settlements.push({
				providerEventId: `evt_${checkout}`,
				paymentIntentId: intentId,
				ledgerEntryGroupId: groupId,
			});
			ledgerLegs.push(
				{
					entryGroupId: groupId,
					account: "PROVIDER_CLEARING",
					direction: "DEBIT",
					amount,
					currency: "KES",
					sourceType: "payment_intent",
					sourceId: intentId,
					provider: "DARAJA",
				},
				{
					entryGroupId: groupId,
					account: "REVENUE",
					direction: "CREDIT",
					amount,
					currency: "KES",
					sourceType: "payment_intent",
					sourceId: intentId,
					provider: "DARAJA",
				},
			);
			transitions.push({
				objectType: "payment_intent",
				objectId: intentId,
				from: "PROCESSING",
				to: "SUCCEEDED",
				seq: 1,
			});
		}

		let refundIndex = 0;
		for (const [_txId, amount] of effects.refund) {
			refundIndex += 1;
			const parentIntentId = `pi_refund_src_${refundIndex}`;
			const refundId = `re_conf_${refundIndex}`;
			const groupId = `lg_refund_${refundIndex}`;
			paymentIntents.push({
				id: parentIntentId,
				status: "SUCCEEDED",
				amount,
				currency: "KES",
			});
			refunds.push({
				id: refundId,
				paymentIntentId: parentIntentId,
				currency: "KES",
			});
			ledgerLegs.push(
				{
					entryGroupId: groupId,
					account: "REVENUE",
					direction: "DEBIT",
					amount,
					currency: "KES",
					sourceType: "refund",
					sourceId: refundId,
					provider: "DARAJA",
				},
				{
					entryGroupId: groupId,
					account: "PROVIDER_CLEARING",
					direction: "CREDIT",
					amount,
					currency: "KES",
					sourceType: "refund",
					sourceId: refundId,
					provider: "DARAJA",
				},
			);
			transitions.push({
				objectType: "refund",
				objectId: refundId,
				from: "PENDING",
				to: "SUCCEEDED",
				seq: 1,
			});
		}

		let payoutIndex = 0;
		for (const [_originator, amount] of effects.payout) {
			payoutIndex += 1;
			const payoutId = `po_conf_${payoutIndex}`;
			const groupId = `lg_payout_${payoutIndex}`;
			payouts.push({ id: payoutId, currency: "KES" });
			ledgerLegs.push(
				{
					entryGroupId: groupId,
					account: "MERCHANT_PAYABLE",
					direction: "DEBIT",
					amount,
					currency: "KES",
					sourceType: "payout",
					sourceId: payoutId,
					provider: "DARAJA",
				},
				{
					entryGroupId: groupId,
					account: "PROVIDER_CLEARING",
					direction: "CREDIT",
					amount,
					currency: "KES",
					sourceType: "payout",
					sourceId: payoutId,
					provider: "DARAJA",
				},
			);
			transitions.push({
				objectType: "payout",
				objectId: payoutId,
				from: "PENDING",
				to: "SUCCEEDED",
				seq: 1,
			});
		}

		return {
			paymentIntents,
			paymentAttempts,
			paymentReceipts,
			settlements,
			refunds,
			payouts,
			ledgerLegs,
			transitions,
			payoutPortProviders: ["DARAJA"],
		};
	};

	const provider: ConformanceProvider = {
		fault: (next) => {
			fault = next;
		},
		requests: () => requests,
		effects: (kind) => effects[kind].size,
		cacheLoads: () => cacheLoads,
		snapshot: buildSnapshot,
	};
	return {
		provider,
		callback: () => callback,
		result: (code: string) => {
			resultCode = code;
		},
		fault: () => fault,
		async request(url: string | Request | URL, init?: RequestInit) {
			const path = new URL(String(url)).pathname;
			if (path === "/oauth/v1/generate") {
				cacheLoads++;
				return Response.json({ access_token: "token", expires_in: "3599" });
			}
			const { data, error } = await requestProvider(path, {
				body: z.string().parse(init?.body),
			});
			if (error) return Response.json(error, { status: 500 });
			return Response.json(data);
		},
	};
};

const settings = {
	DARAJA_CONSUMER_KEY: SETTINGS.collect.consumerKey,
	DARAJA_CONSUMER_SECRET: SETTINGS.collect.consumerSecret,
	DARAJA_BUSINESS_SHORT_CODE: SETTINGS.collect.businessShortCode,
	DARAJA_PASS_KEY: SETTINGS.collect.passKey,
	DARAJA_INITIATOR_NAME: SETTINGS.refund!.initiator.name,
	DARAJA_SECURITY_CREDENTIAL: SETTINGS.refund!.initiator.securityCredential,
	DARAJA_B2C_INITIATOR_NAME: SETTINGS.payout!.initiator.name,
	DARAJA_B2C_SECURITY_CREDENTIAL: SETTINGS.payout!.initiator.securityCredential,
	DARAJA_CALLBACK_SOURCE_IPS: TRUSTED_IP,
	DARAJA_CALLBACK_TOKEN_SECRET: SETTINGS.callbackTokenSecret,
	DARAJA_C2B_ENABLED: "true",
	DARAJA_C2B_VERIFICATION: "pull",
};

type Fake = ReturnType<typeof createFakeDaraja>;
export type DarajaMutation = {
	patch?(connected: ConnectedProvider, fault: Fake["fault"]): ConnectedProvider;
	snapshot?(): Snapshot;
};
type Run = (
	provider: ConnectedProvider,
	fake: Fake,
	reconnect: () => Promise<ConnectedProvider>,
) => Promise<void>;

const operation = {
	reference: "ref1",
	idempotencyKey: "once",
	money: { amount: 100, currency: "KES" as const },
};
const collect: SendInput = {
	...operation,
	method: "mpesa",
	payer: { phone: "0706506361" },
};
const send = (p: ConnectedProvider, signal: AbortSignal) =>
	p.collect!.send(collect, signal);
const refund = (p: ConnectedProvider, signal: AbortSignal) =>
	p.refund!.send({ ...operation, originalTransactionId: "SKC82PACB8" }, signal);
const payout = (p: ConnectedProvider, signal: AbortSignal) =>
	p.payout!.send({ ...operation, destination: "254712345678" }, signal);
const balance = (p: ConnectedProvider, signal: AbortSignal) =>
	p.maintenance!.balance!(operation, signal);
const signal = new AbortController().signal;
const check = { reference: operation.reference, providerReference: null };
const attempts = { collect: send, refund, payout, balance };

const assertPrivate = (
	result: StartResult | QueryResult | readonly ProviderFact[],
) => {
	const output = inspect(result, { depth: null });
	for (const value of OPTION_VALUES) expect(output).not.toContain(value);
};

export function darajaConformanceCases(
	mutation: DarajaMutation = {},
): ConformanceCase[] {
	const cases: ConformanceCase[] = [];
	const add = (name: string, run: Run) => {
		cases.push({
			name,
			async run() {
				const fake = createFakeDaraja();
				const spy = vi
					.spyOn(globalThis, "fetch")
					.mockImplementation(fake.request);
				const providers: ConnectedProvider[] = [];
				try {
					const connect = async () => {
						const connected = await testDarajaProvider(settings).connect({
							baseURL: BASE_URL,
							mode: "test",
						});
						providers.push(connected);
						return mutation.patch?.(connected, fake.fault) ?? connected;
					};
					await run(await connect(), fake, connect);
					assertInvariants(
						mutation.snapshot?.() ?? (await fake.provider.snapshot!()),
					);
				} finally {
					spy.mockRestore();
					for (const provider of providers) await provider.shutdown?.();
				}
			},
		});
	};
	add(
		"describe: supported money, prompt lifetime and payout bounds",
		async (p) => {
			const method = p.methods.mpesa!;
			expect(method.flow).toBe("PUSH_PROMPT");
			expect(method.currencies).toEqual(["KES"]);
			expect(method.amountStep?.KES).toBe(100);
			expect(method.minimumAmount?.KES).toBe(100);
			expect(method.maximumAmount?.KES).toBeGreaterThan(100);
			expect(p.payoutRules?.KES?.step).toBe(100);
			const before = Date.now();
			const started = await send(p, signal);
			if (
				started.type !== "started" ||
				started.nextAction.type !== "approve_on_phone"
			)
				throw Error("No payment prompt");
			expect(started.nextAction.expiresAt.getTime()).toBeGreaterThan(before);
		},
	);
	add(
		"normalizePayer and prepare are local and reject unsupported amounts",
		async (p, f) => {
			const prepare = p.preparePayer!;
			const input = { ...collect, channel: ["mpesa"] };
			expect(prepare(input)).toEqual({
				type: "ready",
				payer: { phone: "254706506361" },
			});
			expect(prepare({ ...input, payer: { phone: "254706506361" } })).toEqual(
				prepare(input),
			);
			expect(prepare({ ...input, payer: { phone: "bad" } }).type).toBe(
				"refused",
			);
			for (const amount of [
				0,
				1,
				101,
				p.methods.mpesa!.maximumAmount!.KES! + 100,
			]) {
				expect(
					prepare({ ...input, money: { amount, currency: "KES" } }).type,
				).toBe("refused");
			}
			expect(
				prepare({ ...input, money: { amount: 100, currency: "USD" } }).type,
			).toBe("refused");
			expect(f.provider.requests()).toBe(0);
		},
	);
	for (const [name, act] of Object.entries(attempts)) {
		add(
			"call policy: " +
				name +
				" sends once per reference, including lost replies",
			async (p, f) => {
				for (const fault of [
					"none",
					"lost_response",
					"server_error",
					"unreachable",
					"unreadable",
					"unknown_code",
					"hang",
				] as const) {
					f.provider.fault(fault);
					const before = f.provider.requests();
					const outcome = await act(
						p,
						fault === "hang" ? AbortSignal.timeout(100) : signal,
					);
					if (f.provider.requests() !== before + 1)
						throw Error(name + ".send under " + fault);
					assertPrivate(outcome);
					expect(outcome.type).toBe(
						fault === "none" ? "started" : "outcome_unknown",
					);
				}
			},
		);
	}
	add(
		"refund.send reports outcome_unknown for an unrecognised acknowledgement",
		async (p, f) => {
			f.provider.fault("unknown_code");
			expect(await refund(p, signal)).toEqual({ type: "outcome_unknown" });
			expect(f.provider.effects("refund")).toBe(0);
		},
	);
	add(
		"abort during a hung send never creates a second prompt",
		async (p, f) => {
			f.provider.fault("hang");
			expect(await send(p, AbortSignal.timeout(100))).toEqual({
				type: "outcome_unknown",
			});
			expect(f.provider.requests()).toBe(1);
		},
	);
	add(
		"error model rejects unexpected exceptions and never exposes options",
		async (p) => {
			try {
				assertPrivate(await p.collect!.query(check, signal));
			} catch (error) {
				throw Error(
					"collect.query: " + (error instanceof Error ? error.name : "unknown"),
				);
			}
		},
	);
	add(
		"no option value appears in returned facts, errors or raw fields",
		async (p) => {
			for (const port of [p.collect!, p.refund!, p.payout!]) {
				assertPrivate(await port.query(check, signal));
			}
		},
	);
	add(
		"inbound verification rejects invalid tokens and confirms a repeated signed prompt only with a matching query",
		async (p, f) => {
			const started = await send(p, signal);
			if (started.type !== "started" || !started.evidence)
				throw Error("Missing acceptance");
			const query = {
				...check,
				providerReference: started.providerReference,
				evidence: [started.evidence],
			};
			expect((await p.collect!.query(query, signal)).status).toBe("pending");
			const route = p.callbacks.find((c) => c.name === "stk")!;
			const request = {
				body: new TextEncoder().encode(JSON.stringify(stkCallback)),
				query: new URL(f.callback()).searchParams,
				headers: new Headers(),
				sourceIp: TRUSTED_IP,
				receivedAt: new Date(),
			};
			for (const patch of [
				{ sourceIp: "203.0.113.9" },
				{ query: new URLSearchParams() },
				{ body: new Uint8Array() },
			]) {
				expect(
					(await route.dispatch({ ...request, ...patch }, signal)).type,
				).toBe("untrusted");
			}
			const first = await route.dispatch(request, signal);
			const next = await route.dispatch(request, signal);
			if (first.type !== "event" || next.type !== "event" || !first.evidence)
				throw Error("Missing signed callback");
			expect(next.eventId).toEqual(first.eventId);
			assertPrivate(first.facts);
			query.evidence.push(first.evidence, first.evidence);
			f.result("0");
			expect(await p.collect!.query(query, signal)).toMatchObject({
				status: "succeeded",
				money: collect.money,
				transactionId: "LK451H35OP",
			});
			f.result("1032");
			expect((await p.collect!.query(query, signal)).status).toBe("review");
		},
	);
	add(
		"unknown response codes remain pending without another send",
		async (p, f) => {
			const started = await send(p, signal);
			if (started.type !== "started" || !started.evidence)
				throw Error("Missing acceptance");
			f.provider.fault("unknown_code");
			const result = await p.collect!.query(
				{
					...check,
					providerReference: started.providerReference,
					evidence: [started.evidence],
				},
				signal,
			);
			expect(result.status).toBe("pending");
			expect(f.provider.effects("collect")).toBe(1);
		},
	);
	add(
		"Paybill validation and confirmation reject untrusted senders and replay idempotently",
		async (p) => {
			for (const name of ["c2bValidation", "c2bConfirmation"]) {
				const route = p.callbacks.find((c) => c.name === name)!;
				const request = {
					body: new TextEncoder().encode(JSON.stringify(c2bCallback)),
					query: new URLSearchParams(),
					headers: new Headers(),
					sourceIp: TRUSTED_IP,
					receivedAt: new Date(),
				};
				expect(
					(await route.dispatch({ ...request, sourceIp: null }, signal)).type,
				).toBe("untrusted");
				const first = await route.dispatch(request, signal);
				const second = await route.dispatch(request, signal);
				expect(first.type).toBe(
					name === "c2bValidation" ? "validation" : "event",
				);
				if (first.type === "event" && second.type === "event")
					expect(second.eventId).toEqual(first.eventId);
			}
		},
	);
	add(
		"fresh provider instances recover an in-flight query without sharing OAuth tokens",
		async (p, f, reconnect) => {
			const started = await send(p, signal);
			if (started.type !== "started" || !started.evidence)
				throw Error("Missing acceptance");
			const loads = f.provider.cacheLoads!();
			const fresh = await reconnect();
			expect(
				(
					await fresh.collect!.query(
						{
							...check,
							providerReference: started.providerReference,
							evidence: [started.evidence],
						},
						signal,
					)
				).status,
			).toBe("pending");
			expect(f.provider.cacheLoads!()).toBeGreaterThan(loads);
			expect(f.provider.effects("collect")).toBe(1);
		},
	);
	return cases;
}
