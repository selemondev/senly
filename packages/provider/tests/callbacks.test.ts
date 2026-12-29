import { describe, expect, test } from "vitest";

import {
	type CallbackSource,
	createDispatcher,
} from "../src/callbacks/dispatch";
import type {
	CallbackEvent,
	CallbackRequest,
	CallbackRoutes,
} from "../src/callbacks/routes";
import { createCallbackRoutes, defineCallback } from "../src/callbacks/routes";

const event = defineCallback({
	type: "event",
	method: "POST",
	path: "/charge",
});
const validation = defineCallback({
	type: "validation",
	method: "POST",
	path: "/c2b/validation",
});
const browser = defineCallback({
	type: "return",
	method: "GET",
	path: "/return",
});
const baseURL = "https://store.example/api/billing/";
const signal = new AbortController().signal;
const request: CallbackRequest = {
	body: new Uint8Array([255, 0, 13, 10]),
	headers: new Headers({ "x-event": "charge" }),
	query: new URLSearchParams(),
	sourceIp: null,
	receivedAt: new Date("2026-01-01T00:00:00Z"),
};

test("only verified event bytes reach the handler and produce payment facts", async () => {
	const routes = createCallbackRoutes(
		{ charge: event },
		baseURL,
		"merchant-2",
		"live",
	);
	expect(routes.url("charge")).toBe(
		"https://store.example/api/billing/providers/merchant-2/charge",
	);
	const [charge] = routes.bind({
		charge: {
			verify: async ({ body, headers }) =>
				body[0] === 255 && headers.get("x-event") === "charge",
			handle: ({ body }) => {
				if (body[0] !== 255)
					throw new Error("Unverified event reached the handler");
				return {
					response: new Response("OK"),
					facts: [{ type: "attempt_hint", providerReference: "request-21" }],
					eventId: "event-12",
				};
			},
		},
	});
	expect(
		await charge!.dispatch({ ...request, body: new Uint8Array() }, signal),
	).toEqual({ type: "untrusted" });
	const result = await charge!.dispatch(request, signal);
	expect(result).toMatchObject({
		type: "event",
		eventId: "event-12",
		facts: [{ type: "attempt_hint", providerReference: "request-21" }],
	});
});

test("validation requires a trusted source and can respond synchronously", async () => {
	const routes = createCallbackRoutes(
		{ validation },
		"http://localhost:3030",
		"mobile",
		"test",
	);
	const response = Response.json({ accepted: false });
	const [entry] = routes.bind({
		validation: {
			verify: ({ sourceIp }) => sourceIp === "192.0.2.1",
			handle: () => response,
		},
	});
	expect(await entry!.dispatch(request, signal)).toEqual({ type: "untrusted" });
	const result = await entry!.dispatch(
		{ ...request, sourceIp: "192.0.2.1" },
		signal,
	);
	expect(result).toEqual({ type: "validation", response });
});

test("a browser return cannot emit payment facts through a mismatched handler", async () => {
	const routes: CallbackRoutes = { browser };
	const [entry] = createCallbackRoutes(
		routes,
		baseURL,
		"merchant",
		"live",
	).bind({
		browser: {
			verify: () => true,
			handle: () => ({
				response: new Response(),
				facts: [],
				eventId: "browser-event",
			}),
		},
	});
	await expect(entry!.dispatch(request, signal)).rejects.toThrow(
		"must return a Response",
	);
});

test("incomplete event handlers fail before a provider accepts callbacks", () => {
	const declarations: CallbackRoutes = { event };
	const routes = createCallbackRoutes(
		declarations,
		baseURL,
		"merchant",
		"live",
	);
	expect(() => routes.bind({})).toThrow("Missing handler");
	expect(() =>
		routes.bind({ event: { handle: () => new Response() } }),
	).toThrow("Missing verifier");
});

test.each(["", "  "])(
	"rejects a blank callback name %j before binding handlers",
	(name) => {
		expect(() =>
			createCallbackRoutes({ [name]: event }, baseURL, "shop", "live"),
		).toThrow("callback name");
	},
);

test("rejects ambiguous paths and paths outside the provider namespace", () => {
	for (const path of [
		"/../charge",
		"/%2E%2E/charge",
		"//other.example/path",
		"/charge?key=1",
		"/a\\b",
		"/a//b",
		"/a#event",
	]) {
		expect(() =>
			createCallbackRoutes(
				{ event: { ...event, path } },
				baseURL,
				"shop",
				"live",
			),
		).toThrow("callback path");
	}
	expect(() =>
		createCallbackRoutes(
			{ first: event, second: event },
			baseURL,
			"shop",
			"live",
		),
	).toThrow("Duplicate callback route");
	expect(() =>
		createCallbackRoutes({ event }, baseURL, "../other", "live"),
	).toThrow("provider key");
});

test("public callback URLs exclude credentials and require HTTPS", () => {
	for (const url of [
		"http://localhost",
		"https://user:password@store.example",
		"https://store.example/?t=token",
		"https://store.example/#frag",
	]) {
		expect(() => createCallbackRoutes({ event }, url, "shop", "live")).toThrow(
			"HTTPS",
		);
	}
	expect(() =>
		createCallbackRoutes({ event }, "http://store.example", "shop", "test"),
	).toThrow("HTTPS");
});

test("an asynchronous verifier and its handler see the same original bytes, query, headers and time", async () => {
	const packet = {
		...request,
		body: Uint8Array.of(7),
		headers: new Headers({ "x-ref": "one" }),
		query: new URLSearchParams("ref=one"),
		receivedAt: new Date(42),
	};
	const verified = Promise.withResolvers<boolean>();
	const [entry] = createCallbackRoutes(
		{ event },
		baseURL,
		"provider",
		"live",
	).bind({
		event: {
			verify: ({ body }) => body[0] === 7 && verified.promise,
			handle: ({ body, headers, query, receivedAt }) => ({
				response: new Response(),
				eventId: headers.get("x-ref"),
				facts: [
					{
						type: "attempt_hint",
						providerReference: [
							body[0],
							query.get("ref"),
							receivedAt.getTime(),
						].join("/"),
					},
				],
			}),
		},
	});
	const pending = entry!.dispatch(packet, signal);
	packet.body.fill(8);
	packet.headers.set("x-ref", "two");
	packet.query.set("ref", "two");
	packet.receivedAt.setTime(43);
	verified.resolve(true);
	expect(await pending).toMatchObject({
		type: "event",
		eventId: "one",
		facts: [{ type: "attempt_hint", providerReference: "7/one/42" }],
	});
});

test("cancellation before or during verification stops callback handling", async () => {
	const controller = new AbortController();
	const handled: string[] = [];
	const [entry] = createCallbackRoutes({ event }, baseURL, "shop", "live").bind(
		{
			event: {
				verify: () => {
					controller.abort();
					return true;
				},
				handle: () => {
					handled.push("accepted");
					return { eventId: null, response: new Response(), facts: [] };
				},
			},
		},
	);
	await expect(
		entry!.dispatch(request, AbortSignal.abort()),
	).rejects.toMatchObject({ name: "AbortError" });
	await expect(
		entry!.dispatch(request, controller.signal),
	).rejects.toMatchObject({ name: "AbortError" });
	expect(handled).toEqual([]);
});

test("a validation timeout cannot yield a late approval", async () => {
	const controller = new AbortController();
	const approval = Promise.withResolvers<Response>();
	const entered = Promise.withResolvers<void>();
	const [entry] = createCallbackRoutes(
		{ validation },
		baseURL,
		"shop",
		"live",
	).bind({
		validation: {
			verify: () => true,
			handle: () => {
				entered.resolve();
				return approval.promise;
			},
		},
	});
	const pending = entry!.dispatch(request, controller.signal);
	await entered.promise;
	controller.abort();
	approval.resolve(Response.json({ accepted: true }));
	await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});

test("concurrent event deliveries keep the event ID and reference scoped to each registration", async () => {
	const connect = (key: string) =>
		createCallbackRoutes({ event }, baseURL, key, "live").bind({
			event: {
				verify: ({ headers }) => headers.get("x-account") === key,
				handle: async ({ body }) => {
					await Promise.resolve();
					const hint = {
						type: "attempt_hint",
						providerReference: key + "-" + body[0],
						extra: "private",
					} as const;
					return {
						eventId: "repeated",
						facts: [hint],
						response: new Response("OK"),
					};
				},
			},
		})[0]!;
	const one = connect("one");
	const two = connect("two");
	const packet = { ...request, headers: new Headers({ "x-account": "one" }) };
	const results = await Promise.all([
		one.dispatch(packet, signal),
		two.dispatch(packet, signal),
		one.dispatch(packet, signal),
	]);
	expect(results[1]).toEqual({ type: "untrusted" });
	for (const result of [results[0], results[2]]) {
		if (result.type !== "event") throw new Error("Missing event");
		expect(result.eventId).toBe("repeated");
		expect(result.facts).toEqual([
			{ type: "attempt_hint", providerReference: "one-255" },
		]);
	}
});

test("verified reversal and transfer events retain their own receipt IDs and fail as a unit on malformed data", async () => {
	const receipt = {
		transactionId: "txn-7",
		account: "merchant",
		occurredAt: request.receivedAt,
	};
	const reversal = {
		...receipt,
		type: "external_reversal",
		originalTransactionId: "txn-6",
		money: { currency: "KES", amount: 1200 },
	} as const;
	const transfer = {
		...receipt,
		type: "transfer",
		receipt: "txn-7:0",
		reference: null,
		trust: "final",
		network: "mobile",
		asset: "KES",
		value: { currency: "KES", baseUnits: 1200n, decimals: 2 },
	} as const;
	let eventId = "delivery-1";
	let fact: typeof transfer = transfer;
	const [entry] = createCallbackRoutes(
		{ event },
		baseURL,
		"merchant",
		"live",
	).bind({
		event: {
			verify: ({ headers }) => headers.get("x-event") === "charge",
			handle: () => ({
				response: new Response(),
				eventId,
				facts: [reversal, fact],
			}),
		},
	});
	const dispatch = () => entry!.dispatch(request, signal);
	expect(await dispatch()).toMatchObject({
		type: "event",
		facts: [reversal, transfer],
	});
	for (const raw of [
		'{"type":"unknown"}',
		'{"trust":"unconfirmed"}',
		'{"reference":""}',
	]) {
		fact = { ...transfer, ...JSON.parse(raw) };
		await expect(dispatch()).rejects.toThrow(TypeError);
	}
	fact = transfer;
	eventId = " ";
	await expect(dispatch()).rejects.toThrow(TypeError);
});

test("a browser return and a decision cannot opt into queued delivery through runtime configuration", () => {
	const policy = {
		delivery: "queue",
		allowedIps: ["192.0.2.1"],
		responseBody: "ok",
	} as const;
	const routes: CallbackRoutes = { validation, browser };
	const handlers = {
		validation: { verify: () => true, handle: () => new Response() },
		browser: { handle: () => new Response() },
	};
	const callbacks = createCallbackRoutes(routes, baseURL, "bank", "test");
	expect(callbacks.bind(handlers).map((c) => c.relay.delivery)).toEqual([
		"validation",
		"return",
	]);
	for (const name of ["validation", "browser"])
		expect(() => callbacks.bind(handlers, { [name]: policy })).toThrow(
			TypeError,
		);
});

describe("dispatch across registered callback routes", () => {
	const source: CallbackSource = {
		registration: "payments",
		providerId: "mobile",
		mode: "live",
		merchant: "shop",
		account: "123456",
		testClock: null,
	};
	const delivery = {
		method: "POST",
		path: "/api/billing/providers/payments/charge",
		headers: new Headers({ "x-origin": "mobile" }),
		body: new Uint8Array(),
		query: new URLSearchParams("merchant=other&account=changed"),
		sourceIp: null,
		receivedAt: new Date(100),
	};

	const routes = createCallbackRoutes(
		{
			charge: event,
			resume: { ...browser, path: event.path },
			validation: { ...validation, path: "/validate" },
		},
		baseURL,
		source.registration,
		source.mode,
	);

	function bind(result: Partial<CallbackEvent> = {}) {
		return routes.bind({
			charge: {
				verify: ({ headers }) => headers.get("x-origin") === "mobile",
				handle: () => ({
					eventId: null,
					facts: [{ type: "attempt_hint", providerReference: "sent-1" }],
					response: new Response("accepted"),
					...result,
				}),
			},
			resume: { handle: () => Response.redirect("https://example.com/orders") },
			validation: { verify: () => true, handle: () => new Response("valid") },
		});
	}

	test("verified early deliveries preserve correlation within the original connection and route", async () => {
		const connection = { ...source, credentials: "private" };
		const payload = {
			reference: "attempt-1",
			evidence: "query-1",
			eventId: "delivery-1",
			source: { account: "spoofed" },
			privateField: "discard",
		};
		const dispatch = createDispatcher([
			{ source: connection, callbacks: bind(payload) },
		]);
		connection.account = "rotated";
		for (const result of await Promise.all([
			dispatch(delivery, signal),
			dispatch(delivery, signal),
		])) {
			if (result.type !== "event") throw new Error("Missing event");
			expect(result.event).toEqual({
				source,
				route: "charge",
				eventId: "delivery-1",
				evidence: "query-1",
				reference: "attempt-1",
				facts: [{ type: "attempt_hint", providerReference: "sent-1" }],
			});
			expect(await result.response.text()).toBe("accepted");
		}
	});

	test("only an exact method and full path select an event, browser return or validation", async () => {
		const dispatch = createDispatcher([{ source, callbacks: bind() }]);
		for (const patch of [
			{ path: "/providers/payments/charge" },
			{ path: delivery.path + "/" },
			{ method: "post" },
		]) {
			const miss = await dispatch({ ...delivery, ...patch }, signal);
			expect(miss.type).toBe("unmatched");
			expect(miss.response.status).toBe(404);
		}
		const returned = await dispatch({ ...delivery, method: "GET" }, signal);
		expect(returned).toEqual({ type: "return", response: returned.response });
		expect(returned.response.headers.get("location")).toBe(
			"https://example.com/orders",
		);
		const decision = await dispatch(
			{ ...delivery, path: "/api/billing/providers/payments/validate" },
			signal,
		);
		expect(decision).toEqual({
			type: "validation",
			response: decision.response,
		});
		expect(await decision.response.text()).toBe("valid");
	});

	test("rejects invalid signatures and entire deliveries with a foreign account", async () => {
		const dispatch = createDispatcher([
			{
				source,
				callbacks: bind({
					facts: [
						{ type: "attempt_hint", providerReference: "sent-1" },
						{
							type: "external_reversal",
							transactionId: "refund-1",
							originalTransactionId: "payment-1",
							account: "other",
							money: { amount: 100, currency: "KES" },
							occurredAt: delivery.receivedAt,
						},
					],
				}),
			},
		]);
		const ordinary = createDispatcher([{ source, callbacks: bind() }]);
		for (const result of [
			await dispatch(delivery, signal),
			await ordinary({ ...delivery, headers: new Headers() }, signal),
		]) {
			expect(result).toEqual({ type: "untrusted", response: result.response });
			expect(result.response.status).toBe(403);
			expect(await result.response.text()).toBe("");
		}
	});

	test("refuses malformed correlation fields from an authenticated event", async () => {
		for (const invalid of [{ reference: " " }, { evidence: "" }]) {
			const dispatch = createDispatcher([{ source, callbacks: bind(invalid) }]);
			await expect(dispatch(delivery, signal)).rejects.toThrow("Invalid event");
		}
	});

	test("rejects conflicting routes, absent accounts and live callbacks on test clocks", () => {
		const entry = { source, callbacks: bind() };
		expect(() =>
			createDispatcher([
				entry,
				{ ...entry, source: { ...source, merchant: "another" } },
			]),
		).toThrow("Duplicate callback route");
		expect(() =>
			createDispatcher([{ ...entry, source: { ...source, account: "" } }]),
		).toThrow("account");
		expect(() =>
			createDispatcher([
				{ ...entry, source: { ...source, testClock: "test" } },
			]),
		).toThrow("clock");
	});
});
