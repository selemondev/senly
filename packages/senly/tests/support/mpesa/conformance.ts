import * as z from "zod";

import {
	createDarajaAdapter,
	DARAJA_PULL_STREAM_ID,
	type DarajaProbeFetch,
} from "@/core/providers/daraja";
import {
	createDarajaClient,
	type DarajaFetch,
	type DarajaFetchResponse,
} from "@/core/providers/daraja/client";
import type { DarajaSettings } from "@/core/providers/daraja/settings";

import type {
	AdapterConformanceHarness,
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
		shortCode: "600985",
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

const inboundRequest = (
	route: string,
	body: typeof stkCallback | typeof c2bCallback,
) => ({
	route,
	method: "POST" as const,
	sourceIp: TRUSTED_IP,
	headers: { "content-type": "application/json" },
	query: {},
	body: new TextEncoder().encode(JSON.stringify(body)),
});

const conversationAck = (originator: string) => ({
	OriginatorConversationID: originator,
	ConversationID: `AG_20261120_${originator.slice(-8)}`,
	ResponseCode: "0",
	ResponseDescription: "Accept the service request successfully.",
});

const darajaRequestSchema = z.object({
	CheckoutRequestID: z.string().default(""),
	TransactionID: z.string().default(""),
	OriginatorConversationID: z.string().default(""),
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
	const effects: Record<EffectKind, Set<string>> = {
		collect: new Set(),
		refund: new Set(),
		payout: new Set(),
	};

	const answer = (path: string, body: DarajaRequest) => {
		sequence += 1;
		if (path === "/mpesa/stkpush/v1/processrequest") {
			const checkout = `ws_CO_20261120${String(sequence).padStart(6, "0")}`;
			effects.collect.add(checkout);
			return {
				MerchantRequestID: `29115-${sequence}`,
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
				MerchantRequestID: `29115-${sequence}`,
				CheckoutRequestID: body.CheckoutRequestID,
				ResultCode: "4999",
				ResultDesc: "The transaction is still under processing",
			};
		}
		if (path === "/mpesa/reversal/v1/request") {
			effects.refund.add(body.TransactionID);
			return conversationAck(`rev-${sequence}`);
		}
		if (path === "/mpesa/b2c/v3/paymentrequest") {
			effects.payout.add(body.OriginatorConversationID);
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

	const fetch: DarajaFetch = async (path, init) => {
		requests += 1;
		const body = darajaRequestSchema.parse(JSON.parse(init.body));
		switch (fault) {
			case "unreachable":
				throw new TypeError("fetch failed");
			case "hang":
				return new Promise<DarajaFetchResponse>(() => {});
			case "server_error":
				return darajaError("500.003.1001", "Internal Server Error");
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

	const probe: DarajaProbeFetch = async (_url, init) => {
		requests += 1;
		switch (fault) {
			case "unreachable":
			case "lost_response":
				throw new TypeError("fetch failed");
			case "hang": {
				const { promise, reject } = Promise.withResolvers<Response>();
				init.signal?.addEventListener(
					"abort",
					() => reject(init.signal?.reason),
					{
						once: true,
					},
				);
				return promise;
			}
			case "server_error":
				return new Response("", { status: 500 });
			case "unreadable":
				return new Response("<html></html>", { status: 200 });
			case "none":
				return Response.json({ access_token: "token-1", expires_in: "3599" });
		}
	};

	const provider: ConformanceProvider = {
		fault: (next) => {
			fault = next;
		},
		requests: () => requests,
		effects: (kind) => effects[kind].size,
	};
	return { provider, fetch, probe };
};

export const darajaConformanceHarness: AdapterConformanceHarness = {
	name: "M-PESA (Daraja)",
	optionValues: OPTION_VALUES,
	samples: {
		payer: "0712345678",
		receipt: "SKC82PACB8",
		recipient: "254712345678",
		providerReference: "ws_CO_04112017184930742",
		transaction: "SKC82PACB8",
		untrustedSourceIp: "203.0.113.9",
		inbound: [
			inboundRequest("stk", stkCallback),
			inboundRequest("c2b_validation", c2bCallback),
			inboundRequest("c2b_confirmation", c2bCallback),
		],
		scan: {
			stream: DARAJA_PULL_STREAM_ID,
			after: {
				order: BigInt(Date.parse("2026-11-20T08:50:00.000Z")),
				token: "2026-11-20 11:50:00",
			},
			upTo: {
				order: BigInt(Date.parse("2026-11-20T09:00:00.000Z")),
				token: "2026-11-20 12:00:00",
			},
			pending: [],
		},
	},
	create: () => {
		const { provider, fetch, probe } = createFakeDaraja();
		const client = createDarajaClient({
			baseURL: BASE_URL,
			getTunnelURL: () => BASE_URL,
			fetch,
			settings: () => SETTINGS,
		});
		return {
			adapter: createDarajaAdapter({
				client,
				settings: SETTINGS,
				fetch: probe,
			}),
			provider,
		};
	},
};
