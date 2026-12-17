import { createHash } from "node:crypto";

import {
	CollectionMethod,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import * as z from "zod";

import { stripPrefix } from "@/core/db/utils";
import { currencySupportsPushPrompt } from "@/core/providers/catalog";
import type { InvoiceResponse } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";

// The delivery log already has event ownership, uniqueness and claim leases.
// "!" cannot occur in an application plugin ID.
export const COLLECTION_OWNER = "!senly/collection";
export const COLLECTION_HOOK = "invoice.first_charge";
export const REMINDER_HOOK = "invoice.renewal_reminder";
export const HELD_CHARGE_HOOK = "subscription.held_charge";

// A resume can release several invoices. The delivery owner identifies one
// invoice and the exact billing terms and attempt observed under the lock.
export const heldChargeKey = async (
	store: InternalAdapter,
	invoice: InvoiceResponse,
) => {
	const attempts = invoice.payment_intent_id
		? await store.findLatestPaymentAttempts([invoice.payment_intent_id])
		: null;
	const terms = JSON.stringify([
		invoice.subscription_id,
		invoice.customer_id,
		invoice.currency,
		invoice.amount_due,
		invoice.collection_method,
		invoice.auto_advance,
		invoice.status,
		invoice.attempt_count,
		invoice.payment_method_id,
		invoice.payment_intent_id,
		attempts?.values().next().value?.id ?? null,
	]);
	return `${COLLECTION_OWNER}/${stripPrefix(invoice.id)}/${createHash("sha256").update(terms).digest("hex")}`;
};

const terms = z.object({
	id: z.string(),
	customer_id: z.string(),
	currency: z.string(),
	amount_due: z.number().int().positive(),
	auto_advance: z.literal(true),
	collection_method: z.literal(CollectionMethod.SEND_INVOICE),
	due_date: z.null(),
	status: z.literal(InvoiceStatus.OPEN),
	attempt_count: z.literal(0),
	test_clock_id: z.null(),
	payment_method_id: z.string().nullable(),
	payment_intent_id: z.string().nullable(),
});
const snapshot = z.object({ invoice: terms });
export const needsFirstCharge = (event: { type: string; data: unknown }) =>
	event.type === EventsEnum.INVOICE_FINALIZED &&
	snapshot.safeParse(event.data).success;

export const canRecoverFirstCharge = async (
	store: InternalAdapter,
	invoice: InvoiceResponse,
	eventId: string,
) => {
	const event = await store.findEventById(eventId);
	if (
		!event ||
		event.type !== EventsEnum.INVOICE_FINALIZED ||
		event.object_type !== "invoice" ||
		!event.object_id ||
		stripPrefix(event.object_id) !== stripPrefix(invoice.id)
	)
		return false;
	const initial = snapshot.safeParse(event.data);
	const current = terms.safeParse(invoice);
	if (!initial.success || !current.success) return false;
	const expected = initial.data.invoice;
	if (
		expected.id !== invoice.id ||
		expected.customer_id !== invoice.customer_id ||
		expected.currency !== invoice.currency ||
		expected.amount_due !== invoice.amount_due ||
		expected.payment_method_id !== invoice.payment_method_id ||
		(expected.payment_intent_id !== null &&
			expected.payment_intent_id !== invoice.payment_intent_id)
	)
		return false;
	if (invoice.subscription_id && currencySupportsPushPrompt(invoice.currency)) {
		const state = await store.findInvoiceDunningState(stripPrefix(invoice.id));
		if (state?.attempt_count || state?.dunning_reminded_attempt) return false;
	}
	const intents = await store.findPaymentIntentsByInvoice(invoice.id);
	if (!invoice.payment_intent_id) return intents.length === 0;
	// A worker can stop after linking its intent and before preparing a send.
	// Only an unsent, matching intent can continue that first charge.
	const [intent] = intents;
	if (
		intents.length !== 1 ||
		!intent ||
		intent.id !== invoice.payment_intent_id ||
		intent.status !== PaymentIntentStatus.REQUIRES_CONFIRMATION ||
		intent.currency !== invoice.currency ||
		intent.amount !== invoice.amount_due
	)
		return false;
	const attempts = await store.findLatestPaymentAttempts([intent.id]);
	return attempts.size === 0;
};
