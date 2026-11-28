import type {
	DbAgentAuthorizationPolicy,
	DbAgentAuthorizationPolicyInsert,
	DbAgentAuthorizationPolicyLimit,
	DbAgentAuthorizationPolicyLimitInsert,
	DbAgentIdentity,
	DbAgentIdentityInsert,
	DbAgentOrder,
	DbAgentOrderApproval,
	DbAgentOrderApprovalInsert,
	DbAgentOrderInsert,
	DbAgentQuote,
	DbAgentQuoteInsert,
	DbAuditLog,
	DbEntitlementOverride,
	DbEntitlementOverrideInsert,
	DbAuditLogInsert,
	DbBenefit,
	DbBenefitFile,
	DbBenefitFileInsert,
	DbBenefitFulfillment,
	DbBenefitFulfillmentInsert,
	DbBenefitGrant,
	DbBenefitGrantInsert,
	DbBenefitInsert,
	DbBenefitOauthLink,
	DbBenefitOauthLinkInsert,
	DbCheckoutSession,
	DbCheckoutSessionInsert,
	DbCheckoutSessionLineItem,
	DbCheckoutSessionLineItemInsert,
	DbCreditNote,
	DbCreditNoteInsert,
	DbEmailDelivery,
	DbEmailDeliveryInsert,
	DbPluginHookDelivery,
	DbPluginHookDeliveryInsert,
	DbLimitUsageChange,
	DbLimitUsageChangeInsert,
	DbLimitUsageCounter,
	DbLimitUsageCounterInsert,
	DbCustomer,
	DbCustomerBalance,
	DbCustomerBalanceInsert,
	DbCustomerBalanceTransaction,
	DbCustomerBalanceTransactionInsert,
	DbBenefitPortalSession,
	DbBenefitPortalSessionInsert,
	DbCustomerPortalSession,
	DbCustomerPortalSessionInsert,
	DbCustomerInsert,
	DbCustomerMeterCredit,
	DbCustomerMeterCreditBalance,
	DbCustomerMeterCreditBalanceInsert,
	DbCustomerMeterCreditAdjustment,
	DbCustomerMeterCreditAdjustmentInsert,
	DbCustomerMeterCreditAllocation,
	DbCustomerMeterCreditAllocationInsert,
	DbCustomerMeterCreditConsumption,
	DbCustomerMeterCreditConsumptionInsert,
	DbCustomerMeterCreditInsert,
	DbCustomerMeterCreditRemainder,
	DbCustomerMeterCreditRemainderInsert,
	DbDiscount,
	DbDiscountCurrencyOption,
	DbDiscountCurrencyOptionInsert,
	DbDiscountCustomer,
	DbDiscountCustomerInsert,
	DbDiscountInsert,
	DbDiscountPrice,
	DbDiscountPriceInsert,
	DbDiscountProduct,
	DbDiscountProductInsert,
	DbDiscountCode,
	DbDiscountCodeInsert,
	DbDiscountRedemption,
	DbDiscountRedemptionInsert,
	DbEvent,
	DbEventInsert,
	DbEventObjectSequence,
	DbEventObjectSequenceInsert,
	DbIdempotencyRecord,
	DbIdempotencyRecordInsert,
	DbInvoice,
	DbInvoiceInsert,
	DbInvoiceLineItem,
	DbInvoiceLineItemInsert,
	DbInvoiceNumberSequence,
	DbInvoiceNumberSequenceInsert,
	DbLedgerEntry,
	DbLedgerEntryInsert,
	DbLedgerFinding,
	DbLedgerFindingInsert,
	DbLicenseKey,
	DbLicenseKeyActivation,
	DbLicenseKeyActivationInsert,
	DbLicenseKeyInsert,
	DbMeter,
	DbMeterInsert,
	DbMeterUsageRollup,
	DbOperatorApproval,
	DbOperatorApprovalInsert,
	DbMeterUsageRollupInsert,
	DbPaymentAttempt,
	DbPaymentAttemptInsert,
	DbPaymentAttemptMatchKey,
	DbPaymentAttemptMatchKeyInsert,
	DbPaymentInstanceState,
	DbPaymentInstanceStateInsert,
	DbProviderNetworkAccount,
	DbProviderNetworkAccountInsert,
	DbProviderNetworkHealth,
	DbProviderNetworkHealthInsert,
	DbPaymentIntent,
	DbPaymentIntentInsert,
	DbPaymentMethod,
	DbPaymentMethodInsert,
	DbPaymentReceipt,
	DbPaymentReceiptAllocation,
	DbPaymentReceiptAllocationInsert,
	DbVatBadDebtRelief,
	DbVatBadDebtReliefInsert,
	DbPaymentReceiptInsert,
	DbPaymentReservationGroup,
	DbPaymentReservationGroupInsert,
	DbPayout,
	DbPayoutInsert,
	DbPayoutLimitLock,
	DbPayoutLimitLockInsert,
	DbPrice,
	DbPriceCurrencyOption,
	DbPriceCurrencyOptionInsert,
	DbPriceInsert,
	DbPriceTier,
	DbPriceTierCurrencyOption,
	DbPriceTierCurrencyOptionInsert,
	DbPriceTierInsert,
	DbProduct,
	DbProductBenefit,
	DbProductBenefitInsert,
	DbProductInsert,
	DbProviderCallback,
	DbProviderCallbackInsert,
	DbProviderEventRecord,
	DbProviderEventRecordInsert,
	DbProviderWatchCursor,
	DbProviderWatchCursorInsert,
	DbRefund,
	DbRefundInsert,
	DbRefundParty,
	DbRefundPartyInsert,
	DbReportingValue,
	DbReportingValueInsert,
	DbRevenueRecognitionSlice,
	DbRevenueRecognitionSliceInsert,
	DbSessionEvent,
	DbSessionEventInsert,
	DbSubscription,
	DbSubscriptionInsert,
	DbSubscriptionItem,
	DbSubscriptionItemInsert,
	DbSubscriptionSchedule,
	DbSubscriptionScheduleInsert,
	DbSubscriptionSeat,
	DbSubscriptionSeatInsert,
	DbTestClock,
	DbTestClockInsert,
	DbPaymentLink,
	DbPaymentLinkInsert,
	DbTransaction,
	DbTransactionInsert,
	DbUsageAlert,
	DbUsageAlertInsert,
	DbUsageEvent,
	DbUsageEventInsert,
	DbUsageRecord,
	DbUsageRecordInsert,
	DbWebhookDelivery,
	DbWebhookDeliveryInsert,
	DbWebhookEndpoint,
	DbWebhookEndpointInsert,
	DbX402Payment,
	DbX402PaymentInsert,
} from "@/core/types/db/schema/db";

type DefaultUpdate<TInsert extends Record<string, unknown>> = Partial<TInsert>;

export type ModelMap = {
	agent_identities: {
		select: DbAgentIdentity;
		insert: DbAgentIdentityInsert;
		update: DefaultUpdate<DbAgentIdentityInsert>;
	};
	agent_authorization_policies: {
		select: DbAgentAuthorizationPolicy;
		insert: DbAgentAuthorizationPolicyInsert;
		update: DefaultUpdate<DbAgentAuthorizationPolicyInsert>;
	};
	agent_authorization_policy_limits: {
		select: DbAgentAuthorizationPolicyLimit;
		insert: DbAgentAuthorizationPolicyLimitInsert;
		update: DefaultUpdate<DbAgentAuthorizationPolicyLimitInsert>;
	};
	agent_quotes: {
		select: DbAgentQuote;
		insert: DbAgentQuoteInsert;
		update: DefaultUpdate<DbAgentQuoteInsert>;
	};
	agent_orders: {
		select: DbAgentOrder;
		insert: DbAgentOrderInsert;
		update: DefaultUpdate<DbAgentOrderInsert>;
	};
	agent_order_approvals: {
		select: DbAgentOrderApproval;
		insert: DbAgentOrderApprovalInsert;
		update: DefaultUpdate<DbAgentOrderApprovalInsert>;
	};
	customers: {
		select: DbCustomer;
		insert: DbCustomerInsert;
		update: DefaultUpdate<DbCustomerInsert>;
	};
	customer_balances: {
		select: DbCustomerBalance;
		insert: DbCustomerBalanceInsert;
		update: DefaultUpdate<DbCustomerBalanceInsert>;
	};
	customer_balance_transactions: {
		select: DbCustomerBalanceTransaction;
		insert: DbCustomerBalanceTransactionInsert;
		update: DefaultUpdate<DbCustomerBalanceTransactionInsert>;
	};
	benefit_portal_sessions: {
		select: DbBenefitPortalSession;
		insert: DbBenefitPortalSessionInsert;
		update: DefaultUpdate<DbBenefitPortalSessionInsert>;
	};
	customer_portal_sessions: {
		select: DbCustomerPortalSession;
		insert: DbCustomerPortalSessionInsert;
		update: DefaultUpdate<DbCustomerPortalSessionInsert>;
	};
	products: {
		select: DbProduct;
		insert: DbProductInsert;
		update: DefaultUpdate<DbProductInsert>;
	};
	prices: {
		select: DbPrice;
		insert: DbPriceInsert;
		update: DefaultUpdate<DbPriceInsert>;
	};
	price_currency_options: {
		select: DbPriceCurrencyOption;
		insert: DbPriceCurrencyOptionInsert;
		update: DefaultUpdate<DbPriceCurrencyOptionInsert>;
	};
	price_tiers: {
		select: DbPriceTier;
		insert: DbPriceTierInsert;
		update: DefaultUpdate<DbPriceTierInsert>;
	};
	price_tier_currency_options: {
		select: DbPriceTierCurrencyOption;
		insert: DbPriceTierCurrencyOptionInsert;
		update: DefaultUpdate<DbPriceTierCurrencyOptionInsert>;
	};
	payment_methods: {
		select: DbPaymentMethod;
		insert: DbPaymentMethodInsert;
		update: DefaultUpdate<DbPaymentMethodInsert>;
	};
	discounts: {
		select: DbDiscount;
		insert: DbDiscountInsert;
		update: DefaultUpdate<DbDiscountInsert>;
	};
	discount_currency_options: {
		select: DbDiscountCurrencyOption;
		insert: DbDiscountCurrencyOptionInsert;
		update: DefaultUpdate<DbDiscountCurrencyOptionInsert>;
	};
	discount_products: {
		select: DbDiscountProduct;
		insert: DbDiscountProductInsert;
		update: DefaultUpdate<DbDiscountProductInsert>;
	};
	discount_prices: {
		select: DbDiscountPrice;
		insert: DbDiscountPriceInsert;
		update: DefaultUpdate<DbDiscountPriceInsert>;
	};
	discount_customers: {
		select: DbDiscountCustomer;
		insert: DbDiscountCustomerInsert;
		update: DefaultUpdate<DbDiscountCustomerInsert>;
	};
	discount_codes: {
		select: DbDiscountCode;
		insert: DbDiscountCodeInsert;
		update: DefaultUpdate<DbDiscountCodeInsert>;
	};
	discount_redemptions: {
		select: DbDiscountRedemption;
		insert: DbDiscountRedemptionInsert;
		update: DefaultUpdate<DbDiscountRedemptionInsert>;
	};
	subscriptions: {
		select: DbSubscription;
		insert: DbSubscriptionInsert;
		update: DefaultUpdate<DbSubscriptionInsert>;
	};
	subscription_items: {
		select: DbSubscriptionItem;
		insert: DbSubscriptionItemInsert;
		update: DefaultUpdate<DbSubscriptionItemInsert>;
	};
	subscription_seats: {
		select: DbSubscriptionSeat;
		insert: DbSubscriptionSeatInsert;
		update: DefaultUpdate<DbSubscriptionSeatInsert>;
	};
	subscription_schedules: {
		select: DbSubscriptionSchedule;
		insert: DbSubscriptionScheduleInsert;
		update: DefaultUpdate<DbSubscriptionScheduleInsert>;
	};
	usage_records: {
		select: DbUsageRecord;
		insert: DbUsageRecordInsert;
		update: DefaultUpdate<DbUsageRecordInsert>;
	};
	invoices: {
		select: DbInvoice;
		insert: DbInvoiceInsert;
		update: DefaultUpdate<DbInvoiceInsert>;
	};
	invoice_line_items: {
		select: DbInvoiceLineItem;
		insert: DbInvoiceLineItemInsert;
		update: DefaultUpdate<DbInvoiceLineItemInsert>;
	};
	credit_notes: {
		select: DbCreditNote;
		insert: DbCreditNoteInsert;
		update: DefaultUpdate<DbCreditNoteInsert>;
	};
	email_deliveries: {
		select: DbEmailDelivery;
		insert: DbEmailDeliveryInsert;
		update: DefaultUpdate<DbEmailDeliveryInsert>;
	};
	plugin_hook_deliveries: {
		select: DbPluginHookDelivery;
		insert: DbPluginHookDeliveryInsert;
		update: DefaultUpdate<DbPluginHookDeliveryInsert>;
	};
	limit_usage_counters: {
		select: DbLimitUsageCounter;
		insert: DbLimitUsageCounterInsert;
		update: DefaultUpdate<DbLimitUsageCounterInsert>;
	};
	limit_usage_changes: {
		select: DbLimitUsageChange;
		insert: DbLimitUsageChangeInsert;
		update: DefaultUpdate<DbLimitUsageChangeInsert>;
	};
	invoice_number_sequences: {
		select: DbInvoiceNumberSequence;
		insert: DbInvoiceNumberSequenceInsert;
		update: DefaultUpdate<DbInvoiceNumberSequenceInsert>;
	};
	events: {
		select: DbEvent;
		insert: DbEventInsert;
		update: DefaultUpdate<DbEventInsert>;
	};
	event_object_sequences: {
		select: DbEventObjectSequence;
		insert: DbEventObjectSequenceInsert;
		update: DefaultUpdate<DbEventObjectSequenceInsert>;
	};
	idempotency_records: {
		select: DbIdempotencyRecord;
		insert: DbIdempotencyRecordInsert;
		update: DefaultUpdate<DbIdempotencyRecordInsert>;
	};
	provider_event_records: {
		select: DbProviderEventRecord;
		insert: DbProviderEventRecordInsert;
		update: DefaultUpdate<DbProviderEventRecordInsert>;
	};
	provider_watch_cursors: {
		select: DbProviderWatchCursor;
		insert: DbProviderWatchCursorInsert;
		update: DefaultUpdate<DbProviderWatchCursorInsert>;
	};
	webhook_endpoints: {
		select: DbWebhookEndpoint;
		insert: DbWebhookEndpointInsert;
		update: DefaultUpdate<DbWebhookEndpointInsert>;
	};
	webhook_deliveries: {
		select: DbWebhookDelivery;
		insert: DbWebhookDeliveryInsert;
		update: DefaultUpdate<DbWebhookDeliveryInsert>;
	};
	checkout_sessions: {
		select: DbCheckoutSession;
		insert: DbCheckoutSessionInsert;
		update: DefaultUpdate<DbCheckoutSessionInsert>;
	};
	checkout_session_line_items: {
		select: DbCheckoutSessionLineItem;
		insert: DbCheckoutSessionLineItemInsert;
		update: DefaultUpdate<DbCheckoutSessionLineItemInsert>;
	};
	session_events: {
		select: DbSessionEvent;
		insert: DbSessionEventInsert;
		update: DefaultUpdate<DbSessionEventInsert>;
	};
	payment_intents: {
		select: DbPaymentIntent;
		insert: DbPaymentIntentInsert;
		update: DefaultUpdate<DbPaymentIntentInsert>;
	};
	payment_attempts: {
		select: DbPaymentAttempt;
		insert: DbPaymentAttemptInsert;
		update: DefaultUpdate<DbPaymentAttemptInsert>;
	};
	payment_attempt_match_keys: {
		select: DbPaymentAttemptMatchKey;
		insert: DbPaymentAttemptMatchKeyInsert;
		update: DefaultUpdate<DbPaymentAttemptMatchKeyInsert>;
	};
	payment_reservation_groups: {
		select: DbPaymentReservationGroup;
		insert: DbPaymentReservationGroupInsert;
		update: DefaultUpdate<DbPaymentReservationGroupInsert>;
	};
	payment_instance_state: {
		select: DbPaymentInstanceState;
		insert: DbPaymentInstanceStateInsert;
		update: DefaultUpdate<DbPaymentInstanceStateInsert>;
	};
	provider_network_accounts: {
		select: DbProviderNetworkAccount;
		insert: DbProviderNetworkAccountInsert;
		update: DefaultUpdate<DbProviderNetworkAccountInsert>;
	};
	provider_network_health: {
		select: DbProviderNetworkHealth;
		insert: DbProviderNetworkHealthInsert;
		update: DefaultUpdate<DbProviderNetworkHealthInsert>;
	};
	operator_approvals: {
		select: DbOperatorApproval;
		insert: DbOperatorApprovalInsert;
		update: DefaultUpdate<DbOperatorApprovalInsert>;
	};
	x402_payments: {
		select: DbX402Payment;
		insert: DbX402PaymentInsert;
		update: DefaultUpdate<DbX402PaymentInsert>;
	};
	refunds: {
		select: DbRefund;
		insert: DbRefundInsert;
		update: DefaultUpdate<DbRefundInsert>;
	};
	refund_parties: {
		select: DbRefundParty;
		insert: DbRefundPartyInsert;
		update: DefaultUpdate<DbRefundPartyInsert>;
	};
	reporting_values: {
		select: DbReportingValue;
		insert: DbReportingValueInsert;
		update: DefaultUpdate<DbReportingValueInsert>;
	};
	payouts: {
		select: DbPayout;
		insert: DbPayoutInsert;
		update: DefaultUpdate<DbPayoutInsert>;
	};
	payout_limit_locks: {
		select: DbPayoutLimitLock;
		insert: DbPayoutLimitLockInsert;
		update: DefaultUpdate<DbPayoutLimitLockInsert>;
	};
	benefits: {
		select: DbBenefit;
		insert: DbBenefitInsert;
		update: DefaultUpdate<DbBenefitInsert>;
	};
	product_benefits: {
		select: DbProductBenefit;
		insert: DbProductBenefitInsert;
		update: DefaultUpdate<DbProductBenefitInsert>;
	};
	benefit_grants: {
		select: DbBenefitGrant;
		insert: DbBenefitGrantInsert;
		update: DefaultUpdate<DbBenefitGrantInsert>;
	};
	benefit_fulfillments: {
		select: DbBenefitFulfillment;
		insert: DbBenefitFulfillmentInsert;
		update: DefaultUpdate<DbBenefitFulfillmentInsert>;
	};
	benefit_oauth_links: {
		select: DbBenefitOauthLink;
		insert: DbBenefitOauthLinkInsert;
		update: DefaultUpdate<DbBenefitOauthLinkInsert>;
	};
	benefit_files: {
		select: DbBenefitFile;
		insert: DbBenefitFileInsert;
		update: DefaultUpdate<DbBenefitFileInsert>;
	};
	license_keys: {
		select: DbLicenseKey;
		insert: DbLicenseKeyInsert;
		update: DefaultUpdate<DbLicenseKeyInsert>;
	};
	license_key_activations: {
		select: DbLicenseKeyActivation;
		insert: DbLicenseKeyActivationInsert;
		update: DefaultUpdate<DbLicenseKeyActivationInsert>;
	};
	customer_meter_credits: {
		select: DbCustomerMeterCredit;
		insert: DbCustomerMeterCreditInsert;
		update: DefaultUpdate<DbCustomerMeterCreditInsert>;
	};
	meters: {
		select: DbMeter;
		insert: DbMeterInsert;
		update: DefaultUpdate<DbMeterInsert>;
	};
	meter_usage_rollups: {
		select: DbMeterUsageRollup;
		insert: DbMeterUsageRollupInsert;
		update: DefaultUpdate<DbMeterUsageRollupInsert>;
	};
	customer_meter_credit_balances: {
		select: DbCustomerMeterCreditBalance;
		insert: DbCustomerMeterCreditBalanceInsert;
		update: DefaultUpdate<DbCustomerMeterCreditBalanceInsert>;
	};
	usage_events: {
		select: DbUsageEvent;
		insert: DbUsageEventInsert;
		update: DefaultUpdate<DbUsageEventInsert>;
	};
	usage_alerts: {
		select: DbUsageAlert;
		insert: DbUsageAlertInsert;
		update: DefaultUpdate<DbUsageAlertInsert>;
	};
	customer_meter_credit_consumptions: {
		select: DbCustomerMeterCreditConsumption;
		insert: DbCustomerMeterCreditConsumptionInsert;
		update: DefaultUpdate<DbCustomerMeterCreditConsumptionInsert>;
	};
	customer_meter_credit_adjustments: {
		select: DbCustomerMeterCreditAdjustment;
		insert: DbCustomerMeterCreditAdjustmentInsert;
		update: DefaultUpdate<DbCustomerMeterCreditAdjustmentInsert>;
	};
	customer_meter_credit_allocations: {
		select: DbCustomerMeterCreditAllocation;
		insert: DbCustomerMeterCreditAllocationInsert;
		update: DefaultUpdate<DbCustomerMeterCreditAllocationInsert>;
	};
	customer_meter_credit_remainders: {
		select: DbCustomerMeterCreditRemainder;
		insert: DbCustomerMeterCreditRemainderInsert;
		update: DefaultUpdate<DbCustomerMeterCreditRemainderInsert>;
	};
	transactions: {
		select: DbTransaction;
		insert: DbTransactionInsert;
		update: DefaultUpdate<DbTransactionInsert>;
	};
	ledger_entries: {
		select: DbLedgerEntry;
		insert: DbLedgerEntryInsert;
		update: DefaultUpdate<DbLedgerEntryInsert>;
	};
	ledger_findings: {
		select: DbLedgerFinding;
		insert: DbLedgerFindingInsert;
		update: DefaultUpdate<DbLedgerFindingInsert>;
	};
	revenue_recognition_slices: {
		select: DbRevenueRecognitionSlice;
		insert: DbRevenueRecognitionSliceInsert;
		update: DefaultUpdate<DbRevenueRecognitionSliceInsert>;
	};
	payment_receipts: {
		select: DbPaymentReceipt;
		insert: DbPaymentReceiptInsert;
		update: DefaultUpdate<DbPaymentReceiptInsert>;
	};
	payment_receipt_allocations: {
		select: DbPaymentReceiptAllocation;
		insert: DbPaymentReceiptAllocationInsert;
		update: DefaultUpdate<DbPaymentReceiptAllocationInsert>;
	};
	vat_bad_debt_reliefs: {
		select: DbVatBadDebtRelief;
		insert: DbVatBadDebtReliefInsert;
		update: DefaultUpdate<DbVatBadDebtReliefInsert>;
	};
	provider_callbacks: {
		select: DbProviderCallback;
		insert: DbProviderCallbackInsert;
		update: DefaultUpdate<DbProviderCallbackInsert>;
	};
	audit_logs: {
		select: DbAuditLog;
		insert: DbAuditLogInsert;
		update: DefaultUpdate<DbAuditLogInsert>;
	};
	test_clocks: {
		select: DbTestClock;
		insert: DbTestClockInsert;
		update: DefaultUpdate<DbTestClockInsert>;
	};
	entitlement_overrides: {
		select: DbEntitlementOverride;
		insert: DbEntitlementOverrideInsert;
		update: DefaultUpdate<DbEntitlementOverrideInsert>;
	};
	payment_links: {
		select: DbPaymentLink;
		insert: DbPaymentLinkInsert;
		update: DefaultUpdate<DbPaymentLinkInsert>;
	};
};

export type ModelName = keyof ModelMap;
