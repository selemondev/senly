import type { PaymentError } from "@senly/errors/types";
import type { EventsEnum, WebhookEndpointDisabledReason } from "@senly/shared";

import type {
	CheckoutSessionResponse,
	CustomerResponse,
	InvoiceResponse,
	PaymentIntentResponse,
	RefundResponse,
	SubscriptionResponse,
	UnknownRecord,
} from "@/core/db/adapters/internal/adapter-types";
import type {
	AgentAuthorizationPolicyResponse,
	AgentOrderApprovalResponse,
	PaymentLinkResponse,
	AgentIdentityResponse,
	AgentOrderResponse,
	AgentQuoteResponse,
	AuditLogResponse,
	BenefitFulfillmentResponse,
	BenefitGrantResponse,
	BenefitResponse,
	CreditNoteResponse,
	CustomerBalanceTransactionResponse,
	EntitlementOverrideResponse,
	DiscountRedemptionResponse,
	DiscountResponse,
	InvoiceItemsResponse,
	LicenseKeyResponse,
	PaymentMethodResponse,
	PaymentReceiptResponse,
	PriceResponse,
	PriceTierResponse,
	ProductResponse,
	SubscriptionItemsResponse,
	SubscriptionScheduleResponse,
	SubscriptionSeatResponse,
	TransactionResponse,
	LedgerFindingResponse,
	UsageAlertResponse,
	UsageAlertThreshold,
	UsageRecordResponse,
	WebhookDeliveryResponse,
	WebhookEndpointResponse,
} from "@/core/schemas";
import type { PayoutRecord, TestClockResponse } from "@/core/types/context";

export type EventDataMap = {
	[EventsEnum.AGENT_IDENTITY_CREATED]: {
		agent_identity: AgentIdentityResponse;
	};
	[EventsEnum.AGENT_IDENTITY_UPDATED]: {
		agent_identity: AgentIdentityResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.AGENT_AUTHORIZATION_POLICY_CREATED]: {
		agent_authorization_policy: AgentAuthorizationPolicyResponse;
	};
	[EventsEnum.AGENT_AUTHORIZATION_POLICY_UPDATED]: {
		agent_authorization_policy: AgentAuthorizationPolicyResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.AGENT_QUOTE_CREATED]: {
		agent_quote: AgentQuoteResponse;
	};
	[EventsEnum.AGENT_QUOTE_UPDATED]: {
		agent_quote: AgentQuoteResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.AGENT_ORDER_CREATED]: {
		agent_order: AgentOrderResponse;
	};
	[EventsEnum.AGENT_ORDER_UPDATED]: {
		agent_order: AgentOrderResponse;
		approval?: AgentOrderApprovalResponse;
		previous_attributes: UnknownRecord;
	};

	[EventsEnum.CUSTOMER_CREATED]: { customer: CustomerResponse };
	[EventsEnum.CUSTOMER_UPDATED]: {
		customer: CustomerResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.CUSTOMER_STATE_CHANGED]: { customer_id: string; version: number };
	[EventsEnum.CUSTOMER_DELETED]: {
		customer: { id: string; object: "customer"; deleted: true };
	};
	[EventsEnum.CUSTOMER_BALANCE_TRANSACTION_CREATED]: {
		customer_balance_transaction: CustomerBalanceTransactionResponse;
	};
	[EventsEnum.CREDIT_NOTE_CREATED]: {
		credit_note: CreditNoteResponse;
		invoice: InvoiceResponse;
	};
	[EventsEnum.CREDIT_NOTE_VOIDED]: {
		credit_note: CreditNoteResponse;
		invoice: InvoiceResponse;
	};

	[EventsEnum.DISCOUNT_CREATED]: { discount: DiscountResponse };
	[EventsEnum.DISCOUNT_UPDATED]: {
		discount: DiscountResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.DISCOUNT_DELETED]: {
		discount: { id: string; object: "discount"; deleted: true };
	};
	[EventsEnum.DISCOUNT_REDEEMED]: {
		discount: DiscountResponse;
		discount_redemption: DiscountRedemptionResponse;
	};
	[EventsEnum.DISCOUNT_EXPIRED]: { discount: DiscountResponse };
	[EventsEnum.DISCOUNT_MAX_USES_REACHED]: { discount: DiscountResponse };

	[EventsEnum.PAYMENT_METHOD_CREATED]: {
		payment_method: PaymentMethodResponse;
	};
	[EventsEnum.PAYMENT_METHOD_UPDATED]: {
		payment_method: PaymentMethodResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.PAYMENT_METHOD_DELETED]: {
		payment_method: { id: string; object: "payment_method"; deleted: true };
	};
	[EventsEnum.PAYMENT_METHOD_ATTACHED]: {
		payment_method: PaymentMethodResponse;
	};
	[EventsEnum.PAYMENT_METHOD_DETACHED]: {
		payment_method: PaymentMethodResponse;
	};

	[EventsEnum.PAYMENT_RECEIPT_UNMATCHED]: {
		payment_receipt: PaymentReceiptResponse;
	};
	[EventsEnum.PAYMENT_RECEIPT_CREDITED]: {
		payment_receipt: PaymentReceiptResponse;
	};
	[EventsEnum.PAYMENT_RECEIPT_LINKED]: {
		payment_receipt: PaymentReceiptResponse;
	};

	[EventsEnum.PAYMENT_INTENT_CREATED]: {
		payment_intent: PaymentIntentResponse;
	};
	[EventsEnum.PAYMENT_INTENT_UPDATED]: {
		payment_intent: PaymentIntentResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.PAYMENT_INTENT_SUCCEEDED]: {
		payment_intent: PaymentIntentResponse;
	};
	[EventsEnum.PAYMENT_INTENT_FAILED]: {
		payment_intent: PaymentIntentResponse;
		error: PaymentError;
	};
	[EventsEnum.PAYMENT_INTENT_CANCELED]: {
		payment_intent: PaymentIntentResponse;
	};
	[EventsEnum.PAYMENT_INTENT_REQUIRES_RECONCILIATION]: {
		payment_intent_id: string;
		receipt_number: string;
		holder_payment_intent_id: string;
	};

	[EventsEnum.REFUND_CREATED]: { refund: RefundResponse };
	[EventsEnum.REFUND_PROCESSING]: {
		refund: RefundResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.REFUND_SUCCEEDED]: { refund: RefundResponse };
	[EventsEnum.REFUND_FAILED]: {
		refund: RefundResponse;
		error: PaymentError;
	};
	[EventsEnum.REFUND_CANCELED]: { refund: RefundResponse };
	[EventsEnum.REFUND_REVIEW_REQUIRED]: {
		refund: RefundResponse;
		review: {
			reason: string;
			refund_amount: number;
			refundable_amount: number;
		};
	};

	[EventsEnum.PAYOUT_CREATED]: { payout: PayoutRecord };
	[EventsEnum.PAYOUT_PROCESSING]: {
		payout: PayoutRecord;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.PAYOUT_SUCCEEDED]: { payout: PayoutRecord };
	[EventsEnum.PAYOUT_FAILED]: {
		payout: PayoutRecord;
		error: PaymentError;
	};
	[EventsEnum.PAYOUT_CANCELED]: { payout: PayoutRecord };
	[EventsEnum.PAYOUT_REVIEW_REQUIRED]: {
		payout: PayoutRecord;
		review: {
			reason: string;
			payout_amount: number;
			paid_amount: number | null;
		};
	};
	[EventsEnum.ACCOUNT_BALANCE_UPDATED]: {
		account_balance: {
			object: "account_balance";
			app: "primary" | "b2c";
			read_at: number;
			completed_at: number | null;
			accounts: Array<{ name: string; currency: string; available: number }>;
		};
	};

	[EventsEnum.BENEFIT_CREATED]: { benefit: BenefitResponse };
	[EventsEnum.BENEFIT_UPDATED]: {
		benefit: BenefitResponse;
		previous_attributes?: Partial<BenefitResponse>;
	};
	[EventsEnum.BENEFIT_DELETED]: {
		benefit: { id: string; object: "benefit"; deleted: true };
	};
	[EventsEnum.BENEFIT_GRANT_GRANTED]: { benefit_grant: BenefitGrantResponse };
	[EventsEnum.BENEFIT_GRANT_FAILED]: {
		benefit_grant: BenefitGrantResponse;
		error: { message: string };
	};
	[EventsEnum.BENEFIT_GRANT_REVOKED]: { benefit_grant: BenefitGrantResponse };
	[EventsEnum.BENEFIT_GRANT_MANUAL_REVOCATION_REQUIRED]: {
		benefit_grant: BenefitGrantResponse;
		benefit_fulfillment: BenefitFulfillmentResponse;
	};
	[EventsEnum.BENEFIT_FULFILLMENT_DELIVERED]: {
		benefit_fulfillment: BenefitFulfillmentResponse;
	};
	[EventsEnum.BENEFIT_FULFILLMENT_FAILED]: {
		benefit_fulfillment: BenefitFulfillmentResponse;
		error?: { message: string };
	};
	[EventsEnum.LICENSE_KEY_UPDATED]: {
		license_key: Omit<LicenseKeyResponse, "key">;
		previous_attributes: Partial<Omit<LicenseKeyResponse, "key">>;
	};

	[EventsEnum.TRANSACTION_CREATED]: { transaction: TransactionResponse };
	[EventsEnum.TRANSACTION_UPDATED]: {
		transaction: TransactionResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.TRANSACTION_SUCCEEDED]: { transaction: TransactionResponse };
	[EventsEnum.TRANSACTION_FAILED]: {
		transaction: TransactionResponse;
		error: { code: string; message: string };
	};
	[EventsEnum.TRANSACTION_REVERSED]: { transaction: TransactionResponse };

	[EventsEnum.PRODUCT_CREATED]: { product: ProductResponse };
	[EventsEnum.PRODUCT_UPDATED]: {
		product: ProductResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.PRODUCT_DELETED]: {
		product: { id: string; object: "product"; deleted: true };
	};

	[EventsEnum.PRICE_CREATED]: { price: PriceResponse };
	[EventsEnum.PRICE_UPDATED]: {
		price: PriceResponse;
		previous_attributes: UnknownRecord;
		current_attributes?: { tiers: PriceTierResponse[] };
	};
	[EventsEnum.PRICE_DELETED]: {
		price: { id: string; object: "price"; deleted: true };
	};

	[EventsEnum.SUBSCRIPTION_CREATED]: { subscription: SubscriptionResponse };
	[EventsEnum.SUBSCRIPTION_UPDATED]: {
		subscription: SubscriptionResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.SUBSCRIPTION_DELETED]: {
		subscription: { id: string; object: "subscription"; deleted: true };
	};
	[EventsEnum.SUBSCRIPTION_PAUSED]: { subscription: SubscriptionResponse };
	[EventsEnum.SUBSCRIPTION_RESUMED]: { subscription: SubscriptionResponse };
	[EventsEnum.SUBSCRIPTION_TRIAL_WILL_END]: {
		subscription: SubscriptionResponse;
		cancels_at_trial_end: boolean;
		amount_due: number;
		currency: string;
		renews_at: number;
	};
	[EventsEnum.SUBSCRIPTION_CANCELED]: {
		subscription: SubscriptionResponse;
	};

	[EventsEnum.SUBSCRIPTION_ITEM_CREATED]: {
		subscription_item: SubscriptionItemsResponse;
	};
	[EventsEnum.SUBSCRIPTION_ITEM_UPDATED]: {
		subscription_item: SubscriptionItemsResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.SUBSCRIPTION_ITEM_DELETED]: {
		subscription_item: {
			id: string;
			object: "subscription_item";
			deleted: true;
		};
	};

	[EventsEnum.SUBSCRIPTION_SEAT_ASSIGNED]: {
		subscription_seat: SubscriptionSeatResponse;
	};
	[EventsEnum.SUBSCRIPTION_SEAT_REVOKED]: {
		subscription_seat: SubscriptionSeatResponse;
	};

	[EventsEnum.ENTITLEMENT_OVERRIDE_CREATED]: {
		entitlement_override: EntitlementOverrideResponse;
	};
	[EventsEnum.ENTITLEMENT_OVERRIDE_UPDATED]: {
		entitlement_override: EntitlementOverrideResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.ENTITLEMENT_OVERRIDE_DELETED]: {
		entitlement_override: EntitlementOverrideResponse;
	};

	[EventsEnum.SUBSCRIPTION_SCHEDULE_CREATED]: {
		subscription_schedule: SubscriptionScheduleResponse;
	};
	[EventsEnum.SUBSCRIPTION_SCHEDULE_UPDATED]: {
		subscription_schedule: SubscriptionScheduleResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.SUBSCRIPTION_SCHEDULE_COMPLETED]: {
		subscription_schedule: SubscriptionScheduleResponse;
	};
	[EventsEnum.SUBSCRIPTION_SCHEDULE_CANCELED]: {
		subscription_schedule: SubscriptionScheduleResponse;
	};

	[EventsEnum.USAGE_RECORD_CREATED]: {
		usage_record: UsageRecordResponse;
		subscription_item: SubscriptionItemsResponse;
	};

	[EventsEnum.METER_THRESHOLD_REACHED]: {
		usage_alert: UsageAlertResponse;
		threshold: UsageAlertThreshold;
		usage: number;
		limit: number | null;
		period_start: number;
		blocked: boolean;
	};

	[EventsEnum.LEDGER_FINDING_DETECTED]: {
		ledger_finding: LedgerFindingResponse;
	};

	[EventsEnum.INVOICE_CREATED]: { invoice: InvoiceResponse };
	[EventsEnum.INVOICE_UPDATED]: {
		invoice: InvoiceResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.INVOICE_DELETED]: {
		invoice: { id: string; object: "invoice"; deleted: true };
	};
	[EventsEnum.INVOICE_FINALIZED]: { invoice: InvoiceResponse };
	[EventsEnum.INVOICE_PAID]: { invoice: InvoiceResponse };
	[EventsEnum.INVOICE_PAYMENT_SUCCEEDED]: {
		invoice: InvoiceResponse;
		payment: {
			payment_intent_id: string;
			amount: number;
			partial: boolean;
		};
	};
	[EventsEnum.INVOICE_PAYMENT_FAILED]: {
		invoice: InvoiceResponse;
		error: { code: string; message: string };
	};
	[EventsEnum.INVOICE_PAYMENT_RETRY_UPCOMING]: {
		invoice: InvoiceResponse;
		attempt: number;
		max_attempts: number;
		next_payment_attempt: number;
		final_attempt: boolean;
	};
	[EventsEnum.INVOICE_VOIDED]: { invoice: InvoiceResponse };
	[EventsEnum.INVOICE_MARKED_UNCOLLECTIBLE]: { invoice: InvoiceResponse };
	[EventsEnum.INVOICE_SENT]: { invoice: InvoiceResponse };
	[EventsEnum.INVOICE_UPCOMING]: {
		subscription: SubscriptionResponse;
		amount_due: number;
		currency: string;
		renews_at: number;
	};

	[EventsEnum.INVOICE_ITEM_CREATED]: { invoice_item: InvoiceItemsResponse };
	[EventsEnum.INVOICE_ITEM_UPDATED]: {
		invoice_item: InvoiceItemsResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.INVOICE_ITEM_DELETED]: {
		invoice_item: { id: string; object: "invoice_item"; deleted: true };
	};

	[EventsEnum.CHECKOUT_SESSION_CREATED]: {
		checkout_session: CheckoutSessionResponse;
	};
	[EventsEnum.CHECKOUT_SESSION_COMPLETED]: {
		checkout_session: CheckoutSessionResponse;
	};
	[EventsEnum.CHECKOUT_SESSION_EXPIRED]: {
		checkout_session: CheckoutSessionResponse;
	};
	[EventsEnum.CHECKOUT_SESSION_UPDATED]: {
		checkout_session: CheckoutSessionResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.PAYMENT_LINK_CREATED]: {
		payment_link: PaymentLinkResponse;
	};
	[EventsEnum.PAYMENT_LINK_UPDATED]: {
		payment_link: PaymentLinkResponse;
		previous_attributes: UnknownRecord;
	};

	[EventsEnum.WEBHOOK_ENDPOINT_CREATED]: {
		webhook_endpoint: WebhookEndpointResponse;
	};
	[EventsEnum.WEBHOOK_ENDPOINT_UPDATED]: {
		webhook_endpoint: WebhookEndpointResponse;
		previous_attributes: UnknownRecord;
	};
	[EventsEnum.WEBHOOK_ENDPOINT_DELETED]: {
		webhook_endpoint: WebhookEndpointResponse;
	};
	[EventsEnum.WEBHOOK_ENDPOINT_DISABLED]: {
		webhook_endpoint: WebhookEndpointResponse;
		reason: WebhookEndpointDisabledReason;
		failing_since: number | null;
		last_status_code: number | null;
	};

	[EventsEnum.WEBHOOK_ENDPOINT_TEST]: {
		webhook_endpoint: WebhookEndpointResponse;
	};

	[EventsEnum.WEBHOOK_DELIVERY_CREATED]: {
		webhook_delivery: WebhookDeliveryResponse;
	};
	[EventsEnum.WEBHOOK_DELIVERY_UPDATED]: {
		webhook_delivery: WebhookDeliveryResponse;
	};

	[EventsEnum.EVENT_CREATED]: { event: EventResponse };

	[EventsEnum.AUDIT_LOG_CREATED]: { audit_log: AuditLogResponse };

	[EventsEnum.TEST_CLOCK_CREATED]: TestClockResponse;
	[EventsEnum.TEST_CLOCK_ADVANCING]: TestClockResponse;
	[EventsEnum.TEST_CLOCK_READY]: TestClockResponse;
	[EventsEnum.TEST_CLOCK_FAILED]: TestClockResponse;
	[EventsEnum.TEST_CLOCK_DELETED]: {
		id: string;
		object: "test_clock";
		deleted: true;
	};
};

type CoreEventType = EventsEnum;

export type EventType = CoreEventType | (string & {});

export type EventDataFor<T extends EventType> = T extends CoreEventType
	? EventDataMap[T]
	: Record<string, unknown>;

export type CreateEventInput<T extends EventType = EventType> = {
	type: T;
	data: EventDataFor<T>;
	object_type?: string;
	object_id?: string;
	api_version: string;
	idempotency_key?: string;
	request_id?: string;
	delivery_count?: number;
	successful_deliveries?: number;
	failed_deliveries?: number;
};

export type EventResponse<T extends EventType = EventType> = {
	id: string;
	object: "event";
	type: T;
	data: EventDataFor<T>;
	object_type: string | null;
	object_id: string | null;
	api_version: string;
	idempotency_key: string;
	delivery_count: number;
	last_delivered_at: number | null;
	last_delivery_status: string | null;
	successful_deliveries: number;
	failed_deliveries: number;
	request_id: string | null;
	created_at: number;
	redacted_at: number | null;
};
