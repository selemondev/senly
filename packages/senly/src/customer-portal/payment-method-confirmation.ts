import { ApiError } from "@senly/errors";
import { SENLY_BASE_ERROR_CODES } from "@senly/errors/base-error-codes";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	PaymentIntentStatus,
} from "@senly/shared";
import * as z from "zod";

import {
	isPaymentAttemptOpen,
	requirePayQueues,
	requirePaymentPhoneNumber,
} from "@/core/api/routes/pay/link-payment";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { now } from "@/core/context/clock";
import { PAYMENT_METHOD_CONFIRMATION_KIND } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import { enqueueAttemptSendOrFail } from "@/core/payments/attempts/send-attempt";
import { phonePayer } from "@/core/payments/payer-identifier";
import { consumePhonePromptAllowance } from "@/core/payments/phone-prompt-limit";
import { maskPhoneNumber } from "@/core/payments/progress-events";
import type { ProviderRegistry } from "@/core/payments/provider-registry";
import type {
	CustomerPortalPaymentMethod,
	CustomerPortalPaymentMethodConfirmation,
} from "@/core/schemas";

import { commitDefaultChange } from "./actions";
import type { PortalRouteContext, PortalSession } from "./session";

export { PAYMENT_METHOD_CONFIRMATION_KIND };
type PhoneConfirmation = NonNullable<
	ReturnType<ProviderRegistry["phoneConfirmation"]>
>;

export type PortalAddPaymentMethodResult =
	| { status: 201; body: CustomerPortalPaymentMethod }
	| { status: 202; body: CustomerPortalPaymentMethodConfirmation };

const confirmationBody = (
	intent: { id: string; amount: number; currency: string },
	phoneNumber: string,
): CustomerPortalPaymentMethodConfirmation => ({
	object: "payment_method_confirmation",
	status: "pending",
	phone_number: maskPhoneNumber(phoneNumber),
	payment_intent_id: intent.id,
	amount: intent.amount,
	currency: intent.currency,
});

const requestPhoneConfirmation = async (
	ctx: PortalRouteContext,
	portal: PortalSession,
	phoneNumber: string,
	{ provider, currency, amount }: PhoneConfirmation,
): Promise<CustomerPortalPaymentMethodConfirmation> => {
	const route = await resolveConfirm(ctx.context, {
		intent: {
			id: null,
			amount,
			currency,
			test_clock_id: portal.customer.test_clock_id,
		},
		paymentMethod: {
			provider,
			phone: phoneNumber,
		},
	});
	const queues = requirePayQueues(ctx);
	const { internalAdapter } = ctx.context;
	const customerId = portal.customer.id;

	for (const intent of await internalAdapter.findPaymentIntentsByCustomer(
		customerId,
		PaymentIntentStatus.PROCESSING,
	)) {
		if (intent.metadata?.kind !== PAYMENT_METHOD_CONFIRMATION_KIND) continue;
		const payer = await internalAdapter.findPaymentIntentPayer(intent.id);
		if (
			payer?.phone_number === phoneNumber &&
			payer.provider === provider &&
			intent.currency === currency &&
			intent.amount === amount &&
			(await isPaymentAttemptOpen(internalAdapter, intent, now().getTime()))
		) {
			return confirmationBody(intent, phoneNumber);
		}
	}

	const requestId = ctx.context.requestId;
	const { result } = await atomicStateChange(
		ctx.context.adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: async () => {
				const created = await internalAdapter.createPaymentIntent({
					amount,
					currency,
					phone_number: phoneNumber,
					customer_id: customerId,
					provider,
					description: `Confirm the phone number ${maskPhoneNumber(phoneNumber)}`,
					metadata: {
						kind: PAYMENT_METHOD_CONFIRMATION_KIND,
						customer_portal_session_id: portal.sessionId,
					},
				});
				const confirmed = await internalAdapter.confirmPaymentIntent(
					created.id,
				);
				if (!confirmed) {
					throw new Error(
						`Payment intent ${created.id} left REQUIRES_CONFIRMATION before the portal confirmed it`,
					);
				}
				return { created, confirmed };
			},
			event: ({ created }) => ({
				type: EventsEnum.PAYMENT_INTENT_CREATED,
				data: { payment_intent: created },
				object_type: "payment_intent",
				object_id: created.id,
				api_version: ctx.context.version,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYMENT_INTENT_CREATED,
					created.id,
				),
			}),
			afterEvent: async ({ result: { created, confirmed }, event }) => {
				await internalAdapter.createAuditLog({
					action: AuditAction.CREATE,
					actor_type: AuditActor.CUSTOMER,
					actor_id: customerId,
					object_type: "payment_intent",
					object_id: created.id,
					changes: { after: created },
					api_version: event.api_version,
					metadata: {
						request_id: requestId ?? null,
						customer_portal_session_id: portal.sessionId,
						customer_portal_action: "payment_method.confirm",
					},
				});
				await internalAdapter.createEvent({
					type: EventsEnum.PAYMENT_INTENT_UPDATED,
					data: {
						payment_intent: confirmed,
						previous_attributes: { status: created.status },
					},
					object_type: "payment_intent",
					object_id: confirmed.id,
					api_version: ctx.context.version,
					request_id: requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.PAYMENT_INTENT_UPDATED,
						`${confirmed.id}:confirmed`,
					),
				});
			},
		},
	);

	await enqueueAttemptSendOrFail(ctx.context, queues, route, result.confirmed, {
		beforeEnqueue: () =>
			consumePhonePromptAllowance(ctx.context, {
				paymentLinkId: customerId,
				phoneNumber,
				testClockId: result.confirmed.test_clock_id ?? null,
			}),
	});

	return confirmationBody(result.confirmed, phoneNumber);
};

export const addPortalPaymentMethod = async (
	ctx: PortalRouteContext,
	portal: PortalSession,
	body: { phone_number?: string },
): Promise<PortalAddPaymentMethodResult> => {
	const registry = ctx.context.paymentRegistry;
	const quote = registry.phoneConfirmation(
		Boolean(portal.customer.test_clock_id),
	);
	const phoneNumber = requirePaymentPhoneNumber(
		body,
		quote?.currency,
		registry.catalog,
	);
	const saved =
		await ctx.context.internalAdapter.findPaymentMethodByCustomerPayer(
			portal.customer.id,
			phonePayer(phoneNumber),
		);
	if (saved) {
		return {
			status: 201,
			body: await commitDefaultChange(ctx, portal, saved.id, {
				portalAction: "payment_method.create",
			}),
		};
	}
	if (!quote)
		throw new ApiError(
			SENLY_BASE_ERROR_CODES.PAYMENT_METHOD_INACTIVE.message,
			"PAYMENT_METHOD_INACTIVE",
			400,
		);
	return {
		status: 202,
		body: await requestPhoneConfirmation(ctx, portal, phoneNumber, quote),
	};
};

export const completePaymentMethodConfirmation = async (
	ctx: PortalRouteContext,
	paymentIntentId: string,
): Promise<void> => {
	const { internalAdapter } = ctx.context;
	const intent = await internalAdapter.findPaymentIntentById(paymentIntentId);
	if (
		!intent ||
		intent.status !== PaymentIntentStatus.SUCCEEDED ||
		intent.metadata?.kind !== PAYMENT_METHOD_CONFIRMATION_KIND
	) {
		return;
	}
	const customer = await internalAdapter.findCustomerById(intent.customer_id);
	if (!customer || customer.deleted_at !== null) return;
	const payer = await internalAdapter.findPaymentIntentPayer(intent.id);
	if (!payer?.phone_number || !payer.provider) return;
	const parsedSessionId = z
		.string()
		.safeParse(intent.metadata.customer_portal_session_id);
	await commitDefaultChange(
		ctx,
		{
			sessionId: parsedSessionId.success ? parsedSessionId.data : intent.id,
			customer,
		},
		"",
		{
			phoneNumber: payer.phone_number,
			provider: payer.provider,
			portalAction: "payment_method.confirm",
		},
	);
};
