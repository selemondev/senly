import { createHash } from "node:crypto";

import {
	ApiError,
	IdempotencyKeyRequiredError,
	IdempotencyKeyReuseError,
} from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	InvoiceStatus,
	parseCurrency,
} from "@senly/shared";

import { newRequestId } from "@/core/api/middlewares/request-id";
import { queueAfterTransactionHook, runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import { idempotencyRequestHashes } from "@/core/idempotency";
import {
	cancelUnsentPaymentIntentInTransaction,
	runCanceledInvoicePaymentIntentEffects,
} from "@/core/invoices/void-invoice";
import { isLivePaymentAttempt } from "@/core/payments/attempts/attempt-rounds";
import {
	type CheckoutPayment,
	chargeView,
	isConfiguredCharge,
	readCharge,
	sendCharge,
} from "@/core/payments/configured-charge";
import { recordConfiguredPayment } from "@/core/payments/record-configured-payment";
import { checkProviderState } from "@/core/providers/configured";
import type { InvoiceResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

import { isPromptInFlight, OPEN_PAYMENT_INTENT_STATUSES } from "./link-payment";

const unavailable = () =>
	new ApiError(
		"This payment option is unavailable for this invoice.",
		"PAYMENT_OPTION_UNAVAILABLE",
		400,
	);
export const paymentAttemptInProgress = () =>
	new ApiError(
		"This invoice already has a payment attempt in progress.",
		"PAYMENT_INTENT_ALREADY_PROCESSING",
		409,
	);

async function invoiceQuote(ctx: PaymentContext, invoice: InvoiceResponse) {
	const payments = ctx.paymentRegistry.configured?.payments;
	if (
		ctx.version !== "2026-12-27" ||
		!payments ||
		invoice.test_clock_id ||
		invoice.amount_due <= 0
	)
		return null;
	await checkProviderState(ctx);
	const money = {
		currency: parseCurrency(invoice.currency),
		amount: invoice.amount_due,
	};
	const scope = { sessionId: invoice.id, money, collectOnly: true as const };
	const choices = payments
		.options(scope)
		.filter((option) => option.flow === "HOSTED" || option.flow === "POPUP");
	return { scope, choices, payments };
}

export async function hostedInvoiceOptions(
	ctx: PaymentContext,
	invoice: InvoiceResponse,
) {
	const quote = await invoiceQuote(ctx, invoice);
	if (!quote) return { options: [] };
	const options = quote.choices.map((option) => ({
		type: "hosted" as const,
		currency: quote.scope.money.currency,
		id: option.id,
		label: option.label,
		...(option.provider && { provider: option.provider }),
	}));
	const id = invoice.payment_intent_id;
	const record = id
		? (await ctx.internalAdapter.findLatestPaymentAttempts([id])).get(id)
		: null;
	const pending =
		record && isConfiguredCharge(record) && isLivePaymentAttempt(record)
			? readCharge(ctx, record)
			: null;
	return {
		options,
		...(pending?.sessionId === null &&
			pending.invoiceId === invoice.id && {
				pending: { label: pending.label },
			}),
	};
}

export async function payHostedInvoice(
	ctx: PaymentContext,
	invoice: InvoiceResponse,
	request: { id: string; customer?: { email?: string; address?: string } },
	key: string | undefined,
	requestId = newRequestId(),
): Promise<CheckoutPayment> {
	if (!key) throw new IdempotencyKeyRequiredError("invoice.pay");
	const { internalAdapter: store, adapter } = ctx;
	const { requestHash } = idempotencyRequestHashes(request);
	const idempotencyKey = createHash("sha256")
		.update(JSON.stringify(["pay.invoice", invoice.id, key]))
		.digest("hex");
	const result = await runWithTransaction(
		adapter,
		async () => {
			await store.lockInvoiceWithOwners(invoice.id);
			const current = await store.findInvoiceById(invoice.id);
			if (
				!current ||
				current.customer_id !== invoice.customer_id ||
				(current.status !== InvoiceStatus.OPEN &&
					current.status !== InvoiceStatus.UNCOLLECTIBLE)
			)
				throw unavailable();
			const quote = await invoiceQuote(ctx, current);
			if (!quote) throw unavailable();
			const previous =
				await store.findPaymentIntentByIdempotencyKey(idempotencyKey);
			if (previous) {
				const attempt =
					previous.latest_attempt &&
					(await store.findPaymentAttempt(previous.latest_attempt.id));
				if (!attempt || !isConfiguredCharge(attempt))
					throw paymentAttemptInProgress();
				const state = readCharge(ctx, attempt);
				if (
					previous.invoice_id !== current.id ||
					state.sessionId !== null ||
					state.invoiceId !== current.id ||
					state.requestHash !== requestHash
				)
					throw new IdempotencyKeyReuseError("invoice.pay");
				return { view: chargeView(ctx, attempt) };
			}
			const selected = quote.choices.find((option) => option.id === request.id);
			if (!selected) throw unavailable();
			const open = (await store.findPaymentIntentsByInvoice(current.id)).filter(
				(intent) => OPEN_PAYMENT_INTENT_STATUSES.has(intent.status),
			);
			const checkedAt = now().getTime();
			for (const intent of open) {
				if (await isPromptInFlight(store, intent, checkedAt))
					throw paymentAttemptInProgress();
			}
			const plan = await quote.payments.prepare({
				...quote.scope,
				optionId: selected.id,
				payer: {
					email: request.customer?.email || current.customer_email || "",
					address: request.customer?.address,
				},
				reference: crypto.randomUUID(),
				idempotencyKey,
			});
			if (plan.type === "needs_input")
				return {
					view: {
						status: plan.type,
						field: plan.field,
					} satisfies CheckoutPayment,
				};
			if (plan.type === "refused")
				throw new ApiError(
					plan.error.customerMessage ??
						"Check the payment option and payer details.",
					plan.error.code,
					400,
				);
			if (plan.type !== "ready") throw unavailable();
			const charge = plan.attempt;
			const { registration: provider, channel, flow } = charge.binding;
			const method = channel[0]!;
			const definition = ctx.paymentRegistry.definitions[provider];
			if (!definition || (flow !== "HOSTED" && flow !== "POPUP"))
				throw unavailable();
			const network = definition.methods[method]?.network ?? method;
			for (const intent of open) {
				const canceled = await cancelUnsentPaymentIntentInTransaction(
					ctx,
					intent,
					{
						apiVersion: ctx.version,
						requestId,
						audit: {
							actor_type: AuditActor.API,
							metadata: { request_id: requestId },
						},
					},
					"payment_superseded",
				);
				if (!canceled) throw paymentAttemptInProgress();
				await queueAfterTransactionHook(() =>
					runCanceledInvoicePaymentIntentEffects(
						ctx,
						[canceled],
						"payment_superseded",
					),
				);
			}
			const { intent, attempt } = await recordConfiguredPayment(
				ctx,
				charge,
				selected.label,
				network,
				{
					sessionId: null,
					invoiceId: current.id,
					subscriptionId: current.subscription_id ?? undefined,
					requestHash,
				},
				current.customer_id,
				requestId,
			);
			await store.updateInvoice(current.id, { payment_intent_id: intent.id });
			await store.createAuditLog({
				action: AuditAction.CREATE,
				actor_type: AuditActor.API,
				object_type: "payment_intent",
				object_id: intent.id,
				changes: { after: intent },
				api_version: ctx.version,
				metadata: { request_id: requestId },
			});
			return { attempt };
		},
		{ requireTransaction: true },
	);
	if (result.view) return result.view;
	const { attempt } = await sendCharge(ctx, result.attempt);
	return chargeView(ctx, attempt);
}
