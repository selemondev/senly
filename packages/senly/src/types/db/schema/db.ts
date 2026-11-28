import type { ProviderRequestStatus, X402PaymentState } from "@senly/machines";
import type { Currency, TestClockStatus } from "@senly/shared";
import type { InferInsertModel, InferSelectModel } from "drizzle-orm";

import type * as schema from "@/core/generated/drizzle/pg/schema";

type WithCurrency<Row> = Omit<Row, "currency"> & { currency: Currency };

export type DbProduct = InferSelectModel<typeof schema.productSchema>;
export type DbAgentIdentity = InferSelectModel<
	typeof schema.agentIdentitySchema
>;
export type DbAgentAuthorizationPolicy = InferSelectModel<
	typeof schema.agentAuthorizationPolicySchema
>;
export type DbAgentAuthorizationPolicyLimit = WithCurrency<{
	policy_id: string;
	currency: string;
	max_amount: number;
	created_at: Date;
	updated_at: Date;
}>;
export type DbAgentAuthorizationPolicyLimitInsert = Omit<
	DbAgentAuthorizationPolicyLimit,
	"created_at" | "updated_at"
> &
	Partial<Pick<DbAgentAuthorizationPolicyLimit, "created_at" | "updated_at">>;
export type DbCustomerBalance = WithCurrency<{
	customer_id: string;
	currency: string;
	balance: number;
	updated_at: Date;
}>;
export type DbCustomerBalanceInsert = Omit<
	DbCustomerBalance,
	"balance" | "updated_at"
> &
	Partial<Pick<DbCustomerBalance, "balance" | "updated_at">>;
export type DbPayoutLimitLock = WithCurrency<{
	currency: string;
	updated_at: Date;
}>;
export type DbPayoutLimitLockInsert = Omit<DbPayoutLimitLock, "updated_at"> &
	Partial<Pick<DbPayoutLimitLock, "updated_at">>;
export type DbAgentQuote = InferSelectModel<typeof schema.agentQuoteSchema>;
export type DbAgentOrder = InferSelectModel<typeof schema.agentOrderSchema>;
export type DbAgentOrderApproval = InferSelectModel<
	typeof schema.agentOrderApprovalSchema
>;
export type DbPrice = InferSelectModel<typeof schema.priceSchema>;
export type DbSubscription = InferSelectModel<typeof schema.subscriptionSchema>;
export type DbSubscriptionItem = InferSelectModel<
	typeof schema.subscriptionItemSchema
>;
export type DbSubscriptionSeat = InferSelectModel<
	typeof schema.subscriptionSeatSchema
>;
export type DbRefund = InferSelectModel<typeof schema.refundSchema>;
export type DbRefundParty = InferSelectModel<typeof schema.refundPartySchema>;
export type DbPayout = InferSelectModel<typeof schema.payoutSchema>;
export type DbTestClock = {
	id: string;
	name: string;
	frozen_time: Date;
	status: TestClockStatus;
	advance_target: Date | null;
	failure: unknown;
	outcome_queue: unknown;
	simulated_results: unknown;
	deleted_at: Date | null;
	created_at: Date;
	updated_at: Date;
};
export type DbEntitlementOverride = {
	id: string;
	subscription_id: string;
	customer_id: string;
	entitlement_key: string;
	limit_value: number;
	created_at: Date;
	updated_at: Date;
};
export type DbEntitlementOverrideInsert = Omit<
	DbEntitlementOverride,
	"id" | "created_at"
> &
	Partial<Pick<DbEntitlementOverride, "id" | "created_at">>;
export type DbBenefit = InferSelectModel<typeof schema.benefitSchema>;
export type DbProductBenefit = InferSelectModel<
	typeof schema.productBenefitSchema
>;
export type DbBenefitGrant = InferSelectModel<typeof schema.benefitGrantSchema>;
export type DbBenefitFulfillment = InferSelectModel<
	typeof schema.benefitFulfillmentSchema
>;
export type DbBenefitOauthLink = InferSelectModel<
	typeof schema.benefitOauthLinkSchema
>;
export type DbBenefitFile = InferSelectModel<typeof schema.benefitFileSchema>;
export type DbLicenseKey = InferSelectModel<typeof schema.licenseKeySchema>;
export type DbLicenseKeyActivation = InferSelectModel<
	typeof schema.licenseKeyActivationSchema
>;
export type DbCustomerMeterCredit = InferSelectModel<
	typeof schema.customerMeterCreditSchema
>;
export type DbCustomerMeterCreditBalance = InferSelectModel<
	typeof schema.customerMeterCreditBalanceSchema
>;
export type DbUsageEvent = InferSelectModel<typeof schema.usageEventSchema>;
export type DbUsageAlert = InferSelectModel<typeof schema.usageAlertSchema>;
export type DbCustomerMeterCreditAdjustment = InferSelectModel<
	typeof schema.customerMeterCreditAdjustmentSchema
>;
export type DbCustomerMeterCreditConsumption = InferSelectModel<
	typeof schema.customerMeterCreditConsumptionSchema
>;
export type DbCustomerMeterCreditAllocation = InferSelectModel<
	typeof schema.customerMeterCreditAllocationSchema
>;
export type DbCustomerMeterCreditRemainder = InferSelectModel<
	typeof schema.customerMeterCreditRemainderSchema
>;
export type DbMeter = InferSelectModel<typeof schema.meterSchema>;
export type DbMeterUsageRollup = InferSelectModel<
	typeof schema.meterUsageRollupSchema
>;
export type DbInvoice = InferSelectModel<typeof schema.invoiceSchema>;
export type DbInvoiceLineItem = InferSelectModel<
	typeof schema.invoiceLineItemSchema
>;
export type DbCreditNote = InferSelectModel<typeof schema.creditNoteSchema>;
export type DbEmailDelivery = InferSelectModel<
	typeof schema.emailDeliverySchema
>;
export type DbPluginHookDelivery = InferSelectModel<
	typeof schema.pluginHookDeliverySchema
>;
export type DbLimitUsageCounter = InferSelectModel<
	typeof schema.limitUsageCounterSchema
>;
export type DbLimitUsageChange = InferSelectModel<
	typeof schema.limitUsageChangeSchema
>;
export type DbInvoiceNumberSequence = InferSelectModel<
	typeof schema.invoiceNumberSequenceSchema
>;
export type DbPaymentAttempt = InferSelectModel<
	typeof schema.paymentAttemptSchema
>;
export type DbPaymentAttemptMatchKey = InferSelectModel<
	typeof schema.paymentAttemptMatchKeySchema
>;
export type DbPaymentReservationGroup = InferSelectModel<
	typeof schema.paymentReservationGroupSchema
>;
export type DbPaymentInstanceState = InferSelectModel<
	typeof schema.paymentInstanceStateSchema
>;
export type DbPaymentIntent = InferSelectModel<
	typeof schema.paymentIntentSchema
>;
export type DbPaymentMethod = InferSelectModel<
	typeof schema.paymentMethodSchema
>;
export type DbTransaction = InferSelectModel<typeof schema.transactionSchema>;
export type DbLedgerEntry = InferSelectModel<typeof schema.ledgerEntrySchema>;
export type DbLedgerFinding = InferSelectModel<
	typeof schema.ledgerFindingSchema
>;
export type DbRevenueRecognitionSlice = InferSelectModel<
	typeof schema.revenueRecognitionSliceSchema
>;
export type DbPaymentReceipt = InferSelectModel<
	typeof schema.paymentReceiptSchema
>;
export type DbPaymentReceiptAllocation = WithCurrency<
	InferSelectModel<typeof schema.paymentReceiptAllocationSchema>
>;
export type DbVatBadDebtRelief = WithCurrency<
	InferSelectModel<typeof schema.vatBadDebtReliefSchema>
>;
export type DbProviderCallback = {
	id: string;
	provider: string;
	route: string;
	kind: string;
	source_ip: string | null;
	headers: unknown;
	token_present: boolean;
	body: unknown;
	body_bytes: number;
	body_sha256: string | null;
	body_truncated: boolean;
	http_status: number | null;
	response_body: unknown;
	outcome:
		| "received"
		| "processed"
		| "duplicate"
		| "unmatched"
		| "refused"
		| "dropped"
		| "failed"
		| "interim_result";
	outcome_code: string | null;
	provider_code: string | null;
	provider_reference: string | null;
	receipt_number: string | null;
	amount: number | null;
	payment_intent_id: string | null;
	refund_id: string | null;
	payment_receipt_id: string | null;
	provider_event_record_id: string | null;
	duration_ms: number | null;
	created_at: Date;
	processed_at: Date | null;
	updated_at: Date;
};
export type DbDiscount = InferSelectModel<typeof schema.discountSchema>;
export type DbDiscountCurrencyOption = InferSelectModel<
	typeof schema.discountCurrencyOptionSchema
>;
export type DbDiscountCode = InferSelectModel<typeof schema.discountCodeSchema>;
export type DbDiscountRedemption = InferSelectModel<
	typeof schema.discountRedemptionSchema
>;
export type DbEvent = InferSelectModel<typeof schema.eventSchema>;
export type DbEventObjectSequence = {
	object_type: string;
	object_id: string;
	last_sequence: number;
};
export type DbEventObjectSequenceInsert = Omit<
	DbEventObjectSequence,
	"last_sequence"
> &
	Partial<Pick<DbEventObjectSequence, "last_sequence">>;
export type DbIdempotencyRecord = InferSelectModel<
	typeof schema.idempotencyRecordSchema
>;
export type DbProviderWatchCursor = InferSelectModel<
	typeof schema.providerWatchCursorSchema
>;
export type DbReportingValue = InferSelectModel<
	typeof schema.reportingValueSchema
>;
export type DbProviderEventRecord = InferSelectModel<
	typeof schema.providerEventRecordSchema
>;
export type DbWebhookEndpoint = InferSelectModel<
	typeof schema.webHookEndpointSchema
>;
export type DbWebhookDelivery = InferSelectModel<
	typeof schema.webhookDeliverySchema
>;
export type DbCheckoutSession = InferSelectModel<
	typeof schema.checkoutSessionSchema
>;
export type DbCheckoutSessionLineItem = InferSelectModel<
	typeof schema.checkoutSessionLineItemSchema
>;
export type DbAuditLog = InferSelectModel<typeof schema.auditLogSchema>;
export type DbUsageRecord = InferSelectModel<typeof schema.usageRecordSchema>;
export type DbPriceTier = InferSelectModel<typeof schema.priceTierSchema>;
export type DbPriceCurrencyOption = InferSelectModel<
	typeof schema.priceCurrencyOptionSchema
>;
export type DbPriceTierCurrencyOption = InferSelectModel<
	typeof schema.priceTierCurrencyOptionSchema
>;
export type DbSubscriptionSchedule = InferSelectModel<
	typeof schema.subscriptionScheduleSchema
>;
export type DbDiscountProduct = InferSelectModel<
	typeof schema.discountProductSchema
>;
export type DbDiscountPrice = InferSelectModel<
	typeof schema.discountPriceSchema
>;
export type DbDiscountCustomer = InferSelectModel<
	typeof schema.discountCustomerSchema
>;
export type DbSessionEvent = InferSelectModel<typeof schema.sessionEventSchema>;
export type DbCustomerInsert = InferInsertModel<typeof schema.customerSchema>;
export type DbCustomer = InferSelectModel<typeof schema.customerSchema>;
export type DbCustomerBalanceTransaction = InferSelectModel<
	typeof schema.customerBalanceTransactionSchema
>;
export type DbCustomerBalanceTransactionInsert = WithCurrency<
	InferInsertModel<typeof schema.customerBalanceTransactionSchema>
>;
export type DbBenefitPortalSession = InferSelectModel<
	typeof schema.benefitPortalSessionSchema
>;
export type DbBenefitPortalSessionInsert = InferInsertModel<
	typeof schema.benefitPortalSessionSchema
>;
export type DbCustomerPortalSession = InferSelectModel<
	typeof schema.customerPortalSessionSchema
>;
export type DbCustomerPortalSessionInsert = InferInsertModel<
	typeof schema.customerPortalSessionSchema
>;
export type DbProductInsert = InferInsertModel<typeof schema.productSchema>;
export type DbAgentIdentityInsert = InferInsertModel<
	typeof schema.agentIdentitySchema
>;
export type DbAgentAuthorizationPolicyInsert = InferInsertModel<
	typeof schema.agentAuthorizationPolicySchema
>;
export type DbAgentQuoteInsert = WithCurrency<
	InferInsertModel<typeof schema.agentQuoteSchema>
>;
export type DbAgentOrderInsert = WithCurrency<
	InferInsertModel<typeof schema.agentOrderSchema>
>;
export type DbAgentOrderApprovalInsert = InferInsertModel<
	typeof schema.agentOrderApprovalSchema
>;
export type DbPriceInsert = WithCurrency<
	InferInsertModel<typeof schema.priceSchema>
>;
export type DbSubscriptionInsert = WithCurrency<
	InferInsertModel<typeof schema.subscriptionSchema>
>;
export type DbSubscriptionItemInsert = InferInsertModel<
	typeof schema.subscriptionItemSchema
>;
export type DbSubscriptionSeatInsert = InferInsertModel<
	typeof schema.subscriptionSeatSchema
>;
export type DbRefundInsert = WithCurrency<
	InferInsertModel<typeof schema.refundSchema>
>;
export type DbRefundPartyInsert = InferInsertModel<
	typeof schema.refundPartySchema
>;
export type DbPayoutInsert = WithCurrency<
	InferInsertModel<typeof schema.payoutSchema>
>;
export type DbPaymentLink = InferSelectModel<typeof schema.paymentLinkSchema>;
export type DbPaymentLinkInsert = WithCurrency<
	InferInsertModel<typeof schema.paymentLinkSchema>
>;
export type DbTestClockInsert = Omit<
	DbTestClock,
	| "id"
	| "status"
	| "advance_target"
	| "failure"
	| "deleted_at"
	| "created_at"
	| "updated_at"
> &
	Partial<
		Pick<
			DbTestClock,
			| "id"
			| "status"
			| "advance_target"
			| "failure"
			| "deleted_at"
			| "created_at"
			| "updated_at"
		>
	>;
export type DbBenefitInsert = InferInsertModel<typeof schema.benefitSchema>;
export type DbProductBenefitInsert = InferInsertModel<
	typeof schema.productBenefitSchema
>;
export type DbBenefitGrantInsert = InferInsertModel<
	typeof schema.benefitGrantSchema
>;
export type DbBenefitFulfillmentInsert = InferInsertModel<
	typeof schema.benefitFulfillmentSchema
>;
export type DbBenefitOauthLinkInsert = InferInsertModel<
	typeof schema.benefitOauthLinkSchema
>;
export type DbBenefitFileInsert = InferInsertModel<
	typeof schema.benefitFileSchema
>;
export type DbLicenseKeyInsert = InferInsertModel<
	typeof schema.licenseKeySchema
>;
export type DbLicenseKeyActivationInsert = InferInsertModel<
	typeof schema.licenseKeyActivationSchema
>;
export type DbCustomerMeterCreditInsert = InferInsertModel<
	typeof schema.customerMeterCreditSchema
>;
export type DbCustomerMeterCreditBalanceInsert = InferInsertModel<
	typeof schema.customerMeterCreditBalanceSchema
>;
export type DbMeterInsert = InferInsertModel<typeof schema.meterSchema>;
export type DbMeterUsageRollupInsert = InferInsertModel<
	typeof schema.meterUsageRollupSchema
>;
export type DbUsageEventInsert = InferInsertModel<
	typeof schema.usageEventSchema
>;
export type DbUsageAlertInsert = InferInsertModel<
	typeof schema.usageAlertSchema
>;
export type DbCustomerMeterCreditAdjustmentInsert = InferInsertModel<
	typeof schema.customerMeterCreditAdjustmentSchema
>;
export type DbCustomerMeterCreditConsumptionInsert = InferInsertModel<
	typeof schema.customerMeterCreditConsumptionSchema
>;
export type DbCustomerMeterCreditAllocationInsert = InferInsertModel<
	typeof schema.customerMeterCreditAllocationSchema
>;
export type DbCustomerMeterCreditRemainderInsert = InferInsertModel<
	typeof schema.customerMeterCreditRemainderSchema
>;
export type DbInvoiceInsert = WithCurrency<
	InferInsertModel<typeof schema.invoiceSchema>
>;
export type DbInvoiceLineItemInsert = WithCurrency<
	InferInsertModel<typeof schema.invoiceLineItemSchema>
>;
export type DbEmailDeliveryInsert = InferInsertModel<
	typeof schema.emailDeliverySchema
>;
export type DbPluginHookDeliveryInsert = InferInsertModel<
	typeof schema.pluginHookDeliverySchema
>;
export type DbLimitUsageCounterInsert = InferInsertModel<
	typeof schema.limitUsageCounterSchema
>;
export type DbLimitUsageChangeInsert = InferInsertModel<
	typeof schema.limitUsageChangeSchema
>;
export type DbCreditNoteInsert = WithCurrency<
	InferInsertModel<typeof schema.creditNoteSchema>
>;
export type DbInvoiceNumberSequenceInsert = InferInsertModel<
	typeof schema.invoiceNumberSequenceSchema
>;
export type DbPaymentAttemptInsert = InferInsertModel<
	typeof schema.paymentAttemptSchema
>;
export type DbPaymentAttemptMatchKeyInsert = InferInsertModel<
	typeof schema.paymentAttemptMatchKeySchema
>;
export type DbPaymentReservationGroupInsert = InferInsertModel<
	typeof schema.paymentReservationGroupSchema
>;
export type DbPaymentInstanceStateInsert = InferInsertModel<
	typeof schema.paymentInstanceStateSchema
>;
export type DbPaymentIntentInsert = WithCurrency<
	InferInsertModel<typeof schema.paymentIntentSchema>
>;
export type DbPaymentMethodInsert = InferInsertModel<
	typeof schema.paymentMethodSchema
>;
export type DbTransactionInsert = WithCurrency<
	InferInsertModel<typeof schema.transactionSchema>
>;
export type DbLedgerEntryInsert = WithCurrency<
	InferInsertModel<typeof schema.ledgerEntrySchema>
>;
export type DbLedgerFindingInsert = InferInsertModel<
	typeof schema.ledgerFindingSchema
>;
export type DbRevenueRecognitionSliceInsert = WithCurrency<
	InferInsertModel<typeof schema.revenueRecognitionSliceSchema>
>;
export type DbPaymentReceiptInsert = WithCurrency<
	InferInsertModel<typeof schema.paymentReceiptSchema>
>;
export type DbPaymentReceiptAllocationInsert = WithCurrency<
	InferInsertModel<typeof schema.paymentReceiptAllocationSchema>
>;
export type DbVatBadDebtReliefInsert = WithCurrency<
	InferInsertModel<typeof schema.vatBadDebtReliefSchema>
>;
export type DbProviderCallbackInsert = WithCurrency<
	Omit<
		DbProviderCallback,
		| "id"
		| "kind"
		| "source_ip"
		| "body"
		| "token_present"
		| "body_bytes"
		| "body_sha256"
		| "body_truncated"
		| "http_status"
		| "response_body"
		| "outcome"
		| "outcome_code"
		| "provider_code"
		| "provider_reference"
		| "receipt_number"
		| "amount"
		| "payment_intent_id"
		| "refund_id"
		| "payment_receipt_id"
		| "provider_event_record_id"
		| "duration_ms"
		| "created_at"
		| "processed_at"
		| "updated_at"
	> &
		Partial<
			Pick<
				DbProviderCallback,
				| "id"
				| "kind"
				| "source_ip"
				| "body"
				| "token_present"
				| "body_bytes"
				| "body_sha256"
				| "body_truncated"
				| "http_status"
				| "response_body"
				| "outcome"
				| "outcome_code"
				| "provider_code"
				| "provider_reference"
				| "receipt_number"
				| "amount"
				| "payment_intent_id"
				| "refund_id"
				| "payment_receipt_id"
				| "provider_event_record_id"
				| "duration_ms"
				| "created_at"
				| "processed_at"
				| "updated_at"
			>
		>
>;
export type DbDiscountInsert = InferInsertModel<typeof schema.discountSchema>;
export type DbDiscountCurrencyOptionInsert = InferInsertModel<
	typeof schema.discountCurrencyOptionSchema
>;
export type DbDiscountCodeInsert = InferInsertModel<
	typeof schema.discountCodeSchema
>;
export type DbDiscountRedemptionInsert = WithCurrency<
	InferInsertModel<typeof schema.discountRedemptionSchema>
>;
export type DbEventInsert = InferInsertModel<typeof schema.eventSchema>;
export type DbIdempotencyRecordInsert = InferInsertModel<
	typeof schema.idempotencyRecordSchema
>;
export type DbProviderNetworkAccount = {
	provider: string;
	network: string;
	account: string;
	accepted_at: Date;
	accepted_by: string | null;
};
export type DbProviderNetworkAccountInsert = Omit<
	DbProviderNetworkAccount,
	"accepted_at" | "accepted_by"
> &
	Partial<Pick<DbProviderNetworkAccount, "accepted_at" | "accepted_by">>;
export type DbProviderNetworkHealth = {
	provider: string;
	network: string;
	status: "healthy" | "unhealthy";
	code: string | null;
	hold_settlement: boolean;
	checked_at: Date;
	healthy_since: Date | null;
	outage_started_at: Date | null;
	updated_at: Date;
};
export type DbProviderNetworkHealthInsert = Omit<
	DbProviderNetworkHealth,
	| "code"
	| "hold_settlement"
	| "healthy_since"
	| "outage_started_at"
	| "updated_at"
> &
	Partial<
		Pick<
			DbProviderNetworkHealth,
			| "code"
			| "hold_settlement"
			| "healthy_since"
			| "outage_started_at"
			| "updated_at"
		>
	>;
export type DbOperatorApproval = {
	id: string;
	action: string;
	object_type: string;
	object_id: string;
	reasons: unknown;
	payload: unknown;
	amount: number | null;
	currency: string | null;
	status: "pending" | "approved" | "canceled";
	approval_kind: "second_actor" | "timed_self" | null;
	requested_by: string;
	requested_at: Date;
	self_approve_after: Date;
	decided_by: string | null;
	decided_at: Date | null;
	result: unknown;
	created_at: Date;
	updated_at: Date;
};
export type DbOperatorApprovalInsert = Omit<
	DbOperatorApproval,
	| "id"
	| "amount"
	| "currency"
	| "status"
	| "approval_kind"
	| "requested_at"
	| "decided_by"
	| "decided_at"
	| "result"
	| "created_at"
	| "updated_at"
> &
	Partial<
		Pick<
			DbOperatorApproval,
			| "id"
			| "amount"
			| "currency"
			| "status"
			| "approval_kind"
			| "requested_at"
			| "decided_by"
			| "decided_at"
			| "result"
			| "created_at"
			| "updated_at"
		>
	>;
export type DbX402Payment = {
	id: string;
	payment_intent_id: string;
	attempt_id: string;
	network: string;
	asset_id: string;
	payer: string;
	nonce: string;
	resource_url: string;
	resource_url_hash: string;
	method: string;
	payment_identifier: string | null;
	request_fingerprint: string;
	facilitator_transaction: string | null;
	status: X402PaymentState;
	send_status: ProviderRequestStatus;
	claimed_until: Date | null;
	delivered_at: Date | null;
	kept_at: Date | null;
	customer_id: string | null;
	agent_identity_id: string | null;
	authorization_policy_id: string | null;
	created_at: Date;
	updated_at: Date;
};
type DbX402PaymentOptional =
	| "id"
	| "payment_identifier"
	| "facilitator_transaction"
	| "status"
	| "send_status"
	| "claimed_until"
	| "delivered_at"
	| "kept_at"
	| "customer_id"
	| "agent_identity_id"
	| "authorization_policy_id"
	| "created_at"
	| "updated_at";
export type DbX402PaymentInsert = Omit<DbX402Payment, DbX402PaymentOptional> &
	Partial<Pick<DbX402Payment, DbX402PaymentOptional>>;
export type DbProviderWatchCursorInsert = InferInsertModel<
	typeof schema.providerWatchCursorSchema
>;
export type DbReportingValueInsert = InferInsertModel<
	typeof schema.reportingValueSchema
>;
export type DbProviderEventRecordInsert = InferInsertModel<
	typeof schema.providerEventRecordSchema
>;
export type DbWebhookEndpointInsert = InferInsertModel<
	typeof schema.webHookEndpointSchema
>;
export type DbWebhookDeliveryInsert = InferInsertModel<
	typeof schema.webhookDeliverySchema
>;
export type DbCheckoutSessionInsert = WithCurrency<
	InferInsertModel<typeof schema.checkoutSessionSchema>
>;
export type DbCheckoutSessionLineItemInsert = InferInsertModel<
	typeof schema.checkoutSessionLineItemSchema
>;
export type DbAuditLogInsert = InferInsertModel<typeof schema.auditLogSchema>;
export type DbUsageRecordInsert = InferInsertModel<
	typeof schema.usageRecordSchema
>;
export type DbPriceTierInsert = WithCurrency<
	InferInsertModel<typeof schema.priceTierSchema>
>;
export type DbPriceCurrencyOptionInsert = InferInsertModel<
	typeof schema.priceCurrencyOptionSchema
>;
export type DbPriceTierCurrencyOptionInsert = InferInsertModel<
	typeof schema.priceTierCurrencyOptionSchema
>;
export type DbSubscriptionScheduleInsert = InferInsertModel<
	typeof schema.subscriptionScheduleSchema
>;
export type DbDiscountProductInsert = InferInsertModel<
	typeof schema.discountProductSchema
>;
export type DbDiscountPriceInsert = InferInsertModel<
	typeof schema.discountPriceSchema
>;
export type DbDiscountCustomerInsert = InferInsertModel<
	typeof schema.discountCustomerSchema
>;
export type DbSessionEventInsert = InferInsertModel<
	typeof schema.sessionEventSchema
>;
