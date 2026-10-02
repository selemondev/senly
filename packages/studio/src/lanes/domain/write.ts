/**
 * The domain lane's writes. Every mutation runs the instance's own endpoint
 * (`senly.$api.*`), so a studio write is validated, evented, audited and
 * webhook-fanned exactly as an api one; writing through the adapter would skip
 * all four. The payload is parsed against the SDK's schema on the way in, and a
 * rejection becomes a `StudioDomainError` on the way out.
 */
import * as z from "zod";

import {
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
	priceCreateInputSchema,
	priceUpdateInputSchema,
	productCreateInputSchema,
	productUpdateInputSchema,
	subscriptionCancelInputSchema,
	subscriptionIdSchema,
	subscriptionPauseInputSchema,
	subscriptionResumeInputSchema,
	usageEventCreateInputSchema,
	TIERS_REFUSED_ARCHIVED,
	TIERS_REFUSED_UNARCHIVED,
} from "./contract";
import type {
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
} from "./contract";
import {
	StudioDomainError,
	toCheckoutSessionDomainError,
	toDomainError,
	toInvoiceDomainError,
	toMeterDomainError,
	toSubscriptionDomainError,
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

/**
 * One callable as studio invokes it: better-call's `UserInputContext` narrowed
 * to the members a studio write supplies. Structural, so an app whose
 * `@senly/core` is a different release than studio's still type-checks.
 */
export type DomainWriteCallable = (context: {
	body?: unknown;
	params?: Record<string, string>;
	headers?: Record<string, string>;
	query?: Record<string, unknown>;
}) => Promise<unknown>;

/** The slice of `senly.$api` this lane reaches. */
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
};

/**
 * A payload the SDK's schema refused, reported the way the lane already
 * reports a refused query: the first issue, with the field in front of it.
 */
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

/**
 * The route already validated its answer; the guard catches a route answering
 * something that is not a customer, which must not reach the wire as a
 * half-filled row.
 */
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

/** A delete's answer, trimmed to the wire's `{ id, deleted }`. */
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

/**
 * Create a customer. Answers the list row rather than the detail: a customer
 * one call old has no subscriptions, invoices or intents, and a detail shape
 * would have to invent three empty lists to say so.
 */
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

/**
 * Update a customer. The id is not pre-validated here: `PUT /customers/:id`
 * answers 404 for an id that resolves to nothing, and one verdict from one
 * place is what keeps studio and the api saying the same thing.
 */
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

/** Unix seconds (what the callable answers) to the wire's ISO 8601 string. */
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

/**
 * Whether the callable's answer carries every summary field. `status` and
 * `trigger` are checked as strings only: they are the route's own enum
 * values, validated by the route that produced them — the guard is for a
 * route answering something else entirely after an upgrade.
 */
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

/**
 * Maps the route-validated answer to the wire's camelCase, ISO-timestamped row,
 * because no read-side mapper runs after a write.
 */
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

/** Guards against a route answering something that is not a product. */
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

/**
 * Create a product, with its first price when the payload carries
 * `default_price_data`. A 404 here is not this product missing — nothing
 * addresses it yet — but a row the payload references (a meter), so it is
 * the payload's fault and says so in the api's words.
 */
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

/**
 * The one product update call: an edit and an archive differ only in the
 * body they send. The id is not pre-validated, for `updateCustomer`'s
 * reason: the route's 404 is the one verdict.
 */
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

/**
 * Archive or unarchive a product. The same call as {@link updateProduct};
 * a separate export because the journal names it `products.archive`.
 * Archiving also deactivates every price on the product — the SDK cascades
 * it — while unarchiving reactivates none of them.
 */
export const setProductActive = (
	api: DomainWriteCallables,
	productId: string,
	active: boolean,
): Promise<ProductSummary> => patchProduct(api, productId, { active });

/**
 * Soft-delete a product. The route refuses one with an active price (409
 * `PRODUCT_HAS_ACTIVE_PRICES`), which reaches the caller as `invalid_input`
 * in the api's words.
 */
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

/** Guards against a route answering something that is not a price. */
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

/**
 * The api's sentences do not agree on a closing full stop, and the lane
 * embeds them mid-message, so it drops whichever one is there.
 */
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

/**
 * Create a price. A graduated or volume price is created inactive and only
 * activated once its tiers are in, so no price is live without an amount. If
 * the tiers fail, the price is archived and the error says so; a failure after
 * that leaves a valid price behind and answers `partial`.
 */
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

/**
 * Update a price's `active` or `metadata`, the only two fields the api lets
 * a price change. The callable's answer is the price row alone, which
 * cannot say whether its product points at it, so the caller supplies the
 * product's default price id; the update itself never changes that.
 */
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

/**
 * Archive a price: the SDK's delete for a price, and final. The api also
 * clears it as its product's default. Archiving an archived price is the
 * route's 400, which reaches the caller as `invalid_input`.
 */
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

/** Guards against a route answering something that is not a discount. */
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

/**
 * Create a discount with its product, price and customer targets. A taken
 * code is the route's 409, which reaches the caller as `invalid_input` in
 * the api's words. `now` decides the answer's state, as on the reads.
 */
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

/**
 * Update a discount's name, description, `active` or metadata. The SDK's
 * schema drops every other field — the code and its terms are fixed once it
 * can be redeemed — so they never reach the callable. The id is not
 * pre-validated, for `updateCustomer`'s reason.
 */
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

/**
 * Who an invoice answer names: the customer row's display name, never the
 * invoice's snapshot columns, which api-created invoices leave empty.
 */
export type CustomerNameOf = (customerId: string) => Promise<string | null>;

/**
 * A read that runs after the instance already made the write failed. Its
 * error never reaches the caller, who must not take the write for failed and
 * retry it, so it goes to the connector's output instead.
 */
const logReadAfterWrite = (error: unknown): void => {
	const raw = error instanceof Error ? error.message : String(error);
	console.error(
		`studio domain lane: the write succeeded, but the read after it failed: ${raw.split("\n")[0]}`,
	);
};

/** The name an invoice answer carries after its write; null if the read fails. */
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

/** Guards against a route answering something that is not an invoice. */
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

/** Guards against a route answering something that is not an invoice line. */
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

/**
 * The invoice routes read `:id` unchecked, so a malformed id would reach a
 * uuid comparison and read as the instance failing; it gets the verdict a
 * missing invoice gets instead.
 */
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

/** Run one invoice callable and translate its refusal into the invoice codes. */
const invoiceCall = async (
	call: () => Promise<unknown>,
): Promise<SdkInvoice> => {
	try {
		return invoiceFrom(await call());
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
};

/**
 * Create a draft. The name is read before the write: once the draft exists,
 * a failed read must not look like a failed create and invite a second one.
 */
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

/**
 * Edit a draft's description, collection method or days until due. The name
 * is read after the write, when the answer says whose invoice it is.
 */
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

/**
 * One status action. The body is `{}`, never absent: finalize's route
 * validates an object (its `auto_advance`, which Studio leaves unset) and
 * the other two ignore it.
 */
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

/**
 * The item routes address a line by its own id alone, so the lane checks
 * that the line sits on the path's invoice first. Without the check, a stale
 * url would change another invoice's line.
 */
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

/**
 * The row a subscription action answers with, read after the write: none of
 * the callables name the customer or the product, and a release's cancel
 * from before it answered the whole row answers a fraction of it.
 */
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

/**
 * The row an action's own answer gives when the read after it fails: no
 * customer name, and the product named by its id, as the reads name one
 * whose row they cannot find. The plan is null when an item's price does not
 * carry one; the whole answer is null when it is not a row at all.
 */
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

/**
 * The row a subscription action answers with. A failed read cannot undo the
 * action, so the action's own answer stands in for the row; only an answer
 * too thin to be one leaves the read's error to the caller.
 */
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

/**
 * The subscription routes read `:id` unchecked, so a malformed id would reach
 * a uuid comparison and read as the instance failing; it gets the verdict a
 * missing subscription gets instead.
 */
const requireSubscriptionId = (subscriptionId: string): void => {
	if (!subscriptionIdSchema.safeParse(subscriptionId).success) {
		throw new StudioDomainError(
			"unknown_subscription",
			`"${subscriptionId}" is not a subscription id.`,
		);
	}
};

/**
 * Run one subscription callable, translate its refusal into the subscription
 * codes, and check the answer names a subscription before the row is read.
 */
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

/**
 * The credit an immediate cancel wrote, as the cancel answer carries it. An
 * SDK release from before the answer carried it leaves the field out, which
 * reads as no credit.
 */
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

/**
 * Cancel at period end or now. A period-end cancel never asks for a credit:
 * nothing of the period is left unused when it ends.
 */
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

/**
 * ACTIVE → PAUSED. No `resumes_at`: the SDK stores it but nothing resumes a
 * subscription when it passes.
 */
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

/**
 * PAUSED → ACTIVE. The rest of the period goes onto the next invoice only
 * when asked; `ALWAYS_INVOICE` is never sent, because it can charge the
 * customer at once.
 */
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

/**
 * The row a checkout session write answers with, read after the write:
 * neither callable names the customer or prices the lines.
 */
export type CheckoutSessionSummaryOf = (
	sessionId: string,
) => Promise<CheckoutSessionSummary>;

/**
 * The checkout routes read `:id` unchecked, so a malformed id gets the
 * verdict a missing session gets rather than reaching a uuid comparison.
 */
const requireCheckoutSessionId = (sessionId: string): void => {
	if (!checkoutSessionIdSchema.safeParse(sessionId).success) {
		throw new StudioDomainError(
			"unknown_checkout_session",
			`"${sessionId}" is not a checkout session id.`,
		);
	}
};

/**
 * Run one checkout callable, translate its refusal into the checkout codes,
 * and check the answer names a session before the row is read.
 */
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

/**
 * Create a payment-mode session, the only mode whose sessions can complete.
 * The form's idempotency key rides as the header, so a double submit makes
 * one session. The read after has no fallback: a retry is safe, because the
 * same key replays the same session.
 */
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

/**
 * OPEN → EXPIRED. The read after has no fallback: a retry answers
 * `checkout_session_not_open`.
 */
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

/** Run one meter or usage event callable and translate its refusal. */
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

/**
 * The meter routes read `:id` unchecked, so a malformed id gets the verdict
 * a missing meter gets rather than reaching a uuid comparison.
 */
const requireMeterId = (meterId: string): void => {
	if (!meterIdSchema.safeParse(meterId).success) {
		throw new StudioDomainError(
			"unknown_meter",
			`"${meterId}" is not a meter id.`,
		);
	}
};

/** Guards against a route answering something that is not a meter. */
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

/** Guards against a route answering something that is not a usage event. */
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

/**
 * One customer's measured, credited and billable usage over one period.
 * The bounds go as `Date`s, which the query schema's date coercion takes
 * as they are.
 */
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

/** The customer a usage event names, read by the lane. */
export type UsageCustomerOf = (
	customerId: string,
) => Promise<UsageCustomer | null>;

/**
 * Record one usage event. The SDK finds the customer by external id, so a
 * customer without one is refused here, before the call. The form's key
 * rides in the body, so a replay answers the first event. The timestamp is
 * always sent, as a `Date`: the form's, or the lane clock's.
 */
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
