import { webhookDeliveryLifecycle } from "@senly/machines";
import { agentQuoteLifecycle } from "@senly/machines/agent_quote/agent_quote.transition.machine";
import { checkoutSessionLifecycle } from "@senly/machines/checkout_session/checkout_session.transition.machine";
import { idempotencyRecordLifecycle } from "@senly/machines/idempotency_record/idempotency_record.transition.machine";
import { invoiceLifecycle } from "@senly/machines/invoice/invoice.transition.machine";
import { licenseKeyLifecycle } from "@senly/machines/license_key/license_key.transition.machine";
import { paymentIntentLifecycle } from "@senly/machines/payment_intent/payment_intent.transition.machine";
import { seatLifecycle } from "@senly/machines/seat/seat.transition.machine";
import {
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
	TestClockStatus,
} from "@senly/shared";

export const FINALIZABLE_INVOICE_STATUSES = invoiceLifecycle.sources({
	type: "FINALIZE",
});

export const FINALIZED_SETTLEABLE_INVOICE_STATUSES: InvoiceStatus[] = [
	InvoiceStatus.OPEN,
];

export const VOIDABLE_INVOICE_STATUSES = invoiceLifecycle.sources({
	type: "VOID",
});

export const COLLECTIBLE_INVOICE_STATUSES = invoiceLifecycle.sources({
	type: "MARK_UNCOLLECTIBLE",
});

export const EXPIRABLE_CHECKOUT_SESSION_STATUSES =
	checkoutSessionLifecycle.sources({
		type: "EXPIRE",
	});

export const COMPLETABLE_CHECKOUT_SESSION_STATUSES =
	checkoutSessionLifecycle.sources({
		type: "COMPLETE",
	});

export const AGENT_QUOTE_ACCEPT_SOURCES = agentQuoteLifecycle.sources({
	type: "ACCEPT",
});

export const AGENT_QUOTE_CANCEL_SOURCES = agentQuoteLifecycle.sources({
	type: "CANCEL",
});

export const AGENT_QUOTE_EXPIRE_SOURCES = agentQuoteLifecycle.sources({
	type: "EXPIRE",
});

export const REVOCABLE_SEAT_STATUSES = seatLifecycle.sources({
	type: "REVOKE",
});

export const GRANT_REVOCABLE_LICENSE_KEY_STATUSES = licenseKeyLifecycle.sources(
	{
		type: "GRANT_REVOKED",
	},
);

export const GRANT_RESTORABLE_LICENSE_KEY_STATUSES =
	licenseKeyLifecycle.sources({
		type: "GRANT_REGRANTED",
		revokedByGrant: true,
	});

export const IDEMPOTENCY_LOCK_HOLDER_STATUSES =
	idempotencyRecordLifecycle.sources({
		type: "COMPLETE",
	});

export const IDEMPOTENCY_UNREPLAYABLE_STATUSES =
	idempotencyRecordLifecycle.sources({
		type: "RECLAIM_UNREPLAYABLE",
	});

export const DELETABLE_TEST_CLOCK_STATUSES = [
	TestClockStatus.READY,
	TestClockStatus.FAILED,
];

export const ENDPOINT_INACTIVE_SOURCES = webhookDeliveryLifecycle.sources({
	type: "ENDPOINT_INACTIVE",
});

export const CLAIM_SOURCES = webhookDeliveryLifecycle.sources({
	type: "CLAIM",
});

export const REPLAY_SOURCES = webhookDeliveryLifecycle.sources({
	type: "REPLAY",
});

export const SUBSCRIPTION_STATUS_EVENT_TYPES: ReadonlySet<string> = new Set([
	EventsEnum.SUBSCRIPTION_UPDATED,
	EventsEnum.SUBSCRIPTION_PAUSED,
	EventsEnum.SUBSCRIPTION_RESUMED,
]);

export const NON_TERMINAL_PAYMENT_INTENT_STATUSES = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.PROCESSING,
	PaymentIntentStatus.REQUIRES_ACTION,
];

export const CONFIRMABLE_PAYMENT_INTENT_STATUSES =
	paymentIntentLifecycle.sources({
		type: "CONFIRM",
	});

export const UPDATABLE_PAYMENT_INTENT_STATUSES = paymentIntentLifecycle.sources(
	{
		type: "UPDATE",
	},
);
