import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initSenly } from "@/core/init/base";
import { markSimulatorRequest } from "@/core/providers/daraja/simulator";
import { resolveCallbackUrl } from "@/core/providers/daraja/utils";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import {
	getCallbackSourceIp,
	getTrustedRequestIp,
} from "@/core/utils/request-ip";
import { createDarajaRegistry } from "@/test-support/daraja";

const BASE_URL = "https://acme.test/api/billing";
const SAFARICOM_IP = "196.201.214.200";

const STK_CALLBACK = {
	Body: {
		stkCallback: {
			MerchantRequestID: "29115-34620561-1",
			CheckoutRequestID: "ws_CO_191220191020363925",
			ResultCode: 1032,
			ResultDesc: "Request cancelled by user",
		},
	},
};

const startSenly = () => {
	// SAFETY: init never runs here; the handler only reads these fields of the options.
	const options = {
		database: {},
		redis: {},
		trustedIpHeaders: [],
	} as unknown as SenlyOptions;
	const internalAdapter = new Proxy({}, { get: () => async () => null });
	// SAFETY: the callback route reads only through internalAdapter; every lookup answers "not found".
	const context = {
		options: { ...options, baseURL: "https://acme.test" },
		baseURL: BASE_URL,
		pluginNamespaces: {},
		paymentRegistry: createDarajaRegistry(),
		adapter: {},
		internalAdapter,
		runtimeEvents: { emit: <T>(event: T) => event },
		logger: { debug() {}, info() {}, warn() {}, error() {} },
	} as unknown as PaymentContext;
	return initSenly(options, async () => context);
};

const callbackRequest = () =>
	new Request(resolveCallbackUrl(BASE_URL), {
		method: "POST",
		headers: { "content-type": "application/json", "x-real-ip": SAFARICOM_IP },
		body: JSON.stringify(STK_CALLBACK),
	});

describe("simulator callback trust", () => {
	const savedStudio = process.env.SENLY_STUDIO;

	beforeEach(() => {
		process.env.SENLY_STUDIO = "1";
		vi.stubEnv(
			"SENLY_WEBHOOK_SECRET",
			"whsec_MfKQ9r8GKYqrTwjUPD8ILPZIjRSB9AYP6x6BH4KW8n0",
		);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	it("ignores a Safaricom address an external request claims in an untrusted header", () => {
		const request = callbackRequest();
		expect(
			getTrustedRequestIp(request.headers, { trustedIpHeaders: [] }),
		).toBeNull();
		expect(getCallbackSourceIp(request, { trustedIpHeaders: [] })).toBeNull();
	});

	it("resolves the Safaricom address only for a request the simulator built", () => {
		expect(
			getCallbackSourceIp(markSimulatorRequest(callbackRequest()), {
				trustedIpHeaders: [],
			}),
		).toBe(SAFARICOM_IP);
	});

	it("rejects an unmarked callback and accepts a marked one through the real route", async () => {
		const senly = startSenly();

		const external = await senly.handler(callbackRequest());
		expect(external.status).toBe(403);

		const simulated = await senly.handler(
			markSimulatorRequest(callbackRequest()),
		);
		expect(simulated.status).toBe(200);
		expect(await simulated.json()).toMatchObject({ ResultCode: 0 });
	});
});
