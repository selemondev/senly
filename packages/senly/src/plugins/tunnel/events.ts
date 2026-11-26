import { randomUUID } from "node:crypto";

import type { AgentGuidance } from "@senly/errors/types";

import { createPaymentEndpoint } from "@/core/api";
import type { SenlyStructuredEventData } from "@/core/api/utils/event-schema";
import { createSseResponse } from "@/core/api/utils/sse";
import { realClock } from "@/core/context/clock";
import type {
	PaymentProgressDetails,
	PaymentVerificationOutcome,
} from "@/core/payments/progress-events";
import { PaymentProgress } from "@/core/payments/progress-events";
import { defineSenlyErrors } from "@/core/plugins";
import type {
	SenlyRuntimeEvent,
	SenlyRuntimeEvents,
} from "@/core/runtime/events";
import type { PaymentIntentResponse } from "@/core/schemas";
import { agentGuidanceSchema } from "@/core/schemas/versions/2026-11-26/api/payment-intent.schema";
import { devApiAccess } from "@/core/security/instance-key";
import type { InternalAdapter } from "@/core/types/context";

import { tunnelPluginEnabled } from "./reconcile";

export type TunnelEventType =
	| "tunnel.connected"
	| "tunnel.disconnected"
	| "payment.prompt_requested"
	| "payment.prompt_accepted"
	| "payment.prompt_rejected"
	| "payment.prompt_unconfirmed"
	| "payment.callback_received"
	| "payment.verified"
	| "payment.retry_scheduled"
	| "payment.succeeded"
	| "payment.failed"
	| "payment.cancelled"
	| "tunnel.callback_queued"
	| "tunnel.callback_replayed"
	| "tunnel.callback_refused"
	| "tunnel.callback_expired"
	| "tunnel.callback_dropped"
	| "tunnel.page_while_down";

export type RelayNoticeData = {
	arrivedAt: string;
	path: string;
	method?: string;
	ip?: string | null;
	kind?: string;
};

const RELAY_NOTICE_TYPES: ReadonlySet<TunnelEventType> = new Set([
	"tunnel.callback_queued",
	"tunnel.callback_replayed",
	"tunnel.callback_refused",
	"tunnel.callback_expired",
	"tunnel.callback_dropped",
	"tunnel.page_while_down",
]);

export type TunnelEventError = {
	code: string;
	message?: string;
	action?: string;
	agent?: AgentGuidance;
	url?: string;
};

export type TunnelEventData = {
	id: string;
	at: string;
	url?: string;
	retryInMs?: number;
	paymentIntentId?: string;
	amount?: number;
	currency?: string;
	phone?: string;
	reference?: string;
	checkoutSessionId?: string;
	latencyMs?: number;
	outcome?: PaymentVerificationOutcome;
	attempt?: number;
	maxAttempts?: number;
	nextAttemptAt?: string;
	arrivedAt?: string;
	path?: string;
	method?: string;
	ip?: string;
	callbackKind?: string;
	error?: TunnelEventError;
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
		message: "Missing or invalid tunnel events token.",
		statusCode: 401,
	},
});

const RUNTIME_TO_TUNNEL_TYPE: Record<string, TunnelEventType> = {
	"tunnel.connected": "tunnel.connected",
	"tunnel.disconnected": "tunnel.disconnected",
	"tunnel.callback_queued": "tunnel.callback_queued",
	"tunnel.callback_replayed": "tunnel.callback_replayed",
	"tunnel.callback_refused": "tunnel.callback_refused",
	"tunnel.callback_expired": "tunnel.callback_expired",
	"tunnel.callback_dropped": "tunnel.callback_dropped",
	"tunnel.page_while_down": "tunnel.page_while_down",
	[PaymentProgress.PROMPT_REQUESTED]: "payment.prompt_requested",
	[PaymentProgress.PROMPT_ACCEPTED]: "payment.prompt_accepted",
	[PaymentProgress.PROMPT_REJECTED]: "payment.prompt_rejected",
	[PaymentProgress.PROMPT_UNCONFIRMED]: "payment.prompt_unconfirmed",
	[PaymentProgress.CALLBACK_RECEIVED]: "payment.callback_received",
	[PaymentProgress.VERIFIED]: "payment.verified",
	[PaymentProgress.RETRY_SCHEDULED]: "payment.retry_scheduled",
	"payment_intent.succeeded": "payment.succeeded",
	"payment_intent.failed": "payment.failed",
	"payment_intent.canceled": "payment.cancelled",
};

type PaymentIntentEventData = SenlyStructuredEventData<
	Partial<PaymentIntentResponse>,
	PaymentProgressDetails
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
		return undefined;
	} finally {
		clearTimeout(timer);
	}
};

const toTunnelError = (lastError: unknown): TunnelEventError | undefined => {
	if (typeof lastError !== "object" || lastError === null) return undefined;
	// SAFETY: the object check above passed; each field is checked below before use.
	const { code, message, action, agent, url } = lastError as Record<
		string,
		unknown
	>;
	if (typeof code !== "string" || code.length === 0) return undefined;
	const guidance = agentGuidanceSchema.safeParse(agent);
	return {
		code,
		message: typeof message === "string" ? message : undefined,
		action: typeof action === "string" ? action : undefined,
		agent: guidance.success ? guidance.data : undefined,
		url: typeof url === "string" ? url : undefined,
	};
};

type TunnelPaymentIntent = Partial<PaymentIntentResponse> & {
	provider_metadata?: unknown;
	last_error?: unknown;
};

const toPaymentData = async (
	type: TunnelEventType,
	intent: TunnelPaymentIntent,
	timestamp: number,
	lookup: CheckoutSessionLookup,
): Promise<Omit<TunnelEventData, "id" | "at">> => ({
	paymentIntentId: intent.id,
	amount: intent.amount,
	currency: intent.currency,
	reference: receiptNumber(intent.provider_metadata),
	checkoutSessionId: intent.id
		? await findCheckoutSessionId(intent.id, lookup)
		: undefined,
	latencyMs:
		intent.created_at !== undefined
			? Math.max(0, timestamp - intent.created_at * 1000)
			: undefined,
	error:
		type === "payment.succeeded"
			? undefined
			: toTunnelError(intent.last_error ?? intent.latest_attempt?.last_error),
});

const toProgressData = async (
	type: TunnelEventType,
	intent: TunnelPaymentIntent,
	details: PaymentProgressDetails,
	lookup: CheckoutSessionLookup,
): Promise<Omit<TunnelEventData, "id" | "at">> => {
	const paymentIntentId = intent.id;
	switch (type) {
		case "payment.prompt_requested":
			return {
				paymentIntentId,
				amount: intent.amount,
				currency: intent.currency,
				phone: details.phone,
				checkoutSessionId: paymentIntentId
					? await findCheckoutSessionId(paymentIntentId, lookup)
					: undefined,
			};
		case "payment.prompt_accepted":
			return { paymentIntentId };
		case "payment.callback_received":
			return { paymentIntentId, latencyMs: details.latency_ms };
		case "payment.verified":
			return { paymentIntentId, outcome: details.outcome };
		case "payment.retry_scheduled":
			return {
				paymentIntentId,
				attempt: details.attempt,
				maxAttempts: details.max_attempts,
				nextAttemptAt: details.next_attempt_at,
			};
		default:
			return {
				paymentIntentId,
				error: toTunnelError(
					intent.last_error ?? intent.latest_attempt?.last_error,
				),
			};
	}
};

export const toTunnelEvent = async (
	event: SenlyRuntimeEvent,
	lookup: CheckoutSessionLookup,
): Promise<TunnelEvent | null> => {
	const type = RUNTIME_TO_TUNNEL_TYPE[event.type];
	if (!type) return null;

	const base = { id: event.id, at: new Date(event.timestamp).toISOString() };
	if (type === "tunnel.connected" || type === "tunnel.disconnected") {
		// SAFETY: the tunnel plugin emits tunnel events with `{ url, retryInMs? }`.
		const tunnel = event.data as { url?: string; retryInMs?: number } | null;
		return {
			type,
			data: { ...base, url: tunnel?.url, retryInMs: tunnel?.retryInMs },
		};
	}
	if (RELAY_NOTICE_TYPES.has(type)) {
		// SAFETY: the tunnel plugin emits relay notices with the fields of `RelayNoticeData`.
		const notice = event.data as RelayNoticeData | null;
		return {
			type,
			data: {
				...base,
				arrivedAt: notice?.arrivedAt,
				path: notice?.path,
				method: notice?.method,
				ip: notice?.ip ?? undefined,
				callbackKind: notice?.kind,
			},
		};
	}

	// SAFETY: core emits every mapped payment event through `buildEventData`.
	const data = event.data as PaymentIntentEventData | null;
	const intent = data?.resource ?? {};
	const payment =
		type === "payment.succeeded" ||
		type === "payment.failed" ||
		type === "payment.cancelled"
			? await toPaymentData(type, intent, event.timestamp, lookup)
			: await toProgressData(type, intent, data?.details ?? {}, lookup);
	return { type, data: { ...base, ...payment } };
};

const toFrame = ({ type, data }: TunnelEvent): string =>
	`id: ${data.id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

const REPLAY_LIMIT = 100;

type TunnelEventHub = {
	recent: TunnelEvent[];
	listeners: Set<(event: TunnelEvent) => void>;
};

const hubs = new WeakMap<SenlyRuntimeEvents, TunnelEventHub>();

const tunnelEventHub = (
	runtimeEvents: SenlyRuntimeEvents,
	lookup: CheckoutSessionLookup,
): TunnelEventHub => {
	const existing = hubs.get(runtimeEvents);
	if (existing) return existing;
	const hub: TunnelEventHub = { recent: [], listeners: new Set() };
	let pending = Promise.resolve();
	runtimeEvents.subscribe((event) => {
		pending = pending
			.then(() => toTunnelEvent(event, lookup))
			.then((message) => {
				if (!message) return;
				hub.recent.push(message);
				if (hub.recent.length > REPLAY_LIMIT) hub.recent.shift();
				for (const listener of hub.listeners) listener(message);
			})
			.catch(() => {});
	});
	hubs.set(runtimeEvents, hub);
	return hub;
};

const STREAM_START_ID = "start";

const eventsAfter = (
	recent: TunnelEvent[],
	lastEventId: string | null | undefined,
): TunnelEvent[] => {
	if (!lastEventId) return [];
	if (lastEventId === STREAM_START_ID) return recent;
	const index = recent.findIndex((event) => event.data.id === lastEventId);
	return index === -1 ? recent : recent.slice(index + 1);
};

export const createTunnelEventsEndpoint = (
	connectedUrl: () => string | undefined,
) =>
	createPaymentEndpoint(
		"/tunnel/events",
		{
			method: "GET",
			operationId: "streamTunnelEvents",
			metadata: {
				public: true,
				openapi: {
					description:
						"Dev-only: live payment events for the local tunnel, as server-sent events. Send the tunnel events token derived from the instance secret (`tunnelEventsToken` from `@senly/core/security`) as a bearer token, and the last received event id as Last-Event-ID to replay missed events.",
					responses: {
						"200": { description: "Event stream" },
						"401": { description: "Missing or invalid tunnel events token" },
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
				devApiAccess(
					ctx.headers?.get("authorization"),
					ctx.context.secret,
					realClock.now(),
				) !== "all"
			) {
				throw tunnelErrors.eventsUnauthorized();
			}

			const hub = tunnelEventHub(
				ctx.context.runtimeEvents,
				ctx.context.internalAdapter,
			);
			const lastEventId = ctx.headers?.get("last-event-id");

			return createSseResponse(
				(connection) => {
					if (!lastEventId) {
						connection.send(
							`id: ${hub.recent.at(-1)?.data.id ?? STREAM_START_ID}\n\n`,
						);
					}
					const url = connectedUrl();
					if (url && !lastEventId) {
						const greeting = {
							id: randomUUID(),
							at: realClock.now().toISOString(),
							url,
						};
						connection.send(
							`event: tunnel.connected\ndata: ${JSON.stringify(greeting)}\n\n`,
						);
					}
					for (const event of eventsAfter(hub.recent, lastEventId)) {
						connection.send(toFrame(event));
					}

					const listener = (event: TunnelEvent) =>
						connection.send(toFrame(event));
					hub.listeners.add(listener);
					return () => {
						hub.listeners.delete(listener);
					};
				},
				{ signal: ctx.request?.signal },
			);
		},
	);
