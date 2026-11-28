import type { PublicLogger } from "@senly/logger";
import CircuitBreaker from "opossum";
import * as z from "zod";

import { isBreakerRefusal } from "@/core/circuit-breaker";
import { PROVIDER_CALL_SETTINGS } from "@/core/circuit-breaker/provider-call-policy";

import type { ConfiguredX402Facilitator } from "./facilitator-settings";

export const X402_FACILITATOR_BREAKER = "x402:facilitator";
export const X402_VERIFY_TIMEOUT_MS = 5_000;
export const X402_SETTLE_TIMEOUT_MS = 15_000;
export const X402_SUPPORTED_TIMEOUT_MS = 5_000;
export const X402_VERSION = 2;

export interface X402PaymentRequirements {
	readonly scheme: "exact";
	readonly network: string;
	readonly amount: string;
	readonly asset: string;
	readonly payTo: string;
	readonly maxTimeoutSeconds: number;
	readonly extra: { readonly name: string; readonly version: string };
}

export const X402_PAYMENT_IDENTIFIER = "payment-identifier";

export const X402_PAYMENT_IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export const X402_PAYMENT_IDENTIFIER_SCHEMA = {
	$schema: "https://json-schema.org/draft/2020-12/schema",
	type: "object",
	properties: {
		required: { type: "boolean" },
		id: { type: "string", minLength: 16, maxLength: 128 },
	},
	required: ["required"],
} as const;

export interface X402PaymentIdentifierExtension {
	readonly info: { readonly required: boolean; readonly id: string };
	readonly schema: typeof X402_PAYMENT_IDENTIFIER_SCHEMA;
}

export interface X402PaymentPayload {
	readonly x402Version: 2;
	readonly resource?: {
		readonly url: string;
		readonly description?: string;
		readonly mimeType?: string;
	};
	readonly accepted: X402PaymentRequirements;
	readonly payload: {
		readonly signature: string;
		readonly authorization: {
			readonly from: string;
			readonly to: string;
			readonly value: string;
			readonly validAfter: string;
			readonly validBefore: string;
			readonly nonce: string;
		};
	};
	readonly extensions?: {
		readonly [X402_PAYMENT_IDENTIFIER]: X402PaymentIdentifierExtension;
	};
}

export interface X402FacilitatorRequest {
	readonly paymentPayload: X402PaymentPayload;
	readonly paymentRequirements: X402PaymentRequirements;
}

const accountAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const baseUnits = z.string().regex(/^[1-9][0-9]{0,77}$/);
const unixSeconds = z.string().regex(/^[0-9]{1,20}$/);

const requirementsSchema = z.strictObject({
	scheme: z.literal("exact"),
	network: z.string().min(1).max(64),
	amount: baseUnits,
	asset: accountAddress,
	payTo: accountAddress,
	maxTimeoutSeconds: z.number().int().positive(),
	extra: z.strictObject({
		name: z.string().min(1).max(64),
		version: z.string().min(1).max(16),
	}),
});

const sameAddress = (left: string, right: string) =>
	left.toLowerCase() === right.toLowerCase();

const requestSchema = z
	.strictObject({
		paymentRequirements: requirementsSchema,
		paymentPayload: z.strictObject({
			x402Version: z.literal(X402_VERSION),
			resource: z
				.strictObject({
					url: z.string().min(1),
					description: z.string().optional(),
					mimeType: z.string().optional(),
				})
				.optional(),
			accepted: requirementsSchema,
			payload: z.strictObject({
				signature: z.string().regex(/^0x(?:[0-9a-fA-F]{2}){65,4096}$/),
				authorization: z.strictObject({
					from: accountAddress,
					to: accountAddress,
					value: baseUnits,
					validAfter: unixSeconds,
					validBefore: unixSeconds,
					nonce: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
				}),
			}),
			extensions: z
				.strictObject({
					[X402_PAYMENT_IDENTIFIER]: z.strictObject({
						info: z.strictObject({
							required: z.boolean(),
							id: z.string().regex(X402_PAYMENT_IDENTIFIER_PATTERN),
						}),
						schema: z.looseObject({}),
					}),
				})
				.optional(),
		}),
	})
	.refine(({ paymentRequirements: required, paymentPayload }) => {
		const { accepted } = paymentPayload;
		const { authorization } = paymentPayload.payload;
		return (
			accepted.network === required.network &&
			accepted.amount === required.amount &&
			sameAddress(accepted.asset, required.asset) &&
			sameAddress(accepted.payTo, required.payTo) &&
			sameAddress(authorization.to, required.payTo) &&
			authorization.value === required.amount &&
			BigInt(authorization.validAfter) < BigInt(authorization.validBefore)
		);
	});

export const x402SupportedSchema = z.object({
	kinds: z.array(
		z.looseObject({
			x402Version: z.number(),
			scheme: z.string(),
			network: z.string(),
		}),
	),
});

const verifySchema = z.looseObject({
	isValid: z.boolean(),
	invalidReason: z.string().optional(),
	payer: z.string().optional(),
});

const settleSchema = z.looseObject({
	success: z.boolean(),
	errorReason: z.string().optional(),
	payer: z.string().optional(),
	transaction: z.string(),
	network: z.string(),
	amount: z.string().optional(),
});

export interface X402SupportedKind {
	readonly x402Version: number;
	readonly scheme: string;
	readonly network: string;
}

export interface X402VerifyResponse {
	readonly isValid: boolean;
	readonly invalidReason: string | null;
	readonly payer: string | null;
}

export interface X402SettleResponse {
	readonly success: boolean;
	readonly errorReason: string | null;
	readonly payer: string | null;
	readonly transaction: string;
	readonly network: string;
	readonly amount: string | null;
}

export type X402FacilitatorFailure = {
	readonly kind:
		| "timeout"
		| "unreachable"
		| "redirected"
		| "server_error"
		| "bad_response"
		| "circuit_open"
		| "invalid_request";
	readonly status: number | null;
};

export type X402FacilitatorResult<Value> =
	| { readonly ok: true; readonly value: Value }
	| { readonly ok: false; readonly failure: X402FacilitatorFailure };

export interface X402Facilitator {
	readonly origin: string;
	readonly breaker: {
		readonly name: string;
		readonly opened: boolean;
	};
	supported(
		signal?: AbortSignal,
	): Promise<X402FacilitatorResult<readonly X402SupportedKind[]>>;
	verify(
		request: X402FacilitatorRequest,
		signal?: AbortSignal,
	): Promise<X402FacilitatorResult<X402VerifyResponse>>;
	settle(
		request: X402FacilitatorRequest,
		signal?: AbortSignal,
	): Promise<X402FacilitatorResult<X402SettleResponse>>;
	shutdown(): void;
}

export const supportsExactV2 = (
	kinds: readonly X402SupportedKind[],
	network: string,
): boolean =>
	kinds.some(
		(kind) =>
			kind.x402Version === X402_VERSION &&
			kind.scheme === "exact" &&
			kind.network === network,
	);

class FacilitatorCallFailed extends Error {
	constructor(readonly failure: X402FacilitatorFailure) {
		super(`x402 facilitator call failed: ${failure.kind}`);
	}
}

const isRedirectRefusal = (error: Error): boolean => {
	if ("code" in error && error.code === "UnexpectedRedirect") return true;
	const cause = error.cause;
	return cause instanceof Error && /redirect/i.test(cause.message);
};

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

type ParsedJson =
	| { readonly ok: true; readonly value: JsonValue }
	| { readonly ok: false };

const parseJson = (text: string): ParsedJson => {
	try {
		const value: JsonValue = JSON.parse(text);
		return { ok: true, value };
	} catch {
		return { ok: false };
	}
};

type Endpoint = "/supported" | "/verify" | "/settle";

export const createX402Facilitator = (input: {
	settings: ConfiguredX402Facilitator;
	logger: PublicLogger;
	fetch?: (url: string, init: RequestInit) => Promise<Response>;
	timeout?: (ms: number) => AbortSignal;
}): X402Facilitator => {
	const { settings, logger } = input;
	const send = input.fetch ?? globalThis.fetch;
	const timeoutAfter = input.timeout ?? AbortSignal.timeout;
	const breaker = new CircuitBreaker(
		async (task: () => Promise<void>) => task(),
		{
			name: X402_FACILITATOR_BREAKER,
			timeout: false,
			...PROVIDER_CALL_SETTINGS.breaker,
		},
	);
	const logBreaker = (state: "open" | "half_open" | "closed") => {
		const fields = {
			domain: "circuit_breaker",
			action: "x402.facilitator_state_change",
			outcome: state === "open" ? "failed" : "info",
			details: {
				breaker: X402_FACILITATOR_BREAKER,
				origin: settings.origin,
				state,
			},
		} as const;
		if (state === "open")
			logger.error("x402 facilitator circuit breaker opened", fields);
		else logger.info("x402 facilitator circuit breaker state changed", fields);
	};
	breaker.on("open", () => logBreaker("open"));
	breaker.on("halfOpen", () => logBreaker("half_open"));
	breaker.on("close", () => logBreaker("closed"));

	const headers = new Headers({
		accept: "application/json",
		"content-type": "application/json",
	});
	if (settings.token !== null) {
		headers.set("authorization", `Bearer ${settings.token}`);
	}

	const request = async <Value>(
		endpoint: Endpoint,
		body: string | null,
		timeoutMs: number,
		parse: (status: number, json: ParsedJson) => Value | null,
		signal: AbortSignal | undefined,
	): Promise<Value> => {
		const timeout = timeoutAfter(timeoutMs);
		const combined =
			signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
		let response: Response;
		let text: string;
		try {
			response = await send(`${settings.url}${endpoint}`, {
				method: body === null ? "GET" : "POST",
				headers,
				body,
				redirect: "error",
				signal: combined,
			});
			text = await response.text();
		} catch (error) {
			if (signal?.aborted) throw signal.reason;
			throw new FacilitatorCallFailed({
				kind: timeout.aborted
					? "timeout"
					: error instanceof Error && isRedirectRefusal(error)
						? "redirected"
						: "unreachable",
				status: null,
			});
		}
		const value = parse(response.status, parseJson(text));
		if (value !== null) return value;
		throw new FacilitatorCallFailed({
			kind: response.status >= 500 ? "server_error" : "bad_response",
			status: response.status,
		});
	};

	const call = async <Value>(
		endpoint: Endpoint,
		body: string | null,
		timeoutMs: number,
		parse: (status: number, json: ParsedJson) => Value | null,
		signal: AbortSignal | undefined,
	): Promise<X402FacilitatorResult<Value>> => {
		let outcome: { value: Value } | undefined;
		try {
			await breaker.fire(async () => {
				outcome = {
					value: await request(endpoint, body, timeoutMs, parse, signal),
				};
			});
		} catch (error) {
			if (signal?.aborted) throw signal.reason;
			const failure: X402FacilitatorFailure =
				error instanceof FacilitatorCallFailed
					? error.failure
					: isBreakerRefusal(error)
						? { kind: "circuit_open", status: null }
						: { kind: "unreachable", status: null };
			logger.warn("x402 facilitator call failed", {
				domain: "payment",
				action: "x402.facilitator_call_failed",
				outcome: "failed",
				details: {
					origin: settings.origin,
					endpoint,
					failure: failure.kind,
					status: failure.status,
				},
			});
			return { ok: false, failure };
		}
		if (outcome === undefined) {
			return { ok: false, failure: { kind: "unreachable", status: null } };
		}
		return { ok: true, value: outcome.value };
	};

	const exchange = (request: X402FacilitatorRequest): string | null =>
		requestSchema.safeParse(request).success
			? JSON.stringify({
					x402Version: X402_VERSION,
					paymentPayload: request.paymentPayload,
					paymentRequirements: request.paymentRequirements,
				})
			: null;

	const invalidRequest = {
		ok: false,
		failure: { kind: "invalid_request", status: null },
	} as const;

	return {
		origin: settings.origin,
		breaker: {
			get name() {
				return breaker.name;
			},
			get opened() {
				return breaker.opened;
			},
		},
		supported: (signal) =>
			call(
				"/supported",
				null,
				X402_SUPPORTED_TIMEOUT_MS,
				(status, json) => {
					if (status < 200 || status > 299 || !json.ok) return null;
					const parsed = x402SupportedSchema.safeParse(json.value);
					return parsed.success
						? parsed.data.kinds.map(({ x402Version, scheme, network }) => ({
								x402Version,
								scheme,
								network,
							}))
						: null;
				},
				signal,
			),
		verify: async (request, signal) => {
			const body = exchange(request);
			if (body === null) return invalidRequest;
			return call(
				"/verify",
				body,
				X402_VERIFY_TIMEOUT_MS,
				(_status, json) => {
					if (!json.ok) return null;
					const parsed = verifySchema.safeParse(json.value);
					return parsed.success
						? {
								isValid: parsed.data.isValid,
								invalidReason: parsed.data.invalidReason ?? null,
								payer: parsed.data.payer ?? null,
							}
						: null;
				},
				signal,
			);
		},
		settle: async (request, signal) => {
			const body = exchange(request);
			if (body === null) return invalidRequest;
			return call(
				"/settle",
				body,
				X402_SETTLE_TIMEOUT_MS,
				(_status, json) => {
					if (!json.ok) return null;
					const parsed = settleSchema.safeParse(json.value);
					return parsed.success
						? {
								success: parsed.data.success,
								errorReason: parsed.data.errorReason ?? null,
								payer: parsed.data.payer ?? null,
								transaction: parsed.data.transaction,
								network: parsed.data.network,
								amount: parsed.data.amount ?? null,
							}
						: null;
				},
				signal,
			);
		},
		shutdown: () => breaker.shutdown(),
	};
};
