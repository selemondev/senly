import { ApiError } from "@senly/errors";
import { createDarajaClient } from "@senly/provider/daraja/client";
import CircuitBreaker from "opossum";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ZodError } from "zod";

import { isBreakerRefusal } from "@/core/circuit-breaker";
import { paymentErrorFromCause } from "@/core/payments/payment-error";
import {
	createDarajaRegistry,
	darajaClientOptions,
	TEST_DARAJA_COLLECT_ONLY_SETTINGS,
} from "@/test-support/daraja";

import { callOptions, push } from "./client-fixture";
import { connectDaraja, token } from "./token-provider-fixture";

const failureOf = <T>(call: () => Promise<T>) =>
	call().then(
		() => {
			throw new Error("expected the Daraja call to reject");
		},
		(cause: unknown) => {
			if (cause instanceof Error) return cause;
			throw new Error("Expected a typed failure", { cause });
		},
	);

afterEach(() => vi.unstubAllGlobals());

async function initiation(reply: () => Response) {
	const posts: string[] = [];
	const { prompt, reverse } = await connectDaraja((url, init) => {
		if (init.method === "GET") return token();
		posts.push(new URL(url).pathname);
		return reply();
	});
	return { send: () => prompt("pi1"), reverse, posts };
}

describe("an STK push answered by a documented refusal", () => {
	test.each([
		[400, "400.002.02", "Bad Request - Invalid PhoneNumber", "400.002.02"],
		[400, "400.002.05", "Invalid Request Payload", "400.002.05"],
		[400, "400.003.02", "Bad Request", "400.003.02"],
		[404, "404.001.04", "Invalid Authentication Header", "404.001.04"],
		[500, "500.001.1001", "Wrong credentials", "400.008.01"],
		[500, "500.001.1001", "Merchant does not exist", "400.008.01"],
		[500, "500.001.1001", "Unable to lock subscriber", "500.001.1001"],
	] as const)(
		"HTTP %i %s (%s) is a refusal with provider code %s",
		async (status, errorCode, errorMessage, providerCode) => {
			const { send, posts } = await initiation(() =>
				Response.json({ errorCode, errorMessage }, { status }),
			);
			expect(await send()).toEqual({ type: "refused", providerCode });
			expect(posts).toHaveLength(1);
		},
	);
});

describe("ambiguous responses after dispatch", () => {
	test.each([
		[400, undefined, undefined],
		[401, undefined, undefined],
		[402, undefined, undefined],
		[404, undefined, undefined],
		[409, undefined, undefined],
		[429, undefined, undefined],
		[451, undefined, undefined],
		[500, undefined, undefined],
		[502, undefined, undefined],
		[503, undefined, undefined],
		[504, undefined, undefined],
		[503, "   ", "Service Unavailable"],
		[503, "503.001.01", "Service Unavailable"],
		[500, "500.003.1001", "Internal Server Error"],
		[500, "500.003.02", "System is busy."],
		[500, "500.003.02", "Spike Arrest Violation"],
		[500, "500.003.03", "Quota Violation"],
		[400, "400.003.01", "Invalid Access Token"],
		[404, "404.001.03", "Invalid Access Token"],
		[404, "404.001.01", "Resource not found"],
		[405, "405.001", "Method Not Allowed"],
	] as const)(
		"HTTP %i %s %s cannot prove a prompt was rejected",
		async (status, errorCode, errorMessage) => {
			const { send, posts } = await initiation(() =>
				Response.json({ errorCode, errorMessage }, { status }),
			);
			expect(await send()).toEqual({ type: "outcome_unknown" });
			const challenge =
				status === 401 ||
				errorCode === "404.001.03" ||
				errorCode === "400.003.01";
			expect(posts).toHaveLength(challenge ? 2 : 1);
		},
	);

	test.each([
		[500, "500.003.1001"],
		[502, undefined],
		[503, undefined],
		[504, undefined],
		[500, "500.001.1001"],
		[500, "500.003.02"],
		[500, "500.003.03"],
		[404, "404.001.03"],
		[400, "400.002.02"],
	] as const)(
		"reversal HTTP %i (%s) stays unknown without automatic resubmission",
		async (status, errorCode) => {
			const { reverse, posts } = await initiation(() =>
				Response.json({ errorCode, errorMessage: "Rejected" }, { status }),
			);
			expect(await reverse()).toEqual({ type: "outcome_unknown" });
			expect(posts).toEqual(["/mpesa/reversal/v1/request"]);
		},
	);

	test.each([
		["socket hang-up", new TypeError("socket hang up")],
		["timeout", new Error("Timed out after 30000ms")],
		["thrown string", "ECONNRESET"],
		["undefined", undefined],
		["null", null],
		[
			"API error without a provider code",
			new ApiError("Upstream failed", "UPSTREAM", 500),
		],
		["validation error after dispatch", new ZodError([])],
	] as const)("%s cannot authorize a second attempt", async (_, cause) => {
		const { send, posts } = await initiation(() => {
			throw cause;
		});
		expect(await send()).toEqual({ type: "outcome_unknown" });
		expect(posts).toHaveLength(1);
	});

	test.each([
		["unreadable body", "{"],
		["missing status and code", "{}"],
		[
			"unknown nonzero code",
			JSON.stringify({ ResponseCode: "21", ResponseDescription: "Rejected" }),
		],
	] as const)("%s cannot prove rejection", async (_, body) => {
		const { send, posts } = await initiation(() => new Response(body));
		expect(await send()).toEqual({ type: "outcome_unknown" });
		expect(posts).toHaveLength(1);
	});
});

describe("failures before dispatch", () => {
	test("failed authentication prevents both payments and reversals", async () => {
		const requests: string[] = [];
		const { prompt, reverse } = await connectDaraja((url) => {
			requests.push(new URL(url).pathname);
			return Response.json(
				{ errorCode: "400.008.01", errorMessage: "Invalid Authentication" },
				{ status: 401 },
			);
		});
		expect(await prompt("pi1")).toEqual({
			type: "not_sent",
			reason: "request_not_sent",
		});
		expect(await reverse()).toEqual({
			type: "not_sent",
			reason: "request_not_sent",
		});
		expect(requests).toEqual(["/oauth/v1/generate"]);
	});

	test.each([
		"invalid amount",
		"unavailable callback URL",
		"missing credential",
	] as const)(
		"%s marks the request unsent before the HTTP boundary",
		async (reason) => {
			const request = vi.fn(async () => ({
				data: null,
				error: { status: 500 },
			}));
			const markRequestNotSent = vi.fn();
			const client = createDarajaClient({
				...darajaClientOptions(request),
				settings: () => TEST_DARAJA_COLLECT_ONLY_SETTINGS,
				callbackURL: () => {
					throw new Error("Missing public URL");
				},
				markRequestNotSent,
			});
			const error = await failureOf(async () =>
				reason === "missing credential"
					? client.reversalRequest(
							{ transaction_id: "OEI2AK4Q16", amount: 10_000 },
							callOptions,
						)
					: client.stkPush(
							{
								...push,
								amount: reason === "invalid amount" ? -1 : push.amount,
							},
							callOptions,
						),
			);
			expect(error).toBeInstanceOf(
				reason === "invalid amount" ? ZodError : Error,
			);
			expect(markRequestNotSent).toHaveBeenCalledWith(error);
			expect(request).not.toHaveBeenCalled();
		},
	);

	test.each([
		{
			code: "EOPENBREAKER",
			refuse: (breaker: CircuitBreaker) => {
				breaker.open();
			},
		},
		{
			code: "ESEMLOCKED",
			refuse: (breaker: CircuitBreaker) => {
				void breaker.fire(new Promise(() => {}));
			},
		},
		{
			code: "ESHUTDOWN",
			refuse: (breaker: CircuitBreaker) => {
				breaker.shutdown();
			},
		},
	])(
		"a call the circuit breaker refused with $code was never sent, is a definitive rejection and reads as provider unavailable",
		async ({ code, refuse }) => {
			const call = vi.fn(async () => "sent");
			const breaker = new CircuitBreaker(
				async (pending?: Promise<string>) => pending ?? call(),
				{ capacity: 1, timeout: false },
			);
			refuse(breaker);
			const error = await failureOf(() => breaker.fire());
			const paymentRegistry = await createDarajaRegistry();
			const at = new Date("2026-11-09T10:00:00Z");

			expect(error).toMatchObject({ code });
			expect(call).not.toHaveBeenCalled();
			expect(isBreakerRefusal(error)).toBe(true);
			expect(
				paymentErrorFromCause(
					{ paymentRegistry, logger: { warn: () => {} } },
					{ provider: "daraja" },
					error,
					at,
					"payment_initiation_failed",
				).code,
			).toBe("provider_unavailable");
			paymentRegistry.shutdown();
			breaker.shutdown();
		},
	);

	test("a breaker timeout cannot prove that a request was never sent", async () => {
		const hung = Promise.withResolvers<string>();
		const breaker = new CircuitBreaker(async () => hung.promise, {
			timeout: 5,
		});
		const error = await failureOf(() => breaker.fire());
		hung.resolve("late");
		expect(error).toMatchObject({ code: "ETIMEDOUT" });
		expect(isBreakerRefusal(error)).toBe(false);
		breaker.shutdown();
	});
});
