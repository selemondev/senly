import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import { PaymentProviders } from "@senly/shared";

import { createPaymentEndpoint } from "@/core/api";
import type { SenlyStructuredEventData } from "@/core/api/utils/event-schema";
import { createSseResponse } from "@/core/api/utils/sse";
import { defineSenlyErrors } from "@/core/plugins";
import type { SenlyRuntimeEvent } from "@/core/runtime/events";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";

import { tunnelPluginEnabled } from "./reconcile";

export type TunnelEventType =
	| "tunnel.connected"
	| "payment.callback_received"
	| "payment.succeeded"
	| "payment.failed"
	| "payment.cancelled";

/** `at` is ISO 8601; `amount` is in minor units of `currency`; `url` is the tunnel's public URL on `tunnel.connected`. */
export type TunnelEventData = {
	id: string;
	at: string;
	url?: string;
	amount?: number;
	currency?: string;
	reference?: string;
	checkoutSessionId?: string;
	latencyMs?: number;
};

export type TunnelEvent = { type: TunnelEventType; data: TunnelEventData };

const tunnelErrors = defineSenlyErrors("tunnel", {
	eventsNotFound: {
		code: "TUNNEL_EVENTS_NOT_FOUND",
		message: "Tunnel events are only available in development.",
		statusCode: 404,
	},
	eventsUnauthorized: {
		code: "TUNNEL_EVENTS_UNAUTHORIZED",
		message: "Missing or invalid instance secret.",
		statusCode: 401,
	},
});

const RUNTIME_TO_TUNNEL_TYPE: Record<string, TunnelEventType> = {
	"tunnel.connected": "tunnel.connected",
	[`${PaymentProviders.DARAJA.toLowerCase()}.callback.received`]:
		"payment.callback_received",
	"payment_intent.succeeded": "payment.succeeded",
	"payment_intent.failed": "payment.failed",
	"payment_intent.canceled": "payment.cancelled",
};

type PaymentIntentEventData = SenlyStructuredEventData<
	Partial<PaymentIntentResponse>
>;

type CheckoutSessionLookup = Pick<
	InternalAdapter,
	"findCheckoutSessionByPaymentIntentId"
>;

const receiptNumber = (providerMetadata: unknown): string | undefined => {
	if (
		typeof providerMetadata !== "object" ||
		providerMetadata === null ||
		!("provider_receipt_number" in providerMetadata)
	) {
		return undefined;
	}
	const receipt = providerMetadata.provider_receipt_number;
	return typeof receipt === "string" && receipt.length > 0
		? receipt
		: undefined;
};

// The lookup is one indexed query; a hung connection must not hold back every later frame on the stream.
const CHECKOUT_LOOKUP_TIMEOUT_MS = 1_000;

const findCheckoutSessionId = async (
	paymentIntentId: string,
	lookup: CheckoutSessionLookup,
): Promise<string | undefined> => {
	const timeout = Promise.withResolvers<undefined>();
	const timer = setTimeout(timeout.resolve, CHECKOUT_LOOKUP_TIMEOUT_MS);
	try {
		const session = await Promise.race([
			lookup.findCheckoutSessionByPaymentIntentId(paymentIntentId),
			timeout.promise,
		]);
		return session?.id;
	} catch {
		// The session id is a convenience for matching a payment to its checkout; the event still streams without it.
		return undefined;
	} finally {
		clearTimeout(timer);
	}
};

const toPaymentData = async (
	intent: Partial<PaymentIntentResponse>,
	timestamp: number,
	lookup: CheckoutSessionLookup,
): Promise<Omit<TunnelEventData, "id" | "at">> => ({
	amount: intent.amount,
	currency: intent.currency,
	reference:
		receiptNumber(intent.provider_metadata) ??
		intent.provider_transaction_id ??
		undefined,
	checkoutSessionId: intent.id
		? await findCheckoutSessionId(intent.id, lookup)
		: undefined,
	// `created_at` is unix seconds, so this is the time from intent creation to its outcome.
	latencyMs:
		intent.created_at !== undefined
			? Math.max(0, timestamp - intent.created_at * 1000)
			: undefined,
});

/** Maps a runtime event to its tunnel stream message, or null for events the stream does not carry. */
export const toTunnelEvent = async (
	event: SenlyRuntimeEvent,
	lookup: CheckoutSessionLookup,
): Promise<TunnelEvent | null> => {
	const type = RUNTIME_TO_TUNNEL_TYPE[event.type];
	if (!type) return null;

	const base = { id: event.id, at: new Date(event.timestamp).toISOString() };
	if (type === "tunnel.connected") {
		// SAFETY: the tunnel plugin emits `tunnel.connected` with `{ url }`.
		const url = (event.data as { url?: string } | null)?.url;
		return { type, data: { ...base, url } };
	}

	// SAFETY: core emits every mapped callback and payment intent event through `buildEventData`.
	const data = event.data as PaymentIntentEventData | null;
	if (type === "payment.callback_received") {
		return { type, data: { ...base, latencyMs: data?.request?.durationMs } };
	}

	const payment = data?.resource
		? await toPaymentData(data.resource, event.timestamp, lookup)
		: {};
	return { type, data: { ...base, ...payment } };
};

const toFrame = ({ type, data }: TunnelEvent): string =>
	`id: ${data.id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

const BEARER_SCHEME = "bearer ";

// Digests have equal length, so the comparison leaks neither the secret nor its length.
const hasInstanceSecret = (
	authorization: string | null | undefined,
	secret: string | undefined,
): boolean => {
	// RFC 7235: the auth scheme is case-insensitive.
	if (
		!secret ||
		authorization?.slice(0, BEARER_SCHEME.length).toLowerCase() !==
			BEARER_SCHEME
	) {
		return false;
	}
	return timingSafeEqual(
		createHash("sha256")
			.update(authorization.slice(BEARER_SCHEME.length))
			.digest(),
		createHash("sha256").update(secret).digest(),
	);
};

/** `connectedUrl` returns the tunnel's public URL once connected; new clients then get a `tunnel.connected` frame first. */
export const createTunnelEventsEndpoint = (
	connectedUrl: () => string | undefined,
) =>
	createPaymentEndpoint(
		"/tunnel/events",
		{
			method: "GET",
			operationId: "streamTunnelEvents",
			metadata: {
				openapi: {
					description:
						"Dev-only: live payment events for the local tunnel, as server-sent events. Send the instance secret as a bearer token.",
					responses: {
						"200": { description: "Event stream" },
						"401": { description: "Missing or invalid instance secret" },
						"404": { description: "Not available outside development" },
					},
				},
			},
		},
		async (ctx) => {
			if (!tunnelPluginEnabled()) {
				throw tunnelErrors.eventsNotFound();
			}
			if (
				!hasInstanceSecret(
					ctx.headers?.get("authorization"),
					ctx.context.secret,
				)
			) {
				throw tunnelErrors.eventsUnauthorized();
			}

			const { runtimeEvents, internalAdapter } = ctx.context;

			return createSseResponse(
				(connection) => {
					const url = connectedUrl();
					if (url) {
						connection.send(
							toFrame({
								type: "tunnel.connected",
								data: { id: randomUUID(), at: new Date().toISOString(), url },
							}),
						);
					}

					// The checkout lookup is async; chaining keeps frames in emission order.
					let pending = Promise.resolve();
					return runtimeEvents.subscribe((event) => {
						pending = pending
							.then(() => toTunnelEvent(event, internalAdapter))
							.then((message) => {
								if (message) connection.send(toFrame(message));
							})
							// A frame that fails to map is dropped so later events still stream.
							.catch(() => {});
					});
				},
				{ signal: ctx.request?.signal },
			);
		},
	);
