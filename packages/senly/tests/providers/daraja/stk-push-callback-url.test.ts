import {
	createDarajaClient,
	type DarajaClientOptions,
} from "@senly/provider/daraja/client";
import { stkPushRequestSchema } from "@senly/provider/daraja/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { providerCallbackBase } from "@/core/plugins/tunnel/tunnel-url";
import { NO_CANCEL, darajaClientOptions } from "@/test-support/daraja";

const fetchMock = vi.fn<DarajaClientOptions["request"]>();

const LOCAL_BASE = "http://localhost:3000/api/billing";
const TUNNEL = "https://t.acme.test";

const useTunnel = () =>
	vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_HOSTNAME", new URL(TUNNEL).hostname);
const createClient = (baseURL: () => string, mode: "test" | "live" = "test") =>
	createDarajaClient(
		darajaClientOptions(fetchMock, () =>
			providerCallbackBase(baseURL(), mode, [{ id: "tunnel" }]),
		),
	);

const createClientWithLateTunnel = () => {
	const client = createClient(() => LOCAL_BASE);
	useTunnel();
	return client;
};

const sentBody = () => {
	const [init] = fetchMock.mock.calls[0]!;
	return JSON.parse(init.body);
};

beforeEach(() => {
	vi.stubEnv("NODE_ENV", "development");
	fetchMock.mockResolvedValue({
		data: {
			ResponseCode: "0",
			MerchantRequestID: "mr_1",
			CheckoutRequestID: "ws_CO_1",
			OriginatorConversationID: "oc_1",
			ConversationID: "AG_1",
		},
		error: null,
	});
});

afterEach(() => {
	vi.unstubAllEnvs();
	fetchMock.mockReset();
});

describe("stkPush CallBackURL in development", () => {
	it("uses the tunnel URL that connects after the client was created", async () => {
		await createClientWithLateTunnel().stkPush(
			{
				amount: 100,
				phone_number: "0712345678",
				account_reference: "INV-1",
			},
			NO_CANCEL,
		);

		expect(sentBody().CallBackURL).toBe(
			`${TUNNEL}/api/billing/payment_intents/callback`,
		);
	});

	it("ignores a caller-supplied callback_url so Senly still receives the result", async () => {
		const request = {
			amount: 100,
			phone_number: "0712345678",
			account_reference: "INV-1",
			callback_url: "https://merchant.example/stk",
		};

		await createClientWithLateTunnel().stkPush(request, NO_CANCEL);

		expect(sentBody().CallBackURL).toBe(
			`${TUNNEL}/api/billing/payment_intents/callback`,
		);
		expect(stkPushRequestSchema.parse(request)).not.toHaveProperty(
			"callback_url",
		);
	});
});

describe("result and confirmation URLs in development", () => {
	it("sends reversal results through the tunnel", async () => {
		await createClientWithLateTunnel().reversalRequest(
			{
				transaction_id: "OEI2AK4Q16",
				amount: 10000,
			},
			NO_CANCEL,
		);

		const body = sentBody();
		expect(body.ResultURL).toBe(
			`${TUNNEL}/api/billing/payment_intents/callback`,
		);
		expect(body.QueueTimeOutURL).toBe(
			`${TUNNEL}/api/billing/payment_intents/callback`,
		);
	});

	it("sends transaction-status results through the tunnel", async () => {
		await createClientWithLateTunnel().transactionStatusQuery(
			{
				transaction_id: "OEI2AK4Q16",
			},
			NO_CANCEL,
		);

		const body = sentBody();
		expect(body.ResultURL).toBe(
			`${TUNNEL}/api/billing/payment_intents/callback`,
		);
		expect(body).not.toHaveProperty("QueueTimeoutURL");
		expect(body.QueueTimeOutURL).toBe(
			`${TUNNEL}/api/billing/payment_intents/callback`,
		);
	});

	it("registers C2B URLs on the tunnel", async () => {
		await createClientWithLateTunnel().registerC2BUrls(
			{
				response_type: "Completed",
			},
			NO_CANCEL,
		);

		const body = sentBody();
		expect(body.ConfirmationURL).toBe(
			`${TUNNEL}/api/billing/providers/daraja/c2b/confirmation`,
		);
		expect(body.ValidationURL).toBe(
			`${TUNNEL}/api/billing/providers/daraja/c2b/validation`,
		);
	});

	it("still lets explicit result URLs win", async () => {
		await createClientWithLateTunnel().reversalRequest(
			{
				transaction_id: "OEI2AK4Q16",
				amount: 10000,
				result_url: "https://hooks.test/result",
				timeout_url: "https://hooks.test/timeout",
			},
			NO_CANCEL,
		);

		const body = sentBody();
		expect(body.ResultURL).toBe("https://hooks.test/result");
		expect(body.QueueTimeOutURL).toBe("https://hooks.test/timeout");
	});
});

describe("base URL inferred after the client was created", () => {
	const createClientWithLateBaseURL = () => {
		useTunnel();
		const ctx = { baseURL: "" };
		const client = createClient(() => ctx.baseURL);
		ctx.baseURL = LOCAL_BASE;
		return client;
	};

	it("keeps the base path on the STK CallBackURL", async () => {
		await createClientWithLateBaseURL().stkPush(
			{
				amount: 100,
				phone_number: "0712345678",
				account_reference: "INV-1",
			},
			NO_CANCEL,
		);

		expect(sentBody().CallBackURL).toBe(
			`${TUNNEL}/api/billing/payment_intents/callback`,
		);
	});

	it("keeps the base path on reversal result URLs", async () => {
		await createClientWithLateBaseURL().reversalRequest(
			{
				transaction_id: "OEI2AK4Q16",
				amount: 10000,
			},
			NO_CANCEL,
		);

		const body = sentBody();
		expect(body.ResultURL).toBe(
			`${TUNNEL}/api/billing/payment_intents/callback`,
		);
		expect(body.QueueTimeOutURL).toBe(
			`${TUNNEL}/api/billing/payment_intents/callback`,
		);
	});
});

describe("result and confirmation URLs in production", () => {
	it("ignores the tunnel and uses the baseURL", async () => {
		vi.stubEnv("NODE_ENV", "production");
		useTunnel();
		const client = createClient(() => "https://acme.test/api/billing", "live");

		await client.reversalRequest(
			{
				transaction_id: "OEI2AK4Q16",
				amount: 10000,
			},
			NO_CANCEL,
		);
		await client.transactionStatusQuery(
			{ transaction_id: "OEI2AK4Q16" },
			NO_CANCEL,
		);
		await client.registerC2BUrls({ response_type: "Completed" }, NO_CANCEL);

		const [reversal, status, c2b] = fetchMock.mock.calls.map(([init]) =>
			JSON.parse(init.body),
		);
		expect(reversal.ResultURL).toBe(
			"https://acme.test/api/billing/payment_intents/callback",
		);
		expect(status.ResultURL).toBe(
			"https://acme.test/api/billing/payment_intents/callback",
		);
		expect(c2b.ConfirmationURL).toBe(
			"https://acme.test/api/billing/providers/daraja/c2b/confirmation",
		);
	});
});
