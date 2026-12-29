import { expect, test } from "vitest";

import type { CallbackSource } from "../src/callbacks/dispatch";
import { createDispatcher } from "../src/callbacks/dispatch";
import type { CallbackEvent } from "../src/callbacks/routes";
import { createCallbackRoutes } from "../src/callbacks/routes";

const source: CallbackSource = {
	registration: "payments",
	providerId: "mobile",
	mode: "live",
	merchant: "shop",
	account: "123456",
	testClock: null,
};
const request = {
	method: "POST",
	path: "/api/billing/providers/payments/charge",
	headers: new Headers({ "x-origin": "mobile" }),
	body: new Uint8Array(),
	query: new URLSearchParams("merchant=other&account=changed"),
	sourceIp: null,
	receivedAt: new Date(100),
};
const signal = new AbortController().signal;
const routes = createCallbackRoutes(
	{
		charge: { method: "POST", type: "event", path: "/charge" },
		resume: { method: "GET", type: "return", path: "/charge" },
		validation: { method: "POST", type: "validation", path: "/validate" },
	},
	"https://example.com/api/billing",
	"payments",
	"live",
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
		dispatch(request, signal),
		dispatch(request, signal),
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
		{ path: request.path + "/" },
		{ method: "post" },
	]) {
		const miss = await dispatch({ ...request, ...patch }, signal);
		expect(miss.type).toBe("unmatched");
		expect(miss.response.status).toBe(404);
	}
	const returned = await dispatch({ ...request, method: "GET" }, signal);
	expect(returned).toEqual({ type: "return", response: returned.response });
	expect(returned.response.headers.get("location")).toBe(
		"https://example.com/orders",
	);
	const validation = await dispatch(
		{ ...request, path: "/api/billing/providers/payments/validate" },
		signal,
	);
	expect(validation).toEqual({
		type: "validation",
		response: validation.response,
	});
	expect(await validation.response.text()).toBe("valid");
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
						occurredAt: request.receivedAt,
					},
				],
			}),
		},
	]);
	const ordinary = createDispatcher([{ source, callbacks: bind() }]);
	for (const result of [
		await dispatch(request, signal),
		await ordinary({ ...request, headers: new Headers() }, signal),
	]) {
		expect(result).toEqual({ type: "untrusted", response: result.response });
		expect(result.response.status).toBe(403);
		expect(await result.response.text()).toBe("");
	}
});

test("refuses malformed correlation fields from an authenticated event", async () => {
	for (const invalid of [{ reference: " " }, { evidence: "" }]) {
		const dispatch = createDispatcher([{ source, callbacks: bind(invalid) }]);
		await expect(dispatch(request, signal)).rejects.toThrow("Invalid event");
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
		createDispatcher([{ ...entry, source: { ...source, testClock: "test" } }]),
	).toThrow("clock");
});
