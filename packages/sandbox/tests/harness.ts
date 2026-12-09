import type { StkCallbackBody } from "../src/prompt";
import {
	createSandbox,
	SANDBOX_PASSKEY,
	SANDBOX_SHORTCODE,
	type SandboxOptions,
} from "../src/sandbox";

export interface DeliveredCallback {
	url: string;
	forwardedFor: string | null;
	body: StkCallbackBody;
}

export const TIMESTAMP = "20261208100000";

export const PASSWORD = btoa(
	`${SANDBOX_SHORTCODE}${SANDBOX_PASSKEY}${TIMESTAMP}`,
);

export const CALLBACK_URL = "https://merchant.example/stk";

export type WireBody = Record<string, string | number>;

export const stkPushBody = (phone: string, amount: number | string = 1) =>
	({
		BusinessShortCode: 174379,
		Password: PASSWORD,
		Timestamp: TIMESTAMP,
		TransactionType: "CustomerPayBillOnline",
		Amount: amount,
		PartyA: Number(phone),
		PartyB: 174379,
		PhoneNumber: Number(phone),
		CallBackURL: CALLBACK_URL,
		AccountReference: "SENLY",
		TransactionDesc: "Senly check",
	}) satisfies WireBody;

export const createHarness = (options: SandboxOptions = {}) => {
	let clock = new Date("2026-12-08T07:00:00.000Z");
	const delivered: DeliveredCallback[] = [];
	const sandbox = createSandbox({
		now: () => clock,
		callbackDelayMs: 3000,
		callbackRetryDelaysMs: [],
		deliver: async (request) => {
			delivered.push({
				url: request.url,
				forwardedFor: request.headers.get("x-forwarded-for"),
				body: await request.json(),
			});
			return new Response(null, { status: 200 });
		},
		...options,
	});

	const call = (
		method: "GET" | "POST",
		path: string,
		init: { body?: string; headers?: Record<string, string> } = {},
	) => {
		const requestInit: RequestInit = {
			method,
			headers: { "content-type": "application/json", ...init.headers },
		};
		if (method !== "GET" && init.body !== undefined) {
			requestInit.body = init.body;
		}
		return sandbox.fetch(
			new Request(`http://sandbox.test${path}`, requestInit),
		);
	};

	const token = async (): Promise<string> => {
		const response = await call(
			"GET",
			"/oauth/v1/generate?grant_type=client_credentials",
			{
				headers: { authorization: `Basic ${btoa("key:secret")}` },
			},
		);
		const { access_token } = await response.json();
		return access_token;
	};

	const daraja = async (
		path: string,
		body: WireBody,
		headers: Record<string, string> = {},
	) =>
		call("POST", path, {
			body: JSON.stringify(body),
			headers: { authorization: `Bearer ${await token()}`, ...headers },
		});

	const push = async (phone: string, headers: Record<string, string> = {}) => {
		const response = await daraja(
			"/mpesa/stkpush/v1/processrequest",
			stkPushBody(phone),
			headers,
		);
		const { CheckoutRequestID } = await response.json();
		return String(CheckoutRequestID);
	};

	const query = (checkoutRequestId: string) =>
		daraja("/mpesa/stkpushquery/v1/query", {
			BusinessShortCode: "174379",
			Password: PASSWORD,
			Timestamp: TIMESTAMP,
			CheckoutRequestID: checkoutRequestId,
		});

	return {
		sandbox,
		delivered,
		call,
		token,
		daraja,
		push,
		query,
		advance: (ms: number) => {
			clock = new Date(clock.getTime() + ms);
		},
	};
};
