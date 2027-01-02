import {
	ApiError,
	type PayLinkUnavailableReason,
	payLinkUnavailableGuidance,
} from "@senly/errors";
import {
	AuditAction,
	EventsEnum,
	InvoiceStatus,
	packageQuantity,
	SubscriptionStatus,
} from "@senly/shared";

import {
	applySubscriptionUpdate,
	ensureSubscriptionModifiable,
} from "@/core/api/routes/subscriptions";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { queueAfterTransactionHook, runWithTransaction } from "@/core/context";
import { runWithClock } from "@/core/context/clock";
import type { EventDataFor } from "@/core/db/adapters/internal/adapter-event-types";
import { violatesConstraint } from "@/core/idempotency";
import { phonePayer } from "@/core/payments/payer-identifier";
import { maskPhoneNumber } from "@/core/payments/progress-events";
import type {
	CustomerPortalPlanChangeRequest,
	CustomerPortalInvoice,
	CustomerPortalMeterUsage,
	CustomerPortalPaymentMethod,
	CustomerPortalSubscription,
	EventResponse,
	InvoiceResponse,
	PaymentMethodResponse,
	SubscriptionResponse,
} from "@/core/schemas";
import { PUBLISHED_CURRENCY } from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import { buildInvoicePaymentUrl } from "@/core/utils/checkout-links";

import { authorizePortalChange, portalPlans, portalUnitAmount } from "./plans";
import type { PortalRouteContext, PortalSession } from "./session";
import { auditPortalAction } from "./session";

export type PortalActor = { sessionId: string; customer: { id: string } };

const portalActor = ({ sessionId, customer }: PortalActor) => ({
	sessionId,
	customerId: customer.id,
});

const savedPromptNetwork = (ctx: PortalRouteContext, registration: string) => {
	if (ctx.context.version === "2026-11-26") return;
	const methods = ctx.context.paymentRegistry.configured?.methods[registration];
	if (!methods) return;
	const [prompt, other] = Object.entries(methods).filter(
		([, method]) => method.flow === "PUSH_PROMPT",
	);
	if (!prompt || other) return;
	const [channel, method] = prompt;
	const network = { id: method.network ?? channel, label: method.name };
	return method.currencies.length === 1
		? { ...network, currency: method.currencies[0] }
		: network;
};

const portalPaymentMethodView = (
	ctx: PortalRouteContext,
	method: PaymentMethodResponse,
	defaultId: string | null,
): CustomerPortalPaymentMethod => {
	const network = savedPromptNetwork(ctx, method.provider);
	return {
		id: method.id,
		object: "payment_method",
		provider: method.provider,
		...(network && { network }),
		phone_number: method.payer?.display ?? "",
		is_default: method.id === defaultId,
	};
};

const isPayable = (invoice: InvoiceResponse) =>
	invoice.status === InvoiceStatus.OPEN && invoice.amount_due > 0;

const portalInvoiceView = (
	ctx: PortalRouteContext,
	invoice: InvoiceResponse,
	paymentToken: string | null,
): CustomerPortalInvoice => ({
	id: invoice.id,
	object: "invoice",
	number: invoice.number,
	status: invoice.status,
	currency: invoice.currency,
	total: invoice.total,
	amount_paid: invoice.amount_paid,
	balance_applied: invoice.balance_applied,
	amount_due: invoice.amount_due,
	due_date: invoice.due_date,
	period: invoice.period,
	created_at: invoice.created_at,
	finalized_at: invoice.finalized_at,
	paid_at: invoice.paid_at,
	pay_url: paymentToken
		? buildInvoicePaymentUrl(new URL(ctx.context.baseURL).origin, paymentToken)
		: null,
});

const productNames = async (
	ctx: PortalRouteContext,
	subscriptions: readonly SubscriptionResponse[],
): Promise<ReadonlyMap<string, string>> =>
	new Map(
		(
			await ctx.context.internalAdapter.findProductsByIds([
				...new Set(
					subscriptions.flatMap((subscription) =>
						subscription.items.map((item) => item.price.product_id),
					),
				),
			])
		).map((product) => [product.id, product.name]),
	);

const portalSubscriptionView = (
	subscription: SubscriptionResponse,
	names: ReadonlyMap<string, string>,
): CustomerPortalSubscription => ({
	id: subscription.id,
	object: "subscription",
	status: subscription.status,
	collection_method: subscription.collection_method,
	payment_method_id: subscription.payment_method_id,
	items: subscription.items.map((item) => ({
		id: item.id,
		price_id: item.price.id,
		product_id: item.price.product_id,
		product_name: names.get(item.price.product_id) ?? null,
		unit_amount: portalUnitAmount(item.price, subscription.currency),
		currency: subscription.currency,
		billable_quantity:
			item.price.transform_quantity.divide_by === null
				? undefined
				: packageQuantity(
						item.quantity,
						item.price.transform_quantity.divide_by,
						item.price.transform_quantity.round,
					),
		billing_interval: item.price.billing_interval,
		billing_interval_count: item.price.billing_interval_count,
		quantity: item.quantity,
	})),
	current_period_start: subscription.current_period_start,
	current_period_end: subscription.current_period_end,
	trial_end: subscription.trial_end,
	cancel_at_period_end: subscription.cancel_at_period_end,
	cancel_at: subscription.cancel_at,
	canceled_at: subscription.canceled_at,
	ended_at: subscription.ended_at,
	paused_at: subscription.paused_at,
});

export const portalSummary = async (
	ctx: PortalRouteContext,
	portal: PortalSession,
) => {
	const { customer } = portal;
	const defaultId = customer.default_payment_method ?? null;
	const defaultMethod = defaultId
		? await ctx.context.internalAdapter.findPaymentMethodById(defaultId)
		: null;
	const open = await ctx.context.internalAdapter.sumPayableInvoices(
		customer.id,
	);
	const name = [customer.first_name, customer.last_name]
		.filter(Boolean)
		.join(" ");

	const balances: Record<string, number> = Object.fromEntries(
		Object.entries(customer.balances).filter(
			(entry): entry is [string, number] => entry[1] !== undefined,
		),
	);
	const balanceCurrencies = Object.entries(balances)
		.filter(([, value]) => value !== 0)
		.map(([code]) => code);
	const dueCurrencies = Object.keys(open.amountsDue);
	const activeCurrencies = [
		...new Set([...dueCurrencies, ...balanceCurrencies]),
	];
	const confirmation =
		ctx.context.version === "2026-12-27"
			? ctx.context.paymentRegistry.phoneConfirmation(
					Boolean(customer.test_clock_id),
				)
			: undefined;
	const primaryCurrency =
		activeCurrencies[0] ?? confirmation?.currency ?? PUBLISHED_CURRENCY;

	return {
		object: "customer_portal" as const,
		...(confirmation !== undefined && { phone_confirmation: confirmation }),
		customer: {
			id: customer.id,
			name: name || null,
			email: customer.email ?? null,
			phone_number: customer.phone_number
				? maskPhoneNumber(customer.phone_number)
				: null,
		},
		merchant: { name: ctx.context.appName },
		default_payment_method: defaultMethod
			? portalPaymentMethodView(ctx, defaultMethod, defaultId)
			: null,
		open_invoice_count: open.count,
		amount_due: open.amountsDue[primaryCurrency] ?? 0,
		credit_balance: balances[primaryCurrency] ?? 0,
		currency: primaryCurrency,
		amounts_due: open.amountsDue,
		balances,
		expires_at: portal.expiresAt,
	};
};

export const listPortalInvoices = async (
	ctx: PortalRouteContext,
	{ customer }: PortalSession,
	page: { limit: number; starting_after?: string },
) => {
	const list = await ctx.context.internalAdapter.listInvoices(
		page.limit,
		page.starting_after,
		undefined,
		{ customer_id: customer.id },
	);
	const visible = list.data.filter(
		(invoice) => invoice.status !== InvoiceStatus.DRAFT,
	);
	const tokens = await ctx.context.internalAdapter.findInvoicePaymentTokens(
		visible.filter(isPayable).map((invoice) => invoice.id),
	);
	return {
		object: "list" as const,
		data: visible.map((invoice) =>
			portalInvoiceView(ctx, invoice, tokens.get(invoice.id) ?? null),
		),
		has_more: list.has_more,
	};
};

export const findPortalInvoiceForDownload = async (
	ctx: PortalRouteContext,
	{ customer }: PortalSession,
	invoiceId: string,
) => {
	const invoice = await ctx.context.internalAdapter.findInvoiceById(invoiceId);
	if (
		!invoice ||
		invoice.customer_id !== customer.id ||
		invoice.status === InvoiceStatus.DRAFT ||
		invoice.finalized_at === null ||
		invoice.number === null
	) {
		throw new ApiError(
			`No invoice found with id: '${invoiceId}'`,
			"INVOICE_NOT_FOUND",
			404,
		);
	}
	return invoice;
};

const UNPAYABLE_REASON = new Map<
	string,
	readonly [PayLinkUnavailableReason, string]
>([
	[InvoiceStatus.PAID, ["paid", "This invoice is already paid."]],
	[InvoiceStatus.VOID, ["void", "This invoice is void."]],
	[InvoiceStatus.DRAFT, ["draft", "This invoice is not finalized yet."]],
]);

export const payPortalInvoice = async (
	ctx: PortalRouteContext,
	portal: PortalSession,
	invoiceId: string,
) => {
	const { customer } = portal;
	const invoice = await ctx.context.internalAdapter.findInvoiceById(invoiceId);
	if (!invoice || invoice.customer_id !== customer.id) {
		throw new ApiError(
			`No invoice found with id: '${invoiceId}'`,
			"INVOICE_NOT_FOUND",
			404,
		);
	}
	if (invoice.finalized_at === null || invoice.status === InvoiceStatus.DRAFT) {
		const reason: PayLinkUnavailableReason = "draft";
		const error = new ApiError(
			"This invoice is not finalized yet.",
			"INVOICE_NOT_PAYABLE",
			409,
			{ reason, status: invoice.status },
		);
		error.guidance = payLinkUnavailableGuidance(reason);
		throw error;
	}
	if (invoice.status !== InvoiceStatus.OPEN) {
		const unpayable = UNPAYABLE_REASON.get(invoice.status);
		if (unpayable) {
			const [reason, message] = unpayable;
			const error = new ApiError(message, "INVOICE_NOT_PAYABLE", 409, {
				reason,
				status: invoice.status,
			});
			error.guidance = payLinkUnavailableGuidance(reason);
			throw error;
		}
		throw new ApiError(
			"This invoice is not open and cannot be paid.",
			"INVOICE_NOT_PAYABLE",
			409,
			{ status: invoice.status },
		);
	}
	if (invoice.amount_due <= 0) {
		const reason: PayLinkUnavailableReason = "nothing_due";
		const error = new ApiError(
			"This invoice has nothing due.",
			"INVOICE_NOT_PAYABLE",
			409,
			{ reason, status: invoice.status },
		);
		error.guidance = payLinkUnavailableGuidance(reason);
		throw error;
	}

	const token =
		(await ctx.context.internalAdapter.findInvoicePaymentToken(invoice.id)) ??
		(await ctx.context.internalAdapter.ensureInvoicePaymentToken(invoice.id));
	if (!token) {
		const reason: PayLinkUnavailableReason = "draft";
		const error = new ApiError(
			"This invoice cannot be paid right now.",
			"INVOICE_NOT_PAYABLE",
			409,
			{ reason, status: invoice.status },
		);
		error.guidance = payLinkUnavailableGuidance(reason);
		throw error;
	}

	return {
		object: "invoice_pay_token" as const,
		token,
		pay_url: buildInvoicePaymentUrl(new URL(ctx.context.baseURL).origin, token),
		invoice_id: invoice.id,
		invoice_status: invoice.status,
		currency: invoice.currency,
		amount_due: invoice.amount_due,
	};
};

export const listPortalSubscriptions = async (
	ctx: PortalRouteContext,
	{ customer }: PortalSession,
) => {
	const subscriptions =
		await ctx.context.internalAdapter.findSubscriptionsByCustomer(customer.id);
	const sorted = [...subscriptions].sort((a, b) => b.created_at - a.created_at);
	const names = await productNames(ctx, sorted);
	return {
		object: "list" as const,
		data: await Promise.all(
			sorted.map(async (subscription) => ({
				...portalSubscriptionView(subscription, names),
				...(await portalPlans(ctx, subscription)),
			})),
		),
		has_more: false,
	};
};

const requireCustomerSubscription = async (
	ctx: PortalRouteContext,
	customerId: string,
	subscriptionId: string,
) => {
	const subscription =
		await ctx.context.internalAdapter.findSubscriptionById(subscriptionId);
	if (!subscription || subscription.customer_id !== customerId) {
		throw new ApiError(
			`No subscription found with id: '${subscriptionId}'`,
			"SUBSCRIPTION_NOT_FOUND",
			404,
		);
	}
	return subscription;
};

export const changePortalPlan = async (
	ctx: PortalRouteContext,
	portal: PortalSession,
	id: string,
	request: CustomerPortalPlanChangeRequest,
) => {
	const existing = await requireCustomerSubscription(
		ctx,
		portal.customer.id,
		id,
	);
	const verify = (current: SubscriptionResponse | null) =>
		authorizePortalChange(ctx, portal.customer.id, current, request);
	await verify(existing);
	const updated = await applySubscriptionUpdate(
		{
			context: ctx.context,
			request: ctx.request,
			portalChange: { actor: portalActor(portal), verify },
		},
		id,
		{
			items: [
				{ price_id: request.price_id, quantity: existing.items[0]!.quantity },
			],
			apply_at: request.apply_at,
			...(request.apply_at === "now" && {
				proration_behavior: "ALWAYS_INVOICE" as const,
			}),
		},
	);
	return {
		...portalSubscriptionView(updated, await productNames(ctx, [updated])),
		...(await portalPlans(ctx, updated)),
	};
};
const stateChangedContext = (ctx: PortalRouteContext) => ({
	internalAdapter: ctx.context.internalAdapter,
	version: ctx.context.version,
	requestId: ctx.context.requestId,
});

const concurrentChange = (subscriptionId: string, status?: string) =>
	new ApiError(
		`Subscription '${subscriptionId}' changed during the request`,
		"INVALID_STATUS_TRANSITION",
		409,
		status ? { status } : undefined,
	);

export const cancelPortalSubscription = async (
	ctx: PortalRouteContext,
	portal: PortalSession,
	subscriptionId: string,
) => {
	const existing = await requireCustomerSubscription(
		ctx,
		portal.customer.id,
		subscriptionId,
	);
	ensureSubscriptionModifiable(existing);
	if (existing.cancel_at_period_end) {
		return portalSubscriptionView(
			existing,
			await productNames(ctx, [existing]),
		);
	}

	const clock = await resolveRowClock(
		ctx.context.internalAdapter,
		existing.test_clock_id,
	);
	const { result, event } = await runWithClock(clock, () =>
		atomicStateChange(ctx.context.adapter, ctx.context.internalAdapter, {
			execute: async () => {
				await ctx.context.internalAdapter.lockSubscription(existing.id);
				const current = await ctx.context.internalAdapter.findSubscriptionById(
					existing.id,
				);
				if (!current) throw concurrentChange(existing.id);
				ensureSubscriptionModifiable(current);
				if (current.cancel_at_period_end) {
					throw concurrentChange(existing.id, current.status);
				}
				await emitCustomerStateChanged(
					stateChangedContext(ctx),
					existing.customer_id,
				);
				const canceled = await ctx.context.internalAdapter.cancelSubscription(
					existing.id,
					{ cancel_at_period_end: true, prorate: false },
					{ apiVersion: ctx.context.version, requestId: ctx.context.requestId },
				);
				if (!canceled) throw concurrentChange(existing.id);
				const {
					proration_credit: _credit,
					proration_refund: _refund,
					balance_effects: _balance,
					...subscription
				} = canceled;
				return subscription;
			},
			event: (subscription) => ({
				type: EventsEnum.SUBSCRIPTION_UPDATED,
				data: {
					subscription,
					previous_attributes: {
						cancel_at_period_end: existing.cancel_at_period_end,
						canceled_at: existing.canceled_at,
						cancel_at: existing.cancel_at,
					},
				},
				object_type: "subscription",
				object_id: subscription.id,
				api_version: ctx.context.version,
				request_id: ctx.context.requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.SUBSCRIPTION_UPDATED,
					subscription.id,
				),
			}),
			afterEvent: ({ result: subscription }) =>
				auditPortalAction(ctx, portalActor(portal), {
					action: AuditAction.UPDATE,
					object_type: "subscription",
					object_id: subscription.id,
					changes: {
						before: { cancel_at_period_end: false },
						after: {
							cancel_at_period_end: subscription.cancel_at_period_end,
							canceled_at: subscription.canceled_at,
							cancel_at: subscription.cancel_at,
						},
					},
					portal_action: "subscription.cancel",
				}),
		}),
	);

	await runPostCommitEffects(ctx, {
		event,
		scope: "customer_portal.subscription.cancel",
	});
	const fresh = await ctx.context.internalAdapter.findSubscriptionById(
		result.id,
	);
	const shown = fresh ?? existing;
	return portalSubscriptionView(shown, await productNames(ctx, [shown]));
};

const notCanceling = (subscriptionId: string) =>
	new ApiError(
		`Subscription '${subscriptionId}' is not set to cancel`,
		"SUBSCRIPTION_NOT_CANCELING",
		409,
	);

export const resumePortalSubscription = async (
	ctx: PortalRouteContext,
	portal: PortalSession,
	subscriptionId: string,
) => {
	const existing = await requireCustomerSubscription(
		ctx,
		portal.customer.id,
		subscriptionId,
	);
	ensureSubscriptionModifiable(existing);
	if (!existing.cancel_at_period_end && existing.cancel_at === null) {
		throw notCanceling(existing.id);
	}

	const clock = await resolveRowClock(
		ctx.context.internalAdapter,
		existing.test_clock_id,
	);
	const { result, event } = await runWithClock(clock, () =>
		atomicStateChange(ctx.context.adapter, ctx.context.internalAdapter, {
			execute: async () => {
				await ctx.context.internalAdapter.lockSubscription(existing.id);
				const current = await ctx.context.internalAdapter.findSubscriptionById(
					existing.id,
				);
				if (!current) throw concurrentChange(existing.id);
				ensureSubscriptionModifiable(current);
				if (!current.cancel_at_period_end && current.cancel_at === null) {
					throw notCanceling(existing.id);
				}
				const subscription =
					await ctx.context.internalAdapter.updateSubscription(existing.id, {
						cancel_at_period_end: false,
					});
				await emitCustomerStateChanged(
					stateChangedContext(ctx),
					subscription.customer_id,
				);
				return {
					subscription,
					previous: {
						cancel_at_period_end: current.cancel_at_period_end,
						canceled_at: current.canceled_at,
						cancel_at: current.cancel_at,
					},
				};
			},
			event: ({ subscription, previous }) => ({
				type: EventsEnum.SUBSCRIPTION_UPDATED,
				data: { subscription, previous_attributes: previous },
				object_type: "subscription",
				object_id: subscription.id,
				api_version: ctx.context.version,
				request_id: ctx.context.requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.SUBSCRIPTION_UPDATED,
					subscription.id,
				),
			}),
			afterEvent: ({ result: { subscription, previous } }) =>
				auditPortalAction(ctx, portalActor(portal), {
					action: AuditAction.UPDATE,
					object_type: "subscription",
					object_id: subscription.id,
					changes: {
						before: previous,
						after: {
							cancel_at_period_end: subscription.cancel_at_period_end,
							canceled_at: subscription.canceled_at,
							cancel_at: subscription.cancel_at,
						},
					},
					portal_action: "subscription.resume",
				}),
		}),
	);

	await runPostCommitEffects(ctx, {
		event,
		scope: "customer_portal.subscription.resume",
	});
	return portalSubscriptionView(
		result.subscription,
		await productNames(ctx, [result.subscription]),
	);
};

export const listPortalPaymentMethods = async (
	ctx: PortalRouteContext,
	{ customer }: PortalSession,
) => {
	const methods =
		await ctx.context.internalAdapter.findPaymentMethodsByCustomer(customer.id);
	const defaultId = customer.default_payment_method ?? null;
	return {
		object: "list" as const,
		data: methods.map((method) =>
			portalPaymentMethodView(ctx, method, defaultId),
		),
		has_more: false,
	};
};

const MOVABLE_SUBSCRIPTION_STATUSES = [
	SubscriptionStatus.ACTIVE,
	SubscriptionStatus.TRIALING,
	SubscriptionStatus.PAST_DUE,
	SubscriptionStatus.UNPAID,
	SubscriptionStatus.PAUSED,
] as const;

const MOVABLE_STATUS_SET = new Set<string>(MOVABLE_SUBSCRIPTION_STATUSES);

type DefaultMethodChange =
	| {
			portalAction: "payment_method.confirm";
			phoneNumber: string;
			provider: string;
	  }
	| {
			portalAction: "payment_method.create" | "payment_method.default";
			phoneNumber?: never;
	  };

const makeDefaultPaymentMethod = async (
	ctx: PortalRouteContext,
	portal: PortalActor,
	methodId: string,
	options: DefaultMethodChange,
): Promise<{
	method: PaymentMethodResponse;
	events: EventResponse[];
}> => {
	const { internalAdapter } = ctx.context;
	const customerId = portal.customer.id;
	const actor = portalActor(portal);
	const event = <T extends EventsEnum>(
		type: T,
		objectType: string,
		objectId: string,
		data: EventDataFor<T>,
	) =>
		internalAdapter.createEvent({
			type,
			data,
			object_type: objectType,
			object_id: objectId,
			api_version: ctx.context.version,
			request_id: ctx.context.requestId,
			idempotency_key: generateEventIdempotencyKey(type, objectId),
		});

	return runWithTransaction(ctx.context.adapter, async () => {
		const events: EventResponse[] = [];
		const movable = (
			await internalAdapter.findSubscriptionsByCustomer(customerId)
		)
			.filter(
				(subscription) =>
					MOVABLE_STATUS_SET.has(subscription.status) &&
					subscription.days_until_due === null,
			)
			.sort((a, b) => a.id.localeCompare(b.id));
		for (const subscription of movable) {
			await internalAdapter.lockSubscription(subscription.id);
		}
		await internalAdapter.lockCustomer(customerId);

		const customer = await internalAdapter.findCustomerById(customerId);
		if (!customer || customer.deleted_at !== null) {
			throw new ApiError(
				"This customer portal link is invalid.",
				"CUSTOMER_PORTAL_SESSION_NOT_FOUND",
				404,
			);
		}

		let method = options.phoneNumber
			? await internalAdapter.findPaymentMethodByCustomerPayer(
					customerId,
					phonePayer(options.phoneNumber),
				)
			: await internalAdapter.findPaymentMethodById(methodId);
		if (method && options.portalAction === "payment_method.confirm") {
			return { method, events };
		}
		if (!method && options.portalAction === "payment_method.confirm") {
			method = await internalAdapter.createPaymentMethod({
				customer_id: customerId,
				payer: phonePayer(options.phoneNumber),
				provider: options.provider,
			});
			events.push(
				await event(
					EventsEnum.PAYMENT_METHOD_CREATED,
					"payment_method",
					method.id,
					{ payment_method: method },
				),
			);
			await auditPortalAction(ctx, actor, {
				action: AuditAction.CREATE,
				object_type: "payment_method",
				object_id: method.id,
				changes: {
					after: {
						id: method.id,
						phone_number: method.payer?.display ?? "",
					},
				},
				portal_action: options.portalAction,
			});
		}
		if (!method || method.customer_id !== customerId) {
			throw new ApiError(
				`No payment method found with id: '${methodId}'`,
				"PAYMENT_METHOD_NOT_FOUND",
				404,
			);
		}

		const previousDefault = customer.default_payment_method ?? null;
		if (previousDefault !== method.id) {
			const updated = await internalAdapter.updateCustomer(customerId, {
				default_payment_method: method.id,
			});
			events.push(
				await event(EventsEnum.CUSTOMER_UPDATED, "customer", customerId, {
					customer: updated,
					previous_attributes: { default_payment_method: previousDefault },
				}),
			);
			await auditPortalAction(ctx, actor, {
				action: AuditAction.UPDATE,
				object_type: "customer",
				object_id: customerId,
				changes: {
					before: { default_payment_method: previousDefault },
					after: { default_payment_method: method.id },
				},
				portal_action: options.portalAction,
			});
		}

		for (const subscription of movable) {
			if (subscription.payment_method_id === method.id) continue;
			const changed = await internalAdapter.moveSubscriptionPaymentMethod(
				subscription.id,
				method.id,
				MOVABLE_SUBSCRIPTION_STATUSES,
			);
			if (!changed) continue;
			const moved = await internalAdapter.findSubscriptionById(subscription.id);
			if (!moved) continue;
			events.push(
				await event(EventsEnum.SUBSCRIPTION_UPDATED, "subscription", moved.id, {
					subscription: moved,
					previous_attributes: {
						payment_method_id: subscription.payment_method_id,
					},
				}),
			);
			await auditPortalAction(ctx, actor, {
				action: AuditAction.UPDATE,
				object_type: "subscription",
				object_id: moved.id,
				changes: {
					before: { payment_method_id: subscription.payment_method_id },
					after: { payment_method_id: method.id },
				},
				portal_action: options.portalAction,
			});
		}

		return { method, events };
	});
};

export const commitDefaultChange = async (
	ctx: PortalRouteContext,
	portal: PortalActor,
	methodId: string,
	options: DefaultMethodChange,
): Promise<CustomerPortalPaymentMethod> => {
	let result: Awaited<ReturnType<typeof makeDefaultPaymentMethod>>;
	try {
		result = await makeDefaultPaymentMethod(ctx, portal, methodId, options);
	} catch (error) {
		if (
			options.phoneNumber &&
			violatesConstraint(error, "payment_method_customer_payer_idx")
		) {
			result = await makeDefaultPaymentMethod(ctx, portal, methodId, options);
		} else {
			throw error;
		}
	}
	const { method, events } = result;
	await queueAfterTransactionHook(async () => {
		for (const event of events) {
			await runPostCommitEffects(ctx, {
				event,
				scope: `customer_portal.${options.portalAction}`,
			});
		}
	});
	return portalPaymentMethodView(ctx, method, method.id);
};

export const setPortalDefaultPaymentMethod = (
	ctx: PortalRouteContext,
	portal: PortalSession,
	paymentMethodId: string,
) =>
	commitDefaultChange(ctx, portal, paymentMethodId, {
		portalAction: "payment_method.default",
	});

const PORTAL_USAGE_SUBSCRIPTION_STATUSES = new Set<string>([
	SubscriptionStatus.ACTIVE,
	SubscriptionStatus.TRIALING,
	SubscriptionStatus.PAST_DUE,
]);

export const listPortalUsage = async (
	ctx: PortalRouteContext,
	{ customer }: PortalSession,
) => {
	const { internalAdapter } = ctx.context;
	const subscriptions = await internalAdapter.findSubscriptionsByCustomer(
		customer.id,
	);
	const periods = subscriptions.flatMap((subscription) =>
		PORTAL_USAGE_SUBSCRIPTION_STATUSES.has(subscription.status)
			? [
					...new Set(
						subscription.items.flatMap((item) => {
							const meterId = item.meter_id ?? item.price.meter_id;
							return meterId ? [meterId] : [];
						}),
					),
				].map((meterId) => ({
					meter_id: meterId,
					period_start: new Date(subscription.current_period_start * 1000),
					period_end: new Date(subscription.current_period_end * 1000),
					subscription_id: subscription.id,
				}))
			: [],
	);
	const usages = await internalAdapter.getMeterUsages(customer.id, periods);
	const data = periods.flatMap((period, index): CustomerPortalMeterUsage[] => {
		const found = usages[index];
		return found
			? [
					{
						object: "meter_usage",
						meter_id: found.usage.meter_id,
						meter_name: found.meter.name,
						subscription_id: period.subscription_id,
						period_start: found.usage.period_start,
						period_end: found.usage.period_end,
						measured_usage: found.usage.measured_usage,
						available_credits: found.usage.available_credits,
						billable_usage: found.usage.billable_usage,
					},
				]
			: [];
	});
	return { object: "list" as const, data, has_more: false };
};
