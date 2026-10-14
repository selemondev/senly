// Writes go through `senly.$api` so they are validated, evented, audited and webhooked like api calls.
import * as z from "zod";

import {
	benefitCreateInputSchema,
	benefitIdSchema,
	benefitProductAttachInputSchema,
	benefitTypeSchema,
	benefitUpdateInputSchema,
	checkoutSessionCreateInputSchema,
	checkoutSessionIdSchema,
	customerCreateInputSchema,
	customerUpdateInputSchema,
	discountCreateInputSchema,
	discountUpdateInputSchema,
	invoiceCreateInputSchema,
	invoiceIdSchema,
	meterCreateInputSchema,
	meterIdSchema,
	meterUpdateInputSchema,
	invoiceLineCreateInputSchema,
	invoiceLineIdSchema,
	invoiceLineUpdateInputSchema,
	invoiceUpdateInputSchema,
	paymentMethodAttachInputSchema,
	paymentMethodCreateInputSchema,
	paymentMethodIdSchema,
	paymentMethodUpdateInputSchema,
	priceCreateInputSchema,
	priceUpdateInputSchema,
	productCreateInputSchema,
	productIdSchema,
	productUpdateInputSchema,
	subscriptionCancelInputSchema,
	subscriptionIdSchema,
	subscriptionPauseInputSchema,
	subscriptionResumeInputSchema,
	usageEventCreateInputSchema,
	TIERS_REFUSED_ARCHIVED,
	testClockAdvanceInputSchema,
	testClockCreateInputSchema,
	TIERS_REFUSED_UNARCHIVED,
} from "./contract";
import type {
	BenefitDeleted,
	BenefitDetail,
	CheckoutSessionSummary,
	CustomerDeleted,
	CustomerSummary,
	DeliveryStatus,
	DeliverySummary,
	DeliveryTrigger,
	DiscountDeleted,
	DiscountSummary,
	DomainErrorCode,
	InvoiceLine,
	InvoiceLineDeleted,
	InvoiceSummary,
	MeterSummary,
	MeterUsage,
	MeterUsageQuery,
	PaymentMethodDeleted,
	PaymentMethodDetail,
	PriceArchived,
	PriceCreateResult,
	PriceSummary,
	ProductDeleted,
	ProductSummary,
	ProductUpdateInput,
	SubscriptionCancelResult,
	SubscriptionCredit,
	SubscriptionPauseInput,
	SubscriptionSummary,
	UsageEventSummary,
	TestClockDeleted,
	TestClockListQuery,
	TestClockStatus,
	TestClockSummary,
	TestClockFailure,
} from "./contract";
import {
	StudioDomainError,
	toBenefitDomainError,
	toCheckoutSessionDomainError,
	toDomainError,
	toInvoiceDomainError,
	toMeterDomainError,
	toPaymentMethodDomainError,
	toSubscriptionDomainError,
	toTestClockDomainError,
} from "./errors";
import {
	eventTypeFromPayload,
	toCustomerSummary,
	toDiscountSummary,
	toInvoiceLine,
	toInvoiceSummary,
	toMeterSummary,
	toPriceSummary,
	toProductSummary,
	toSubscriptionSummary,
	toUsageEventSummary,
} from "./read";
import type {
	SdkCustomer,
	SdkDiscount,
	SdkInvoice,
	SdkInvoiceLine,
	SdkMeter,
	SdkPrice,
	SdkProduct,
	SdkUsageEvent,
	UsageCustomer,
} from "./read";

/** Structural so an app on a different `@senly/core` release still type-checks. */
export type DomainWriteCallable = (context: {
	body?: unknown;
	params?: Record<string, string>;
	headers?: Record<string, string>;
	query?: Record<string, unknown>;
}) => Promise<unknown>;

export type DomainWriteCallables = {
	customers: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
	webhookDeliveries: {
		replay: DomainWriteCallable;
	};
	products: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		delete: DomainWriteCallable;
		benefits: {
			attach: DomainWriteCallable;
			detach: DomainWriteCallable;
		};
	};
	prices: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		archive: DomainWriteCallable;
		tiers: {
			create: DomainWriteCallable;
		};
	};
	discounts: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
	invoices: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		finalize: DomainWriteCallable;
		void: DomainWriteCallable;
		markUncollectible: DomainWriteCallable;
	};
	invoiceItems: {
		create: DomainWriteCallable;
		retrieve: DomainWriteCallable;
		update: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
	subscriptions: {
		update: DomainWriteCallable;
		cancel: DomainWriteCallable;
		pause: DomainWriteCallable;
		resume: DomainWriteCallable;
	};
	checkout: {
		sessions: {
			create: DomainWriteCallable;
			expire: DomainWriteCallable;
		};
	};
	meters: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		usage: DomainWriteCallable;
	};
	meterEvents: {
		create: DomainWriteCallable;
	};
	paymentMethods: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		attach: DomainWriteCallable;
		detach: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
	benefits: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
	/** Optional: an app on a @senly/core without test clocks has none, and Studio treats them as off. */
	testClocks?: {
		list: DomainWriteCallable;
		retrieve: DomainWriteCallable;
		create: DomainWriteCallable;
		advance: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
};

/** Reports the first schema issue with its field, like a refused query. */
export const invalidInput = (error: z.ZodError): StudioDomainError => {
	const issue = error.issues[0];
	return new StudioDomainError(
		"invalid_input",
		issue === undefined
			? "the payload could not be parsed."
			: `${issue.path.join(".") || "body"}: ${issue.message}`,
	);
};

const hasId = (value: unknown): value is { id: string } =>
	typeof value === "object" &&
	value !== null &&
	"id" in value &&
	typeof value.id === "string";

/** Keeps a route answering a non-customer from reaching the wire as a half-filled row. */
const customerFrom = (value: unknown): SdkCustomer => {
	if (!hasId(value)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a customer write with something that is not a customer.",
		);
	}
	// SAFETY: validated by the route against the version's customer response
	// schema before it was returned; `id` is checked above.
	const customer = value as unknown as SdkCustomer;
	return customer;
};

const deletedFrom = (
	value: unknown,
	resource: string,
): { id: string; deleted: true } => {
	if (!hasId(value)) {
		throw new StudioDomainError(
			"write_failed",
			`the instance answered a ${resource} delete without an id.`,
		);
	}
	return { id: value.id, deleted: true };
};

/**
 * `toDomainError` codes every not-found as `unknown_customer`; this re-codes it
 * for the resource the write addressed, keeping the api's sentence.
 */
export const recodeNotFound = (
	error: StudioDomainError,
	code: DomainErrorCode,
): StudioDomainError =>
	error.code === "unknown_customer"
		? new StudioDomainError(code, error.message)
		: error;

/** Answers the list row: a new customer has no subscriptions, invoices or intents to show. */
export const createCustomer = async (
	api: DomainWriteCallables,
	input: unknown,
): Promise<CustomerSummary> => {
	const parsed = customerCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toCustomerSummary(
			customerFrom(await api.customers.create({ body: parsed.data })),
		);
	} catch (error) {
		throw toDomainError(error, "write_failed");
	}
};

/** The id is not pre-validated so the route's 404 stays the single verdict. */
export const updateCustomer = async (
	api: DomainWriteCallables,
	customerId: string,
	input: unknown,
): Promise<CustomerSummary> => {
	const parsed = customerUpdateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toCustomerSummary(
			customerFrom(
				await api.customers.update({
					params: { id: customerId },
					body: parsed.data,
				}),
			),
		);
	} catch (error) {
		throw toDomainError(error, "write_failed");
	}
};

/** Delete a customer. The route refuses one with active subscriptions. */
export const deleteCustomer = async (
	api: DomainWriteCallables,
	customerId: string,
): Promise<CustomerDeleted> => {
	try {
		return deletedFrom(
			await api.customers.delete({ params: { id: customerId } }),
			"customer",
		);
	} catch (error) {
		throw toDomainError(error, "write_failed");
	}
};

const isoFromUnix = (seconds: number): string =>
	new Date(seconds * 1000).toISOString();

const isoFromUnixOrNull = (seconds: number | null): string | null =>
	seconds === null ? null : isoFromUnix(seconds);

/**
 * A delivery as the replay callable answers it: the SDK's snake_case row
 * with unix-second timestamps, not the wire's camelCase ISO shape.
 */
type SdkDelivery = {
	id: string;
	endpoint_id: string;
	event_id: string;
	payload: Record<string, unknown>;
	url: string;
	status: string;
	attempts: number;
	status_code: number | null;
	response_time_ms: number | null;
	delivered_at: number | null;
	next_retry_at: number | null;
	trigger: string;
	created_at: number;
};

/** `status` and `trigger` are checked only as strings because the route already validated them. */
const isDelivery = (value: unknown): value is SdkDelivery => {
	if (typeof value !== "object" || value === null) return false;
	// SAFETY: a non-null object; every member is optional and `unknown`,
	// and each read below is checked before `isDelivery` answers true.
	const row = value as Record<string, unknown>;
	return (
		typeof row.id === "string" &&
		typeof row.endpoint_id === "string" &&
		typeof row.event_id === "string" &&
		typeof row.url === "string" &&
		typeof row.status === "string" &&
		typeof row.attempts === "number" &&
		(row.status_code === null || typeof row.status_code === "number") &&
		(row.response_time_ms === null ||
			typeof row.response_time_ms === "number") &&
		(row.delivered_at === null || typeof row.delivered_at === "number") &&
		(row.next_retry_at === null || typeof row.next_retry_at === "number") &&
		typeof row.trigger === "string" &&
		typeof row.created_at === "number"
	);
};

/** No read-side mapper runs after a write, so this maps to the wire row. */
const deliveryFrom = (value: unknown): DeliverySummary => {
	if (!isDelivery(value)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a delivery retry with something that is not a delivery.",
		);
	}
	return {
		id: value.id,
		endpointId: value.endpoint_id,
		eventId: value.event_id,
		eventType: eventTypeFromPayload(value.payload),
		url: value.url,
		status: value.status as DeliveryStatus,
		attempts: value.attempts,
		statusCode: value.status_code,
		responseTimeMs: value.response_time_ms,
		deliveredAt: isoFromUnixOrNull(value.delivered_at),
		nextRetryAt: isoFromUnixOrNull(value.next_retry_at),
		trigger: value.trigger as DeliveryTrigger,
		createdAt: isoFromUnix(value.created_at),
	};
};

/**
 * Re-queue one webhook delivery for a manual resend. A pending automatic retry
 * is NOT cancelled: duplicates are expected, and consumers dedupe on the
 * event's idempotency key.
 */
export const retryWebhookDelivery = async (
	api: DomainWriteCallables,
	deliveryId: string,
): Promise<DeliverySummary> => {
	try {
		return deliveryFrom(
			await api.webhookDeliveries.replay({ params: { id: deliveryId } }),
		);
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_webhook_delivery",
		);
	}
};

const productFrom = (value: unknown): SdkProduct => {
	if (!hasId(value) || !("name" in value) || typeof value.name !== "string") {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a product write with something that is not a product.",
		);
	}
	// SAFETY: validated by the route against the version's product response
	// schema before it was returned; `id` and `name` are checked above.
	return value as unknown as SdkProduct;
};

/** A 404 here is a meter the payload named, so it is the payload's fault. */
export const createProduct = async (
	api: DomainWriteCallables,
	input: unknown,
): Promise<ProductSummary> => {
	const parsed = productCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toProductSummary(
			productFrom(await api.products.create({ body: parsed.data })),
		);
	} catch (error) {
		throw recodeNotFound(toDomainError(error, "write_failed"), "invalid_input");
	}
};

/** The id is not pre-validated so the route's 404 stays the single verdict. */
const patchProduct = async (
	api: DomainWriteCallables,
	productId: string,
	body: ProductUpdateInput,
): Promise<ProductSummary> => {
	try {
		return toProductSummary(
			productFrom(
				await api.products.update({ params: { id: productId }, body }),
			),
		);
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_product",
		);
	}
};

export const updateProduct = async (
	api: DomainWriteCallables,
	productId: string,
	patch: unknown,
): Promise<ProductSummary> => {
	const parsed = productUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);
	return patchProduct(api, productId, parsed.data);
};

/** Archiving deactivates every price on the product; unarchiving reactivates none. */
export const setProductActive = (
	api: DomainWriteCallables,
	productId: string,
	active: boolean,
): Promise<ProductSummary> => patchProduct(api, productId, { active });

/** The route's 409 for a product with an active price reaches the caller as `invalid_input`. */
export const deleteProduct = async (
	api: DomainWriteCallables,
	productId: string,
): Promise<ProductDeleted> => {
	try {
		return deletedFrom(
			await api.products.delete({ params: { id: productId } }),
			"product",
		);
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_product",
		);
	}
};

const priceFrom = (value: unknown): SdkPrice => {
	if (
		!hasId(value) ||
		!("product_id" in value) ||
		typeof value.product_id !== "string"
	) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a price write with something that is not a price.",
		);
	}
	// SAFETY: validated by the route against the version's price response
	// schema before it was returned; `id` and `product_id` are checked above.
	return value as unknown as SdkPrice;
};

/** The api's messages end inconsistently, so drop the stop before embedding one. */
const withoutStop = (text: string): string => text.replace(/[.!?]+$/, "");

/**
 * The later steps of a create run on a price that already exists, so their
 * failure is not an error: the caller must learn the price is there, or a
 * retry would make a second one.
 */
const partial = (
	priceId: string,
	failedStep: "activate" | "make_default",
	error: unknown,
): PriceCreateResult => {
	const reason = withoutStop(toDomainError(error, "write_failed").message);
	return {
		partial: {
			priceId,
			failedStep,
			message:
				failedStep === "activate"
					? `Price ${priceId} was created but is still inactive: ${reason}.`
					: `Price ${priceId} was created but isn't the default: ${reason}.`,
		},
	};
};

/** Tiered prices start inactive and activate once their tiers exist, so none goes live without an amount. */
export const createPrice = async (
	api: DomainWriteCallables,
	input: unknown,
): Promise<PriceCreateResult> => {
	const parsed = priceCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { tiers, makeDefault, ...body } = parsed.data;
	const tiered = tiers !== undefined;

	let price: SdkPrice;
	try {
		price = priceFrom(
			await api.prices.create({
				body: tiered ? { ...body, active: false } : body,
			}),
		);
	} catch (error) {
		// Nothing addresses the price yet: a 404 is a product or meter the
		// payload named, so it is the payload's fault.
		throw recodeNotFound(toDomainError(error, "write_failed"), "invalid_input");
	}
	const priceId = price.id;

	if (tiered) {
		try {
			await api.prices.tiers.create({
				params: { price_id: priceId },
				body: { tiers },
			});
		} catch (error) {
			const failure = recodeNotFound(
				toDomainError(error, "write_failed"),
				"unknown_price",
			);
			const archived = await api.prices
				.archive({ params: { id: priceId } })
				.then(
					() => true,
					() => false,
				);
			if (archived) {
				throw new StudioDomainError(
					failure.code,
					`${withoutStop(failure.message)}. ${TIERS_REFUSED_ARCHIVED}`,
				);
			}
			throw new StudioDomainError(
				failure.code,
				`${withoutStop(failure.message)}. The half-created price ${priceId} ${TIERS_REFUSED_UNARCHIVED}`,
			);
		}

		if (body.active) {
			let activated: unknown;
			try {
				activated = await api.prices.update({
					params: { id: priceId },
					body: { active: true },
				});
			} catch (error) {
				return partial(priceId, "activate", error);
			}
			price = priceFrom(activated);
		}
	}

	if (makeDefault === true) {
		try {
			await api.products.update({
				params: { id: body.product_id },
				body: { default_price: priceId },
			});
		} catch (error) {
			return partial(priceId, "make_default", error);
		}
	}

	return {
		price: toPriceSummary(price, makeDefault === true ? priceId : null),
	};
};

/** The answer can't say whether the product points at this price, so the caller supplies the default price id. */
export const updatePrice = async (
	api: DomainWriteCallables,
	priceId: string,
	patch: unknown,
	defaultPriceId: string | null,
): Promise<PriceSummary> => {
	const parsed = priceUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toPriceSummary(
			priceFrom(
				await api.prices.update({
					params: { id: priceId },
					body: parsed.data,
				}),
			),
			defaultPriceId,
		);
	} catch (error) {
		throw recodeNotFound(toDomainError(error, "write_failed"), "unknown_price");
	}
};

/** Final; the api also clears it as its product's default. */
export const archivePrice = async (
	api: DomainWriteCallables,
	priceId: string,
): Promise<PriceArchived> => {
	try {
		const { id } = deletedFrom(
			await api.prices.archive({ params: { id: priceId } }),
			"price",
		);
		return { id, archived: true };
	} catch (error) {
		throw recodeNotFound(toDomainError(error, "write_failed"), "unknown_price");
	}
};

const discountFrom = (value: unknown): SdkDiscount => {
	if (!hasId(value) || !("code" in value) || typeof value.code !== "string") {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a discount write with something that is not a discount.",
		);
	}
	// SAFETY: validated by the route against the version's discount response
	// schema before it was returned; `id` and `code` are checked above.
	return value as unknown as SdkDiscount;
};

/** `now` decides the answer's state, as on the reads. */
export const createDiscount = async (
	api: DomainWriteCallables,
	input: unknown,
	now: Date,
): Promise<DiscountSummary> => {
	const parsed = discountCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toDiscountSummary(
			discountFrom(await api.discounts.create({ body: parsed.data })),
			now,
		);
	} catch (error) {
		// Nothing addresses the discount yet: a 404 is a product, price or
		// customer the payload named, so it is the payload's fault.
		throw recodeNotFound(toDomainError(error, "write_failed"), "invalid_input");
	}
};

/** The SDK schema drops every other field because a redeemable code's terms are fixed. */
export const updateDiscount = async (
	api: DomainWriteCallables,
	discountId: string,
	patch: unknown,
	now: Date,
): Promise<DiscountSummary> => {
	const parsed = discountUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toDiscountSummary(
			discountFrom(
				await api.discounts.update({
					params: { id: discountId },
					body: parsed.data,
				}),
			),
			now,
		);
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_discount",
		);
	}
};

/** Delete a discount; the api removes its target rows with it. */
export const deleteDiscount = async (
	api: DomainWriteCallables,
	discountId: string,
): Promise<DiscountDeleted> => {
	try {
		return deletedFrom(
			await api.discounts.delete({ params: { id: discountId } }),
			"discount",
		);
	} catch (error) {
		throw recodeNotFound(
			toDomainError(error, "write_failed"),
			"unknown_discount",
		);
	}
};

/** The callables answer the bare method, so the page's detail is read after the write. */
export type PaymentMethodDetailOf = (
	paymentMethodId: string,
) => Promise<PaymentMethodDetail>;

export const ATTACH_BEFORE_DEFAULT =
	"Attach this payment method to a customer before making it the default.";

const sdkPaymentMethodSchema = z.object({
	id: z.string(),
	customer_id: z.string().nullable(),
	phone_number: z.string(),
	provider: z.string(),
	is_default: z.boolean(),
	last_used_at: z.number().nullable(),
	deleted: z.boolean(),
	deleted_at: z.number().nullable(),
	metadata: z.unknown(),
	created_at: z.number(),
	updated_at: z.number().nullable(),
});

/** Mirrors the read's derived state, so the stand-in shows the same badge the page would. */
const detailFromAnswer = (answer: unknown): PaymentMethodDetail | null => {
	const parsed = sdkPaymentMethodSchema.safeParse(answer);
	if (!parsed.success) return null;
	const method = parsed.data;
	return {
		paymentMethod: {
			id: method.id,
			state: method.deleted
				? "deleted"
				: method.customer_id === null
					? "detached"
					: method.is_default
						? "default"
						: "attached",
			provider: method.provider,
			phoneNumber: method.phone_number,
			customerId: method.customer_id,
			customerName: null,
			lastUsedAt: isoFromUnixOrNull(method.last_used_at),
			createdAt: isoFromUnix(method.created_at),
			metadata: method.metadata ?? null,
			deletedAt: isoFromUnixOrNull(method.deleted_at),
			updatedAt: isoFromUnixOrNull(method.updated_at),
		},
		subscriptions: [],
		invoices: [],
		events: [],
	};
};

/** A failed read can't undo the write, so the write's own answer stands in. */
const detailAfterWrite = async (
	detailOf: PaymentMethodDetailOf,
	answer: { id: string },
): Promise<PaymentMethodDetail> => {
	try {
		return await detailOf(answer.id);
	} catch (error) {
		const fallback = detailFromAnswer(answer);
		if (fallback === null) throw error;
		logReadAfterWrite(error);
		return fallback;
	}
};

/** The routes read `:id` unchecked, so a malformed id gets the not-found verdict instead of a uuid error. */
const requirePaymentMethodId = (paymentMethodId: string): void => {
	if (!paymentMethodIdSchema.safeParse(paymentMethodId).success) {
		throw new StudioDomainError(
			"unknown_payment_method",
			`"${paymentMethodId}" is not a payment method id.`,
		);
	}
};

/** `notFound` codes a 404 the SDK left without its own code. */
const paymentMethodCall = async (
	call: () => Promise<unknown>,
	notFound: DomainErrorCode,
): Promise<{ id: string }> => {
	let answer: unknown;
	try {
		answer = await call();
	} catch (error) {
		throw recodeNotFound(toPaymentMethodDomainError(error), notFound);
	}
	if (!hasId(answer)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a payment method write with something that is not a payment method.",
		);
	}
	return answer;
};

/** The first method a customer gets becomes its default. */
export const createPaymentMethod = async (
	api: DomainWriteCallables,
	input: unknown,
	detailOf: PaymentMethodDetailOf,
): Promise<PaymentMethodDetail> => {
	const parsed = paymentMethodCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	// Nothing addresses the method yet: a 404 is the customer the payload named.
	const answer = await paymentMethodCall(
		() => api.paymentMethods.create({ body: parsed.data }),
		"invalid_input",
	);
	return detailAfterWrite(detailOf, answer);
};

/** Metadata only: the phone number and provider are fixed once added. */
export const updatePaymentMethod = async (
	api: DomainWriteCallables,
	paymentMethodId: string,
	patch: unknown,
	detailOf: PaymentMethodDetailOf,
): Promise<PaymentMethodDetail> => {
	requirePaymentMethodId(paymentMethodId);
	const parsed = paymentMethodUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);

	const answer = await paymentMethodCall(
		() =>
			api.paymentMethods.update({
				params: { id: paymentMethodId },
				body: parsed.data,
			}),
		"unknown_payment_method",
	);
	return detailAfterWrite(detailOf, answer);
};

/** Only a detached method attaches; the customer's first method becomes its default. */
export const attachPaymentMethod = async (
	api: DomainWriteCallables,
	paymentMethodId: string,
	input: unknown,
	detailOf: PaymentMethodDetailOf,
): Promise<PaymentMethodDetail> => {
	requirePaymentMethodId(paymentMethodId);
	const parsed = paymentMethodAttachInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	const answer = await paymentMethodCall(
		() =>
			api.paymentMethods.attach({
				params: { id: paymentMethodId },
				body: parsed.data,
			}),
		"unknown_payment_method",
	);
	return detailAfterWrite(detailOf, answer);
};

/** Refused while an active subscription charges the method; detaching the default promotes the newest other method. */
export const detachPaymentMethod = async (
	api: DomainWriteCallables,
	paymentMethodId: string,
	detailOf: PaymentMethodDetailOf,
): Promise<PaymentMethodDetail> => {
	requirePaymentMethodId(paymentMethodId);
	const answer = await paymentMethodCall(
		() => api.paymentMethods.detach({ params: { id: paymentMethodId } }),
		"unknown_payment_method",
	);
	return detailAfterWrite(detailOf, answer);
};

/** The default lives on the customer, so the write goes to the customer the method is attached to. */
export const makeDefaultPaymentMethod = async (
	api: DomainWriteCallables,
	paymentMethodId: string,
	detailOf: PaymentMethodDetailOf,
): Promise<PaymentMethodDetail> => {
	requirePaymentMethodId(paymentMethodId);
	const before = await detailOf(paymentMethodId);
	const { paymentMethod } = before;
	if (paymentMethod.state === "deleted") {
		throw new StudioDomainError(
			"unknown_payment_method",
			"This payment method is deleted.",
		);
	}
	if (paymentMethod.customerId === null) {
		throw new StudioDomainError("invalid_input", ATTACH_BEFORE_DEFAULT);
	}

	try {
		await api.customers.update({
			params: { id: paymentMethod.customerId },
			body: { default_payment_method: paymentMethodId },
		});
	} catch (error) {
		const translated = toDomainError(error, "write_failed");
		// Core throws a bare "Payment method not found" when the method left the customer after the read above.
		throw /^payment method/i.test(translated.message)
			? recodeNotFound(translated, "unknown_payment_method")
			: translated;
	}
	try {
		return await detailOf(paymentMethodId);
	} catch (error) {
		logReadAfterWrite(error);
		return { ...before, paymentMethod: { ...paymentMethod, state: "default" } };
	}
};

/** A soft delete, refused until the method is detached. */
export const deletePaymentMethod = async (
	api: DomainWriteCallables,
	paymentMethodId: string,
): Promise<PaymentMethodDeleted> => {
	requirePaymentMethodId(paymentMethodId);
	const answer = await paymentMethodCall(
		() => api.paymentMethods.delete({ params: { id: paymentMethodId } }),
		"unknown_payment_method",
	);
	return { id: answer.id, deleted: true };
};

/** The callables answer the bare benefit, so the page's detail is read after the write. */
export type BenefitDetailOf = (benefitId: string) => Promise<BenefitDetail>;

const sdkBenefitSchema = z.object({
	id: z.string(),
	type: benefitTypeSchema,
	name: z.string(),
	slug: z.string(),
	description: z.string().nullable(),
	properties: z.unknown(),
	active: z.boolean(),
	metadata: z.unknown(),
	created_at: z.number(),
	updated_at: z.number().nullable(),
});

/** Counts and related rows are unknown from the answer alone, so the stand-in shows none. */
const benefitDetailFromAnswer = (answer: unknown): BenefitDetail | null => {
	const parsed = sdkBenefitSchema.safeParse(answer);
	if (!parsed.success) return null;
	const benefit = parsed.data;
	return {
		benefit: {
			id: benefit.id,
			name: benefit.name,
			slug: benefit.slug,
			type: benefit.type,
			state: benefit.active ? "active" : "inactive",
			description: benefit.description,
			productCount: 0,
			grantedCount: 0,
			createdAt: isoFromUnix(benefit.created_at),
			properties: benefit.properties ?? {},
			metadata: benefit.metadata ?? null,
			updatedAt: isoFromUnixOrNull(benefit.updated_at),
			deletedAt: null,
		},
		products: [],
		grantCounts: { PENDING: 0, GRANTED: 0, FAILED: 0, REVOKED: 0 },
		grants: [],
		files: [],
		events: [],
	};
};

/** A failed read can't undo the write, so the benefit in the write's answer stands in. */
const benefitDetailAfterWrite = async (
	detailOf: BenefitDetailOf,
	benefitId: string,
	answered: unknown,
): Promise<BenefitDetail> => {
	try {
		return await detailOf(benefitId);
	} catch (error) {
		const fallback = benefitDetailFromAnswer(answered);
		if (fallback === null) throw error;
		logReadAfterWrite(error);
		return fallback;
	}
};

/** The routes read `:id` unchecked, so a malformed id gets the not-found verdict instead of a uuid error. */
const requireBenefitId = (benefitId: string): void => {
	if (!benefitIdSchema.safeParse(benefitId).success) {
		throw new StudioDomainError(
			"unknown_benefit",
			`"${benefitId}" is not a benefit id.`,
		);
	}
};

/** `notFound` codes a 404 the SDK left without its own code. */
const benefitCall = async (
	call: () => Promise<unknown>,
	notFound: DomainErrorCode,
): Promise<unknown> => {
	try {
		return await call();
	} catch (error) {
		throw recodeNotFound(toBenefitDomainError(error), notFound);
	}
};

const benefitFrom = (answer: unknown): { id: string } => {
	if (!hasId(answer)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a benefit write with something that is not a benefit.",
		);
	}
	return answer;
};

/** The type is fixed once created; the SDK schema checks each type's properties. */
export const createBenefit = async (
	api: DomainWriteCallables,
	input: unknown,
	detailOf: BenefitDetailOf,
): Promise<BenefitDetail> => {
	const parsed = benefitCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	// Nothing addresses the benefit yet, so a 404 is the payload's fault.
	const answer = benefitFrom(
		await benefitCall(
			() => api.benefits.create({ body: parsed.data }),
			"invalid_input",
		),
	);
	return benefitDetailAfterWrite(detailOf, answer.id, answer);
};

/** Name, description, properties, active and metadata; the type and slug are refused. */
export const updateBenefit = async (
	api: DomainWriteCallables,
	benefitId: string,
	patch: unknown,
	detailOf: BenefitDetailOf,
): Promise<BenefitDetail> => {
	requireBenefitId(benefitId);
	const parsed = benefitUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);

	const answer = benefitFrom(
		await benefitCall(
			() =>
				api.benefits.update({ params: { id: benefitId }, body: parsed.data }),
			"unknown_benefit",
		),
	);
	return benefitDetailAfterWrite(detailOf, answer.id, answer);
};

/** A soft delete, refused while any customer holds a granted grant. */
export const deleteBenefit = async (
	api: DomainWriteCallables,
	benefitId: string,
): Promise<BenefitDeleted> => {
	requireBenefitId(benefitId);
	const answer = await benefitCall(
		() => api.benefits.delete({ params: { id: benefitId } }),
		"unknown_benefit",
	);
	return deletedFrom(answer, "benefit");
};

/** Customers who buy the product from now on get the benefit; existing grants are untouched. */
export const attachBenefitProduct = async (
	api: DomainWriteCallables,
	benefitId: string,
	input: unknown,
	detailOf: BenefitDetailOf,
): Promise<BenefitDetail> => {
	requireBenefitId(benefitId);
	const parsed = benefitProductAttachInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	const answer = await benefitCall(
		() =>
			api.products.benefits.attach({
				params: { id: parsed.data.productId },
				body: { benefit_id: benefitId },
			}),
		"unknown_benefit",
	);
	const embedded =
		typeof answer === "object" && answer !== null && "benefit" in answer
			? answer.benefit
			: null;
	return benefitDetailAfterWrite(detailOf, benefitId, embedded);
};

/** Existing grants stay; only later purchases of the product stop granting the benefit. */
export const detachBenefitProduct = async (
	api: DomainWriteCallables,
	benefitId: string,
	productId: string,
	detailOf: BenefitDetailOf,
): Promise<BenefitDetail> => {
	requireBenefitId(benefitId);
	if (!productIdSchema.safeParse(productId).success) {
		throw new StudioDomainError(
			"invalid_input",
			`"${productId}" is not a product id.`,
		);
	}

	await benefitCall(
		() =>
			api.products.benefits.detach({
				params: { id: productId, benefitId },
			}),
		"unknown_benefit",
	);
	// The answer carries no benefit, so a failed read has nothing to stand in.
	return detailOf(benefitId);
};

/**
 * Who an invoice answer names: the customer row's display name, never the
 * invoice's snapshot columns, which api-created invoices leave empty.
 */
export type CustomerNameOf = (customerId: string) => Promise<string | null>;

/** The write already happened, so a failed read is logged, not thrown, to avoid a retry. */
const logReadAfterWrite = (error: unknown): void => {
	const raw = error instanceof Error ? error.message : String(error);
	console.error(
		`studio domain lane: the write succeeded, but the read after it failed: ${raw.split("\n")[0]}`,
	);
};

const nameAfterWrite = async (
	nameOf: CustomerNameOf,
	customerId: string,
): Promise<string | null> => {
	try {
		return await nameOf(customerId);
	} catch (error) {
		logReadAfterWrite(error);
		return null;
	}
};

const invoiceFrom = (value: unknown): SdkInvoice => {
	if (
		!hasId(value) ||
		!("number" in value) ||
		typeof value.number !== "string"
	) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered an invoice write with something that is not an invoice.",
		);
	}
	// SAFETY: validated by the route against the version's invoice response
	// schema before it was returned; `id` and `number` are checked above.
	return value as unknown as SdkInvoice;
};

const invoiceLineFrom = (value: unknown): SdkInvoiceLine => {
	if (
		!hasId(value) ||
		!("invoice_id" in value) ||
		typeof value.invoice_id !== "string"
	) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered an invoice line write with something that is not a line.",
		);
	}
	// SAFETY: validated by the route against the version's invoice item
	// response schema; `id` and `invoice_id` are checked above.
	return value as unknown as SdkInvoiceLine;
};

/** The routes read `:id` unchecked, so a malformed id gets the not-found verdict instead of a uuid error. */
const requireInvoiceId = (invoiceId: string): void => {
	if (!invoiceIdSchema.safeParse(invoiceId).success) {
		throw new StudioDomainError(
			"unknown_invoice",
			`"${invoiceId}" is not an invoice id.`,
		);
	}
};

const requireLineId = (lineId: string): void => {
	if (!invoiceLineIdSchema.safeParse(lineId).success) {
		throw new StudioDomainError(
			"unknown_invoice_line",
			`"${lineId}" is not an invoice line id.`,
		);
	}
};

const invoiceCall = async (
	call: () => Promise<unknown>,
): Promise<SdkInvoice> => {
	try {
		return invoiceFrom(await call());
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
};

/** The name is read first so a failed read can't look like a failed create. */
export const createInvoice = async (
	api: DomainWriteCallables,
	input: unknown,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> => {
	const parsed = invoiceCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	const customerName = await nameOf(parsed.data.customer_id);
	try {
		return toInvoiceSummary(
			invoiceFrom(await api.invoices.create({ body: parsed.data })),
			customerName,
		);
	} catch (error) {
		// Nothing addresses the invoice yet: a 404 is the customer or the
		// subscription the payload named.
		throw recodeNotFound(toInvoiceDomainError(error), "invalid_input");
	}
};

export const updateInvoice = async (
	api: DomainWriteCallables,
	invoiceId: string,
	patch: unknown,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> => {
	requireInvoiceId(invoiceId);
	const parsed = invoiceUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);

	const invoice = await invoiceCall(() =>
		api.invoices.update({ params: { id: invoiceId }, body: parsed.data }),
	);
	return toInvoiceSummary(
		invoice,
		await nameAfterWrite(nameOf, invoice.customer_id),
	);
};

/** The body is `{}` because finalize's route validates an object. */
const invoiceAction = async (
	callable: DomainWriteCallable,
	invoiceId: string,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> => {
	requireInvoiceId(invoiceId);
	const invoice = await invoiceCall(() =>
		callable({ params: { id: invoiceId }, body: {} }),
	);
	return toInvoiceSummary(
		invoice,
		await nameAfterWrite(nameOf, invoice.customer_id),
	);
};

/** DRAFT → OPEN. An empty draft is `invoice_has_no_lines`. */
export const finalizeInvoice = (
	api: DomainWriteCallables,
	invoiceId: string,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> =>
	invoiceAction(api.invoices.finalize, invoiceId, nameOf);

/** DRAFT or OPEN → VOID, final. */
export const voidInvoice = (
	api: DomainWriteCallables,
	invoiceId: string,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> =>
	invoiceAction(api.invoices.void, invoiceId, nameOf);

/** OPEN → UNCOLLECTIBLE, final. */
export const markInvoiceUncollectible = (
	api: DomainWriteCallables,
	invoiceId: string,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> =>
	invoiceAction(api.invoices.markUncollectible, invoiceId, nameOf);

/** Add a line to a draft. The path's invoice id wins over any in the body. */
export const createInvoiceLine = async (
	api: DomainWriteCallables,
	invoiceId: string,
	input: unknown,
): Promise<InvoiceLine> => {
	requireInvoiceId(invoiceId);
	const parsed = invoiceLineCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toInvoiceLine(
			invoiceLineFrom(
				await api.invoiceItems.create({
					body: { ...parsed.data, invoice_id: invoiceId },
				}),
			),
		);
	} catch (error) {
		// The item route reports a missing invoice with its item code.
		throw toInvoiceDomainError(error, {
			INVOICE_ITEM_NOT_FOUND: "unknown_invoice",
		});
	}
};

/** Item routes address a line by id alone, so check it belongs to the path's invoice. */
const requireLineOnInvoice = async (
	api: DomainWriteCallables,
	invoiceId: string,
	lineId: string,
): Promise<void> => {
	let line: SdkInvoiceLine;
	try {
		line = invoiceLineFrom(
			await api.invoiceItems.retrieve({ params: { id: lineId } }),
		);
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
	if (line.invoice_id.toLowerCase() !== invoiceId.toLowerCase()) {
		throw new StudioDomainError(
			"unknown_invoice_line",
			`invoice "${invoiceId}" has no line "${lineId}".`,
		);
	}
};

/** Change a draft's line; the SDK re-taxes it and re-totals the invoice. */
export const updateInvoiceLine = async (
	api: DomainWriteCallables,
	invoiceId: string,
	lineId: string,
	patch: unknown,
): Promise<InvoiceLine> => {
	requireInvoiceId(invoiceId);
	requireLineId(lineId);
	const parsed = invoiceLineUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);
	await requireLineOnInvoice(api, invoiceId, lineId);

	try {
		return toInvoiceLine(
			invoiceLineFrom(
				await api.invoiceItems.update({
					params: { id: lineId },
					body: parsed.data,
				}),
			),
		);
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
};

/** Remove a draft's line; the SDK re-totals the invoice. */
export const deleteInvoiceLine = async (
	api: DomainWriteCallables,
	invoiceId: string,
	lineId: string,
): Promise<InvoiceLineDeleted> => {
	requireInvoiceId(invoiceId);
	requireLineId(lineId);
	await requireLineOnInvoice(api, invoiceId, lineId);

	try {
		return deletedFrom(
			await api.invoiceItems.delete({ params: { id: lineId } }),
			"invoice line",
		);
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
};

/** The callables don't name the customer or product, so the row is read after the write. */
export type SubscriptionSummaryOf = (
	subscriptionId: string,
) => Promise<SubscriptionSummary>;

const sdkSubscriptionRowSchema = z.object({
	id: z.string(),
	customer_id: z.string(),
	status: z.string(),
	items: z.array(z.unknown()),
	collection_method: z.string(),
	cancel_at_period_end: z.boolean(),
	canceled_at: z.number().nullable(),
	current_period_start: z.number(),
	current_period_end: z.number(),
	trial_end: z.number().nullable(),
	created_at: z.number(),
});

const sdkSubscriptionItemSchema = z.object({
	id: z.string(),
	created_at: z.number(),
	quantity: z.number(),
	price: z.object({
		product_id: z.string(),
		type: z.string(),
		unit_amount: z.number().nullable(),
		currency: z.string(),
		billing_interval: z.string().nullable(),
		billing_interval_count: z.number().nullable(),
	}),
});

const summaryFromAnswer = (answer: unknown): SubscriptionSummary | null => {
	const row = sdkSubscriptionRowSchema.safeParse(answer);
	if (!row.success) return null;
	const items = z.array(sdkSubscriptionItemSchema).safeParse(row.data.items);
	return toSubscriptionSummary(
		{ ...row.data, items: items.success ? items.data : [] },
		null,
		new Map(),
	);
};

/** A failed read can't undo the action, so the action's own answer stands in. */
const summaryAfterWrite = async (
	summaryOf: SubscriptionSummaryOf,
	subscriptionId: string,
	answer: { id: string },
): Promise<SubscriptionSummary> => {
	try {
		return await summaryOf(subscriptionId);
	} catch (error) {
		const fallback = summaryFromAnswer(answer);
		if (fallback === null) throw error;
		logReadAfterWrite(error);
		return fallback;
	}
};

/** The routes read `:id` unchecked, so a malformed id gets the not-found verdict instead of a uuid error. */
const requireSubscriptionId = (subscriptionId: string): void => {
	if (!subscriptionIdSchema.safeParse(subscriptionId).success) {
		throw new StudioDomainError(
			"unknown_subscription",
			`"${subscriptionId}" is not a subscription id.`,
		);
	}
};

const subscriptionCall = async (
	call: () => Promise<unknown>,
): Promise<{ id: string }> => {
	let answer: unknown;
	try {
		answer = await call();
	} catch (error) {
		throw toSubscriptionDomainError(error);
	}
	if (!hasId(answer)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a subscription action with something that is not a subscription.",
		);
	}
	return answer;
};

/** Older SDK releases omit the credit, which reads as none. */
type SdkProrationCredit = {
	invoice_id: string;
	invoice_number: string | null;
	amount: number;
	currency: string;
};

const creditFrom = (answer: {
	proration_credit?: SdkProrationCredit | null;
}): SubscriptionCredit | null => {
	const credit = answer.proration_credit;
	return credit === undefined || credit === null
		? null
		: {
				invoiceId: credit.invoice_id,
				invoiceNumber: credit.invoice_number,
				amount: credit.amount,
				currency: credit.currency,
			};
};

/** A period-end cancel never credits: no part of the period is left unused. */
export const cancelSubscription = async (
	api: DomainWriteCallables,
	subscriptionId: string,
	input: unknown,
	summaryOf: SubscriptionSummaryOf,
): Promise<SubscriptionCancelResult> => {
	requireSubscriptionId(subscriptionId);
	const parsed = subscriptionCancelInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { atPeriodEnd, prorate } = parsed.data;

	const answer = await subscriptionCall(() =>
		api.subscriptions.cancel({
			params: { id: subscriptionId },
			body: {
				cancel_at_period_end: atPeriodEnd,
				prorate: atPeriodEnd ? false : prorate,
			},
		}),
	);
	return {
		subscription: await summaryAfterWrite(summaryOf, subscriptionId, answer),
		// SAFETY: validated by the route against the version's cancel response
		// schema, which types `proration_credit` as the credit or null.
		credit: creditFrom(
			answer as { proration_credit?: SdkProrationCredit | null },
		),
	};
};

/** Clear a scheduled cancel through the update route, and change nothing else. */
export const keepSubscription = async (
	api: DomainWriteCallables,
	subscriptionId: string,
	summaryOf: SubscriptionSummaryOf,
): Promise<SubscriptionSummary> => {
	requireSubscriptionId(subscriptionId);
	const answer = await subscriptionCall(() =>
		api.subscriptions.update({
			params: { id: subscriptionId },
			body: { cancel_at_period_end: false },
		}),
	);
	return summaryAfterWrite(summaryOf, subscriptionId, answer);
};

const PAUSE_BEHAVIOR: Record<SubscriptionPauseInput["invoices"], string> = {
	draft: "KEEP_AS_DRAFT",
	void: "VOID",
	uncollectible: "MARK_UNCOLLECTIBLE",
};

/** No `resumes_at`: the SDK stores it but nothing acts on it. */
export const pauseSubscription = async (
	api: DomainWriteCallables,
	subscriptionId: string,
	input: unknown,
	summaryOf: SubscriptionSummaryOf,
): Promise<SubscriptionSummary> => {
	requireSubscriptionId(subscriptionId);
	const parsed = subscriptionPauseInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	const answer = await subscriptionCall(() =>
		api.subscriptions.pause({
			params: { id: subscriptionId },
			body: { pause_behavior: PAUSE_BEHAVIOR[parsed.data.invoices] },
		}),
	);
	return summaryAfterWrite(summaryOf, subscriptionId, answer);
};

/** `ALWAYS_INVOICE` is never sent because it can charge the customer at once. */
export const resumeSubscription = async (
	api: DomainWriteCallables,
	subscriptionId: string,
	input: unknown,
	summaryOf: SubscriptionSummaryOf,
): Promise<SubscriptionSummary> => {
	requireSubscriptionId(subscriptionId);
	const parsed = subscriptionResumeInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	const answer = await subscriptionCall(() =>
		api.subscriptions.resume({
			params: { id: subscriptionId },
			body: parsed.data.billRestOfPeriod
				? { proration_behavior: "CREATE_PRORATIONS" }
				: {},
		}),
	);
	return summaryAfterWrite(summaryOf, subscriptionId, answer);
};

/** Neither callable names the customer or prices the lines, so the row is read after the write. */
export type CheckoutSessionSummaryOf = (
	sessionId: string,
) => Promise<CheckoutSessionSummary>;

/** The routes read `:id` unchecked, so a malformed id gets the not-found verdict instead of a uuid error. */
const requireCheckoutSessionId = (sessionId: string): void => {
	if (!checkoutSessionIdSchema.safeParse(sessionId).success) {
		throw new StudioDomainError(
			"unknown_checkout_session",
			`"${sessionId}" is not a checkout session id.`,
		);
	}
};

const checkoutCall = async (
	call: () => Promise<unknown>,
): Promise<{ id: string }> => {
	let answer: unknown;
	try {
		answer = await call();
	} catch (error) {
		throw toCheckoutSessionDomainError(error);
	}
	if (!hasId(answer)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a checkout session write with something that is not a checkout session.",
		);
	}
	return answer;
};

/** Only payment-mode sessions can complete; the idempotency key makes a retry replay the same session. */
export const createCheckoutSession = async (
	api: DomainWriteCallables,
	input: unknown,
	summaryOf: CheckoutSessionSummaryOf,
): Promise<CheckoutSessionSummary> => {
	const parsed = checkoutSessionCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { customerId, lineItems, successPath, cancelPath, linkBaseUrl } =
		parsed.data;

	const answer = await checkoutCall(() =>
		api.checkout.sessions.create({
			body: {
				mode: "PAYMENT",
				customer_id: customerId,
				line_items: lineItems.map((line) => ({
					price_id: line.priceId,
					quantity: line.quantity,
				})),
				success_url: successPath,
				cancel_url: cancelPath,
				...(linkBaseUrl === undefined
					? {}
					: { checkout: { base_url: linkBaseUrl } }),
			},
			headers: { "idempotency-key": parsed.data.idempotencyKey },
		}),
	);
	return summaryOf(answer.id);
};

/** No fallback read: a retry answers `checkout_session_not_open`. */
export const expireCheckoutSession = async (
	api: DomainWriteCallables,
	sessionId: string,
	summaryOf: CheckoutSessionSummaryOf,
): Promise<CheckoutSessionSummary> => {
	requireCheckoutSessionId(sessionId);
	const answer = await checkoutCall(() =>
		api.checkout.sessions.expire({ params: { id: sessionId } }),
	);
	return summaryOf(answer.id);
};

const meterCall = async (
	call: () => Promise<unknown>,
	fallback: "domain_unavailable" | "write_failed" = "write_failed",
): Promise<unknown> => {
	try {
		return await call();
	} catch (error) {
		throw toMeterDomainError(error, fallback);
	}
};

/** The routes read `:id` unchecked, so a malformed id gets the not-found verdict instead of a uuid error. */
const requireMeterId = (meterId: string): void => {
	if (!meterIdSchema.safeParse(meterId).success) {
		throw new StudioDomainError(
			"unknown_meter",
			`"${meterId}" is not a meter id.`,
		);
	}
};

const meterFrom = (value: unknown): SdkMeter => {
	if (
		!hasId(value) ||
		!("event_name" in value) ||
		typeof value.event_name !== "string"
	) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a meter write with something that is not a meter.",
		);
	}
	// SAFETY: validated by the route against the version's meter response
	// schema before it was returned; `id` and `event_name` are checked above.
	return value as unknown as SdkMeter;
};

const usageEventFrom = (value: unknown): SdkUsageEvent => {
	if (
		!hasId(value) ||
		!("external_customer_id" in value) ||
		typeof value.external_customer_id !== "string"
	) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a usage event write with something that is not a usage event.",
		);
	}
	// SAFETY: validated by the route against the version's meter event
	// response schema; `id` and `external_customer_id` are checked above.
	return value as unknown as SdkUsageEvent;
};

const sdkMeterUsageSchema = z.object({
	meter_id: z.string(),
	customer_id: z.string(),
	period_start: z.number(),
	period_end: z.number(),
	measured_usage: z.number(),
	available_credits: z.number(),
	billable_usage: z.number(),
});

/** Create a meter with no filter. Its answer is the whole meter, so no read follows. */
export const createMeter = async (
	api: DomainWriteCallables,
	input: unknown,
): Promise<MeterSummary> => {
	const parsed = meterCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { name, slug, eventName, aggregation, aggregationProperty } =
		parsed.data;
	const answer = await meterCall(() =>
		api.meters.create({
			body: {
				name,
				slug,
				event_name: eventName,
				aggregation,
				...(aggregationProperty === undefined
					? {}
					: { aggregation_property: aggregationProperty }),
			},
		}),
	);
	return toMeterSummary(meterFrom(answer));
};

/** Rename, retire or reactivate a meter; nothing else is sent. */
export const updateMeter = async (
	api: DomainWriteCallables,
	meterId: string,
	patch: unknown,
): Promise<MeterSummary> => {
	requireMeterId(meterId);
	const parsed = meterUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { name, active } = parsed.data;
	const answer = await meterCall(() =>
		api.meters.update({
			params: { id: meterId },
			body: {
				...(name === undefined ? {} : { name }),
				...(active === undefined ? {} : { active }),
			},
		}),
	);
	return toMeterSummary(meterFrom(answer));
};

export const meterUsage = async (
	api: DomainWriteCallables,
	meterId: string,
	query: MeterUsageQuery,
): Promise<MeterUsage> => {
	requireMeterId(meterId);
	const answer = sdkMeterUsageSchema.safeParse(
		await meterCall(
			() =>
				api.meters.usage({
					params: { id: meterId },
					query: {
						customer_id: query.customer,
						period_start: new Date(query.start),
						period_end: new Date(query.end),
					},
				}),
			"domain_unavailable",
		),
	);
	if (!answer.success) {
		throw new StudioDomainError(
			"domain_unavailable",
			"the instance answered a usage read with something that is not usage.",
		);
	}
	const usage = answer.data;
	return {
		meterId: usage.meter_id,
		customerId: usage.customer_id,
		periodStart: isoFromUnix(usage.period_start),
		periodEnd: isoFromUnix(usage.period_end),
		measured: usage.measured_usage,
		credited: usage.available_credits,
		billable: usage.billable_usage,
	};
};

export type UsageCustomerOf = (
	customerId: string,
) => Promise<UsageCustomer | null>;

/** The SDK finds customers by external id, so one without it is refused before the call. */
export const createUsageEvent = async (
	api: DomainWriteCallables,
	input: unknown,
	customerOf: UsageCustomerOf,
	now: Date,
): Promise<UsageEventSummary> => {
	const parsed = usageEventCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { customerId, eventName, properties, timestamp, idempotencyKey } =
		parsed.data;

	const customer = await customerOf(customerId);
	if (customer === null) {
		throw new StudioDomainError(
			"invalid_input",
			`customerId: no customer "${customerId}" on this instance.`,
		);
	}
	const externalId = customer.externalId;
	if (externalId === null || externalId === "") {
		throw new StudioDomainError(
			"customer_has_no_external_id",
			`customer "${customerId}" has no external id, and a usage event finds its customer by it.`,
		);
	}
	const answer = await meterCall(() =>
		api.meterEvents.create({
			body: {
				external_customer_id: externalId,
				event_name: eventName,
				properties,
				idempotency_key: idempotencyKey,
				timestamp: timestamp === undefined ? now : new Date(timestamp),
			},
		}),
	);
	return toUsageEventSummary(usageEventFrom(answer), customer.name);
};

/** A test clock as the API answers it: unix seconds, UPPER_SNAKE status. */
export type SdkTestClock = {
	id: string;
	name: string;
	frozen_time: number;
	status: string;
	advance_target: number | null;
	failure: TestClockFailure | null;
	created_at: number;
};

const testClocksOf = (
	api: DomainWriteCallables,
): NonNullable<DomainWriteCallables["testClocks"]> => {
	if (api.testClocks === undefined) {
		throw new StudioDomainError(
			"test_clocks_disabled",
			"This app's @senly/core has no test clocks. Upgrade it and set `testClocks: true` in createSenly to use them.",
		);
	}
	return api.testClocks;
};

const testClockFrom = (value: unknown): SdkTestClock => {
	if (
		!hasId(value) ||
		!("frozen_time" in value) ||
		typeof value.frozen_time !== "number"
	) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a test clock call with something that is not a test clock.",
		);
	}
	// SAFETY: validated by the route against the version's test clock response
	// schema before it was returned; `id` and `frozen_time` are checked above.
	return value as unknown as SdkTestClock;
};

export const toTestClockSummary = (clock: SdkTestClock): TestClockSummary => ({
	id: clock.id,
	name: clock.name,
	frozenTime: isoFromUnix(clock.frozen_time),
	// SAFETY: a `test_clock_status` enum label; the column constrains it.
	status: clock.status as TestClockStatus,
	advanceTarget: isoFromUnixOrNull(clock.advance_target),
	failure: clock.failure,
	createdAt: isoFromUnix(clock.created_at),
});

/** Answers the API's page; the lane adds each clock's customer count. */
export const listTestClocks = async (
	api: DomainWriteCallables,
	query: TestClockListQuery,
): Promise<{ data: TestClockSummary[]; hasMore: boolean }> => {
	const testClocks = testClocksOf(api);
	try {
		const page = await testClocks.list({
			query:
				query.startingAfter === undefined
					? { limit: query.limit }
					: { limit: query.limit, starting_after: query.startingAfter },
		});
		if (
			typeof page !== "object" ||
			page === null ||
			!("data" in page) ||
			!Array.isArray(page.data)
		) {
			throw new StudioDomainError(
				"domain_unavailable",
				"the instance answered the test clock list with something that is not a list.",
			);
		}
		return {
			data: page.data.map((clock: unknown) =>
				toTestClockSummary(testClockFrom(clock)),
			),
			hasMore: "has_more" in page && page.has_more === true,
		};
	} catch (error) {
		throw toTestClockDomainError(error, "domain_unavailable");
	}
};

export const retrieveTestClock = async (
	api: DomainWriteCallables,
	testClockId: string,
): Promise<TestClockSummary> => {
	const testClocks = testClocksOf(api);
	try {
		return toTestClockSummary(
			testClockFrom(await testClocks.retrieve({ params: { id: testClockId } })),
		);
	} catch (error) {
		throw toTestClockDomainError(error, "domain_unavailable");
	}
};

export const createTestClock = async (
	api: DomainWriteCallables,
	input: unknown,
): Promise<TestClockSummary> => {
	const testClocks = testClocksOf(api);
	const parsed = testClockCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toTestClockSummary(
			testClockFrom(
				await testClocks.create({
					body: {
						name: parsed.data.name,
						frozen_time: Math.floor(Date.parse(parsed.data.frozenTime) / 1000),
					},
				}),
			),
		);
	} catch (error) {
		throw toTestClockDomainError(error);
	}
};

/** Answers the clock as `ADVANCING`; the advance itself runs on the worker. */
export const advanceTestClock = async (
	api: DomainWriteCallables,
	testClockId: string,
	input: unknown,
): Promise<TestClockSummary> => {
	const testClocks = testClocksOf(api);
	const parsed = testClockAdvanceInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toTestClockSummary(
			testClockFrom(
				await testClocks.advance({
					params: { id: testClockId },
					body: { to: Math.floor(Date.parse(parsed.data.to) / 1000) },
				}),
			),
		);
	} catch (error) {
		throw toTestClockDomainError(error);
	}
};

/** The API soft-deletes the clock's customers with it and refuses while it advances. */
export const deleteTestClock = async (
	api: DomainWriteCallables,
	testClockId: string,
): Promise<TestClockDeleted> => {
	const testClocks = testClocksOf(api);
	try {
		return deletedFrom(
			await testClocks.delete({ params: { id: testClockId } }),
			"test clock",
		);
	} catch (error) {
		throw toTestClockDomainError(error);
	}
};
