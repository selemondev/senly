import { expect, test, vi } from "vitest";

import {
	createDarajaTransport,
	type DarajaRequest,
} from "../../src/daraja/api/client";
import type { DarajaSettings } from "../../src/daraja/api/protocol";

const settings: DarajaSettings = {
	environment: "sandbox",
	apiUrl: "https://untrusted.example",
	stkTarget: { transactionType: "paybill" },
	callbackSourceIps: [],
	callbackTokenSecret: undefined,
	collect: {
		consumerKey: "collect",
		consumerSecret: "secret",
		businessShortCode: "111",
		passKey: "test",
	},
	payout: {
		tokenApp: "b2c",
		consumerKey: "payout",
		consumerSecret: "secret",
		shortCode: "222",
		initiator: {
			name: "test",
			password: undefined,
			securityCredential: "test",
		},
	},
};

function input(patch: Partial<DarajaRequest> = {}): DarajaRequest {
	return {
		path: "/mpesa/stkpush/v1/processrequest",
		body: '{"Amount":10}',
		app: "primary",
		signal: new AbortController().signal,
		callDeadline: Date.now() + 10_000,
		...patch,
	};
}

function connect(
	reply: (request: Request) => Response | Promise<Response>,
	options = settings,
) {
	const unsent = new Set<unknown>();
	const fetcher = Object.assign(
		async (url: Parameters<typeof fetch>[0], init?: RequestInit) =>
			reply(new Request(url, init)),
		{ preconnect: globalThis.fetch.preconnect },
	);
	const request = createDarajaTransport(
		options,
		(error) => unsent.add(error),
		fetcher,
	);
	return { request, unsent };
}

const token = (value: string) =>
	Response.json({ access_token: value, expires_in: "3599" });
const accepted = () => Response.json({ ResponseCode: "0" });

test("Daraja sends exact JSON to the fixed host under the selected consumer app", async () => {
	const calls: string[][] = [];
	const { request } = connect(async (req) => {
		calls.push([
			req.method,
			req.url,
			req.headers.get("Authorization") ?? "",
			req.headers.get("Content-Type") ?? "",
			req.redirect,
			await req.text(),
		]);
		return req.method === "GET" ? token("access-" + calls.length) : accepted();
	});
	expect(await request(input())).toEqual({
		data: { ResponseCode: "0" },
		error: null,
	});
	await request(input({ app: "b2c", path: "/mpesa/b2c/v3/paymentrequest" }));
	await request(input());
	const host = "https://sandbox.safaricom.co.ke";
	const auth = host + "/oauth/v1/generate?grant_type=client_credentials";
	const collect = [
		"POST",
		host + "/mpesa/stkpush/v1/processrequest",
		"Bearer access-1",
		"application/json",
		"error",
		'{"Amount":10}',
	];
	expect(calls).toEqual([
		["GET", auth, "Basic Y29sbGVjdDpzZWNyZXQ=", "", "error", ""],
		collect,
		["GET", auth, "Basic cGF5b3V0OnNlY3JldA==", "", "error", ""],
		[
			"POST",
			host + "/mpesa/b2c/v3/paymentrequest",
			"Bearer access-3",
			"application/json",
			"error",
			'{"Amount":10}',
		],
		collect,
	]);
});

test("each connection owns its token and a payout with primary credentials shares it", async () => {
	const hosts: string[] = [];
	const reply = (req: Request) => {
		if (req.method === "POST") return accepted();
		hosts.push(new URL(req.url).hostname);
		return token("primary");
	};
	const first = connect(reply, { ...settings, payout: undefined });
	const second = connect(reply, { ...settings, environment: "production" });
	await Promise.all([
		first.request(input()),
		first.request(
			input({ app: "b2c", path: "/mpesa/accountbalance/v1/query" }),
		),
		second.request(input()),
	]);
	expect(hosts.sort()).toEqual([
		"api.safaricom.co.ke",
		"sandbox.safaricom.co.ke",
	]);
});

test("only explicit token rejections permit one repeat of an identical POST", async () => {
	for (const [status, errorCode] of [
		[401, "unauthorized"],
		[400, "400.003.01"],
		[400, "401.002.01"],
		[404, "404.001.03"],
	] as const) {
		let issued = 0;
		const posts: string[] = [];
		const { request } = connect(async (req) => {
			if (req.method === "GET") return token("token-" + ++issued);
			posts.push(req.headers.get("Authorization") + " " + (await req.text()));
			return Response.json(
				{ status: 200, errorCode, requestId: "id" },
				{ status },
			);
		});
		expect(await request(input())).toEqual({
			data: null,
			error: { status, errorCode, requestId: "id" },
		});
		expect(posts).toEqual([
			'Bearer token-1 {"Amount":10}',
			'Bearer token-2 {"Amount":10}',
		]);
	}
});

test("a late rejection of an older token keeps the fresh token available", async () => {
	let issued = 0;
	let attempts = 0;
	const late = Promise.withResolvers<Response>();
	const denied = () =>
		Response.json({ errorCode: "404.001.03" }, { status: 404 });
	const { request } = connect((req) => {
		if (req.method === "GET") return token("token-" + ++issued);
		if (req.headers.get("Authorization") === "Bearer token-1")
			return ++attempts === 1 ? late.promise : denied();
		return accepted();
	});
	const calls = [request(input()), request(input())];
	await Promise.race(calls);
	late.resolve(denied());
	await Promise.all(calls);
	expect(issued).toBe(2);
});

test("failed authentication is marked unsent and the next caller can try again", async () => {
	let issued = 0;
	const { request, unsent } = connect((req) => {
		if (req.method === "POST") return accepted();
		if (++issued === 1) return new Response("private OAuth details");
		return token("next");
	});
	const error = await request(input()).catch((cause: Error) => cause);
	expect(unsent.has(error)).toBe(true);
	expect(String(error)).not.toContain("private");
	expect(await request(input())).toEqual({
		data: { ResponseCode: "0" },
		error: null,
	});
});

test("cancellation and deadlines only stop their own wait for a shared token", async () => {
	const controller = new AbortController();
	const oauth = Promise.withResolvers<Response>();
	const sent: string[] = [];
	let issued = 0;
	const { request, unsent } = connect(async (req) => {
		if (req.method === "POST") {
			sent.push(await req.text());
			return accepted();
		}
		issued++;
		const response = await oauth.promise;
		req.signal.throwIfAborted();
		return response;
	});
	const cancelled = request(input({ signal: controller.signal })).catch(
		(error: Error) => error,
	);
	const expired = request(input({ callDeadline: Date.now() + 15 })).catch(
		(error: Error) => error,
	);
	const active = request(input({ body: '{"Amount":7}' }));
	controller.abort();
	expect(unsent.has(await cancelled)).toBe(true);
	expect(unsent.has(await expired)).toBe(true);
	oauth.resolve(token("shared"));
	await active;
	expect(issued).toBe(1);
	expect(sent).toEqual(['{"Amount":7}']);
});

test("invalid paths, expired deadlines and aborted calls never start authentication", async () => {
	let calls = 0;
	const { request, unsent } = connect(() => {
		calls++;
		return accepted();
	});
	for (const patch of [
		{ path: "//example.org/pay" },
		{ path: "https://example.org/pay" },
		{ path: "/mpesa/../oauth" },
		{ signal: AbortSignal.abort() },
		{ callDeadline: Date.now() - 1 },
	]) {
		const failure = await request(input(patch)).catch((error: Error) => error);
		expect(unsent.has(failure)).toBe(true);
	}
	expect(calls).toBe(0);
});

test("ordinary refusals and provider failures never replay a payment", async () => {
	let posts = 0;
	for (const status of [400, 403, 404, 429, 500, 503]) {
		const { request } = connect((req) => {
			if (req.method === "GET") return token("valid");
			posts++;
			return Response.json(
				{ errorCode: "400.002.02", errorMessage: "Bad field" },
				{ status },
			);
		});
		expect(await request(input())).toEqual({
			data: null,
			error: { status, errorCode: "400.002.02", errorMessage: "Bad field" },
		});
	}
	expect(posts).toBe(6);
});

test("lost, cancelled or unreadable POST replies leave an unknown outcome and do not leak details", async () => {
	const controller = new AbortController();
	let posts = 0;
	const post = [
		() => new Response("private upstream reply", { status: 502 }),
		() => Response.json(["private data"]),
		() => {
			throw new Error("private network details");
		},
		() => {
			controller.abort();
			return accepted();
		},
	];
	for (const reply of post) {
		const { request, unsent } = connect((req) => {
			if (req.method === "GET") return token("valid");
			posts++;
			return reply();
		});
		await expect(request(input({ signal: controller.signal }))).rejects.toThrow(
			/^Daraja request outcome is unknown\.$/,
		);
		expect(unsent.size).toBe(0);
	}
	expect(posts).toBe(4);
});

test("a failed token refresh after dispatch leaves an unknown outcome", async () => {
	let issued = 0;
	const { request, unsent } = connect((req) => {
		if (req.method === "POST")
			return Response.json({ errorCode: "401.002.01" }, { status: 401 });
		if (++issued === 1) return token("expired");
		return new Response(null, { status: 403 });
	});
	await expect(request(input())).rejects.toThrow(
		"Daraja request outcome is unknown.",
	);
	expect(unsent.size).toBe(0);
	expect(issued).toBe(2);
});

test("an explicit B2C credential pair identical to collection shares the same live grant", async () => {
	let grants = 0;
	const posted: (string | null)[] = [];
	const { request } = connect(
		(req) => {
			if (req.method === "GET") return token("grant-" + ++grants);
			posted.push(req.headers.get("Authorization"));
			return accepted();
		},
		{
			...settings,
			payout: {
				...settings.payout!,
				consumerKey: settings.collect.consumerKey,
				consumerSecret: settings.collect.consumerSecret,
			},
		},
	);
	await Promise.all([
		request(input()),
		request(input({ app: "b2c", path: "/mpesa/b2c/v3/paymentrequest" })),
	]);
	expect(grants).toBe(1);
	expect(posted).toEqual(["Bearer grant-1", "Bearer grant-1"]);
});

test("the last of 500 cancelled callers releases OAuth and a late reply cannot replace the next grant", async () => {
	const hung = Promise.withResolvers<Response>();
	const grants: AbortSignal[] = [];
	const posted: (string | null)[] = [];
	const { request, unsent } = connect((req) => {
		if (req.method === "POST") {
			posted.push(req.headers.get("Authorization"));
			return accepted();
		}
		grants.push(req.signal);
		return grants.length === 1 ? hung.promise : token("fresh");
	});
	const callers = Array.from({ length: 500 }, () => new AbortController());
	const stopped = Promise.allSettled(
		callers.map(({ signal }) => request(input({ signal }))),
	);
	for (const caller of callers.slice(1)) caller.abort();
	expect(grants[0]?.aborted).toBe(false);
	callers[0]!.abort();
	const replacement = request(input());
	hung.resolve(token("abandoned"));
	await replacement;
	await request(input());
	const results = await stopped;
	expect(
		results.every(
			(result) => result.status === "rejected" && unsent.has(result.reason),
		),
	).toBe(true);
	expect(grants.map((signal) => signal.aborted)).toEqual([true, false]);
	expect(posted).toEqual(["Bearer fresh", "Bearer fresh"]);
});

test("cancellation during OAuth backoff prevents retries and leaves the next caller free to authenticate", async () => {
	vi.useFakeTimers();
	try {
		let grants = 0;
		const { request, unsent } = connect((req) => {
			if (req.method === "POST") return accepted();
			return ++grants === 1
				? new Response(null, { status: 503 })
				: token("new");
		});
		const controller = new AbortController();
		const attempt = request(input({ signal: controller.signal })).catch(
			(cause: unknown) => cause,
		);
		await vi.advanceTimersByTimeAsync(999);
		controller.abort();
		expect(unsent.has(await attempt)).toBe(true);
		await vi.advanceTimersByTimeAsync(7001);
		expect(grants).toBe(1);
		expect(await request(input())).toMatchObject({
			data: { ResponseCode: "0" },
		});
		expect(grants).toBe(2);
	} finally {
		vi.useRealTimers();
	}
});

test("a malformed or expired OAuth lifetime never authorizes a payment", async () => {
	for (const expires_in of [0, "0", -1, "1.25", "1e2", " ", "invalid"]) {
		let posts = 0;
		const { request, unsent } = connect((req) => {
			if (req.method === "GET")
				return Response.json({ access_token: "expired", expires_in });
			posts++;
			return accepted();
		});
		const outcome = await request(input()).catch((cause: unknown) => cause);
		expect(unsent.has(outcome)).toBe(true);
		expect(posts).toBe(0);
	}
});
