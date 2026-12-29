import { createHash } from "node:crypto";

import {
	ApiError,
	IdempotencyKeyRequiredError,
	IdempotencyKeyReuseError,
} from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import {
	AuditActor,
	CheckoutSessionMode,
	currencyExponent,
	EventsEnum,
	PaymentIntentStatus,
	Price,
	parseCurrency,
} from "@senly/shared";

import { newRequestId } from "@/core/api/middlewares/request-id";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { queueAfterTransactionHook, runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { resolveDiscountStacking } from "@/core/discounts/stack";
import { idempotencyRequestHashes } from "@/core/idempotency";
import {
	cancelUnsentPaymentIntentInTransaction,
	runCanceledInvoicePaymentIntentEffects,
} from "@/core/invoices/void-invoice";
import { lineTaxCalculator } from "@/core/ledger/tax-allocation";
import { isLivePaymentAttempt } from "@/core/payments/attempts/attempt-rounds";
import type { CheckoutPayment } from "@/core/payments/configured-charge";
import {
	chargeView,
	isConfiguredCharge,
	readCharge,
	sealCharge,
	sendCharge,
} from "@/core/payments/configured-charge";
import { consumePromptAllowance } from "@/core/payments/prompt-limit";
import {
	priceAvailability,
	priceNotActiveError,
} from "@/core/prices/availability";
import { checkProviderState } from "@/core/providers/configured";
import {
	type CheckoutSessionResponse,
	CheckoutSessionRetrieveRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";

import { readTrackedDiscountRedemptionIds } from "./alternate-currencies";
import { closedSessionRefusal, isCheckoutSessionOpen } from "./expire-session";
import {
	findSessionDiscounts,
	resolveCheckoutDiscounts,
} from "./session-discount";

const conflict = () =>
	new ApiError(
		"A payment is already in progress for this checkout.",
		"PAYMENT_INTENT_ALREADY_PROCESSING",
		409,
	);
const unavailable = () =>
	new ApiError(
		"This checkout cannot use that payment option.",
		"PAYMENT_METHOD_INACTIVE",
		409,
	);
const missing = () =>
	new ApiError(
		"Checkout session not found.",
		"CHECKOUT_SESSION_NOT_FOUND",
		404,
	);

async function configuredSession(ctx: PaymentContext, id: string) {
	const session = await ctx.internalAdapter.findCheckoutSessionById(
		CheckoutSessionRetrieveRequestSchema.parse({ id }).id,
	);
	if (!session) throw missing();
	return session;
}

async function lockUnconfirmedSwitchIntent(
	ctx: PaymentContext,
	session: CheckoutSessionResponse,
) {
	const id = session.payment_intent_id;
	if (!id) return null;
	const store = ctx.internalAdapter;
	await store.lockPaymentIntent(id);
	const intent = await store.findPaymentIntentById(id);
	if (
		intent?.status === PaymentIntentStatus.FAILED ||
		intent?.status === PaymentIntentStatus.CANCELED
	)
		return null;
	if (
		intent?.status !== PaymentIntentStatus.REQUIRES_CONFIRMATION ||
		intent.metadata?.checkout_session_id !== session.id ||
		intent.customer_id !== session.customer_id ||
		intent.currency !== session.currency ||
		intent.amount_received !== 0 ||
		intent.invoice_id ||
		intent.subscription_id ||
		intent.test_clock_id ||
		(await store.lockPaymentAttemptsForIntent(id)).length !== 0
	)
		throw conflict();
	const payer = await store.findPaymentIntentPayer(id);
	if (payer?.provider !== null || payer.phone_number !== null) throw conflict();
	return intent;
}

export async function requireChargeable(
	ctx: PaymentContext,
	session: CheckoutSessionResponse,
) {
	const registry = ctx.paymentRegistry.configured;
	if (
		!registry ||
		session.test_clock_id ||
		session.mode !== CheckoutSessionMode.PAYMENT ||
		(await ctx.internalAdapter.findAgentOrderByCheckoutSessionId(session.id))
	)
		throw unavailable();
	if (!isCheckoutSessionOpen(session)) throw closedSessionRefusal(session);
	await checkProviderState(ctx);
	return registry.payments;
}

export async function collectCheckoutPayment(
	ctx: PaymentContext,
	id: string,
	request: {
		selection:
			| { type: "hosted"; id: string }
			| { type: "mobile_money"; network: string; quote: string };
		payer: { email: string; phone?: string; address?: string };
	},
	key: string | undefined,
	requestId = newRequestId(),
): Promise<CheckoutPayment> {
	if (!key) throw new IdempotencyKeyRequiredError("checkout_session.pay");
	const { internalAdapter: store, adapter } = ctx;
	const { requestHash } = idempotencyRequestHashes(request);
	const result = await runWithTransaction(
		adapter,
		async () => {
			await getAdapterOperations(adapter).findMany(
				"checkout_sessions",
				[
					{
						field: "id",
						value: stripPrefix(
							CheckoutSessionRetrieveRequestSchema.parse({ id }).id,
						),
					},
				],
				{ lock: "update", limit: 1 },
			);
			const session = await configuredSession(ctx, id);
			const idempotencyKey = createHash("sha256")
				.update(JSON.stringify(["checkout.sessions.pay", session.id, key]))
				.digest("hex");
			const previous =
				await store.findPaymentIntentByIdempotencyKey(idempotencyKey);
			if (previous) {
				const attempt =
					previous.latest_attempt &&
					(await store.findPaymentAttempt(previous.latest_attempt.id));
				if (!attempt || !isConfiguredCharge(attempt)) throw conflict();
				await checkProviderState(ctx);
				const saved = readCharge(ctx, attempt);
				if (saved.sessionId !== session.id || saved.requestHash !== requestHash)
					throw new IdempotencyKeyReuseError("checkout_session.pay");
				if (isLivePaymentAttempt(attempt) && !isCheckoutSessionOpen(session))
					throw closedSessionRefusal(session);
				return { view: chargeView(ctx, attempt) };
			}
			const payments = await requireChargeable(ctx, session);
			const switched = await lockUnconfirmedSwitchIntent(ctx, session);
			const lines = await store.priceCheckoutSessionLineItems(session.id);
			const currency = parseCurrency(session.currency);
			for (const line of lines) {
				if (line.type !== Price.ONE_TIME || line.currency !== currency)
					throw unavailable();
				const price = await store.findPriceById(line.price_id, {
					includeArchived: true,
				});
				if (!price || priceAvailability(price) !== "available")
					throw priceNotActiveError(line.price_id);
			}
			const totals = await resolveCheckoutDiscounts(adapter, store, {
				customer_id: session.customer_id,
				lines,
				discounts: await findSessionDiscounts(store, session),
				owned_redemption_ids: readTrackedDiscountRedemptionIds(
					await store.findCheckoutSessionInternalMetadata(
						stripPrefix(session.id),
					),
				),
				lineTax: lineTaxCalculator(ctx.options),
				stacking: resolveDiscountStacking(ctx.options),
			});
			const money = { amount: totals.total, currency };
			if (money.amount <= 0) throw unavailable();
			const choices = payments.options({
				sessionId: session.id,
				money,
				collectOnly: true,
			});
			const { selection } = request;
			const selected = choices.find((choice) =>
				selection.type === "mobile_money"
					? choice.flow === "PUSH_PROMPT" &&
						choice.network === selection.network &&
						choice.id === selection.quote
					: choice.flow !== "PUSH_PROMPT" && choice.id === selection.id,
			);
			if (!selected)
				throw new ApiError(
					SENLY_BASE_ERROR_CODES.PAYMENT_OPTION_UNAVAILABLE.message,
					SENLY_BASE_ERROR_CODES.PAYMENT_OPTION_UNAVAILABLE.code,
					400,
				);
			const plan = await payments.prepare({
				collectOnly: true,
				sessionId: session.id,
				optionId: selected.id,
				money,
				payer: request.payer,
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
			const { registration: provider, account, channel, flow } = charge.binding;
			const method = channel[0]!;
			const definition = ctx.options.providers?.[provider];
			if (!definition || !("methods" in definition)) throw unavailable();
			const network = definition.methods[method]?.network ?? method;
			if (
				!flow ||
				flow === "PAYER_TRANSFER" ||
				ctx.paymentRegistry.networkAccount(provider, network) !== account
			)
				throw unavailable();
			if (flow === "PUSH_PROMPT" && charge.payer.phone)
				await consumePromptAllowance(ctx, {
					phoneNumber: charge.payer.phone,
					paymentLinkId: session.id,
					testClockId: null,
				});
			if (switched) {
				const canceled = await cancelUnsentPaymentIntentInTransaction(
					ctx,
					switched,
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
				if (!canceled) throw conflict();
				await queueAfterTransactionHook(() =>
					runCanceledInvoicePaymentIntentEffects(
						ctx,
						[canceled],
						"payment_superseded",
					),
				);
			}
			const { result: intent } = await atomicStateChange(adapter, store, {
				execute: () =>
					store.createPaymentIntent({
						...money,
						customer_id: session.customer_id,
						provider,
						idempotency_key: idempotencyKey,
						metadata: { checkout_session_id: session.id },
					}),
				event: (intent) => ({
					type: EventsEnum.PAYMENT_INTENT_CREATED,
					data: { payment_intent: intent },
					object_type: "payment_intent",
					object_id: intent.id,
					api_version: ctx.version,
					request_id: requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.PAYMENT_INTENT_CREATED,
						intent.id,
					),
				}),
			});
			const linked = await store.linkCheckoutSessionPaymentIntent(
				session.id,
				session.payment_intent_id,
				session.discounts.map((d) => d.discount_id),
				intent.id,
				{
					payment_intent_id: intent.id,
					net_amount: totals.net,
					tax_amount: totals.tax,
					discount_amount: totals.discount,
					discounts: totals.discounts,
				},
				currency,
			);
			if (!linked || !isCheckoutSessionOpen(linked)) throw conflict();
			const sent = realClock.now();
			const attempt = await store.createPaymentAttempt({
				payment_intent_id: intent.id,
				provider,
				network,
				account,
				flow,
				...money,
				reference: charge.reference,
				asset_id: currency,
				asset_symbol: currency,
				asset_unit: currency,
				asset_amount: BigInt(money.amount),
				asset_decimals: currencyExponent(currency),
				raw: sealCharge(ctx, {
					label: selected.label,
					charge,
					sessionId: session.id,
					intentId: intent.id,
					requestHash,
				}),
				sent_at: sent,
				next_check_at: new Date(sent.getTime() + 60000),
			});
			await atomicStateChange(adapter, store, {
				execute: async () => {
					const confirmed = await store.updatePaymentIntentStatusIfCurrent(
						intent.id,
						[PaymentIntentStatus.REQUIRES_CONFIRMATION],
						{ status: PaymentIntentStatus.PROCESSING },
					);
					if (!confirmed) throw conflict();
					return confirmed;
				},
				event: (confirmed) => ({
					type: EventsEnum.PAYMENT_INTENT_UPDATED,
					data: {
						payment_intent: confirmed,
						previous_attributes: { status: intent.status },
					},
					object_type: "payment_intent",
					object_id: intent.id,
					api_version: ctx.version,
					request_id: requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.PAYMENT_INTENT_UPDATED,
						attempt.id,
					),
				}),
			});
			return { attempt };
		},
		{ requireTransaction: true },
	);
	if (result.view) return result.view;
	const { attempt: sent } = await sendCharge(ctx, result.attempt);
	if (isLivePaymentAttempt(sent)) {
		const session = await configuredSession(ctx, id);
		if (!isCheckoutSessionOpen(session)) throw closedSessionRefusal(session);
	}
	return chargeView(ctx, sent);
}
