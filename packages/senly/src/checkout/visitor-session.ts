import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { CHECKOUT_REUSED_CUSTOMER_KEY } from "@/core/checkout/subscription-checkout";
import type {
	CheckoutSessionCreateRequest,
	CheckoutSessionResponse,
	CustomerResponse,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { Metadata } from "@/core/utils/metadata";

type EndpointCtx = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

const guestFirstName = (email: string, name: string | null): string =>
	(name?.split(/\s+/)[0] ?? email.split("@")[0] ?? "Customer").slice(0, 50) ||
	"Customer";

export const findOrCreateCheckoutCustomer = async (
	ctx: EndpointCtx,
	input: { email: string; name: string | null },
): Promise<CustomerResponse> => {
	const { internalAdapter } = ctx.context;
	const existing = await internalAdapter.findCustomerByEmail(input.email);
	if (existing) return existing;

	const lastName = input.name?.split(/\s+/).slice(1).join(" ").slice(0, 50);
	try {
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
		await runPostCommitEffects(ctx, {
			event,
			scope: "checkout.customer.create",
		});
		return result;
	} catch (error) {
		const raced = await internalAdapter.findCustomerByEmail(input.email);
		if (raced) return raced;
		throw error;
	}
};

export const createCheckoutSessionRecord = async (
	ctx: EndpointCtx,
	input: {
		mode: CheckoutSessionCreateRequest["mode"];
		customer: CustomerResponse;
		line_items: { price_id: string; quantity: number }[];
		success_url: string;
		cancel_url: string;
		checkout?: { base_url: string; path?: string };
		payment_method_id?: string;
		allow_promotion_codes: boolean;
		trial_period_days: number | null;
		discount_id: string | null;
		payment_link_id: string | null;
		metadata: Metadata;
	},
	afterCreate?: (session: CheckoutSessionResponse) => Promise<void>,
): Promise<CheckoutSessionResponse> => {
	const { internalAdapter } = ctx.context;
	const { result: session, event } = await atomicStateChange(
		ctx.context.adapter,
		internalAdapter,
		{
			requireTransaction: true,
			execute: () =>
				internalAdapter.createCheckoutSession({
					mode: input.mode,
					customer_id: input.customer.id,
					customer_email: input.customer.email,
					success_url: input.success_url,
					cancel_url: input.cancel_url,
					line_items: input.line_items,
					payment_method_id: input.payment_method_id,
					metadata: input.metadata,
					checkout: input.checkout,
					allow_promotion_codes: input.allow_promotion_codes,
					trial_period_days: input.trial_period_days ?? undefined,
					discount_id: input.discount_id,
					payment_link_id: input.payment_link_id,
				}),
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
		success_url: string;
		cancel_url: string;
		checkout: { base_url: string; path?: string };
		allow_promotion_codes: boolean;
		trial_period_days: number | null;
		payment_link_id: string;
		metadata: Record<string, unknown> | null;
	},
): Promise<CheckoutSessionResponse> => {
	const reusedCustomer =
		(await ctx.context.internalAdapter.findCustomerByEmail(input.email)) !==
		null;
	const customer = await findOrCreateCheckoutCustomer(ctx, {
		email: input.email,
		name: input.name,
	});
	const productIds = new Set<string>();
	for (const item of input.line_items) {
		const price = await ctx.context.internalAdapter.findPriceById(
			item.price_id,
		);
		if (price) productIds.add(price.product_id);
	}
	const benefits =
		input.mode === "PAYMENT"
			? await ctx.context.internalAdapter.findBenefitsForProducts([
					...productIds,
				])
			: [];
	return createCheckoutSessionRecord(ctx, {
		mode: input.mode,
		customer,
		line_items: input.line_items,
		success_url: input.success_url,
		cancel_url: input.cancel_url,
		checkout: input.checkout,
		allow_promotion_codes: input.allow_promotion_codes,
		trial_period_days: input.trial_period_days,
		discount_id: null,
		payment_link_id: input.payment_link_id,
		metadata: {
			...((input.metadata ?? {}) as Metadata),
			_senly_benefit_ids: benefits.map((benefit) => benefit.id),
			...(reusedCustomer ? { [CHECKOUT_REUSED_CUSTOMER_KEY]: true } : {}),
		},
	});
};
