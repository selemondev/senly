import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createDarajaClient } from "@/core/providers/daraja/client";
import { isFinalProviderRefusal } from "@/core/providers/daraja/initiation-outcome";
import type { $fetch } from "@/core/utils/fetch";

const fetchMock = vi.fn();
// SAFETY: the client only calls `$fetch(path, { method, body })` and reads `data`/`error`.
const fetch = fetchMock as unknown as typeof $fetch;

beforeEach(() => {
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "wrong-pass-key");
});

afterEach(() => {
	vi.unstubAllEnvs();
	fetchMock.mockReset();
});

test.each(["Wrong credentials", "Merchant does not exist"])(
	"an STK push refused with 500.001.1001 %s is a final refusal that is not sent again",
	async (errorMessage) => {
		fetchMock.mockResolvedValue({
			data: null,
			error: {
				status: 500,
				statusText: "Internal Server Error",
				errorCode: "500.001.1001",
				errorMessage,
			},
		});

		const error = await createDarajaClient({
			baseURL: "https://acme.test/api/billing",
			fetch,
		})
			.stkPush({
				phone_number: "254712345678",
				amount: 10_000,
				account_reference: "pi_1",
			})
			.then(
				() => null,
				(cause: unknown) => cause,
			);

		expect(error).toMatchObject({ errorCode: "invalid_credentials" });
		expect(isFinalProviderRefusal(error)).toBe(true);
	},
);
