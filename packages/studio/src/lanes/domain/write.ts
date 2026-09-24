/**
 * The domain lane's writes.
 *
 * Every mutation runs the instance's OWN endpoint — `senly.$api.customers.*`,
 * the params-aware callable tree the http router serves — so a customer
 * created from studio is validated, evented, audited and webhook-fanned
 * exactly as one created from the api. The lane never writes through the
 * adapter: that path skips all four, and the whole reason this lane exists is
 * that studio must not be able to disagree with the api.
 *
 * What this module owns is the two edges around that call. On the way in, the
 * payload is parsed against the SDK's own schema so a bad field is named here
 * rather than reported as a failed write. On the way out, a rejection becomes
 * a `StudioDomainError` — the callable's stack never reaches the wire.
 */
import type * as z from "zod";

import {
	customerCreateInputSchema,
	customerUpdateInputSchema,
	discountCreateInputSchema,
	discountUpdateInputSchema,
	priceCreateInputSchema,
	priceUpdateInputSchema,
	productCreateInputSchema,
	productUpdateInputSchema,
	TIERS_REFUSED_ARCHIVED,
	TIERS_REFUSED_UNARCHIVED,
} from "./contract";
import type {
	CustomerDeleted,
	CustomerSummary,
	DeliveryStatus,
	DeliverySummary,
	DeliveryTrigger,
	DiscountDeleted,
	DiscountSummary,
	DomainErrorCode,
	PriceArchived,
	PriceCreateResult,
	PriceSummary,
	ProductDeleted,
	ProductSummary,
	ProductUpdateInput,
} from "./contract";
import { StudioDomainError, toDomainError } from "./errors";
import {
	eventTypeFromPayload,
	toCustomerSummary,
	toDiscountSummary,
	toPriceSummary,
	toProductSummary,
} from "./read";
import type { SdkCustomer, SdkDiscount, SdkPrice, SdkProduct } from "./read";

/**
 * One callable as studio invokes it: better-call's `UserInputContext` narrowed
 * to the two members a customer write supplies. Structural, so an app whose
 * `@senly/core` is a different release than studio's still type-checks.
 */
export type DomainWriteCallable = (context: {
	body?: unknown;
	params?: Record<string, string>;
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
 * The callable answers the value its route already validated against
 * `customerResponseSchema`, so the fields the summary reads are present. The
 * guard is for the one case that is not a customer at all — a route answering
 * something else entirely after an upgrade — which must not reach the wire as
 * a half-filled row.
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
 * `toDomainError` codes every not-found verdict `unknown_customer` —
 * customers were the whole lane when that mapping was written. A write
 * addressed to another resource re-codes it for the resource the caller
 * named; the api's own sentence, which is all the caller can act on,
 * crosses unchanged.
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
 * The callable answers the value its route already validated against the
 * version's delivery schema; this maps it to the wire's row — camelCase,
 * ISO timestamps — in one place, because no read-side mapper runs after a
 * write. Anything that is not a delivery must not reach the wire as a
 * half-filled row.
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
 * Re-queue one webhook delivery for a manual resend. The row flips back to
 * `PENDING` with `next_retry_at` now and any pending automatic retry is
 * NOT cancelled — duplicates are expected, and consumers dedupe on the
 * event's idempotency key. The id is not pre-validated here, for the same
 * reason `updateCustomer` does not: the route answers 404 for an id that
 * resolves to nothing, and one verdict from one place is what keeps studio
 * and the api saying the same thing.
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

/**
 * The callable answers the value its route already validated against
 * `productResponseSchema`; the guard is for a route answering something
 * that is not a product at all, which must not reach the wire as a
 * half-filled row.
 */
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

/** Update a product's fields, parsed against the SDK's own schema. */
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

/**
 * The callable answers the value its route already validated against
 * `priceResponseSchema`; the guard is for a route answering something that
 * is not a price at all, which must not reach the wire as a half-filled row.
 */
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
 * Create a price (spec Ruling 4). A graduated or volume price is created
 * inactive and only activated once its tier table is in, so no price is
 * ever live without the tiers that give it an amount. If the tiers fail,
 * the half-made price is archived and the tier verdict is the answer, with
 * a sentence saying what became of the price: it exists, archived, so the
 * caller must not read the failure as "nothing was saved". A failure after
 * that leaves a valid price behind and answers `partial`.
 *
 * The summary is the last price callable's own answer rather than a
 * re-read: nothing between that answer and this return changes the price
 * row, and `isDefault` is exactly whether the make-default call succeeded.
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

/**
 * The callable answers the value its route already validated against
 * `discountResponseSchema`; the guard is for a route answering something
 * that is not a discount at all, which must not reach the wire as a
 * half-filled row.
 */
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
