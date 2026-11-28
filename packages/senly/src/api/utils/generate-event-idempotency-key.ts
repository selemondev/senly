import { randomBytes } from "node:crypto";

import { EventsEnum } from "@senly/shared";

import { stripPrefix } from "@/core/db/utils";

const ONE_TIME_EVENTS = new Set<EventsEnum>([
	EventsEnum.CUSTOMER_CREATED,
	EventsEnum.CUSTOMER_BALANCE_TRANSACTION_CREATED,
	EventsEnum.PAYMENT_RECEIPT_UNMATCHED,
	EventsEnum.PAYMENT_RECEIPT_CREDITED,
	EventsEnum.PAYMENT_RECEIPT_LINKED,
	EventsEnum.X402_PAYMENT_UNDELIVERED,
	EventsEnum.X402_PAYMENT_DELIVERY_LOST,
	EventsEnum.AGENT_IDENTITY_CREATED,
	EventsEnum.AGENT_AUTHORIZATION_POLICY_CREATED,
	EventsEnum.AGENT_QUOTE_CREATED,
	EventsEnum.AGENT_ORDER_CREATED,
	EventsEnum.PAYMENT_METHOD_CREATED,
	EventsEnum.PAYMENT_INTENT_CREATED,
	EventsEnum.TRANSACTION_CREATED,
	EventsEnum.PRODUCT_CREATED,
	EventsEnum.PRICE_CREATED,
	EventsEnum.SUBSCRIPTION_CREATED,
	EventsEnum.SUBSCRIPTION_ITEM_CREATED,
	EventsEnum.SUBSCRIPTION_SCHEDULE_CREATED,
	EventsEnum.USAGE_RECORD_CREATED,
	EventsEnum.INVOICE_CREATED,
	EventsEnum.INVOICE_ITEM_CREATED,
	EventsEnum.CHECKOUT_SESSION_CREATED,
	EventsEnum.PAYMENT_LINK_CREATED,
	EventsEnum.WEBHOOK_ENDPOINT_CREATED,
	EventsEnum.WEBHOOK_DELIVERY_CREATED,
	EventsEnum.EVENT_CREATED,
	EventsEnum.AUDIT_LOG_CREATED,
	EventsEnum.TEST_CLOCK_CREATED,
	EventsEnum.CUSTOMER_DELETED,
	EventsEnum.TEST_CLOCK_DELETED,
	EventsEnum.PAYMENT_METHOD_DELETED,
	EventsEnum.DISCOUNT_DELETED,
	EventsEnum.PRODUCT_DELETED,
	EventsEnum.PRICE_DELETED,
	EventsEnum.SUBSCRIPTION_DELETED,
	EventsEnum.SUBSCRIPTION_ITEM_DELETED,
	EventsEnum.INVOICE_DELETED,
	EventsEnum.INVOICE_ITEM_DELETED,
	EventsEnum.WEBHOOK_ENDPOINT_DELETED,
	EventsEnum.WEBHOOK_ENDPOINT_DISABLED,
	EventsEnum.ENTITLEMENT_OVERRIDE_DELETED,
	EventsEnum.PAYMENT_INTENT_SUCCEEDED,
	EventsEnum.PAYMENT_INTENT_CANCELED,
	EventsEnum.PAYMENT_INTENT_REQUIRES_RECONCILIATION,
	EventsEnum.TRANSACTION_SUCCEEDED,
	EventsEnum.TRANSACTION_REVERSED,
	EventsEnum.SUBSCRIPTION_SCHEDULE_COMPLETED,
	EventsEnum.SUBSCRIPTION_SCHEDULE_CANCELED,
	EventsEnum.INVOICE_PAID,
	EventsEnum.INVOICE_PAYMENT_SUCCEEDED,
	EventsEnum.INVOICE_VOIDED,
	EventsEnum.INVOICE_FINALIZED,
	EventsEnum.CHECKOUT_SESSION_COMPLETED,
	EventsEnum.CHECKOUT_SESSION_EXPIRED,
]);

export const generateEventIdempotencyKey = (
	eventType: EventsEnum,
	objectId: string,
): string => {
	const canonicalObjectId = stripPrefix(objectId);

	if (ONE_TIME_EVENTS.has(eventType)) {
		return `${eventType}:${canonicalObjectId}`;
	}

	const nonce = randomBytes(8).toString("hex");
	return `${eventType}:${canonicalObjectId}:${nonce}`;
};

export const subscriptionEndedEventIdempotencyKey = (
	subscriptionId: string,
	endedAt: number | null,
): string =>
	`${EventsEnum.SUBSCRIPTION_CANCELED}:${stripPrefix(subscriptionId)}:ended:${endedAt}`;
