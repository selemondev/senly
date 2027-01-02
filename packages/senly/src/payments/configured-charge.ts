import {
	ApiError,
	customerPaymentMessage,
	paymentErrorFor,
} from "@senly/errors";
import type {
	Payments,
	PreparedCharge,
	ResolvedProviderError,
} from "@senly/provider";
import {
	CheckoutSessionStatus,
	Currency,
	EventsEnum,
	PaymentIntentStatus,
} from "@senly/shared";
import * as z from "zod";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { settleCheckoutForPaidIntent } from "@/core/checkout/settle-paid-checkout";
import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import { checkProviderState } from "@/core/providers/configured";
import { lastErrorSchema } from "@/core/schemas/versions/2026-11-26/api/payment-intent.schema";
import { openSecret, sealSecret } from "@/core/security/secret-box";
import type {
	PaymentAttemptRecord,
	PaymentContext,
} from "@/core/types/context";

import { isLivePaymentAttempt } from "./attempts/attempt-rounds";
import {
	failAttemptAndIntent,
	rawPayloadSchema,
} from "./attempts/fail-attempt";
import {
	type ChargeCheck,
	chargeDelivery,
	chargeEnvelope,
	closedChargeSchedule,
	isConfiguredCharge,
} from "./attempts/intent-provider-state";
import { movePaymentAttempt } from "./attempts/status";
import {
	resolveChargeSessionId,
	settleConfiguredPayment,
} from "./configured-settlement";
import { operationEvidence } from "./inbound/configured";
import {
	emitPaymentProgress,
	maskPhoneNumber,
	PaymentProgress,
	type PaymentProgressDetails,
	type PaymentProgressType,
} from "./progress-events";
import { configuredFailure, paymentErrorSource } from "./provider-errors";

export { isConfiguredCharge };
export const checkoutPaymentAction = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("redirect"),
		url: z.url({ protocol: /^https$/ }),
	}),
	z.object({
		type: z.literal("popup"),
		provider: z.string(),
		access_code: z.string(),
	}),
	z.object({ type: z.literal("approve_on_phone"), expires_at: z.int() }),
	z.object({ type: z.literal("processing") }),
]);

export const checkoutPaymentResponse = z.discriminatedUnion("status", [
	z.object({
		status: z.literal("needs_input"),
		field: z.enum(["email", "phone", "address"]),
	}),
	z.object({
		status: z.literal("pending"),
		next_action: checkoutPaymentAction,
	}),
	z.object({
		status: z.literal("failed"),
		error: z.object({ code: z.string(), message: z.string() }),
	}),
	z.object({ status: z.literal("succeeded") }),
]);

export type CheckoutPayment = z.infer<typeof checkoutPaymentResponse>;

const chargeDetails = z.object({
	label: z.string().min(1),
	intentId: z.string(),

	charge: z.object({
		binding: z.object({
			registration: z.string(),
			providerId: z.string(),
			mode: z.enum(["live", "test"]),
			merchant: z.string(),
			testClock: z.nullable(z.string()),
			account: z.string(),
			version: z.literal(1),
			operation: z.literal("collect"),
			channel: z.array(z.string()).nonempty(),
			selection: z.string(),
			flow: z.enum(["HOSTED", "POPUP", "PUSH_PROMPT"]),
			fingerprint: z.string(),
		}),
		payer: z.object({
			email: z.string().optional(),
			phone: z.string().optional(),
			address: z.string().optional(),
		}),
		reference: z.string(),
		idempotencyKey: z.string(),
		money: z.object({ currency: z.enum(Currency), amount: z.int().positive() }),
	}),
	evidence: z.string().optional(),
	action: checkoutPaymentAction.optional(),
});

const chargeOrigin = z.union([
	z.object({ sessionId: z.string(), requestHash: z.string() }),
	z.object({
		sessionId: z.null(),
		invoiceId: z.string().min(1),
		requestHash: z.string(),
		network: z.string().min(1),
	}),
	z.object({
		sessionId: z.null(),
		network: z.string().min(1),
		invoiceId: z.never().optional(),
	}),
]);
const chargeState = chargeDetails.and(chargeOrigin);

export function sealCharge(
	ctx: PaymentContext,
	state: z.infer<typeof chargeOrigin> & {
		intentId: string;
		charge: PreparedCharge;
		label: string;
		evidence?: string;
		action?: z.infer<typeof checkoutPaymentAction>;
	},
) {
	return {
		configured_charge: sealSecret(
			JSON.stringify(chargeState.parse(state)),
			ctx.secret,
			"field-encryption",
		),
	};
}

export function readCharge(ctx: PaymentContext, attempt: PaymentAttemptRecord) {
	const raw = chargeEnvelope.parse(attempt.raw);
	const state = chargeState.parse(
		JSON.parse(openSecret(raw.configured_charge, ctx.secret)),
	);
	const { charge } = state;
	if (
		state.intentId !== attempt.payment_intent_id ||
		(state.sessionId === null &&
			(state.network !== attempt.network ||
				(state.invoiceId
					? attempt.flow !== "HOSTED" && attempt.flow !== "POPUP"
					: attempt.flow !== "PUSH_PROMPT" ||
						charge.idempotencyKey !== attempt.id))) ||
		charge.reference !== attempt.reference ||
		charge.binding.registration !== attempt.provider ||
		charge.binding.account !== attempt.account ||
		charge.binding.flow !== attempt.flow ||
		charge.money.currency !== attempt.currency ||
		charge.money.amount !== attempt.amount ||
		!ctx.paymentRegistry.configured?.sources.some(
			(s) =>
				s.registration === attempt.provider &&
				s.providerId === charge.binding.providerId &&
				s.mode === charge.binding.mode &&
				s.account === attempt.account &&
				s.merchant === charge.binding.merchant &&
				s.testClock === charge.binding.testClock,
		)
	)
		throw new ApiError(
			"The payment no longer matches the connected account.",
			"PAYMENT_METHOD_INACTIVE",
			409,
		);
	return state;
}

export function chargeView(
	ctx: PaymentContext,
	attempt: PaymentAttemptRecord,
): CheckoutPayment {
	if (attempt.status === "SUCCEEDED" || attempt.status === "SUCCEEDED_LATE")
		return { status: "succeeded" };
	if (!isLivePaymentAttempt(attempt)) {
		const { data } = lastErrorSchema.safeParse(attempt.last_error);
		if (!data)
			return {
				status: "failed",
				error: { code: "PAYMENT_FAILED", message: "This payment ended." },
			};
		const provider = ctx.paymentRegistry.definitions[attempt.provider];
		const declared =
			data.provider_code && provider && !provider.paymentErrors
				? provider.errorFor("collect", data.provider_code)
				: undefined;
		return {
			status: "failed",
			error: {
				code: data.code,
				message:
					declared?.code === data.code && declared.customerMessage
						? declared.customerMessage
						: customerPaymentMessage(
								data.code,
								paymentErrorSource(ctx.paymentRegistry, attempt),
							),
			},
		};
	}
	const { action } = readCharge(ctx, attempt);
	return { status: "pending", next_action: action ?? { type: "processing" } };
}

export function chargeFailure(
	ctx: PaymentContext,
	attempt: PaymentAttemptRecord,
	reason?: ResolvedProviderError,
) {
	return configuredFailure(ctx.paymentRegistry, attempt, "collect", reason);
}

async function failCharge(
	ctx: PaymentContext,
	attempt: PaymentAttemptRecord,
	sessionId: string | null,
	reason?: ResolvedProviderError,
	check?: ChargeCheck,
) {
	const error = chargeFailure(ctx, attempt, reason);
	if (sessionId === null) {
		const result = await failAttemptAndIntent(
			{
				context: ctx,
				adapter: ctx.adapter,
				internalAdapter: ctx.internalAdapter,
				apiVersion: ctx.options.version,
			},
			attempt,
			error,
			"attempt-failed:" + attempt.id,
			{ check },
		);
		if (!result.attempt)
			throw new ApiError(
				"The payment attempt is unavailable.",
				"INVALID_STATUS_TRANSITION",
				409,
			);
		return result.attempt;
	}
	const store = ctx.internalAdapter;
	const { result } = await atomicStateChange(ctx.adapter, store, {
		execute: async () => {
			await store.lockPaymentIntent(attempt.payment_intent_id);
			const locked = await store.lockPaymentAttemptsForIntent(
				attempt.payment_intent_id,
			);
			const current = locked.find((row) => row.id === attempt.id);
			if (!current) throw new Error("Payment attempt missing during failure.");
			if (!isLivePaymentAttempt(current))
				return { intent: null, failed: current };
			const failed = await movePaymentAttempt(
				ctx,
				current,
				{ type: "FAIL" },
				{
					last_error: error,
					...closedChargeSchedule(current, realClock.now(), check),
					checked_at: realClock.now(),
				},
			);
			const intent = await store.updatePaymentIntentStatusIfCurrent(
				attempt.payment_intent_id,
				[PaymentIntentStatus.PROCESSING],
				{ status: PaymentIntentStatus.FAILED },
			);
			if (!intent) throw new Error("Payment intent changed during failure.");
			return { intent, failed };
		},
		event: ({ intent }) =>
			intent
				? {
						type: EventsEnum.PAYMENT_INTENT_FAILED,
						data: { payment_intent: intent, error },
						object_type: "payment_intent",
						object_id: intent.id,
						api_version: ctx.version,
						request_id: "payment-failed:" + attempt.id,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_FAILED,
							intent.id,
						),
					}
				: null,
		requireTransaction: true,
	});
	return result.failed;
}

function promptProgress(
	ctx: PaymentContext,
	attempt: PaymentAttemptRecord,
	charge: PreparedCharge,
	type: PaymentProgressType,
	details?: PaymentProgressDetails,
) {
	if (attempt.flow !== "PUSH_PROMPT") return;
	try {
		emitPaymentProgress(
			ctx,
			type,
			{
				id: attempt.payment_intent_id,
				...charge.money,
				last_error:
					type === PaymentProgress.PROMPT_UNCONFIRMED
						? paymentErrorFor(
								"provider_outcome_unknown",
								realClock.now(),
								paymentErrorSource(ctx.paymentRegistry, attempt),
							)
						: attempt.status === "FAILED"
							? lastErrorSchema.safeParse(attempt.last_error).data
							: undefined,
			},
			details,
		);
	} catch {}
}

type SendReply = Awaited<ReturnType<Payments["collect"]>>;

async function recordClosedSend(
	ctx: PaymentContext,
	attempt: PaymentAttemptRecord,
	reply: SendReply,
) {
	const store = ctx.internalAdapter;
	return runWithTransaction(
		ctx.adapter,
		async () => {
			const rows = await store.lockPaymentAttemptsForIntent(
				attempt.payment_intent_id,
			);
			const current = rows.find((row) => row.id === attempt.id);
			if (!current || isLivePaymentAttempt(current))
				throw new ApiError(
					"The payment attempt changed during dispatch.",
					"INVALID_STATUS_TRANSITION",
					409,
				);
			if (
				current.receipt_id ||
				current.provider_reference ||
				current.payer_removed_at ||
				(current.status !== "SUPERSEDED" && current.status !== "FAILED") ||
				chargeEnvelope.safeParse(current.raw).data?.configured_charge !==
					chargeEnvelope.parse(attempt.raw).configured_charge
			)
				return current;
			const state = readCharge(ctx, current);
			const updated = await store.updatePaymentAttemptStatusIfCurrent(
				current.id,
				[current.status],
				{
					status: current.status,
					next_check_at:
						reply.type === "started" || chargeDelivery(current)
							? realClock.now()
							: null,
					...(reply.type === "started" && {
						provider_reference: reply.providerReference,
						raw: {
							...rawPayloadSchema.parse(current.raw),
							...sealCharge(ctx, { ...state, evidence: reply.evidence }),
						},
					}),
					...(reply.type === "started" || reply.type === "outcome_unknown"
						? {
								reconciliation_required_at:
									current.reconciliation_required_at ?? realClock.now(),
							}
						: { sent_at: null }),
				},
			);
			if (!updated)
				throw new Error(
					"Could not retain the result of a closed payment attempt.",
				);
			return updated;
		},
		{ requireTransaction: true },
	);
}

export async function prepareChargeDispatch(
	ctx: PaymentContext,
	attempt: PaymentAttemptRecord,
	signal?: AbortSignal,
) {
	const state = readCharge(ctx, attempt);
	await checkProviderState(ctx);
	const payments = ctx.paymentRegistry.configured!.payments;
	return () => sendCharge(ctx, attempt, state, payments, signal);
}

async function sendCharge(
	ctx: PaymentContext,
	attempt: PaymentAttemptRecord,
	state: ReturnType<typeof readCharge>,
	payments: Payments,
	signal?: AbortSignal,
) {
	const timeout = AbortSignal.timeout(30000);
	const { charge } = state;
	if (attempt.flow === "PUSH_PROMPT") {
		const phone = charge.payer.phone;
		promptProgress(
			ctx,
			attempt,
			charge,
			PaymentProgress.PROMPT_REQUESTED,
			phone ? { phone: maskPhoneNumber(phone) } : {},
		);
	}
	const sent = await payments
		.collect(
			state.charge,
			signal ? AbortSignal.any([signal, timeout]) : timeout,
		)
		.catch(() => ({ type: "outcome_unknown" as const }));
	const saved = await saveSendReply(ctx, attempt, state, sent);
	return { attempt: saved, outcome: sent.type };
}

async function saveSendReply(
	ctx: PaymentContext,
	attempt: PaymentAttemptRecord,
	state: ReturnType<typeof readCharge>,
	sent: SendReply,
) {
	const { charge } = state;
	try {
		switch (sent.type) {
			case "refused":
			case "not_sent": {
				const reason = sent.type === "refused" ? sent.error : undefined;
				const failed = await failCharge(ctx, attempt, state.sessionId, reason);
				if (failed.status === "SUPERSEDED")
					return recordClosedSend(ctx, attempt, sent);
				if (failed.status === "FAILED")
					promptProgress(ctx, failed, charge, PaymentProgress.PROMPT_REJECTED);
				return failed;
			}
			case "outcome_unknown": {
				const unknown = await movePaymentAttempt(
					ctx,
					attempt,
					{ type: "SEND_UNKNOWN" },
					{
						next_check_at: realClock.now(),
						reconciliation_required_at: realClock.now(),
					},
				);
				promptProgress(
					ctx,
					unknown,
					charge,
					PaymentProgress.PROMPT_UNCONFIRMED,
				);
				return unknown;
			}
			case "started": {
				const next = sent.nextAction;
				const action =
					next.type === "popup"
						? {
								type: next.type,
								provider: state.charge.binding.providerId,
								access_code: next.accessCode,
							}
						: next.type === "approve_on_phone"
							? {
									type: next.type,
									expires_at: Math.floor(next.expiresAt.getTime() / 1000),
								}
							: next;
				const accepted = await movePaymentAttempt(
					ctx,
					attempt,
					{ type: "ISSUE" },
					{
						raw: {
							...rawPayloadSchema.parse(attempt.raw),
							...sealCharge(ctx, { ...state, evidence: sent.evidence, action }),
						},
						provider_reference: sent.providerReference,
						...(next.type === "approve_on_phone" && {
							expires_at: next.expiresAt,
						}),
						next_check_at: realClock.now(),
					},
				);
				promptProgress(ctx, accepted, charge, PaymentProgress.PROMPT_ACCEPTED);
				return accepted;
			}
		}
	} catch (error) {
		if (
			!(error instanceof ApiError) ||
			error.errorCode !== "INVALID_STATUS_TRANSITION"
		)
			throw error;
		return recordClosedSend(ctx, attempt, sent);
	}
}

async function finishPaidAttempt(
	ctx: PaymentContext,
	attempt: PaymentAttemptRecord,
) {
	const store = ctx.internalAdapter;
	if (!attempt.receipt_id) return;
	const intent = await store.findPaymentIntentById(attempt.payment_intent_id);
	if (
		!intent ||
		intent.status !== PaymentIntentStatus.SUCCEEDED ||
		intent.latest_attempt?.id !== attempt.id ||
		intent.amount_received !== intent.amount ||
		intent.amount !== attempt.amount ||
		intent.currency !== attempt.currency
	)
		return;

	const state = readCharge(ctx, attempt);
	const { charge, sessionId: original } = state;
	if (
		state.sessionId === null &&
		state.invoiceId &&
		state.invoiceId !== intent.invoice_id
	)
		return;
	if (original !== null && intent.metadata?.checkout_session_id !== original)
		return;
	const sessionId = await resolveChargeSessionId(store, intent.id, original);
	if (sessionId) {
		if (state.sessionId === null && state.invoiceId) return;
		const session = await store.findCheckoutSessionById(sessionId);
		if (
			!session?.payment_intent_id ||
			stripPrefix(session.payment_intent_id) !== stripPrefix(intent.id) ||
			session.customer_id !== intent.customer_id ||
			session.currency !== intent.currency ||
			(session.status !== CheckoutSessionStatus.OPEN &&
				session.status !== CheckoutSessionStatus.COMPLETE)
		)
			return;
	}
	const receipt = await store.findPaymentReceiptById(attempt.receipt_id);
	if (
		!receipt?.payment_intent_id ||
		stripPrefix(receipt.payment_intent_id) !== stripPrefix(intent.id) ||
		receipt.status !== "SETTLED" ||
		receipt.provider !== attempt.provider ||
		receipt.network !== attempt.network ||
		receipt.account !== attempt.account ||
		receipt.payment_reference !== attempt.reference ||
		receipt.amount !== intent.amount ||
		receipt.currency !== intent.currency
	)
		return;

	await checkProviderState(ctx);
	const events = await operationEvidence(
		ctx,
		charge,
		attempt.provider_reference,
	);
	if (sessionId)
		await settleCheckoutForPaidIntent(ctx, store, ctx.adapter, intent, {
			apiVersion: ctx.version,
			requestId: "checkout-repair:" + attempt.id,
			provider: attempt.provider,
			providerAccountId: attempt.account,
			refundMode: "none",
		});
	await events.processed(intent.id);
}

export async function checkCharge(
	ctx: PaymentContext,
	initial: PaymentAttemptRecord,
	signal?: AbortSignal,
): Promise<void> {
	signal?.throwIfAborted();
	if (initial.status === "SUCCEEDED") return finishPaidAttempt(ctx, initial);
	if (initial.status === "SUCCEEDED_LATE" || initial.payer_removed_at) return;
	if (initial.receipt_id && initial.reconciliation_required_at) return;
	const live = isLivePaymentAttempt(initial);
	const checked = realClock.now();
	const age = checked.getTime() - initial.created_at.getTime();
	const late =
		!live &&
		initial.next_check_at &&
		initial.reconciliation_required_at &&
		(initial.provider_reference || chargeDelivery(initial));
	const attempt =
		live || late
			? await ctx.internalAdapter.updatePaymentAttemptStatusIfCurrent(
					initial.id,
					[initial.status],
					{
						status: initial.status,
						checked_at: checked,
						next_check_at: new Date(
							checked.getTime() + Math.max(15000, Math.min(3600000, age)),
						),
						...(age >= 3600000 &&
							!initial.reconciliation_required_at && {
								reconciliation_required_at: checked,
							}),
					},
				)
			: initial;
	if (!attempt) {
		const current = await ctx.internalAdapter.findPaymentAttempt(initial.id);
		if (
			current &&
			current.status !== initial.status &&
			isConfiguredCharge(current)
		)
			return checkCharge(ctx, current, signal);
		return;
	}
	const checkedDelivery = chargeDelivery(attempt);
	const retryAt = attempt.next_check_at;
	await checkProviderState(ctx);
	const state = readCharge(ctx, attempt);
	const { charge, evidence, sessionId } = state;
	const timeout = AbortSignal.timeout(30000);
	const events = await operationEvidence(
		ctx,
		charge,
		attempt.provider_reference,
	);
	const reportRetry = (
		outcome: "pending" | "unavailable",
		next: Date | null,
	) => {
		promptProgress(ctx, attempt, charge, PaymentProgress.VERIFIED, { outcome });
		if (next)
			promptProgress(ctx, attempt, charge, PaymentProgress.RETRY_SCHEDULED, {
				next_attempt_at: next.toISOString(),
			});
	};
	const proof = await ctx.paymentRegistry
		.configured!.payments.query(
			{
				...charge,
				providerReference: attempt.provider_reference,
				evidence: [...(evidence ? [evidence] : []), ...events.evidence],
			},
			signal ? AbortSignal.any([signal, timeout]) : timeout,
		)
		.catch((error) => {
			if (live) reportRetry("unavailable", retryAt);
			throw error;
		});
	await checkProviderState(ctx);
	const check: ChargeCheck = {
		delivery: checkedDelivery,
		...(proof.status === "failed" && {
			providerReference: proof.providerReference,
		}),
	};
	if (
		late &&
		proof.status !== "succeeded" &&
		proof.status !== "pending" &&
		!(proof.status === "not_found" && !attempt.provider_reference)
	) {
		await runWithTransaction(
			ctx.adapter,
			async () => {
				const locked = await ctx.internalAdapter.lockPaymentAttemptsForIntent(
					attempt.payment_intent_id,
				);
				const current = locked.find((row) => row.id === attempt.id);
				if (
					!current ||
					current.status !== attempt.status ||
					current.receipt_id ||
					current.payer_removed_at
				)
					return;
				await ctx.internalAdapter.updatePaymentAttemptStatusIfCurrent(
					current.id,
					[current.status],
					{
						status: current.status,
						...closedChargeSchedule(current, realClock.now(), check),
					},
				);
			},
			{ requireTransaction: true },
		);
	}
	if (proof.status === "succeeded") {
		await settleConfiguredPayment(
			ctx,
			events.processed,
			attempt,
			proof,
			charge.binding,
			state,
		);
		if (
			live &&
			attempt.flow === "PUSH_PROMPT" &&
			(await ctx.internalAdapter.findPaymentAttempt(attempt.id))?.status ===
				"SUCCEEDED"
		)
			promptProgress(ctx, attempt, charge, PaymentProgress.VERIFIED, {
				outcome: "succeeded",
			});
		return;
	}
	if (proof.status === "failed") {
		if (live) {
			const failed = await failCharge(
				ctx,
				attempt,
				sessionId,
				proof.error,
				check,
			);
			if (failed.status === "FAILED")
				promptProgress(ctx, failed, charge, PaymentProgress.VERIFIED, {
					outcome: "failed",
				});
		}
	} else {
		if (!live) return;
		const review =
			proof.status === "review" ||
			proof.status === "confirmed_without_receipt" ||
			age >= 3600000;
		const pending =
			await ctx.internalAdapter.updatePaymentAttemptStatusIfCurrent(
				attempt.id,
				[attempt.status],
				{
					status: attempt.status,
					...(review &&
						!attempt.reconciliation_required_at && {
							reconciliation_required_at: checked,
						}),
				},
			);
		if (pending) reportRetry("pending", pending.next_check_at);
		return;
	}
	await events.processed(attempt.payment_intent_id);
}
