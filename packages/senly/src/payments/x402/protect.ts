import { createHash, timingSafeEqual } from "node:crypto";

import { ApiError, rateLimitGuidance } from "@senly/errors";
import { paymentIntentLifecycle } from "@senly/machines/payment_intent/payment_intent.transition.machine";
import { authorizationMatchKey } from "@senly/provider";
import {
	type Currency,
	EventsEnum,
	Model,
	PaymentIntentStatus,
	Price,
	parseCurrency,
} from "@senly/shared";
import * as z from "zod";

import {
	assertActiveAgentIdentity,
	evaluateAgentAuthorizationPolicy,
} from "@/core/agents/commerce";
import { errorResponse } from "@/core/api/error-response";
import { requestIdFor } from "@/core/api/middlewares/request-id";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { fromBaseUnits } from "@/core/payments/asset-amount";
import { isLivePaymentAttempt } from "@/core/payments/attempts/attempt-rounds";
import type {
	AuthorizationPort,
	LookupResult,
	TransferFact,
	X402InspectResult,
	X402Requirements,
} from "@/core/payments/contract";
import { transferReceiptKey } from "@/core/payments/contract";
import type { PaymentRoute } from "@/core/payments/payment-method-router";
import { priceAvailability } from "@/core/prices/availability";
import { findPriceAmountIn } from "@/core/prices/currency-options";
import { withProviderScope } from "@/core/providers/scope";
import {
	enqueueReceiptVerifyJob,
	scheduleAttemptExpireJob,
} from "@/core/queue/queues/jobs";
import { RateLimitStore } from "@/core/redis/store";
import type {
	PaymentContext,
	X402PaymentPatch,
	X402PaymentRecord,
} from "@/core/types/context";
import { productTaxPercent } from "@/core/utils/basis-points";
import { getRateLimitClientId } from "@/core/utils/request-ip";

import {
	X402_PAYMENT_IDENTIFIER,
	X402_PAYMENT_IDENTIFIER_PATTERN,
	X402_PAYMENT_IDENTIFIER_SCHEMA,
	X402_VERSION,
	type X402FacilitatorRequest,
	type X402PaymentPayload,
	type X402PaymentRequirements,
} from "./facilitator";
import {
	assertX402Available,
	assertX402NetworkHealthy,
} from "./network-health";
import { resourceUrlHash } from "./payment-keys";

export const X402_CLAIM_MS = 30_000;
export const X402_SETTLE_MARGIN_MS = 20_000;
export const X402_MIN_VALIDITY_MS = X402_SETTLE_MARGIN_MS;
export const X402_MAX_VALIDITY_MS = 120_000;
export const X402_LOOKUP_AT_MS = [0, 1_000, 2_000, 4_000] as const;
export const X402_ROUTE_REQUESTS_PER_MINUTE = 300;
export const X402_PAYER_PAYMENTS_PER_MINUTE = 60;

const INTENT_CANCEL_SOURCES = paymentIntentLifecycle.sources({
	type: "CANCEL",
});

const PAYMENT_SIGNATURE = "payment-signature";
const PAYMENT_REQUIRED = "PAYMENT-REQUIRED";
const PAYMENT_RESPONSE = "PAYMENT-RESPONSE";
const MAX_SIGNATURE_HEADER_BYTES = 16_384;
const LOOKUP_TIMEOUT_MS = 5_000;
const CLOSED_STATES = {
	DELIVERED: true,
	UNDELIVERED: true,
	VOIDED: true,
	DELIVERY_LOST: true,
} as const satisfies Partial<Record<X402PaymentRecord["status"], true>>;
const WINDOW_REFUSALS = {
	X402_NOT_YET_VALID: true,
	X402_EXPIRED: true,
} as const satisfies Readonly<Record<string, true>>;

export interface X402ProtectIdentity {
	/** The customer the payment is recorded for. */
	readonly customer_id: string;
	/** The agent identity presenting the payment. */
	readonly agent_identity_id: string;
	/** The authorization policy whose limits must cover the price. */
	readonly authorization_policy_id: string;
}

export interface X402PaidRequest {
	/** Aborts when the payment's time budget runs out; the response is then discarded. */
	readonly signal: AbortSignal;
	readonly payment: {
		readonly id: string;
		readonly payer: string;
		readonly amount: number;
		readonly currency: string;
	};
}

export interface X402ProtectOptions {
	/** A one-off, untiered, tax-free price with an amount in the payment asset's currency. */
	readonly price: string;
	/** The URL the payment is bound to; defaults to the request URL without its query. */
	readonly resource?: (request: Request) => string;
	/** Names the customer, agent identity and authorization policy paying for the request. */
	readonly identify: (
		request: Request,
	) => X402ProtectIdentity | Promise<X402ProtectIdentity>;
	/** Answers a paid request. A status of 400 or above is returned unpaid. */
	readonly handler: (
		request: Request,
		paid: X402PaidRequest,
	) => Response | Promise<Response>;
}

type Offer = {
	readonly route: PaymentRoute;
	readonly authorization: AuthorizationPort;
	readonly requirements: X402Requirements;
	readonly amount: number;
	readonly currency: Currency;
};

const presentedSchema = z.object({
	x402Version: z.number(),
	resource: z.looseObject({ url: z.string() }).optional(),
	accepted: z.looseObject({
		scheme: z.string(),
		network: z.string(),
		asset: z.string(),
	}),
	payload: z.object({
		signature: z.string(),
		authorization: z.object({
			from: z.string(),
			to: z.string(),
			value: z.string(),
			validAfter: z.string(),
			validBefore: z.string(),
			nonce: z.string(),
		}),
	}),
	extensions: z
		.looseObject({
			[X402_PAYMENT_IDENTIFIER]: z
				.looseObject({
					info: z.looseObject({ id: z.string().optional() }),
				})
				.optional(),
		})
		.optional(),
});

type Presented = z.infer<typeof presentedSchema>;

const rateLimits = new RateLimitStore();

const base64Json = (json: string): string =>
	Buffer.from(json, "utf8").toString("base64");

const sameAddress = (left: string, right: string) =>
	left.toLowerCase() === right.toLowerCase();

const wireRequirements = (
	requirements: X402Requirements,
): X402PaymentRequirements => ({
	scheme: requirements.scheme,
	network: requirements.network,
	amount: requirements.amount.toString(),
	asset: requirements.asset,
	payTo: requirements.payTo,
	maxTimeoutSeconds: requirements.maxTimeoutSeconds,
	extra: { ...requirements.extra },
});

const invalid = (reason: string) =>
	new ApiError(
		"The x402 payment in the PAYMENT-SIGNATURE header is not valid for this resource.",
		"X402_PAYMENT_INVALID",
		400,
		{ reason },
	);

const alreadyUsed = (reason: string) =>
	new ApiError(
		"This x402 payment was already used for a delivered or different request.",
		"X402_PAYMENT_ALREADY_USED",
		409,
		{ reason },
	);

const unconfirmed = (reason: string) =>
	new ApiError(
		"The x402 payment is not confirmed on chain yet, so the response was withheld. Send the same request with the same payment again.",
		"X402_SETTLEMENT_UNCONFIRMED",
		503,
		{ reason },
	);

const priceNotSupported = (priceId: string, reason: string) =>
	new ApiError(
		`Price ${priceId} cannot be charged over x402. Use a one-off, untiered, tax-free price.`,
		"X402_PRICE_NOT_SUPPORTED",
		400,
		{ price: priceId, reason },
	);

const consumeRateLimit = async (
	context: PaymentContext,
	key: string,
	maxRequests: number,
) => {
	const consumed = await rateLimits.consume(
		key,
		maxRequests,
		60,
		context.logger,
	);
	if (consumed.admitted) return;
	const resetSeconds = Math.ceil(consumed.reset / 1000);
	const retryAfter = Math.max(
		1,
		resetSeconds - Math.floor(realClock.now().getTime() / 1000),
	);
	const error = new ApiError(
		`Rate limit exceeded. Maximum ${maxRequests} requests per minute.`,
		"RATE_LIMIT_EXCEEDED",
		429,
		{
			limit: maxRequests,
			remaining: 0,
			reset: resetSeconds,
			retry_after: retryAfter,
		},
	);
	error.headers = { "Retry-After": retryAfter.toString() };
	error.guidance = rateLimitGuidance(retryAfter);
	throw error;
};

const x402Routes = (context: PaymentContext) => {
	const registry = context.paymentRegistry;
	return registry.ids().flatMap((id) => {
		const adapter = registry.adapter(id);
		const authorization = adapter.authorization;
		if (authorization === undefined) return [];
		return adapter.describe().networks.flatMap((network) =>
			network.assets
				.filter((asset) => asset.x402 === true)
				.map((asset) => ({
					option: {
						network: network.id,
						asset: asset.id,
						currency: asset.unit,
					},
					authorization,
				})),
		);
	});
};

const resolveOffers = async (
	context: PaymentContext,
	priceId: string,
): Promise<readonly Offer[]> => {
	const routes = x402Routes(context);
	const [first] = routes;
	if (first === undefined) {
		throw new ApiError(
			"No payment network on this instance accepts x402 payments.",
			"PAYMENT_NETWORK_UNAVAILABLE",
			503,
			{ code: "X402_NETWORK_NOT_CONFIGURED" },
		);
	}
	if (context.x402Facilitator === null) {
		await assertX402Available(
			{ facilitator: null, health: context.internalAdapter },
			first.option.network,
		);
	}
	const price = await context.internalAdapter.findPriceById(priceId, {
		includeArchived: true,
	});
	if (!price) {
		throw new ApiError(`Price ${priceId} not found`, "PRICE_NOT_FOUND", 404);
	}
	if (priceAvailability(price) !== "available") {
		throw new ApiError(
			`Price '${priceId}' is not active`,
			"PRICE_NOT_ACTIVE",
			400,
		);
	}
	if (price.type !== Price.ONE_TIME)
		throw priceNotSupported(priceId, "recurring");
	if (
		price.model === Model.TIERED ||
		price.model === Model.VOLUME ||
		price.model === Model.PACKAGE ||
		price.transform_quantity?.divide_by != null
	) {
		throw priceNotSupported(priceId, "tiered");
	}
	const product = await context.internalAdapter.findProductById(
		price.product_id,
	);
	if (productTaxPercent(product) !== 0) {
		throw priceNotSupported(priceId, "taxed");
	}
	const offers: Offer[] = [];
	let refused: ApiError | null = null;
	for (const { option, authorization } of routes) {
		const amount = await findPriceAmountIn(
			context.adapter,
			price.id,
			option.currency,
		);
		if (amount === null) continue;
		if (amount.kind !== "unit") throw priceNotSupported(priceId, "tiered");
		const required = authorization.requirements({
			network: option.network,
			assetId: option.asset,
			amount: BigInt(amount.unit_amount),
		});
		if (required.kind === "refused") {
			refused = priceNotSupported(priceId, required.code);
			continue;
		}
		offers.push({
			route: context.paymentRegistry.router().route(
				{
					type: "stablecoin",
					network: option.network,
					asset: option.asset,
					payer: null,
					channel: "x402",
				},
				{ currency: option.currency, testClock: false },
			),
			authorization,
			requirements: required.requirements,
			amount: amount.unit_amount,
			currency: parseCurrency(option.currency),
		});
	}
	if (offers.length === 0) {
		throw (
			refused ??
			new ApiError(
				`Price ${priceId} has no amount in a currency an x402 asset pays`,
				"CURRENCY_MISMATCH",
				400,
				{ currency: price.currency },
			)
		);
	}
	const healthy: Offer[] = [];
	let unhealthy: ApiError | null = null;
	for (const offer of offers) {
		try {
			await assertX402NetworkHealthy(
				context.internalAdapter,
				offer.requirements.network,
			);
			healthy.push(offer);
		} catch (error) {
			if (!(error instanceof ApiError)) throw error;
			unhealthy = error;
		}
	}
	if (unhealthy !== null && healthy.length === 0) throw unhealthy;
	return healthy;
};

const paymentRequired = (
	offers: readonly Offer[],
	resourceUrl: string,
	message: string,
) =>
	base64Json(
		JSON.stringify({
			x402Version: X402_VERSION,
			error: message,
			resource: { url: resourceUrl },
			accepts: offers.map(({ requirements }) => wireRequirements(requirements)),
			extensions: {
				[X402_PAYMENT_IDENTIFIER]: {
					info: { required: false },
					schema: X402_PAYMENT_IDENTIFIER_SCHEMA,
				},
			},
		}),
	);

const decodePresented = (header: string): Presented => {
	if (header.length > MAX_SIGNATURE_HEADER_BYTES) throw invalid("too_large");
	let json: object;
	try {
		json = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
	} catch {
		throw invalid("not_base64_json");
	}
	const parsed = presentedSchema.safeParse(json);
	if (!parsed.success) throw invalid("malformed");
	return parsed.data;
};

const paymentIdentifier = (presented: Presented): string | null => {
	const id = presented.extensions?.[X402_PAYMENT_IDENTIFIER]?.info.id;
	if (id === undefined) return null;
	if (!X402_PAYMENT_IDENTIFIER_PATTERN.test(id)) {
		throw invalid("payment_identifier");
	}
	return id;
};

const facilitatorRequest = (
	presented: Presented,
	offer: Offer,
	identifier: string | null,
	resourceUrl: string,
): X402FacilitatorRequest => {
	const requirements = wireRequirements(offer.requirements);
	const paymentPayload: X402PaymentPayload = {
		x402Version: X402_VERSION,
		resource: { url: resourceUrl },
		accepted: requirements,
		payload: {
			signature: presented.payload.signature,
			authorization: { ...presented.payload.authorization },
		},
	};
	if (identifier === null) {
		return { paymentPayload, paymentRequirements: requirements };
	}
	return {
		paymentPayload: {
			...paymentPayload,
			extensions: {
				[X402_PAYMENT_IDENTIFIER]: {
					info: { required: false, id: identifier },
					schema: X402_PAYMENT_IDENTIFIER_SCHEMA,
				},
			},
		},
		paymentRequirements: requirements,
	};
};

const fingerprint = (
	offer: Offer,
	method: string,
	resourceUrl: string,
	payer: string,
	nonce: string,
	signature: string,
) =>
	createHash("sha256")
		.update(
			JSON.stringify([
				offer.requirements.scheme,
				offer.requirements.network,
				offer.requirements.asset.toLowerCase(),
				offer.requirements.amount.toString(),
				offer.requirements.payTo.toLowerCase(),
				method.toUpperCase(),
				resourceUrl,
				payer.toLowerCase(),
				nonce.toLowerCase(),
				signature.toLowerCase(),
			]),
			"utf8",
		)
		.digest("hex");

const sameFingerprint = (stored: string, presented: string): boolean => {
	const left = Buffer.from(stored, "utf8");
	const right = Buffer.from(presented, "utf8");
	return left.length === right.length && timingSafeEqual(left, right);
};

const matchesIdentity = (
	payment: X402PaymentRecord,
	identity: X402ProtectIdentity,
): boolean =>
	payment.customer_id !== null &&
	payment.agent_identity_id !== null &&
	payment.authorization_policy_id !== null &&
	stripPrefix(payment.customer_id) === stripPrefix(identity.customer_id) &&
	stripPrefix(payment.agent_identity_id) ===
		stripPrefix(identity.agent_identity_id) &&
	stripPrefix(payment.authorization_policy_id) ===
		stripPrefix(identity.authorization_policy_id);

const sleepUntil = (at: number) => {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, Math.max(0, at - realClock.now().getTime()));
	return promise;
};

const isBound = (
	transfer: TransferFact,
	payment: X402PaymentRecord,
	offer: Offer,
	transaction: string,
) =>
	transfer.transaction.toLowerCase() === transaction.toLowerCase() &&
	transfer.matchKeys.includes(
		authorizationMatchKey({
			assetId: payment.asset_id,
			payer: payment.payer,
			nonce: payment.nonce,
		}),
	) &&
	sameAddress(transfer.to, offer.requirements.payTo) &&
	transfer.assetId === payment.asset_id &&
	transfer.amount === offer.requirements.amount;

const recordTransfers = async (
	context: PaymentContext,
	offer: Offer,
	transfers: LookupResult & { status: "pending" | "final" },
) => {
	const { internalAdapter } = context;
	const { network } = offer.route;
	const recorded = new Map<TransferFact, string>();
	for (const transfer of transfers.transfers) {
		const receiptKey = transferReceiptKey(transfer);
		const existing =
			await internalAdapter.findPaymentReceiptByProviderTransactionId(
				offer.route.provider,
				transfer.network,
				receiptKey,
			);
		if (existing) {
			recorded.set(transfer, existing.status);
			continue;
		}
		const asset =
			network.assets.find(({ id }) => id === transfer.assetId) ?? null;
		if (asset === null) continue;
		const amount = fromBaseUnits(transfer.amount, asset).value.amount;
		if (amount <= 0) continue;
		const receipt = await internalAdapter.createPaymentReceipt({
			provider: offer.route.provider,
			network: transfer.network,
			asset_id: transfer.assetId,
			asset_amount: transfer.amount.toString(),
			provider_transaction_id: receiptKey,
			payment_reference: transfer.matchKeys[0] ?? receiptKey,
			amount,
			currency: parseCurrency(asset.unit),
			provider_transaction_time: transfer.occurredAt
				.toISOString()
				.replace(/[-:T.Z]/g, "")
				.slice(0, 14),
			occurred_at: Math.floor(transfer.occurredAt.getTime() / 1000),
			account: transfer.to,
			payer_phone_number: "",
			payer_type: "address",
			payer_identifier: transfer.from,
			payer_is_masked: false,
			raw: {
				transaction: transfer.transaction,
				origin: transfer.origin ? { ...transfer.origin } : null,
				match_keys: [...transfer.matchKeys],
				verification: {
					status: "pending",
					trust: transfer.trust,
					checked_at: realClock.now().toISOString(),
				},
				transfer_facts: transfer.facts,
			},
		});
		recorded.set(transfer, receipt.status);
		if (context.internalQueues) {
			await enqueueReceiptVerifyJob(context.internalQueues, {
				receipt_id: receipt.id,
				attempt: 0,
				flow: offer.route.flow,
				network: transfer.network,
			});
		}
	}
	return recorded;
};

const awaitDetected = async (
	context: PaymentContext,
	offer: Offer,
	payment: X402PaymentRecord,
	transaction: string,
): Promise<boolean> => {
	const calls = context.paymentRegistry.callsFor(offer.route.adapter);
	const startedAt = realClock.now().getTime();
	let prior: { source: number; blockId: string } | null = null;
	for (const offset of X402_LOOKUP_AT_MS) {
		await sleepUntil(startedAt + offset);
		const looked = await calls.lookup(
			{
				network: offer.route.network.id,
				transaction,
				flow: offer.route.flow,
				purpose: "settle",
				prior,
				events: [],
				now: realClock.now(),
			},
			AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
		);
		if (!looked.ok) continue;
		const result = looked.value;
		if (result.status !== "pending" && result.status !== "final") continue;
		const recorded = await recordTransfers(context, offer, result);
		for (const transfer of result.transfers) {
			if (transfer.origin !== null && prior === null) {
				prior = {
					source: transfer.origin.source,
					blockId: transfer.origin.blockId,
				};
			}
			const status = recorded.get(transfer);
			if (
				status !== undefined &&
				status !== "IGNORED" &&
				status !== "DROPPED" &&
				status !== "NEEDS_REVIEW" &&
				isBound(transfer, payment, offer, transaction)
			) {
				return true;
			}
		}
	}
	return false;
};

const detectedSafely = async (
	context: PaymentContext,
	offer: Offer,
	payment: X402PaymentRecord,
	transaction: string,
): Promise<boolean> => {
	try {
		return await awaitDetected(context, offer, payment, transaction);
	} catch (error) {
		context.logger.warn("x402 transfer lookup failed after /settle", {
			domain: "payment",
			action: "x402.detect_failed",
			outcome: "failed",
			details: {
				x402_payment_id: payment.id,
				transaction,
				error: error instanceof Error ? error.name : "unknown",
			},
		});
		return false;
	}
};

export const voidX402Payment = async (
	context: PaymentContext & { requestId?: string },
	payment: X402PaymentRecord,
	claimedUntil: Date | null,
	patch: X402PaymentPatch,
) => {
	const { internalAdapter } = context;
	const { result, event } = await atomicStateChange(
		context.adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: async () => {
				await internalAdapter.lockPaymentIntent(payment.payment_intent_id);
				const attempts = await internalAdapter.lockPaymentAttemptsForIntent(
					payment.payment_intent_id,
				);
				const locked = await internalAdapter.lockX402PaymentByIntent(
					payment.payment_intent_id,
				);
				if (
					locked?.id !== payment.id ||
					locked.claimed_until?.getTime() !== claimedUntil?.getTime()
				) {
					return { voided: null, canceled: null };
				}
				const voided = await internalAdapter.moveX402Payment(
					payment.id,
					{ type: "VOID" },
					{ ...patch, claimed_until: null },
				);
				if (voided === null) return { voided: null, canceled: null };
				await internalAdapter.updatePaymentAttemptStatusIfCurrent(
					payment.attempt_id,
					["STARTED", "PENDING"],
					{ status: "FAILED" },
				);
				const otherAttemptLive = attempts.some(
					(attempt) =>
						attempt.id !== payment.attempt_id && isLivePaymentAttempt(attempt),
				);
				const canceled = otherAttemptLive
					? null
					: await internalAdapter.updatePaymentIntentStatusIfCurrent(
							payment.payment_intent_id,
							INTENT_CANCEL_SOURCES,
							{
								status: PaymentIntentStatus.CANCELED,
								canceled_at: realClock.now(),
							},
						);
				return { voided, canceled };
			},
			event: ({ canceled }) =>
				canceled === null
					? null
					: {
							type: EventsEnum.PAYMENT_INTENT_CANCELED,
							data: { payment_intent: canceled },
							object_type: "payment_intent",
							object_id: stripPrefix(canceled.id),
							api_version: context.version,
							request_id: context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.PAYMENT_INTENT_CANCELED,
								canceled.id,
							),
						},
		},
	);
	if (event !== null) {
		await runPostCommitEffects(
			{ context },
			{ event, scope: "payment_intent.cancel" },
		);
	}
	return result.voided;
};

const deadlineFor = (
	payment: X402PaymentRecord,
	claimedUntil: Date,
	validBefore: bigint,
) => {
	const claimEnds = claimedUntil.getTime();
	if (payment.send_status !== "not_sent") return claimEnds;
	return Math.min(
		claimEnds,
		Number(validBefore) * 1000 - X402_SETTLE_MARGIN_MS,
	);
};

const runHandler = async (
	options: X402ProtectOptions,
	request: Request,
	paid: Omit<X402PaidRequest, "signal">,
	deadline: number,
): Promise<Response | null> => {
	const remaining = deadline - realClock.now().getTime();
	if (remaining <= 0) return null;
	const signal = AbortSignal.timeout(remaining);
	const { promise: overrun, resolve: stop } = Promise.withResolvers<null>();
	signal.addEventListener("abort", () => stop(null), { once: true });
	const answered = Promise.resolve(
		options.handler(request, { ...paid, signal }),
	).then(async (response) => {
		const body = await response.arrayBuffer();
		return new Response(body, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		});
	});
	const settledFirst = await Promise.race([answered, overrun]);
	if (settledFirst === null) answered.catch(() => undefined);
	return settledFirst;
};

const settleClaimed = async (input: {
	context: PaymentContext;
	options: X402ProtectOptions;
	request: Request;
	offer: Offer;
	presented: Presented;
	payment: X402PaymentRecord;
	identifier: string | null;
	resourceUrl: string;
}): Promise<Response> => {
	const { context, offer, presented, request, resourceUrl } = input;
	const { internalAdapter } = context;
	const retry = input.payment.send_status !== "not_sent";
	if (retry) {
		const transaction = input.payment.facilitator_transaction;
		if (transaction === null) throw unconfirmed("no_transaction");
		if (!(await detectedSafely(context, offer, input.payment, transaction))) {
			throw unconfirmed("not_detected");
		}
	}
	const now = realClock.now();
	const claimed = await internalAdapter.claimX402Payment(input.payment.id, {
		now,
		until: new Date(now.getTime() + X402_CLAIM_MS),
	});
	if (claimed === null || claimed.claimed_until === null) {
		throw unconfirmed("claimed");
	}
	let claim = { claimed_until: claimed.claimed_until };
	const release = () =>
		internalAdapter.moveX402Payment(
			claimed.id,
			{ type: "RELEASE" },
			{ claimed_until: null },
			claim,
		);
	if ((claimed.send_status !== "not_sent") !== retry) {
		await release();
		throw unconfirmed("claimed");
	}
	let response: Response | null;
	try {
		response = await runHandler(
			input.options,
			request,
			{
				payment: {
					id: claimed.id,
					payer: claimed.payer,
					amount: offer.amount,
					currency: offer.currency,
				},
			},
			deadlineFor(
				claimed,
				claimed.claimed_until,
				BigInt(presented.payload.authorization.validBefore),
			),
		);
	} catch (error) {
		await release();
		throw error;
	}
	if (response === null) {
		await release();
		throw unconfirmed("handler_deadline");
	}
	if (response.status >= 400) {
		await release();
		return response;
	}
	const renewed = await internalAdapter.moveX402Payment(
		claimed.id,
		{ type: "REQUEST_SETTLE" },
		{
			claimed_until: new Date(realClock.now().getTime() + X402_CLAIM_MS),
			send_status: retry ? claimed.send_status : "sent",
		},
		claim,
	);
	if (renewed === null || renewed.claimed_until === null) {
		throw unconfirmed("claim_lapsed");
	}
	claim = { claimed_until: renewed.claimed_until };
	let transaction = claimed.facilitator_transaction;
	let sendStatus = claimed.send_status;
	if (!retry) {
		const facilitator = context.x402Facilitator;
		const settled =
			facilitator === null
				? null
				: await facilitator.settle(
						facilitatorRequest(presented, offer, input.identifier, resourceUrl),
					);
		if (settled?.ok) {
			sendStatus = "answered";
			if (settled.value.transaction !== "") {
				transaction = settled.value.transaction;
			}
			if (
				!settled.value.success &&
				settled.value.errorReason !== "settlement_pending"
			) {
				await voidX402Payment(context, claimed, claim.claimed_until, {
					send_status: "answered",
					facilitator_transaction: transaction,
				});
				const error = new ApiError(
					"The x402 facilitator rejected this payment.",
					"X402_PAYMENT_REJECTED",
					402,
					{ reason: settled.value.errorReason },
				);
				error.headers = {
					[PAYMENT_REQUIRED]: paymentRequired(
						[offer],
						resourceUrl,
						error.message,
					),
					"Cache-Control": "no-store",
				};
				throw error;
			}
		} else {
			sendStatus = "outcome_unknown";
		}
	}
	const detected =
		retry ||
		(transaction !== null &&
			(await detectedSafely(context, offer, claimed, transaction)));
	if (!detected) {
		await internalAdapter.moveX402Payment(
			claimed.id,
			{ type: "UNCONFIRM" },
			{
				claimed_until: null,
				send_status: sendStatus,
				facilitator_transaction: transaction,
			},
			claim,
		);
		throw unconfirmed(transaction === null ? "no_transaction" : "not_detected");
	}
	const delivered = await internalAdapter.moveX402Payment(
		claimed.id,
		{ type: "DELIVER" },
		{
			claimed_until: null,
			send_status: sendStatus,
			facilitator_transaction: transaction,
			delivered_at: realClock.now(),
		},
		claim,
	);
	if (delivered === null) throw unconfirmed("claim_lapsed");
	const headers = new Headers(response.headers);
	headers.set(
		PAYMENT_RESPONSE,
		base64Json(
			JSON.stringify({
				success: true,
				transaction,
				network: offer.requirements.network,
				payer: claimed.payer,
			}),
		),
	);
	headers.set("Cache-Control", "no-store");
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
};

class SavedConcurrently extends Error {
	constructor(readonly payment: X402PaymentRecord) {
		super("x402 payment saved by a concurrent presentation");
	}
}

const saveVerified = async (input: {
	context: PaymentContext;
	offer: Offer;
	identity: X402ProtectIdentity;
	payer: string;
	nonce: string;
	signature: string;
	method: string;
	resourceUrl: string;
	identifier: string | null;
}): Promise<X402PaymentRecord> => {
	const { context, offer, identity } = input;
	const { internalAdapter } = context;
	try {
		const saved = await runWithTransaction(
			context.adapter,
			async () => {
				const intent = await internalAdapter.createPaymentIntent({
					amount: offer.amount,
					currency: offer.currency,
					customer_id: identity.customer_id,
					provider: offer.route.provider,
				});
				const confirmed = await internalAdapter.confirmPaymentIntent(
					intent.id,
					undefined,
					{
						prepared: {
							provider: offer.route.provider,
							network: offer.route.network.id,
							flow: offer.route.flow,
							asset_id: offer.route.asset.id,
							asset_symbol: offer.route.asset.symbol,
							asset_decimals: offer.route.asset.decimals,
							asset_unit: offer.route.asset.unit,
							asset_amount: offer.requirements.amount,
							account: offer.requirements.payTo,
							payer_type: "address",
							payer_identifier: input.payer,
							next_action: null,
							exact_amount: true,
						},
					},
				);
				const attemptId = confirmed?.latest_attempt?.id;
				if (attemptId === undefined) {
					throw new ApiError(
						`Payment intent ${intent.id} could not open an attempt`,
						"PAYMENT_INTENT_ALREADY_PROCESSING",
						409,
					);
				}
				const result = await internalAdapter.saveX402Payment({
					verification: { isValid: true },
					provider: offer.route.provider,
					payment_intent_id: intent.id,
					attempt_id: attemptId,
					network: offer.route.network.id,
					asset_id: offer.route.asset.id,
					payer: input.payer,
					nonce: input.nonce,
					resource_url: input.resourceUrl,
					method: input.method,
					payment_identifier: input.identifier,
					request_fingerprint: fingerprint(
						offer,
						input.method,
						input.resourceUrl,
						input.payer,
						input.nonce,
						input.signature,
					),
					customer_id: identity.customer_id,
					agent_identity_id: identity.agent_identity_id,
					authorization_policy_id: identity.authorization_policy_id,
				});
				if (result.kind === "existing") {
					throw new SavedConcurrently(result.payment);
				}
				return result.payment;
			},
			{ requireTransaction: true },
		);
		const attempt = await internalAdapter.findPaymentAttempt(saved.attempt_id);
		if (context.internalQueues && attempt?.watch_until) {
			await scheduleAttemptExpireJob(
				context.internalQueues,
				{ attempt_id: attempt.id, network: attempt.network },
				attempt.watch_until,
			);
		}
		return saved;
	} catch (error) {
		if (error instanceof SavedConcurrently) return error.payment;
		throw error;
	}
};

const assertAgentMayPay = async (
	context: PaymentContext,
	identity: X402ProtectIdentity,
	offer: Offer,
) => {
	await assertActiveAgentIdentity(context, identity.agent_identity_id);
	const policy = await context.internalAdapter.findAgentAuthorizationPolicyById(
		stripPrefix(identity.authorization_policy_id),
	);
	if (!policy) {
		throw new ApiError(
			`Agent authorization policy ${identity.authorization_policy_id} not found`,
			"AGENT_AUTHORIZATION_POLICY_NOT_FOUND",
			404,
		);
	}
	if (
		stripPrefix(policy.agent_identity_id) !==
		stripPrefix(identity.agent_identity_id)
	) {
		throw new ApiError(
			`Agent authorization policy ${identity.authorization_policy_id} does not belong to agent identity ${identity.agent_identity_id}`,
			"AGENT_AUTHORIZATION_POLICY_MISMATCH",
			400,
		);
	}
	const limits =
		await context.internalAdapter.findAgentAuthorizationPolicyLimits(
			stripPrefix(policy.id),
		);
	evaluateAgentAuthorizationPolicy(
		{
			totalAmount: offer.amount,
			currency: offer.currency,
			provider: offer.route.provider,
		},
		{ ...policy, limits },
	);
};

const resourceOf = (options: X402ProtectOptions, request: Request) => {
	if (options.resource !== undefined) return options.resource(request);
	const url = new URL(request.url);
	return `${url.origin}${url.pathname}`;
};

const serve = async (
	context: PaymentContext,
	options: X402ProtectOptions,
	request: Request,
): Promise<Response> => {
	const resourceUrl = resourceOf(options, request);
	const offers = await resolveOffers(context, options.price);
	const header = request.headers.get(PAYMENT_SIGNATURE);
	if (header === null || header === "") {
		const error = new ApiError(
			"This resource needs an x402 payment. Pay as the PAYMENT-REQUIRED header describes.",
			"X402_PAYMENT_REQUIRED",
			402,
		);
		error.headers = {
			[PAYMENT_REQUIRED]: paymentRequired(offers, resourceUrl, error.message),
			"Cache-Control": "no-store",
		};
		throw error;
	}
	const presented = decodePresented(header);
	const offer = offers.find(
		({ requirements }) =>
			requirements.network === presented.accepted.network &&
			sameAddress(requirements.asset, presented.accepted.asset),
	);
	if (offer === undefined) throw invalid("X402_NETWORK_MISMATCH");
	const inspected: X402InspectResult = offer.authorization.inspect(
		presented,
		offer.requirements,
		realClock.now(),
	);
	const { authorization } = presented.payload;
	const known =
		/^0x[0-9a-fA-F]{40}$/.test(authorization.from) &&
		/^0x[0-9a-fA-F]{64}$/.test(authorization.nonce)
			? await context.internalAdapter.findX402PaymentByAuthorization({
					network: offer.route.network.id,
					asset_id: offer.route.asset.id,
					payer: authorization.from,
					nonce: authorization.nonce,
				})
			: null;
	const method = request.method.toUpperCase();
	if (known !== null) {
		await consumeRateLimit(
			context,
			`x402:route:${resourceUrlHash(resourceUrl)}:${getRateLimitClientId(request, context.options) ?? "unknown"}`,
			X402_ROUTE_REQUESTS_PER_MINUTE,
		);
		const identity = await options.identify(request);
		if (
			known.resource_url_hash !== resourceUrlHash(resourceUrl) ||
			known.method !== method ||
			!matchesIdentity(known, identity)
		) {
			throw alreadyUsed("other_request");
		}
		const presentedFingerprint = fingerprint(
			offer,
			method,
			resourceUrl,
			authorization.from,
			authorization.nonce,
			presented.payload.signature,
		);
		if (!sameFingerprint(known.request_fingerprint, presentedFingerprint)) {
			throw invalid("signature");
		}
		if (Object.hasOwn(CLOSED_STATES, known.status)) {
			throw alreadyUsed(known.status === "DELIVERED" ? "delivered" : "closed");
		}
		if (
			inspected.kind === "refused" &&
			!Object.hasOwn(WINDOW_REFUSALS, inspected.code)
		) {
			throw alreadyUsed("different_terms");
		}
		if (known.send_status === "not_sent") {
			await assertAgentMayPay(context, identity, offer);
		} else {
			await assertActiveAgentIdentity(context, identity.agent_identity_id);
		}
		return settleClaimed({
			context,
			options,
			request,
			offer,
			presented,
			payment: known,
			identifier: known.payment_identifier,
			resourceUrl,
		});
	}
	if (inspected.kind === "refused") throw invalid(inspected.code);
	const nowMs = realClock.now().getTime();
	const validBeforeMs = inspected.validBefore.getTime();
	if (
		validBeforeMs <= nowMs + X402_MIN_VALIDITY_MS ||
		validBeforeMs > nowMs + X402_MAX_VALIDITY_MS
	) {
		throw invalid("window");
	}
	const identifier = paymentIdentifier(presented);
	const identity = await options.identify(request);
	await assertAgentMayPay(context, identity, offer);
	await consumeRateLimit(
		context,
		`x402:route:${resourceUrlHash(resourceUrl)}:${getRateLimitClientId(request, context.options) ?? "unknown"}`,
		X402_ROUTE_REQUESTS_PER_MINUTE,
	);
	const facilitator = context.x402Facilitator;
	if (facilitator === null) {
		await assertX402Available(
			{ facilitator, health: context.internalAdapter },
			offer.requirements.network,
		);
		throw unconfirmed("facilitator");
	}
	const verified = await facilitator.verify(
		facilitatorRequest(presented, offer, identifier, resourceUrl),
	);
	if (!verified.ok) {
		throw new ApiError(
			`x402 payments on ${offer.requirements.network} are unavailable because the facilitator did not answer. Try again later.`,
			"PAYMENT_NETWORK_UNAVAILABLE",
			503,
			{
				network: offer.requirements.network,
				code: "X402_FACILITATOR_UNAVAILABLE",
			},
		);
	}
	if (!verified.value.isValid) {
		const error = new ApiError(
			"The x402 facilitator rejected this payment.",
			"X402_PAYMENT_REJECTED",
			402,
			{ reason: verified.value.invalidReason },
		);
		error.headers = {
			[PAYMENT_REQUIRED]: paymentRequired(offers, resourceUrl, error.message),
			"Cache-Control": "no-store",
		};
		throw error;
	}
	await consumeRateLimit(
		context,
		`x402:payer:${offer.route.network.id}:${inspected.payer}`,
		X402_PAYER_PAYMENTS_PER_MINUTE,
	);
	const payment = await saveVerified({
		context,
		offer,
		identity,
		payer: inspected.payer,
		nonce: inspected.nonce,
		signature: presented.payload.signature,
		method,
		resourceUrl,
		identifier,
	});
	const expectedFingerprint = fingerprint(
		offer,
		method,
		resourceUrl,
		inspected.payer,
		inspected.nonce,
		presented.payload.signature,
	);
	if (
		payment.payer.toLowerCase() !== inspected.payer.toLowerCase() ||
		payment.nonce.toLowerCase() !== inspected.nonce.toLowerCase() ||
		payment.resource_url_hash !== resourceUrlHash(resourceUrl) ||
		payment.method !== method ||
		!matchesIdentity(payment, identity) ||
		!sameFingerprint(payment.request_fingerprint, expectedFingerprint)
	) {
		throw new ApiError(
			"This x402 payment identifier was already used on this resource with a different request.",
			"X402_PAYMENT_IDENTIFIER_REUSE",
			409,
			{ param: "payment_identifier" },
		);
	}
	if (Object.hasOwn(CLOSED_STATES, payment.status)) {
		throw alreadyUsed(payment.status === "DELIVERED" ? "delivered" : "closed");
	}
	return settleClaimed({
		context,
		options,
		request,
		offer,
		presented,
		payment,
		identifier,
		resourceUrl,
	});
};

/** Answers a paid HTTP route: 402 with x402 v2 requirements, then the handler once per settled payment. */
export const createX402Protect =
	(loadContext: () => Promise<PaymentContext>, options: X402ProtectOptions) =>
	async (request: Request): Promise<Response> => {
		let paymentRegistry: PaymentContext["paymentRegistry"] | undefined;
		try {
			const context = await loadContext();
			paymentRegistry = context.paymentRegistry;
			return await withProviderScope(paymentRegistry, () =>
				serve(context, options, request),
			);
		} catch (error) {
			const { status, body, headers } = errorResponse(
				error,
				requestIdFor(request),
				{ paymentRegistry },
			);
			return Response.json(body, { status, headers });
		}
	};
