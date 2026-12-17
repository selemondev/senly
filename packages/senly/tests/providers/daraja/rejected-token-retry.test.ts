import { afterEach, describe, expect, test, vi } from "vitest";

import { NO_CANCEL, TEST_DARAJA_SETTINGS } from "@/test-support/daraja";

const stkRequest = {
	phone_number: "254712345678",
	amount: 10_000,
	account_reference: "pi_1",
};

const stkAck = () =>
	Response.json({
		MerchantRequestID: "29115-34620561-1",
		CheckoutRequestID: "ws_CO_191220191020363925",
		ResponseCode: "0",
		ResponseDescription: "Success. Request accepted for processing",
		CustomerMessage: "Success. Request accepted for processing",
	});

const rejection = {
	"404.001.03": {
		status: 404,
		body: {
			requestId: "20621-4033830-1",
			errorCode: "404.001.03",
			errorMessage: "Invalid Access Token",
		},
	},
	"401.002.01": {
		status: 401,
		body: {
			requestId: "",
			errorCode: "401.002.01",
			errorMessage: "Error Occurred - Invalid Access Token",
		},
	},
	"400.003.01": {
		status: 400,
		body: {
			requestId: "20621-4033830-2",
			errorCode: "400.003.01",
			errorMessage: "Invalid Access Token",
		},
	},
} as const;

type Sent = { url: string; init: RequestInit };

const loadClient = async () => {
	vi.resetModules();
	const client = await import("@/core/providers/daraja/client");
	const http = await import("@/core/utils/fetch");
	return { client, http };
};

const initHttp = (
	http: Awaited<ReturnType<typeof loadClient>>["http"],
	tokens: string[],
) => {
	const invalidated: string[] = [];
	http.initFetch({
		baseURL: "https://sandbox.safaricom.test",
		getToken: async () => tokens.shift() ?? "exhausted",
		invalidateToken: async (rejected) => {
			invalidated.push(rejected);
		},
	});
	return invalidated;
};

const authorizationOf = (sent: Sent) =>
	new Headers(sent.init.headers).get("authorization");

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const rejectionCodes = ["404.001.03", "401.002.01", "400.003.01"] as const;

describe("a Daraja call retried after Daraja rejects its token", () => {
	test.each(rejectionCodes)(
		"a %s rejection resends the same method and body under the fresh token and the call's own abort signal",
		async (code) => {
			const { client, http } = await loadClient();
			const sent: Sent[] = [];
			vi.stubGlobal(
				"fetch",
				vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
					sent.push({ url: String(input), init: init ?? {} });
					return sent.length === 1
						? Response.json(rejection[code].body, {
								status: rejection[code].status,
							})
						: stkAck();
				}),
			);
			const invalidated = initHttp(http, ["stale-token", "fresh-token"]);

			const ack = await client
				.createDarajaClient({
					baseURL: "https://acme.test/api/billing",
					settings: () => TEST_DARAJA_SETTINGS,
				})
				.stkPush(stkRequest, NO_CANCEL);

			expect(ack.CheckoutRequestID).toBe("ws_CO_191220191020363925");
			expect(invalidated).toEqual(["stale-token"]);
			expect(sent).toHaveLength(2);
			const [first, second] = sent;
			if (!first || !second) {
				throw new Error("expected two Daraja requests");
			}
			expect(second.url).toBe(first.url);
			expect(second.url).toContain("/mpesa/stkpush/v1/processrequest");
			expect(authorizationOf(first)).toBe("Bearer stale-token");
			expect(authorizationOf(second)).toBe("Bearer fresh-token");
			expect(second.init.method).toBe("POST");
			expect(first.init.body).toEqual(expect.any(String));
			expect(second.init.body).toBe(first.init.body);
			// SAFETY: the assertion above confirms the serialized request body is a string.
			expect(JSON.parse(second.init.body as string)).toMatchObject({
				PhoneNumber: "254712345678",
				Amount: 100,
				AccountReference: "pi_1",
			});
			expect(second.init.signal).toBe(first.init.signal);
			expect(second.init.signal?.aborted).toBe(false);
		},
	);

	test("the retry stays under the original 30-second abort signal, so a retry that hangs ends with the call", async () => {
		vi.useFakeTimers();
		vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
			const controller = new AbortController();
			setTimeout(
				() => controller.abort(new DOMException("timed out", "TimeoutError")),
				ms,
			);
			return controller.signal;
		});
		const { client, http } = await loadClient();
		const sent: Sent[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn((input: string | URL | Request, init?: RequestInit) => {
				sent.push({ url: String(input), init: init ?? {} });
				if (sent.length === 1) {
					return Promise.resolve(
						Response.json(rejection["404.001.03"].body, { status: 404 }),
					);
				}
				const hung = Promise.withResolvers<Response>();
				init?.signal?.addEventListener("abort", () => {
					hung.reject(init.signal?.reason);
				});
				return hung.promise;
			}),
		);
		initHttp(http, ["stale-token", "fresh-token"]);

		const outcome = client
			.createDarajaClient({
				baseURL: "https://acme.test/api/billing",
				settings: () => TEST_DARAJA_SETTINGS,
			})
			.stkPush(stkRequest, NO_CANCEL)
			.then(
				() => null,
				(cause: unknown) => cause,
			);
		await vi.advanceTimersByTimeAsync(29_999);
		expect(sent).toHaveLength(2);
		expect(sent[1]?.init.signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		const cause = await outcome;

		expect(cause).toBeInstanceOf(Error);
		expect(sent[1]?.init.signal?.aborted).toBe(true);
		expect(sent).toHaveLength(2);
	});

	test("a second rejection after the retry is returned as the Daraja error and not retried again", async () => {
		const { client, http } = await loadClient();
		const sent: Sent[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
				sent.push({ url: String(input), init: init ?? {} });
				return Response.json(rejection["404.001.03"].body, { status: 404 });
			}),
		);
		const invalidated = initHttp(http, ["stale-token", "also-stale"]);

		let cause: unknown;
		try {
			await client
				.createDarajaClient({
					baseURL: "https://acme.test/api/billing",
					settings: () => TEST_DARAJA_SETTINGS,
				})
				.stkPush(stkRequest, NO_CANCEL);
		} catch (error) {
			cause = error;
		}

		expect(cause).toMatchObject({ statusCode: 404 });
		expect(sent.map(authorizationOf)).toEqual([
			"Bearer stale-token",
			"Bearer also-stale",
		]);
		expect(invalidated).toEqual(["stale-token"]);
	});
});
