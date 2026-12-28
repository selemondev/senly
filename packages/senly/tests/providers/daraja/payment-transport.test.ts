import { createProviderRegistry } from "@senly/provider";
import { afterEach, expect, test, vi } from "vitest";

import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";

import { accepted, connected, timed, callOptions } from "./client-fixture";

const token = (n = 1) =>
	Response.json({ access_token: "token-" + n, expires_in: 3599 });
const challenge = (status = 404, errorCode = "404.001.03") =>
	Response.json(
		{ errorCode, errorMessage: "Invalid Access Token" },
		{ status },
	);
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

test.each([
	[404, "404.001.03"],
	[401, "401.002.01"],
	[400, "400.003.01"],
] as const)(
	"HTTP %s token rejection retries the identical payment once under the original deadline",
	async (status, code) => {
		let tokens = 0;
		const posts: RequestInit[] = [];
		const { send } = connected((_url, init) => {
			if (init.method === "GET") return token(++tokens);
			posts.push(init);
			return posts.length === 1 ? challenge(status, code) : accepted();
		});
		await expect(send()).resolves.toMatchObject({
			CheckoutRequestID: "ws_CO_1",
		});
		expect(
			posts.map((post) => new Headers(post.headers).get("authorization")),
		).toEqual(["Bearer token-1", "Bearer token-2"]);
		expect(posts[1]?.body).toEqual(posts[0]?.body);
		expect(JSON.parse(String(posts[0]?.body))).toMatchObject({
			Amount: 100,
			PhoneNumber: "254712345678",
			AccountReference: expect.stringMatching(/^[a-f0-9]{12}$/),
		});
		expect(posts[0]?.signal).toBe(posts[1]?.signal);
	},
);
test("a second rejection is returned to the caller and never leads to a third POST", async () => {
	let issued = 0;
	const posted: (string | null)[] = [];
	const { send } = connected((_url, init) => {
		if (init.method === "GET") return token(++issued);
		posted.push(new Headers(init.headers).get("authorization"));
		return challenge();
	});
	await expect(send()).rejects.toMatchObject({
		statusCode: 404,
		errorCode: "invalid_access_token",
	});
	expect(posted).toEqual(["Bearer token-1", "Bearer token-2"]);
});
test.each([false, true])(
	"a hung payment is aborted at the original deadline, with token refresh %s",
	async (retry) => {
		timed();
		let issued = 0;
		const posts: RequestInit[] = [];
		const { send, unsent } = connected((_url, init) => {
			if (init.method === "GET") return token(++issued);
			posts.push(init);
			if (retry && posts.length === 1) return challenge();
			return new Promise<Response>((_, reject) =>
				init.signal?.addEventListener("abort", () =>
					reject(init.signal?.reason),
				),
			);
		});
		const pending = send().catch((error: Error) => error);
		await vi.advanceTimersByTimeAsync(27999);
		expect(posts).toHaveLength(retry ? 2 : 1);
		expect(posts.at(-1)?.signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		const error = await pending;
		expect(posts.at(-1)?.signal?.aborted).toBe(true);
		expect(error).toBeInstanceOf(Error);
		expect(unsent.has(error)).toBe(false);
	},
);
test.each([
	[27000, 1500],
	[29000, 0],
])(
	"a token refusal after %ims and refresh after %ims cannot replay beyond the deadline",
	async (delay, refresh) => {
		timed();
		let issued = 0,
			posts = 0;
		const { send, unsent } = connected((_url, init) => {
			if (init.method === "GET" && ++issued === 1) return token();
			if (init.method === "POST") posts++;
			return new Promise<Response>((resolve) =>
				setTimeout(
					() => resolve(init.method === "GET" ? token(2) : challenge()),
					init.method === "GET" ? refresh : delay,
				),
			);
		});
		const pending = send().catch((error: Error) => error);
		await vi.advanceTimersByTimeAsync(31000);
		const error = await pending;
		expect(error).toBeInstanceOf(Error);
		expect(unsent.has(error)).toBe(false);
		expect(posts).toBe(1);
	},
);
test("four stalled token requests fail within the original budget and never send the payment", async () => {
	timed();
	const methods: string[] = [];
	const { send, unsent } = connected((_url, init) => {
		methods.push(String(init.method));
		return new Promise<Response>((resolve) =>
			setTimeout(() => resolve(token()), 31000),
		);
	});
	const pending = send().catch((error: Error) => error);
	await vi.advanceTimersByTimeAsync(28000);
	expect(unsent.has(await pending)).toBe(true);
	await vi.advanceTimersByTimeAsync(31000);
	expect(methods).toEqual(["GET", "GET", "GET", "GET"]);
});
test.each([
	[
		403,
		() => new Response("<html>Blocked</html>", { status: 403 }),
		"rate_limit_exceeded",
	],
	[
		429,
		() =>
			Response.json(
				{
					fault: {
						faultstring: "Spike arrest violation",
						detail: { errorcode: "policies.ratelimit.SpikeArrestViolation" },
					},
				},
				{ status: 429 },
			),
		"rate_limit_exceeded",
	],
	[403, () => challenge(403), "invalid_access_token"],
] as const)(
	"HTTP %s with a Daraja firewall or token response maps to its registry error",
	async (_, reply, code) => {
		const { client } = connected((_url, init) =>
			init.method === "GET" ? token() : reply(),
		);
		const query = client.stkQuery(
			{ checkout_request_id: "ws_CO_1" },
			callOptions,
		);
		await expect(query).rejects.toMatchObject({ errorCode: code });
		if (code === "rate_limit_exceeded")
			await expect(query).rejects.toMatchObject({
				context: {
					provider_code: "429",
					action: expect.stringMatching(/wait|minute/i),
				},
			});
	},
);
test.each([
	[500, "500.001.1001", "Wrong credentials", "invalid_credentials"],
	[500, "500.001.1001", "Merchant does not exist", "invalid_credentials"],
	[
		500,
		"500.001.1001",
		"Unable to lock subscriber, a transaction is already in process for the current subscriber",
		"transaction_in_progress",
	],
	[
		400,
		"400.002.02",
		"Bad Request - Invalid PhoneNumber",
		"invalid_phone_number",
	],
	[
		400,
		"400.002.02",
		"Bad Request - Invalid CallBackURL",
		"invalid_request_payload",
	],
	[400, "400.002.05", "Invalid Request Payload", "invalid_request_payload"],
	[500, "500.003.1001", "Internal Server Error", null],
	[500, "500.002.1001", "Service is temporarily unavailable.", null],
	[500, "500.099.999", "Unknown", null],
	[502, "", "", null],
	[503, "", "", null],
	[504, "", "", null],
] as const)(
	"STK %s %s %s is mapped once without resubmission",
	async (status, errorCode, errorMessage, code) => {
		let posts = 0;
		vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
			if (init.method === "GET") return token();
			posts++;
			return Response.json({ errorCode, errorMessage }, { status });
		});
		const registry = await createProviderRegistry({
			mode: "test",
			providers: { shop: testDarajaProvider(darajaFixtureEnv()) },
			baseURL: "https://shop.example/api/billing",
		});
		try {
			const quote = {
				sessionId: "session",
				money: { amount: 10000, currency: "KES" as const },
			};
			const plan = await registry.payments.prepare({
				...quote,
				optionId: registry.payments.options(quote)[0]!.id,
				reference: "attempt",
				idempotencyKey: "once",
				payer: { phone: "0712345678" },
			});
			if (plan.kind !== "ready") throw new Error("Expected a prepared payment");
			const result = await registry.payments.collect(
				plan.attempt,
				callOptions.signal,
			);
			expect(result).toMatchObject(
				code
					? { kind: "refused", error: { code } }
					: { kind: "outcome_unknown" },
			);
			expect(posts).toBe(1);
		} finally {
			await registry.shutdown();
		}
	},
);
