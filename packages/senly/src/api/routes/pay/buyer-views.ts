import { createHash } from "node:crypto";

import {
	ApiError,
	IdempotencyOwnershipLostError,
	rateLimitGuidance,
} from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import { getEnvVar } from "@senly/std-env";
import * as z from "zod";

import {
	computeRateLimitRetryAfter,
	formatRateLimitMessage,
} from "@/core/api/middlewares/rate-limit";
import { now, realClock } from "@/core/context/clock";
import { attemptNextAction } from "@/core/db/adapters/internal/responses/billing";
import { stripPrefix } from "@/core/db/utils";
import {
	claimIdempotencyRecord,
	completeIdempotencyRecord,
	idempotencyRequestHashes,
	readIdempotencyKey,
	settleIdempotencyFailure,
} from "@/core/idempotency";
import {
	isLivePaymentAttempt,
	readAttemptRound,
} from "@/core/payments/attempts/attempt-rounds";
import {
	isValidReservationOffset,
	remainingStepAmount,
} from "@/core/payments/attempts/offset-allocator";
import type { WirePaymentMethod } from "@/core/payments/attempts/resolve-confirm";
import { findNetworkOutage } from "@/core/payments/observe/network-availability";
import type {
	PaymentMethodRouter,
	PaymentScope,
} from "@/core/payments/payment-method-router";
import { enqueueAttemptCheckJob } from "@/core/queue/queues/jobs";
import { RateLimitStore } from "@/core/redis/store";
import type {
	BuyerAttemptView,
	BuyerPaymentOption,
	BuyerStablecoinNetworkOption,
} from "@/core/schemas";
import type {
	PaymentAttemptRecord,
	PaymentAttemptStatusChange,
	PaymentContext,
} from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";

export const BUYER_ATTEMPT_POLL_LIMIT = {
	maxRequests: 60,
	windowSeconds: 60,
} as const;

export const BUYER_REPORT_TRANSACTION_LIMIT = {
	maxRequests: 10,
	windowSeconds: 60,
} as const;

const receiptMetadataSchema = z
	.looseObject({
		provider_receipt_number: z.string().min(1).optional().catch(undefined),
	})
	.catch({});

const chainReceiptSchema = z
	.looseObject({
		transaction: z.string().min(1).optional().catch(undefined),
	})
	.catch({});

const rateLimitStore = new RateLimitStore();

export type BuyerRouteContext = {
	context: PaymentContext & {
		requestId?: string;
		internalQueues?: InternalQueues;
	};
	request?: Request;
	setHeader?: (name: string, value: string) => void;
};

export const enforceAttemptRateLimit = async (
	ctx: BuyerRouteContext,
	bucket: string,
	subjectKey: string,
	config: { maxRequests: number; windowSeconds: number },
): Promise<void> => {
	if (ctx.context.options.rateLimit?.enabled === false) return;
	const consumed = await rateLimitStore.consume(
		`${bucket}:${subjectKey}`,
		config.maxRequests,
		config.windowSeconds,
		ctx.context.logger,
	);
	const resetSeconds = Math.ceil(consumed.reset / 1000);
	const headers = {
		"X-RateLimit-Limit": config.maxRequests.toString(),
		"X-RateLimit-Remaining": consumed.remaining.toString(),
		"X-RateLimit-Reset": resetSeconds.toString(),
	};
	if (!consumed.admitted) {
		const nowMs = realClock.now().getTime();
		const retryAfter = computeRateLimitRetryAfter(consumed.reset, nowMs);
		const error = new ApiError(
			formatRateLimitMessage(config.maxRequests, config.windowSeconds),
			"RATE_LIMIT_EXCEEDED",
			429,
			{
				limit: config.maxRequests,
				remaining: 0,
				reset: resetSeconds,
				retry_after: retryAfter,
				category: bucket,
			},
			ctx.context.requestId,
			nowMs,
		);
		error.headers = { ...headers, "Retry-After": retryAfter.toString() };
		error.guidance = rateLimitGuidance(retryAfter);
		throw error;
	}
	for (const [name, value] of Object.entries(headers)) {
		ctx.setHeader?.(name, value);
	}
};

const resolveWalletConnectProjectId = (
	explicit?: string | null,
): string | null => {
	const candidate =
		explicit?.trim() ||
		getEnvVar("SENLY_WALLETCONNECT_PROJECT_ID")?.trim() ||
		"";
	return candidate.length > 0 ? candidate : null;
};

export const buildBuyerPaymentOptions = (
	router: PaymentMethodRouter,
	scope: PaymentScope,
	config?: { walletConnectProjectId?: string | null | undefined },
): BuyerPaymentOption[] => {
	const raw = router.options(scope);
	const walletConnectProjectId = resolveWalletConnectProjectId(
		config?.walletConnectProjectId,
	);
	const result: BuyerPaymentOption[] = [];
	const mobileByCurrency = new Map<
		string,
		Map<string, { id: string; name: string }>
	>();
	const stablecoinByCurrency = new Map<
		string,
		Map<
			string,
			Omit<BuyerStablecoinNetworkOption, "assets"> & {
				assets: { symbol: string; asset_id: string; decimals: number }[];
			}
		>
	>();
	const order: { type: "mobile_money" | "stablecoin"; currency: string }[] = [];
	const seenGroup = new Set<string>();

	for (const option of raw) {
		const groupKey = `${option.type}:${option.currency}`;
		if (!seenGroup.has(groupKey)) {
			seenGroup.add(groupKey);
			order.push({ type: option.type, currency: option.currency });
		}
		if (option.type === "mobile_money") {
			let networks = mobileByCurrency.get(option.currency);
			if (!networks) {
				networks = new Map();
				mobileByCurrency.set(option.currency, networks);
			}
			if (!networks.has(option.network)) {
				networks.set(option.network, { id: option.network, name: option.name });
			}
		} else {
			let networks = stablecoinByCurrency.get(option.currency);
			if (!networks) {
				networks = new Map();
				stablecoinByCurrency.set(option.currency, networks);
			}
			let entry = networks.get(option.network);
			if (!entry) {
				const owner = router.byNetwork(option.network, {
					testClock: scope.testClock,
				});
				const chainId =
					owner?.network.chainId !== undefined && owner.network.chainId !== null
						? String(owner.network.chainId)
						: (owner?.network.slug ?? option.network);
				entry = {
					id: option.network,
					family: owner?.network.family ?? "",
					chain_id: chainId,
					name: option.name,
					fee_asset: owner?.network.feeAsset ?? "",
					explorer_name: owner?.network.explorerName ?? "",
					explorer_tx_url: owner?.network.explorerTxTemplate ?? "",
					expected_wait_seconds: owner?.network.expectedWaitSeconds.max ?? 30,
					payment_uri_verified: owner?.network.paymentUriVerified ?? false,
					assets: [],
					wallet_connect_project_id: owner?.network.browserTransports?.includes(
						"walletconnect",
					)
						? walletConnectProjectId
						: null,
				};
				networks.set(option.network, entry);
			}
			if (!entry.assets.some((asset) => asset.asset_id === option.asset)) {
				entry.assets.push({
					symbol: option.symbol,
					asset_id: option.asset,
					decimals: option.decimals,
				});
			}
		}
	}

	for (const group of order) {
		if (group.type === "mobile_money") {
			const networks = [
				...(mobileByCurrency.get(group.currency)?.values() ?? []),
			];
			if (networks.length > 0) {
				result.push({
					type: "mobile_money",
					currency: group.currency,
					networks,
				});
			}
		} else {
			const networks = [
				...(stablecoinByCurrency.get(group.currency)?.values() ?? []),
			];
			if (networks.length > 0) {
				result.push({
					type: "stablecoin",
					currency: group.currency,
					networks,
				});
			}
		}
	}

	return result;
};

const mobileMoneyStage = (
	attempt: PaymentAttemptRecord,
	currentTime: Date,
): "awaiting_approval" | "succeeded" | "failed" | "expired" => {
	if (attempt.status === "SUCCEEDED" || attempt.status === "SUCCEEDED_LATE") {
		return "succeeded";
	}
	if (attempt.status === "FAILED") return "failed";
	if (attempt.status === "SUPERSEDED") return "expired";
	if (
		attempt.expires_at !== null &&
		currentTime.getTime() >= attempt.expires_at.getTime()
	) {
		return "expired";
	}
	return "awaiting_approval";
};

const stablecoinStage = (
	attempt: PaymentAttemptRecord,
	receiptStatus: string | null,
	currentTime: Date,
	networkDelayed: boolean,
):
	| "awaiting_transfer"
	| "partially_paid"
	| "detected"
	| "confirming"
	| "succeeded"
	| "failed"
	| "expired"
	| "under_review" => {
	if (attempt.status === "SUCCEEDED" || attempt.status === "SUCCEEDED_LATE") {
		return "succeeded";
	}
	if (attempt.status === "FAILED") return "failed";
	if (attempt.status === "SUPERSEDED") return "expired";
	if (receiptStatus === "UNDER_REVIEW") return "under_review";
	if (
		attempt.asset_amount_received > 0n &&
		attempt.asset_amount_received < attempt.asset_amount
	) {
		return "partially_paid";
	}
	if (receiptStatus === "CONFIRMING") return "confirming";
	if (receiptStatus === "DETECTED") return "detected";
	if (
		!networkDelayed &&
		attempt.expires_at !== null &&
		currentTime.getTime() >= attempt.expires_at.getTime()
	) {
		return "expired";
	}
	return "awaiting_transfer";
};

export const buildBuyerAttemptView = async (
	context: Pick<PaymentContext, "internalAdapter" | "paymentRegistry">,
	attempt: PaymentAttemptRecord,
	options: { testClock: boolean; currentTime?: Date },
): Promise<BuyerAttemptView> => {
	const currentTime = options.currentTime ?? now();
	const owner = context.paymentRegistry
		.router()
		.byNetwork(attempt.network, { testClock: options.testClock });
	const methodType =
		owner?.network.methodType ??
		(attempt.flow === "PAYER_TRANSFER" ? "stablecoin" : "mobile_money");

	const receipt = attempt.receipt_id
		? await context.internalAdapter.findPaymentReceiptById(attempt.receipt_id)
		: null;

	if (attempt.flow === "HOSTED" || attempt.flow === "POPUP") {
		const stage = mobileMoneyStage(attempt, currentTime);
		return {
			type: "hosted",
			id: attempt.id,
			stage: stage === "awaiting_approval" ? "pending" : stage,
			reference:
				stage === "succeeded"
					? (receipt?.provider_transaction_id ?? null)
					: null,
		};
	}
	if (methodType === "mobile_money") {
		const stage = mobileMoneyStage(attempt, currentTime);
		const rawReceipt = receiptMetadataSchema.parse(
			attempt.raw,
		).provider_receipt_number;
		return {
			type: "mobile_money",
			id: attempt.id,
			stage,
			network: attempt.network,
			reference:
				stage === "succeeded"
					? (receipt?.provider_transaction_id ?? rawReceipt ?? null)
					: null,
			expires_at:
				stage === "awaiting_approval" && attempt.expires_at !== null
					? attempt.expires_at.toISOString()
					: null,
			server_time: currentTime.toISOString(),
		};
	}

	const outage = await findNetworkOutage(
		context,
		attempt.provider,
		attempt.network,
		{ testClock: options.testClock },
	);
	const networkDelayed =
		outage !== null &&
		(attempt.expires_at === null ||
			outage.outage_started_at === null ||
			attempt.expires_at.getTime() > outage.outage_started_at.getTime());
	const stage = stablecoinStage(
		attempt,
		receipt?.status ?? null,
		currentTime,
		networkDelayed,
	);
	const nextAction = attemptNextAction(attempt);
	const transfer = nextAction?.type === "send_transfer" ? nextAction : null;
	const outstanding = attempt.asset_amount - attempt.asset_amount_received;
	const remaining =
		stage === "succeeded" || outstanding <= 0n ? 0n : outstanding;
	let reservedRemainder: string | null = null;
	if (stage === "partially_paid" && transfer) {
		const asset = owner?.network.assets.find(
			(entry) => entry.id === attempt.asset_id,
		);
		if (asset && /^\d+$/.test(transfer.amount)) {
			const offset =
				BigInt(transfer.amount) - remainingStepAmount(attempt, asset.step);
			if (isValidReservationOffset(offset, asset.step))
				reservedRemainder = transfer.amount;
		}
	}
	const reserving = stage === "partially_paid" && reservedRemainder === null;
	return {
		type: "stablecoin",
		id: attempt.id,
		stage: reserving ? "confirming" : stage,
		network: attempt.network,
		asset: attempt.asset_symbol,
		amount: attempt.asset_amount.toString(),
		remaining: reservedRemainder ?? remaining.toString(),
		decimals: attempt.asset_decimals,
		address: transfer?.recipient ?? attempt.account,
		payment_uri: reserving ? null : (transfer?.payment_uri ?? null),
		expires_at: (attempt.expires_at ?? currentTime).toISOString(),
		server_time: currentTime.toISOString(),
		tx_id:
			(receipt && chainReceiptSchema.parse(receipt.raw).transaction) ??
			attempt.provider_reference ??
			null,
		network_delayed: networkDelayed,
	};
};

export const latestBuyerAttemptForIntent = async (
	context: Pick<PaymentContext, "internalAdapter" | "paymentRegistry">,
	paymentIntentId: string | null,
	options: { testClock: boolean; currentTime?: Date },
): Promise<{
	record: PaymentAttemptRecord | null;
	view: BuyerAttemptView | null;
}> => {
	if (!paymentIntentId) return { record: null, view: null };
	const round = await readAttemptRound(
		context.internalAdapter,
		paymentIntentId,
	);
	const record = round.latest ?? round.attempts.at(-1) ?? null;
	if (!record) return { record: null, view: null };
	return {
		record,
		view: await buildBuyerAttemptView(context, record, options),
	};
};

const stableAttemptPayload = (view: BuyerAttemptView | null) => {
	if (view === null || view.type === "hosted") return view;
	if (view.type === "mobile_money") {
		const { server_time: _serverTime, ...mobile } = view;
		return mobile;
	}
	const { server_time: _serverTime, ...stable } = view;
	return stable;
};

export const attemptViewEtag = (view: BuyerAttemptView | null): string => {
	const digest = createHash("sha256")
		.update(JSON.stringify(stableAttemptPayload(view)))
		.digest("hex")
		.slice(0, 24);
	return `W/"${digest}"`;
};

const normalizeTag = (tag: string): string => tag.trim().replace(/^W\//i, "");

export const matchesIfNoneMatch = (
	request: Request | undefined,
	etag: string,
): boolean => {
	const header = request?.headers.get("if-none-match");
	if (!header) return false;
	const target = normalizeTag(etag);
	return header
		.split(",")
		.some(
			(candidate) =>
				candidate.trim() === "*" || normalizeTag(candidate) === target,
		);
};

export const buyerAttemptResponse = (
	request: Request | undefined,
	view: BuyerAttemptView | null,
): Response => {
	const etag = attemptViewEtag(view);
	if (matchesIfNoneMatch(request, etag)) {
		return new Response(null, {
			status: 304,
			headers: {
				ETag: etag,
				"Cache-Control": "no-store",
			},
		});
	}
	return Response.json(
		{
			object: "payment_attempt_view" as const,
			payment_attempt: view,
		},
		{
			status: 200,
			headers: {
				ETag: etag,
				"Cache-Control": "no-store",
			},
		},
	);
};

export const hashBuyerToken = (token: string): string =>
	createHash("sha256").update(token).digest("hex").slice(0, 32);

const isReportablePaymentAttempt = (attempt: PaymentAttemptRecord): boolean =>
	isLivePaymentAttempt(attempt) && attempt.flow === "PAYER_TRANSFER";

export const reportBuyerTransaction = async (
	ctx: BuyerRouteContext,
	input: {
		bucketKey: string;
		paymentIntentId: string | null;
		attemptId?: string | undefined;
		txId: string;
		payerAddress?: string | undefined;
	},
): Promise<{ object: "transaction_report"; status: "accepted" }> => {
	await enforceAttemptRateLimit(
		ctx,
		"buyer_report_tx",
		input.bucketKey,
		BUYER_REPORT_TRANSACTION_LIMIT,
	);
	const txId = input.txId.trim();
	if (!input.paymentIntentId || txId.length === 0) {
		return { object: "transaction_report", status: "accepted" };
	}

	const round = await readAttemptRound(
		ctx.context.internalAdapter,
		input.paymentIntentId,
	);
	const matched = input.attemptId
		? round.attempts.find(
				(attempt) =>
					stripPrefix(attempt.id) === stripPrefix(input.attemptId!) &&
					isReportablePaymentAttempt(attempt),
			)
		: round.latest && isReportablePaymentAttempt(round.latest)
			? round.latest
			: round.attempts.findLast(isReportablePaymentAttempt);

	if (matched) {
		const change: PaymentAttemptStatusChange = {
			status: matched.status,
			hint_reference: txId,
			hint_checked_at: null,
		};
		if (input.payerAddress !== undefined) {
			change.claimed_payer =
				ctx.context.paymentRegistry
					.router()
					.byNetwork(matched.network)
					?.adapter.collect?.normalizePayer(
						matched.network,
						input.payerAddress,
					) ?? input.payerAddress;
		}
		await ctx.context.internalAdapter.updatePaymentAttemptStatusIfCurrent(
			matched.id,
			[matched.status],
			change,
		);
		if (ctx.context.internalQueues) {
			await enqueueAttemptCheckJob(ctx.context.internalQueues, {
				attempt_id: matched.id,
				network: matched.network,
			});
		}
	}

	return { object: "transaction_report", status: "accepted" };
};

export type BuyerPaySelection =
	| {
			type: "mobile_money";
			network: string;
			channel?: string;
			phone: string;
	  }
	| {
			type: "stablecoin";
			network: string;
			asset: string;
			channel?: string;
	  }
	| {
			id: string;
	  };

export type BuyerPayRequestBody = {
	payment_method?: unknown;
	phone_number?: string;
	amount?: number;
	selection?: BuyerPaySelection | { type: "hosted"; id: string };
	customer?: {
		email?: string;
		firstName?: string;
		lastName?: string;
		address?: string;
	};
};

export type BuyerPhonePayload = {
	phone_number?: string;
};

export const extractBuyerPayPhone = (
	body: BuyerPayRequestBody | undefined,
): BuyerPhonePayload => {
	const candidate =
		body?.payment_method !== undefined ? body.payment_method : body?.selection;
	if (candidate !== undefined) {
		const parsed = buyerSelectionSchema.safeParse(candidate);
		if (
			parsed.success &&
			"type" in parsed.data &&
			parsed.data.type === "mobile_money"
		) {
			return { phone_number: parsed.data.phone };
		}
	}
	return { phone_number: body?.phone_number };
};

export const buyerStablecoinSelection = z.object({
	type: z.literal("stablecoin"),
	network: z.string().trim().min(1),
	asset: z.string().trim().optional().default(""),
});

const buyerSelectionSchema = z.union([
	z.object({ id: z.string().trim().min(1) }),
	z.object({
		type: z.literal("mobile_money"),
		network: z.string().trim().min(1),
		phone: z.string(),
	}),
	buyerStablecoinSelection,
]);

export const parseExplicitBuyerPaymentMethod = (
	body: BuyerPayRequestBody | undefined,
): WirePaymentMethod | null => {
	const candidate =
		body?.payment_method !== undefined ? body.payment_method : body?.selection;
	if (candidate === undefined) return null;
	const parsed = buyerSelectionSchema.safeParse(candidate);
	if (!parsed.success) {
		throw new ApiError(
			SENLY_BASE_ERROR_CODES.PAYMENT_METHOD_INACTIVE.message,
			"PAYMENT_METHOD_INACTIVE",
			400,
		);
	}
	return parsed.data;
};

type OptionalIdempotencyContext = {
	context: PaymentContext & { requestId?: string };
	getHeader: (name: string) => string | null | undefined;
	request?: Request;
};

export const runWithOptionalBuyerIdempotency = async <TResponse>(
	ctx: OptionalIdempotencyContext,
	params: { scope: string; request: unknown; rejectNewClaim?: () => void },
	execute: () => Promise<{ body: TResponse; status: number }>,
): Promise<{ body: TResponse; status: number }> => {
	const key = readIdempotencyKey(ctx);
	if (!key || !ctx.context.internalAdapter?.createIdempotencyRecord) {
		params.rejectNewClaim?.();
		return execute();
	}
	if (params.rejectNewClaim) {
		const existing = await ctx.context.internalAdapter.findIdempotencyRecord?.(
			params.scope,
			key,
		);
		if (!existing) {
			params.rejectNewClaim();
		}
	}
	const claim = await claimIdempotencyRecord(ctx.context, {
		scope: params.scope,
		key,
		...idempotencyRequestHashes(params.request),
	});
	if (claim.kind === "replay") {
		return {
			// SAFETY: each buyer pay route completes its idempotency record with the TResponse body it returned.
			body: claim.response as TResponse,
			status: claim.responseStatus ?? 202,
		};
	}
	try {
		const outcome = await execute();
		await completeIdempotencyRecord(ctx.context, {
			recordId: claim.recordId,
			lockToken: claim.lockToken,
			responseBody: outcome.body,
			responseStatus: outcome.status,
		});
		return outcome;
	} catch (error) {
		let settled: unknown;
		try {
			settled = await settleIdempotencyFailure(ctx.context, {
				recordId: claim.recordId,
				lockToken: claim.lockToken,
				error,
				requestId: ctx.context.requestId,
			});
		} catch (settlementError) {
			if (settlementError instanceof IdempotencyOwnershipLostError) {
				throw error;
			}
			throw settlementError;
		}
		throw settled;
	}
};
