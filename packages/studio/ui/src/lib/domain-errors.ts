import type { DomainErrorCode } from "../../../src/lanes/domain/contract";
import { ConnectorError } from "./connector";
import { DomainLaneError } from "./domain-client";

/**
 * What each failure the domain lane can name means, in a sentence the reader
 * can act on. Shared by the in-page `DomainErrorPanel` for a read that failed
 * and the shell's toast for a write that failed.
 */
export type LaneCopy = { title: string; body: string };

const LANE_COPY: Record<DomainErrorCode, LaneCopy> = {
	unknown_customer: {
		title: "No such customer",
		body: "This instance has no customer with that id; it may have been deleted, or belong to another environment. Check the id, or find the customer in the list.",
	},
	unknown_payment_intent: {
		title: "No such payment intent",
		body: "This instance has no payment intent with that id; it may have been deleted, or belong to another environment. Check the id, or find the payment intent in the list.",
	},
	unknown_transaction: {
		title: "No such transaction",
		body: "This instance has no transaction with that id; it may have been deleted, or belong to another environment. Check the id, or find the transaction in the list.",
	},
	unknown_event: {
		title: "No such event",
		body: "This instance has no event with that id; it may have been deleted, or belong to another environment. Check the id, or find the event in the list.",
	},
	unknown_webhook_endpoint: {
		title: "No such webhook endpoint",
		body: "This instance has no webhook endpoint with that id; it may have been deleted, or belong to another environment. Check the id, or find the endpoint in the webhooks list.",
	},
	unknown_webhook_delivery: {
		title: "No such webhook delivery",
		body: "This instance has no webhook delivery with that id; it may have been deleted, or belong to another environment. Check the id, or find the delivery in the webhooks list.",
	},
	unknown_product: {
		title: "No such product",
		body: "This instance has no product with that id; it may have been deleted, or belong to another environment. Check the id, or find the product in the list.",
	},
	unknown_price: {
		title: "No such price",
		body: "This instance has no price with that id; it may have been deleted, or belong to another environment. Check the id, or find the price in the list.",
	},
	unknown_discount: {
		title: "No such discount",
		body: "This instance has no discount with that id; it may have been deleted, or belong to another environment. Check the id, or find the discount in the list.",
	},
	unknown_invoice: {
		title: "No such invoice",
		body: "This instance has no invoice with that id; it may have been deleted, or belong to another environment. Check the id, or find the invoice in the list.",
	},
	unknown_invoice_line: {
		title: "No such invoice line",
		body: "This invoice has no line with that id; it may have been removed. The invoice has been reloaded with its current lines.",
	},
	unknown_subscription: {
		title: "No such subscription",
		body: "This instance has no subscription with that id; it may belong to another environment. Check the id, or find the subscription in the list.",
	},
	invoice_not_draft: {
		title: "This invoice is no longer a draft",
		body: "Only a draft invoice can be edited or have its lines changed, and this one has been finalized or voided. The invoice has been reloaded with its current status.",
	},
	invoice_has_no_lines: {
		title: "This invoice has no lines",
		body: "A draft needs at least one line before it can be finalized, and this one's lines were removed. The invoice has been reloaded; add a line, then finalize again.",
	},
	invoice_status_changed: {
		title: "The invoice's status changed",
		body: "Its status moved before this action reached the instance, so it no longer applies. The invoice has been reloaded with the actions it allows now.",
	},
	subscription_status_changed: {
		title: "The subscription's status changed",
		body: "Its status moved before this action reached the instance, so it no longer applies. The subscription has been reloaded with the actions it allows now.",
	},
	subscription_already_canceled: {
		title: "This subscription is already canceled",
		body: "It was canceled before this action reached the instance, so nothing else can change. The subscription has been reloaded with its current status.",
	},
	proration_credit_not_supported: {
		title: "This subscription cannot be credited",
		body: "The instance cannot credit the unused part of the period for this subscription. Untick the credit and try again.",
	},
	unknown_checkout_session: {
		title: "No such checkout session",
		body: "This instance has no checkout session with that id; it may belong to another environment. Check the id, or find the session in the list.",
	},
	checkout_session_not_open: {
		title: "This session is no longer open",
		body: "It completed or expired before this action reached the instance, so it can no longer change. The session has been reloaded with its current status.",
	},
	checkout_create_in_progress: {
		title: "This session is still being created",
		body: "The first attempt with these details is still running on the instance. Wait a moment, then submit again: the same request answers that session instead of creating a second one.",
	},
	unknown_meter: {
		title: "No such meter",
		body: "This instance has no meter with that id; it may belong to another environment. Check the id, or find the meter in the list.",
	},
	customer_has_no_external_id: {
		title: "This customer has no external ID",
		body: "Usage events find their customer by external ID. Give this customer one, or record the event for a customer that has one.",
	},
	payment_in_progress: {
		title: "A payment is in progress",
		body: "An M-Pesa payment here has not settled yet, so nothing was changed. This page has been reloaded; try again once the payment shows its result.",
	},
	domain_unavailable: {
		title: "The domain lane cannot read this instance",
		body: "The connector reached the app but could not read its Senly context. Check that the instance finished booting, then try again.",
	},
	invalid_query: {
		title: "That request does not make sense",
		body: "The lane rejected these parameters. Clearing the filter and starting from the first page usually fixes a hand-edited URL.",
	},
	read_only: {
		title: "This connector is read-only",
		body: "It was started with --read-only, so the lane answers reads and refuses every write. Restart it without the flag to make changes from Studio.",
	},
	// The lane's message policy decides which of these two the reader sees.
	// `invalid_input` always carries an actionable sentence — the lane's own
	// "<field>: <zod message>" when the payload never reached the instance, or
	// the API's own 4xx sentence when it did, which is how a duplicate email
	// arrives here reading "Customer with this email already exists". So this
	// body is a fallback that a well-behaved lane never shows.
	invalid_input: {
		title: "The lane rejected these values",
		body: "One of the fields is not something the API accepts.",
	},
	// `write_failed` is the opposite case: the instance was reached, the write
	// was refused, and the reason is not the reader's to fix. Its message is a
	// fixed sentence server-side, so there is nothing to render but this.
	write_failed: {
		title: "The write did not go through",
		body: "The instance refused this change and nothing was saved. The connector's own output carries the reason.",
	},
};

const CONNECTOR_COPY: Record<string, LaneCopy> = {
	unreachable: {
		title: "The connector stopped answering",
		body: "Nothing is listening where the pairing points. Restart the app with SENLY_STUDIO=1 and open the pairing link it prints.",
	},
	unauthorized: {
		title: "The pairing token is stale",
		body: "The connector rotates its token every run. Open the pairing link the current run printed.",
	},
	forbidden: {
		title: "This origin is not allowed",
		body: "The connector refused this page's origin. Open Studio from the URL the connector printed.",
	},
	protocol: {
		title: "Unexpected connector response",
		body: "The connector answered with something the domain lane does not understand. It is likely a version mismatch between the app's Senly and this Studio build.",
	},
};

export const explainDomainError = (error: Error): LaneCopy => {
	if (error instanceof DomainLaneError) {
		const copy = LANE_COPY[error.code];
		// A rejected body is the one case where the lane's own message beats
		// the generic sentence: it names the field, which is the whole of what
		// the reader has to fix. Every other code's message is either a fixed
		// sentence or detail that belongs in the connector's output.
		return error.code === "invalid_input"
			? { title: copy.title, body: error.message }
			: copy;
	}
	if (error instanceof ConnectorError) {
		return (
			CONNECTOR_COPY[error.kind] ?? {
				title: "The connector failed",
				body: error.message,
			}
		);
	}
	return { title: "Something went wrong", body: error.message };
};

/**
 * An invoice write refused because the invoice moved on under the page: the
 * API or another tab finalized, voided or edited it first. The page reloads
 * the invoice rather than keep a form that can only fail again. No lines
 * belongs here too: Finalize is disabled on a draft the page shows as empty.
 * So does a payment in flight, because its result can mark the invoice paid.
 */
const STALE_INVOICE_CODES: Partial<Record<DomainErrorCode, true>> = {
	invoice_has_no_lines: true,
	invoice_not_draft: true,
	invoice_status_changed: true,
	payment_in_progress: true,
	unknown_invoice_line: true,
};

export const isStaleInvoiceWrite = (error: Error): boolean =>
	error instanceof DomainLaneError && STALE_INVOICE_CODES[error.code] === true;

/**
 * A subscription action refused because the subscription moved on under the
 * page: the API, a renewal job or another tab changed its status first. A
 * payment still in flight belongs here too, because its result can change
 * the status. The page reloads it so the actions match what it allows now.
 */
const STALE_SUBSCRIPTION_CODES: Partial<Record<DomainErrorCode, true>> = {
	payment_in_progress: true,
	subscription_already_canceled: true,
	subscription_status_changed: true,
};

export const isStaleSubscriptionWrite = (error: Error): boolean =>
	error instanceof DomainLaneError &&
	STALE_SUBSCRIPTION_CODES[error.code] === true;

/**
 * An expire refused because the session left OPEN under the page: the buyer
 * paid or it expired first. The page reloads it with its current status.
 */
const STALE_CHECKOUT_SESSION_CODES: Partial<Record<DomainErrorCode, true>> = {
	checkout_session_not_open: true,
};

export const isStaleCheckoutSessionWrite = (error: Error): boolean =>
	error instanceof DomainLaneError &&
	STALE_CHECKOUT_SESSION_CODES[error.code] === true;
