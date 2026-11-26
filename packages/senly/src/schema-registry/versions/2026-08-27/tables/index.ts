import { agentAuthorizationPolicySchema } from "./agent-authorization-policies";
import { agentAuthorizationPolicyLimitSchema } from "./agent-authorization-policy-limits";
import { agentIdentitySchema } from "./agent-identities";
import { agentOrderApprovalSchema } from "./agent-order-approvals";
import { agentOrderSchema } from "./agent-orders";
import { agentQuoteSchema } from "./agent-quotes";
import { auditLogSchema } from "./audit-logs";
import { benefitFileSchema } from "./benefit-files";
import { benefitFulfillmentSchema } from "./benefit-fulfillments";
import { benefitGrantSchema } from "./benefit-grants";
import { benefitOauthLinkSchema } from "./benefit-oauth-links";
import { benefitPortalSessionSchema } from "./benefit-portal-sessions";
import { benefitSchema } from "./benefits";
import { checkoutSessionLineItemSchema } from "./checkout-session-line-items";
import { checkoutSessionSchema } from "./checkout-sessions";
import { creditNoteSchema } from "./credit-notes";
import { customerBalanceTransactionSchema } from "./customer-balance-transactions";
import { customerBalanceSchema } from "./customer-balances";
import { customerMeterCreditAdjustmentSchema } from "./customer-meter-credit-adjustments";
import { customerMeterCreditAllocationSchema } from "./customer-meter-credit-allocations";
import { customerMeterCreditBalanceSchema } from "./customer-meter-credit-balances";
import { customerMeterCreditConsumptionSchema } from "./customer-meter-credit-consumptions";
import { customerMeterCreditRemainderSchema } from "./customer-meter-credit-remainders";
import { customerMeterCreditSchema } from "./customer-meter-credits";
import { customerPortalSessionSchema } from "./customer-portal-sessions";
import { customerSchema } from "./customers";
import { discountCodeSchema } from "./discount-codes";
import { discountCurrencyOptionSchema } from "./discount-currency-options";
import { discountCustomerSchema } from "./discount-customers";
import { discountPriceSchema } from "./discount-prices";
import { discountProductSchema } from "./discount-products";
import { discountRedemptionSchema } from "./discount-redemptions";
import { discountSchema } from "./discounts";
import { emailDeliverySchema } from "./email-deliveries";
import { entitlementOverrideSchema } from "./entitlement-overrides";
import { eventSchema } from "./events";
import { idempotencyRecordSchema } from "./idempotency-records";
import { invoiceLineItemSchema } from "./invoice-line-items";
import { invoiceNumberSequenceSchema } from "./invoice-number-sequences";
import { invoiceSchema } from "./invoices";
import { ledgerEntrySchema } from "./ledger-entries";
import { ledgerFindingSchema } from "./ledger-findings";
import { licenseKeyActivationSchema } from "./license-key-activations";
import { licenseKeySchema } from "./license-keys";
import { limitUsageChangeSchema } from "./limit-usage-changes";
import { limitUsageCounterSchema } from "./limit-usage-counters";
import { meterUsageRollupSchema } from "./meter-usage-rollups";
import { meterSchema } from "./meters";
import { paymentAttemptMatchKeySchema } from "./payment-attempt-match-keys";
import { paymentAttemptSchema } from "./payment-attempts";
import { paymentInstanceStateSchema } from "./payment-instance-state";
import { paymentIntentSchema } from "./payment-intents";
import { paymentLinkSchema } from "./payment-links";
import { paymentMethodSchema } from "./payment-methods";
import { paymentReceiptAllocationSchema } from "./payment-receipt-allocations";
import { paymentReceiptSchema } from "./payment-receipts";
import { paymentReservationGroupSchema } from "./payment-reservation-groups";
import { payoutLimitLockSchema } from "./payout-limit-locks";
import { payoutSchema } from "./payouts";
import { pluginHookDeliverySchema } from "./plugin-hook-deliveries";
import { priceCurrencyOptionSchema } from "./price-currency-options";
import { priceTierCurrencyOptionSchema } from "./price-tier-currency-options";
import { priceTierSchema } from "./price-tiers";
import { priceSchema } from "./prices";
import { productBenefitSchema } from "./product-benefits";
import { productSchema } from "./products";
import { providerCallbackSchema } from "./provider-callbacks";
import { providerEventRecordSchema } from "./provider-event-records";
import { providerNetworkAccountSchema } from "./provider-network-accounts";
import { providerWatchCursorSchema } from "./provider-watch-cursors";
import { refundSchema } from "./refunds";
import { reportingValueSchema } from "./reporting-values";
import { revenueRecognitionSliceSchema } from "./revenue-recognition-slices";
import { sessionEventSchema } from "./session-events";
import { subscriptionItemSchema } from "./subscription-items";
import { subscriptionScheduleSchema } from "./subscription-schedules";
import { subscriptionSeatSchema } from "./subscription-seats";
import { subscriptionSchema } from "./subscriptions";
import { testClockSchema } from "./test-clocks";
import { transactionSchema } from "./transactions";
import { usageAlertSchema } from "./usage-alerts";
import { usageEventSchema } from "./usage-events";
import { usageRecordSchema } from "./usage-records";
import { webhookDeliverySchema } from "./webhook-deliveries";
import { webHookEndpointSchema } from "./webhook-endpoints";

export { agentAuthorizationPolicySchema } from "./agent-authorization-policies";
export { agentAuthorizationPolicyLimitSchema } from "./agent-authorization-policy-limits";
export { agentIdentitySchema } from "./agent-identities";
export { agentOrderApprovalSchema } from "./agent-order-approvals";
export { agentOrderSchema } from "./agent-orders";
export { agentQuoteSchema } from "./agent-quotes";
export { auditLogSchema } from "./audit-logs";
export { benefitFileSchema } from "./benefit-files";
export { benefitFulfillmentSchema } from "./benefit-fulfillments";
export { benefitGrantSchema } from "./benefit-grants";
export { benefitOauthLinkSchema } from "./benefit-oauth-links";
export { benefitPortalSessionSchema } from "./benefit-portal-sessions";
export { benefitSchema } from "./benefits";
export { checkoutSessionLineItemSchema } from "./checkout-session-line-items";
export { checkoutSessionSchema } from "./checkout-sessions";
export { creditNoteSchema } from "./credit-notes";
export { customerBalanceSchema } from "./customer-balances";
export { customerBalanceTransactionSchema } from "./customer-balance-transactions";
export { customerMeterCreditAdjustmentSchema } from "./customer-meter-credit-adjustments";
export { customerMeterCreditAllocationSchema } from "./customer-meter-credit-allocations";
export { customerMeterCreditBalanceSchema } from "./customer-meter-credit-balances";
export { customerMeterCreditConsumptionSchema } from "./customer-meter-credit-consumptions";
export { customerMeterCreditRemainderSchema } from "./customer-meter-credit-remainders";
export { customerMeterCreditSchema } from "./customer-meter-credits";
export { customerPortalSessionSchema } from "./customer-portal-sessions";
export { customerSchema } from "./customers";
export { discountCustomerSchema } from "./discount-customers";
export { emailDeliverySchema } from "./email-deliveries";
export { entitlementOverrideSchema } from "./entitlement-overrides";
export { discountPriceSchema } from "./discount-prices";
export { discountProductSchema } from "./discount-products";
export { discountCodeSchema } from "./discount-codes";
export { discountCurrencyOptionSchema } from "./discount-currency-options";
export { discountRedemptionSchema } from "./discount-redemptions";
export { discountSchema } from "./discounts";
export { eventSchema } from "./events";
export { idempotencyRecordSchema } from "./idempotency-records";
export { invoiceLineItemSchema } from "./invoice-line-items";
export { invoiceNumberSequenceSchema } from "./invoice-number-sequences";
export { invoiceSchema } from "./invoices";
export { ledgerEntrySchema } from "./ledger-entries";
export { ledgerFindingSchema } from "./ledger-findings";
export { licenseKeyActivationSchema } from "./license-key-activations";
export { licenseKeySchema } from "./license-keys";
export { limitUsageChangeSchema } from "./limit-usage-changes";
export { limitUsageCounterSchema } from "./limit-usage-counters";
export { meterSchema } from "./meters";
export { meterUsageRollupSchema } from "./meter-usage-rollups";
export { paymentAttemptMatchKeySchema } from "./payment-attempt-match-keys";
export { paymentAttemptSchema } from "./payment-attempts";
export { paymentInstanceStateSchema } from "./payment-instance-state";
export { paymentIntentSchema } from "./payment-intents";
export { paymentMethodSchema } from "./payment-methods";
export { paymentReceiptAllocationSchema } from "./payment-receipt-allocations";
export { paymentReceiptSchema } from "./payment-receipts";
export { paymentReservationGroupSchema } from "./payment-reservation-groups";
export { payoutLimitLockSchema } from "./payout-limit-locks";
export { payoutSchema } from "./payouts";
export { pluginHookDeliverySchema } from "./plugin-hook-deliveries";
export { priceCurrencyOptionSchema } from "./price-currency-options";
export { priceTierCurrencyOptionSchema } from "./price-tier-currency-options";
export { priceTierSchema } from "./price-tiers";
export { priceSchema } from "./prices";
export { productBenefitSchema } from "./product-benefits";
export { productSchema } from "./products";
export { providerCallbackSchema } from "./provider-callbacks";
export { providerEventRecordSchema } from "./provider-event-records";
export { providerNetworkAccountSchema } from "./provider-network-accounts";
export { providerWatchCursorSchema } from "./provider-watch-cursors";
export { refundSchema } from "./refunds";
export { reportingValueSchema } from "./reporting-values";
export { revenueRecognitionSliceSchema } from "./revenue-recognition-slices";
export { sessionEventSchema } from "./session-events";
export { subscriptionItemSchema } from "./subscription-items";
export { subscriptionScheduleSchema } from "./subscription-schedules";
export { subscriptionSeatSchema } from "./subscription-seats";
export { subscriptionSchema } from "./subscriptions";
export { testClockSchema } from "./test-clocks";
export { paymentLinkSchema } from "./payment-links";
export { transactionSchema } from "./transactions";
export { usageAlertSchema } from "./usage-alerts";
export { usageEventSchema } from "./usage-events";
export { usageRecordSchema } from "./usage-records";
export { webhookDeliverySchema } from "./webhook-deliveries";
export { webHookEndpointSchema } from "./webhook-endpoints";

export const tables_2026_08_27 = {
	customerSchema: customerSchema,
	customerBalanceSchema: customerBalanceSchema,
	customerBalanceTransactionSchema: customerBalanceTransactionSchema,
	agentIdentitySchema: agentIdentitySchema,
	agentAuthorizationPolicySchema: agentAuthorizationPolicySchema,
	agentAuthorizationPolicyLimitSchema: agentAuthorizationPolicyLimitSchema,
	productSchema: productSchema,
	priceSchema: priceSchema,
	priceCurrencyOptionSchema: priceCurrencyOptionSchema,
	priceTierSchema: priceTierSchema,
	priceTierCurrencyOptionSchema: priceTierCurrencyOptionSchema,
	paymentMethodSchema: paymentMethodSchema,
	discountSchema: discountSchema,
	discountCurrencyOptionSchema: discountCurrencyOptionSchema,
	discountProductSchema: discountProductSchema,
	discountPriceSchema: discountPriceSchema,
	discountCustomerSchema: discountCustomerSchema,
	discountCodeSchema: discountCodeSchema,
	discountRedemptionSchema: discountRedemptionSchema,
	subscriptionSchema: subscriptionSchema,
	subscriptionItemSchema: subscriptionItemSchema,
	usageRecordSchema: usageRecordSchema,
	meterSchema: meterSchema,
	usageEventSchema: usageEventSchema,
	meterUsageRollupSchema: meterUsageRollupSchema,
	invoiceSchema: invoiceSchema,
	invoiceLineItemSchema: invoiceLineItemSchema,
	eventSchema: eventSchema,
	idempotencyRecordSchema: idempotencyRecordSchema,
	webHookEndpointSchema: webHookEndpointSchema,
	webhookDeliverySchema: webhookDeliverySchema,
	checkoutSessionSchema: checkoutSessionSchema,
	checkoutSessionLineItemSchema: checkoutSessionLineItemSchema,
	sessionEventSchema: sessionEventSchema,
	paymentIntentSchema: paymentIntentSchema,
	paymentAttemptSchema: paymentAttemptSchema,
	paymentReservationGroupSchema: paymentReservationGroupSchema,
	paymentAttemptMatchKeySchema: paymentAttemptMatchKeySchema,
	paymentInstanceStateSchema: paymentInstanceStateSchema,
	providerNetworkAccountSchema: providerNetworkAccountSchema,
	providerWatchCursorSchema: providerWatchCursorSchema,
	transactionSchema: transactionSchema,
	paymentReceiptSchema: paymentReceiptSchema,
	paymentReceiptAllocationSchema: paymentReceiptAllocationSchema,
	providerEventRecordSchema: providerEventRecordSchema,
	agentQuoteSchema: agentQuoteSchema,
	agentOrderSchema: agentOrderSchema,
	agentOrderApprovalSchema: agentOrderApprovalSchema,
	auditLogSchema: auditLogSchema,
	subscriptionScheduleSchema: subscriptionScheduleSchema,
	refundSchema: refundSchema,
	reportingValueSchema: reportingValueSchema,
	revenueRecognitionSliceSchema: revenueRecognitionSliceSchema,
	payoutSchema: payoutSchema,
	payoutLimitLockSchema: payoutLimitLockSchema,
	ledgerEntrySchema: ledgerEntrySchema,
	ledgerFindingSchema: ledgerFindingSchema,
	benefitSchema: benefitSchema,
	productBenefitSchema: productBenefitSchema,
	benefitGrantSchema: benefitGrantSchema,
	licenseKeySchema: licenseKeySchema,
	licenseKeyActivationSchema: licenseKeyActivationSchema,
	customerMeterCreditSchema: customerMeterCreditSchema,
	customerMeterCreditBalanceSchema: customerMeterCreditBalanceSchema,
	customerMeterCreditConsumptionSchema: customerMeterCreditConsumptionSchema,
	customerMeterCreditAdjustmentSchema: customerMeterCreditAdjustmentSchema,
	customerMeterCreditAllocationSchema: customerMeterCreditAllocationSchema,
	customerMeterCreditRemainderSchema: customerMeterCreditRemainderSchema,
	subscriptionSeatSchema: subscriptionSeatSchema,
	benefitFulfillmentSchema: benefitFulfillmentSchema,
	benefitOauthLinkSchema: benefitOauthLinkSchema,
	benefitFileSchema: benefitFileSchema,
	testClockSchema: testClockSchema,
	providerCallbackSchema: providerCallbackSchema,
	invoiceNumberSequenceSchema: invoiceNumberSequenceSchema,
	entitlementOverrideSchema: entitlementOverrideSchema,
	customerPortalSessionSchema: customerPortalSessionSchema,
	usageAlertSchema: usageAlertSchema,
	paymentLinkSchema: paymentLinkSchema,
	creditNoteSchema: creditNoteSchema,
	emailDeliverySchema: emailDeliverySchema,
	pluginHookDeliverySchema: pluginHookDeliverySchema,
	benefitPortalSessionSchema: benefitPortalSessionSchema,
	limitUsageCounterSchema: limitUsageCounterSchema,
	limitUsageChangeSchema: limitUsageChangeSchema,
} as const;
