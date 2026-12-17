import { afterEach, beforeEach, expect, test, vi } from "vitest";

let issued = 0;

beforeEach(() => {
	vi.resetModules();
	issued = 0;
	vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
	vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
	vi.stubEnv("DARAJA_PASS_KEY", "pass-key");
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => {
			issued += 1;
			return Response.json({
				access_token: `tok-${issued}`,
				expires_in: "599",
			});
		}),
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

test("a token Daraja issues for 599 seconds is not used after it expires", async () => {
	const tokens = await import("@/core/providers/daraja/constant");
	const http = await import("@/core/utils/fetch");
	http.initFetch({
		baseURL: "https://sandbox.safaricom.co.ke",
		getToken: tokens.getToken,
		invalidateToken: tokens.invalidateToken,
	});
	vi.useFakeTimers();

	await expect(tokens.getToken()).resolves.toBe("tok-1");
	await vi.advanceTimersByTimeAsync(600_000);

	await expect(tokens.getToken()).resolves.toBe("tok-2");
});
