import { ApiError } from "@senly/errors";
import type { Currency } from "@senly/shared";
import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { releaseExpiredPaymentLinkSession } from "@/core/checkout/expire-session";
import { runWithClock } from "@/core/context/clock";
import type {
	CheckoutSessionCreateRequest,
	CheckoutSessionResponse,
	CustomerResponse,
	EventResponse,
} from "@/core/schemas";
import { parsePublishedCurrency } from "@/core/schemas/versions/2026-12-27/api/published-currency";
import { assertTestClocksEnabled } from "@/core/test-clocks/limits";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { PaymentContext } from "@/core/types/context";
import type { Metadata } from "@/core/utils/metadata";

type EndpointCtx = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

export type GuestBuyer = {
	email: string;
	name: string | null;
	test_clock_id?: string | null;
};

const guestFirstName = (email: string, name: string | null): string =>
	(name?.split(/\s+/)[0] ?? email.split("@")[0] ?? "Customer").slice(0, 50) ||
	"Customer";

const createGuestCustomer = async (
	ctx: EndpointCtx,
	input: GuestBuyer,
): Promise<{
	customer: CustomerResponse;
	event: EventResponse | null;
}> => {
	const { internalAdapter } = ctx.context;
	const lastName = input.name?.split(/\s+/).slice(1).join(" ").slice(0, 50);
	const { result, event } = await atomicStateChange(
		ctx.context.adapter,
		internalAdapter,
		{
			execute: () =>
				internalAdapter.createCustomer({
					email: input.email,
					first_name: guestFirstName(input.email, input.name),
					last_name: lastName || undefined,
					metadata: { created_by: "checkout" },
					...(input.test_clock_id && { test_clock_id: input.test_clock_id }),
				}),
			event: (customer) => ({
				type: EventsEnum.CUSTOMER_CREATED,
				data: { customer },
				object_type: "customer",
				object_id: customer.id,
				api_version: ctx.context.version,
				request_id: ctx.context.requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.CUSTOMER_CREATED,
					customer.id,
				),
			}),
			afterEvent: async ({ result: customer, event }) => {
				await internalAdapter.createAuditLog({
					action: AuditAction.CREATE,
					actor_type: AuditActor.API,
					object_type: "customer",
					object_id: customer.id,
					changes: { after: customer },
					api_version: event.api_version,
					metadata: { request_id: ctx.context.requestId ?? null },
				});
			},
		},
	);
	return { customer: result, event };
};

export const createCheckoutSessionRecord = async (
	ctx: EndpointCtx,
	input: {
		mode: CheckoutSessionCreateRequest["mode"];
		buyer: { customer: CustomerResponse } | { guest: GuestBuyer };
		line_items: { price_id: string; quantity: number }[];
		currency: Currency;
		success_url: string;
		cancel_url: string;
		checkout?: { base_url: string; path?: string };
		payment_method_id?: string;
		allow_promotion_codes: boolean;
		trial_period_days: number | null;
		days_until_due?: number | null;
		expires_in_minutes?: number | null;
		discount_id: string | null;
		additional_discount_ids?: string[];
		payment_link_id: string | null;
		metadata: Metadata;
		beforeCreate?: () => Promise<void>;
	},
	afterCreate?: (session: CheckoutSessionResponse) => Promise<void>,
): Promise<CheckoutSessionResponse> => {
	const { internalAdapter } = ctx.context;
	let guestEvent: EventResponse | null = null;
	const { result: session, event } = await atomicStateChange(
		ctx.context.adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: async () => {
				await input.beforeCreate?.();
				let customer: CustomerResponse;
				if ("customer" in input.buyer) {
					customer = input.buyer.customer;
				} else {
					const guest = await createGuestCustomer(ctx, input.buyer.guest);
					customer = guest.customer;
					guestEvent = guest.event;
				}
				return internalAdapter.createCheckoutSession({
					mode: input.mode,
					customer_id: customer.id,
					customer_email: customer.email,
					success_url: input.success_url,
					cancel_url: input.cancel_url,
					line_items: input.line_items,
					currency: parsePublishedCurrency(input.currency),
					payment_method_id: input.payment_method_id,
					metadata: input.metadata,
					checkout: input.checkout,
					allow_promotion_codes: input.allow_promotion_codes,
					trial_period_days: input.trial_period_days ?? undefined,
					days_until_due: input.days_until_due ?? undefined,
					expires_in_minutes: input.expires_in_minutes ?? undefined,
					discount_id: input.discount_id,
					additional_discount_ids: input.additional_discount_ids,
					payment_link_id: input.payment_link_id,
				});
			},
			event: (session) => ({
				type: EventsEnum.CHECKOUT_SESSION_CREATED,
				data: { checkout_session: session },
				object_type: "checkout_session",
				object_id: session.id,
				api_version: ctx.context.version,
				request_id: ctx.context.requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.CHECKOUT_SESSION_CREATED,
					session.id,
				),
			}),
			afterEvent: async ({ result: session, event }) => {
				await internalAdapter.createAuditLog({
					action: AuditAction.CREATE,
					actor_type: AuditActor.API,
					object_type: "checkout_session",
					object_id: session.id,
					changes: { after: session },
					api_version: event.api_version,
					metadata: { request_id: ctx.context.requestId ?? null },
				});
				await afterCreate?.(session);
			},
		},
	);

	await runPostCommitEffects(ctx, {
		event: guestEvent,
		scope: "checkout.customer.create",
	});
	await runPostCommitEffects(ctx, {
		event,
		scope: "checkout.session.create",
		task: async () => {
			emitEvent(ctx.context, {
				type: "checkout_session.created",
				data: buildEventData({
					domain: "checkout_session",
					action: "created",
					resource: session,
					apiEvent: getApiEventMeta(event),
				}),
			});
		},
	});
	return session;
};

export const createCheckoutSessionForVisitor = async (
	ctx: EndpointCtx,
	input: {
		mode: "PAYMENT" | "SUBSCRIPTION";
		email: string;
		name: string | null;
		line_items: { price_id: string; quantity: number }[];
		currency: Currency;
		success_url: string;
		cancel_url: string;
		checkout: { base_url: string; path?: string };
		allow_promotion_codes: boolean;
		trial_period_days: number | null;
		payment_link_id: string;
		test_clock_id: string | null;
		metadata: Metadata | null;
		beforeCreate?: () => Promise<void>;
	},
): Promise<CheckoutSessionResponse> => {
	if (input.test_clock_id) {
		assertTestClocksEnabled(ctx.context);
	}
	return runWithClock(
		await resolveRowClock(ctx.context.internalAdapter, input.test_clock_id),
		async () => {
			for (;;) {
				try {
					return await openVisitorSession(ctx, input);
				} catch (error) {
					if (
						!(error instanceof ApiError) ||
						error.errorCode !== "PAYMENT_LINK_SOLD_OUT" ||
						!(await releaseExpiredPaymentLinkSession(
							ctx.context,
							input.payment_link_id,
						))
					) {
						throw error;
					}
				}
			}
		},
	);
};

const openVisitorSession = async (
	ctx: EndpointCtx,
	input: Parameters<typeof createCheckoutSessionForVisitor>[1],
): Promise<CheckoutSessionResponse> => {
	return createCheckoutSessionRecord(ctx, {
		mode: input.mode,
		buyer: {
			guest: {
				email: input.email,
				name: input.name,
				test_clock_id: input.test_clock_id,
			},
		},
		line_items: input.line_items,
		currency: input.currency,
		success_url: input.success_url,
		cancel_url: input.cancel_url,
		checkout: input.checkout,
		allow_promotion_codes: input.allow_promotion_codes,
		trial_period_days: input.trial_period_days,
		discount_id: null,
		payment_link_id: input.payment_link_id,
		metadata: input.metadata ?? {},
		beforeCreate: input.beforeCreate,
	});
};
