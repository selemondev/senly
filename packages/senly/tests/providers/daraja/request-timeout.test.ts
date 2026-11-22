import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createDarajaClient } from "@/core/providers/daraja/client";
import { DARAJA_CALL_TIMEOUT_MS } from "@/core/providers/daraja/constant";
import { classifyProviderInitiationFailure } from "@/core/providers/daraja/initiation-outcome";
import { initFetch } from "@/core/utils/fetch";
import { NO_CANCEL, TEST_DARAJA_SETTINGS } from "@/test-support/daraja";

const released: string[] = [];

const realTimeout = AbortSignal.timeout.bind(AbortSignal);

beforeEach(() => {
	vi.spyOn(AbortSignal, "timeout").mockImplementation(() => realTimeout(5));
	vi.stubGlobal(
		"fetch",
		vi.fn((input: string | URL | Request, init?: RequestInit) => {
			const hung = Promise.withResolvers<Response>();
			init?.signal?.addEventListener("abort", () => {
				released.push(String(input));
				hung.reject(init.signal?.reason);
			});
			return hung.promise;
		}),
	);
	initFetch({
		baseURL: "https://sandbox.safaricom.test",
		getToken: async () => "tok",
		invalidateToken: async () => {},
	});
});

afterEach(() => {
	released.length = 0;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

test("an STK push whose request never answers is aborted after the breaker timeout as an unknown outcome", async () => {
	const outcome = createDarajaClient({
		baseURL: "https://acme.test/api/billing",
		settings: () => TEST_DARAJA_SETTINGS,
	})
		.stkPush(
			{
				phone_number: "254712345678",
				amount: 10_000,
				account_reference: "pi_1",
			},
			NO_CANCEL,
		)
		.then(
			() => null,
			(cause: unknown) => cause,
		);

	const cause = await outcome;
	expect(AbortSignal.timeout).toHaveBeenCalledWith(DARAJA_CALL_TIMEOUT_MS);
	expect(released).toHaveLength(1);
	expect(released[0]).toContain("/mpesa/stkpush/v1/processrequest");
	expect(cause).toMatchObject({ name: "TimeoutError" });
	expect(classifyProviderInitiationFailure(cause)).toEqual({
		kind: "ambiguous_transport_failure",
	});
});
