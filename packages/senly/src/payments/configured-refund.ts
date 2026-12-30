import { createHash } from "node:crypto";

import { ApiError } from "@senly/errors";
import { ProviderEventRecordStatus } from "@senly/machines";
import {
	Currency,
	money,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import * as z from "zod";

import { currentClock } from "@/core/context/clock";
import type { InternalAdapterOptions } from "@/core/db/adapters/internal/helpers/base";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { checkProviderState } from "@/core/providers/configured";
import type { RefundResponse } from "@/core/schemas";
import { openSecret, sealSecret } from "@/core/security/secret-box";
import type {
	InternalAdapter,
	PaymentContext,
	PaymentReceiptRecord,
	ProviderEventRecord,
	RefundChannel,
} from "@/core/types/context";
import type {
	DbPaymentReceipt,
	DbProviderEventRecord,
} from "@/core/types/db/schema/db";

import { ClockPrompt } from "./clock-prompt";
import { isConfiguredCharge, readCharge } from "./configured-charge";
import { verifiedAccount } from "./configured-settlement";
import { assertProviderFunding } from "./inbound/configured";

const unsupported = () =>
	new ApiError(
		"The original payment cannot be refunded through this provider account.",
		"PAYMENT_CAPABILITY_UNSUPPORTED",
		409,
	);
const receiptSchema = z.object({
	status: z.literal("succeeded"),
	reference: z.string(),
	providerReference: z.string(),
	transactionId: z.string(),
	account: z.string(),
	channel: z.string().optional(),
	refundable: z.boolean().optional(),
	occurredAt: z.coerce.date(),
	money: z.object({ amount: z.int().positive(), currency: z.enum(Currency) }),
});
const saved = z.object({
	intentId: z.string(),
	customerId: z.string(),
	network: z.string(),
	originalTransactionId: z.string(),
	evidence: z.string().optional(),
	claimed: z.literal(true).optional(),
	binding: z.object({
		registration: z.string(),
		providerId: z.string(),
		mode: z.enum(["test", "live"]),
		merchant: z.string(),
		testClock: z.null(),
		account: z.string(),
		version: z.literal(1),
		operation: z.literal("refund"),
		channel: z.tuple([]),
		selection: z.string(),
		flow: z.null(),
		fingerprint: z.string(),
	}),
});
const digest = (value: string) =>
	createHash("sha256").update(value).digest("hex");
type Intent = NonNullable<
	Awaited<ReturnType<InternalAdapter["findPaymentIntentById"]>>
>;
async function clockRefundSource(ctx: PaymentContext, intent: Intent) {
	const store = ctx.internalAdapter;
	const clock = intent.test_clock_id;
	const active = currentClock().testClockId;
	if (
		!ctx.options.testClocks ||
		!clock ||
		(active && active !== clock) ||
		!intent.latest_attempt ||
		intent.status !== PaymentIntentStatus.SUCCEEDED
	)
		throw unsupported();
	const attempt = await store.findPaymentAttempt(intent.latest_attempt.id);
	if (
		!attempt ||
		(attempt.status !== "SUCCEEDED" && attempt.status !== "SUCCEEDED_LATE") ||
		attempt.payment_intent_id !== intent.id ||
		!attempt.receipt_id ||
		!attempt.provider_reference ||
		isConfiguredCharge(attempt) ||
		attempt.amount !== intent.amount_received ||
		attempt.asset_amount_received !== attempt.asset_amount ||
		attempt.currency !== intent.currency ||
		!ctx.paymentRegistry.has(attempt.provider, clock)
	)
		throw unsupported();
	const twin = ctx.paymentRegistry.adapter(attempt.provider, clock);
	if (!(twin instanceof ClockPrompt)) throw unsupported();
	const simulation = twin.refundSimulation(clock, attempt, intent.currency);
	const step = simulation?.step;
	if (!step || !Number.isSafeInteger(step) || step < 1) throw unsupported();
	const receipt = await store.findPaymentReceiptById(attempt.receipt_id);
	if (
		!receipt ||
		receipt.status !== "SETTLED" ||
		!receipt.payment_intent_id ||
		stripPrefix(receipt.payment_intent_id) !== stripPrefix(intent.id) ||
		receipt.provider !== attempt.provider ||
		receipt.network !== attempt.network ||
		receipt.account !== attempt.account ||
		receipt.payment_reference !== attempt.reference ||
		receipt.provider_transaction_id !== attempt.provider_reference ||
		receipt.asset_id !== attempt.asset_id ||
		receipt.asset_amount !== attempt.asset_amount.toString() ||
		receipt.currency !== attempt.currency ||
		receipt.amount !== attempt.amount ||
		(await store.findCustomersByIds([stripPrefix(intent.customer_id)]))[0]
			?.test_clock_id !== clock ||
		(await store.findSimulatedResult(clock, attempt.provider_reference)) !==
			"success"
	)
		throw unsupported();
	const state = (amount: number, reference: string) => {
		if (
			!Number.isSafeInteger(amount) ||
			amount <= 0 ||
			amount > intent.amount_received
		)
			throw unsupported();
		if (amount % step !== 0)
			throw new ApiError(
				"This refund amount is outside the supported payment increments.",
				"REFUND_AMOUNT_OFF_STEP",
				400,
			);
		return JSON.stringify({
			kind: "simulated_refund",
			clock,
			reference,
			amount,
			currency: intent.currency,
			provider: receipt.provider,
			network: receipt.network,
			transaction: receipt.provider_transaction_id,
			customer: intent.customer_id,
			intent: intent.id,
			attempt: attempt.id,
		});
	};
	return {
		provider: attempt.provider,
		network: attempt.network,
		failures: simulation.failures,
		state,
		async prepare(amount: number) {
			const reference = crypto.randomUUID();
			return {
				reference,
				configured_refund: sealSecret(
					state(amount, reference),
					ctx.secret,
					"field-encryption",
				),
			};
		},
	};
}
export async function resolveClockRefund(
	ctx: PaymentContext,
	refund: RefundResponse,
	send: RefundSendState,
) {
	if (
		!refund.test_clock_id ||
		!send.configured ||
		refund.transfer_status ||
		refund.from_balance ||
		refund.destination
	)
		throw unsupported();
	const intent = await ctx.internalAdapter.findPaymentIntentById(
		refund.payment_intent_id,
	);
	if (
		!intent ||
		intent.test_clock_id !== refund.test_clock_id ||
		refund.customer_id !== intent.customer_id ||
		refund.currency !== intent.currency
	)
		throw unsupported();
	const source = await clockRefundSource(ctx, intent);
	if (
		source.provider !== refund.provider ||
		source.state(refund.amount, send.reference) !==
			openSecret(send.configured, ctx.secret)
	)
		throw unsupported();
	return {
		clockId: refund.test_clock_id,
		network: source.network,
		failures: source.failures,
	};
}
export async function prepareConfiguredRefund(
	ctx: PaymentContext,
	{
		intentId,
		provider,
		amount,
	}: Parameters<NonNullable<InternalAdapterOptions["prepareRefund"]>>[0],
) {
	const registry = ctx.paymentRegistry.configured;
	if (!registry) return;
	const intent = await ctx.internalAdapter.findPaymentIntentById(intentId);
	if (!intent)
		throw new ApiError(
			"Payment intent not found.",
			"PAYMENT_INTENT_NOT_FOUND",
			404,
		);
	if (
		!intent.test_clock_id &&
		!registry.sources.some((s) => s.registration === provider)
	)
		throw new ApiError(
			"A provider refund requires the original payment account.",
			"PAYMENT_CAPABILITY_UNSUPPORTED",
			409,
		);
	const source = await configuredRefundSource(ctx, intent);
	if (source.provider !== provider)
		throw new ApiError(
			"The payment account has changed.",
			"PAYMENT_CAPABILITY_UNSUPPORTED",
			409,
		);
	return source.prepare(amount);
}

function receiptProof(
	secret: string,
	event: DbProviderEventRecord | ProviderEventRecord,
	receipt: DbPaymentReceipt | PaymentReceiptRecord,
) {
	try {
		const payload = openSecret(event.raw_payload, secret);
		const proof = receiptSchema.parse(JSON.parse(payload));
		if (
			digest(payload) === event.payload_hash &&
			proof.transactionId === receipt.provider_transaction_id &&
			digest(proof.transactionId) === event.event_id &&
			proof.account === receipt.account &&
			proof.reference === receipt.payment_reference &&
			proof.money.currency === receipt.currency &&
			proof.money.amount === receipt.amount
		)
			return proof;
	} catch {
		return null;
	}
	return null;
}

export async function readRefundChannels(
	ctx: PaymentContext,
	receiptIds: readonly string[],
) {
	const result = new Map<string, RefundChannel>();
	const registry = ctx.paymentRegistry.configured;
	if (!registry || !receiptIds.length) return result;
	const { findAll } = getAdapterOperations(ctx.adapter);
	const receipts = await findAll("payment_receipts", [
		{ field: "id", operator: "in", value: [...receiptIds] },
		{ field: "status", value: "SETTLED" },
	]);
	const intents = receipts.flatMap((row) =>
		row.payment_intent_id ? [row.payment_intent_id] : [],
	);
	if (!intents.length) return result;
	const events = await findAll("provider_event_records", [
		{ field: "payment_intent_id", operator: "in", value: intents },
		{ field: "status", value: ProviderEventRecordStatus.PROCESSED },
		{ field: "event_type", value: "provider.payment" },
	]);
	const byIntent = Map.groupBy(events, (event) => event.payment_intent_id);
	const sources = new Map(
		registry.refundSources.map((source) => [source.registration, source]),
	);
	for (const receipt of receipts) {
		const intentId = receipt.payment_intent_id;
		const source = sources.get(receipt.provider);
		if (!intentId || !source || source.account !== receipt.account) continue;
		const account = verifiedAccount(source);
		const id = digest(receipt.provider_transaction_id);
		const event = byIntent
			.get(intentId)
			?.find(
				(row) =>
					row.provider === source.providerId &&
					row.provider_account_id === account &&
					row.event_id === id,
			);
		if (!event) continue;
		const proof = receiptProof(ctx.secret, event, receipt);
		if (!proof?.channel) continue;
		result.set(receipt.id, {
			provider: receipt.provider,
			intentId,
			channel: proof.channel,
			refundable: proof.refundable !== false,
		});
	}
	return result;
}

export async function configuredRefundSource(
	ctx: PaymentContext,
	intent: Intent,
) {
	if (intent.test_clock_id) return clockRefundSource(ctx, intent);
	const { internalAdapter: store } = ctx;
	const registry = ctx.paymentRegistry.configured;
	if (
		!registry ||
		!intent.latest_attempt ||
		intent.status !== PaymentIntentStatus.SUCCEEDED
	)
		throw unsupported();
	await checkProviderState(ctx);
	const attempt = await store.findPaymentAttempt(intent.latest_attempt.id);
	if (
		!attempt ||
		!isConfiguredCharge(attempt) ||
		attempt.payment_intent_id !== intent.id ||
		(attempt.status !== "SUCCEEDED" && attempt.status !== "SUCCEEDED_LATE") ||
		!attempt.receipt_id ||
		attempt.amount !== intent.amount_received ||
		attempt.currency !== intent.currency
	)
		throw unsupported();
	const { charge } = readCharge(ctx, attempt);
	const { binding } = charge;
	if (!registry.refundSources.some((s) => s.registration === attempt.provider))
		throw unsupported();
	const receipt = await store.findPaymentReceiptById(attempt.receipt_id);
	if (
		!receipt ||
		receipt.status !== "SETTLED" ||
		!receipt.payment_intent_id ||
		stripPrefix(receipt.payment_intent_id) !== stripPrefix(intent.id) ||
		receipt.provider !== attempt.provider ||
		receipt.network !== attempt.network ||
		receipt.account !== attempt.account ||
		receipt.payment_reference !== attempt.reference ||
		receipt.currency !== attempt.currency ||
		receipt.amount !== attempt.amount
	)
		throw unsupported();
	const originalTransactionId = receipt.provider_transaction_id;
	const event = await store.findProviderEventRecord(
		binding.providerId,
		verifiedAccount(binding),
		digest(originalTransactionId),
	);
	if (
		!event ||
		event.status !== ProviderEventRecordStatus.PROCESSED ||
		event.event_type !== "provider.payment" ||
		!event.payment_intent_id ||
		stripPrefix(event.payment_intent_id) !== stripPrefix(intent.id)
	)
		throw unsupported();
	let proof = receiptProof(ctx.secret, event, receipt);
	if (!proof || proof.providerReference !== attempt.provider_reference)
		throw unsupported();
	if (proof.refundable === false) {
		if (
			proof.channel &&
			registry.methods[attempt.provider]?.[proof.channel]?.refundable === false
		)
			throw unsupported();
		const current = await registry.payments.query(
			{ ...charge, providerReference: proof.providerReference },
			AbortSignal.timeout(30000),
		);
		if (
			current.status !== "succeeded" ||
			current.transactionId !== originalTransactionId ||
			current.channel !== proof.channel ||
			current.refundable !== true
		)
			throw unsupported();
		proof = current;
	}
	return {
		provider: attempt.provider,
		async prepare(amount: number) {
			const reference = crypto.randomUUID();
			const plan = await registry.payments.refund.prepare({
				payment: charge,
				receipt: proof,
				money: money(amount, intent.currency),
				reference,
				idempotencyKey: reference,
			});
			if (
				plan.type === "refused" &&
				plan.error.code === "REFUND_AMOUNT_OFF_STEP"
			)
				throw new ApiError(plan.error.message, plan.error.code, 400);
			if (plan.type !== "ready") throw unsupported();
			await assertProviderFunding(ctx, plan.attempt);
			const state = saved.parse({
				binding: plan.attempt.binding,
				intentId: intent.id,
				customerId: intent.customer_id,
				network: attempt.network,
				originalTransactionId,
			});
			return {
				reference,
				configured_refund: sealSecret(
					JSON.stringify(state),
					ctx.secret,
					"field-encryption",
				),
			};
		},
	};
}
export type RefundSendState = NonNullable<
	Awaited<ReturnType<InternalAdapter["findRefundSendState"]>>
>;
export async function resolveConfiguredRefund(
	ctx: PaymentContext,
	refund: RefundResponse,
	send: RefundSendState,
) {
	const registry = ctx.paymentRegistry.configured;
	if (
		!registry ||
		!send.configured ||
		refund.test_clock_id ||
		refund.transfer_status ||
		refund.from_balance ||
		refund.destination
	)
		throw unsupported();
	await checkProviderState(ctx);
	const state = saved.parse(
		JSON.parse(openSecret(send.configured, ctx.secret)),
	);
	if (
		state.intentId !== refund.payment_intent_id ||
		state.customerId !== refund.customer_id ||
		state.binding.registration !== refund.provider
	)
		throw unsupported();
	const port = registry.payments.refund;
	const plan = port.resume({
		binding: state.binding,
		originalTransactionId: state.originalTransactionId,
		money: money(refund.amount, refund.currency),
		reference: send.reference,
		idempotencyKey: send.reference,
	});
	if (plan.type !== "ready") throw unsupported();
	return { port, attempt: plan.attempt, state };
}
export async function processConfiguredRefund(
	ctx: PaymentContext,
	refund: RefundResponse,
) {
	const send = await ctx.internalAdapter.findRefundSendState(refund.id);
	if (!send?.configured) {
		if (ctx.paymentRegistry.configured) throw unsupported();
		ctx.paymentRegistry.assertActive(
			refund.provider,
			"operator",
			refund.test_clock_id,
		);
		return null;
	}
	if (refund.test_clock_id) {
		await resolveClockRefund(ctx, refund, send);
		return { reference: send.reference, configured_refund: send.configured };
	}
	const { state, attempt } = await resolveConfiguredRefund(ctx, refund, send);
	if (refund.status !== RefundStatus.FAILED) {
		await assertProviderFunding(ctx, attempt);
		return { reference: send.reference, configured_refund: send.configured };
	}
	const intent = await ctx.internalAdapter.findPaymentIntentById(
		refund.payment_intent_id,
	);
	if (
		!intent ||
		intent.customer_id !== refund.customer_id ||
		intent.currency !== refund.currency
	)
		throw unsupported();
	const source = await configuredRefundSource(ctx, intent);
	const retry = await source.prepare(refund.amount);
	const next = saved.parse(
		JSON.parse(openSecret(retry.configured_refund, ctx.secret)),
	);
	if (
		next.originalTransactionId !== state.originalTransactionId ||
		next.binding.registration !== state.binding.registration ||
		next.binding.account !== state.binding.account
	)
		throw unsupported();
	return retry;
}
