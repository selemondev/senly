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
} from "./contract";
import type { CustomerDeleted, CustomerSummary } from "./contract";
import { StudioDomainError, toDomainError } from "./errors";
import { toCustomerSummary } from "./read";
import type { SdkCustomer } from "./read";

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
};

/**
 * A payload the SDK's schema refused, reported the way the lane already
 * reports a refused query: the first issue, with the field in front of it.
 */
const invalidInput = (error: z.ZodError): StudioDomainError => {
	const issue = error.issues[0];
	return new StudioDomainError(
		"invalid_input",
		issue === undefined
			? "the customer payload could not be parsed."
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

const deletedFrom = (value: unknown): CustomerDeleted => {
	if (!hasId(value)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a customer delete without an id.",
		);
	}
	return { id: value.id, deleted: true };
};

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
		);
	} catch (error) {
		throw toDomainError(error, "write_failed");
	}
};
