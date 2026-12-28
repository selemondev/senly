import { ApiError } from "@senly/errors";
import { DEFAULT_CURRENCY } from "@senly/shared";
import * as z from "zod";

import { now } from "@/core/context/clock";
import { createSenlyEndpoint } from "@/core/init";
import {
	defineSenlyJob,
	defineSenlyPlugin,
	type SenlyPluginContext,
} from "@/core/plugins";
import {
	type JsonValue,
	jsonValueSchema,
	metadataSchema,
} from "@/core/utils/metadata";
import {
	getCallbackReceivedAt,
	getCallbackSourceIp,
} from "@/core/utils/request-ip";

import {
	allocatePaymentSplits,
	applyRefundSplits,
	type InitiateInstantPayoutJobPayload,
	type ReleasePendingJobPayload,
	releaseDuePendingSplits,
	releasePendingSplit,
	SPLIT_JOB_INITIATE_INSTANT_PAYOUT,
	SPLIT_JOB_RELEASE_PENDING,
	SPLIT_JOB_SWEEP_DUE_RELEASES,
	type SweepDueReleasesJobPayload,
} from "./allocation";
import { splitsErrors } from "./errors";
import { splitsEvents } from "./events";
import { computeSplitBalance } from "./math";
import {
	type DispatchSplitPayoutJobPayload,
	dispatchSplitPayoutJob,
	initiateSplitPayout,
	type ReconcilePayoutStatusJobPayload,
	reconcileSplitPayout,
	reconcileSplitPayoutStatusJob,
	resolveSplitPayout,
	type RetryAutomaticPayoutJobPayload,
	retrySplitPayout,
	runAutomaticPayoutRetryJob,
	SPLIT_JOB_DISPATCH_PAYOUT,
	SPLIT_JOB_RECONCILE_PAYOUT,
	SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT,
	SPLIT_JOB_SWEEP_STUCK_PAYOUTS,
	SWEEP_STUCK_PAYOUTS_INTERVAL_MS,
	type SweepStuckPayoutsJobPayload,
	settleSplitPayoutCallback,
	sweepStuckSplitPayouts,
} from "./payouts";
import { splitsTables } from "./schema";
import {
	archiveRule,
	createRecipient,
	createRule,
	findAllLedgerEntriesByRecipient,
	findAllSplitPayoutsByRecipient,
	findLedgerEntriesByRecipient,
	findRecipientById,
	findRuleById,
	findSplitPayoutById,
	listRecipients,
	listRules,
	listSplitPayouts,
	setRecipientStatus,
	toPublicSplitLedgerEntry,
	toPublicSplitPayout,
	updateRecipient,
} from "./store";
import {
	resolveSplitPayoutTransport,
	SPLIT_MOBILE_MONEY_RESULT_PATH,
	SPLIT_MOBILE_MONEY_TIMEOUT_PATH,
	type SplitPayoutTransport,
} from "./transport";
import {
	resolveSplitsOptions,
	SPLIT_ERROR_CODES,
	type SplitBalance,
	type SplitCalculationBase,
	type SplitCurrency,
	type SplitDestination,
	type SplitLedgerEntry,
	type SplitLedgerEntryKind,
	type SplitPayout,
	type SplitPayoutMode,
	type SplitPayoutReconcileResult,
	type SplitPayoutReviewReason,
	type SplitPayoutStatus,
	type SplitRecipient,
	type SplitRecipientStatus,
	type SplitRefundPolicy,
	type SplitRule,
	type SplitRuleScope,
	type SplitShareInput,
	type SplitsClient,
	type SplitsPluginOptions,
	type SplitWebhookEvents,
} from "./types";

export { splitsErrors } from "./errors";
export { splitsEvents } from "./events";
export {
	splitLedgerEntriesSchema,
	splitPayoutsSchema,
	splitRefundReceiptsSchema,
	splitOutboxSchema,
	splitRecipientsSchema,
	splitRulesSchema,
	splitsTables,
} from "./schema";
export {
	SPLIT_ERROR_CODES,
	type SplitBalance,
	type SplitCalculationBase,
	type SplitCurrency,
	type SplitDestination,
	type SplitLedgerEntry,
	type SplitLedgerEntryKind,
	type SplitPayout,
	type SplitPayoutMode,
	type SplitPayoutReconcileResult,
	type SplitPayoutReviewReason,
	type SplitPayoutStatus,
	type SplitRecipient,
	type SplitRecipientStatus,
	type SplitRefundPolicy,
	type SplitRule,
	type SplitRuleScope,
	type SplitShareInput,
	type SplitsClient,
	type SplitsPluginOptions,
	type SplitWebhookEvents,
};

const DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS = 1000;
const SWEEP_DUE_RELEASES_INTERVAL_MS = 5 * 60_000;
const CALLBACK_RATE_LIMIT_KEY = "plugin:splits:payout-callback";

const splitCurrencySchema = z.literal(DEFAULT_CURRENCY);
const splitPayoutModeSchema = z.enum(["instant", "manual"]);
const splitCalculationBaseSchema = z.enum(["pre_tax", "gross"]);
const splitRefundPolicySchema = z.enum(["carry_negative", "unpaid_only"]);
const splitRecipientStatusSchema = z.enum(["active", "paused"]);
const splitPayoutStatusSchema = z.enum([
	"pending",
	"processing",
	"succeeded",
	"failed",
]);
const splitRuleScopeTypeSchema = z.enum([
	"account",
	"product",
	"price",
	"checkout_session",
	"payment_intent",
]);

const splitDestinationSchema = z.object({
	type: z.literal("mobile_money"),
	phoneNumber: z.string().trim().min(1),
});

const splitMinimumPayoutMoneySchema = z.object({
	amount: z.number().int().min(DEFAULT_MINIMUM_PAYOUT_MINOR_UNITS),
	currency: splitCurrencySchema,
});

const splitPayoutFeeMoneySchema = z.object({
	amount: z.number().int().min(0),
	currency: splitCurrencySchema,
});

const splitRuleScopeSchema = z.discriminatedUnion("type", [
	z.object({ type: z.literal("account") }),
	z.object({
		type: z.literal("product"),
		productId: z.string().trim().min(1),
	}),
	z.object({
		type: z.literal("price"),
		priceId: z.string().trim().min(1),
	}),
	z.object({
		type: z.literal("checkout_session"),
		checkoutSessionId: z.string().trim().min(1),
	}),
	z.object({
		type: z.literal("payment_intent"),
		paymentIntentId: z.string().trim().min(1),
	}),
]);

const splitShareInputSchema = z.union([
	z.object({
		recipientId: z.string().trim().min(1),
		basisPoints: z.number().int().min(1),
	}),
	z.object({
		recipientId: z.string().trim().min(1),
		fixedAmount: z.number().int().positive(),
	}),
]);

const queryLimitSchema = z.coerce.number().int().min(1).max(100);
const queryBooleanSchema = z.preprocess((value) => {
	if (value === "true") return true;
	if (value === "false") return false;
	return value;
}, z.boolean());

const tryResolveMobileMoneyTransport = (
	ctx: SenlyPluginContext,
): SplitPayoutTransport | null => {
	try {
		return resolveSplitPayoutTransport("mobile_money", ctx);
	} catch {
		return null;
	}
};

const callbackBodySchema = jsonValueSchema.optional();

const readCallbackJsonBody = async (
	request: Request | undefined,
	kind: "result" | "timeout",
): Promise<JsonValue | undefined> => {
	if (!request) {
		return kind === "timeout" ? {} : undefined;
	}
	const rawText = await request.text();
	if (rawText.trim().length === 0) {
		if (kind === "timeout") {
			return {};
		}
		throw new ApiError(
			"Callback body must be valid JSON.",
			"INVALID_JSON",
			400,
		);
	}
	try {
		return callbackBodySchema.parse(JSON.parse(rawText));
	} catch {
		throw new ApiError(
			"Callback body must be valid JSON.",
			"INVALID_JSON",
			400,
		);
	}
};

export const splits = (options?: SplitsPluginOptions) => {
	const resolvedOptions = resolveSplitsOptions(options);

	const handlePayoutCallback = async (
		ctx: SenlyPluginContext,
		request: Request | undefined,
		kind: "result" | "timeout",
	): Promise<{ ok: true; handled: boolean }> => {
		const transport = resolveSplitPayoutTransport("mobile_money", ctx);
		const sourceIp = getCallbackSourceIp(request, ctx.options);
		if (!transport.isAllowedCallbackIp(sourceIp)) {
			throw sourceIp === null
				? new ApiError(
						"Callback source IP could not be verified.",
						"CALLBACK_SOURCE_IP_MISSING",
						403,
					)
				: new ApiError(
						`Forbidden callback source IP: ${sourceIp}`,
						"CALLBACK_SOURCE_IP_FORBIDDEN",
						403,
					);
		}

		const parsedBody = await readCallbackJsonBody(request, kind);
		const tokens = request ? new URL(request.url).searchParams.getAll("t") : [];
		const token = tokens.length === 1 ? tokens[0] : null;
		const receivedAt = getCallbackReceivedAt(request);
		const result = await settleSplitPayoutCallback(
			ctx,
			{ kind, body: parsedBody, token, receivedAt },
			resolvedOptions,
			{ transport },
		);
		return { ok: true, handled: result.handled };
	};

	return defineSenlyPlugin({
		id: "splits",
		version: "1.0.0",

		schema: {
			tables: splitsTables,
		},

		events: splitsEvents,

		callbackIntake: [
			{
				path: SPLIT_MOBILE_MONEY_RESULT_PATH.replace(/^\/+/, ""),
				verifyVia: "payout",
			},
			{
				path: SPLIT_MOBILE_MONEY_TIMEOUT_PATH.replace(/^\/+/, ""),
				verifyVia: "payout",
			},
		],

		endpoints: (ctx) => {
			const initialTransport = tryResolveMobileMoneyTransport(ctx);
			const resultCallbackPath =
				initialTransport?.resultCallbackPath ?? SPLIT_MOBILE_MONEY_RESULT_PATH;
			const timeoutCallbackPath =
				initialTransport?.timeoutCallbackPath ??
				SPLIT_MOBILE_MONEY_TIMEOUT_PATH;
			const callbackRateLimit = ctx.rateLimit({
				max: 120,
				window: 60,
				key: CALLBACK_RATE_LIMIT_KEY,
			});

			return {
				recipients: {
					create: createSenlyEndpoint(
						"/splits/recipients",
						{
							method: "POST",
							body: z.object({
								name: z.string().trim().min(1),
								externalId: z.string().trim().min(1).optional(),
								destination: splitDestinationSchema,
								mode: splitPayoutModeSchema.optional(),
								minimumPayout: z
									.array(splitMinimumPayoutMoneySchema)
									.max(1)
									.readonly()
									.optional(),
								payoutFee: z
									.array(splitPayoutFeeMoneySchema)
									.max(1)
									.readonly()
									.optional(),
								metadata: metadataSchema.optional(),
							}),
						},
						async ({ body }) =>
							createRecipient(ctx.adapter, {
								...body,
								mode: body.mode ?? resolvedOptions.defaultMode,
							}),
					),

					retrieve: createSenlyEndpoint(
						"/splits/recipients/retrieve",
						{
							method: "GET",
							query: z.object({
								recipientId: z.string().trim().min(1),
							}),
						},
						async ({ query }) => {
							const recipient = await findRecipientById(
								ctx.adapter,
								query.recipientId,
							);
							if (!recipient) {
								throw splitsErrors.recipientNotFound();
							}
							return recipient;
						},
					),

					list: createSenlyEndpoint(
						"/splits/recipients",
						{
							method: "GET",
							query: z.object({
								status: splitRecipientStatusSchema.optional(),
								externalId: z.string().optional(),
								limit: queryLimitSchema.optional(),
								cursor: z.string().optional(),
							}),
						},
						async ({ query }) => listRecipients(ctx.adapter, query),
					),

					update: createSenlyEndpoint(
						"/splits/recipients/update",
						{
							method: "PATCH",
							body: z.object({
								recipientId: z.string().trim().min(1),
								name: z.string().trim().min(1).optional(),
								destination: splitDestinationSchema.optional(),
								mode: splitPayoutModeSchema.optional(),
								minimumPayout: z
									.array(splitMinimumPayoutMoneySchema)
									.max(1)
									.readonly()
									.optional(),
								payoutFee: z
									.array(splitPayoutFeeMoneySchema)
									.max(1)
									.readonly()
									.optional(),
								metadata: metadataSchema.optional(),
							}),
						},
						async ({ body }) => updateRecipient(ctx.adapter, body),
					),

					pause: createSenlyEndpoint(
						"/splits/recipients/pause",
						{
							method: "POST",
							body: z.object({
								recipientId: z.string().trim().min(1),
							}),
						},
						async ({ body }) =>
							setRecipientStatus(ctx.adapter, body.recipientId, "paused"),
					),

					resume: createSenlyEndpoint(
						"/splits/recipients/resume",
						{
							method: "POST",
							body: z.object({
								recipientId: z.string().trim().min(1),
							}),
						},
						async ({ body }) =>
							setRecipientStatus(ctx.adapter, body.recipientId, "active"),
					),
				},

				rules: {
					create: createSenlyEndpoint(
						"/splits/rules",
						{
							method: "POST",
							body: z.object({
								scope: splitRuleScopeSchema,
								currency: splitCurrencySchema,
								shares: z.array(splitShareInputSchema).min(1).readonly(),
								base: splitCalculationBaseSchema.optional(),
								refundPolicy: splitRefundPolicySchema.optional(),
								releaseDelayHours: z.number().int().min(0).optional(),
							}),
						},
						async ({ body }) =>
							createRule(ctx.adapter, {
								scope: body.scope,
								currency: body.currency,
								shares: body.shares,
								base: body.base ?? resolvedOptions.defaultBase,
								refundPolicy:
									body.refundPolicy ?? resolvedOptions.defaultRefundPolicy,
								releaseDelayHours:
									body.releaseDelayHours ??
									resolvedOptions.defaultReleaseDelayHours,
							}),
					),

					retrieve: createSenlyEndpoint(
						"/splits/rules/retrieve",
						{
							method: "GET",
							query: z.object({
								ruleId: z.string().trim().min(1),
							}),
						},
						async ({ query }) => {
							const rule = await findRuleById(ctx.adapter, query.ruleId);
							if (!rule) {
								throw splitsErrors.ruleNotFound();
							}
							return rule;
						},
					),

					list: createSenlyEndpoint(
						"/splits/rules",
						{
							method: "GET",
							query: z.object({
								scopeType: splitRuleScopeTypeSchema.optional(),
								active: queryBooleanSchema.optional(),
								limit: queryLimitSchema.optional(),
								cursor: z.string().optional(),
							}),
						},
						async ({ query }) => listRules(ctx.adapter, query),
					),

					archive: createSenlyEndpoint(
						"/splits/rules/archive",
						{
							method: "POST",
							body: z.object({
								ruleId: z.string().trim().min(1),
							}),
						},
						async ({ body }) => archiveRule(ctx.adapter, body.ruleId),
					),
				},

				balances: {
					retrieve: createSenlyEndpoint(
						"/splits/balances/retrieve",
						{
							method: "GET",
							query: z.object({
								recipientId: z.string().trim().min(1),
								currency: splitCurrencySchema,
							}),
						},
						async ({ query }) => {
							const recipient = await findRecipientById(
								ctx.adapter,
								query.recipientId,
							);
							if (!recipient) {
								throw splitsErrors.recipientNotFound();
							}
							const entries = await findAllLedgerEntriesByRecipient(
								ctx.adapter,
								{
									recipientId: recipient.id,
									currency: query.currency,
								},
							);
							const payouts = await findAllSplitPayoutsByRecipient(
								ctx.adapter,
								{
									recipientId: recipient.id,
									currency: query.currency,
								},
							);
							return computeSplitBalance({
								recipientId: recipient.id,
								currency: query.currency,
								entries,
								payouts,
								now: now(),
							});
						},
					),

					entries: createSenlyEndpoint(
						"/splits/balances/entries",
						{
							method: "GET",
							query: z.object({
								recipientId: z.string().trim().min(1),
								currency: splitCurrencySchema.optional(),
								limit: queryLimitSchema.optional(),
								cursor: z.string().optional(),
							}),
						},
						async ({ query }) => {
							const recipient = await findRecipientById(
								ctx.adapter,
								query.recipientId,
							);
							if (!recipient) {
								throw splitsErrors.recipientNotFound();
							}
							const page = await findLedgerEntriesByRecipient(ctx.adapter, {
								recipientId: recipient.id,
								currency: query.currency,
								limit: query.limit,
								cursor: query.cursor,
							});
							return {
								data: page.data.map(toPublicSplitLedgerEntry),
								nextCursor: page.nextCursor,
							};
						},
					),

					releasePending: createSenlyEndpoint(
						"/splits/balances/release-pending",
						{
							method: "POST",
							body: z.object({
								recipientId: z.string().trim().min(1),
								paymentIntentId: z.string().trim().min(1),
							}),
						},
						async ({ body }) =>
							releasePendingSplit(
								ctx,
								{
									recipientId: body.recipientId,
									paymentIntentId: body.paymentIntentId,
									force: true,
								},
								resolvedOptions,
							),
					),
				},

				payouts: {
					create: createSenlyEndpoint(
						"/splits/payouts",
						{
							method: "POST",
							body: z.object({
								recipientId: z.string().trim().min(1),
								currency: splitCurrencySchema,
								amount: z.number().int().positive().optional(),
								idempotencyKey: z.string().trim().min(1).optional(),
							}),
						},
						async ({ body }) => {
							const payout = await initiateSplitPayout(
								ctx,
								{ ...body, automatic: false },
								resolvedOptions,
							);
							if (!payout) {
								throw splitsErrors.belowMinimumPayout();
							}
							return payout;
						},
					),

					retrieve: createSenlyEndpoint(
						"/splits/payouts/retrieve",
						{
							method: "GET",
							query: z.object({
								splitPayoutId: z.string().trim().min(1),
							}),
						},
						async ({ query }) => {
							const payout = await findSplitPayoutById(
								ctx.adapter,
								query.splitPayoutId,
							);
							if (!payout) {
								throw new ApiError(
									`Split payout '${query.splitPayoutId}' was not found.`,
									"SPLIT_PAYOUT_NOT_FOUND",
									404,
								);
							}
							return toPublicSplitPayout(payout);
						},
					),

					list: createSenlyEndpoint(
						"/splits/payouts",
						{
							method: "GET",
							query: z.object({
								recipientId: z.string().optional(),
								status: splitPayoutStatusSchema.optional(),
								limit: queryLimitSchema.optional(),
								cursor: z.string().optional(),
							}),
						},
						async ({ query }) => {
							const page = await listSplitPayouts(ctx.adapter, query);
							return {
								data: page.data.map(toPublicSplitPayout),
								nextCursor: page.nextCursor,
							};
						},
					),

					retry: createSenlyEndpoint(
						"/splits/payouts/retry",
						{
							method: "POST",
							body: z.object({
								splitPayoutId: z.string().trim().min(1),
							}),
						},
						async ({ body }) =>
							retrySplitPayout(
								ctx,
								{ splitPayoutId: body.splitPayoutId, automatic: false },
								resolvedOptions,
							),
					),

					reconcile: createSenlyEndpoint(
						"/splits/payouts/reconcile",
						{
							method: "POST",
							body: z.object({
								splitPayoutId: z.string().trim().min(1),
							}),
						},
						async ({ body }) =>
							reconcileSplitPayout(
								ctx,
								{ splitPayoutId: body.splitPayoutId },
								resolvedOptions,
							),
					),

					resolve: createSenlyEndpoint(
						"/splits/payouts/resolve",
						{
							method: "POST",
							body: z.object({
								splitPayoutId: z.string().trim().min(1),
								outcome: z.enum(["succeeded", "failed"]),
								providerTransactionId: z.string().trim().min(1).optional(),
								failureCode: z.string().trim().min(1).optional(),
								retryable: z.boolean().optional(),
							}),
						},
						async ({ body }) => resolveSplitPayout(ctx, body, resolvedOptions),
					),
				},

				callbacks: {
					payoutResult: createSenlyEndpoint(
						resultCallbackPath,
						{
							method: "POST",
							metadata: { scope: "http", public: true },
							disableBody: true,
							use: [callbackRateLimit],
						},
						async ({ request }) => handlePayoutCallback(ctx, request, "result"),
					),

					payoutTimeout: createSenlyEndpoint(
						timeoutCallbackPath,
						{
							method: "POST",
							metadata: { scope: "http", public: true },
							disableBody: true,
							use: [callbackRateLimit],
						},
						async ({ request }) =>
							handlePayoutCallback(ctx, request, "timeout"),
					),
				},
			};
		},

		jobs: (ctx) => ({
			[SPLIT_JOB_INITIATE_INSTANT_PAYOUT]:
				defineSenlyJob<InitiateInstantPayoutJobPayload>({
					handler: async (payload) => {
						await initiateSplitPayout(
							ctx,
							{
								recipientId: payload.recipientId,
								currency: payload.currency,
								automatic: true,
							},
							resolvedOptions,
						);
					},
					options: { attempts: 3 },
				}),

			[SPLIT_JOB_RELEASE_PENDING]: defineSenlyJob<ReleasePendingJobPayload>({
				handler: async (payload) => {
					await releasePendingSplit(
						ctx,
						{
							recipientId: payload.recipientId,
							paymentIntentId: payload.paymentIntentId,
							force: false,
						},
						resolvedOptions,
					);
				},
				options: { attempts: 3 },
			}),

			[SPLIT_JOB_SWEEP_DUE_RELEASES]:
				defineSenlyJob<SweepDueReleasesJobPayload>({
					handler: async (payload) => {
						await releaseDuePendingSplits(ctx, resolvedOptions);
						if (payload?.reschedule) {
							const nextSlot =
								Math.floor(now().getTime() / SWEEP_DUE_RELEASES_INTERVAL_MS) +
								1;
							await ctx.jobs.enqueue<SweepDueReleasesJobPayload>(
								SPLIT_JOB_SWEEP_DUE_RELEASES,
								{ reschedule: true },
								{
									delay: SWEEP_DUE_RELEASES_INTERVAL_MS,
									jobId: `split-sweep-due-releases-${nextSlot}`,
								},
							);
						}
					},
					options: { attempts: 3 },
				}),

			[SPLIT_JOB_DISPATCH_PAYOUT]:
				defineSenlyJob<DispatchSplitPayoutJobPayload>({
					handler: async (payload) => {
						await dispatchSplitPayoutJob(
							ctx,
							{
								splitPayoutId: payload.splitPayoutId,
								automatic: payload.automatic,
							},
							resolvedOptions,
						);
					},
					options: { attempts: 3 },
				}),

			[SPLIT_JOB_RECONCILE_PAYOUT]:
				defineSenlyJob<ReconcilePayoutStatusJobPayload>({
					handler: async (payload) => {
						await reconcileSplitPayoutStatusJob(
							ctx,
							{
								splitPayoutId: payload.splitPayoutId,
								attempt: payload.attempt,
								batchId: payload.batchId,
							},
							resolvedOptions,
						);
					},
					options: { attempts: 3 },
				}),

			[SPLIT_JOB_SWEEP_STUCK_PAYOUTS]:
				defineSenlyJob<SweepStuckPayoutsJobPayload>({
					handler: async (payload) => {
						await sweepStuckSplitPayouts(ctx, resolvedOptions);
						if (payload?.reschedule) {
							const nextSlot =
								Math.floor(now().getTime() / SWEEP_STUCK_PAYOUTS_INTERVAL_MS) +
								1;
							await ctx.jobs.enqueue<SweepStuckPayoutsJobPayload>(
								SPLIT_JOB_SWEEP_STUCK_PAYOUTS,
								{ reschedule: true },
								{
									delay: SWEEP_STUCK_PAYOUTS_INTERVAL_MS,
									jobId: `split-sweep-stuck-payouts-${nextSlot}`,
								},
							);
						}
					},
					options: { attempts: 3 },
				}),

			[SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT]:
				defineSenlyJob<RetryAutomaticPayoutJobPayload>({
					handler: async (payload) => {
						await runAutomaticPayoutRetryJob(ctx, payload, resolvedOptions);
					},
					options: { attempts: 3 },
				}),
		}),

		init: async (ctx) => {
			const nowMs = now().getTime();
			const nextReleaseSlot =
				Math.floor(nowMs / SWEEP_DUE_RELEASES_INTERVAL_MS) + 1;
			await ctx.jobs.enqueue<SweepDueReleasesJobPayload>(
				SPLIT_JOB_SWEEP_DUE_RELEASES,
				{ reschedule: true },
				{
					delay: SWEEP_DUE_RELEASES_INTERVAL_MS,
					jobId: `split-sweep-due-releases-${nextReleaseSlot}`,
				},
			);
			const nextStuckPayoutSlot =
				Math.floor(nowMs / SWEEP_STUCK_PAYOUTS_INTERVAL_MS) + 1;
			await ctx.jobs.enqueue<SweepStuckPayoutsJobPayload>(
				SPLIT_JOB_SWEEP_STUCK_PAYOUTS,
				{ reschedule: true },
				{
					delay: SWEEP_STUCK_PAYOUTS_INTERVAL_MS,
					jobId: `split-sweep-stuck-payouts-${nextStuckPayoutSlot}`,
				},
			);
		},

		hooks: {
			onPaymentSucceeded: async (event, ctx) => {
				await allocatePaymentSplits(
					ctx,
					event.paymentIntentId,
					resolvedOptions,
				);
			},
			onRefundSucceeded: async (event, ctx) => {
				await applyRefundSplits(ctx, event, resolvedOptions);
			},
		},
	});
};
