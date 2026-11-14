import {
	ApiError,
	CodedError,
	type CursorParam,
	InvalidCursorError,
	TestClockAdvancingError,
	TestClockCustomerLimitError,
	TestClockNotFoundError,
	type TestClockOutcomeName,
} from "@senly/errors";
import type { PaymentError } from "@senly/errors/types";
import { webhookDeliveryLifecycle } from "@senly/machines";
import { agentQuoteLifecycle } from "@senly/machines/agent_quote/agent_quote.transition.machine";
import { checkoutSessionLifecycle } from "@senly/machines/checkout_session/checkout_session.transition.machine";
import { IdempotencyRecordStatus } from "@senly/machines/idempotency_record/idempotency_record.machine";
import { idempotencyRecordLifecycle } from "@senly/machines/idempotency_record/idempotency_record.transition.machine";
import { invoiceLifecycle } from "@senly/machines/invoice/invoice.transition.machine";
import { licenseKeyLifecycle } from "@senly/machines/license_key/license_key.transition.machine";
import { paymentIntentLifecycle } from "@senly/machines/payment_intent/payment_intent.transition.machine";
import { seatLifecycle } from "@senly/machines/seat/seat.transition.machine";
import {
	canTransitionSubscription,
	transitionSubscription,
} from "@senly/machines/subscription/subscription.transition.machine";
import type {
	AuditAction,
	AuditActor,
	BillingInterval,
	CheckoutSessionMode,
	Currency,
	Discount,
	EmailDeliveryStatus,
	Price,
	Product,
	Providers,
	RefundReason,
	UsageAggregation,
} from "@senly/shared";
import {
	AgentQuoteStatus,
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	CheckoutSessionStatus,
	CollectionMethod,
	EventsEnum,
	InvoiceBillingReason,
	InvoiceStatus,
	LicenseKeyStatus,
	Model,
	PaymentIntentStatus,
	PaymentProviders,
	PayoutStatus,
	PluginHookDeliveryStatus,
	ProviderCallbackKind,
	ProviderCallbackOutcome,
	ProrationBehavior,
	RefundStatus,
	SeatStatus,
	SubscriptionStatus,
	TestClockStatus,
	TrialMissingPaymentMethod,
	WebHookStatus,
	WebHookTrigger,
	WebhookEndpointDisabledReason,
	WebhookEventShape,
} from "@senly/shared";
import { uuidv7 } from "uuidv7";
import * as z from "zod";

import { REVOCABLE_ON_BENEFIT_DELETE_GRANT_STATUSES } from "@/core/benefits/grant-statuses";
import { withCheckoutChargeSnapshot } from "@/core/checkout/charge-snapshot";
import { withSupersededPaymentIntent } from "@/core/checkout/superseded-payment-intents";
import {
	requireDatabaseTransaction,
	runInSavepoint,
	runWithTransaction,
} from "@/core/context";
import { currentClock, now, realClock } from "@/core/context/clock";
import {
	applyBalanceOnFinalize,
	applyBalanceToOpenInvoices,
	creditBalance,
	type CustomerBalanceEffectsInput,
	type CustomerBalanceWriter,
	type InvoiceFinalizationBalance,
	isBalanceFundingIntent,
	lockOpenInvoicesForBalance,
	returnAppliedBalance,
} from "@/core/customer-balance";
import {
	generateAccountReference,
	normalizeAccountReference,
} from "@/core/customer-balance/account-reference";
import { resolveDiscountApplicability } from "@/core/discounts/applicability";
import { discountAvailability } from "@/core/discounts/availability";
import {
	allocateByAmount,
	calculateDiscountAmount,
	type DiscountStackCandidate,
	type DiscountStackingConfig,
	resolveDiscountStacking,
	stackDiscounts,
} from "@/core/discounts/stack";
import {
	additionalDiscountIdsColumn,
	additionalSessionDiscountsColumn,
	requestedDiscountIds,
	sameDiscountStack,
	sessionDiscountRefs,
	subscriptionDiscountIds,
} from "@/core/discounts/stored-stack";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import {
	CREDIT_NOTE_NUMBER_PREFIX,
	createInvoiceNumberAllocator,
} from "@/core/invoices/invoice-number";
import type { PartialPaymentsSetting } from "@/core/invoices/partial-payments";
import { postInvoiceFinalized, postInvoiceVoided } from "@/core/ledger/accrual";
import {
	calculateLineTax,
	type LineTax,
	type LineTaxCalculator,
} from "@/core/ledger/tax-allocation";
import {
	applyEventToRollups,
	bucketStartOf,
	isJsonSubset,
	measureMeterUsage,
	meterAcceptsEvent,
	readMeterProperty,
	readUniqueMeterValue,
	rebuildMeterRollups,
	recountRollupBucket,
} from "@/core/metering/rollups";
import { nextReminderCheckAt } from "@/core/payments/dunning-cadence";
import {
	claimedInitiationMetadata,
	initiationNotBefore,
	withNewInitiationAttempt,
} from "@/core/payments/initiation-attempt";
import {
	KES_MINOR_UNITS_PER_SHILLING,
	minorUnitsToShillings,
	refuseAmountAboveMpesaLimit,
	refuseUnchargeableAmount,
} from "@/core/payments/money-scale";
import {
	conflictingRefundId,
	isRefundStatusCheckDue,
	isReversalRecheckDue,
	REFUND_STATUS_STALE_AFTER_MS,
} from "@/core/payments/refund-reversal-claim";
import {
	isPayoutStatusCheckDue,
	PAYOUT_STATUS_STALE_AFTER_MS,
} from "@/core/payouts/send-state";
import {
	availablePriceWhere,
	priceAvailability,
} from "@/core/prices/availability";
import type {
	AgentAuthorizationPolicyResponse,
	PaymentLinkResponse,
	AgentIdentityCreateRequest,
	AgentIdentityResponse,
	AgentLineItemSnapshot,
	AgentOrderApprovalListResponse,
	AgentOrderApprovalResponse,
	AgentOrderResponse,
	AgentQuoteResponse,
	AuditLogResponse,
	BenefitFileResponse,
	BenefitFulfillmentResponse,
	BenefitGrantResponse,
	BenefitGrantListResponse,
	BenefitListResponse,
	BenefitOauthLinkResponse,
	BenefitResponse,
	CheckoutSessionResponse as PublicCheckoutSessionResponse,
	CreditNoteResponse,
	CustomerBalanceTransactionResponse,
	CustomerCreate as PublicCustomerCreate,
	CustomerDeleteResponse,
	CustomerListResponse,
	EmailDeliveryResponse,
	EntitlementOverrideResponse,
	CustomerResponse as PublicCustomerResponse,
	CustomerUpdate,
	DiscountCreateRequest,
	DiscountRedemptionListResponse,
	DiscountRedemptionResponse,
	DiscountResponse,
	DiscountUpdateRequest,
	InvoiceCreateRequest,
	InvoiceExternalReference,
	InvoiceItemCreateRequest,
	InvoiceItemsResponse,
	InvoiceItemUpdateRequest,
	InvoiceResponse as PublicInvoiceResponse,
	LicenseKeyActivationListResponse,
	LicenseKeyActivationResponse,
	LicenseKeyListResponse,
	LicenseKeyResponse,
	MeterCreate,
	MeterListResponse,
	MeterResponse,
	MeterUpdate,
	MeterUsageResponse,
	PaymentIntentConfirmRequest,
	PaymentIntentResponse as PublicPaymentIntentResponse,
	PaymentMethodCreateRequest,
	PaymentMethodListResponse,
	PaymentMethodResponse,
	PaymentReceiptResponse,
	PriceDeleteResponse,
	PriceListResponse,
	PriceResponse,
	PriceTierCreateRequest,
	PriceTierListResponse,
	PriceTierResponse,
	PriceUpdateRequest,
	ProductBenefitResponse,
	ProductCreateRequest,
	ProductDeleteResponse,
	ProductListResponse,
	ProductResponse,
	ProductUpdateRequest,
	ProviderCallbackResponse,
	RefundResponse as PublicRefundResponse,
	SubscriptionCancelRequest,
	SubscriptionCreateRequest,
	SubscriptionItemResponse,
	SubscriptionListResponse,
	SubscriptionPauseRequest,
	SubscriptionProrationCredit,
	SubscriptionProrationRefund,
	SubscriptionResponse as PublicSubscriptionResponse,
	SubscriptionResumeRequest,
	SubscriptionScheduleResponse,
	SubscriptionSeatListResponse,
	SubscriptionSeatResponse,
	SubscriptionUpdateRequest,
	TransactionResponse,
	LedgerFindingResponse,
	UsageAlertResponse,
	UsageAlertThreshold,
	UsageEventCreate,
	UsageEventListResponse,
	UsageEventResponse,
	UsageRecordResponse,
	WebhookDeliveryResponse,
	WebhookEndpointCreateRequest,
	WebhookEndpointResponse,
} from "@/core/schemas";
import {
	computeRefundableAmount,
	REFUND_CONSUMING_STATUSES,
} from "@/core/schemas";
import { LINE_AMOUNT_LIMIT_MESSAGE } from "@/core/schemas/versions/2026-08-27/api/invoice-items.schema";
import {
	addBillingPeriods,
	INCOMPLETE_SUBSCRIPTION_EXPIRY_MS,
	nextBillingPeriodEnd,
	RENEWING_SUBSCRIPTION_STATUSES,
} from "@/core/subscriptions/billing-period";
import {
	prorationRefundNotAvailable,
	splitCancelCredit,
} from "@/core/subscriptions/cancel-refund";
import {
	ENDED_SUBSCRIPTION_STATUSES,
	SCHEDULED_CANCEL_SOURCES,
	SUBSCRIPTION_CANCEL_SOURCES,
	SUBSCRIPTION_PAUSE_SOURCES,
	SUBSCRIPTION_PAYMENT_SUCCEEDED_SOURCES,
	SUBSCRIPTION_RESUME_SOURCES,
} from "@/core/subscriptions/lifecycle";
import {
	PRORATION_CREDIT_NOT_SUPPORTED_MESSAGE,
	SUBSCRIPTION_PRORATION_PURPOSE_KEY,
	SUBSCRIPTION_PRORATION_RESUME_PURPOSE,
	SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
} from "@/core/subscriptions/proration";
import {
	DEFAULT_REMINDER_LEAD_DAYS,
	findClockReminders,
	type ReminderLeadDays,
} from "@/core/subscriptions/reminders";
import {
	applyDunningOverride,
	DEFAULT_DUNNING_CONFIG,
	type DunningOverride,
	dunningReminderLeadMs,
	MAX_DUNNING_REMINDER_LEAD_HOURS,
	maxDunningAttempts,
	type ResolvedDunningConfig,
	snapToWindow,
} from "@/core/subscriptions/retry-policy";
import {
	addZonedDays,
	addZonedMonths,
	resolveBillingTimeZone,
} from "@/core/subscriptions/zoned-time";
import { TEST_CLOCK_CUSTOMER_LIMIT } from "@/core/test-clocks/limits";
import type {
	AdapterList,
	CheckoutSessionLineAmount,
	InternalAdapter,
	PayoutRecord,
	PluginHookDeliveryRecord,
	TestClockDueEvent,
	TestClockFailure,
	TestClockOutcome,
	SweepPage,
	TestClockRef,
	TestClockResponse,
	UsageWriteOptions,
	WebhookEndpointSigningState,
} from "@/core/types/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type {
	DbAgentAuthorizationPolicy,
	DbAgentIdentity,
	DbAgentOrder,
	DbAgentOrderApproval,
	DbAgentQuote,
	DbAuditLog,
	DbBenefit,
	DbBenefitFile,
	DbBenefitFulfillment,
	DbBenefitGrant,
	DbBenefitOauthLink,
	DbCheckoutSession,
	DbCheckoutSessionLineItem,
	DbCustomer,
	DbCustomerInsert,
	DbCustomerMeterCreditBalance,
	DbCustomerMeterCreditRemainder,
	DbDiscount,
	DbDiscountRedemption,
	DbEmailDelivery,
	DbEvent,
	DbIdempotencyRecord,
	DbInvoice,
	DbInvoiceLineItem,
	DbLicenseKey,
	DbLicenseKeyActivation,
	DbMeter,
	DbPaymentIntent,
	DbPaymentMethod,
	DbPaymentReceipt,
	DbPluginHookDelivery,
	DbPrice,
	DbPriceInsert,
	DbPriceTier,
	DbProduct,
	DbProviderCallback,
	DbProviderEventRecord,
	DbRefund,
	DbSubscription,
	DbSubscriptionItem,
	DbSubscriptionSeat,
	DbTestClock,
	DbTestClockInsert,
	DbTransaction,
	DbUsageEvent,
	DbUsageRecord,
	DbWebhookDelivery,
	DbWebhookEndpoint,
} from "@/core/types/db/schema/db";
import type { SenlyOptions } from "@/core/types/init";
import {
	BASIS_POINTS_DENOMINATOR,
	discountValue,
	discountValueColumns,
	percentToBasisPoints,
	productTaxColumns,
	productTaxPercent,
} from "@/core/utils/basis-points";
import {
	buildCheckoutSessionPath,
	buildCheckoutSessionUrl,
	generateCheckoutSessionPublicToken,
	generatePublicToken,
	normalizeCheckoutBasePath,
	normalizeCheckoutBaseUrl,
} from "@/core/utils/checkout-links";
import { type Metadata, metadataSchema } from "@/core/utils/metadata";
import { longestTrialPeriodDays } from "@/core/utils/trial";
import { DEFAULT_VERSION } from "@/core/utils/version";

import { getAdapterOperations } from "../hooks";
import { addPrefix, stripPrefix, toUnix } from "../utils";
import { createBenefitPortalSessionMethods } from "./internal/benefit-portal-sessions";
import {
	createBillingThresholds,
	type MeteredCoverage,
	NO_METERED_COVERAGE,
} from "./internal/billing-thresholds";
import { createCustomerPortalSessionMethods } from "./internal/customer-portal-sessions";
import { createDiscountCodeMethods } from "./internal/discount-codes";
import { createEntitlementOverrideMethods } from "./internal/entitlement-overrides";
import { createGuestCustomerMethods } from "./internal/guest-customers";
import { createInvoiceExternalReferenceMethods } from "./internal/invoice-external-references";
import { createLedgerFindingMethods } from "./internal/ledger-findings";
import { createLicenseKeyVault } from "./internal/license-keys";
import { createLimitUsageMethods } from "./internal/limit-usage";
import { createLiveMeterCredits } from "./internal/live-meter-credits";
import { createCursorPager, createKeysetPager } from "./internal/pagination";
import { createPayoutMethods, payoutResponse } from "./internal/payouts";
import { createSubscriptionScheduleMethods } from "./internal/subscription-schedules";
import { createTransactionMethods } from "./internal/transactions";
import { createUsageAlertMethods } from "./internal/usage-alerts";

type UnknownRecord = Record<string, unknown>;

type CustomerCreate = PublicCustomerCreate & {
	test_clock_id?: string;
	time_zone?: string | null;
};
type CustomerResponse = PublicCustomerResponse & TestClockRef;
type SubscriptionResponse = PublicSubscriptionResponse & TestClockRef;
type InvoiceResponse = PublicInvoiceResponse & TestClockRef;
type PaymentIntentResponse = PublicPaymentIntentResponse & TestClockRef;
type RefundResponse = PublicRefundResponse & TestClockRef;
type CheckoutSessionResponse = PublicCheckoutSessionResponse & TestClockRef;

const FINALIZABLE_INVOICE_STATUSES = invoiceLifecycle.sources({
	type: "FINALIZE",
});
export const FINALIZED_SETTLEABLE_INVOICE_STATUSES: InvoiceStatus[] = [
	InvoiceStatus.OPEN,
];
const VOIDABLE_INVOICE_STATUSES = invoiceLifecycle.sources({ type: "VOID" });
const COLLECTIBLE_INVOICE_STATUSES = invoiceLifecycle.sources({
	type: "MARK_UNCOLLECTIBLE",
});
const EXPIRABLE_CHECKOUT_SESSION_STATUSES = checkoutSessionLifecycle.sources({
	type: "EXPIRE",
});
const COMPLETABLE_CHECKOUT_SESSION_STATUSES = checkoutSessionLifecycle.sources({
	type: "COMPLETE",
});

const testClockRef = (testClockId: string | null | undefined) =>
	testClockId ? addPrefix("test_clocks", testClockId) : null;

type EventDataMap = {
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
		customer_id: string;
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
	};
	[EventsEnum.SUBSCRIPTION_CANCELED]: {
		subscription: SubscriptionResponse;
	};

	[EventsEnum.SUBSCRIPTION_ITEM_CREATED]: {
		subscription_item: SubscriptionItemResponse;
	};
	[EventsEnum.SUBSCRIPTION_ITEM_UPDATED]: {
		subscription_item: SubscriptionItemResponse;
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

	[EventsEnum.USAGE_RECORD_CREATED]: { usage_record: UsageRecordResponse };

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
		webhook_endpoint: { id: string; object: "webhook_endpoint"; deleted: true };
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

const calculateRemainingPeriodRatio = (
	periodStart: Date | null | undefined,
	periodEnd: Date | null | undefined,
	at: Date = now(),
): number => {
	if (!periodStart || !periodEnd) {
		return 0;
	}

	const startMs = periodStart.getTime();
	const endMs = periodEnd.getTime();
	const nowMs = at.getTime();

	if (endMs <= startMs || nowMs >= endMs) {
		return 0;
	}

	if (nowMs <= startMs) {
		return 1;
	}

	return Math.max(0, Math.min(1, (endMs - nowMs) / (endMs - startMs)));
};

type InvoiceLineTaxSubject = {
	productId: string;
	priceId: string;
	currency: string;
};

export type InvoicePricingLine = {
	amount: number;
	taxRate: number;
	discountable: boolean;
	lineDiscount?: number;
	fixedTax?: number;
	fixedShift?: number;
	taxSubject?: InvoiceLineTaxSubject;
};

type InvoiceLineTax = {
	calculator: LineTaxCalculator;
	customerId: string;
};

const invoiceLineTaxSubject = (price: DbPrice): InvoiceLineTaxSubject => ({
	productId: addPrefix("products", price.product_id),
	priceId: addPrefix("prices", price.id),
	currency: price.currency,
});

const pluginInvoiceLineTax = (
	amount: number,
	taxRate: number,
	subject: InvoiceLineTaxSubject,
	lineTax: InvoiceLineTax,
): LineTax =>
	calculateLineTax(
		{ amount, taxRate, ...subject, customerId: lineTax.customerId },
		lineTax.calculator,
	);

const roundHalfAwayFromZero = (value: number): number =>
	Math.sign(value) * Math.round(Math.abs(value));

const LINE_TAX_LIMIT_MESSAGE = `each line tax amount must be at most ${Number.MAX_SAFE_INTEGER}`;

const INVOICE_TOTAL_LIMIT_MESSAGE = `the invoice subtotal, tax, discount, total and amount due must each be at most ${Number.MAX_SAFE_INTEGER}`;

const bodyValidationError = (detail: string): ApiError => {
	const message = `body: ${detail}.`;
	return new ApiError(message, "VALIDATION_ERROR", 400, {
		param: "body",
		location: "body",
		errors: [{ param: "body", location: "body", message }],
	});
};

type InvoiceTotals = {
	subtotal: number;
	tax: number;
	discount: number;
	total: number;
	amount_due: number;
};

const checkedInvoiceTotals = (totals: InvoiceTotals): InvoiceTotals => {
	if (!Object.values(totals).every((value) => Number.isSafeInteger(value))) {
		throw bodyValidationError(INVOICE_TOTAL_LIMIT_MESSAGE);
	}
	return totals;
};

type InvoicePricing = {
	lines: Array<{ amount: number; discount_amount: number; tax_amount: number }>;
	subtotal: number;
	discount: number;
	tax: number;
	total: number;
};

const itemDiscountOf = (line: InvoicePricingLine): number =>
	Math.max(0, Math.min(line.lineDiscount ?? 0, Math.max(line.amount, 0)));

const discountableSubtotal = (lines: readonly InvoicePricingLine[]): number =>
	lines.reduce(
		(sum, line) =>
			line.discountable && line.amount > 0
				? sum + line.amount - itemDiscountOf(line)
				: sum,
		0,
	);

export const priceInvoiceLines = (
	lines: readonly InvoicePricingLine[],
	discountAmount: number,
	lineTax?: InvoiceLineTax,
): InvoicePricing => {
	const itemDiscounts = lines.map(itemDiscountOf);
	const invoiceDiscounts = allocateByAmount(
		lines.map((line, index) =>
			line.discountable && line.amount > 0
				? line.amount - (itemDiscounts[index] ?? 0)
				: 0,
		),
		discountAmount,
	);
	const allocated = invoiceDiscounts.map(
		(amount, index) => amount + (itemDiscounts[index] ?? 0),
	);

	const nets = lines.map(
		(line, index) => line.amount - (allocated[index] ?? 0),
	);
	const taxAmounts = lines.map((line) => line.fixedTax ?? 0);
	const amountShifts = lines.map((line) => line.fixedShift ?? 0);
	const pluginTaxed = new Set<number>();
	if (lineTax) {
		lines.forEach((line, index) => {
			if (line.fixedTax !== undefined || !line.taxSubject) return;
			const net = nets[index] ?? 0;
			const taxed = pluginInvoiceLineTax(
				net,
				line.taxRate,
				line.taxSubject,
				lineTax,
			);
			taxAmounts[index] = taxed.taxAmount;
			amountShifts[index] = net - taxed.amount;
			pluginTaxed.add(index);
		});
	}
	const indexesByRate = new Map<number, number[]>();
	lines.forEach((line, index) => {
		if (
			line.fixedTax !== undefined ||
			line.taxRate <= 0 ||
			pluginTaxed.has(index)
		)
			return;
		const basisPoints = percentToBasisPoints(line.taxRate);
		indexesByRate.set(basisPoints, [
			...(indexesByRate.get(basisPoints) ?? []),
			index,
		]);
	});
	const denominator = BigInt(BASIS_POINTS_DENOMINATOR);
	const half = denominator / 2n;
	for (const [rate, indexes] of indexesByRate) {
		const scaled = indexes.map(
			(index) => BigInt(nets[index] ?? 0) * BigInt(rate),
		);
		const floors = scaled.map(
			(value) => value / denominator - (value % denominator < 0n ? 1n : 0n),
		);
		const scaledTotal = scaled.reduce((sum, value) => sum + value, 0n);
		const magnitude = scaledTotal < 0n ? -scaledTotal : scaledTotal;
		const rounded =
			((magnitude + half) / denominator) * (scaledTotal < 0n ? -1n : 1n);
		let remaining = Number(
			rounded - floors.reduce((sum, value) => sum + value, 0n),
		);
		const byRemainder = scaled
			.map((value, position) => ({
				position,
				remainder: value - (floors[position] ?? 0n) * denominator,
			}))
			.sort((a, b) =>
				a.remainder === b.remainder
					? a.position - b.position
					: a.remainder > b.remainder
						? -1
						: 1,
			);
		indexes.forEach((index, position) => {
			taxAmounts[index] = Number(floors[position] ?? 0n);
		});
		for (const { position, remainder } of byRemainder) {
			if (remaining <= 0 || remainder === 0n) break;
			const index = indexes[position]!;
			taxAmounts[index] = (taxAmounts[index] ?? 0) + 1;
			remaining -= 1;
		}
		if (indexes.some((index) => !Number.isSafeInteger(taxAmounts[index]))) {
			throw bodyValidationError(LINE_TAX_LIMIT_MESSAGE);
		}
	}
	const priced = lines.map((line, index) => ({
		amount: line.amount - (amountShifts[index] ?? 0),
		discount_amount: allocated[index] ?? 0,
		tax_amount: taxAmounts[index] ?? 0,
	}));
	const subtotal = priced.reduce((sum, line) => sum + BigInt(line.amount), 0n);
	const discount = priced.reduce(
		(sum, line) => sum + BigInt(line.discount_amount),
		0n,
	);
	const tax = priced.reduce((sum, line) => sum + BigInt(line.tax_amount), 0n);
	return {
		lines: priced,
		subtotal: Number(subtotal),
		discount: Number(discount),
		tax: Number(tax),
		total: Number(subtotal - discount + tax),
	};
};

const priceInvoiceLinesWithoutNegativeTax = (
	lines: readonly InvoicePricingLine[],
	discountAmount: number,
	lineTax?: InvoiceLineTax,
): { lines: InvoicePricingLine[]; pricing: InvoicePricing } => {
	const pricing = priceInvoiceLines(lines, discountAmount, lineTax);
	let shortfall = -pricing.tax;
	if (shortfall <= 0) return { lines: [...lines], pricing };
	const adjusted = lines.map((line, index) => {
		const tax = pricing.lines[index]?.tax_amount ?? 0;
		const shifted = Math.min(shortfall, Math.max(-tax, 0));
		shortfall -= shifted;
		const pluginShift =
			line.amount - (pricing.lines[index]?.amount ?? line.amount);
		return {
			...line,
			amount: line.amount - shifted,
			fixedTax: tax + shifted,
			...(pluginShift !== 0 && { fixedShift: pluginShift }),
		};
	});
	return {
		lines: adjusted,
		pricing: priceInvoiceLines(adjusted, discountAmount, lineTax),
	};
};

const netAmountByTaxRate = (
	lines: readonly InvoicePricingLine[],
): Map<number, number> => {
	const pricing = priceInvoiceLines(lines, 0);
	const net = new Map<number, number>();
	lines.forEach((line, index) => {
		net.set(
			line.taxRate,
			(net.get(line.taxRate) ?? 0) +
				line.amount -
				(pricing.lines[index]?.discount_amount ?? 0),
		);
	});
	return net;
};

const netAmountByProduct = (
	lines: readonly InvoicePricingLine[],
): Map<string, { net: number; line: InvoicePricingLine }> => {
	const pricing = priceInvoiceLines(lines, 0);
	const net = new Map<string, { net: number; line: InvoicePricingLine }>();
	lines.forEach((line, index) => {
		const key = line.taxSubject?.productId ?? `rate:${line.taxRate}`;
		const entry = net.get(key);
		net.set(key, {
			net:
				(entry?.net ?? 0) +
				line.amount -
				(pricing.lines[index]?.discount_amount ?? 0),
			line: entry?.line ?? line,
		});
	});
	return net;
};

type DiscountFirstApplied = { at: Date; periodStart: boolean };

const discountCoversPeriod = (
	discount: DbDiscount,
	firstApplied: DiscountFirstApplied,
	periodStart: Date,
	subscription: DbSubscription,
): boolean => {
	if (discount.duration === "FOREVER") return true;
	if (discount.duration === "REPEATING") {
		return (
			periodStart.getTime() <
			addZonedMonths(
				firstApplied.at,
				discount.duration_in_months ?? 0,
				subscription.billing_time_zone,
				firstApplied.periodStart
					? (subscription.billing_cycle_anchor ?? firstApplied.at)
					: firstApplied.at,
			).getTime()
		);
	}
	return periodStart.getTime() <= firstApplied.at.getTime();
};

type CoreEventType = EventsEnum;
type EventType = CoreEventType | (string & {});
type EventDataFor<T extends EventType> = T extends CoreEventType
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

type EventResponse<T extends EventType = EventType> = {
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

type Discount_Response = {
	times_redeemed: number;
	valid: boolean;
} & DbDiscount;
const customerResponse = (
	result: DbCustomer,
	defaultPaymentMethodId: string | null,
) => ({
	id: addPrefix("customers", result.id),
	object: "customer" as const,
	email: result.email,
	first_name: result.first_name,
	last_name: result.last_name ?? null,
	phone_number: result.phone_number ?? null,
	external_id: result.external_id ?? null,
	time_zone: result.time_zone ?? null,
	account_reference: result.account_reference ?? null,
	default_payment_method: defaultPaymentMethodId
		? addPrefix("payment_methods", defaultPaymentMethodId)
		: null,
	balance: result.balance,
	metadata: result.metadata as Metadata,
	deleted: result.deleted,
	deleted_at: toUnix(result.deleted_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
	test_clock_id: testClockRef(result.test_clock_id),
});

const mapCustomerResponse = (customer: DbCustomer | null) =>
	customer
		? customerResponse(customer, customer.payment_method_id ?? null)
		: null;

const storedDunning = (value: unknown): DunningOverride | null =>
	// SAFETY: the API validates a dunning override with dunningOverrideSchema before it is stored.
	(value ?? null) as DunningOverride | null;

const productResponse = (
	result: DbProduct,
	defaultPrice: PriceResponse | null,
) => ({
	id: addPrefix("products", result.id),
	object: "product" as const,
	name: result.name,
	description: result.description,
	type: result.type,
	images: result.images,
	active: result.active,
	metadata: result.metadata as Metadata,
	dunning: storedDunning(result.dunning),
	marketing_features: result.marketing_features,
	package_dimensions: result.package_dimensions,
	shippable: result.shippable,
	url: result.url,
	tax: productTaxPercent(result),
	default_price: defaultPrice,
	deleted: result.deleted,
	deleted_at: result.deleted_at
		? Math.floor(result.deleted_at.getTime() / 1000)
		: null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const priceResponse = (result: DbPrice) => ({
	id: addPrefix("prices", result.id),
	object: "price" as const,
	product_id: addPrefix("products", result.product_id),
	meter_id: result.meter_id ? addPrefix("meters", result.meter_id) : null,
	unit_amount: result.unit_amount,
	currency: result.currency,
	model: result.model,
	type: result.type,
	pricing_model: result.model,
	billing_interval: result.billing_interval,
	billing_interval_count: result.billing_interval_count,
	trial_period_days: result.trial_period_days,
	usage_aggregation: result.usage_aggregation,
	active: result.active,
	archived_at: toUnix(result.archived_at),
	metadata: result.metadata as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	transform_quantity: {
		divide_by: result.transform_quantity_divide_by,
		round: result.transform_quantity_round,
	},
	billing_thresholds: result.billing_threshold_amount_gte
		? { amount_gte: result.billing_threshold_amount_gte }
		: null,
	updated_at: toUnix(result.updated_at),
});

const priceTierResponse = (result: DbPriceTier) => ({
	id: result.id,
	object: "price_tier" as const,
	price_id: addPrefix("prices", result.price_id),
	up_to: result.up_to ?? null,
	unit_amount: result.unit_amount,
	flat_amount: result.flat_amount,
	created_at: Math.floor(result.created_at.getTime() / 1000),
});

const subscriptionItemResponse = (
	result: DbSubscriptionItem,
	price: DbPrice,
) => ({
	id: addPrefix("subscription_items", result.id),
	object: "subscription_item" as const,
	subscription_id: addPrefix("subscriptions", result.subscription_id),
	price: priceResponse(price),
	meter_id: result.meter_id ? addPrefix("meters", result.meter_id) : null,
	quantity: result.quantity,
	metadata: result.metadata as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const subscriptionItemBasicResponse = (result: DbSubscriptionItem) => ({
	id: addPrefix("subscription_items", result.id),
	object: "subscription_item" as const,
	subscription_id: addPrefix("subscriptions", result.subscription_id),
	price_id: addPrefix("prices", result.price_id),
	meter_id: result.meter_id ? addPrefix("meters", result.meter_id) : null,
	quantity: result.quantity,
	metadata: (result.metadata ?? {}) as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const subscriptionSeatResponse = (
	result: DbSubscriptionSeat,
): SubscriptionSeatResponse => ({
	id: addPrefix("subscription_seats", result.id),
	object: "subscription_seat" as const,
	subscription_item_id: addPrefix(
		"subscription_items",
		result.subscription_item_id,
	),
	external_seat_id: result.external_seat_id,
	status: result.status as SeatStatus,
	assigned_at: Math.floor(result.assigned_at.getTime() / 1000),
	revoked_at: toUnix(result.revoked_at),
	metadata: (result.metadata ?? {}) as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const subscriptionResponse = (
	result: DbSubscription,
	items: DbSubscriptionItem[],
	prices: DbPrice[],
) => {
	const itemResponses = items.flatMap((item) => {
		const price = prices.find((p) => p.id === item.price_id);
		return price ? [subscriptionItemResponse(item, price)] : [];
	});

	return {
		id: addPrefix("subscriptions", result.id),
		object: "subscription" as const,
		customer_id: addPrefix("customers", result.customer_id),
		payment_method_id: result.payment_method_id
			? addPrefix("payment_methods", result.payment_method_id)
			: null,
		discount_id: result.discount_id
			? addPrefix("discounts", result.discount_id)
			: null,
		discounts: subscriptionDiscountIds(result).map((id) => ({
			discount_id: addPrefix("discounts", id),
		})),
		status: result.status as string,
		items: itemResponses,
		current_period_start: Math.floor(
			result.current_period_start.getTime() / 1000,
		),
		current_period_end: Math.floor(result.current_period_end.getTime() / 1000),
		billing_cycle_anchor: toUnix(result.billing_cycle_anchor),
		billing_time_zone: result.billing_time_zone,
		trial_start: toUnix(result.trial_start),
		trial_end: toUnix(result.trial_end),
		trial_settings: {
			end_behavior: {
				missing_payment_method: result.trial_missing_payment_method,
			},
		},
		cancel_at_period_end: result.cancel_at_period_end,
		canceled_at: toUnix(result.canceled_at),
		cancel_at: toUnix(result.cancel_at),
		collection_method: result.collection_method as string,
		days_until_due: result.days_until_due,
		billing_thresholds: result.billing_threshold_amount_gte
			? { amount_gte: result.billing_threshold_amount_gte }
			: null,
		ended_at: toUnix(result.ended_at),
		metadata: result.metadata as Metadata,
		dunning: storedDunning(result.dunning),
		paused_at: toUnix(result.paused_at),
		resumes_at: toUnix(result.resumes_at),
		created_at: Math.floor(result.created_at.getTime() / 1000),
		updated_at: toUnix(result.updated_at),
		test_clock_id: testClockRef(result.test_clock_id),
	};
};

const invoiceResponse = (result: DbInvoice) => ({
	id: addPrefix("invoices", result.id),
	object: "invoice" as const,
	number: result.number,
	customer_id: addPrefix("customers", result.customer_id),
	subscription_id: result.subscription_id
		? addPrefix("subscriptions", result.subscription_id)
		: null,
	payment_method_id: result.payment_method_id
		? addPrefix("payment_methods", result.payment_method_id)
		: null,
	payment_intent_id: result.payment_intent_id
		? addPrefix("payment_intents", result.payment_intent_id)
		: null,
	status: result.status,
	currency: result.currency,
	subtotal: result.subtotal,
	tax: result.tax,
	discount: result.discount,
	total: result.total,
	amount_paid: result.amount_paid,
	balance_applied: result.balance_applied,
	amount_credited: result.amount_credited,
	tax_credited: result.tax_credited,
	amount_due: result.amount_due,
	amount_remaining: result.amount_due,
	partial_payments: result.partial_payments ?? null,
	period_start: toUnix(result.period_start),
	period_end: toUnix(result.period_end),
	period: {
		start: toUnix(result.period_start),
		end: toUnix(result.period_end),
	},
	lines: [],
	due_date: toUnix(result.due_date),
	collection_method: result.collection_method,
	billing_reason: result.billing_reason ?? null,
	auto_advance: result.auto_advance,
	attempt_count: result.attempt_count,
	next_payment_attempt: toUnix(result.next_payment_attempt),
	customer_name: result.customer_name,
	customer_email: result.customer_email,
	customer_phone: result.customer_phone,
	description: result.description,
	metadata: result.metadata as Metadata,
	// SAFETY: setInvoiceExternalReference is the only writer and always stores a namespace-keyed map.
	external_references: (result.external_references ?? {}) as Record<
		string,
		InvoiceExternalReference
	>,
	finalized_at: toUnix(result.finalized_at),
	paid_at: toUnix(result.paid_at),
	voided_at: toUnix(result.voided_at),
	marked_uncollectible_at: toUnix(result.marked_uncollectible_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
	test_clock_id: testClockRef(result.test_clock_id),
});

const isStorableLineItemId = (itemId: string): boolean =>
	Number.isSafeInteger(Number(stripPrefix(itemId)));

const lineItemResponse = (result: DbInvoiceLineItem) => ({
	id: addPrefix("invoice_line_items", result.id.toString()),
	object: "invoice_item" as const,
	invoice_id: addPrefix("invoices", result.invoice_id),
	price_id: result.price_id
		? addPrefix("prices", result.price_id)
		: result.price_id,
	discount_id: result.discount_id
		? addPrefix("discounts", result.discount_id)
		: null,
	description: result.description,
	quantity: result.quantity,
	unit_amount: result.unit_amount,
	amount: result.amount,
	currency: result.currency,
	discount_amount: result.discount_amount,
	tax_amount: result.tax_amount,
	invoice_period_start: toUnix(result.period_start),
	invoice_period_end: toUnix(result.period_end),
	metadata: result.metadata as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
});

const invoiceEmbeddedLineItemResponse = (result: DbInvoiceLineItem) => ({
	id: addPrefix("invoice_line_items", result.id.toString()),
	object: "invoice_item" as const,
	price_id: result.price_id ? addPrefix("prices", result.price_id) : null,
	description: result.description,
	quantity: result.quantity,
	unit_amount: result.unit_amount,
	amount: result.amount,
	currency: result.currency,
	period: {
		start: toUnix(result.period_start),
		end: toUnix(result.period_end),
	},
	metadata: result.metadata as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: null,
});

type InvoiceLineItemFinder = (
	model: "invoice_line_items",
	where?: Where[],
	options?: {
		limit?: number;
		offset?: number;
		sortBy?: { field: string; direction: "asc" | "desc" };
	},
) => Promise<DbInvoiceLineItem[]>;

const AGENT_QUOTE_ACCEPT_SOURCES = agentQuoteLifecycle.sources({
	type: "ACCEPT",
});

const AGENT_QUOTE_CANCEL_SOURCES = agentQuoteLifecycle.sources({
	type: "CANCEL",
});

const AGENT_QUOTE_EXPIRE_SOURCES = agentQuoteLifecycle.sources({
	type: "EXPIRE",
});

const INVOICE_LINE_PAGE = 100;

const SUBSCRIPTION_ITEM_PAGE = 500;

type MeterLineWindow = {
	meterId: string;
	subscriptionId: string;
	start: Date;
	end: Date;
};

const WEBHOOK_FAN_OUT_CHUNK = 100;

const periodEndMatches = (periodEnd: Date): Where[] => [
	{ field: "current_period_end", value: periodEnd, operator: "gte" },
	{
		field: "current_period_end",
		value: new Date(periodEnd.getTime() + 1),
		operator: "lt",
	},
];

const REVOCABLE_SEAT_STATUSES = seatLifecycle.sources({ type: "REVOKE" });

const GRANT_REVOCABLE_LICENSE_KEY_STATUSES = licenseKeyLifecycle.sources({
	type: "GRANT_REVOKED",
});

const GRANT_RESTORABLE_LICENSE_KEY_STATUSES = licenseKeyLifecycle.sources({
	type: "GRANT_REGRANTED",
	revokedByGrant: true,
});

const findAllInvoiceLines = async (
	findManyFn: InvoiceLineItemFinder,
	where: Where[],
) => {
	const lines: DbInvoiceLineItem[] = [];
	for (let offset = 0; ; offset += INVOICE_LINE_PAGE) {
		const page = await findManyFn("invoice_line_items", where, {
			limit: INVOICE_LINE_PAGE,
			offset,
			sortBy: { field: "id", direction: "asc" },
		});
		lines.push(...page);
		if (page.length < INVOICE_LINE_PAGE) return lines;
	}
};

const buildInvoiceResponseWithLines = async (
	result: DbInvoice,
	findManyFn: InvoiceLineItemFinder,
) => {
	const invoice = invoiceResponse(result);
	const lineItems = await findAllInvoiceLines(findManyFn, [
		{ field: "invoice_id", value: result.id },
	]);

	return {
		...invoice,
		lines: lineItems.map(invoiceEmbeddedLineItemResponse),
	};
};

const buildInvoiceResponsesWithLines = async (
	results: DbInvoice[],
	findManyFn: InvoiceLineItemFinder,
) => {
	if (results.length === 0) return [];

	const invoiceIds = results.map((invoice) => invoice.id);
	const lineItems = await findAllInvoiceLines(findManyFn, [
		{ field: "invoice_id", value: invoiceIds, operator: "in" },
	]);

	const lineItemsByInvoiceId = new Map<
		string,
		Array<ReturnType<typeof invoiceEmbeddedLineItemResponse>>
	>();

	for (const lineItem of lineItems) {
		const existing = lineItemsByInvoiceId.get(lineItem.invoice_id) ?? [];
		existing.push(invoiceEmbeddedLineItemResponse(lineItem));
		lineItemsByInvoiceId.set(lineItem.invoice_id, existing);
	}

	return results.map((result) => ({
		...invoiceResponse(result),
		lines: lineItemsByInvoiceId.get(result.id) ?? [],
	}));
};

const SUPERSEDED_PAYMENT_RECOVERY_MS = 24 * 60 * 60_000;

const paymentIntentResponse = (result: DbPaymentIntent) => ({
	id: addPrefix("payment_intents", result.id),
	object: "payment_intent" as const,
	amount: result.amount,
	currency: result.currency,
	customer_id: addPrefix("customers", result.customer_id),
	phone_number: result.phone_number,
	provider: result.payment_provider,
	status: result.status,
	subscription_id: result.subscription_id
		? addPrefix("subscriptions", result.subscription_id)
		: null,
	invoice_id: result.invoice_id
		? addPrefix("invoices", result.invoice_id)
		: null,
	provider_transaction_id: result.provider_transaction_id,
	provider_metadata: result.provider_metadata,
	idempotency_key: result.idempotency_key,
	description: result.description,
	last_error: result.last_error,
	metadata: result.metadata as Metadata,
	completed_at: toUnix(result.completed_at),
	canceled_at: toUnix(result.canceled_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
	test_clock_id: testClockRef(result.test_clock_id),
});

const refundResponse = (result: DbRefund): RefundResponse => ({
	id: addPrefix("refunds", result.id),
	object: "refund" as const,
	payment_intent_id: addPrefix("payment_intents", result.payment_intent_id),
	transaction_id: result.transaction_id
		? addPrefix("transactions", result.transaction_id)
		: null,
	customer_id: addPrefix("customers", result.customer_id),
	amount: result.amount,
	from_balance: result.from_balance,
	currency: result.currency,
	reason: result.reason,
	status: result.status,
	provider: result.payment_provider,
	provider_reference: result.provider_reference,
	provider_metadata: result.provider_metadata,
	idempotency_key: result.idempotency_key,
	last_error: result.last_error,
	description: result.description,
	metadata: (result.metadata ?? {}) as Metadata,
	succeeded_at: toUnix(result.succeeded_at),
	failed_at: toUnix(result.failed_at),
	canceled_at: toUnix(result.canceled_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
	test_clock_id: testClockRef(result.test_clock_id),
});

const benefitResponse = (result: DbBenefit): BenefitResponse => ({
	id: addPrefix("benefits", result.id),
	object: "benefit" as const,
	type: result.type,
	name: result.name,
	slug: result.slug,
	description: result.description,
	properties: (result.properties ?? {}) as Record<string, unknown>,
	active: result.active,
	metadata: (result.metadata ?? null) as Metadata | null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const benefitGrantResponse = (
	result: DbBenefitGrant,
): BenefitGrantResponse => ({
	id: addPrefix("benefit_grants", result.id),
	object: "benefit_grant" as const,
	benefit_id: addPrefix("benefits", result.benefit_id),
	customer_id: addPrefix("customers", result.customer_id),
	subscription_id: result.subscription_id
		? addPrefix("subscriptions", result.subscription_id)
		: null,
	payment_intent_id: result.payment_intent_id
		? addPrefix("payment_intents", result.payment_intent_id)
		: null,
	status: result.status,
	granted_at: toUnix(result.granted_at),
	revoked_at: toUnix(result.revoked_at),
	expires_at: toUnix(result.expires_at),
	properties: (result.properties ?? {}) as Record<string, unknown>,
	error: result.error,
	metadata: (result.metadata ?? null) as Metadata | null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const benefitFulfillmentResponse = (
	result: DbBenefitFulfillment,
): BenefitFulfillmentResponse => ({
	id: addPrefix("benefit_fulfillments", result.id),
	object: "benefit_fulfillment" as const,
	benefit_grant_id: addPrefix("benefit_grants", result.benefit_grant_id),
	provider: result.provider,
	status: result.status,
	external_ref: result.external_ref,
	attempts: result.attempts,
	last_error: result.last_error,
	delivered_at: toUnix(result.delivered_at),
	metadata: (result.metadata ?? null) as Metadata | null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const benefitFileResponse = (result: DbBenefitFile): BenefitFileResponse => ({
	id: addPrefix("benefit_files", result.id),
	object: "benefit_file" as const,
	benefit_id: addPrefix("benefits", result.benefit_id),
	filename: result.filename,
	size: result.size,
	content_type: result.content_type,
	checksum: result.checksum,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const benefitOauthLinkResponse = (
	result: DbBenefitOauthLink,
): BenefitOauthLinkResponse => ({
	id: addPrefix("benefit_oauth_links", result.id),
	object: "benefit_oauth_link" as const,
	customer_id: addPrefix("customers", result.customer_id),
	provider: result.provider,
	external_id: result.external_id,
	external_username: result.external_username,
	access_token: result.access_token,
	refresh_token: result.refresh_token,
	scopes: result.scopes,
	expires_at: toUnix(result.expires_at),
	metadata: (result.metadata ?? null) as Metadata | null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const licenseKeyResponse = (
	result: DbLicenseKey,
	key: string,
): LicenseKeyResponse => ({
	id: addPrefix("license_keys", result.id),
	object: "license_key" as const,
	benefit_grant_id: addPrefix("benefit_grants", result.benefit_grant_id),
	customer_id: addPrefix("customers", result.customer_id),
	key,
	display_key: result.display_key,
	status: result.status,
	limit_activations: result.limit_activations,
	usage: result.usage,
	limit_usage: result.limit_usage,
	validations: result.validations,
	last_validated_at: toUnix(result.last_validated_at),
	expires_at: toUnix(result.expires_at),
	metadata: (result.metadata ?? null) as Metadata | null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const licenseKeyActivationResponse = (
	result: DbLicenseKeyActivation,
): LicenseKeyActivationResponse => ({
	id: addPrefix("license_key_activations", result.id),
	object: "license_key_activation" as const,
	license_key_id: addPrefix("license_keys", result.license_key_id),
	label: result.label,
	created_at: Math.floor(result.created_at.getTime() / 1000),
});

const paymentMethodResponse = (result: DbPaymentMethod) => ({
	id: addPrefix("payment_methods", result.id),
	object: "payment_method" as const,
	customer_id: result.customer_id
		? addPrefix("customers", result.customer_id)
		: null,
	phone_number: result.phone_number,
	provider: result.payment_provider,
	is_default: result.is_default,
	metadata: result.metadata as PaymentMethodResponse["metadata"],
	deleted: result.deleted,
	last_used_at: toUnix(result.last_used_at),
	deleted_at: toUnix(result.deleted_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const transactionResponse = (result: DbTransaction) => ({
	id: addPrefix("transactions", result.id),
	object: "transaction" as const,
	customer_id: addPrefix("customers", result.customer_id),
	payment_intent_id: addPrefix("payment_intents", result.payment_intent_id),
	amount: result.amount,
	type: result.type,
	status: result.status,
	payment_provider: result.payment_provider,
	provider_reference: result.provider_reference,
	provider_metadata: result.provider_metadata as UnknownRecord | null,
	description: result.description,
	metadata: result.metadata as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const paymentReceiptResponse = (result: DbPaymentReceipt) => ({
	id: result.id,
	provider: result.payment_provider,
	provider_transaction_id: result.provider_transaction_id,
	payment_reference: result.payment_reference,
	amount: result.amount,
	provider_transaction_time: result.provider_transaction_time,
	provider_recorded_at: toUnix(result.provider_recorded_at)!,
	receiver_account_id: result.receiver_account_id,
	receiver_reference: result.receiver_reference,
	account_balance_snapshot: result.account_balance_snapshot,
	external_reference: result.external_reference,
	payer_phone_number: result.payer_phone_number,
	normalized_payer_phone_number: result.normalized_payer_phone_number,
	payer_phone_number_is_masked: result.payer_phone_number_is_masked,
	payer_first_name: result.payer_first_name,
	payer_middle_name: result.payer_middle_name,
	payer_last_name: result.payer_last_name,
	matched_invoice_id: result.matched_invoice_id,
	payment_intent_id: result.payment_intent_id,
	transaction_record_id: result.transaction_record_id,
	raw_payload: result.raw_payload as Record<string, unknown>,
	created_at: toUnix(result.created_at)!,
	updated_at: toUnix(result.updated_at)!,
});

const IDEMPOTENCY_LOCK_HOLDER_STATUSES = idempotencyRecordLifecycle.sources({
	type: "COMPLETE",
});

const IDEMPOTENCY_UNREPLAYABLE_STATUSES = idempotencyRecordLifecycle.sources({
	type: "RECLAIM_UNREPLAYABLE",
});

const idempotencyRecordResponse = (result: DbIdempotencyRecord) => ({
	id: result.id,
	scope: result.scope,
	key: result.key,
	request_hash: result.request_hash,
	status: result.status as "pending" | "completed" | "failed" | "expired",
	response_body: result.response_body,
	response_status: result.response_status,
	error_body: result.error_body,
	locked_until: result.locked_until ? result.locked_until.getTime() : null,
	completed_at: toUnix(result.completed_at),
	failed_at: toUnix(result.failed_at),
	expires_at: toUnix(result.expires_at)!,
	created_at: toUnix(result.created_at)!,
	updated_at: toUnix(result.updated_at)!,
});

const providerEventRecordResponse = (result: DbProviderEventRecord) => ({
	id: result.id,
	provider: result.provider,
	provider_account_id: result.provider_account_id,
	event_id: result.event_id,
	event_type: result.event_type,
	payment_intent_id: result.payment_intent_id,
	checkout_session_id: result.checkout_session_id,
	raw_payload: result.raw_payload,
	payload_hash: result.payload_hash,
	status: result.status as "processing" | "processed" | "ignored" | "failed",
	processed_at: toUnix(result.processed_at),
	created_at: toUnix(result.created_at)!,
	updated_at: toUnix(result.updated_at)!,
});

const agentIdentityResponse = (
	result: DbAgentIdentity,
): AgentIdentityResponse => ({
	id: addPrefix("agent_identities", result.id),
	object: "agent_identity",
	name: result.name,
	external_id: result.external_id,
	status: result.status,
	metadata: result.metadata as Metadata,
	created_at: toUnix(result.created_at)!,
	updated_at: toUnix(result.updated_at)!,
});

const agentAuthorizationPolicyResponse = (
	result: DbAgentAuthorizationPolicy,
): AgentAuthorizationPolicyResponse => ({
	id: addPrefix("agent_authorization_policies", result.id),
	object: "agent_authorization_policy",
	agent_identity_id: addPrefix("agent_identities", result.agent_identity_id),
	name: result.name,
	active: result.active,
	max_amount: result.max_amount,
	allowed_providers: result.allowed_providers as Providers[],
	required_approvals: result.required_approvals,
	approval_window_minutes: result.approval_window_minutes,
	metadata: result.metadata as Metadata,
	created_at: toUnix(result.created_at)!,
	updated_at: toUnix(result.updated_at)!,
});

const agentLineItemResponse = (
	lineItem: AgentLineItemSnapshot,
): AgentLineItemSnapshot => ({
	...lineItem,
	price_id: addPrefix("prices", lineItem.price_id),
	product_id: addPrefix("products", lineItem.product_id),
	tax_amount: lineItem.tax_amount ?? 0,
});

const agentLineItemStorage = (
	lineItem: AgentLineItemSnapshot,
): AgentLineItemSnapshot => ({
	...lineItem,
	price_id: stripPrefix(lineItem.price_id),
	product_id: stripPrefix(lineItem.product_id),
});

const agentQuoteResponse = (result: DbAgentQuote): AgentQuoteResponse => ({
	id: addPrefix("agent_quotes", result.id),
	object: "agent_quote",
	agent_identity_id: addPrefix("agent_identities", result.agent_identity_id),
	authorization_policy_id: addPrefix(
		"agent_authorization_policies",
		result.authorization_policy_id,
	),
	customer_id: addPrefix("customers", result.customer_id),
	mode: result.mode,
	provider: result.provider,
	currency: result.currency,
	status: result.status,
	total_amount: result.total_amount,
	approval_required: result.approval_required,
	line_items: (result.line_items as AgentLineItemSnapshot[]).map(
		agentLineItemResponse,
	),
	expires_at: toUnix(result.expires_at)!,
	accepted_at: toUnix(result.accepted_at),
	metadata: result.metadata as Metadata,
	created_at: toUnix(result.created_at)!,
	updated_at: toUnix(result.updated_at)!,
});

const agentOrderResponse = (result: DbAgentOrder): AgentOrderResponse => ({
	id: addPrefix("agent_orders", result.id),
	object: "agent_order",
	quote_id: addPrefix("agent_quotes", result.quote_id),
	agent_identity_id: addPrefix("agent_identities", result.agent_identity_id),
	authorization_policy_id: addPrefix(
		"agent_authorization_policies",
		result.authorization_policy_id,
	),
	customer_id: addPrefix("customers", result.customer_id),
	mode: result.mode,
	provider: result.provider,
	currency: result.currency,
	status: result.status,
	total_amount: result.total_amount,
	approval_required: result.approval_required,
	required_approvals: result.required_approvals,
	approval_count: result.approval_count,
	approval_expires_at: toUnix(result.approval_expires_at)!,
	line_items: (result.line_items as AgentLineItemSnapshot[]).map(
		agentLineItemResponse,
	),
	approved_at: toUnix(result.approved_at),
	approved_by_type: result.approved_by_type,
	approved_by_id: result.approved_by_id,
	rejected_at: toUnix(result.rejected_at),
	rejected_by_type: result.rejected_by_type,
	rejected_by_id: result.rejected_by_id,
	rejection_reason: result.rejection_reason,
	checkout_session_id: result.checkout_session_id
		? addPrefix("checkout_sessions", result.checkout_session_id)
		: null,
	payment_intent_id: result.payment_intent_id
		? addPrefix("payment_intents", result.payment_intent_id)
		: null,
	invoice_id: result.invoice_id
		? addPrefix("invoices", result.invoice_id)
		: null,
	metadata: result.metadata as Metadata,
	created_at: toUnix(result.created_at)!,
	updated_at: toUnix(result.updated_at)!,
});

const agentOrderApprovalResponse = (
	result: DbAgentOrderApproval,
): AgentOrderApprovalResponse => ({
	id: addPrefix("agent_order_approvals", result.id),
	object: "agent_order_approval",
	agent_order_id: addPrefix("agent_orders", result.agent_order_id),
	approved_by_type: "human",
	approved_by_id: result.approved_by_id,
	metadata: result.metadata as Metadata,
	created_at: toUnix(result.created_at)!,
});

const eventResponse = <T extends EventType = EventType>(result: DbEvent) => ({
	id: addPrefix("events", result.id),
	object: "event" as const,
	type: result.type as T,
	data: result.data as EventDataFor<T>,
	object_type: result.object_type,
	object_id: result.object_id,
	api_version: result.api_version,
	idempotency_key: result.idempotency_key,
	delivery_count: result.delivery_count,
	last_delivered_at: toUnix(result.last_delivered_at),
	last_delivery_status: result.last_delivery_status,
	successful_deliveries: result.successful_deliveries,
	failed_deliveries: result.failed_deliveries,
	request_id: result.request_id,
	redacted_at: toUnix(result.data_redacted_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
});

const webhookEventPayload = <T extends EventType>(
	event: EventResponse<T>,
	shape: WebhookEventShape,
) => {
	const effectiveShape =
		shape === WebhookEventShape.THIN && event.object_type && event.object_id
			? WebhookEventShape.THIN
			: WebhookEventShape.SNAPSHOT;

	return {
		id: event.id,
		object: event.object,
		type: event.type,
		...(effectiveShape === WebhookEventShape.SNAPSHOT
			? { data: event.data }
			: {}),
		object_type: event.object_type,
		object_id: event.object_id,
		api_version: event.api_version,
		request_id: event.request_id,
		timestamp: new Date(event.created_at * 1000).toISOString(),
		created_at: event.created_at,
	};
};

const MAX_METER_VALUE = 2_147_483_647;
const exactUsageAmount = (value: number, subject: string): number => {
	if (!Number.isSafeInteger(value)) {
		throw new Error(
			`${subject} ${value} is above ${Number.MAX_SAFE_INTEGER} and cannot be billed exactly`,
		);
	}
	return value;
};

const roundedMean = (values: readonly number[]): number => {
	if (values.length === 0) return 0;
	let sum = 0n;
	for (const value of values) sum += BigInt(value);
	const count = BigInt(values.length);
	return Number((2n * sum + count) / (2n * count));
};

const transformedUsageQuantity = (price: DbPrice, quantity: number): number => {
	const divideBy = price.transform_quantity_divide_by;
	if (!divideBy) return quantity;
	const divided = quantity / divideBy;
	return price.transform_quantity_round === "DOWN"
		? Math.floor(divided)
		: Math.ceil(divided);
};

const meteredLineAmount = (
	price: DbPrice,
	rawQuantity: number,
	tiers: DbPriceTier[],
): { quantity: number; unitAmount: number; amount: number } => {
	if (price.model === "PACKAGE" && !price.transform_quantity_divide_by) {
		throw new Error(`PACKAGE price ${price.id} has no package size`);
	}
	const quantity = transformedUsageQuantity(price, rawQuantity);
	const unitAmount = price.unit_amount ?? 0;
	if (quantity === 0 && price.model !== "TIERED" && price.model !== "VOLUME") {
		return { quantity: 0, unitAmount, amount: 0 };
	}

	if (price.model === "FLAT") {
		return { quantity: 1, unitAmount, amount: unitAmount };
	}
	if (price.model === "PER_UNIT" || price.model === "PACKAGE") {
		return {
			quantity,
			unitAmount,
			amount: exactUsageAmount(
				unitAmount * quantity,
				`Price ${price.id} line amount`,
			),
		};
	}

	const ordered = [...tiers].sort(
		(left, right) => (left.up_to ?? Infinity) - (right.up_to ?? Infinity),
	);
	if (quantity === 0) {
		const first = ordered[0];
		return {
			quantity: 0,
			unitAmount: price.model === "VOLUME" ? (first?.unit_amount ?? 0) : 0,
			amount: first?.flat_amount ?? 0,
		};
	}
	if (price.model === "VOLUME") {
		const tier = ordered.find(
			(candidate) => candidate.up_to === null || quantity <= candidate.up_to,
		);
		if (!tier) throw new Error(`Price ${price.id} has no volume tier`);
		return {
			quantity,
			unitAmount: tier.unit_amount,
			amount: exactUsageAmount(
				tier.unit_amount * quantity + tier.flat_amount,
				`Price ${price.id} line amount`,
			),
		};
	}

	let previousLimit = 0;
	let remaining = quantity;
	let amount = 0;
	for (const tier of ordered) {
		if (remaining === 0) break;
		const capacity =
			tier.up_to === null ? remaining : tier.up_to - previousLimit;
		const units = Math.min(remaining, capacity);
		if (units > 0) {
			amount += tier.unit_amount * units + tier.flat_amount;
			remaining -= units;
		}
		if (tier.up_to !== null) previousLimit = tier.up_to;
	}
	if (remaining > 0) throw new Error(`Price ${price.id} has incomplete tiers`);
	return {
		quantity,
		unitAmount: 0,
		amount: exactUsageAmount(amount, `Price ${price.id} line amount`),
	};
};

const meteredRemainder = (
	price: DbPrice,
	tiers: DbPriceTier[],
	covered: MeteredCoverage,
	newUsage: number,
	credits: number,
): { quantity: number; unitAmount: number; amount: number } => {
	const cumulative = meteredLineAmount(
		price,
		Math.max(0, covered.usage + newUsage - covered.credited - credits),
		tiers,
	);
	if (covered.usage === 0 && covered.amount === 0) return cumulative;
	const billed = meteredLineAmount(
		price,
		Math.max(0, covered.usage - covered.credited),
		tiers,
	);
	return {
		quantity: Math.max(0, cumulative.quantity - billed.quantity),
		unitAmount: cumulative.unitAmount,
		amount: Math.max(0, cumulative.amount - covered.amount),
	};
};

const carriesLastEverReading = (price: DbPrice | null | undefined): boolean =>
	price?.usage_aggregation === "LAST_EVER" &&
	price.type !== "METERED" &&
	(price.model === "TIERED" || price.model === "VOLUME");

const aggregateUsageRecords = (
	aggregation: string | null,
	records: DbUsageRecord[],
): number => {
	switch (aggregation) {
		case "COUNT":
			return records.length;
		case "MAX":
			return records.reduce(
				(maximum, record) => Math.max(maximum, record.quantity),
				0,
			);
		case "MIN":
			return records.reduce(
				(minimum, record) => Math.min(minimum, record.quantity),
				records[0]?.quantity ?? 0,
			);
		case "AVG":
			return roundedMean(records.map((record) => record.quantity));
		case "LAST_DURING_PERIOD":
		case "LAST_EVER":
			return records[records.length - 1]?.quantity ?? 0;
		default:
			return exactUsageAmount(
				records.reduce((sum, record) => sum + record.quantity, 0),
				"Usage record total",
			);
	}
};

const meterResponse = (result: DbMeter): MeterResponse => ({
	id: addPrefix("meters", result.id),
	object: "meter",
	name: result.name,
	slug: result.slug,
	event_name: result.event_name,
	filter: (result.filter ?? null) as Metadata | null,
	aggregation: result.aggregation,
	aggregation_property: result.aggregation_property,
	active: result.active,
	metadata: (result.metadata ?? {}) as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const usageEventResponse = (result: DbUsageEvent): UsageEventResponse => ({
	id: addPrefix("usage_events", result.id),
	object: "meter_event",
	external_customer_id: result.external_customer_id,
	customer_id: result.customer_id
		? addPrefix("customers", result.customer_id)
		: null,
	event_name: result.name,
	properties: result.properties as Metadata,
	idempotency_key: result.idempotency_key,
	timestamp: Math.floor(result.timestamp.getTime() / 1000),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	canceled_at: toUnix(result.canceled_at ?? null),
});

const usageRecordResponse = (result: DbUsageRecord) => ({
	id: addPrefix("usage_records", result.id),
	object: "usage_record" as const,
	subscription_id: addPrefix("subscriptions", result.subscription_id),
	subscription_item_id: addPrefix(
		"subscription_items",
		result.subscription_item_id,
	),
	quantity: result.quantity,
	recorded_at: Math.floor(result.recorded_at.getTime() / 1000),
	idempotency_key: result.idempotency_key,
	metadata: result.metadata as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	canceled_at: toUnix(result.canceled_at ?? null),
});

const discountResponse = (result: Discount_Response) => ({
	id: addPrefix("discounts", result.id),
	object: "discount" as const,
	code: result.code,
	name: result.name ?? null,
	description: result.description ?? null,
	type: result.type as Discount,
	value: discountValue({
		type: result.type,
		value: result.value,
		percent_basis_points: result.percent_basis_points,
	}),
	minimum_amount: result.minimum_amount,
	maximum_discount_amount: result.maximum_discount_amount,
	max_uses: result.max_uses ?? null,
	max_uses_per_customer: result.max_uses_per_customer,
	times_redeemed: result.times_redeemed,
	duration: result.duration,
	duration_in_months: result.duration_in_months ?? null,
	starts_at: result.starts_at
		? Math.floor(result.starts_at.getTime() / 1000)
		: null,
	expires_at: result.expires_at
		? Math.floor(result.expires_at.getTime() / 1000)
		: null,
	applies_to_all_products: result.applies_to_all_products,
	applies_to_all_prices: result.applies_to_all_prices,
	applies_to_all_customers: result.applies_to_all_customers,
	first_time_customer_only: result.first_time_customer_only,
	active: result.active,
	valid: result.valid,
	metadata: result.metadata as DiscountResponse["metadata"],
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const discountRedemptionResponse = (result: DbDiscountRedemption) => ({
	id: addPrefix("discount_redemptions", result.id),
	object: "discount_redemption" as const,
	discount_id: addPrefix("discounts", result.discount_id),
	customer_id: addPrefix("customers", result.customer_id),
	invoice_id: result.invoice_id
		? addPrefix("invoices", result.invoice_id)
		: null,
	subscription_id: result.subscription_id
		? addPrefix("subscriptions", result.subscription_id)
		: null,
	discount_code_id: result.discount_code_id
		? addPrefix("discount_codes", result.discount_code_id)
		: null,
	discount_amount: result.discount_amount,
	created_at: Math.floor(result.created_at.getTime() / 1000),
});

const checkoutSessionLineItemResponse = (
	result: DbCheckoutSessionLineItem,
) => ({
	id: result.id,
	object: "checkout_session_line_item" as const,
	session_id: addPrefix("checkout_sessions", result.session_id),
	price_id: addPrefix("prices", result.price_id),
	quantity: result.quantity,
	created_at: Math.floor(result.created_at.getTime() / 1000),
});

const internalMetadataOf = (session: DbCheckoutSession | null): Metadata => {
	const parsed = metadataSchema.safeParse(session?.internal_metadata ?? {});
	return parsed.success ? parsed.data : {};
};

const checkoutSessionResponse = (
	result: DbCheckoutSession,
	lineItems: DbCheckoutSessionLineItem[] = [],
) => {
	const checkoutLink = result.public_token
		? {
				token: result.public_token,
				path: result.checkout_path as string,
				url: result.checkout_url as string,
			}
		: null;

	return {
		id: addPrefix("checkout_sessions", result.id),
		object: "checkout_session" as const,
		mode: result.mode,
		customer_id: addPrefix("customers", result.customer_id),
		customer_email: result.customer_email,
		public_token: result.public_token,
		status: result.status,
		url: result.checkout_url,
		checkout_link: checkoutLink,
		success_url: result.success_url,
		cancel_url: result.cancel_url,
		payment_intent_id: result.payment_intent_id
			? addPrefix("payment_intents", result.payment_intent_id)
			: null,
		subscription_id: result.subscription_id
			? addPrefix("subscriptions", result.subscription_id)
			: null,
		payment_link_id: result.payment_link_id
			? addPrefix("payment_links", result.payment_link_id)
			: null,
		discount_id: result.discount_id
			? addPrefix("discounts", result.discount_id)
			: null,
		discount_code_id: result.discount_code_id
			? addPrefix("discount_codes", result.discount_code_id)
			: null,
		discounts: sessionDiscountRefs(result),
		allow_promotion_codes: result.allow_promotion_codes,
		trial_period_days: result.trial_period_days,
		line_items: lineItems.map(checkoutSessionLineItemResponse),
		expires_at: Math.floor(result.expires_at.getTime() / 1000),
		completed_at: toUnix(result.completed_at),
		metadata: result.metadata as Metadata,
		created_at: Math.floor(result.created_at.getTime() / 1000),
		updated_at: toUnix(result.updated_at),
		test_clock_id: testClockRef(result.test_clock_id),
	};
};

type SimulatedResult = { outcome: TestClockOutcomeName; pushed_at: number };

// SAFETY: test_clocks json columns are written only by the test clock adapter methods, in these shapes.
const outcomeQueueOf = (clock: DbTestClock) =>
	clock.outcome_queue as TestClockOutcome[];
// SAFETY: as above; a missing clock reads as no results.
const simulatedResultsOf = (clock: DbTestClock | null) =>
	(clock?.simulated_results ?? {}) as Record<string, SimulatedResult>;

const DELETABLE_TEST_CLOCK_STATUSES = [
	TestClockStatus.READY,
	TestClockStatus.FAILED,
];

const testClockResponse = (result: DbTestClock): TestClockResponse => ({
	id: addPrefix("test_clocks", result.id),
	object: "test_clock",
	name: result.name,
	frozen_time: Math.floor(result.frozen_time.getTime() / 1000),
	status: result.status,
	advance_target: toUnix(result.advance_target),
	// SAFETY: written only by transitionTestClock with a TestClockFailure or null.
	failure: (result.failure as TestClockFailure | null) ?? null,
	outcome_queue: outcomeQueueOf(result),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: Math.floor(result.updated_at.getTime() / 1000),
});

const ENDPOINT_INACTIVE_SOURCES = webhookDeliveryLifecycle.sources({
	type: "ENDPOINT_INACTIVE",
});

const CLAIM_SOURCES = webhookDeliveryLifecycle.sources({ type: "CLAIM" });

const REPLAY_SOURCES = webhookDeliveryLifecycle.sources({ type: "REPLAY" });

const SUBSCRIPTION_STATUS_EVENT_TYPES: ReadonlySet<string> = new Set([
	EventsEnum.SUBSCRIPTION_UPDATED,
	EventsEnum.SUBSCRIPTION_PAUSED,
	EventsEnum.SUBSCRIPTION_RESUMED,
]);

const subscriptionStatusEventDataSchema = z.object({
	subscription: z.object({ status: z.string() }),
});

const subscriptionStatusOfEventData = (data: unknown): string | null => {
	const parsed = subscriptionStatusEventDataSchema.safeParse(data);
	return parsed.success ? parsed.data.subscription.status : null;
};

const webhookEndpointResponse = (result: DbWebhookEndpoint) => ({
	id: addPrefix("webhook_endpoints", result.id),
	object: "webhook_endpoint" as const,
	url: result.url,
	description: result.description,
	enabled_events: result.enabled_events,
	is_active: result.is_active,
	event_shape: result.event_shape,
	api_version: result.api_version,
	metadata: result.metadata as Metadata,
	deleted: result.deleted,
	deleted_at: toUnix(result.deleted_at),
	shared_secret: result.secret_sealed === null,
	previous_secret_expires_at: toUnix(result.previous_secret_expires_at),
	disabled_reason:
		result.disabled_reason as WebhookEndpointDisabledReason | null,
	disabled_at: toUnix(result.disabled_at),
	failing_since: toUnix(result.failing_since),
	throttled_until: toUnix(result.throttled_until),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const pluginHookDeliveryRecord = (
	result: DbPluginHookDelivery,
): PluginHookDeliveryRecord => ({
	id: result.id,
	event_id: result.event_id,
	plugin_id: result.plugin_id,
	hook: result.hook,
	claimed_at: result.claimed_at,
});

const webhookEndpointSigningState = (
	result: DbWebhookEndpoint,
): WebhookEndpointSigningState => ({
	id: result.id,
	url: result.url,
	is_active: result.is_active,
	deleted: result.deleted,
	// SAFETY: disabled_reason is the webhook_endpoint_disabled_reason enum, whose values are WebhookEndpointDisabledReason.
	disabled_reason:
		result.disabled_reason as WebhookEndpointDisabledReason | null,
	secret_sealed: result.secret_sealed ?? null,
	previous_secret_sealed: result.previous_secret_sealed ?? null,
	previous_secret_expires_at: result.previous_secret_expires_at ?? null,
	failing_since: result.failing_since ?? null,
	consecutive_failures: result.consecutive_failures ?? 0,
	throttled_until: result.throttled_until ?? null,
});

const emailDeliveryResponse = (
	result: DbEmailDelivery,
): EmailDeliveryResponse => ({
	id: addPrefix("email_deliveries", result.id),
	object: "email_delivery" as const,
	customer_id: addPrefix("customers", result.customer_id),
	type: result.type,
	recipient: result.recipient,
	provider: result.provider,
	provider_message_id: result.provider_message_id,
	status: result.status as EmailDeliveryStatus,
	error: result.error,
	test_clock_id: testClockRef(result.test_clock_id),
	// SAFETY: data is written only by recordEmailDelivery, as the object payload of the held email job.
	data: (result.data ?? null) as UnknownRecord | null,
	clock_time: result.clock_time
		? Math.floor(result.clock_time.getTime() / 1000)
		: null,
	created_at: Math.floor(result.created_at.getTime() / 1000),
});

const webhookDeliveryResponse = (result: DbWebhookDelivery) => ({
	id: addPrefix("webhook_deliveries", result.id),
	object: "webhook_delivery" as const,
	endpoint_id: addPrefix("webhook_endpoints", result.endpoint_id),
	event_id: addPrefix("events", result.event_id),
	url: result.url,
	payload: result.payload as Record<string, unknown>,
	headers: result.headers,
	status_code: result.status_code as number | null,
	response_body: result.response_body,
	response_time_ms: result.response_time_ms,
	error: result.error,
	status: result.status,
	attempts: result.attempts,
	next_retry_at: toUnix(result.next_retry_at),
	delivered_at: toUnix(result.delivered_at),
	trigger: result.trigger,
	payload_redacted_at: toUnix(result.payload_redacted_at),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: toUnix(result.updated_at),
});

const WEBHOOK_DELIVERY_ENVELOPE_KEYS = [
	"id",
	"object",
	"type",
	"object_type",
	"object_id",
	"api_version",
	"request_id",
	"timestamp",
	"created_at",
] as const;

const webhookDeliveryEnvelope = (
	payload: WebhookDeliveryResponse["payload"],
): WebhookDeliveryResponse["payload"] => {
	const envelope: WebhookDeliveryResponse["payload"] = {};
	for (const key of WEBHOOK_DELIVERY_ENVELOPE_KEYS) {
		if (payload[key] !== undefined) envelope[key] = payload[key];
	}
	return envelope;
};
const providerCallbackResponse = (
	result: DbProviderCallback,
): ProviderCallbackResponse => ({
	id: addPrefix("provider_callbacks", result.id),
	object: "provider_callback" as const,
	provider: result.provider,
	route: result.route,
	kind: result.kind as ProviderCallbackKind,
	source_ip: result.source_ip,
	headers: result.headers as Record<string, string>,
	token_present: result.token_present,
	body: result.body as Record<string, unknown> | unknown[] | null,
	body_bytes: result.body_bytes,
	body_sha256: result.body_sha256,
	body_truncated: result.body_truncated,
	http_status: result.http_status,
	response_body: result.response_body,
	outcome: result.outcome as ProviderCallbackOutcome,
	outcome_code: result.outcome_code,
	result_code: result.result_code,
	provider_reference: result.provider_reference,
	receipt_number: result.receipt_number,
	amount: result.amount,
	payment_intent_id: result.payment_intent_id
		? addPrefix("payment_intents", result.payment_intent_id)
		: null,
	refund_id: result.refund_id ? addPrefix("refunds", result.refund_id) : null,
	payment_receipt_id: result.payment_receipt_id
		? addPrefix("payment_receipts", result.payment_receipt_id)
		: null,
	provider_event_record_id: result.provider_event_record_id,
	duration_ms: result.duration_ms,
	created_at: Math.floor(result.created_at.getTime() / 1000),
	processed_at: toUnix(result.processed_at),
	updated_at: Math.floor(result.updated_at.getTime() / 1000),
});

const auditLogResponse = (result: DbAuditLog) => ({
	id: addPrefix("audit_logs", result.id),
	object: "audit_log" as const,
	action: result.action,
	actor_type: result.actor_type,
	actor_id: result.actor_id ?? null,
	object_type: result.object_type,
	object_id: result.object_id,
	changes: result.changes as {
		before?: UnknownRecord;
		after?: UnknownRecord;
	} | null,
	ip_address: result.ip_address ?? null,
	user_agent: result.user_agent ?? null,
	api_version: result.api_version ?? null,
	metadata: result.metadata as Metadata,
	created_at: Math.floor(result.created_at.getTime() / 1000),
});

const createTimestampPair = () => {
	const stamp = realClock.now();
	return {
		created_at: stamp,
		updated_at: stamp,
	};
};

const invoiceIssuedAt = (invoice: DbInvoice): Date | null =>
	invoice.test_clock_id === null ? invoice.created_at : invoice.period_start;

const DEFAULT_DUE_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const INVOICE_ROUNDING_DESCRIPTION = "Rounding";
const REFUND_PAGE_SIZE = 500;
const DUE_RENEWAL_PAGE = 100;
type DueRenewal = {
	row: DbSubscription;
	id: string;
	at: Date;
	periodEnd: Date;
};
const PAYMENT_STATUS_CHECK_DELAY_MS = 5 * 60 * 1000;
const NON_TERMINAL_PAYMENT_INTENT_STATUSES = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.PROCESSING,
	PaymentIntentStatus.REQUIRES_ACTION,
];
const CONFIRMABLE_PAYMENT_INTENT_STATUSES = paymentIntentLifecycle.sources({
	type: "CONFIRM",
});
const UPDATABLE_PAYMENT_INTENT_STATUSES = paymentIntentLifecycle.sources({
	type: "UPDATE",
});
const TEST_CLOCK_EVENT_ORDER: readonly TestClockDueEvent["type"][] = [
	"meter_credit_expiry",
	"renewal",
	"reminder",
	"trial_end",
	"resume",
	"incomplete_expiry",
	"dunning",
	"dunning_reminder",
	"invoice_finalize",
	"invoice_reminder",
	"checkout_expiry",
	"payment_status_check",
	"refund_recheck",
	"refund_status_check",
	"payout_status_check",
];

const earliestDue = <R extends { id: string; at: Date | null }>(
	rows: R[],
	notAfter: Date,
): (R & { at: Date }) | null => {
	let best: (R & { at: Date }) | null = null;
	for (const entry of rows) {
		const { id, at } = entry;
		if (!at || at.getTime() > notAfter.getTime()) continue;
		if (
			!best ||
			at.getTime() < best.at.getTime() ||
			(at.getTime() === best.at.getTime() && id < best.id)
		) {
			best = { ...entry, at };
		}
	}
	return best;
};

const addDaysToDate = (from: Date, days: number): Date =>
	new Date(from.getTime() + days * MS_PER_DAY);

const paymentMethodChanged = (
	methodId: string,
	action: "detached" | "deleted",
) =>
	new ApiError(
		`Payment method '${addPrefix("payment_methods", methodId)}' changed before it could be ${action}; retrieve it and try again.`,
		"PAYMENT_METHOD_CHANGED",
		409,
	);

const subscriptionItemGone = (itemId: string) =>
	new ApiError(
		`No subscription item found with id: '${addPrefix("subscription_items", itemId)}'`,
		"SUBSCRIPTION_ITEM_NOT_FOUND",
		404,
	);

export const createInternalAdapter = (
	adapter: DBAdapter<SenlyOptions>,
	options: {
		invoiceNumberPrefix?: string;
		allowSharedMeterSubscriptions?: boolean;
		defaultBillingTimeZone?: string;
		finalizationGraceMs?: number;
		calculateLineTax?: LineTaxCalculator | undefined;
		licenseKeySecret?: string | undefined;
		discountStacking?: DiscountStackingConfig | undefined;
	} = {},
): InternalAdapter => {
	const defaultBillingTimeZone = resolveBillingTimeZone({
		defaultTimeZone: options.defaultBillingTimeZone,
	});
	const finalizationGraceMs = options.finalizationGraceMs ?? 0;
	const discountStacking =
		options.discountStacking ?? resolveDiscountStacking({});
	const {
		create,
		update,
		count,
		countBy,
		findMany,
		findAll,
		remove,
		updateMany,
		removeMany,
		findOne,
		increment,
	} = getAdapterOperations(adapter);
	const cursorPage = createCursorPager({ findMany, findOne });
	const licenseKeys = createLicenseKeyVault({
		ops: { findOne, findMany, update },
		secret: options.licenseKeySecret,
		respond: licenseKeyResponse,
	});
	const keysetPage = createKeysetPager({ findMany, findOne });
	const rollupOps = { create, findMany, update, removeMany };
	const billingThresholds = createBillingThresholds({ findMany, findOne });
	const invoiceNumbers = createInvoiceNumberAllocator(
		{ create, findOne, increment },
		options.invoiceNumberPrefix,
	);
	const creditNoteNumbers = createInvoiceNumberAllocator(
		{ create, findOne, increment },
		CREDIT_NOTE_NUMBER_PREFIX,
		"credit_notes",
	);

	const failQueuedDeliveries = (endpointId: string, error: string) =>
		updateMany(
			"webhook_deliveries",
			[
				{ field: "endpoint_id", value: endpointId },
				{
					field: "status",
					value: ENDPOINT_INACTIVE_SOURCES,
					operator: "in",
				},
			],
			{ status: WebHookStatus.FAILED, error, next_retry_at: null },
		);

	const customerTestClockId = async (customerId: string) =>
		(await findOne("customers", [{ field: "id", value: customerId }]))
			?.test_clock_id ?? null;

	const liveTestClock = (id: string): Where[] => [
		{ field: "id", value: id },
		{ field: "deleted_at", value: null },
	];

	const changeTestClockJson = async <T>(
		id: string,
		change: (clock: DbTestClock) => {
			patch?: Partial<DbTestClockInsert>;
			result: T;
		},
	): Promise<T> =>
		runWithTransaction(adapter, async () => {
			const locked = await update("test_clocks", liveTestClock(id), {
				updated_at: realClock.now(),
			});
			if (!locked) {
				throw new TestClockNotFoundError(
					addPrefix("test_clocks", stripPrefix(id)),
				);
			}
			const { patch, result } = change(locked);
			if (patch) {
				await update("test_clocks", [{ field: "id", value: id }], patch);
			}
			return result;
		});

	const admitTestClockCustomer = async (id: string): Promise<void> => {
		const [clock] = await findMany("test_clocks", liveTestClock(id), {
			limit: 1,
			lock: "update",
		});
		if (!clock) {
			throw new TestClockNotFoundError(
				addPrefix("test_clocks", stripPrefix(id)),
			);
		}
		const held = await count("customers", [
			{ field: "test_clock_id", value: id },
			{ field: "deleted", value: false },
		]);
		if (held >= TEST_CLOCK_CUSTOMER_LIMIT) {
			throw new TestClockCustomerLimitError(
				addPrefix("test_clocks", stripPrefix(id)),
			);
		}
	};

	const SWEEP_PAGE_DEFAULT_LIMIT = 100;

	const afterSweepCursor = (after: string | undefined): Where[] =>
		after ? [{ field: "id", value: after, operator: "gt" }] : [];

	const sweepPageSize = (page: SweepPage | undefined) =>
		page?.limit ?? SWEEP_PAGE_DEFAULT_LIMIT;

	const withoutPausedSubscriptions = async (
		invoices: DbInvoice[],
	): Promise<DbInvoice[]> => {
		const subscriptionIds = [
			...new Set(
				invoices.flatMap((invoice) =>
					invoice.subscription_id ? [invoice.subscription_id] : [],
				),
			),
		];
		if (subscriptionIds.length === 0) return invoices;
		const paused = new Set(
			(
				await findMany("subscriptions", [
					{ field: "id", value: subscriptionIds, operator: "in" },
					{ field: "status", value: SubscriptionStatus.PAUSED },
				])
			).map((subscription) => subscription.id),
		);
		return invoices.filter(
			(invoice) =>
				!invoice.subscription_id || !paused.has(invoice.subscription_id),
		);
	};

	const subscriptionDunning = async (
		subscriptionId: string,
		ownDunning: unknown,
	): Promise<DunningOverride | null> => {
		if (ownDunning) return storedDunning(ownDunning);
		const items = await findMany(
			"subscription_items",
			[{ field: "subscription_id", value: subscriptionId }],
			{ sortBy: { field: "created_at", direction: "asc" } },
		);
		if (items.length === 0) return null;
		const prices = await findMany("prices", [
			{
				field: "id",
				value: items.map((item) => item.price_id),
				operator: "in",
			},
		]);
		const products = await findMany("products", [
			{
				field: "id",
				value: prices.map((price) => price.product_id),
				operator: "in",
			},
		]);
		const productOf = new Map(
			prices.map((price) => [price.id, price.product_id]),
		);
		for (const item of items) {
			const product = products.find(
				(candidate) => candidate.id === productOf.get(item.price_id),
			);
			if (product?.dunning) return storedDunning(product.dunning);
		}
		return null;
	};

	const anyDunningOverride = async (): Promise<boolean> =>
		(
			await Promise.all([
				findOne("subscriptions", [
					{ field: "dunning", value: null, operator: "ne" },
				]),
				findOne("products", [
					{ field: "dunning", value: null, operator: "ne" },
				]),
			])
		).some((row) => row !== null);

	const adjustPendingProration = async (
		subscriptionId: string,
		deltaMinorUnits: number,
		taxDeltaMinorUnits = 0,
	): Promise<number> => {
		const maxAttempts = 5;
		for (let attempt = 0; attempt < maxAttempts; attempt++) {
			const current = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!current) {
				throw new Error(`Subscription ${subscriptionId} not found`);
			}
			if (deltaMinorUnits === 0 && taxDeltaMinorUnits === 0) {
				return current.pending_proration_adjustment;
			}
			const result = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{
						field: "pending_proration_adjustment",
						value: current.pending_proration_adjustment,
					},
					{
						field: "pending_proration_tax",
						value: current.pending_proration_tax,
					},
				],
				{
					pending_proration_adjustment:
						current.pending_proration_adjustment + deltaMinorUnits,
					pending_proration_tax:
						current.pending_proration_tax + taxDeltaMinorUnits,
				},
			);
			if (result) return result.pending_proration_adjustment;
		}
		throw new Error(
			`Subscription ${subscriptionId} pending proration accumulator contended after ${maxAttempts} attempts`,
		);
	};

	const productTaxRates = async (
		prices: readonly DbPrice[],
	): Promise<Map<string, number>> => {
		const productIds = [...new Set(prices.map((price) => price.product_id))];
		const products = productIds.length
			? await findMany(
					"products",
					[{ field: "id", value: productIds, operator: "in" }],
					{ limit: productIds.length },
				)
			: [];
		return new Map(
			products.map((product) => [product.id, productTaxPercent(product)]),
		);
	};

	const firstDiscountApplication = async (
		subscriptionId: string,
		discountId: string,
	): Promise<DiscountFirstApplied | null> => {
		const [redemption] = await findMany(
			"discount_redemptions",
			[
				{ field: "subscription_id", value: subscriptionId },
				{ field: "discount_id", value: discountId },
			],
			{ sortBy: { field: "created_at", direction: "asc" }, limit: 1 },
		);
		if (!redemption) return null;
		const invoice = redemption.invoice_id
			? await findOne("invoices", [
					{ field: "id", value: redemption.invoice_id },
				])
			: null;
		const redeemedAt = { at: redemption.created_at, periodStart: false };
		if (!invoice?.period_start) return redeemedAt;
		return (await invoiceCarriesDiscount(invoice.id, discountId))
			? { at: invoice.period_start, periodStart: true }
			: redeemedAt;
	};

	const invoiceCarriesDiscount = async (
		invoiceId: string,
		discountId: string,
	): Promise<boolean> =>
		(await count("invoice_line_items", [
			{ field: "invoice_id", value: invoiceId },
			{ field: "discount_id", value: discountId },
		])) > 0;

	const discountAppliedOnLiveInvoice = async (
		subscriptionId: string,
		discountId: string,
	): Promise<boolean> => {
		const redemptions = await findMany("discount_redemptions", [
			{ field: "subscription_id", value: subscriptionId },
			{ field: "discount_id", value: discountId },
		]);
		if (redemptions.some((redemption) => !redemption.invoice_id)) return true;
		const linkedInvoiceIds = redemptions.flatMap((redemption) =>
			redemption.invoice_id ? [redemption.invoice_id] : [],
		);
		if (
			linkedInvoiceIds.length > 0 &&
			(await count("invoices", [
				{ field: "id", value: linkedInvoiceIds, operator: "in" },
				{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
			])) > 0
		) {
			return true;
		}
		const invoices = await findMany("invoices", [
			{ field: "subscription_id", value: subscriptionId },
			{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
			{ field: "discount", value: 0, operator: "gt" },
		]);
		if (invoices.length === 0) return false;
		return (
			(await count("invoice_line_items", [
				{
					field: "invoice_id",
					value: invoices.map((invoice) => invoice.id),
					operator: "in",
				},
				{ field: "discount_id", value: discountId },
			])) > 0
		);
	};

	const canRedeemDiscount = async (
		discount: DbDiscount,
		customerId: string,
		base: number,
	): Promise<boolean> => {
		const at = now();
		if (discountAvailability(discount, at) !== "available") return false;
		if (base < (discount.minimum_amount ?? 0)) return false;

		await update("discounts", [{ field: "id", value: discount.id }], {
			updated_at: realClock.now(),
		});

		if (
			discount.max_uses !== null &&
			discountAvailability(
				discount,
				at,
				await count("discount_redemptions", [
					{ field: "discount_id", value: discount.id },
				]),
			) === "used_up"
		) {
			return false;
		}
		return !(
			discount.max_uses_per_customer !== null &&
			(await count("discount_redemptions", [
				{ field: "discount_id", value: discount.id },
				{ field: "customer_id", value: customerId },
			])) >= discount.max_uses_per_customer
		);
	};

	const discountEligibility = async (
		discount: DbDiscount,
		customerId: string,
		prices: readonly (DbPrice | undefined)[],
		firstApplication: boolean,
	): Promise<boolean[] | null> => {
		const priced = prices.flatMap((price, index) =>
			price ? [{ index, price }] : [],
		);
		const applicability = await resolveDiscountApplicability(adapter, {
			discount_id: discount.id,
			customer_id: customerId,
			items: priced.map(({ price }) => ({
				price_id: price.id,
				product_id: price.product_id,
			})),
			include_deleted: discount.deleted,
		});
		if (
			!applicability.applicable &&
			(firstApplication || applicability.code === "DISCOUNT_NOT_FOUND")
		) {
			return null;
		}
		const eligible = prices.map(() => false);
		priced.forEach(({ index }, position) => {
			eligible[index] = applicability.eligible[position] ?? false;
		});
		return eligible;
	};

	const resolveInvoiceDiscounts = async (
		subscription: DbSubscription,
		periodStart: Date,
		lines: readonly InvoicePricingLine[],
		prices: readonly (DbPrice | undefined)[],
		allowanceOf?: (discount: DbDiscount) => Promise<number>,
	): Promise<{
		applied: Array<{
			discount: DbDiscount;
			firstApplication: boolean;
			amount: number;
		}>;
		lines: InvoicePricingLine[];
		lineDiscountIds: (string | null)[];
		amount: number;
	} | null> => {
		const stacking = discountStacking;
		const candidates: DiscountStackCandidate<DbDiscount>[] = [];
		const firstApplications = new Set<string>();
		for (const discountId of subscriptionDiscountIds(subscription).slice(
			0,
			stacking.maxStacked,
		)) {
			const discount = await findOne("discounts", [
				{ field: "id", value: discountId },
				{ field: "deleted", value: false },
			]);
			if (!discount) continue;
			const firstApplied = await firstDiscountApplication(
				subscription.id,
				discount.id,
			);
			if (
				firstApplied &&
				!discountCoversPeriod(discount, firstApplied, periodStart, subscription)
			) {
				continue;
			}
			const eligible = await discountEligibility(
				discount,
				subscription.customer_id,
				prices,
				!firstApplied,
			);
			if (!eligible) continue;
			const base = discountableSubtotal(
				lines.map((line, index) => ({
					...line,
					discountable: line.discountable && (eligible[index] ?? false),
				})),
			);
			if (
				!firstApplied &&
				!(await canRedeemDiscount(discount, subscription.customer_id, base))
			) {
				continue;
			}
			if (!firstApplied) firstApplications.add(discount.id);
			candidates.push({
				discount,
				eligible,
				...(allowanceOf && { maxAmount: await allowanceOf(discount) }),
			});
		}
		const stack = stackDiscounts(lines, candidates, stacking.stacking);
		if (stack.applied.length === 0) return null;
		return {
			applied: stack.applied.map((entry) => ({
				discount: entry.discount,
				firstApplication: firstApplications.has(entry.discount.id),
				amount: entry.amount,
			})),
			lines: lines.map((line, index) => ({
				...line,
				lineDiscount: stack.lineDiscounts[index] ?? 0,
			})),
			lineDiscountIds: stack.lineDiscountedBy.map(
				(discount) => discount?.id ?? null,
			),
			amount: stack.total,
		};
	};

	const redeemedAfterPeriodInvoice = async (
		subscriptionId: string,
		discountId: string,
		periodStart: Date,
		periodInvoice: DbInvoice,
	): Promise<boolean> => {
		const redemptions = (
			await findMany("discount_redemptions", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "discount_id", value: discountId },
			])
		).filter(
			(redemption) =>
				redemption.created_at.getTime() > periodInvoice.created_at.getTime(),
		);
		if (redemptions.some((redemption) => !redemption.invoice_id)) return true;
		const invoiceIds = redemptions.flatMap((redemption) =>
			redemption.invoice_id ? [redemption.invoice_id] : [],
		);
		return (
			invoiceIds.length > 0 &&
			(await count("invoices", [
				{ field: "id", value: invoiceIds, operator: "in" },
				{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
				{ field: "period_start", value: periodStart, operator: "gte" },
			])) > 0
		);
	};

	const billedPeriodDiscounts = async (
		subscription: DbSubscription,
	): Promise<DbDiscount[]> => {
		const periodStart = subscription.current_period_start;
		if (!periodStart) return [];
		const stackedIds = subscriptionDiscountIds(subscription);
		const periodInvoice = await findOne("invoices", [
			{ field: "subscription_id", value: subscription.id },
			{ field: "period_start", value: periodStart },
			{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
			{ field: "proration_purpose", value: null },
		]);
		const covering: DbDiscount[] = [];
		for (const discountId of stackedIds) {
			const discount = await findOne("discounts", [
				{ field: "id", value: discountId },
				...(periodInvoice ? [] : [{ field: "deleted" as const, value: false }]),
			]);
			if (!discount) continue;
			if (
				periodInvoice &&
				!(await redeemedAfterPeriodInvoice(
					subscription.id,
					discountId,
					periodStart,
					periodInvoice,
				))
			) {
				continue;
			}
			const firstApplied = await firstDiscountApplication(
				subscription.id,
				discount.id,
			);
			if (
				firstApplied &&
				discountCoversPeriod(discount, firstApplied, periodStart, subscription)
			) {
				covering.push(discount);
			}
		}
		if (covering.length > 0 || !periodInvoice) return covering;
		const invoiced = [
			...new Set(
				(
					await findAll("invoice_line_items", [
						{ field: "invoice_id", value: periodInvoice.id },
					])
				).flatMap((line) => (line.discount_id ? [line.discount_id] : [])),
			),
		].sort(
			(a, b) =>
				(stackedIds.indexOf(a) === -1
					? stackedIds.length
					: stackedIds.indexOf(a)) -
				(stackedIds.indexOf(b) === -1
					? stackedIds.length
					: stackedIds.indexOf(b)),
		);
		const found: DbDiscount[] = [];
		for (const discountId of invoiced) {
			const discount = await findOne("discounts", [
				{ field: "id", value: discountId },
			]);
			if (discount) found.push(discount);
		}
		return found;
	};

	const prorateSubscriptionItems = async (
		subscription: DbSubscription,
		previous: {
			items: readonly DbSubscriptionItem[];
			priceMap: Map<string, DbPrice>;
		} | null,
		next: {
			items: readonly DbSubscriptionItem[];
			priceMap: Map<string, DbPrice>;
		} | null,
		upcoming: DbSubscription = subscription,
	): Promise<{
		lines: InvoicePricingLine[];
		pricing: InvoicePricing;
		redemptions: Array<{ discount_id: string; amount: number }>;
	}> => {
		const lineTax = invoiceLineTax(subscription.customer_id);
		const sideLines = async (
			side: NonNullable<typeof previous>,
		): Promise<{
			lines: InvoicePricingLine[];
			prices: (DbPrice | undefined)[];
		}> => {
			const taxRates = await productTaxRates([...side.priceMap.values()]);
			const prices = side.items.map((item) => side.priceMap.get(item.price_id));
			const lines: InvoicePricingLine[] = [];
			for (const [index, item] of side.items.entries()) {
				const price = prices[index];
				lines.push({
					amount:
						!price || price.type === "METERED"
							? 0
							: (await licensedLineAmount(price, item.quantity)).amount,
					taxRate: price ? (taxRates.get(price.product_id) ?? 0) : 0,
					discountable: true,
					...(lineTax && price && { taxSubject: invoiceLineTaxSubject(price) }),
				});
			}
			return { lines, prices };
		};

		const billedBasis = async (): Promise<InvoicePricingLine[]> => {
			if (!previous) return [];
			const { lines, prices } = await sideLines(previous);
			const candidates: DiscountStackCandidate<DbDiscount>[] = [];
			for (const discount of await billedPeriodDiscounts(subscription)) {
				const eligible = await discountEligibility(
					discount,
					subscription.customer_id,
					prices,
					false,
				);
				if (eligible) candidates.push({ discount, eligible });
			}
			const stack = stackDiscounts(
				lines,
				candidates,
				discountStacking.stacking,
			);
			return lines.map((line, index) => ({
				...line,
				lineDiscount: stack.lineDiscounts[index] ?? 0,
			}));
		};

		const upcomingBasis = async (): Promise<{
			lines: InvoicePricingLine[];
			firstApplied: Array<{ discount: DbDiscount; amount: number }>;
		}> => {
			if (!next || !subscription.current_period_start) {
				return { lines: [], firstApplied: [] };
			}
			const { lines, prices } = await sideLines(next);
			const resolved = await resolveInvoiceDiscounts(
				upcoming,
				subscription.current_period_start,
				lines,
				prices,
			);
			if (!resolved) return { lines, firstApplied: [] };
			return {
				lines: resolved.lines,
				firstApplied: resolved.applied
					.filter((entry) => entry.firstApplication)
					.map(({ discount, amount }) => ({ discount, amount })),
			};
		};

		const billed = await billedBasis();
		const { firstApplied, lines: upcomingLines } = await upcomingBasis();
		const ratio = calculateRemainingPeriodRatio(
			subscription.current_period_start,
			subscription.current_period_end,
		);
		const lines: InvoicePricingLine[] = [];
		if (lineTax) {
			const before = netAmountByProduct(billed);
			const after = netAmountByProduct(upcomingLines);
			for (const key of [
				...new Set([...before.keys(), ...after.keys()]),
			].sort()) {
				const basis = after.get(key)?.line ?? before.get(key)?.line;
				const amount = roundHalfAwayFromZero(
					((after.get(key)?.net ?? 0) - (before.get(key)?.net ?? 0)) * ratio,
				);
				if (!basis || amount === 0) continue;
				lines.push({
					amount,
					taxRate: basis.taxRate,
					discountable: false,
					...(basis.taxSubject && { taxSubject: basis.taxSubject }),
				});
			}
		} else {
			const before = netAmountByTaxRate(billed);
			const after = netAmountByTaxRate(upcomingLines);
			for (const taxRate of [
				...new Set([...before.keys(), ...after.keys()]),
			].sort((a, b) => a - b)) {
				const amount = roundHalfAwayFromZero(
					((after.get(taxRate) ?? 0) - (before.get(taxRate) ?? 0)) * ratio,
				);
				if (amount !== 0) lines.push({ amount, taxRate, discountable: false });
			}
		}
		return {
			lines,
			pricing: priceInvoiceLines(lines, 0, lineTax),
			redemptions: firstApplied.flatMap(({ discount, amount }) => {
				const redeemedAmount = Math.round(amount * ratio);
				return redeemedAmount > 0
					? [{ discount_id: discount.id, amount: redeemedAmount }]
					: [];
			}),
		};
	};

	const recordProrationRedemption = async (
		subscription: DbSubscription,
		redemptions: ReadonlyArray<{ discount_id: string; amount: number }>,
		invoiceId: string | null,
	) => {
		for (const redemption of redemptions) {
			await create("discount_redemptions", {
				discount_id: redemption.discount_id,
				customer_id: subscription.customer_id,
				subscription_id: subscription.id,
				invoice_id:
					invoiceId &&
					!(await invoiceCarriesDiscount(invoiceId, redemption.discount_id))
						? invoiceId
						: null,
				discount_amount: redemption.amount,
			});
		}
	};

	const linkPendingProrationRedemptions = async (
		subscriptionId: string,
		invoiceId: string,
	) => {
		const pending = await findMany("discount_redemptions", [
			{ field: "subscription_id", value: subscriptionId },
			{ field: "invoice_id", value: null },
		]);
		for (const redemption of pending) {
			if (await invoiceCarriesDiscount(invoiceId, redemption.discount_id)) {
				continue;
			}
			await update(
				"discount_redemptions",
				[{ field: "id", value: redemption.id }],
				{ invoice_id: invoiceId },
			);
		}
	};

	const createProrationLineItems = async (
		invoiceId: string,
		proration: { lines: InvoicePricingLine[]; pricing: InvoicePricing },
		line: {
			description: string;
			period_start: Date;
			period_end: Date | null;
			metadata: Metadata;
		},
	) => {
		for (const [index, item] of proration.lines.entries()) {
			await create("invoice_line_items", {
				invoice_id: invoiceId,
				subscription_item_id: null,
				price_id: null,
				discount_id: null,
				description: line.description,
				quantity: 1,
				unit_amount: proration.pricing.lines[index]?.amount ?? item.amount,
				amount: proration.pricing.lines[index]?.amount ?? item.amount,
				discount_amount: 0,
				tax_amount: proration.pricing.lines[index]?.tax_amount ?? 0,
				period_start: line.period_start,
				period_end: line.period_end,
				metadata: line.metadata,
			});
		}
	};

	const measuredMeterUsage = async (
		meter: DbMeter,
		customerId: string,
		periodStart: Date,
		periodEnd: Date,
		billedElsewhere: MeterLineWindow[] = [],
	): Promise<number> => {
		if (periodEnd <= periodStart) {
			throw new Error("Meter usage period_end must be after period_start");
		}
		return measureMeterUsage(
			{ findMany },
			meter,
			customerId,
			periodStart,
			periodEnd,
			billedElsewhere,
		);
	};

	const invoicedItemForUsage = async (
		customerId: string,
		timestamp: Date,
		meterIds: ReadonlySet<string>,
	): Promise<DbSubscriptionItem | undefined> => {
		const closedSubscriptions = (
			await findMany(
				"subscriptions",
				[{ field: "customer_id", value: customerId }],
				{ limit: 1000, lock: "share" },
			)
		).filter((subscription) => timestamp < openUsageBoundary(subscription));
		if (closedSubscriptions.length === 0 || meterIds.size === 0) {
			return undefined;
		}
		const items = (
			await findMany(
				"subscription_items",
				[
					{
						field: "subscription_id",
						value: closedSubscriptions.map((subscription) => subscription.id),
						operator: "in",
					},
				],
				{ limit: 1000 },
			)
		).filter((item) => item.ended_at === null || timestamp < item.ended_at);
		const priceMeterIds = new Map(
			[...(await pricesById(items.map((item) => item.price_id)))].map(
				([id, price]) => [id, price.meter_id],
			),
		);
		const subscriptionsById = new Map(
			closedSubscriptions.map((subscription) => [
				subscription.id,
				subscription,
			]),
		);
		for (const item of items) {
			const meterId = item.meter_id ?? priceMeterIds.get(item.price_id);
			if (!meterId || !meterIds.has(meterId)) continue;
			const subscription = subscriptionsById.get(item.subscription_id);
			if (!subscription) continue;
			const knownStarts = [
				subscription.trial_start,
				subscription.billing_cycle_anchor,
			].filter((start): start is Date => start !== null);
			if (knownStarts.some((start) => start <= timestamp)) return item;
			const [first] = await findMany(
				"invoices",
				[
					{ field: "subscription_id", value: subscription.id },
					{ field: "period_start", value: null, operator: "ne" },
				],
				{ limit: 1, sortBy: { field: "period_start", direction: "asc" } },
			);
			const firstStart =
				first?.period_start ??
				(knownStarts.length === 0 ? subscription.current_period_start : null);
			if (firstStart && firstStart <= timestamp) return item;
		}
		return undefined;
	};

	const findAllUsageRecords = async (
		filters: Where[],
	): Promise<DbUsageRecord[]> => {
		const records: DbUsageRecord[] = [];
		const pageSize = 1000;
		const notCanceled: Where[] = [
			...filters,
			{ field: "canceled_at", value: null },
		];
		let lastId: string | undefined;
		for (;;) {
			const page = await findMany(
				"usage_records",
				lastId
					? [...notCanceled, { field: "id", value: lastId, operator: "gt" }]
					: notCanceled,
				{ limit: pageSize, sortBy: { field: "id", direction: "asc" } },
			);
			records.push(...page);
			lastId = page[page.length - 1]?.id;
			if (page.length < pageSize || !lastId) return records;
		}
	};

	const pricesById = async (ids: string[]): Promise<Map<string, DbPrice>> => {
		const unique = [...new Set(ids)];
		if (unique.length === 0) return new Map();
		const prices = await findMany(
			"prices",
			[{ field: "id", value: unique, operator: "in" }],
			{ limit: unique.length },
		);
		return new Map(prices.map((price) => [price.id, price]));
	};

	const subscriptionsBillingUsage = async (
		subscriptions: readonly DbSubscription[],
	): Promise<Set<string>> => {
		if (finalizationGraceMs === 0 || subscriptions.length === 0) {
			return new Set();
		}
		const periodStarts = new Map(
			subscriptions.map((subscription) => [
				subscription.id,
				subscription.current_period_start,
			]),
		);
		const items: DbSubscriptionItem[] = [];
		let lastId: string | undefined;
		for (;;) {
			const page = await findMany(
				"subscription_items",
				[
					{
						field: "subscription_id",
						value: [...periodStarts.keys()],
						operator: "in",
					},
					...(lastId
						? [{ field: "id", value: lastId, operator: "gt" as const }]
						: []),
				],
				{ limit: 1000, sortBy: { field: "id", direction: "asc" } },
			);
			for (const item of page) {
				const start = periodStarts.get(item.subscription_id);
				if (start && (!item.ended_at || item.ended_at > start)) {
					items.push(item);
				}
			}
			lastId = page[page.length - 1]?.id;
			if (page.length < 1000 || !lastId) break;
		}
		const prices = await pricesById(items.map((item) => item.price_id));
		return new Set(
			items.flatMap((item) => {
				const price = prices.get(item.price_id);
				return price?.type === "METERED" ||
					price?.model === "TIERED" ||
					price?.model === "VOLUME"
					? [item.subscription_id]
					: [];
			}),
		);
	};

	const renewalDueAt = (
		subscription: DbSubscription,
		billingUsage: ReadonlySet<string>,
	): Date => {
		if (subscription.final_invoice_due_at) {
			return subscription.final_invoice_due_at;
		}
		return billingUsage.has(subscription.id) &&
			!subscription.cancel_at_period_end
			? new Date(
					subscription.current_period_end.getTime() + finalizationGraceMs,
				)
			: subscription.current_period_end;
	};

	const billedUsageEnd = (subscription: DbSubscription): Date | null => {
		const { ended_at: endedAt, canceled_at: canceledAt } = subscription;
		if (!endedAt) return null;
		return canceledAt && canceledAt > endedAt ? canceledAt : endedAt;
	};

	const openUsageBoundary = (subscription: DbSubscription): Date =>
		subscription.usage_period_start && subscription.usage_invoice_due_at
			? subscription.usage_period_start
			: subscription.final_invoice_due_at
				? subscription.current_period_start
				: (billedUsageEnd(subscription) ?? subscription.current_period_start);

	const scanDueRenewals = async (
		scope: Where[],
		notAfter: Date,
		enough: (due: DueRenewal[], lastPeriodEnd: Date) => boolean,
	): Promise<DueRenewal[]> => {
		const due: DueRenewal[] = (
			await findMany(
				"subscriptions",
				[
					...scope,
					{ field: "status", value: SubscriptionStatus.CANCELED },
					{ field: "final_invoice_due_at", value: notAfter, operator: "lte" },
				],
				{
					limit: DUE_RENEWAL_PAGE,
					sortBy: { field: "final_invoice_due_at", direction: "asc" },
				},
			)
		).flatMap((row) =>
			row.final_invoice_due_at
				? [
						{
							row,
							id: row.id,
							at: row.final_invoice_due_at,
							periodEnd: row.current_period_end,
						},
					]
				: [],
		);
		for (const row of await findMany(
			"subscriptions",
			[
				...scope,
				{ field: "usage_invoice_due_at", value: notAfter, operator: "lte" },
			],
			{
				limit: DUE_RENEWAL_PAGE,
				sortBy: { field: "usage_invoice_due_at", direction: "asc" },
			},
		)) {
			if (row.usage_invoice_due_at && row.usage_period_end) {
				due.push({
					row,
					id: row.id,
					at: row.usage_invoice_due_at,
					periodEnd: row.usage_period_end,
				});
			}
		}
		for (let offset = 0; ; offset += DUE_RENEWAL_PAGE) {
			const page = await findMany(
				"subscriptions",
				[
					...scope,
					{
						field: "status",
						value: RENEWING_SUBSCRIPTION_STATUSES,
						operator: "in",
					},
					{ field: "current_period_end", value: notAfter, operator: "lte" },
				],
				{
					limit: DUE_RENEWAL_PAGE,
					offset,
					sortBy: { field: "current_period_end", direction: "asc" },
				},
			);
			const billingUsage = await subscriptionsBillingUsage(page);
			for (const row of page) {
				const at = renewalDueAt(row, billingUsage);
				if (at <= notAfter) {
					due.push({ row, id: row.id, at, periodEnd: row.current_period_end });
				}
			}
			const last = page[page.length - 1];
			if (
				!last ||
				page.length < DUE_RENEWAL_PAGE ||
				enough(due, last.current_period_end)
			) {
				return due;
			}
		}
	};

	const latestReadingHolders = async (
		periodItems: DbSubscriptionItem[],
		periodEnd: Date,
	): Promise<Map<string, { item: DbSubscriptionItem; end: Date }>> => {
		const itemPrices = await pricesById(
			periodItems.map((item) => item.price_id),
		);
		const holders = new Map<string, { item: DbSubscriptionItem; end: Date }>();
		for (const item of periodItems) {
			if (!carriesLastEverReading(itemPrices.get(item.price_id))) continue;
			const lineage = item.copied_from_item_id ?? item.id;
			const end =
				item.ended_at && item.ended_at < periodEnd ? item.ended_at : periodEnd;
			const held = holders.get(lineage);
			const later =
				!held ||
				end > held.end ||
				(end.getTime() === held.end.getTime() &&
					(item.id === lineage ||
						(held.item.id !== lineage &&
							(item.created_at > held.item.created_at ||
								(item.created_at.getTime() === held.item.created_at.getTime() &&
									item.id > held.item.id)))));
			if (later) holders.set(lineage, { item, end });
		}
		return holders;
	};

	const reportedPriceUsage = async (
		price: DbPrice,
		subscriptionId: string,
		periodItems: DbSubscriptionItem[],
		periodStart: Date,
		periodEnd: Date,
	): Promise<{ usage: number; readings: number }> => {
		const inRecordedOrder = (records: DbUsageRecord[]) =>
			records.sort(
				(left, right) =>
					left.recorded_at.getTime() - right.recorded_at.getTime() ||
					left.id.localeCompare(right.id),
			);
		const aggregated = (records: DbUsageRecord[]) => ({
			usage: aggregateUsageRecords(
				price.usage_aggregation,
				inRecordedOrder(records),
			),
			readings: records.length,
		});
		if (price.usage_aggregation !== "LAST_EVER") {
			return aggregated(
				await findAllUsageRecords([
					{ field: "subscription_id", value: subscriptionId },
					{ field: "price_id", value: price.id },
					{ field: "recorded_at", value: periodStart, operator: "gte" },
					{ field: "recorded_at", value: periodEnd, operator: "lt" },
				]),
			);
		}
		const readingEnds = new Map<string, Date>();
		for (const [lineage, holder] of await latestReadingHolders(
			periodItems,
			periodEnd,
		)) {
			if (holder.item.price_id === price.id) {
				readingEnds.set(lineage, holder.end);
			}
		}
		if (readingEnds.size === 0) return { usage: 0, readings: 0 };
		const lineageRecords = await findAllUsageRecords([
			{
				field: "subscription_item_id",
				value: [...readingEnds.keys()],
				operator: "in",
			},
			{ field: "recorded_at", value: periodEnd, operator: "lt" },
		]);
		const recordPrices = await pricesById(
			lineageRecords.map((record) => record.price_id),
		);
		const readings = lineageRecords.filter((record) => {
			const readingEnd = readingEnds.get(record.subscription_item_id);
			return (
				!!readingEnd &&
				record.recorded_at < readingEnd &&
				carriesLastEverReading(recordPrices.get(record.price_id))
			);
		});
		return aggregated(readings);
	};

	const usageAlerts = createUsageAlertMethods({
		ops: { create, findOne, findMany, update, remove },
		measuredMeterUsage,
		reportedItemUsage: async (price, item, periodStart, periodEnd) =>
			(
				await reportedPriceUsage(
					price,
					item.subscription_id,
					[item],
					periodStart,
					periodEnd,
				)
			).usage,
		readMeterProperty,
		openUsageBoundary,
	});

	const liveMeterCredits = createLiveMeterCredits({
		ops: { findMany },
		measuredMeterUsage,
		openUsageBoundary,
	});

	const licensedLineAmount = async (
		price: DbPrice,
		quantity: number,
	): Promise<{ quantity: number; unitAmount: number; amount: number }> => {
		if (
			price.model !== "TIERED" &&
			price.model !== "VOLUME" &&
			price.model !== "PACKAGE"
		) {
			const unitAmount = price.unit_amount ?? 0;
			return {
				quantity,
				unitAmount,
				amount: exactUsageAmount(
					unitAmount * quantity,
					`Price ${price.id} line amount`,
				),
			};
		}
		return meteredLineAmount(
			price,
			quantity,
			price.model === "PACKAGE"
				? []
				: await findMany("price_tiers", [
						{ field: "price_id", value: price.id },
					]),
		);
	};

	const lockMeterCreditBalance = async (
		customerId: string,
		meterId: string,
	): Promise<DbCustomerMeterCreditBalance | null> => {
		const scope: Where[] = [
			{ field: "customer_id", value: customerId },
			{ field: "meter_id", value: meterId },
		];
		const sequence = await increment(
			"customer_meter_credit_balances",
			scope,
			"sequence",
			1,
		);
		if (sequence === null) return null;
		const balance = await findOne("customer_meter_credit_balances", scope);
		if (!balance) return null;
		return { ...balance, sequence };
	};

	const lockOrOpenMeterCreditBalance = async (
		customerId: string,
		meterId: string,
	): Promise<DbCustomerMeterCreditBalance> => {
		const locked = await lockMeterCreditBalance(customerId, meterId);
		if (locked) return locked;
		const opened = await create("customer_meter_credit_balances", {
			customer_id: customerId,
			meter_id: meterId,
			available: 0,
			sequence: 1,
			updated_at: realClock.now(),
		});
		return { ...opened, sequence: 1 };
	};

	const findLiveMeterCreditRemainders = (
		customerId: string,
		meterIds: string[],
	) =>
		findAll("customer_meter_credit_remainders", [
			{ field: "customer_id", value: customerId },
			{ field: "meter_id", value: meterIds, operator: "in" },
			{ field: "remaining", value: 0, operator: "gt" },
		]);

	const meterCreditLiveAfter = (
		remainder: DbCustomerMeterCreditRemainder,
		at: Date,
	) =>
		remainder.expires_at === null ||
		at.getTime() < remainder.expires_at.getTime();

	const byMeterCreditSpendingOrder = (
		a: DbCustomerMeterCreditRemainder,
		b: DbCustomerMeterCreditRemainder,
	) => {
		if (a.expires_at === null || b.expires_at === null) {
			if (a.expires_at !== b.expires_at) return a.expires_at === null ? 1 : -1;
		} else if (a.expires_at.getTime() !== b.expires_at.getTime()) {
			return a.expires_at.getTime() - b.expires_at.getTime();
		}
		return (
			Number(a.balance_sequence) - Number(b.balance_sequence) ||
			a.customer_meter_credit_id.localeCompare(b.customer_meter_credit_id)
		);
	};

	const customerNow = async (testClockId: string | null): Promise<Date> => {
		const clock = currentClock();
		const clockId =
			clock.testClockId === null ? null : stripPrefix(clock.testClockId);
		if (clockId === testClockId) return clock.now();
		if (testClockId === null) return realClock.now();
		const testClock = await findOne("test_clocks", [
			{ field: "id", value: testClockId },
		]);
		return testClock?.frozen_time ?? realClock.now();
	};

	const shiftMeterCreditBalance = async (
		lock: DbCustomerMeterCreditBalance,
		delta: number,
	): Promise<void> => {
		const available = lock.available + delta;
		if (available < 0) throw new Error("Insufficient meter credits");
		const updated = await update(
			"customer_meter_credit_balances",
			[{ field: "id", value: lock.id }],
			{ available, updated_at: realClock.now() },
		);
		if (!updated) throw new Error(`Meter credit balance ${lock.id} not found`);
		lock.available = available;
	};

	const findMeterCreditRemainder = async (creditId: string) => {
		const remainder = await findOne("customer_meter_credit_remainders", [
			{ field: "customer_meter_credit_id", value: creditId },
		]);
		if (!remainder) {
			throw new Error(`Meter credit ${creditId} has no remainder`);
		}
		return remainder;
	};

	const writeMeterCreditRemainder = async (
		remainder: DbCustomerMeterCreditRemainder,
		patch: { remaining: number; revoked?: number; restores?: number },
	): Promise<DbCustomerMeterCreditRemainder> => {
		const updated = await update(
			"customer_meter_credit_remainders",
			[{ field: "id", value: remainder.id }],
			{
				...patch,
				expiry_due_at: patch.remaining > 0 ? remainder.expires_at : null,
				updated_at: realClock.now(),
			},
		);
		if (!updated) {
			throw new Error(`Meter credit remainder ${remainder.id} not found`);
		}
		return updated;
	};

	const findMeterCreditAdjustment = (idempotencyKey: string) =>
		findOne("customer_meter_credit_adjustments", [
			{ field: "idempotency_key", value: idempotencyKey },
		]);

	const writeMeterCreditAdjustment = async (
		lock: DbCustomerMeterCreditBalance,
		remainder: DbCustomerMeterCreditRemainder,
		reason:
			| "benefit_grant_revoked"
			| "benefit_grant_restored"
			| "invoice_voided"
			| "credit_expired",
		amount: number,
		idempotencyKey: string,
	): Promise<void> => {
		await shiftMeterCreditBalance(lock, amount);
		await create("customer_meter_credit_adjustments", {
			customer_id: remainder.customer_id,
			meter_id: remainder.meter_id,
			customer_meter_credit_id: remainder.customer_meter_credit_id,
			amount,
			balance_sequence: Number(lock.sequence),
			reason,
			idempotency_key: idempotencyKey,
		});
	};

	const expireMeterCreditIfDue = async (
		lock: DbCustomerMeterCreditBalance,
		remainder: DbCustomerMeterCreditRemainder,
		at: Date,
	): Promise<{
		remainder: DbCustomerMeterCreditRemainder;
		expired: number;
	}> => {
		if (meterCreditLiveAfter(remainder, at) || remainder.remaining <= 0) {
			return { remainder, expired: 0 };
		}
		const take = remainder.remaining;
		await writeMeterCreditAdjustment(
			lock,
			remainder,
			"credit_expired",
			-take,
			`meter-credit-expire:${remainder.customer_meter_credit_id}:${Number(lock.sequence)}`,
		);
		return {
			remainder: await writeMeterCreditRemainder(remainder, { remaining: 0 }),
			expired: take,
		};
	};

	const meterCreditAwaitsRenewal = async (
		remainder: DbCustomerMeterCreditRemainder,
	): Promise<boolean> => {
		if (remainder.expires_at === null) return false;
		const unrenewed = (
			await findMany("subscriptions", [
				{ field: "customer_id", value: remainder.customer_id },
				{
					field: "status",
					value: [
						SubscriptionStatus.ACTIVE,
						SubscriptionStatus.PAST_DUE,
						SubscriptionStatus.UNPAID,
						SubscriptionStatus.PAUSED,
						SubscriptionStatus.CANCELED,
					],
					operator: "in",
				},
				{
					field: "current_period_end",
					value: remainder.expires_at,
					operator: "lt",
				},
			])
		).filter(
			(subscription) =>
				subscription.status !== SubscriptionStatus.CANCELED ||
				subscription.final_invoice_due_at !== null,
		);
		unrenewed.push(
			...(await findMany("subscriptions", [
				{ field: "customer_id", value: remainder.customer_id },
				{ field: "usage_invoice_due_at", value: null, operator: "ne" },
				{
					field: "usage_period_end",
					value: remainder.expires_at,
					operator: "lt",
				},
			])),
		);
		if (unrenewed.length === 0) return false;
		const [item] = await findMany(
			"subscription_items",
			[
				{
					field: "subscription_id",
					value: unrenewed.map((subscription) => subscription.id),
					operator: "in",
				},
				{ field: "meter_id", value: remainder.meter_id },
			],
			{ limit: 1 },
		);
		return item !== undefined;
	};

	const expireMeterCreditUnlessHeld = async (
		lock: DbCustomerMeterCreditBalance,
		remainder: DbCustomerMeterCreditRemainder,
		at: Date,
	): Promise<{
		remainder: DbCustomerMeterCreditRemainder;
		expired: number;
	}> => {
		if (
			meterCreditLiveAfter(remainder, at) ||
			remainder.remaining <= 0 ||
			(await meterCreditAwaitsRenewal(remainder))
		) {
			return { remainder, expired: 0 };
		}
		return expireMeterCreditIfDue(lock, remainder, at);
	};

	const restoreMeterCreditsForInvoice = async (invoiceId: string) => {
		const consumptions = await findAll("customer_meter_credit_consumptions", [
			{ field: "invoice_id", value: invoiceId },
		]);
		consumptions.sort((a, b) => a.meter_id.localeCompare(b.meter_id));
		for (const consumption of consumptions) {
			const lock = await lockOrOpenMeterCreditBalance(
				consumption.customer_id,
				consumption.meter_id,
			);
			const allocations = await findAll("customer_meter_credit_allocations", [
				{ field: "consumption_id", value: consumption.id },
			]);
			if (allocations.length === 0) continue;
			allocations.sort((a, b) =>
				a.customer_meter_credit_id.localeCompare(b.customer_meter_credit_id),
			);
			const creditIds = allocations.map(
				(allocation) => allocation.customer_meter_credit_id,
			);
			const credits = new Map(
				(
					await findMany("customer_meter_credits", [
						{ field: "id", value: creditIds, operator: "in" },
					])
				).map((credit) => [credit.id, credit]),
			);
			const remainders = new Map(
				(
					await findMany("customer_meter_credit_remainders", [
						{
							field: "customer_meter_credit_id",
							value: creditIds,
							operator: "in",
						},
					])
				).map((remainder) => [remainder.customer_meter_credit_id, remainder]),
			);
			const grantIds = [...credits.values()].flatMap((credit) =>
				credit.benefit_grant_id === null ? [] : [credit.benefit_grant_id],
			);
			const granted = new Set(
				grantIds.length === 0
					? []
					: (
							await findMany("benefit_grants", [
								{ field: "id", value: grantIds, operator: "in" },
								{ field: "status", value: BenefitGrantStatus.GRANTED },
							])
						).map((grant) => grant.id),
			);
			let at: Date | undefined;
			for (const allocation of allocations) {
				const creditId = allocation.customer_meter_credit_id;
				const credit = credits.get(creditId);
				let remainder = remainders.get(creditId);
				if (!credit || !remainder) {
					throw new Error(`Meter credit ${creditId} not found`);
				}
				const voidKey = `meter-credit-void:${invoiceId}:${creditId}`;
				if (!(await findMeterCreditAdjustment(voidKey))) {
					await writeMeterCreditAdjustment(
						lock,
						remainder,
						"invoice_voided",
						allocation.amount,
						voidKey,
					);
					remainder = await writeMeterCreditRemainder(remainder, {
						remaining: remainder.remaining + allocation.amount,
					});
				}
				const revokeKey = `meter-credit-revoke:${creditId}:void:${invoiceId}`;
				if (
					credit.benefit_grant_id !== null &&
					!granted.has(credit.benefit_grant_id) &&
					!(await findMeterCreditAdjustment(revokeKey))
				) {
					await writeMeterCreditAdjustment(
						lock,
						remainder,
						"benefit_grant_revoked",
						-allocation.amount,
						revokeKey,
					);
					remainder = await writeMeterCreditRemainder(remainder, {
						remaining: remainder.remaining - allocation.amount,
						revoked: remainder.revoked + allocation.amount,
					});
				}
				at ??= await customerNow(remainder.test_clock_id);
				await expireMeterCreditUnlessHeld(lock, remainder, at);
			}
		}
	};

	const consumeMeterCreditsForInvoice = async (
		customerId: string,
		meterId: string,
		invoiceId: string,
		requested: number,
		periodEnd: Date,
		keySuffix = "",
	): Promise<number> => {
		if (requested <= 0) return 0;
		const idempotencyKey = `meter-credit:${invoiceId}:${meterId}${keySuffix}`;
		const existing = await findOne("customer_meter_credit_consumptions", [
			{ field: "idempotency_key", value: idempotencyKey },
		]);
		if (existing) return existing.amount;

		const locked = await lockMeterCreditBalance(customerId, meterId);
		if (!locked) return 0;
		const eligible = (
			await findLiveMeterCreditRemainders(customerId, [meterId])
		)
			.filter((remainder) => meterCreditLiveAfter(remainder, periodEnd))
			.sort(byMeterCreditSpendingOrder);
		const draws: {
			remainder: DbCustomerMeterCreditRemainder;
			amount: number;
		}[] = [];
		let left = requested;
		for (const remainder of eligible) {
			if (left === 0) break;
			const amount = Math.min(remainder.remaining, left);
			draws.push({ remainder, amount });
			left -= amount;
		}
		const consumed = requested - left;
		if (consumed === 0) return 0;

		return runWithTransaction(
			adapter,
			async () => {
				await shiftMeterCreditBalance(locked, -consumed);
				const consumption = await create("customer_meter_credit_consumptions", {
					customer_id: customerId,
					meter_id: meterId,
					invoice_id: invoiceId,
					amount: consumed,
					balance_sequence: Number(locked.sequence),
					idempotency_key: idempotencyKey,
				});
				for (const { remainder, amount } of draws) {
					await create("customer_meter_credit_allocations", {
						consumption_id: consumption.id,
						customer_meter_credit_id: remainder.customer_meter_credit_id,
						customer_id: remainder.customer_id,
						meter_id: remainder.meter_id,
						amount,
					});
					await writeMeterCreditRemainder(remainder, {
						remaining: remainder.remaining - amount,
					});
				}
				return consumed;
			},
			{ requireTransaction: true },
		);
	};

	const validatePriceUsage = async (
		type: string,
		meterId: string | null | undefined,
		aggregation: string | null | undefined,
		param = "usage_aggregation",
	): Promise<void> => {
		if (type !== "METERED") {
			if (aggregation === "UNIQUE_COUNT") {
				throw new ApiError(
					`${param} UNIQUE_COUNT needs a meter, and a ${type} price is billed from usage records`,
					"USAGE_AGGREGATION_NEEDS_METER",
					400,
					{ param },
				);
			}
			return;
		}
		if (!meterId) throw new Error("METERED prices require meter_id");
		const meter = await findOne("meters", [{ field: "id", value: meterId }]);

		if (!meter) throw new Error(`Meter ${meterId} not found`);
		if (!meter.active) throw new Error(`Meter ${meterId} is inactive`);
		if (aggregation && meter.aggregation !== aggregation) {
			throw new Error(
				`Price usage_aggregation ${aggregation} does not match meter aggregation ${meter.aggregation}`,
			);
		}
	};
	const INVOICE_LINE_BATCH = 100;

	const findCheckoutLineItems = async (sessionIds: string[]) => {
		const items: DbCheckoutSessionLineItem[] = [];
		for (let offset = 0; ; offset += INVOICE_LINE_BATCH) {
			const batch = await findMany(
				"checkout_session_line_items",
				[{ field: "session_id", operator: "in", value: sessionIds }],
				{
					limit: INVOICE_LINE_BATCH,
					offset,
					sortBy: { field: "id", direction: "asc" },
				},
			);
			items.push(...batch);
			if (batch.length < INVOICE_LINE_BATCH) return items;
		}
	};

	const lockSubscription = async (
		subscriptionId: string,
	): Promise<SubscriptionStatus | null> => {
		const subscription = await update(
			"subscriptions",
			[{ field: "id", value: subscriptionId }],
			{ updated_at: realClock.now() },
		);
		return (subscription?.status as SubscriptionStatus | undefined) ?? null;
	};

	const lockModifiableSubscription = async (subscriptionId: string) => {
		const status = await lockSubscription(subscriptionId);
		if (!status) throw new Error(`Subscription ${subscriptionId} not found`);
		if (
			status !== SubscriptionStatus.ACTIVE &&
			status !== SubscriptionStatus.TRIALING
		) {
			throw new ApiError(
				`Subscription '${addPrefix("subscriptions", subscriptionId)}' is '${status}' and cannot be modified`,
				"SUBSCRIPTION_NOT_ACTIVE",
				409,
				{ status },
			);
		}
	};

	const findLiveSubscriptionWithItems = async (
		itemFilter: Where[],
	): Promise<DbSubscription | null> => {
		for (let offset = 0; ; offset += SUBSCRIPTION_ITEM_PAGE) {
			const items = await findMany("subscription_items", itemFilter, {
				limit: SUBSCRIPTION_ITEM_PAGE,
				offset,
				sortBy: { field: "id", direction: "asc" },
			});
			if (items.length === 0) return null;
			const [live] = await findMany(
				"subscriptions",
				[
					{
						field: "id",
						value: [...new Set(items.map((item) => item.subscription_id))],
						operator: "in",
					},
					{
						field: "status",
						value: ENDED_SUBSCRIPTION_STATUSES,
						operator: "not_in",
					},
				],
				{ limit: 1 },
			);
			if (live) return live;
			if (items.length < SUBSCRIPTION_ITEM_PAGE) return null;
		}
	};

	const findSubscriptionBillingEndedItems = async (
		itemFilter: Where[],
	): Promise<DbSubscription | null> => {
		for (let offset = 0; ; offset += SUBSCRIPTION_ITEM_PAGE) {
			const items = await findMany(
				"subscription_items",
				[...itemFilter, { field: "ended_at", value: null, operator: "ne" }],
				{
					limit: SUBSCRIPTION_ITEM_PAGE,
					offset,
					sortBy: { field: "id", direction: "asc" },
				},
			);
			if (items.length === 0) return null;
			const subscriptions = new Map(
				(
					await findMany("subscriptions", [
						{
							field: "id",
							value: [...new Set(items.map((item) => item.subscription_id))],
							operator: "in",
						},
						{
							field: "status",
							value: ENDED_SUBSCRIPTION_STATUSES,
							operator: "not_in",
						},
					])
				).map((subscription) => [subscription.id, subscription]),
			);
			const itemPrices = await pricesById(items.map((item) => item.price_id));
			for (const item of items) {
				const subscription = subscriptions.get(item.subscription_id);
				if (
					!subscription ||
					!item.ended_at ||
					(subscription.current_period_start &&
						item.ended_at <= subscription.current_period_start)
				) {
					continue;
				}
				const billsNothing =
					!item.meter_id &&
					!item.copied_from_item_id &&
					itemPrices.get(item.price_id)?.type !== "METERED" &&
					!(await findOne("usage_records", [
						{ field: "subscription_item_id", value: item.id },
					]));
				if (!billsNothing) return subscription;
			}
			if (items.length < SUBSCRIPTION_ITEM_PAGE) return null;
		}
	};

	const meterWindowsOfOtherSubscriptions = async (
		subscription: DbSubscription,
		meterIds: string[],
		period: { start: Date; end: Date },
	): Promise<MeterLineWindow[]> => {
		const windows: MeterLineWindow[] = [];
		if (options.allowSharedMeterSubscriptions || meterIds.length === 0) {
			return windows;
		}
		const addWindow = (
			meterId: string | null | undefined,
			subscriptionId: string | null,
			start: Date | null,
			end: Date | null,
		) => {
			if (!meterId || !meterIds.includes(meterId) || !subscriptionId) return;
			if (!start || !end || end <= start) return;
			if (end <= period.start || start >= period.end) return;
			windows.push({ meterId, subscriptionId, start, end });
		};
		for (let offset = 0; ; offset += SUBSCRIPTION_ITEM_PAGE) {
			const subscriptions = await findMany(
				"subscriptions",
				[
					{ field: "customer_id", value: subscription.customer_id },
					{
						field: "status",
						value: [SubscriptionStatus.INCOMPLETE_EXPIRED],
						operator: "not_in",
					},
				],
				{
					limit: SUBSCRIPTION_ITEM_PAGE,
					offset,
					sortBy: { field: "id", direction: "asc" },
				},
			);
			const others = subscriptions.filter(
				(other) => other.id !== subscription.id,
			);
			if (others.length > 0) {
				const invoices = await findMany("invoices", [
					{
						field: "subscription_id",
						value: others.map((other) => other.id),
						operator: "in",
					},
					{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
					{ field: "period_end", value: period.start, operator: "gt" },
				]);
				if (invoices.length > 0) {
					const invoiceSubscriptions = new Map(
						invoices.map((invoice) => [invoice.id, invoice.subscription_id]),
					);
					const lines = await findAllInvoiceLines(findMany, [
						{
							field: "invoice_id",
							value: [...invoiceSubscriptions.keys()],
							operator: "in",
						},
						{ field: "meter_id", value: meterIds, operator: "in" },
						{ field: "period_end", value: period.start, operator: "gt" },
						{ field: "period_start", value: period.end, operator: "lt" },
					]);
					for (const line of lines) {
						addWindow(
							line.meter_id,
							invoiceSubscriptions.get(line.invoice_id) ?? null,
							line.period_start,
							line.period_end,
						);
					}
				}
				const billing = others.filter(
					(other) =>
						other.status !== SubscriptionStatus.CANCELED &&
						other.status !== SubscriptionStatus.TRIALING,
				);
				if (billing.length > 0) {
					const billingIds = billing.map((other) => other.id);
					const live = await findMany("subscription_items", [
						{ field: "subscription_id", value: billingIds, operator: "in" },
						{ field: "meter_id", value: meterIds, operator: "in" },
						{ field: "ended_at", value: null },
					]);
					const ended = await findMany("subscription_items", [
						{ field: "subscription_id", value: billingIds, operator: "in" },
						{ field: "meter_id", value: meterIds, operator: "in" },
						{ field: "ended_at", value: period.start, operator: "gt" },
					]);
					const liveKeys = new Set(
						live.map((item) => `${item.subscription_id}:${item.meter_id}`),
					);
					const latestEnded = new Map<string, Date>();
					for (const item of ended) {
						const key = `${item.subscription_id}:${item.meter_id}`;
						const latest = latestEnded.get(key);
						if (item.ended_at && (!latest || item.ended_at > latest)) {
							latestEnded.set(key, item.ended_at);
						}
					}
					for (const other of billing) {
						for (const meterId of meterIds) {
							const key = `${other.id}:${meterId}`;
							const endedAt = latestEnded.get(key);
							if (liveKeys.has(key)) {
								addWindow(
									meterId,
									other.id,
									other.current_period_start,
									other.current_period_end,
								);
							} else if (endedAt && endedAt > other.current_period_start) {
								addWindow(
									meterId,
									other.id,
									other.current_period_start,
									endedAt,
								);
							}
						}
					}
				}
			}
			if (subscriptions.length < SUBSCRIPTION_ITEM_PAGE) return windows;
		}
	};

	const endOrRemoveSubscriptionItem = async (
		item: DbSubscriptionItem,
		endedAt: Date,
	): Promise<void> => {
		const price = item.meter_id
			? null
			: await findOne("prices", [{ field: "id", value: item.price_id }]);
		const billsUsage =
			!!item.meter_id ||
			price?.type === "METERED" ||
			!!(await findOne("usage_records", [
				{ field: "subscription_item_id", value: item.id },
			])) ||
			!!(await findOne("subscription_items", [
				{ field: "copied_from_item_id", value: item.id },
			]));
		if (!billsUsage) {
			await remove("subscription_items", [{ field: "id", value: item.id }]);
			return;
		}
		await update("subscription_items", [{ field: "id", value: item.id }], {
			ended_at: endedAt,
		});
		await removeMany("subscription_seats", [
			{ field: "subscription_item_id", value: item.id },
		]);
	};

	const refuseInactiveMeters = async (meterIds: string[]): Promise<void> => {
		if (meterIds.length === 0) return;
		const meters = await findMany(
			"meters",
			[{ field: "id", value: meterIds, operator: "in" }],
			{
				limit: meterIds.length,
				lock: "share",
				sortBy: { field: "id", direction: "asc" },
			},
		);
		const inactive = meters.find((meter) => !meter.active);
		if (inactive) {
			const meter = addPrefix("meters", inactive.id);
			throw new ApiError(
				`Meter ${meter} is inactive, so a subscription cannot bill it`,
				"METER_INACTIVE",
				409,
				{ meter_id: meter },
			);
		}
	};

	const refuseIncompleteTierSets = async (
		prices: readonly DbPrice[],
	): Promise<void> => {
		const tieredPriceIds = [
			...new Set(
				prices.flatMap((price) =>
					price.model === "TIERED" || price.model === "VOLUME"
						? [price.id]
						: [],
				),
			),
		].sort();
		if (tieredPriceIds.length === 0) return;
		await findMany(
			"prices",
			[{ field: "id", value: tieredPriceIds, operator: "in" }],
			{
				limit: tieredPriceIds.length,
				lock: "share",
				sortBy: { field: "id", direction: "asc" },
			},
		);
		const finalTiers = await findMany(
			"price_tiers",
			[
				{ field: "price_id", value: tieredPriceIds, operator: "in" },
				{ field: "up_to", value: null },
			],
			{ limit: tieredPriceIds.length },
		);
		const complete = new Set(finalTiers.map((tier) => tier.price_id));
		const incomplete = tieredPriceIds.find((id) => !complete.has(id));
		if (incomplete) {
			const price = addPrefix("prices", incomplete);
			throw new ApiError(
				`Price ${price} has no complete tier set, so a subscription cannot bill it`,
				"PRICE_TIERS_INCOMPLETE",
				409,
				{ price_id: price },
			);
		}
	};

	const refuseSharedMeterSubscription = async (
		customerId: string,
		subscriptionId: string | null,
		meterIds: string[],
		placedMeterIds: string[],
	): Promise<void> => {
		await refuseInactiveMeters(placedMeterIds);
		if (options.allowSharedMeterSubscriptions || meterIds.length === 0) return;
		await findMany("customers", [{ field: "id", value: customerId }], {
			limit: 1,
			lock: "update",
		});
		for (let offset = 0; ; offset += SUBSCRIPTION_ITEM_PAGE) {
			const subscriptions = await findMany(
				"subscriptions",
				[
					{ field: "customer_id", value: customerId },
					{
						field: "status",
						value: ENDED_SUBSCRIPTION_STATUSES,
						operator: "not_in",
					},
				],
				{
					limit: SUBSCRIPTION_ITEM_PAGE,
					offset,
					sortBy: { field: "id", direction: "asc" },
				},
			);
			const others = subscriptions.filter(
				(subscription) => subscription.id !== subscriptionId,
			);
			if (others.length > 0) {
				const [item] = await findMany(
					"subscription_items",
					[
						{
							field: "subscription_id",
							value: others.map((subscription) => subscription.id),
							operator: "in",
						},
						{ field: "meter_id", value: meterIds, operator: "in" },
						{ field: "ended_at", value: null },
					],
					{ limit: 1 },
				);
				if (item) {
					const subscription = addPrefix("subscriptions", item.subscription_id);
					const meter = addPrefix("meters", item.meter_id!);
					throw new ApiError(
						`Customer ${addPrefix("customers", customerId)} already has subscription ${subscription} billing meter ${meter}, and each subscription on a meter bills all of the customer's usage`,
						"METER_ALREADY_SUBSCRIBED",
						409,
						{ subscription_id: subscription, meter_id: meter },
					);
				}
			}
			if (subscriptions.length < SUBSCRIPTION_ITEM_PAGE) break;
		}
		if (subscriptionId !== null && placedMeterIds.length > 0) {
			const placing = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (placing && placing.current_period_end <= now()) {
				const subscription = addPrefix("subscriptions", placing.id);
				throw new ApiError(
					`Subscription ${subscription} reached the end of its current period and has not renewed yet, so a metered price cannot be placed on it until it renews`,
					"SUBSCRIPTION_PERIOD_PENDING_RENEWAL",
					409,
					{ subscription_id: subscription },
				);
			}
		}
	};

	const refuseSharedMeterItem = async (
		subscriptionId: string,
		meterId: string | null,
		placed: boolean,
	): Promise<void> => {
		if (!meterId) return;
		const subscription = await findOne("subscriptions", [
			{ field: "id", value: subscriptionId },
		]);
		if (
			!subscription ||
			ENDED_SUBSCRIPTION_STATUSES.some(
				(status) => status === subscription.status,
			)
		) {
			return;
		}
		await refuseSharedMeterSubscription(
			subscription.customer_id,
			subscription.id,
			[meterId],
			placed ? [meterId] : [],
		);
	};

	const duplicatePriceError = (priceId: string) =>
		new ApiError(
			`Price ${addPrefix("prices", priceId)} is already on a live item of this subscription; raise that item's quantity instead`,
			"SUBSCRIPTION_ITEM_DUPLICATE_PRICE",
			409,
			{ price_id: addPrefix("prices", priceId) },
		);

	const refuseRepeatedPrices = (priceIds: string[]): void => {
		const seen = new Set<string>();
		for (const priceId of priceIds) {
			if (seen.has(priceId)) throw duplicatePriceError(priceId);
			seen.add(priceId);
		}
	};

	const refuseLiveItemOnPrice = async (
		subscriptionId: string,
		priceId: string,
		exceptItemId: string | null,
	): Promise<void> => {
		const holder = await findOne("subscription_items", [
			{ field: "subscription_id", value: subscriptionId },
			{ field: "price_id", value: priceId },
			{ field: "ended_at", value: null },
			...(exceptItemId
				? [{ field: "id", value: exceptItemId, operator: "ne" as const }]
				: []),
		]);
		if (holder) throw duplicatePriceError(priceId);
	};

	const lockCustomer = async (customerId: string): Promise<void> => {
		await update("customers", [{ field: "id", value: customerId }], {
			updated_at: realClock.now(),
		});
	};

	const lockInvoice = async (invoiceId: string): Promise<void> => {
		await update("invoices", [{ field: "id", value: invoiceId }], {
			updated_at: realClock.now(),
		});
	};

	const lockDraftInvoice = async (invoiceId: string): Promise<DbInvoice> => {
		await lockInvoice(invoiceId);
		const invoice = await findOne("invoices", [
			{ field: "id", value: invoiceId },
		]);
		if (!invoice) {
			throw new ApiError(
				`No invoice found with id: '${addPrefix("invoices", invoiceId)}'`,
				"INVOICE_NOT_FOUND",
				404,
			);
		}
		if (invoice.status !== InvoiceStatus.DRAFT) {
			throw new ApiError(
				`Invoice '${addPrefix("invoices", invoiceId)}' is '${invoice.status}' and can only be changed in DRAFT status`,
				"INVOICE_NOT_DRAFT",
				409,
				{ status: invoice.status },
			);
		}
		return invoice;
	};

	const lockInvoiceLine = async (
		itemId: string,
	): Promise<{ invoice: DbInvoice; line: DbInvoiceLineItem }> => {
		if (!isStorableLineItemId(itemId)) {
			throw new Error(`Invoice line item ${itemId} not found`);
		}
		const where: Where[] = [{ field: "id", value: itemId }];
		const unlocked = await findOne("invoice_line_items", where);
		if (!unlocked) throw new Error(`Invoice line item ${itemId} not found`);
		const invoice = await lockDraftInvoice(unlocked.invoice_id);
		const line = await findOne("invoice_line_items", where);
		if (!line) throw new Error(`Invoice line item ${itemId} not found`);
		return { invoice, line };
	};

	const writeInvoiceFields = async (
		invoiceId: string,
		data: {
			description?: string;
			collection_method?: string;
			days_until_due?: number;
			auto_advance?: boolean;
			metadata?: Metadata;
			payment_method_id?: string;
			payment_intent_id?: string;
		},
		guards: Where[],
	): Promise<DbInvoice | null> => {
		const { days_until_due, ...rest } = data;
		let dueDate: Date | null | undefined =
			data.collection_method === CollectionMethod.CHARGE_AUTOMATICALLY
				? null
				: undefined;
		if (days_until_due !== undefined) {
			const existing = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!existing) return null;
			const collectionMethod =
				data.collection_method ?? existing.collection_method;
			if (collectionMethod === CollectionMethod.SEND_INVOICE) {
				dueDate = addDaysToDate(
					invoiceIssuedAt(existing) ?? now(),
					days_until_due,
				);
			}
		}
		return update("invoices", [{ field: "id", value: invoiceId }, ...guards], {
			...rest,
			...(data.metadata !== undefined ? { metadata: data.metadata } : {}),
			collection_method: data.collection_method as CollectionMethod | undefined,
			due_date: dueDate,
		});
	};

	const invoiceLineTax = (customerId: string): InvoiceLineTax | undefined =>
		options.calculateLineTax
			? {
					calculator: options.calculateLineTax,
					customerId: addPrefix("customers", customerId),
				}
			: undefined;

	const lineTaxAmount = async (
		priceId: string | null | undefined,
		taxableAmount: number,
		customerId: string,
	): Promise<{ tax: number; net?: number }> => {
		if (!priceId) return { tax: 0 };
		const price = await findOne("prices", [{ field: "id", value: priceId }]);
		if (!price) {
			throw new ApiError(
				`Price '${addPrefix("prices", priceId)}' not found`,
				"PRICE_NOT_FOUND",
				404,
			);
		}
		const product = await findOne("products", [
			{ field: "id", value: price.product_id },
		]);
		const rate = productTaxPercent(product);
		const lineTax = invoiceLineTax(customerId);
		if (product && lineTax) {
			const taxable = Math.max(taxableAmount, 0);
			const taxed = pluginInvoiceLineTax(
				taxable,
				rate,
				invoiceLineTaxSubject(price),
				lineTax,
			);
			return taxableAmount < 0
				? { tax: taxed.taxAmount }
				: { tax: taxed.taxAmount, net: taxed.amount };
		}
		if (rate <= 0) return { tax: 0 };
		const tax = Number(
			(BigInt(Math.max(taxableAmount, 0)) * BigInt(percentToBasisPoints(rate)) +
				BigInt(BASIS_POINTS_DENOMINATOR) / 2n) /
				BigInt(BASIS_POINTS_DENOMINATOR),
		);
		if (!Number.isSafeInteger(tax)) {
			throw bodyValidationError(LINE_TAX_LIMIT_MESSAGE);
		}
		return { tax };
	};

	const lineItemDiscount = async (
		discountId: string,
		amount: number,
	): Promise<{ id: string; amount: number }> => {
		const discount = await findOne("discounts", [
			{ field: "id", value: stripPrefix(discountId) },
			{ field: "deleted", value: false },
		]);
		if (!discount) {
			throw new ApiError(
				`Discount '${addPrefix("discounts", stripPrefix(discountId))}' not found`,
				"DISCOUNT_NOT_FOUND",
				404,
			);
		}
		if (discountAvailability(discount, now()) !== "available") {
			throw new ApiError(
				`Discount '${addPrefix("discounts", discount.id)}' is not active`,
				"DISCOUNT_NOT_ACTIVE",
				400,
			);
		}
		return {
			id: discount.id,
			amount: calculateDiscountAmount(discount, amount),
		};
	};

	const retaxPricedLines = async (invoiceId: string): Promise<void> => {
		if (options.calculateLineTax) return;
		const lines: DbInvoiceLineItem[] = [];
		for (let offset = 0; ; offset += INVOICE_LINE_BATCH) {
			const page = await findMany(
				"invoice_line_items",
				[
					{ field: "invoice_id", value: invoiceId },
					{ field: "price_id", value: null, operator: "ne" },
				],
				{
					limit: INVOICE_LINE_BATCH,
					offset,
					sortBy: { field: "id", direction: "asc" },
				},
			);
			lines.push(...page);
			if (page.length < INVOICE_LINE_BATCH) break;
		}
		if (lines.length === 0) return;

		const priceIds = [...new Set(lines.map((line) => line.price_id!))];
		const prices = await findMany("prices", [
			{ field: "id", value: priceIds, operator: "in" },
		]);
		const productIds = [...new Set(prices.map((price) => price.product_id))];
		const products = productIds.length
			? await findMany("products", [
					{ field: "id", value: productIds, operator: "in" },
				])
			: [];
		const rateByProduct = new Map(
			products.map((product) => [product.id, productTaxPercent(product)]),
		);
		const rateByPrice = new Map(
			prices.map((price) => [
				price.id,
				rateByProduct.get(price.product_id) ?? 0,
			]),
		);

		const pricing = priceInvoiceLines(
			lines.map((line) => {
				const rate = rateByPrice.get(line.price_id!);
				return {
					amount: Math.max(line.amount - line.discount_amount, 0),
					taxRate: rate ?? 0,
					discountable: false,
					...(rate === undefined && { fixedTax: line.tax_amount }),
				};
			}),
			0,
		);
		for (const [index, line] of lines.entries()) {
			const taxAmount = pricing.lines[index]?.tax_amount ?? line.tax_amount;
			if (taxAmount === line.tax_amount) continue;
			await update("invoice_line_items", [{ field: "id", value: line.id }], {
				tax_amount: taxAmount,
			});
		}
	};

	const recalculateInvoiceTotals = async (
		invoice: DbInvoice,
	): Promise<void> => {
		let subtotal = 0n;
		let tax = 0n;
		let discount = 0n;
		for (let offset = 0; ; offset += INVOICE_LINE_BATCH) {
			const lines = await findMany(
				"invoice_line_items",
				[{ field: "invoice_id", value: invoice.id }],
				{
					limit: INVOICE_LINE_BATCH,
					offset,
					sortBy: { field: "id", direction: "asc" },
				},
			);
			for (const line of lines) {
				subtotal += BigInt(line.amount);
				tax += BigInt(line.tax_amount);
				discount += BigInt(line.discount_amount);
			}
			if (lines.length < INVOICE_LINE_BATCH) break;
		}
		const total = subtotal + tax - discount;
		const amountDue =
			total - BigInt(invoice.amount_paid) - BigInt(invoice.amount_credited);
		if (subtotal < 0n || total < 0n || amountDue < 0n) {
			throw new ApiError(
				"This change would make the invoice total negative.",
				"INVOICE_TOTAL_NEGATIVE",
				400,
			);
		}
		await update(
			"invoices",
			[{ field: "id", value: invoice.id }],
			checkedInvoiceTotals({
				subtotal: Number(subtotal),
				tax: Number(tax),
				discount: Number(discount),
				total: Number(total),
				amount_due: Number(amountDue),
			}),
		);
	};

	const roundInvoiceDownToWholeShilling = async (
		invoiceId: string,
	): Promise<DbInvoice | null> => {
		const invoice = await findOne("invoices", [
			{ field: "id", value: invoiceId },
		]);
		if (!invoice) return null;
		const part = invoice.amount_due % KES_MINOR_UNITS_PER_SHILLING;
		if (invoice.amount_due <= 0 || part === 0) {
			return invoice;
		}
		const netPart = Math.min(part, invoice.subtotal);
		const taxPart = part - netPart;
		await create("invoice_line_items", {
			invoice_id: invoice.id,
			subscription_item_id: null,
			price_id: null,
			discount_id: null,
			description: INVOICE_ROUNDING_DESCRIPTION,
			quantity: 1,
			unit_amount: -netPart,
			amount: -netPart,
			discount_amount: 0,
			tax_amount: -taxPart,
			period_start: invoice.period_start,
			period_end: invoice.period_end,
			metadata: {},
		});
		await recalculateInvoiceTotals(invoice);
		return findOne("invoices", [{ field: "id", value: invoiceId }]);
	};

	const creditDraftInvoice = async (
		invoiceId: string,
		credit: { net: number; tax: number },
		line: {
			description: string;
			period_start: Date;
			period_end: Date;
			metadata: Metadata;
		},
	): Promise<{
		invoice: DbInvoice;
		applied: number;
		appliedNet: number;
		appliedTax: number;
	} | null> => {
		if (credit.net + credit.tax <= 0) return null;
		await update("invoices", [{ field: "id", value: invoiceId }], {
			updated_at: realClock.now(),
		});
		const invoice = await findOne("invoices", [
			{ field: "id", value: invoiceId },
		]);
		if (
			!invoice ||
			invoice.status !== InvoiceStatus.DRAFT ||
			!invoice.auto_advance ||
			invoice.amount_due <= 0
		) {
			return null;
		}

		const netShare = Math.min(credit.net, invoice.subtotal);
		const taxShare = Math.min(credit.tax, invoice.tax);
		const placeable = netShare + taxShare;
		const applied = Math.min(placeable, invoice.amount_due);
		if (applied <= 0) return null;
		const appliedTax =
			applied === placeable
				? taxShare
				: roundHalfAwayFromZero((taxShare * applied) / placeable);
		const appliedNet = applied - appliedTax;
		await create("invoice_line_items", {
			invoice_id: invoice.id,
			subscription_item_id: null,
			price_id: null,
			discount_id: null,
			description: line.description,
			quantity: 1,
			unit_amount: -appliedNet,
			amount: -appliedNet,
			discount_amount: 0,
			tax_amount: -appliedTax,
			period_start: line.period_start,
			period_end: line.period_end,
			metadata: line.metadata,
		});
		await recalculateInvoiceTotals(invoice);
		return { invoice, applied, appliedNet, appliedTax };
	};

	const creditPendingInvoice = async (
		subscriptionId: string,
		credit: { net: number; tax: number },
		line: Parameters<typeof creditDraftInvoice>[2],
	) => {
		if (credit.net + credit.tax <= 0) return null;
		const [latest] = await findMany(
			"invoices",
			[
				{ field: "subscription_id", value: subscriptionId },
				{ field: "status", value: InvoiceStatus.DRAFT },
				{ field: "auto_advance", value: true },
			],
			{ sortBy: { field: "created_at", direction: "desc" }, limit: 1 },
		);
		return latest ? creditDraftInvoice(latest.id, credit, line) : null;
	};

	const findCurrentPeriodInvoices = async (subscription: DbSubscription) => {
		const invoices = await findMany("invoices", [
			{ field: "subscription_id", value: subscription.id },
			{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
		]);
		const proratedFor = (invoice: DbInvoice) => invoice.proration_purpose;
		const base =
			invoices
				.filter(
					(invoice) =>
						!proratedFor(invoice) &&
						subscription.current_period_start !== null &&
						invoice.period_start?.getTime() ===
							subscription.current_period_start.getTime(),
				)
				.sort((a, b) => b.created_at.getTime() - a.created_at.getTime())[0] ??
			null;
		const prorations = invoices.filter(
			(invoice) =>
				proratedFor(invoice) &&
				subscription.current_period_end !== null &&
				invoice.period_end?.getTime() ===
					subscription.current_period_end.getTime(),
		);
		return { base, prorations };
	};

	const netPaidOnInvoice = async (invoice: DbInvoice) => {
		if (invoice.amount_paid <= 0) return 0;
		const fromBalance = Math.min(
			invoice.amount_paid,
			Number(invoice.balance_applied),
		);
		if (!invoice.payment_intent_id) return fromBalance;
		const intent = await findOne("payment_intents", [
			{ field: "id", value: invoice.payment_intent_id },
		]);
		if (intent?.status !== PaymentIntentStatus.SUCCEEDED) return fromBalance;
		const refunds = await findAll("refunds", [
			{ field: "payment_intent_id", value: intent.id },
			{
				field: "status",
				value: [
					RefundStatus.PENDING,
					RefundStatus.PROCESSING,
					RefundStatus.SUCCEEDED,
				],
				operator: "in",
			},
		]);
		return Math.min(
			invoice.amount_paid,
			fromBalance +
				intent.amount -
				refunds.reduce((sum, refund) => sum + refund.amount, 0),
		);
	};

	const refundUnusedPeriod = async (
		subscription: DbSubscription,
		paidInvoices: DbInvoice[],
		owed: number,
	): Promise<SubscriptionProrationRefund> => {
		const invoices = paidInvoices
			.filter(
				(invoice) =>
					invoice.status === InvoiceStatus.PAID && invoice.payment_intent_id,
			)
			.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
		const intentIds = [
			...new Set(invoices.map((invoice) => invoice.payment_intent_id!)),
		].sort();
		const intents = intentIds.length
			? await findMany(
					"payment_intents",
					[{ field: "id", value: intentIds, operator: "in" }],
					{ lock: "update", sortBy: { field: "id", direction: "asc" } },
				)
			: [];
		const intentById = new Map(intents.map((intent) => [intent.id, intent]));
		const sources = [];
		const used = new Map<string, number>();
		for (const invoice of invoices) {
			const intent = intentById.get(invoice.payment_intent_id!);
			if (
				!intent ||
				intent.status !== PaymentIntentStatus.SUCCEEDED ||
				isBalanceFundingIntent(intent)
			) {
				continue;
			}
			const prior = await findAll("refunds", [
				{ field: "payment_intent_id", value: intent.id },
				{ field: "status", value: REFUND_CONSUMING_STATUSES, operator: "in" },
			]);
			if (
				prior.some(
					(refund) =>
						refund.status === RefundStatus.PENDING ||
						refund.status === RefundStatus.PROCESSING,
				)
			) {
				continue;
			}
			const cash =
				invoice.amount_paid -
				Math.min(invoice.amount_paid, Number(invoice.balance_applied));
			const intentRemaining = computeRefundableAmount(
				intent.amount,
				prior.reduce((sum, refund) => sum + refund.amount, 0) +
					(used.get(intent.id) ?? 0),
			);
			const refundable = Math.min(cash, intentRemaining);
			if (refundable <= 0) continue;
			used.set(intent.id, (used.get(intent.id) ?? 0) + refundable);
			sources.push({
				paymentIntentId: intent.id,
				provider: intent.payment_provider,
				refundable,
				intentRemaining,
			});
		}

		const split = splitCancelCredit(owed, sources);
		if (split.refunded <= 0) throw prorationRefundNotAvailable();

		const totals = new Map<string, number>();
		for (const part of split.refunds) {
			totals.set(
				part.paymentIntentId,
				(totals.get(part.paymentIntentId) ?? 0) + part.amount,
			);
		}
		const refunds: DbRefund[] = [];
		for (const [paymentIntentId, amount] of totals) {
			const intent = intentById.get(paymentIntentId)!;
			refunds.push(
				await create("refunds", {
					payment_intent_id: intent.id,
					customer_id: intent.customer_id,
					amount,
					currency: intent.currency,
					reason: "OTHER",
					status: RefundStatus.PROCESSING,
					payment_provider: intent.payment_provider,
					description: `Unused time on canceled subscription ${addPrefix("subscriptions", subscription.id)}`,
					idempotency_key: `subscription_cancel:${subscription.id}:${intent.id}`,
					test_clock_id: intent.test_clock_id,
					metadata: {
						subscription_id: addPrefix("subscriptions", subscription.id),
					},
					...createTimestampPair(),
				}),
			);
		}

		return {
			amount: split.refunded,
			currency: refunds[0]!.currency,
			refunds: refunds.map((refund) => ({
				id: addPrefix("refunds", refund.id),
				payment_intent_id: addPrefix(
					"payment_intents",
					refund.payment_intent_id,
				),
				amount: refund.amount,
				status: refund.status,
			})),
		};
	};

	const creditClosingProrationToBalance = async (
		subscription: DbSubscription,
		pendingNet: number,
		pendingTax: number,
		writer: { apiVersion: string; requestId?: string | null } | undefined,
	): Promise<CustomerBalanceEffectsInput | null> => {
		if (pendingNet + pendingTax >= 0) return null;
		const effectiveWriter = writer ?? { apiVersion: DEFAULT_VERSION };
		const target = {
			customerId: subscription.customer_id,
			subscriptionId: subscription.id,
		};
		await lockOpenInvoicesForBalance(internalAdapter, adapter, target);
		const credited = await creditBalance(
			internalAdapter,
			adapter,
			{
				customerId: subscription.customer_id,
				type: "PRORATION_CREDIT",
				subscriptionId: subscription.id,
				amount: -(pendingNet + pendingTax),
				tax: -pendingTax,
				description: `Proration credit from subscription ${addPrefix("subscriptions", subscription.id)}`,
			},
			effectiveWriter,
		);
		if (!credited.created) return null;
		await adjustPendingProration(subscription.id, -pendingNet, -pendingTax);
		const applications = await applyBalanceToOpenInvoices(
			internalAdapter,
			adapter,
			target,
			effectiveWriter,
		);
		const events = credited.event
			? [credited.event, ...applications.events]
			: applications.events;
		return events.length > 0 ? { events } : null;
	};

	const createSubscriptionPeriodInvoice = async (
		subscriptionId: string,
		usagePeriod?: {
			start: Date;
			end: Date;
			creditCutoff?: Date;
			usageItems?: DbSubscriptionItem[];
		} | null,
		closing?: { endedAt: Date; usageEnd: Date },
		writer?: { apiVersion: string; requestId?: string | null },
		usageOnly?: { start: Date; end: Date },
		threshold?: { cutoff: Date; amountGte: number },
	) => {
		return runWithTransaction(
			adapter,
			async () => {
				const subscription = await findOne("subscriptions", [
					{ field: "id", value: subscriptionId },
				]);
				if (!subscription) {
					throw new Error(`Subscription ${subscriptionId} not found`);
				}
				const customer = await findOne("customers", [
					{ field: "id", value: subscription.customer_id },
				]);
				if (!customer) {
					throw new Error(`Customer ${subscription.customer_id} not found`);
				}
				const meterPeriod = closing
					? { start: subscription.current_period_start, end: closing.usageEnd }
					: (usageOnly ??
						(threshold
							? {
									start: subscription.current_period_start,
									end: threshold.cutoff,
								}
							: (usagePeriod ?? {
									start: subscription.current_period_start,
									end: subscription.current_period_end,
								})));
				const requestedCutoff = closing
					? closing.endedAt
					: usagePeriod?.creditCutoff;
				const creditCutoff =
					requestedCutoff &&
					requestedCutoff > meterPeriod.start &&
					requestedCutoff < meterPeriod.end
						? requestedCutoff
						: null;
				const items = (
					await findMany("subscription_items", [
						{ field: "subscription_id", value: subscriptionId },
					])
				).filter((item) =>
					usageOnly
						? !!item.ended_at &&
							item.ended_at > usageOnly.start &&
							item.ended_at <= usageOnly.end
						: !item.ended_at || item.ended_at > meterPeriod.start,
				);
				const usageItems =
					usagePeriod?.usageItems?.filter(
						(item) => !item.ended_at || item.ended_at > meterPeriod.start,
					) ?? items;
				const billedItems =
					usageItems === items
						? items.map((item) => ({ item, licensed: true, usage: true }))
						: [
								...items.map((item) => ({
									item,
									licensed: true,
									usage: false,
								})),
								...usageItems.map((item) => ({
									item,
									licensed: false,
									usage: true,
								})),
							];
				const billsUsage =
					closing !== undefined || usagePeriod !== null || !!usageOnly;
				const invoicePeriod = closing
					? { start: null, end: closing.endedAt }
					: usageOnly
						? { start: usageOnly.start, end: usageOnly.end }
						: threshold
							? { start: null, end: threshold.cutoff }
							: {
									start: subscription.current_period_start,
									end: subscription.current_period_end,
								};
				const adjustmentPeriodEnd =
					closing?.endedAt ?? subscription.current_period_end;
				const lineItemsData: Array<{
					price_id: string | null;
					description: string;
					quantity: number;
					unit_amount: number;
					amount: number;
					period_start: Date;
					period_end: Date;
					meter_id?: string;
					measured_usage?: number;
					late_usage?: number;
					covered?: MeteredCoverage;
					metadata?: Metadata;
					price?: DbPrice;
					tiers?: DbPriceTier[];
				}> = [];
				const reportedUsagePrices = new Set<string>();
				const liveMeterIds = new Set<string>();
				const endedMeterItems = new Map<string, DbSubscriptionItem>();
				for (const candidate of billsUsage ? usageItems : []) {
					const candidatePrice = await findOne("prices", [
						{ field: "id", value: candidate.price_id },
					]);
					if (candidatePrice?.type !== "METERED") continue;
					const candidateMeterId =
						candidate.meter_id ?? candidatePrice.meter_id;
					if (!candidateMeterId) continue;
					if (!candidate.ended_at) {
						liveMeterIds.add(candidateMeterId);
						continue;
					}
					const latest = endedMeterItems.get(candidateMeterId);
					if (!latest?.ended_at || candidate.ended_at > latest.ended_at) {
						endedMeterItems.set(candidateMeterId, candidate);
					}
				}
				const otherMeterWindows = await meterWindowsOfOtherSubscriptions(
					subscription,
					[...new Set([...liveMeterIds, ...endedMeterItems.keys()])],
					meterPeriod,
				);
				const covered = billsUsage
					? await billingThresholds.coverage(subscriptionId, meterPeriod.start)
					: () => ({ coveredUsage: 0, own: NO_METERED_COVERAGE });
				const livePriceIds = new Set(
					usageItems.flatMap((item) => (item.ended_at ? [] : [item.price_id])),
				);
				for (const { item, licensed, usage } of billedItems) {
					const price = await findOne("prices", [
						{ field: "id", value: item.price_id },
					]);
					if (!price) continue;

					if (price.type !== "METERED") {
						if (threshold) continue;
						const quantity = item.quantity ?? 1;
						if (licensed && !closing && !usageOnly && !item.ended_at) {
							const licensed = await licensedLineAmount(price, quantity);
							lineItemsData.push({
								price_id: price.id,
								description: `${price.id} × ${quantity}`,
								quantity: licensed.quantity,
								unit_amount: licensed.unitAmount,
								amount: licensed.amount,
								period_start: subscription.current_period_start,
								period_end: subscription.current_period_end,
							});
						}
						if (!billsUsage || !usage) continue;
						if (price.model !== "TIERED" && price.model !== "VOLUME") continue;
						if (reportedUsagePrices.has(price.id)) continue;
						reportedUsagePrices.add(price.id);
						const reported = await reportedPriceUsage(
							price,
							subscriptionId,
							usageItems,
							meterPeriod.start,
							meterPeriod.end,
						);
						if (reported.readings === 0) continue;
						const reportedUsage = reported.usage;
						const usageLine = await licensedLineAmount(price, reportedUsage);
						lineItemsData.push({
							price_id: price.id,
							description: `${price.id}: ${reportedUsage} reported units`,
							quantity: usageLine.quantity,
							unit_amount: usageLine.unitAmount,
							amount: usageLine.amount,
							period_start: meterPeriod.start,
							period_end: meterPeriod.end,
						});
						continue;
					}

					if (!billsUsage || !usage) continue;
					const meterId = item.meter_id ?? price.meter_id;
					if (!meterId)
						throw new Error(`Metered price ${price.id} has no meter`);
					if (
						item.ended_at &&
						(liveMeterIds.has(meterId) ||
							endedMeterItems.get(meterId)?.id !== item.id)
					) {
						continue;
					}
					const usageEnd =
						item.ended_at && item.ended_at < meterPeriod.end
							? item.ended_at
							: meterPeriod.end;
					const billedElsewhere = otherMeterWindows.filter(
						(billed) =>
							billed.meterId === meterId &&
							(billed.end < usageEnd ||
								(billed.end.getTime() === usageEnd.getTime() &&
									billed.subscriptionId < subscription.id)),
					);
					const meter = await findOne("meters", [
						{ field: "id", value: meterId },
					]);
					if (!meter) throw new Error(`Meter ${meterId} not found`);
					const measuredUsage = await measuredMeterUsage(
						meter,
						subscription.customer_id,
						meterPeriod.start,
						usageEnd,
						billedElsewhere,
					);
					const lateUsage =
						creditCutoff &&
						usageEnd > creditCutoff &&
						(meter.aggregation === "SUM" || meter.aggregation === "COUNT")
							? await measuredMeterUsage(
									meter,
									subscription.customer_id,
									creditCutoff,
									usageEnd,
									billedElsewhere,
								)
							: 0;
					const tiers =
						price.model === "TIERED" || price.model === "VOLUME"
							? await findMany("price_tiers", [
									{ field: "price_id", value: price.id },
								])
							: [];
					const priceWindow = covered(meterId, price.id, livePriceIds);
					const meterCoverage = priceWindow.own;
					const newUsage = Math.max(
						0,
						measuredUsage - priceWindow.coveredUsage,
					);
					const measuredLine = meteredRemainder(
						price,
						tiers,
						meterCoverage,
						newUsage,
						0,
					);
					lineItemsData.push({
						price_id: price.id,
						description: `${meter.name}: ${newUsage} measured units`,
						quantity: measuredLine.quantity,
						unit_amount: measuredLine.unitAmount,
						amount: measuredLine.amount,
						period_start: meterPeriod.start,
						period_end: usageEnd,
						meter_id: meterId,
						measured_usage: newUsage,
						late_usage: Math.min(lateUsage, newUsage),
						covered: meterCoverage,
						price,
						tiers,
					});
				}

				let pendingNet =
					usageOnly || threshold
						? 0
						: subscription.pending_proration_adjustment;
				let pendingTax =
					usageOnly || threshold ? 0 : subscription.pending_proration_tax;
				if (usageOnly && lineItemsData.length === 0) {
					return { invoice: null, balanceEffects: null };
				}
				if (closing && pendingNet + pendingTax < 0) {
					const credited = await creditPendingInvoice(
						subscriptionId,
						{ net: -pendingNet, tax: -pendingTax },
						{
							description: "Proration credit",
							period_start: subscription.current_period_start,
							period_end: closing.endedAt,
							metadata: {
								proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
							},
						},
					);
					if (credited) {
						await adjustPendingProration(
							subscriptionId,
							credited.appliedNet,
							credited.appliedTax,
						);
						pendingNet += credited.appliedNet;
						pendingTax += credited.appliedTax;
					}
				}
				if (
					closing &&
					lineItemsData.every((line) => line.amount === 0) &&
					((pendingNet === 0 && pendingTax === 0) ||
						pendingNet + pendingTax < 0)
				) {
					return {
						invoice: null,
						balanceEffects: await creditClosingProrationToBalance(
							subscription,
							pendingNet,
							pendingTax,
							writer,
						),
					};
				}

				if (threshold) {
					const creditsLeft = new Map<string, number>();
					let unbilled = 0;
					for (const line of lineItemsData) {
						if (
							!line.meter_id ||
							!line.price ||
							line.measured_usage === undefined
						) {
							continue;
						}
						if (!creditsLeft.has(line.meter_id)) {
							const remainders = await findLiveMeterCreditRemainders(
								subscription.customer_id,
								[line.meter_id],
							);
							creditsLeft.set(
								line.meter_id,
								remainders
									.filter((remainder) =>
										meterCreditLiveAfter(remainder, meterPeriod.end),
									)
									.reduce((sum, remainder) => sum + remainder.remaining, 0),
							);
						}
						const left = creditsLeft.get(line.meter_id) ?? 0;
						const credits = Math.min(line.measured_usage, left);
						creditsLeft.set(line.meter_id, left - credits);
						unbilled += meteredRemainder(
							line.price,
							line.tiers ?? [],
							line.covered ?? NO_METERED_COVERAGE,
							line.measured_usage,
							credits,
						).amount;
					}
					if (unbilled < threshold.amountGte) {
						return { invoice: null, balanceEffects: null };
					}
				} else if (!closing && !usageOnly) {
					const periodInvoice = await findOne("invoices", [
						{ field: "subscription_id", value: subscriptionId },
						{ field: "period_start", value: subscription.current_period_start },
						{ field: "status", value: InvoiceStatus.VOID, operator: "ne" },
						{ field: "proration_purpose", value: null },
					]);
					if (periodInvoice) {
						return { invoice: null, balanceEffects: null };
					}
				}

				const invoiceTimestamps = createTimestampPair();
				let invoice: DbInvoice = await create("invoices", {
					customer_id: subscription.customer_id,
					test_clock_id: customer.test_clock_id,
					subscription_id: subscriptionId,
					payment_method_id: subscription.payment_method_id,
					status: InvoiceStatus.DRAFT,
					subtotal: 0,
					tax: 0,
					discount: 0,
					total: 0,
					amount_paid: 0,
					amount_due: 0,
					period_start: invoicePeriod.start,
					period_end: invoicePeriod.end,
					due_date:
						subscription.collection_method === CollectionMethod.SEND_INVOICE &&
						subscription.days_until_due
							? addDaysToDate(now(), subscription.days_until_due)
							: null,
					collection_method:
						subscription.collection_method ?? "CHARGE_AUTOMATICALLY",
					auto_advance: true,
					customer_name:
						`${customer.first_name} ${customer.last_name ?? ""}`.trim(),
					customer_email: customer.email,
					customer_phone: customer.phone_number,
					metadata: {},
					billing_reason: threshold ? InvoiceBillingReason.THRESHOLD : null,
					...invoiceTimestamps,
				});

				const meteredLines = lineItemsData.flatMap((line) =>
					line.meter_id && line.measured_usage !== undefined && line.price
						? [
								{
									line,
									meterId: line.meter_id,
									usage: line.measured_usage,
									lateUsage: line.late_usage ?? 0,
									price: line.price,
								},
							]
						: [],
				);
				const requestedByMeter = new Map<
					string,
					{ early: number; late: number }
				>();
				for (const { meterId, usage, lateUsage } of meteredLines) {
					const requested = requestedByMeter.get(meterId) ?? {
						early: 0,
						late: 0,
					};
					requested.early += usage - lateUsage;
					requested.late += lateUsage;
					requestedByMeter.set(meterId, requested);
				}
				const unallocatedCredits = new Map<string, number>();
				for (const [meterId, requested] of [...requestedByMeter].sort(
					([a], [b]) => a.localeCompare(b),
				)) {
					const early = await consumeMeterCreditsForInvoice(
						subscription.customer_id,
						meterId,
						invoice.id,
						requested.early,
						creditCutoff ?? meterPeriod.end,
					);
					const late = await consumeMeterCreditsForInvoice(
						subscription.customer_id,
						meterId,
						invoice.id,
						requested.late,
						meterPeriod.end,
						":after-period-end",
					);
					unallocatedCredits.set(meterId, early + late);
				}
				for (const { line, meterId, usage, price } of meteredLines) {
					const credits = Math.min(usage, unallocatedCredits.get(meterId) ?? 0);
					unallocatedCredits.set(
						meterId,
						(unallocatedCredits.get(meterId) ?? 0) - credits,
					);
					const billableUsage = usage - credits;
					const billableLine = meteredRemainder(
						price,
						line.tiers ?? [],
						line.covered ?? NO_METERED_COVERAGE,
						usage,
						credits,
					);
					line.quantity = billableLine.quantity;
					line.unit_amount = billableLine.unitAmount;
					line.amount = billableLine.amount;
					line.description = `${line.description}; ${credits} credited; ${billableUsage} billable`;
					if (threshold) {
						line.metadata = {
							metered_usage: usage,
							credited_usage: credits,
							metered_amount: billableLine.amount,
						};
					}
				}

				const linePriceIds = [
					...new Set(
						lineItemsData.flatMap((line) =>
							line.price_id ? [line.price_id] : [],
						),
					),
				];
				const linePrices = linePriceIds.length
					? await findMany(
							"prices",
							[{ field: "id", value: linePriceIds, operator: "in" }],
							{ limit: linePriceIds.length },
						)
					: [];
				const lineTaxRates = await productTaxRates(linePrices);
				const taxRateByPrice = new Map(
					linePrices.map((price) => [
						price.id,
						lineTaxRates.get(price.product_id) ?? 0,
					]),
				);
				const linePriceById = new Map(
					linePrices.map((price) => [price.id, price]),
				);
				const pricingLines: InvoicePricingLine[] = lineItemsData.map((line) => {
					const price = line.price_id
						? linePriceById.get(line.price_id)
						: undefined;
					return {
						amount: line.amount,
						taxRate: line.price_id
							? (taxRateByPrice.get(line.price_id) ?? 0)
							: 0,
						discountable: true,
						...(price && { taxSubject: invoiceLineTaxSubject(price) }),
					};
				});
				const resolvedDiscount = await resolveInvoiceDiscounts(
					subscription,
					closing
						? subscription.current_period_end
						: subscription.current_period_start,
					pricingLines,
					lineItemsData.map((line) =>
						line.price_id ? linePriceById.get(line.price_id) : undefined,
					),
					(discount) =>
						billingThresholds.periodDiscountAmount(
							subscriptionId,
							meterPeriod.start,
							{
								id: discount.id,
								type: discount.type,
								value: discountValue(discount),
								maximum_discount_amount: discount.maximum_discount_amount,
							},
							Number.MAX_SAFE_INTEGER,
						),
				);
				const chargeLines = resolvedDiscount?.lines ?? pricingLines;
				const chargeLineTax = invoiceLineTax(subscription.customer_id);
				const chargeTotal = priceInvoiceLines(
					chargeLines,
					0,
					chargeLineTax,
				).total;

				const pendingGross = pendingNet + pendingTax;
				let appliedNet = 0;
				let appliedTax = 0;
				if (pendingNet !== 0 || pendingTax !== 0) {
					const appliedGross =
						pendingGross < 0
							? Math.max(pendingGross, -chargeTotal)
							: pendingGross;
					appliedTax =
						appliedGross === pendingGross
							? pendingTax
							: roundHalfAwayFromZero(
									(pendingTax * appliedGross) / pendingGross,
								);
					appliedNet = appliedGross - appliedTax;
					if (appliedNet !== 0 || appliedTax !== 0) {
						lineItemsData.push({
							price_id: null,
							description:
								appliedGross > 0 ? "Proration adjustment" : "Proration credit",
							quantity: 1,
							unit_amount: appliedNet,
							amount: appliedNet,
							period_start: subscription.current_period_start,
							period_end: adjustmentPeriodEnd,
						});
						chargeLines.push({
							amount: appliedNet,
							taxRate: 0,
							discountable: false,
							fixedTax: appliedTax,
						});
					}
				}

				const { lines: pricedLines, pricing } =
					priceInvoiceLinesWithoutNegativeTax(chargeLines, 0, chargeLineTax);
				const lineDiscountIds = resolvedDiscount?.lineDiscountIds ?? [];

				const updatedInvoice = await update(
					"invoices",
					[{ field: "id", value: invoice.id }],
					checkedInvoiceTotals({
						subtotal: pricing.subtotal,
						discount: pricing.discount,
						tax: pricing.tax,
						total: pricing.total,
						amount_due: pricing.total,
					}),
				);
				if (!updatedInvoice) throw new Error(`Invoice ${invoice.id} not found`);
				invoice = updatedInvoice;

				for (const [index, line] of lineItemsData.entries()) {
					await create("invoice_line_items", {
						invoice_id: invoice.id,
						price_id: line.price_id,
						meter_id:
							closing || usagePeriod || usageOnly || threshold
								? (line.meter_id ?? null)
								: null,
						discount_id: lineDiscountIds[index] ?? null,
						description: line.description,
						quantity: line.quantity,
						unit_amount: line.price_id
							? line.unit_amount
							: (pricing.lines[index]?.amount ?? line.unit_amount),
						amount: pricing.lines[index]?.amount ?? line.amount,
						discount_amount: pricing.lines[index]?.discount_amount ?? 0,
						tax_amount: pricing.lines[index]?.tax_amount ?? 0,
						period_start: line.period_start,
						period_end: line.period_end,
						metadata: line.metadata ?? {},
					});
				}

				for (const applied of resolvedDiscount?.applied ?? []) {
					if (!applied.firstApplication) continue;
					await create("discount_redemptions", {
						discount_id: applied.discount.id,
						customer_id: subscription.customer_id,
						subscription_id: subscriptionId,
						invoice_id: invoice.id,
						discount_amount: applied.amount,
					});
				}

				if (appliedNet !== 0 || appliedTax !== 0) {
					await adjustPendingProration(
						subscriptionId,
						-appliedNet,
						-appliedTax,
					);
					await linkPendingProrationRedemptions(subscriptionId, invoice.id);
				}
				const balanceEffects = closing
					? await creditClosingProrationToBalance(
							subscription,
							pendingNet - appliedNet,
							pendingTax - appliedTax,
							writer,
						)
					: null;
				return {
					invoice: await buildInvoiceResponseWithLines(invoice, findMany),
					balanceEffects,
				};
			},
			{ requireTransaction: true },
		);
	};

	const applyItemsProration = async (
		current: DbSubscription,
		previous: {
			items: readonly DbSubscriptionItem[];
			priceMap: Map<string, DbPrice>;
		},
		next: {
			items: readonly DbSubscriptionItem[];
			priceMap: Map<string, DbPrice>;
		},
		billing: {
			prorationBehavior: string;
			paymentMethodId: string | null;
			collectionMethod: DbSubscription["collection_method"];
			daysUntilDue: number | null;
		},
		upcoming: DbSubscription = current,
	): Promise<number | null> => {
		const subscriptionId = current.id;
		const proration = await prorateSubscriptionItems(
			current,
			previous,
			next,
			upcoming,
		);
		const prorationAmount = proration.pricing.total;
		if (
			prorationAmount === 0 ||
			billing.prorationBehavior === ProrationBehavior.CREATE_PRORATIONS
		) {
			await recordProrationRedemption(upcoming, proration.redemptions, null);
		}
		if (prorationAmount === 0) return null;

		if (billing.prorationBehavior === ProrationBehavior.CREATE_PRORATIONS) {
			return adjustPendingProration(
				subscriptionId,
				proration.pricing.subtotal,
				proration.pricing.tax,
			);
		}

		if (prorationAmount > 0) {
			const customer = await findOne("customers", [
				{ field: "id", value: current.customer_id },
			]);
			if (!customer) {
				throw new Error(`Customer ${current.customer_id} not found`);
			}

			const invoiced = priceInvoiceLinesWithoutNegativeTax(
				proration.lines,
				0,
				invoiceLineTax(current.customer_id),
			);
			const changedAt = now();
			const invoiceTimestamps = createTimestampPair();
			const invoice = await create("invoices", {
				customer_id: current.customer_id,
				test_clock_id: customer.test_clock_id,
				subscription_id: subscriptionId,
				payment_method_id: billing.paymentMethodId,
				status: InvoiceStatus.DRAFT,
				...checkedInvoiceTotals({
					subtotal: invoiced.pricing.subtotal,
					tax: invoiced.pricing.tax,
					discount: 0,
					total: prorationAmount,
					amount_due: prorationAmount,
				}),
				amount_paid: 0,
				period_start: changedAt,
				period_end: current.current_period_end,
				proration_purpose: SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
				due_date:
					billing.collectionMethod === CollectionMethod.SEND_INVOICE &&
					billing.daysUntilDue
						? addDaysToDate(changedAt, billing.daysUntilDue)
						: null,
				collection_method: billing.collectionMethod as CollectionMethod,
				auto_advance: true,
				attempt_count: 0,
				customer_name: `${customer.first_name}${customer.last_name ? ` ${customer.last_name}` : ""}`,
				customer_email: customer.email,
				customer_phone: customer.phone_number,
				description: "Proration adjustment",
				metadata: {
					proration_behavior: billing.prorationBehavior,
					[SUBSCRIPTION_PRORATION_PURPOSE_KEY]:
						SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
				},
				...invoiceTimestamps,
			});

			await createProrationLineItems(invoice.id, invoiced, {
				description: "Proration adjustment",
				period_start: changedAt,
				period_end: current.current_period_end,
				metadata: {
					proration_behavior: billing.prorationBehavior,
					[SUBSCRIPTION_PRORATION_PURPOSE_KEY]:
						SUBSCRIPTION_PRORATION_UPDATE_PURPOSE,
				},
			});

			if (
				billing.collectionMethod === CollectionMethod.CHARGE_AUTOMATICALLY &&
				billing.paymentMethodId
			) {
				const paymentMethod = await findOne("payment_methods", [
					{ field: "id", value: billing.paymentMethodId },
				]);

				if (paymentMethod) {
					const chargeable =
						(await roundInvoiceDownToWholeShilling(invoice.id))?.amount_due ??
						prorationAmount;
					refuseAmountAboveMpesaLimit(chargeable);
					if (chargeable > 0) {
						const paymentIntentTimestamps = createTimestampPair();
						const paymentIntent = await create("payment_intents", {
							customer_id: current.customer_id,
							test_clock_id: customer.test_clock_id,
							amount: chargeable,
							phone_number: paymentMethod.phone_number,
							payment_provider: paymentMethod.payment_provider,
							status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
							subscription_id: subscriptionId,
							invoice_id: invoice.id,
							description: `Proration adjustment for subscription ${subscriptionId}`,
							metadata: {},
							...paymentIntentTimestamps,
						});

						await update("invoices", [{ field: "id", value: invoice.id }], {
							payment_intent_id: paymentIntent.id,
						});
					}
				}
			}
			await recordProrationRedemption(
				upcoming,
				proration.redemptions,
				invoice.id,
			);
			return null;
		}

		const credit = {
			net: -proration.pricing.subtotal,
			tax: -proration.pricing.tax,
		};
		const credited = await creditPendingInvoice(subscriptionId, credit, {
			description: "Proration credit",
			period_start: current.current_period_start,
			period_end: current.current_period_end,
			metadata: { proration_behavior: billing.prorationBehavior },
		});
		await recordProrationRedemption(
			upcoming,
			proration.redemptions,
			credited?.invoice.id ?? null,
		);
		const remainingNet = credit.net - (credited?.appliedNet ?? 0);
		const remainingTax = credit.tax - (credited?.appliedTax ?? 0);
		if (remainingNet === 0 && remainingTax === 0) return null;

		return adjustPendingProration(subscriptionId, -remainingNet, -remainingTax);
	};

	const prorateItemChange = async (
		subscriptionId: string,
		previousItems: readonly DbSubscriptionItem[],
		nextItems: readonly DbSubscriptionItem[],
		prorationBehavior: string | undefined,
	) => {
		if (!prorationBehavior || prorationBehavior === ProrationBehavior.NONE) {
			return;
		}
		const current = await findOne("subscriptions", [
			{ field: "id", value: subscriptionId },
		]);
		if (current?.status !== SubscriptionStatus.ACTIVE) return;
		const priceIds = [
			...new Set([...previousItems, ...nextItems].map((item) => item.price_id)),
		];
		const prices = await findMany(
			"prices",
			[{ field: "id", value: priceIds, operator: "in" }],
			{ limit: priceIds.length },
		);
		const priceMap = new Map(prices.map((price) => [price.id, price]));
		await applyItemsProration(
			current,
			{ items: previousItems, priceMap },
			{ items: nextItems, priceMap },
			{
				prorationBehavior,
				paymentMethodId: current.payment_method_id,
				collectionMethod: current.collection_method,
				daysUntilDue: current.days_until_due,
			},
		);
	};

	const internalAdapter: InternalAdapter = {
		createAgentIdentity: async (identity: AgentIdentityCreateRequest) => {
			const timestamps = createTimestampPair();
			const result = await create("agent_identities", {
				name: identity.name,
				external_id: identity.external_id,
				metadata: identity.metadata ?? {},
				...timestamps,
			});
			return agentIdentityResponse(result);
		},

		findAgentIdentityById: async (agentIdentityId: string) => {
			const result = await findOne("agent_identities", [
				{ field: "id", value: agentIdentityId },
			]);
			if (!result) return null;
			return agentIdentityResponse(result);
		},

		updateAgentIdentity: async (agentIdentityId, data) => {
			const result = await update(
				"agent_identities",
				[{ field: "id", value: agentIdentityId }],
				{
					...data,
					...(data.external_id === null ? { external_id: null } : {}),
				},
			);
			if (!result)
				throw new Error(`Agent identity ${agentIdentityId} not found`);
			return agentIdentityResponse(result);
		},

		listAgentIdentities: async (
			limit,
			starting_after,
			ending_before,
			where,
		) => {
			const filters: Where[] = [];
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"agent_identities",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(agentIdentityResponse),
				has_more: hasMore,
			};
		},

		createAgentAuthorizationPolicy: async (policy) => {
			const timestamps = createTimestampPair();
			const result = await create("agent_authorization_policies", {
				agent_identity_id: stripPrefix(policy.agent_identity_id),
				name: policy.name,
				active: policy.active ?? true,
				max_amount: policy.max_amount,
				allowed_providers: policy.allowed_providers ?? [
					PaymentProviders.DARAJA,
				],
				required_approvals: policy.required_approvals ?? 1,
				approval_window_minutes: policy.approval_window_minutes ?? 1440,
				metadata: policy.metadata ?? {},
				...timestamps,
			});
			return agentAuthorizationPolicyResponse(result);
		},

		findAgentAuthorizationPolicyById: async (policyId) => {
			const result = await findOne("agent_authorization_policies", [
				{ field: "id", value: policyId },
			]);
			if (!result) return null;
			return agentAuthorizationPolicyResponse(result);
		},

		updateAgentAuthorizationPolicy: async (policyId, data) => {
			const result = await update(
				"agent_authorization_policies",
				[{ field: "id", value: policyId }],
				data,
			);
			if (!result)
				throw new Error(`Agent authorization policy ${policyId} not found`);
			return agentAuthorizationPolicyResponse(result);
		},

		listAgentAuthorizationPolicies: async (
			limit,
			starting_after,
			ending_before,
			where,
		) => {
			const filters: Where[] = [];
			if (where?.agent_identity_id) {
				filters.push({
					field: "agent_identity_id",
					value: where.agent_identity_id,
				});
			}
			if (where?.active !== undefined) {
				filters.push({ field: "active", value: where.active });
			}
			const { rows: results, hasMore } = await cursorPage(
				"agent_authorization_policies",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(agentAuthorizationPolicyResponse),
				has_more: hasMore,
			};
		},

		createCustomer: async (
			customer: CustomerCreate,
		): Promise<CustomerResponse> => {
			const id = customer.id ?? uuidv7();
			const timestamps = createTimestampPair();
			const testClockId = customer.test_clock_id ?? null;

			const insert = async () => {
				const result = await create("customers", {
					id,
					email: customer.email.toLowerCase(),
					first_name: customer.first_name,
					last_name: customer.last_name,
					phone_number: customer.phone_number,
					external_id: customer.external_id ?? null,
					time_zone: customer.time_zone ?? null,
					// Trade-off: no retry on a collision, because 32^8 references make one a roughly one-in-a-trillion event per customer and a retry inside a failed Postgres transaction would need a savepoint.
					account_reference: generateAccountReference(),
					metadata: customer.metadata ?? {},
					test_clock_id: testClockId,
					...timestamps,
				});
				return customerResponse(result, null);
			};
			if (!testClockId) return insert();
			return runWithTransaction(adapter, async () => {
				await admitTestClockCustomer(testClockId);
				return insert();
			});
		},

		findCustomerById: async (
			customerId: string,
		): Promise<CustomerResponse | null> => {
			return mapCustomerResponse(
				await findOne("customers", [
					{ field: "id", value: customerId },
					{ field: "deleted", value: false },
				]),
			);
		},

		findCustomersByEmail: async (email: string) => {
			const customers = await findMany(
				"customers",
				[
					{ field: "email", value: email.trim().toLowerCase() },
					{ field: "deleted", value: false },
				],
				{ limit: 100, sortBy: { field: "created_at", direction: "asc" } },
			);
			return customers.map((customer) =>
				customerResponse(customer, customer.payment_method_id ?? null),
			);
		},

		findCustomerByExternalId: async (externalId: string) => {
			return mapCustomerResponse(
				await findOne("customers", [
					{ field: "external_id", value: externalId },
					{ field: "deleted", value: false },
				]),
			);
		},

		findCustomerByAccountReference: async (typed: string) => {
			const reference = normalizeAccountReference(typed);
			return reference === null
				? null
				: mapCustomerResponse(
						await findOne("customers", [
							{ field: "account_reference", value: reference },
							{ field: "deleted", value: false },
						]),
					);
		},

		lockCustomer,

		ensureInvoiceNumberSequence: async () => {
			await invoiceNumbers.ensureSequence();
			await creditNoteNumbers.ensureSequence();
		},

		bumpCustomerStateVersion: async (customerId: string) => {
			const version = await increment(
				"customers",
				[
					{ field: "id", value: customerId },
					{ field: "deleted", value: false },
				],
				"state_version",
				1,
			);
			if (version === null) {
				throw new ApiError(
					`No customer found with id: '${customerId}'`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}
			return version;
		},

		findCustomerStateVersion: async (customerId: string) => {
			const row = await findOne("customers", [
				{ field: "id", value: customerId },
				{ field: "deleted", value: false },
			]);
			return row ? row.state_version : null;
		},

		findCustomerByPhone: async (phoneNumber: string) => {
			return mapCustomerResponse(
				await findOne("customers", [
					{ field: "phone_number", value: phoneNumber },
					{ field: "deleted", value: false },
				]),
			);
		},

		updateCustomer: async (
			customerId: string,
			data: CustomerUpdate,
		): Promise<CustomerResponse> => {
			const patch: Partial<DbCustomerInsert> = {};
			if (data.first_name !== undefined) patch.first_name = data.first_name;
			if (data.last_name !== undefined) patch.last_name = data.last_name;
			if (data.email !== undefined) patch.email = data.email.toLowerCase();
			if (data.phone_number !== undefined)
				patch.phone_number = data.phone_number;
			if (data.external_id !== undefined) patch.external_id = data.external_id;
			if (data.time_zone !== undefined) patch.time_zone = data.time_zone;
			if (data.metadata !== undefined) patch.metadata = data.metadata;

			return runWithTransaction(adapter, async () => {
				if (data.default_payment_method !== undefined) {
					const methodId = stripPrefix(data.default_payment_method);
					const method = await findOne("payment_methods", [
						{ field: "id", value: methodId },
						{ field: "customer_id", value: customerId },
						{ field: "deleted", value: false },
					]);
					if (!method) throw new Error("Payment method not found");

					patch.payment_method_id = methodId;

					await update(
						"payment_methods",
						[
							{ field: "customer_id", value: customerId },
							{ field: "is_default", value: true },
						],
						{ is_default: false },
					);
					await update("payment_methods", [{ field: "id", value: methodId }], {
						is_default: true,
					});
				}

				const response = await update(
					"customers",
					[{ field: "id", value: customerId }],
					patch,
				);
				if (!response) throw new Error("Customer not found");

				return customerResponse(response, response.payment_method_id ?? null);
			});
		},

		deleteCustomer: async (
			customerId: string,
		): Promise<CustomerDeleteResponse> =>
			runWithTransaction(
				adapter,
				async () => {
					const live: Where[] = [
						{ field: "id", value: customerId },
						{ field: "deleted", value: false },
					];
					const locked = await update("customers", live, {
						updated_at: realClock.now(),
					});
					if (!locked) throw new Error("Customer not found");
					const balance = Number(locked.balance);
					const [held] = await getAdapterOperations(adapter).sumBy(
						"refunds",
						"customer_id",
						"amount",
						[
							{ field: "customer_id", value: customerId },
							{ field: "from_balance", value: true },
							{
								field: "status",
								value: [
									RefundStatus.PENDING,
									RefundStatus.PROCESSING,
									RefundStatus.FAILED,
								],
								operator: "in",
							},
						],
					);
					const heldByRefunds = held?.sum ?? 0;
					const [heldPayouts] = await getAdapterOperations(adapter).sumBy(
						"payouts",
						"customer_id",
						"amount",
						[
							{ field: "customer_id", value: customerId },
							{ field: "from_balance", value: true },
							{
								field: "status",
								value: [PayoutStatus.PENDING, PayoutStatus.PROCESSING],
								operator: "in",
							},
						],
					);
					const heldByPayouts = heldPayouts?.sum ?? 0;
					if (balance > 0 || heldByRefunds > 0 || heldByPayouts > 0) {
						throw new ApiError(
							balance > 0
								? `Customer '${addPrefix("customers", customerId)}' holds a balance of ${balance}; refund, pay out or debit it before deleting the customer.`
								: heldByRefunds > 0
									? `Customer '${addPrefix("customers", customerId)}' has ${heldByRefunds} of balance in refunds that have not succeeded; wait for them to succeed or cancel them before deleting the customer.`
									: `Customer '${addPrefix("customers", customerId)}' has ${heldByPayouts} of balance in payouts that have not finished; wait for them to finish or cancel them before deleting the customer.`,
							"CUSTOMER_HAS_BALANCE",
							409,
							{
								balance,
								in_flight_refunds: heldByRefunds,
								in_flight_payouts: heldByPayouts,
							},
						);
					}
					// Soft-delete keeps restrict-FK financial rows intact; the partial uniques are `WHERE deleted = false`, so phone, email and external_id free up.
					const deleted = await update("customers", live, {
						deleted: true,
						deleted_at: realClock.now(),
					});
					if (!deleted) throw new Error("Customer not found");

					return {
						id: addPrefix("customers", customerId),
						object: "customer" as const,
						deleted: true as const,
					};
				},
				{ requireTransaction: true },
			),
		listCustomers: async (
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: {
				email?: string;
				phone_number?: string;
				external_id?: string;
				balance_gt?: number;
				test_clock_id?: string;
			},
		): Promise<AdapterList<CustomerListResponse>> => {
			const filters: Where[] = [{ field: "deleted", value: false }];
			if (where?.email)
				filters.push({
					field: "email",
					value: where.email.trim().toLowerCase(),
				});
			if (where?.phone_number)
				filters.push({ field: "phone_number", value: where.phone_number });
			if (where?.external_id)
				filters.push({ field: "external_id", value: where.external_id });
			if (where?.balance_gt !== undefined)
				filters.push({
					field: "balance",
					value: where.balance_gt,
					operator: "gt",
				});
			if (where?.test_clock_id)
				filters.push({
					field: "test_clock_id",
					value: stripPrefix(where.test_clock_id),
				});
			const { rows: data, hasMore } = await cursorPage("customers", filters, {
				limit,
				startingAfter,
				endingBefore,
			});

			return {
				object: "list",
				data: data.map((c) => customerResponse(c, c.payment_method_id ?? null)),
				has_more: hasMore,
			};
		},

		createProduct: async (
			product: ProductCreateRequest,
		): Promise<ProductResponse> => {
			return runWithTransaction(adapter, async () => {
				const productTimestamps = createTimestampPair();
				const createProduct = await create("products", {
					name: product.name,
					description: product.description ?? null,
					type: product.type as Product,
					images: product.images ?? [],
					active: product.active,
					metadata: product.metadata ?? {},
					dunning: product.dunning ?? null,
					marketing_features: product.marketing_features ?? [],
					package_dimensions: product.package_dimensions ?? null,
					shippable: product.shippable ?? false,
					...productTaxColumns(product.tax ?? 0),
					url: product.url ?? null,
					...productTimestamps,
				});

				let defaultPrice: PriceResponse | null = null;
				if (product.default_price_data) {
					const priceTimestamps = createTimestampPair();
					await validatePriceUsage(
						product.default_price_data.type,
						product.default_price_data.meter_id,
						product.default_price_data.usage_aggregation,
						"default_price_data.usage_aggregation",
					);
					const createdPrice = await create("prices", {
						product_id: createProduct.id,
						meter_id: product.default_price_data.meter_id ?? null,
						unit_amount: product.default_price_data.unit_amount,
						currency: product.default_price_data.currency as Currency,
						type: product.default_price_data.type as Price,
						model: product.default_price_data.pricing_model as Model,
						billing_interval: product.default_price_data
							.billing_interval as BillingInterval,
						billing_interval_count:
							product.default_price_data.billing_interval_count ?? undefined,
						trial_period_days:
							product.default_price_data.trial_period_days ?? null,
						usage_aggregation: product.default_price_data
							.usage_aggregation as UsageAggregation,
						transform_quantity_divide_by:
							product.default_price_data.transform_quantity?.divide_by ?? null,
						transform_quantity_round:
							product.default_price_data.transform_quantity?.round ?? null,
						active: true,
						metadata: product.default_price_data.metadata ?? {},
						...priceTimestamps,
					});

					defaultPrice = priceResponse(createdPrice);
					await update("products", [{ field: "id", value: createProduct.id }], {
						default_price_id: createdPrice.id,
					});
				}
				return productResponse(createProduct, defaultPrice);
			});
		},

		findProductById: async (productId) => {
			const response = await findOne("products", [
				{ field: "id", value: productId },
				{ field: "deleted", value: false },
			]);

			if (!response) {
				return null;
			}

			const price = await findOne("prices", [
				{ field: "id", value: response.default_price_id },
			]);
			if (!price) {
				return productResponse(response, null);
			}

			const defaultPrice = priceResponse(price);

			return productResponse(response, defaultPrice);
		},

		findProductByName: async (
			name: string,
		): Promise<ProductResponse | null> => {
			const response = await findOne("products", [
				{ field: "normalized_name", value: name.trim().toLowerCase() },
				{ field: "deleted", value: false },
			]);

			if (!response) {
				return null;
			}

			const price = response.default_price_id
				? await findOne("prices", [
						{ field: "id", value: response.default_price_id },
					])
				: null;

			return productResponse(response, price ? priceResponse(price) : null);
		},

		updateProduct: async (
			productId: string,
			data: ProductUpdateRequest,
		): Promise<ProductResponse> => {
			return runWithTransaction(adapter, async () => {
				const existingProduct = await findOne("products", [
					{ field: "id", value: productId },
					{ field: "deleted", value: false },
				]);

				if (!existingProduct) {
					throw new Error("Product not found");
				}

				const patch: Partial<DbProduct> = {};
				if (data.name !== undefined) patch.name = data.name;
				if (data.description !== undefined)
					patch.description = data.description;
				if (data.type !== undefined) patch.type = data.type as Product;
				if (data.images !== undefined) patch.images = data.images;
				if (data.active !== undefined) patch.active = data.active;
				if (data.metadata !== undefined) patch.metadata = data.metadata;
				if (data.dunning !== undefined) patch.dunning = data.dunning;
				if (data.marketing_features !== undefined)
					patch.marketing_features = data.marketing_features;
				if (data.package_dimensions !== undefined)
					patch.package_dimensions = data.package_dimensions;
				if (data.shippable !== undefined)
					patch.shippable = data.shippable ?? false;
				if (data.url !== undefined) patch.url = data.url;

				if (data.default_price) {
					const priceId = stripPrefix(data.default_price);
					const price = await findOne("prices", [
						{ field: "id", value: priceId },
						{ field: "product_id", value: productId },
						{ field: "archived_at", value: null },
					]);
					if (!price) throw new Error("Price not found for this product");
					patch.default_price_id = priceId;
				}

				if (data.default_price_data) {
					const priceTimestamps = createTimestampPair();
					await validatePriceUsage(
						data.default_price_data.type,
						data.default_price_data.meter_id,
						data.default_price_data.usage_aggregation,
						"default_price_data.usage_aggregation",
					);
					const createdPrice = await create("prices", {
						product_id: productId,
						meter_id: data.default_price_data.meter_id ?? null,
						unit_amount: data.default_price_data.unit_amount,
						currency: data.default_price_data.currency as Currency,
						type: data.default_price_data.type as Price,
						model: data.default_price_data.pricing_model as Model,
						billing_interval: data.default_price_data
							.billing_interval as BillingInterval,
						billing_interval_count:
							data.default_price_data.billing_interval_count ?? undefined,
						trial_period_days:
							data.default_price_data.trial_period_days ?? null,
						usage_aggregation: data.default_price_data
							.usage_aggregation as UsageAggregation,
						transform_quantity_divide_by:
							data.default_price_data.transform_quantity?.divide_by ?? null,
						transform_quantity_round:
							data.default_price_data.transform_quantity?.round ?? null,
						active: true,
						metadata: data.default_price_data.metadata ?? {},
						...priceTimestamps,
					});

					patch.default_price_id = createdPrice.id;
				}

				const updated = await update(
					"products",
					[{ field: "id", value: productId }],
					patch,
				);

				if (!updated) throw new Error("Product not found");

				let defaultPrice: PriceResponse | null = null;
				if (updated.default_price_id) {
					const price = await findOne("prices", [
						{ field: "id", value: updated.default_price_id },
					]);
					if (price) defaultPrice = priceResponse(price);
				}

				return productResponse(updated, defaultPrice);
			});
		},

		deleteProduct: async (
			productId: string,
		): Promise<ProductDeleteResponse> => {
			return runWithTransaction(adapter, async () => {
				await update("products", [{ field: "id", value: productId }], {
					deleted: true,
					deleted_at: realClock.now(),
				});
				await updateMany(
					"prices",
					[{ field: "product_id", value: productId }],
					{ active: false },
				);

				return {
					id: addPrefix("products", productId),
					object: "product" as const,
					deleted: true as const,
				};
			});
		},

		listProducts: async (
			limit?: number,
			starting_after?: string,
			ending_before?: string,
			where?: { active?: boolean },
		): Promise<AdapterList<ProductListResponse>> => {
			if (starting_after && ending_before) {
				throw new Error(
					"Cannot use both starting_after and ending_before. They are mutually exclusive, please either use `starting_after` or `ending_before`",
				);
			}
			const filters: Where[] = [{ field: "deleted", value: false }];
			if (where?.active !== undefined)
				filters.push({ field: "active", value: where.active });
			const { rows: data, hasMore } = await cursorPage("products", filters, {
				limit,
				startingAfter: starting_after,
				endingBefore: ending_before,
			});

			const priceIds = data
				.map((p) => p.default_price_id)
				.filter((id): id is string => id !== null);

			const prices = priceIds.length
				? await findMany("prices", [
						{ field: "id", operator: "in", value: priceIds },
					])
				: [];

			const priceMap = new Map(prices.map((p) => [p.id, priceResponse(p)]));

			return {
				object: "list",
				data: data.map((p) =>
					productResponse(
						p,
						p.default_price_id
							? (priceMap.get(p.default_price_id) ?? null)
							: null,
					),
				),
				has_more: hasMore,
			};
		},
		findActiveProducts: async (): Promise<ProductResponse[]> => {
			const products = await findMany("products", [
				{ field: "deleted", value: false },
				{ field: "active", value: true },
			]);

			if (products.length === 0) return [];

			const priceIds = products
				.map((p) => p.default_price_id)
				.filter((id): id is string => id !== null);

			const prices = priceIds.length
				? await findMany("prices", [
						{ field: "id", operator: "in", value: priceIds },
					])
				: [];

			const priceMap = new Map(prices.map((p) => [p.id, priceResponse(p)]));

			return products.map((p) =>
				productResponse(
					p,
					p.default_price_id
						? (priceMap.get(p.default_price_id) ?? null)
						: null,
				),
			);
		},

		createPrice: async (price) => {
			const timestamps = createTimestampPair();
			await validatePriceUsage(
				price.type,
				price.meter_id,
				price.usage_aggregation,
			);
			if (price.billing_thresholds) {
				await billingThresholds.refuseUnsupportedPrice(
					{
						type: price.type,
						model: price.pricing_model ?? null,
						meter_id: price.meter_id ?? null,
					},
					"this price",
				);
			}
			const response = await create("prices", {
				product_id: price.product_id,
				meter_id: price.meter_id ?? null,
				currency: price.currency as Currency,
				type: price.type as DbPriceInsert["type"],
				model: (price.pricing_model ?? undefined) as
					| DbPriceInsert["model"]
					| undefined,
				active: price.active,
				unit_amount: price.unit_amount ?? 0,
				billing_interval:
					(price.billing_interval as BillingInterval) ?? undefined,
				billing_interval_count: price.billing_interval_count ?? undefined,
				trial_period_days: price.trial_period_days ?? null,
				usage_aggregation: (price.usage_aggregation ?? null) as
					| DbPriceInsert["usage_aggregation"]
					| undefined,
				transform_quantity_divide_by:
					price.transform_quantity?.divide_by ?? null,
				transform_quantity_round: price.transform_quantity?.round ?? null,
				metadata: price.metadata ?? {},
				...timestamps,
			});

			return priceResponse(response);
		},

		findPriceById: async (
			priceId: string,
			options?: { includeArchived?: boolean },
		): Promise<PriceResponse | null> => {
			const filters: Where[] = [{ field: "id", value: priceId }];

			if (!options?.includeArchived) {
				filters.push({ field: "archived_at", value: null });
			}

			const response = await findOne("prices", filters);

			if (!response) {
				return null;
			}

			return priceResponse(response);
		},
		updatePrice: async (
			priceId: string,
			data: PriceUpdateRequest,
		): Promise<PriceResponse> => {
			const patch: Partial<DbPriceInsert> = {};

			if (data.active !== undefined) patch.active = data.active;
			if (data.metadata !== undefined) patch.metadata = data.metadata;

			const updated = await update(
				"prices",
				[{ field: "id", value: priceId }],
				patch,
			);

			if (!updated) {
				throw new Error("Price not found");
			}

			return priceResponse(updated);
		},

		archivePrice: async (priceId: string): Promise<PriceDeleteResponse> => {
			return runWithTransaction(adapter, async () => {
				await update("prices", [{ field: "id", value: priceId }], {
					archived_at: realClock.now(),
					active: false,
				});
				await update(
					"products",
					[{ field: "default_price_id", value: priceId }],
					{
						default_price_id: null,
					},
				);
				return {
					id: addPrefix("prices", priceId),
					object: "price",
					deleted: true,
				};
			});
		},
		listPrices: async (
			limit?: number,
			starting_after?: string,
			ending_before?: string,
			where?: {
				product_id?: string;
				active?: boolean;
				currency?: string;
				type?: string;
				pricing_model?: string;
			},
		): Promise<AdapterList<PriceListResponse>> => {
			if (starting_after && ending_before) {
				throw new Error(
					"Cannot use both starting_after and ending_before. They are mutually exclusive, please either use `starting_after` or `ending_before`",
				);
			}
			const filters: Where[] = [{ field: "archived_at", value: null }];

			if (where?.product_id) {
				filters.push({ field: "product_id", value: where.product_id });
			}
			if (where?.active !== undefined) {
				filters.push({ field: "active", value: where.active });
			}
			if (where?.currency) {
				filters.push({ field: "currency", value: where.currency });
			}
			if (where?.type) {
				filters.push({ field: "type", value: where.type });
			}
			if (where?.pricing_model) {
				filters.push({ field: "model", value: where.pricing_model });
			}
			const { rows, hasMore } = await cursorPage("prices", filters, {
				limit,
				startingAfter: starting_after,
				endingBefore: ending_before,
			});

			return {
				object: "list",
				data: rows.map((price) => priceResponse(price)),
				has_more: hasMore,
			};
		},

		findPricesByProduct: async (
			productId: string,
		): Promise<PriceResponse[]> => {
			const prices = await findMany("prices", [
				{ field: "product_id", value: productId },
				{ field: "archived_at", value: null },
			]);

			return prices.map((price) => priceResponse(price));
		},

		findActivePricesByProduct: async (
			productId: string,
		): Promise<PriceResponse[]> => {
			const prices = await findMany("prices", [
				{ field: "product_id", value: productId },
				...availablePriceWhere,
			]);

			return prices.map((price) => priceResponse(price));
		},

		findProductsByIds: async (ids: string[]): Promise<ProductResponse[]> => {
			if (ids.length === 0) return [];

			const products = await findMany("products", [
				{ field: "id", operator: "in", value: ids },
				{ field: "deleted", value: false },
			]);

			const priceIds = products
				.map((product) => product.default_price_id)
				.filter((id): id is string => id !== null);
			const prices = priceIds.length
				? await findMany("prices", [
						{ field: "id", operator: "in", value: priceIds },
					])
				: [];
			const priceMap = new Map(
				prices.map((price) => [price.id, priceResponse(price)]),
			);

			return products.map((product) =>
				productResponse(
					product,
					product.default_price_id
						? (priceMap.get(product.default_price_id) ?? null)
						: null,
				),
			);
		},

		findPricesByIds: async (ids: string[]): Promise<PriceResponse[]> => {
			if (ids.length === 0) return [];

			const prices = await findMany("prices", [
				{ field: "id", operator: "in", value: ids },
				{ field: "archived_at", value: null },
			]);

			return prices.map((price) => priceResponse(price));
		},

		findCustomersByIds: async (ids: string[]): Promise<CustomerResponse[]> => {
			if (ids.length === 0) return [];

			const customers = await findMany("customers", [
				{ field: "id", operator: "in", value: ids },
			]);

			return customers.map((customer) =>
				customerResponse(customer, customer.payment_method_id ?? null),
			);
		},

		createPriceTiers: async (
			priceId: string,
			tiers: PriceTierCreateRequest[],
		): Promise<PriceTierResponse[]> => {
			const price = await findOne("prices", [{ field: "id", value: priceId }]);

			if (!price) {
				throw new Error(`Price not found: ${priceId}`);
			}

			if (![Model.TIERED, Model.VOLUME].includes(price.model as Model)) {
				throw new Error(
					"Price tiers only allowed for TIERED or VOLUME pricing models",
				);
			}

			if (tiers.length === 0) {
				throw new Error("At least one tier is required");
			}

			const finiteTiers = tiers.filter(
				(t) => t.up_to !== null && t.up_to !== undefined,
			);
			const infiniteTiers = tiers.filter(
				(t) => t.up_to === null || t.up_to === undefined,
			);

			if (infiniteTiers.length !== 1) {
				throw new Error(
					"Exactly one tier must have up_to: null (the final tier)",
				);
			}

			const sortedFinite = [...finiteTiers].sort((a, b) => a.up_to! - b.up_to!);

			for (let i = 0; i < sortedFinite.length; i++) {
				if (sortedFinite[i]!.up_to! <= 0) {
					throw new Error("up_to must be positive");
				}
				if (i > 0 && sortedFinite[i]!.up_to === sortedFinite[i - 1]!.up_to) {
					throw new Error("Duplicate up_to values not allowed");
				}
			}

			const sortedTiers = [...sortedFinite, ...infiniteTiers];

			return runWithTransaction(adapter, async () => {
				const created: PriceTierResponse[] = [];

				for (const tier of sortedTiers) {
					const result = await create("price_tiers", {
						price_id: priceId,
						up_to: tier.up_to ?? null,
						unit_amount: tier.unit_amount,
						flat_amount: tier.flat_amount ?? 0,
					});

					created.push(priceTierResponse(result));
				}

				return created;
			});
		},

		findPriceTiersByPrice: async (
			priceId: string,
		): Promise<PriceTierListResponse> => {
			const data = await findMany(
				"price_tiers",
				[{ field: "price_id", value: priceId }],
				{
					sortBy: { field: "up_to", direction: "asc" },
				},
			);

			const sortedData = [...data].sort((a, b) => {
				if (a.up_to === null && b.up_to === null) return 0;
				if (a.up_to === null) return 1;
				if (b.up_to === null) return -1;
				return a.up_to - b.up_to;
			});

			return {
				object: "list" as const,
				data: sortedData.map((tier) => priceTierResponse(tier)),
				price_id: priceId,
				has_more: false,
			};
		},

		listPriceTiers: async (priceId, limit, starting_after, ending_before) => {
			const pageSize = limit ?? 10;
			const tierCursor = async (
				param: CursorParam,
				tierId: number | undefined,
			) => {
				if (tierId === undefined) return null;
				const tier = await findOne("price_tiers", [
					{ field: "price_id", value: priceId },
					{ field: "id", value: tierId },
				]);
				if (!tier) throw new InvalidCursorError(param);
				return tier;
			};
			const after = await tierCursor("starting_after", starting_after);
			const before = await tierCursor("ending_before", ending_before);
			const finite: Where[] = [
				{ field: "price_id", value: priceId },
				{ field: "up_to", value: null, operator: "ne" },
			];

			if (before) {
				const rows = await findMany(
					"price_tiers",
					before.up_to === null
						? finite
						: [
								...finite,
								{ field: "up_to", value: before.up_to, operator: "lt" },
							],
					{
						limit: pageSize + 1,
						sortBy: { field: "up_to", direction: "desc" },
					},
				);
				return {
					object: "list" as const,
					data: rows
						.slice(0, pageSize)
						.reverse()
						.map((tier) => priceTierResponse(tier)),
					price_id: priceId,
					has_more: rows.length > pageSize,
				};
			}

			if (after?.up_to === null) {
				return {
					object: "list" as const,
					data: [],
					price_id: priceId,
					has_more: false,
				};
			}
			const rows = await findMany(
				"price_tiers",
				after
					? [...finite, { field: "up_to", value: after.up_to, operator: "gt" }]
					: finite,
				{
					limit: pageSize + 1,
					sortBy: { field: "up_to", direction: "asc" },
				},
			);
			if (rows.length <= pageSize) {
				const infinity = await findOne("price_tiers", [
					{ field: "price_id", value: priceId },
					{ field: "up_to", value: null },
				]);
				if (infinity) rows.push(infinity);
			}
			return {
				object: "list" as const,
				data: rows.slice(0, pageSize).map((tier) => priceTierResponse(tier)),
				price_id: priceId,
				has_more: rows.length > pageSize,
			};
		},

		deletePriceTiersByPrice: async (priceId: string): Promise<void> => {
			await removeMany("price_tiers", [{ field: "price_id", value: priceId }]);
		},
		lockPriceTiersForChange: async (priceId: string): Promise<void> => {
			await findMany("prices", [{ field: "id", value: priceId }], {
				limit: 1,
				lock: "update",
			});
			const live =
				(await findLiveSubscriptionWithItems([
					{ field: "price_id", value: priceId },
					{ field: "ended_at", value: null },
				])) ??
				(await findSubscriptionBillingEndedItems([
					{ field: "price_id", value: priceId },
				]));
			if (live) {
				throw new ApiError(
					`Price '${addPrefix("prices", priceId)}' is used by subscription '${addPrefix("subscriptions", live.id)}' in ${live.status} status, so its tiers cannot change`,
					"PRICE_HAS_ACTIVE_SUBSCRIPTIONS",
					409,
					{ subscription_id: addPrefix("subscriptions", live.id) },
				);
			}
		},
		replacePriceTiers: async (
			priceId: string,
			tiers: PriceTierCreateRequest[],
		): Promise<PriceTierResponse[]> => {
			const price = await findOne("prices", [{ field: "id", value: priceId }]);

			if (!price) {
				throw new Error(`Price not found: ${priceId}`);
			}

			if (![Model.TIERED, Model.VOLUME].includes(price.model as Model)) {
				throw new Error(
					"Price tiers only allowed for TIERED or VOLUME pricing models",
				);
			}

			if (tiers.length === 0) {
				throw new Error("At least one tier is required");
			}

			const finiteTiers = tiers.filter(
				(t) => t.up_to !== null && t.up_to !== undefined,
			);
			const infiniteTiers = tiers.filter(
				(t) => t.up_to === null || t.up_to === undefined,
			);

			if (infiniteTiers.length !== 1) {
				throw new Error("Exactly one tier must have up_to: null");
			}

			const sortedFinite = [...finiteTiers].sort((a, b) => a.up_to! - b.up_to!);

			for (let i = 0; i < sortedFinite.length; i++) {
				if (sortedFinite[i]!.up_to! <= 0) {
					throw new Error("up_to must be positive");
				}
				if (i > 0 && sortedFinite[i]!.up_to === sortedFinite[i - 1]!.up_to) {
					throw new Error("Duplicate up_to values not allowed");
				}
			}

			const sortedTiers = [...sortedFinite, ...infiniteTiers];

			return runWithTransaction(adapter, async () => {
				await removeMany("price_tiers", [
					{ field: "price_id", value: priceId },
				]);

				const created: PriceTierResponse[] = [];
				for (const tier of sortedTiers) {
					const result = await create("price_tiers", {
						price_id: priceId,
						up_to: tier.up_to ?? null,
						unit_amount: tier.unit_amount,
						flat_amount: tier.flat_amount ?? 0,
					});
					created.push(priceTierResponse(result));
				}
				return created;
			});
		},

		createPaymentMethod: async (
			method: PaymentMethodCreateRequest,
		): Promise<PaymentMethodResponse> => {
			const timestamps = createTimestampPair();
			const existingMethods = await findMany("payment_methods", [
				{ field: "customer_id", value: method.customer_id },
				{ field: "deleted", value: false },
			]);
			const response = await create("payment_methods", {
				customer_id: method.customer_id,
				phone_number: method.phone_number,
				payment_provider: method.provider as Providers,
				is_default: !existingMethods.length ? true : false,
				metadata: method.metadata ?? {},
				deleted: false,
				...timestamps,
			});

			if (response.is_default) {
				await update(
					"customers",
					[{ field: "id", value: method.customer_id }],
					{ payment_method_id: response.id },
				);
			}

			return paymentMethodResponse(response);
		},

		findPaymentMethodById: async (methodId) => {
			const response = await findOne("payment_methods", [
				{ field: "id", value: methodId },
				{ field: "deleted", value: false },
			]);

			if (!response) return null;

			return paymentMethodResponse(response);
		},

		findPaymentMethodByCustomerPhone: async (customerId, phoneNumber) => {
			const response = await findOne("payment_methods", [
				{ field: "customer_id", value: customerId },
				{ field: "phone_number", value: phoneNumber },
				{ field: "deleted", value: false },
			]);

			if (!response) return null;

			return paymentMethodResponse(response);
		},

		updatePaymentMethod: async (
			methodId: string,
			data: { metadata?: Metadata | undefined },
		): Promise<PaymentMethodResponse> => {
			const response = await update(
				"payment_methods",
				[
					{ field: "id", value: methodId },
					{ field: "deleted", value: false },
				],
				data.metadata !== undefined ? { metadata: data.metadata } : {},
			);

			if (!response) {
				throw new ApiError(
					`No payment method found with id: '${addPrefix("payment_methods", methodId)}'`,
					"PAYMENT_METHOD_NOT_FOUND",
					404,
				);
			}

			return paymentMethodResponse(response);
		},

		attachPaymentMethod: async (
			methodId: string,
			data: { customer_id: string },
		): Promise<PaymentMethodResponse> => {
			const existingMethods = await findMany("payment_methods", [
				{ field: "customer_id", value: data.customer_id },
				{ field: "deleted", value: false },
			]);

			const response = await update(
				"payment_methods",
				[
					{ field: "id", value: methodId },
					{ field: "customer_id", value: null },
					{ field: "deleted", value: false },
				],
				{
					customer_id: data.customer_id,
					is_default: existingMethods.length === 0,
				},
			);

			if (!response) {
				throw new Error("PAYMENT_METHOD_NOT_ATTACHABLE");
			}

			if (response.is_default) {
				await update("customers", [{ field: "id", value: data.customer_id }], {
					payment_method_id: response.id,
				});
			}

			return paymentMethodResponse(response);
		},

		detachPaymentMethod: async (
			methodId: string,
			customerId: string,
		): Promise<PaymentMethodResponse> => {
			const owned: Where[] = [
				{ field: "id", value: methodId },
				{ field: "customer_id", value: customerId },
				{ field: "deleted", value: false },
			];
			const [existing] = await findMany("payment_methods", owned, {
				lock: "update",
			});
			const response = existing
				? await update("payment_methods", owned, {
						customer_id: null,
						is_default: false,
					})
				: null;
			if (!existing || !response) {
				throw paymentMethodChanged(methodId, "detached");
			}

			if (existing.is_default && existing.customer_id) {
				const next = await findMany(
					"payment_methods",
					[
						{ field: "customer_id", value: existing.customer_id },
						{ field: "deleted", value: false },
						{ field: "id", value: methodId, operator: "ne" },
					],
					{
						limit: 1,
						sortBy: { field: "created_at", direction: "desc" },
					},
				);

				const promoted =
					next.length > 0
						? await update(
								"payment_methods",
								[
									{ field: "id", value: next[0]!.id },
									{ field: "deleted", value: false },
								],
								{ is_default: true },
							)
						: null;

				await update(
					"customers",
					[{ field: "id", value: existing.customer_id }],
					{ payment_method_id: promoted ? promoted.id : null },
				);
			}

			return paymentMethodResponse(response);
		},

		deletePaymentMethod: async (methodId: string) => {
			const deleted = await update(
				"payment_methods",
				[
					{ field: "id", value: methodId },
					{ field: "customer_id", value: null },
					{ field: "deleted", value: false },
				],
				{
					deleted: true,
					deleted_at: realClock.now(),
					is_default: false,
				},
			);
			if (!deleted) throw paymentMethodChanged(methodId, "deleted");

			return {
				id: addPrefix("payment_methods", methodId),
				object: "payment_method",
				deleted: true,
			};
		},

		listPaymentMethods: async (
			limit?: number,
			starting_after?: string,
			ending_before?: string,
			where?: { customer_id?: string; provider?: Providers },
		): Promise<AdapterList<PaymentMethodListResponse>> => {
			const pageSize = limit ?? 10;

			const filters: Where[] = [{ field: "deleted", value: false }];

			if (where?.customer_id) {
				filters.push({ field: "customer_id", value: where.customer_id });
			}
			if (where?.provider) {
				filters.push({ field: "payment_provider", value: where.provider });
			}
			const { rows, hasMore } = await cursorPage("payment_methods", filters, {
				limit,
				startingAfter: starting_after,
				endingBefore: ending_before,
			});

			return {
				object: "list",
				data: rows.map((pm) => paymentMethodResponse(pm)),
				has_more: hasMore,
			};
		},

		findPaymentMethodsByCustomer: async (customerId) => {
			const response = await findMany("payment_methods", [
				{ field: "customer_id", value: customerId },
				{ field: "deleted", value: false },
			]);
			return response.length
				? response.map((rp) => paymentMethodResponse(rp))
				: [];
		},

		updatePaymentMethodLastUsed: async (
			methodId: string,
		): Promise<PaymentMethodResponse> => {
			const response = await update(
				"payment_methods",
				[{ field: "id", value: methodId }],
				{ last_used_at: realClock.now() },
			);

			if (!response) {
				throw new Error("Payment method not found");
			}

			return paymentMethodResponse(response);
		},

		createDiscount: async (
			discount: DiscountCreateRequest,
		): Promise<DiscountResponse> => {
			return runWithTransaction(adapter, async () => {
				const timestamps = createTimestampPair();
				const {
					product_ids,
					price_ids,
					customer_ids,
					starts_at,
					expires_at,
					metadata,
					...row
				} = discount;

				const response = await create("discounts", {
					...row,
					...discountValueColumns(row.type, row.value),
					deleted: false,
					starts_at:
						starts_at === undefined ? undefined : new Date(starts_at * 1000),
					expires_at:
						expires_at === undefined ? undefined : new Date(expires_at * 1000),
					metadata: metadata ?? {},
					...timestamps,
				});

				for (const product_id of product_ids ?? []) {
					await create("discount_products", {
						discount_id: response.id,
						product_id,
					});
				}

				for (const price_id of price_ids ?? []) {
					await create("discount_prices", {
						discount_id: response.id,
						price_id,
					});
				}

				for (const customer_id of customer_ids ?? []) {
					await create("discount_customers", {
						discount_id: response.id,
						customer_id,
					});
				}
				return discountResponse({
					...response,
					valid: discountAvailability(response, now()) === "available",
					times_redeemed: 0,
				});
			});
		},

		findDiscountById: async (
			discountId: string,
		): Promise<DiscountResponse | null> => {
			const response = await findOne("discounts", [
				{ field: "id", value: discountId },
				{ field: "deleted", value: false },
			]);

			if (!response) return null;

			const times_redeemed = await count("discount_redemptions", [
				{ field: "discount_id", value: response.id },
			]);

			return discountResponse({
				...response,
				valid: discountAvailability(response, now()) === "available",
				times_redeemed: times_redeemed,
			});
		},

		findDiscountByCode: async (
			code: string,
		): Promise<DiscountResponse | null> => {
			const response = await findOne("discounts", [
				{ field: "normalized_code", value: code.trim().toUpperCase() },
				{ field: "deleted", value: false },
			]);

			if (!response) return null;

			const times_redeemed = await count("discount_redemptions", [
				{ field: "discount_id", value: response.id },
			]);

			return discountResponse({
				...response,
				valid: discountAvailability(response, now()) === "available",
				times_redeemed: times_redeemed,
			});
		},

		updateDiscount: async (
			discountId: string,
			data: DiscountUpdateRequest,
		): Promise<DiscountResponse> => {
			const patch: {
				updated_at: Date;
				name?: string | null;
				description?: string | null;
				active?: boolean;
				metadata?: Metadata;
			} = {
				updated_at: realClock.now(),
			};

			if (data.name !== undefined) patch.name = data.name ?? null;
			if (data.description !== undefined)
				patch.description = data.description ?? null;
			if (data.active !== undefined) patch.active = data.active;
			if (data.metadata !== undefined) patch.metadata = data.metadata;

			const response = await update(
				"discounts",
				[{ field: "id", value: discountId }],
				patch,
			);

			if (!response) {
				throw new Error("Discount not found");
			}

			const times_redeemed = await count("discount_redemptions", [
				{ field: "discount_id", value: response.id },
			]);

			return discountResponse({
				...response,
				valid: discountAvailability(response, now()) === "available",
				times_redeemed: times_redeemed,
			});
		},

		deleteDiscount: async (
			discountId: string,
		): Promise<{ id: string; object: "discount"; deleted: true }> => {
			const response = await update(
				"discounts",
				[
					{ field: "id", value: discountId },
					{ field: "deleted", value: false },
				],
				{ deleted: true, deleted_at: realClock.now() },
			);

			if (!response) {
				throw new ApiError(
					`No discount found with id: '${addPrefix("discounts", discountId)}'`,
					"DISCOUNT_NOT_FOUND",
					404,
				);
			}

			return {
				id: addPrefix("discounts", response.id),
				object: "discount",
				deleted: true,
			};
		},

		listDiscounts: async (
			limit?: number,
			starting_after?: string,
			ending_before?: string,
			where?: { code?: string; active?: boolean },
		): Promise<{
			object: "list";
			data: DiscountResponse[];
			has_more: boolean;
		}> => {
			const filters: Where[] = [{ field: "deleted", value: false }];

			if (where?.code) {
				filters.push({
					field: "normalized_code",
					value: where.code.trim().toUpperCase(),
				});
			}
			if (where?.active !== undefined) {
				filters.push({ field: "active", value: where.active });
			}
			const { rows, hasMore } = await cursorPage("discounts", filters, {
				limit,
				startingAfter: starting_after,
				endingBefore: ending_before,
			});

			const ids = rows.map((d) => d.id);

			const redemptionCounts =
				ids.length === 0
					? []
					: await countBy("discount_redemptions", "discount_id", [
							{ field: "discount_id", operator: "in", value: ids },
						]);

			const countsById = new Map(
				redemptionCounts.map((r) => [String(r.key), r.count]),
			);

			const at = now();

			const data = rows.map(
				(discount) =>
					discountResponse({
						...discount,
						valid: discountAvailability(discount, at) === "available",
						times_redeemed: countsById.get(discount.id) ?? 0,
					}) satisfies DiscountResponse,
			);

			return {
				object: "list",
				data,
				has_more: hasMore,
			};
		},

		addDiscountProducts: async (
			discountId: string,
			productIds: string[],
		): Promise<void> => {
			const uniqueProductIds = Array.from(new Set(productIds));

			await runWithTransaction(adapter, async () => {
				for (const productId of uniqueProductIds) {
					await create("discount_products", {
						discount_id: discountId,
						product_id: productId,
					});
				}
			});
		},

		removeDiscountProducts: async (discountId, productIds) => {
			for (const productId of productIds) {
				await remove("discount_products", [
					{ field: "discount_id", value: discountId },
					{ field: "product_id", value: productId },
				]);
			}
		},

		findDiscountProductIds: async (discountId) => {
			const results = await findMany("discount_products", [
				{ field: "discount_id", value: discountId },
			]);
			return results.map((r) => addPrefix("products", r.product_id));
		},

		addDiscountPrices: async (
			discountId: string,
			priceIds: string[],
		): Promise<void> => {
			for (const priceId of priceIds) {
				await create("discount_prices", {
					discount_id: discountId,
					price_id: priceId,
				});
			}
		},

		removeDiscountPrices: async (discountId, priceIds) => {
			for (const priceId of priceIds) {
				await remove("discount_prices", [
					{ field: "discount_id", value: discountId },
					{ field: "price_id", value: priceId },
				]);
			}
		},

		findDiscountPriceIds: async (discountId) => {
			const results = await findMany<"discount_prices">("discount_prices", [
				{ field: "discount_id", value: discountId },
			]);

			return results.map((record) => addPrefix("prices", record.price_id));
		},

		addDiscountCustomers: async (
			discountId: string,
			customerIds: string[],
		): Promise<void> => {
			for (const customerId of customerIds) {
				await create("discount_customers", {
					discount_id: discountId,
					customer_id: customerId,
				});
			}
		},

		removeDiscountCustomers: async (discountId, customerIds) => {
			for (const customerId of customerIds) {
				await remove("discount_customers", [
					{ field: "discount_id", value: discountId },
					{ field: "customer_id", value: customerId },
				]);
			}
		},

		findDiscountCustomerIds: async (discountId) => {
			const results = await findMany("discount_customers", [
				{ field: "discount_id", value: discountId },
			]);

			return results.map((record) =>
				addPrefix("customers", record.customer_id as string),
			);
		},

		createDiscountRedemption: async (
			redemption,
		): Promise<DiscountRedemptionResponse> => {
			return runWithTransaction(adapter, async () => {
				const discount = await findOne("discounts", [
					{ field: "id", value: redemption.discount_id },
					{ field: "deleted", value: false },
				]);

				if (!discount) {
					throw new Error("Discount not found");
				}

				const at = now();
				if (discountAvailability(discount, at) !== "available") {
					throw new Error("Discount is not valid");
				}

				await update("discounts", [{ field: "id", value: discount.id }], {
					updated_at: realClock.now(),
				});

				if (
					discount.max_uses !== null &&
					discountAvailability(
						discount,
						at,
						await count("discount_redemptions", [
							{ field: "discount_id", value: discount.id },
						]),
					) === "used_up"
				) {
					throw new Error("Discount has reached maximum uses");
				}

				if (discount.max_uses_per_customer !== null) {
					const customerRedemptions = await count("discount_redemptions", [
						{ field: "discount_id", value: discount.id },
						{ field: "customer_id", value: redemption.customer_id },
					]);

					if (customerRedemptions >= discount.max_uses_per_customer) {
						throw new Error(
							"Customer has reached maximum uses for this discount",
						);
					}
				}

				const response = await create("discount_redemptions", {
					discount_id: redemption.discount_id,
					customer_id: redemption.customer_id,
					invoice_id: redemption.invoice_id ?? null,
					subscription_id: redemption.subscription_id ?? null,
					discount_amount: redemption.discount_amount,
				});

				return discountRedemptionResponse(response);
			});
		},

		findDiscountRedemptionById: async (redemptionId) => {
			const response = await findOne("discount_redemptions", [
				{ field: "id", value: redemptionId },
			]);
			if (!response) return null;
			return discountRedemptionResponse(response);
		},

		listDiscountRedemptions: async (
			limit?: number,
			starting_after?: string,
			ending_before?: string,
			where?: {
				discount_id?: string;
				customer_id?: string;
				invoice_id?: string;
				subscription_id?: string;
				discount_code_id?: string;
			},
		): Promise<AdapterList<DiscountRedemptionListResponse>> => {
			const filters: Where[] = [];
			if (where?.discount_code_id)
				filters.push({
					field: "discount_code_id",
					value: where.discount_code_id,
				});
			if (where?.discount_id)
				filters.push({ field: "discount_id", value: where.discount_id });
			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.invoice_id)
				filters.push({ field: "invoice_id", value: where.invoice_id });
			if (where?.subscription_id)
				filters.push({
					field: "subscription_id",
					value: where.subscription_id,
				});
			const { rows: data, hasMore } = await cursorPage(
				"discount_redemptions",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);
			return {
				object: "list",
				data: data.map((redemption) => discountRedemptionResponse(redemption)),
				has_more: hasMore,
			};
		},

		countDiscountRedemptions: async (discountId, customerId) => {
			const filters: Where[] = [{ field: "discount_id", value: discountId }];
			if (customerId) filters.push({ field: "customer_id", value: customerId });
			const response = await count("discount_redemptions", filters);
			return response;
		},

		createSubscription: async (
			subscription: SubscriptionCreateRequest,
		): Promise<SubscriptionResponse> => {
			return runWithTransaction(adapter, async () => {
				const now = currentClock().now();

				if (!subscription.items.length) {
					throw new Error("At least one item is required");
				}
				refuseRepeatedPrices(
					subscription.items.map((item) => stripPrefix(item.price_id)),
				);

				const priceMap = new Map<string, DbPrice>();
				const productMap = new Map<string, DbProduct>();
				let billingInterval: string | null = null;
				let billingIntervalCount: number | null = null;

				for (const item of subscription.items) {
					const price = await findOne("prices", [
						{ field: "id", value: item.price_id },
					]);

					if (!price) {
						throw new Error(`Price ${item.price_id} not found`);
					}

					const availability = priceAvailability(price);
					if (availability === "archived") {
						throw new Error(`Price ${item.price_id} is archived`);
					}

					if (availability === "inactive") {
						throw new Error(`Price ${item.price_id} is not active`);
					}

					if (!["RECURRING", "METERED"].includes(price.type)) {
						throw new Error(
							`Price ${item.price_id} has no recurring billing cadence. ` +
								`Use checkout sessions with mode 'payment' or payment intents for one-time purchases.`,
						);
					}

					if (!price.billing_interval) {
						throw new Error(
							`Recurring price ${item.price_id} is missing billing_interval`,
						);
					}

					if (billingInterval === null) {
						billingInterval = price.billing_interval;
						billingIntervalCount = price.billing_interval_count ?? 1;
					} else if (
						price.billing_interval !== billingInterval ||
						(price.billing_interval_count ?? 1) !== billingIntervalCount
					) {
						throw new Error(
							`All subscription items must have the same billing interval. ` +
								`Expected ${billingInterval} every ${billingIntervalCount}, ` +
								`but price ${item.price_id} has ${price.billing_interval} every ${price.billing_interval_count ?? 1}`,
						);
					}

					priceMap.set(item.price_id, price);

					if (!productMap.has(price.product_id)) {
						const product = await findOne("products", [
							{ field: "id", value: price.product_id },
							{ field: "deleted", value: false },
						]);
						if (product) {
							productMap.set(price.product_id, product);
						}
					}
				}

				const customer = await findOne("customers", [
					{ field: "id", value: subscription.customer_id },
				]);

				if (!customer) {
					throw new Error(`Customer ${subscription.customer_id} not found`);
				}

				const meterIds = [
					...new Set(
						[...priceMap.values()].flatMap((price) =>
							price.meter_id ? [price.meter_id] : [],
						),
					),
				];
				await refuseIncompleteTierSets([...priceMap.values()]);
				await billingThresholds.refuseUnsupportedBilledPrices(
					subscription.billing_thresholds?.amount_gte ?? null,
					priceMap.values(),
				);
				await refuseSharedMeterSubscription(
					customer.id,
					null,
					meterIds,
					meterIds,
				);

				const effectivePaymentMethodId =
					subscription.payment_method_id ?? customer.payment_method_id ?? null;

				if (effectivePaymentMethodId) {
					const paymentMethod = await findOne("payment_methods", [
						{ field: "id", value: effectivePaymentMethodId },
						{ field: "deleted", value: false },
					]);

					if (!paymentMethod) {
						throw new Error(
							`Payment method ${effectivePaymentMethodId} not found`,
						);
					}

					if (
						stripPrefix(paymentMethod.customer_id ?? "") !==
						stripPrefix(subscription.customer_id)
					) {
						throw new Error(
							`Payment method ${effectivePaymentMethodId} does not belong to customer ${subscription.customer_id}`,
						);
					}
				}

				if (
					subscription.collection_method === "SEND_INVOICE" &&
					!subscription.days_until_due
				) {
					throw new Error(
						"days_until_due is required when collection_method is SEND_INVOICE",
					);
				}

				const trialDays =
					subscription.trial_period_days ??
					longestTrialPeriodDays(
						subscription.items.map((item) => priceMap.get(item.price_id)!),
					);

				const zone = resolveBillingTimeZone({
					customerTimeZone: customer.time_zone,
					defaultTimeZone: defaultBillingTimeZone,
				});

				const trialEnd =
					subscription.trial_end !== undefined
						? new Date(subscription.trial_end * 1000)
						: trialDays
							? addZonedDays(now, trialDays, zone)
							: null;
				if (trialEnd && trialEnd.getTime() <= now.getTime()) {
					throw new CodedError(
						`trial_end ${subscription.trial_end} is not in the future`,
						"TRIAL_END_IN_PAST",
					);
				}

				if (
					subscription.collection_method === "CHARGE_AUTOMATICALLY" &&
					!effectivePaymentMethodId &&
					!trialEnd
				) {
					throw new Error(
						"payment_method_id is required when collection_method is CHARGE_AUTOMATICALLY",
					);
				}

				const periodStart = now;
				const periodEnd =
					trialEnd ??
					addBillingPeriods(
						periodStart,
						billingInterval,
						billingIntervalCount!,
						zone,
					);

				let initialStatus: SubscriptionStatus;
				if (trialEnd) {
					initialStatus = SubscriptionStatus.TRIALING;
				} else if (subscription.collection_method === "SEND_INVOICE") {
					initialStatus = SubscriptionStatus.ACTIVE;
				} else {
					initialStatus = SubscriptionStatus.INCOMPLETE;
				}

				const subscriptionTimestamps = createTimestampPair();
				let sub = await create("subscriptions", {
					customer_id: subscription.customer_id,
					test_clock_id: customer.test_clock_id,
					payment_method_id: effectivePaymentMethodId,
					discount_id: requestedDiscountIds(subscription)?.[0] ?? null,
					additional_discount_ids: additionalDiscountIdsColumn(
						requestedDiscountIds(subscription)?.slice(1) ?? [],
					),
					status: initialStatus,
					current_period_start: now,
					current_period_end: periodEnd,
					billing_cycle_anchor: trialEnd ?? periodStart,
					billing_time_zone: zone,
					trial_start: trialEnd ? now : null,
					trial_end: trialEnd,
					cancel_at_period_end: subscription.cancel_at_period_end ?? false,
					cancel_at: subscription.cancel_at_period_end ? periodEnd : null,
					collection_method: subscription.collection_method as CollectionMethod,
					days_until_due: subscription.days_until_due ?? null,
					trial_missing_payment_method:
						(subscription.trial_settings?.end_behavior
							.missing_payment_method as TrialMissingPaymentMethod) ??
						TrialMissingPaymentMethod.CREATE_INVOICE,
					metadata: subscription.metadata ?? {},
					dunning: subscription.dunning ?? null,
					...subscriptionTimestamps,
				});

				const items: DbSubscriptionItem[] = [];
				for (const item of subscription.items) {
					const itemTimestamps = createTimestampPair();
					const created = await create("subscription_items", {
						subscription_id: sub.id,
						price_id: item.price_id,
						meter_id: priceMap.get(item.price_id)?.meter_id ?? null,
						quantity: item.quantity,
						metadata: item.metadata ?? {},
						...itemTimestamps,
					});

					items.push({
						id: created.id,
						subscription_id: created.subscription_id,
						price_id: created.price_id,
						quantity: created.quantity,
						metadata: created.metadata as Metadata,
						meter_id: created.meter_id,
						created_at: created.created_at,
						updated_at: created.updated_at,
					});
				}

				if (!trialEnd) {
					const pricingLines: InvoicePricingLine[] = [];
					for (const item of subscription.items) {
						const price = priceMap.get(item.price_id)!;
						pricingLines.push({
							amount:
								price.type === "METERED"
									? 0
									: (await licensedLineAmount(price, item.quantity)).amount,
							taxRate: productTaxPercent(productMap.get(price.product_id)),
							discountable: true,
							taxSubject: invoiceLineTaxSubject(price),
						});
					}
					const resolvedDiscount = await resolveInvoiceDiscounts(
						sub,
						now,
						pricingLines,
						subscription.items.map((item) => priceMap.get(item.price_id)),
					);
					const pricing = priceInvoiceLines(
						resolvedDiscount?.lines ?? pricingLines,
						0,
						invoiceLineTax(subscription.customer_id),
					);
					const total = pricing.total;

					const invoiceTimestamps = createTimestampPair();
					const invoice = await create("invoices", {
						customer_id: subscription.customer_id,
						test_clock_id: customer.test_clock_id,
						subscription_id: sub.id,
						payment_method_id: effectivePaymentMethodId,
						status: InvoiceStatus.DRAFT,
						...checkedInvoiceTotals({
							subtotal: pricing.subtotal,
							tax: pricing.tax,
							discount: pricing.discount,
							total,
							amount_due: total,
						}),
						amount_paid: 0,
						period_start: now,
						period_end: periodEnd,
						due_date:
							subscription.collection_method === "SEND_INVOICE"
								? new Date(
										now.getTime() +
											(subscription.days_until_due ?? 30) * 24 * 60 * 60 * 1000,
									)
								: null,
						collection_method:
							subscription.collection_method as CollectionMethod,
						auto_advance: true,
						attempt_count: 0,
						customer_name: `${customer.first_name}${customer.last_name ? ` ${customer.last_name}` : ""}`,
						customer_email: customer.email,
						customer_phone: customer.phone_number,
						metadata: {},
						...invoiceTimestamps,
					});

					for (const [index, item] of subscription.items.entries()) {
						const price = priceMap.get(item.price_id)!;
						const product = productMap.get(price.product_id);

						await create("invoice_line_items", {
							invoice_id: invoice.id,
							subscription_item_id: items.find(
								(i) => i.price_id === stripPrefix(item.price_id),
							)?.id,
							price_id: item.price_id,
							discount_id: resolvedDiscount?.lineDiscountIds[index] ?? null,
							description: product?.name
								? `${product.name} (${billingInterval!.toLowerCase()}ly)`
								: `Subscription item`,
							quantity: item.quantity,
							unit_amount: price.unit_amount ?? 0,
							amount: pricing.lines[index]!.amount,
							discount_amount: pricing.lines[index]!.discount_amount,
							tax_amount: pricing.lines[index]!.tax_amount,
							period_start: now,
							period_end: periodEnd,
							metadata: {},
						});
					}

					for (const applied of resolvedDiscount?.applied ?? []) {
						if (!applied.firstApplication) continue;
						await create("discount_redemptions", {
							discount_id: applied.discount.id,
							customer_id: subscription.customer_id,
							subscription_id: sub.id,
							invoice_id: invoice.id,
							discount_amount: applied.amount,
						});
					}

					const chargeable =
						subscription.collection_method === "CHARGE_AUTOMATICALLY" &&
						total > 0
							? ((await roundInvoiceDownToWholeShilling(invoice.id))
									?.amount_due ?? total)
							: total;
					if (
						subscription.collection_method === "CHARGE_AUTOMATICALLY" &&
						chargeable > 0
					) {
						const paymentMethod = await findOne("payment_methods", [
							{ field: "id", value: effectivePaymentMethodId! },
						]);

						refuseAmountAboveMpesaLimit(chargeable);
						const paymentIntentTimestamps = createTimestampPair();
						await create("payment_intents", {
							customer_id: subscription.customer_id,
							test_clock_id: customer.test_clock_id,
							amount: chargeable,
							phone_number: paymentMethod!.phone_number,
							payment_provider: paymentMethod!.payment_provider,
							status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
							subscription_id: sub.id,
							invoice_id: invoice.id,
							description: `Subscription ${sub.id}`,
							metadata: {},
							...paymentIntentTimestamps,
						});
					} else if (sub.status === SubscriptionStatus.INCOMPLETE) {
						sub =
							(await update(
								"subscriptions",
								[
									{ field: "id", value: sub.id },
									{
										field: "status",
										value: SUBSCRIPTION_PAYMENT_SUCCEEDED_SOURCES,
										operator: "in",
									},
								],
								{
									status: transitionSubscription(sub.status, {
										type: "PAYMENT_SUCCEEDED",
									}),
								},
							)) ?? sub;
					}
				}

				const prices = [...priceMap.values()];
				return subscriptionResponse(sub, items, prices);
			});
		},

		lockSubscription,

		findSubscriptionById: async (subscriptionId) => {
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!subscription) return null;

			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(items.map((i) => i.price_id))];
			const allPrices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const priceMap = new Map(allPrices.map((p) => [p.id, p]));
			const prices = [...priceMap.values()];
			return subscriptionResponse(subscription, items, prices);
		},

		updateSubscription: async (
			subscriptionId: string,
			data: SubscriptionUpdateRequest,
		): Promise<SubscriptionResponse> => {
			return runWithTransaction(adapter, async () => {
				await lockModifiableSubscription(subscriptionId);
				const current = await findOne("subscriptions", [
					{ field: "id", value: subscriptionId },
				]);
				if (!current) {
					throw new Error("Subscription not found");
				}
				if (
					data.collection_method === "SEND_INVOICE" &&
					!data.days_until_due &&
					!current.days_until_due
				) {
					throw new Error(
						"days_until_due required when collection_method is SEND_INVOICE",
					);
				}
				const trialEnd =
					data.trial_end === undefined
						? undefined
						: data.trial_end === "now"
							? now()
							: new Date(data.trial_end * 1000);
				if (trialEnd !== undefined) {
					if (current.status !== SubscriptionStatus.TRIALING) {
						throw new CodedError(
							`Subscription ${addPrefix("subscriptions", subscriptionId)} is ${current.status}; trial_end changes only while it is TRIALING`,
							"SUBSCRIPTION_NOT_TRIALING",
						);
					}
					if (
						data.trial_end !== "now" &&
						trialEnd.getTime() <= now().getTime()
					) {
						throw new CodedError(
							`trial_end ${data.trial_end} is not in the future; send "now" to end the trial at once`,
							"TRIAL_END_IN_PAST",
						);
					}
				}

				const existingItems = await findMany(
					"subscription_items",
					[
						{ field: "subscription_id", value: subscriptionId },
						{ field: "ended_at", value: null },
					],
					data.items ? { lock: "update" } : undefined,
				);
				const existingPriceIds = [
					...new Set(existingItems.map((item) => item.price_id)),
				];
				const existingPrices = existingPriceIds.length
					? await findMany("prices", [
							{ field: "id", value: existingPriceIds, operator: "in" },
						])
					: [];
				const existingPriceMap = new Map(
					existingPrices.map((price) => [price.id, price]),
				);

				const effectiveCollectionMethod =
					data.collection_method ?? current.collection_method;
				const effectivePaymentMethodId =
					data.payment_method_id ?? current.payment_method_id;

				if (
					(data.payment_method_id !== undefined ||
						data.collection_method !== undefined ||
						data.items !== undefined) &&
					effectiveCollectionMethod === CollectionMethod.CHARGE_AUTOMATICALLY &&
					!effectivePaymentMethodId &&
					current.status !== SubscriptionStatus.TRIALING
				) {
					throw new Error(
						"payment_method_id is required when collection_method is CHARGE_AUTOMATICALLY",
					);
				}

				let nextItems = existingItems;
				let nextPrices: DbPrice[] = [];
				let intervalChanged = false;
				let billedUsageBefore = false;
				const changedAt = now();

				if (data.items) {
					if (!data.items.length) {
						throw new Error("At least one item is required");
					}
					refuseRepeatedPrices(
						data.items.map((item) => stripPrefix(item.price_id)),
					);

					const currentReferenceItem = existingItems[0];
					const currentReferencePrice = currentReferenceItem
						? (existingPriceMap.get(currentReferenceItem.price_id) ?? null)
						: null;

					let billingInterval: string | null = null;
					let billingIntervalCount: number | null = null;
					const priceMap = new Map<string, DbPrice>();

					for (const item of data.items) {
						const price = await findOne("prices", [
							{ field: "id", value: item.price_id },
						]);

						if (!price) {
							throw new Error(`Price ${item.price_id} not found`);
						}

						const availability = priceAvailability(price);
						if (availability === "archived") {
							throw new Error(`Price ${item.price_id} is archived`);
						}

						if (availability === "inactive") {
							throw new Error(`Price ${item.price_id} is not active`);
						}

						if (!["RECURRING", "METERED"].includes(price.type)) {
							throw new Error(
								`Price ${item.price_id} has no recurring billing cadence. Subscriptions require recurring or metered prices.`,
							);
						}

						if (!price.billing_interval) {
							throw new Error(
								`Recurring price ${item.price_id} is missing billing_interval`,
							);
						}

						if (billingInterval === null) {
							billingInterval = price.billing_interval;
							billingIntervalCount = price.billing_interval_count ?? 1;
						} else if (
							price.billing_interval !== billingInterval ||
							(price.billing_interval_count ?? 1) !== billingIntervalCount
						) {
							throw new Error(
								`All subscription items must have the same billing interval. ` +
									`Expected ${billingInterval} every ${billingIntervalCount}, ` +
									`but price ${item.price_id} has ${price.billing_interval} every ${price.billing_interval_count ?? 1}`,
							);
						}

						priceMap.set(item.price_id, price);
					}

					const unmatched = [...existingItems];
					const kept = data.items.map((item) => {
						const priceId = priceMap.get(item.price_id)?.id;
						const index = unmatched.findIndex(
							(existing) => existing.price_id === priceId,
						);
						return index === -1 ? null : unmatched.splice(index, 1)[0]!;
					});

					await refuseIncompleteTierSets(
						data.items.flatMap((item, index) => {
							const price = priceMap.get(item.price_id);
							return !kept[index] && price ? [price] : [];
						}),
					);
					await refuseSharedMeterSubscription(
						current.customer_id,
						current.id,
						[
							...new Set(
								[...priceMap.values()].flatMap((price) =>
									price.meter_id ? [price.meter_id] : [],
								),
							),
						],
						[
							...new Set(
								data.items.flatMap((item, index) => {
									const meterId = priceMap.get(item.price_id)?.meter_id;
									return !kept[index] && meterId ? [meterId] : [];
								}),
							),
						],
					);

					billedUsageBefore = existingItems.some((item) => {
						const price = existingPriceMap.get(item.price_id);
						return (
							price?.type === "METERED" ||
							price?.model === "TIERED" ||
							price?.model === "VOLUME"
						);
					});
					const endedAt = changedAt;
					for (const item of unmatched) {
						await endOrRemoveSubscriptionItem(item, endedAt);
					}

					const replacedItems: DbSubscriptionItem[] = [];
					for (const [index, item] of data.items.entries()) {
						const existing = kept[index];
						if (existing) {
							const assigned = await count("subscription_seats", [
								{ field: "subscription_item_id", value: existing.id },
								{ field: "status", value: SeatStatus.ASSIGNED },
							]);
							if (assigned > item.quantity) {
								throw new ApiError(
									`Quantity ${item.quantity} is below the ${assigned} seats assigned to this subscription item`,
									"SEAT_QUANTITY_BELOW_ASSIGNED",
									409,
								);
							}
						}
						const saved = existing
							? await update(
									"subscription_items",
									[{ field: "id", value: existing.id }],
									{
										quantity: item.quantity,
										...(item.metadata !== undefined && {
											metadata: item.metadata,
										}),
										updated_at: realClock.now(),
									},
								)
							: await create("subscription_items", {
									subscription_id: subscriptionId,
									price_id: item.price_id,
									meter_id: priceMap.get(item.price_id)?.meter_id ?? null,
									quantity: item.quantity,
									metadata: item.metadata ?? {},
									...createTimestampPair(),
								});
						if (!saved) {
							throw new Error(`Subscription item ${existing?.id} not found`);
						}

						replacedItems.push({
							id: saved.id,
							subscription_id: saved.subscription_id,
							price_id: saved.price_id,
							quantity: saved.quantity,
							metadata: saved.metadata as Metadata,
							meter_id: saved.meter_id,
							created_at: saved.created_at,
							updated_at: saved.updated_at,
						});
					}

					nextItems = replacedItems;
					nextPrices = [...priceMap.values()];
					intervalChanged =
						currentReferencePrice !== null &&
						(billingInterval !== currentReferencePrice.billing_interval ||
							billingIntervalCount !==
								(currentReferencePrice.billing_interval_count ?? 1));
				}

				const startsNewPeriod =
					intervalChanged && current.status === SubscriptionStatus.ACTIVE;
				if (
					intervalChanged &&
					((current.cancel_at && data.cancel_at_period_end !== false) ||
						data.cancel_at_period_end === true)
				) {
					throw new CodedError(
						"The subscription has a scheduled cancellation; remove it with cancel_at_period_end: false before switching the billing interval",
						"SUBSCRIPTION_CANCELLATION_SCHEDULED",
					);
				}
				const newInterval = nextPrices[0];
				if (startsNewPeriod) {
					if (current.current_period_end <= changedAt) {
						throw new ApiError(
							`Subscription ${addPrefix("subscriptions", current.id)} reached the end of its current period and has not renewed yet, so its billing interval cannot change until it renews`,
							"SUBSCRIPTION_PERIOD_PENDING_RENEWAL",
							409,
							{ subscription_id: addPrefix("subscriptions", current.id) },
						);
					}
					if (current.usage_invoice_due_at) {
						throw new ApiError(
							`The usage of the period before the last billing interval switch is billed at ${Math.floor(current.usage_invoice_due_at.getTime() / 1000)}; switch the billing interval again after that`,
							"SUBSCRIPTION_USAGE_INVOICE_PENDING",
							409,
						);
					}
					await lockCustomer(current.customer_id);
					const periodInvoices = await findCurrentPeriodInvoices(current);
					const periodInvoiceList = [
						...(periodInvoices.base ? [periodInvoices.base] : []),
						...periodInvoices.prorations,
					];
					if (
						periodInvoices.base?.status !== InvoiceStatus.PAID ||
						periodInvoices.prorations.some(
							(invoice) => invoice.status !== InvoiceStatus.PAID,
						)
					) {
						throw new ApiError(
							"The current period has an invoice that is not paid; collect, void or mark it uncollectible before switching the billing interval",
							"SUBSCRIPTION_PERIOD_NOT_PAID",
							409,
						);
					}
					for (const invoice of [...periodInvoiceList].sort((a, b) =>
						a.id.localeCompare(b.id),
					)) {
						await lockInvoice(invoice.id);
					}
					const intentIds = [
						...new Set(
							periodInvoiceList.flatMap((invoice) =>
								invoice.payment_intent_id ? [invoice.payment_intent_id] : [],
							),
						),
					].sort();
					if (intentIds.length > 0) {
						await findMany(
							"payment_intents",
							[{ field: "id", value: intentIds, operator: "in" }],
							{ lock: "update", sortBy: { field: "id", direction: "asc" } },
						);
					}
					if (
						data.proration_behavior &&
						data.proration_behavior !== ProrationBehavior.NONE
					) {
						const unused = (
							await prorateSubscriptionItems(
								current,
								{ items: existingItems, priceMap: existingPriceMap },
								null,
							)
						).pricing;
						const credit = unused.total < 0 ? -unused.total : 0;
						let paidForPeriod = 0;
						for (const invoice of credit > 0 ? periodInvoiceList : []) {
							paidForPeriod += await netPaidOnInvoice(invoice);
						}
						const credited = Math.min(credit, paidForPeriod);
						if (credited > 0) {
							const creditTax =
								credited === credit
									? -unused.tax
									: roundHalfAwayFromZero((-unused.tax * credited) / credit);
							await adjustPendingProration(
								subscriptionId,
								-(credited - creditTax),
								-creditTax,
							);
						}
					}
				}

				if (data.items !== undefined || data.billing_thresholds !== undefined) {
					await billingThresholds.refuseUnsupportedBilledPrices(
						data.billing_thresholds === undefined
							? current.billing_threshold_amount_gte
							: (data.billing_thresholds?.amount_gte ?? null),
						data.items ? nextPrices : existingPrices,
					);
				}

				const updated = await update(
					"subscriptions",
					[{ field: "id", value: subscriptionId }],
					{
						...(data.payment_method_id !== undefined && {
							payment_method_id: data.payment_method_id,
						}),
						...(requestedDiscountIds(data) !== undefined && {
							discount_id: requestedDiscountIds(data)?.[0] ?? null,
							additional_discount_ids: additionalDiscountIdsColumn(
								requestedDiscountIds(data)?.slice(1) ?? [],
							),
						}),
						...(data.cancel_at_period_end !== undefined && {
							cancel_at_period_end: data.cancel_at_period_end,
						}),
						...(data.cancel_at_period_end === true && {
							canceled_at: now(),
							cancel_at: current.current_period_end,
						}),
						...(data.cancel_at_period_end === false && {
							canceled_at: null,
							cancel_at: null,
						}),
						...(data.collection_method !== undefined && {
							collection_method: data.collection_method as CollectionMethod,
						}),
						...(data.days_until_due !== undefined && {
							days_until_due: data.days_until_due,
						}),
						...(data.billing_thresholds !== undefined && {
							billing_threshold_amount_gte:
								data.billing_thresholds?.amount_gte ?? null,
						}),
						...(data.metadata !== undefined && { metadata: data.metadata }),
						...(data.dunning !== undefined && { dunning: data.dunning }),
						...(trialEnd !== undefined && {
							trial_end: trialEnd,
							current_period_end: trialEnd,
							billing_cycle_anchor: trialEnd,
							trial_reminder_sent_for: null,
							...((data.cancel_at_period_end ??
								current.cancel_at_period_end) && {
								cancel_at: trialEnd,
							}),
						}),
						...(data.trial_settings !== undefined && {
							trial_missing_payment_method: data.trial_settings.end_behavior
								.missing_payment_method as TrialMissingPaymentMethod,
						}),
						...(data.items !== undefined && { updated_at: realClock.now() }),
						...(startsNewPeriod &&
							newInterval && {
								current_period_start: changedAt,
								current_period_end: addBillingPeriods(
									changedAt,
									newInterval.billing_interval,
									newInterval.billing_interval_count ?? 1,
									current.billing_time_zone,
								),
								billing_cycle_anchor: changedAt,
							}),
						...(intervalChanged &&
							!startsNewPeriod && {
								billing_cycle_anchor: current.current_period_end,
							}),
					},
				);

				if (!updated) {
					throw new Error("Subscription not found");
				}

				if (nextPrices.length === 0) {
					const priceIds = nextItems.map((item) => item.price_id);
					nextPrices = priceIds.length
						? await findMany("prices", [
								{ field: "id", operator: "in", value: priceIds },
							])
						: [];
				}

				if (startsNewPeriod) {
					if (billedUsageBefore) {
						await update(
							"subscriptions",
							[{ field: "id", value: subscriptionId }],
							{
								usage_invoice_due_at: new Date(
									changedAt.getTime() + finalizationGraceMs,
								),
								usage_period_start: current.current_period_start,
								usage_period_end: changedAt,
							},
						);
					}
					await createSubscriptionPeriodInvoice(subscriptionId, null);
				}

				if (
					data.items &&
					!intervalChanged &&
					current.status === SubscriptionStatus.ACTIVE &&
					data.proration_behavior &&
					data.proration_behavior !== ProrationBehavior.NONE
				) {
					const pendingProrationAdjustment = await applyItemsProration(
						current,
						{ items: existingItems, priceMap: existingPriceMap },
						{
							items: nextItems,
							priceMap: new Map(nextPrices.map((price) => [price.id, price])),
						},
						{
							prorationBehavior: data.proration_behavior,
							paymentMethodId: effectivePaymentMethodId ?? null,
							collectionMethod: effectiveCollectionMethod,
							daysUntilDue: updated.days_until_due,
						},
						updated,
					);
					if (pendingProrationAdjustment !== null) {
						updated.pending_proration_adjustment = pendingProrationAdjustment;
					}
				}

				return subscriptionResponse(updated, nextItems, nextPrices);
			});
		},

		cancelSubscription: async (
			subscriptionId: string,
			data?: Omit<SubscriptionCancelRequest, "refund"> & {
				refund?: boolean;
				cancel_at?: number;
				end_at_period_end?: boolean;
				defer_final_invoice?: boolean;
			},
			writer?: { apiVersion: string; requestId?: string | null },
		) => {
			const current = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!current) throw new Error(`Subscription ${subscriptionId} not found`);
			if (
				!data?.cancel_at_period_end &&
				!data?.cancel_at &&
				current.status !== SubscriptionStatus.TRIALING &&
				current.status !== SubscriptionStatus.INCOMPLETE
			) {
				await requireDatabaseTransaction(adapter);
			}

			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);

			const priceIds = items.map((i) => i.price_id);
			const prices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", operator: "in", value: priceIds },
						])
					: [];

			const cancelPricing =
				!data?.cancel_at_period_end &&
				data?.prorate &&
				current.status !== SubscriptionStatus.TRIALING &&
				current.status !== SubscriptionStatus.INCOMPLETE
					? (
							await prorateSubscriptionItems(
								current,
								{
									items,
									priceMap: new Map(prices.map((price) => [price.id, price])),
								},
								null,
							)
						).pricing
					: null;
			const cancelCredit =
				cancelPricing && cancelPricing.total < 0
					? { net: -cancelPricing.subtotal, tax: -cancelPricing.tax }
					: { net: 0, tax: 0 };
			const requestedCredit = cancelCredit.net + cancelCredit.tax;
			const periodInvoices =
				requestedCredit > 0 ? await findCurrentPeriodInvoices(current) : null;
			const periodInvoice = periodInvoices?.base ?? null;
			const creditDraft =
				periodInvoice?.status === InvoiceStatus.DRAFT &&
				periodInvoice.auto_advance
					? periodInvoice
					: null;
			let paidForPeriod = 0;
			if (periodInvoices) {
				if (
					periodInvoices.prorations.some(
						(invoice) => invoice.status !== InvoiceStatus.PAID,
					)
				) {
					throw new CodedError(
						PRORATION_CREDIT_NOT_SUPPORTED_MESSAGE,
						"PRORATION_CREDIT_NOT_SUPPORTED",
					);
				}
				for (const invoice of [
					...(periodInvoice?.status === InvoiceStatus.PAID
						? [periodInvoice]
						: []),
					...periodInvoices.prorations,
				]) {
					paidForPeriod += await netPaidOnInvoice(invoice);
				}
			}
			if (
				requestedCredit > 0 &&
				!creditDraft &&
				(periodInvoice?.status !== InvoiceStatus.PAID || paidForPeriod <= 0)
			) {
				throw new CodedError(
					PRORATION_CREDIT_NOT_SUPPORTED_MESSAGE,
					"PRORATION_CREDIT_NOT_SUPPORTED",
				);
			}
			if (
				data?.refund &&
				(requestedCredit <= 0 || creditDraft !== null || paidForPeriod <= 0)
			) {
				throw prorationRefundNotAvailable();
			}

			let result: DbSubscription | null;

			const scheduledCancelStatus = {
				field: "status",
				value: SCHEDULED_CANCEL_SOURCES,
				operator: "in" as const,
			};

			if (data?.cancel_at_period_end) {
				result = await update(
					"subscriptions",
					[{ field: "id", value: subscriptionId }, scheduledCancelStatus],
					{
						canceled_at: now(),
						cancel_at_period_end: true,
						cancel_at: current.current_period_end,
					},
				);
				if (!result) return null;
			} else if (data?.cancel_at) {
				result = await update(
					"subscriptions",
					[{ field: "id", value: subscriptionId }, scheduledCancelStatus],
					{
						canceled_at: now(),
						cancel_at: new Date(data.cancel_at * 1000),
					},
				);
				if (!result) return null;
			} else {
				const canceledAt = now();
				const endsAtPeriodEnd =
					current.current_period_end <= canceledAt &&
					(data?.end_at_period_end === true ||
						(current.status === SubscriptionStatus.ACTIVE &&
							canceledAt.getTime() <
								current.current_period_end.getTime() + finalizationGraceMs));
				const endedAt = endsAtPeriodEnd
					? current.current_period_end
					: canceledAt;
				result = await update(
					"subscriptions",
					[
						{ field: "id", value: subscriptionId },
						{
							field: "status",
							value: SUBSCRIPTION_CANCEL_SOURCES,
							operator: "in",
						},
						...(endsAtPeriodEnd
							? periodEndMatches(current.current_period_end)
							: []),
					],
					{
						canceled_at: data?.end_at_period_end
							? (current.canceled_at ?? endedAt)
							: canceledAt,
						status: SubscriptionStatus.CANCELED,
						ended_at: endedAt,
					},
				);
				if (!result) return null;
				if (
					!creditDraft &&
					result.pending_proration_adjustment + result.pending_proration_tax < 0
				) {
					const credited = await creditPendingInvoice(
						subscriptionId,
						{
							net: -result.pending_proration_adjustment,
							tax: -result.pending_proration_tax,
						},
						{
							description: "Proration credit",
							period_start: current.current_period_start,
							period_end: endedAt,
							metadata: {
								proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
							},
						},
					);
					if (credited) {
						await adjustPendingProration(
							subscriptionId,
							credited.appliedNet,
							credited.appliedTax,
						);
					}
				}
				await updateMany(
					"invoices",
					[
						{ field: "subscription_id", value: subscriptionId },
						{
							field: "status",
							value: [InvoiceStatus.DRAFT, InvoiceStatus.OPEN],
							operator: "in",
						},
						{ field: "auto_advance", value: true },
						...(creditDraft
							? [
									{
										field: "id",
										value: creditDraft.id,
										operator: "ne" as const,
									},
								]
							: []),
					],
					{ auto_advance: false },
				);
			}

			let prorationCredit: SubscriptionProrationCredit | null = null;
			let prorationRefund: SubscriptionProrationRefund | null = null;

			let balanceEffects: CustomerBalanceEffectsInput | null = null;

			if (
				result.ended_at &&
				current.status !== SubscriptionStatus.TRIALING &&
				current.status !== SubscriptionStatus.INCOMPLETE
			) {
				await lockOpenInvoicesForBalance(internalAdapter, adapter, {
					customerId: current.customer_id,
					subscriptionId,
				});
				let creditedOnClosing = 0;
				if (creditDraft) {
					const credited = await creditDraftInvoice(
						creditDraft.id,
						cancelCredit,
						{
							description: "Cancellation proration credit",
							period_start: current.current_period_start,
							period_end: current.current_period_end,
							metadata: { cancel_proration: true },
						},
					);
					if (!credited || credited.applied < requestedCredit) {
						throw new CodedError(
							PRORATION_CREDIT_NOT_SUPPORTED_MESSAGE,
							"PRORATION_CREDIT_NOT_SUPPORTED",
						);
					}
					prorationCredit = {
						invoice_id: addPrefix("invoices", credited.invoice.id),
						invoice_number: credited.invoice.number,
						amount: credited.applied,
						currency: credited.invoice.currency,
					};
				} else if (requestedCredit > 0) {
					const owed = Math.min(requestedCredit, paidForPeriod);
					let refunded = 0;
					if (data?.refund && periodInvoices) {
						await findMany(
							"customer_meter_credit_balances",
							[{ field: "customer_id", value: current.customer_id }],
							{
								lock: "update",
								sortBy: { field: "meter_id", direction: "asc" },
							},
						);
						prorationRefund = await refundUnusedPeriod(
							current,
							[
								...(periodInvoice?.status === InvoiceStatus.PAID
									? [periodInvoice]
									: []),
								...periodInvoices.prorations,
							],
							owed,
						);
						refunded = prorationRefund.amount;
					}
					creditedOnClosing = owed - refunded;
					const closingTax =
						creditedOnClosing === requestedCredit
							? cancelCredit.tax
							: roundHalfAwayFromZero(
									(cancelCredit.tax * creditedOnClosing) / requestedCredit,
								);
					if (creditedOnClosing > 0) {
						await adjustPendingProration(
							subscriptionId,
							-(creditedOnClosing - closingTax),
							-closingTax,
						);
					}
				}
				const finalInvoiceDueAt = new Date(
					result.ended_at.getTime() + finalizationGraceMs,
				);
				const deferred =
					data?.defer_final_invoice === true &&
					creditedOnClosing === 0 &&
					finalInvoiceDueAt > now() &&
					(await subscriptionsBillingUsage([current])).has(subscriptionId);
				if (deferred) {
					result =
						(await update(
							"subscriptions",
							[{ field: "id", value: subscriptionId }],
							{ final_invoice_due_at: finalInvoiceDueAt },
						)) ?? result;
				} else {
					const closed = await createSubscriptionPeriodInvoice(
						subscriptionId,
						undefined,
						{
							endedAt: result.ended_at,
							usageEnd: billedUsageEnd(result) ?? result.ended_at,
						},
						writer,
					);
					balanceEffects = closed.balanceEffects;
					const closingInvoice = closed.invoice;
					if (creditedOnClosing > 0 && closingInvoice) {
						prorationCredit = {
							invoice_id: closingInvoice.id,
							invoice_number: closingInvoice.number,
							amount: creditedOnClosing,
							currency: closingInvoice.currency,
						};
					}
					result =
						(await findOne("subscriptions", [
							{ field: "id", value: subscriptionId },
						])) ?? result;
				}
			}

			return {
				...subscriptionResponse(result, items, prices),
				proration_credit: prorationCredit,
				proration_refund: prorationRefund,
				balance_effects: balanceEffects,
			};
		},

		pauseSubscription: async (
			subscriptionId: string,
			data?: Pick<SubscriptionPauseRequest, "resumes_at">,
		) => {
			const current = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!current) return null;
			const pausedAt = now();
			const awaitingRenewal =
				current.status === SubscriptionStatus.ACTIVE &&
				current.current_period_end <= pausedAt;
			const result = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{
						field: "status",
						value: SUBSCRIPTION_PAUSE_SOURCES,
						operator: "in",
					},
					...periodEndMatches(current.current_period_end),
				],
				{
					status: SubscriptionStatus.PAUSED,
					paused_at: awaitingRenewal ? current.current_period_end : pausedAt,
					resumes_at: data?.resumes_at
						? new Date(data.resumes_at * 1000)
						: undefined,
				},
			);
			if (!result) return null;

			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);

			const priceIds = items.map((i) => i.price_id);
			const prices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", operator: "in", value: priceIds },
						])
					: [];

			return subscriptionResponse(result, items, prices);
		},

		resumeSubscription: async (
			subscriptionId: string,
			data?: SubscriptionResumeRequest,
		) => {
			const current = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!current) throw new Error(`Subscription ${subscriptionId} not found`);

			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);

			const priceIds = items.map((i) => i.price_id);
			const prices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", operator: "in", value: priceIds },
						])
					: [];
			const priceMap = new Map(prices.map((price) => [price.id, price]));

			const now = currentClock().now();
			const firstPrice = items[0] ? priceMap.get(items[0].price_id) : undefined;
			const restartPeriod =
				current.current_period_end !== null &&
				current.current_period_end.getTime() <= now.getTime() &&
				!current.cancel_at_period_end &&
				firstPrice !== undefined;
			if (restartPeriod) await requireDatabaseTransaction(adapter);

			const resume = {
				type: "RESUME",
				trialRemaining:
					current.trial_end !== null &&
					current.trial_end.getTime() > now.getTime(),
			} as const;
			if (!canTransitionSubscription(current.status, resume)) return null;
			const result = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{
						field: "status",
						value: SUBSCRIPTION_RESUME_SOURCES,
						operator: "in",
					},
				],
				{
					status: transitionSubscription(current.status, resume),
					paused_at: null,
					resumes_at: null,
					...(restartPeriod && firstPrice
						? {
								current_period_start: now,
								current_period_end: addBillingPeriods(
									now,
									firstPrice.billing_interval,
									firstPrice.billing_interval_count ?? 1,
									current.billing_time_zone,
								),
								billing_cycle_anchor: now,
							}
						: {}),
				},
			);
			if (!result) return null;

			if (current.paused_at) {
				const pausedMs = now.getTime() - current.paused_at.getTime();
				const shift = (at: Date | null) =>
					at ? new Date(at.getTime() + pausedMs) : null;
				for (const invoice of await findMany("invoices", [
					{ field: "subscription_id", value: subscriptionId },
					{ field: "status", value: InvoiceStatus.OPEN },
					{ field: "collection_method", value: CollectionMethod.SEND_INVOICE },
				])) {
					await update(
						"invoices",
						[
							{ field: "id", value: invoice.id },
							{ field: "status", value: InvoiceStatus.OPEN },
						],
						{
							due_date: shift(invoice.due_date),
							next_payment_attempt: shift(invoice.next_payment_attempt),
						},
					);
				}
			}

			if (restartPeriod) {
				const periodWasTrial =
					current.trial_end !== null &&
					current.current_period_start !== null &&
					current.trial_end.getTime() > current.current_period_start.getTime();
				return {
					subscription: subscriptionResponse(result, items, prices),
					period_restarted: true,
					unbilled_usage_period: periodWasTrial
						? null
						: {
								start: current.current_period_start ?? now,
								end: now,
								creditCutoff: current.current_period_end,
							},
				};
			}

			const periodEndMs = current.current_period_end?.getTime() ?? null;
			const billedInvoices = await findMany("invoices", [
				{ field: "subscription_id", value: subscriptionId },
				{
					field: "status",
					value: [InvoiceStatus.DRAFT, InvoiceStatus.OPEN, InvoiceStatus.PAID],
					operator: "in",
				},
			]);
			const periodBilled =
				billedInvoices.some((invoice) => {
					const purpose = (invoice.metadata as Metadata | null)?.[
						SUBSCRIPTION_PRORATION_PURPOSE_KEY
					];
					if (!purpose) {
						return (
							invoice.period_start?.getTime() ===
							current.current_period_start?.getTime()
						);
					}
					return (
						purpose === SUBSCRIPTION_PRORATION_RESUME_PURPOSE &&
						invoice.period_end?.getTime() === periodEndMs
					);
				}) ||
				(periodEndMs !== null &&
					current.resume_prorated_period_end?.getTime() === periodEndMs);

			if (
				data?.proration_behavior &&
				data.proration_behavior !== ProrationBehavior.NONE &&
				!periodBilled &&
				!(
					current.trial_end !== null &&
					current.trial_end.getTime() > now.getTime()
				)
			) {
				const proration = await prorateSubscriptionItems(current, null, {
					items,
					priceMap,
				});
				const prorationAmount = proration.pricing.total;
				if (
					prorationAmount <= 0 ||
					data.proration_behavior === ProrationBehavior.CREATE_PRORATIONS
				) {
					await recordProrationRedemption(current, proration.redemptions, null);
				}

				if (prorationAmount > 0) {
					if (data.proration_behavior === ProrationBehavior.CREATE_PRORATIONS) {
						result.pending_proration_adjustment = await adjustPendingProration(
							subscriptionId,
							proration.pricing.subtotal,
							proration.pricing.tax,
						);
						await update(
							"subscriptions",
							[{ field: "id", value: subscriptionId }],
							{ resume_prorated_period_end: current.current_period_end },
						);
					} else {
						const customer = await findOne("customers", [
							{ field: "id", value: result.customer_id },
						]);
						if (!customer) {
							throw new Error(`Customer ${result.customer_id} not found`);
						}

						const invoiceTimestamps = createTimestampPair();
						const invoice = await create("invoices", {
							customer_id: result.customer_id,
							test_clock_id: customer.test_clock_id,
							subscription_id: subscriptionId,
							payment_method_id: result.payment_method_id,
							status: InvoiceStatus.DRAFT,
							...checkedInvoiceTotals({
								subtotal: proration.pricing.subtotal,
								tax: proration.pricing.tax,
								discount: 0,
								total: prorationAmount,
								amount_due: prorationAmount,
							}),
							amount_paid: 0,
							period_start: now,
							period_end: current.current_period_end,
							proration_purpose: SUBSCRIPTION_PRORATION_RESUME_PURPOSE,
							due_date:
								result.collection_method === CollectionMethod.SEND_INVOICE &&
								result.days_until_due
									? addDaysToDate(now, result.days_until_due)
									: null,
							collection_method: result.collection_method as CollectionMethod,
							auto_advance: true,
							attempt_count: 0,
							customer_name: `${customer.first_name}${customer.last_name ? ` ${customer.last_name}` : ""}`,
							customer_email: customer.email,
							customer_phone: customer.phone_number,
							description: "Proration adjustment on resume",
							metadata: {
								proration_behavior: data.proration_behavior,
								[SUBSCRIPTION_PRORATION_PURPOSE_KEY]:
									SUBSCRIPTION_PRORATION_RESUME_PURPOSE,
							},
							...invoiceTimestamps,
						});

						await createProrationLineItems(invoice.id, proration, {
							description: "Proration adjustment on resume",
							period_start: now,
							period_end: current.current_period_end,
							metadata: {
								proration_behavior: data.proration_behavior,
								[SUBSCRIPTION_PRORATION_PURPOSE_KEY]:
									SUBSCRIPTION_PRORATION_RESUME_PURPOSE,
							},
						});
						await recordProrationRedemption(
							current,
							proration.redemptions,
							invoice.id,
						);

						if (
							result.collection_method ===
								CollectionMethod.CHARGE_AUTOMATICALLY &&
							result.payment_method_id
						) {
							const paymentMethod = await findOne("payment_methods", [
								{ field: "id", value: result.payment_method_id },
							]);

							if (paymentMethod) {
								const chargeable =
									(await roundInvoiceDownToWholeShilling(invoice.id))
										?.amount_due ?? prorationAmount;
								refuseAmountAboveMpesaLimit(chargeable);
								if (chargeable > 0) {
									const paymentIntentTimestamps = createTimestampPair();
									const paymentIntent = await create("payment_intents", {
										customer_id: result.customer_id,
										test_clock_id: customer.test_clock_id,
										amount: chargeable,
										phone_number: paymentMethod.phone_number,
										payment_provider: paymentMethod.payment_provider,
										status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
										subscription_id: subscriptionId,
										invoice_id: invoice.id,
										description: `Proration adjustment for subscription ${subscriptionId}`,
										metadata: {},
										...paymentIntentTimestamps,
									});

									await update(
										"invoices",
										[{ field: "id", value: invoice.id }],
										{
											payment_intent_id: paymentIntent.id,
										},
									);
								}
							}
						}
					}
				}
			}

			return {
				subscription: subscriptionResponse(result, items, prices),
				period_restarted: false,
				unbilled_usage_period: null,
			};
		},

		advanceSubscriptionPeriod: async (
			subscriptionId: string,
			options?: {
				expectedStatuses?: SubscriptionStatus[];
				newStatus?: SubscriptionStatus;
				expectedPeriodEnd?: number;
			},
		) => {
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!subscription) {
				throw new Error(`Subscription ${subscriptionId} not found`);
			}

			const periodEnd = subscription.current_period_end;
			if (!periodEnd) {
				throw new Error(
					`Subscription ${subscriptionId} has no current_period_end`,
				);
			}
			if (
				options?.expectedPeriodEnd !== undefined &&
				Math.floor(periodEnd.getTime() / 1000) !== options.expectedPeriodEnd
			) {
				return null;
			}

			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);
			if (items.length === 0) {
				throw new Error(`Subscription ${subscriptionId} has no items`);
			}

			const price = await findOne("prices", [
				{ field: "id", value: items[0]!.price_id },
			]);
			if (!price) {
				throw new Error(`Price ${items[0]!.price_id} not found`);
			}

			const newStart = new Date(periodEnd);
			const anchor = subscription.billing_cycle_anchor ?? periodEnd;
			const newEnd = nextBillingPeriodEnd(
				anchor,
				periodEnd,
				price.billing_interval,
				price.billing_interval_count ?? 1,
				subscription.billing_time_zone,
			);

			const result = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					...periodEndMatches(periodEnd),
					...(options?.expectedStatuses
						? [
								{
									field: "status",
									value: options.expectedStatuses,
									operator: "in" as const,
								},
							]
						: []),
				],
				{
					current_period_start: newStart,
					current_period_end: newEnd,
					billing_cycle_anchor: anchor,
					...(options?.newStatus ? { status: options.newStatus } : {}),
				},
			);

			if (!result) return null;

			return {
				current_period_start: Math.floor(newStart.getTime() / 1000),
				current_period_end: Math.floor(newEnd.getTime() / 1000),
				ended_period: {
					start: subscription.current_period_start,
					end: periodEnd,
				},
			};
		},

		listSubscriptions: async (
			limit?: number,
			starting_after?: string,
			ending_before?: string,
			where?: {
				customer_id?: string;
				status?: string;
			},
		): Promise<AdapterList<SubscriptionListResponse>> => {
			const filters: Where[] = [];
			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: data, hasMore } = await cursorPage(
				"subscriptions",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			if (data.length === 0) {
				return {
					object: "list",
					data: [],
					has_more: false,
				};
			}

			const subscriptionIds = data.map((s) => s.id);
			const allItems = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionIds, operator: "in" },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(allItems.map((i) => i.price_id))];
			const allPrices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const itemsBySubscription = new Map<string, typeof allItems>();
			for (const item of allItems) {
				const existing = itemsBySubscription.get(item.subscription_id) ?? [];
				existing.push(item);
				itemsBySubscription.set(item.subscription_id, existing);
			}

			const subscriptions = data.map((sub) => {
				const subItems = itemsBySubscription.get(sub.id) ?? [];
				return subscriptionResponse(sub, subItems, allPrices);
			});

			return {
				object: "list",
				data: subscriptions,
				has_more: hasMore,
			};
		},

		findSubscriptionsByCustomer: async (customerId, status) => {
			const filters: Where[] = [{ field: "customer_id", value: customerId }];
			if (status) filters.push({ field: "status", value: status });

			const subscriptions = await findMany("subscriptions", filters);
			if (!subscriptions.length) return [];

			const subscriptionIds = subscriptions.map((s) => s.id);
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionIds, operator: "in" },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(items.map((i) => i.price_id))];
			const prices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const itemsBySubscription = new Map<string, typeof items>();
			for (const item of items) {
				const existing = itemsBySubscription.get(item.subscription_id) ?? [];
				existing.push(item);
				itemsBySubscription.set(item.subscription_id, existing);
			}

			return subscriptions.map((sub) => {
				const subItems = itemsBySubscription.get(sub.id) ?? [];
				return subscriptionResponse(sub, subItems, prices);
			});
		},

		findSubscriptionPeriodsByIds: async (subscriptionIds) => {
			if (subscriptionIds.length === 0) return [];
			const subscriptions = await findMany("subscriptions", [
				{ field: "id", value: subscriptionIds, operator: "in" },
			]);
			return subscriptions.map((subscription) => ({
				id: addPrefix("subscriptions", subscription.id),
				status: subscription.status as SubscriptionStatus,
				current_period_end: Math.floor(
					subscription.current_period_end.getTime() / 1000,
				),
				cancel_at_period_end: subscription.cancel_at_period_end,
			}));
		},

		findSubscriptionsByPaymentMethod: async (paymentMethodId, status) => {
			const filters: Where[] = [
				{ field: "payment_method_id", value: paymentMethodId },
			];
			if (status) filters.push({ field: "status", value: status });

			const subscriptions = await findMany("subscriptions", filters);
			if (!subscriptions.length) return [];

			const subscriptionIds = subscriptions.map((s) => s.id);
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionIds, operator: "in" },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(items.map((i) => i.price_id))];
			const prices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const itemsBySubscription = new Map<string, typeof items>();
			for (const item of items) {
				const existing = itemsBySubscription.get(item.subscription_id) ?? [];
				existing.push(item);
				itemsBySubscription.set(item.subscription_id, existing);
			}

			return subscriptions.map((sub) => {
				const subItems = itemsBySubscription.get(sub.id) ?? [];
				return subscriptionResponse(sub, subItems, prices);
			});
		},

		createRenewalInvoice: async (
			subscriptionId: string,
			usagePeriod?: { start: Date; end: Date; creditCutoff?: Date } | null,
		) =>
			(await createSubscriptionPeriodInvoice(subscriptionId, usagePeriod))
				.invoice,

		findThresholdBilledSubscriptionIds: (customerId: string) =>
			billingThresholds.billedSubscriptionIds(customerId),

		findDraftThresholdInvoiceIds: (subscriptionId: string) =>
			billingThresholds.draftThresholdInvoiceIds(subscriptionId),

		createThresholdInvoice: async (subscriptionId: string) =>
			runWithTransaction(
				adapter,
				async () => {
					const [subscription] = await findMany(
						"subscriptions",
						[{ field: "id", value: subscriptionId }],
						{ limit: 1, lock: "update" },
					);
					if (subscription?.status !== SubscriptionStatus.ACTIVE) return null;
					const amountGte =
						await billingThresholds.subscriptionThreshold(subscription);
					if (!amountGte) return null;
					const cutoff = new Date(
						Math.min(
							now().getTime() + 1,
							subscription.current_period_end.getTime(),
						),
					);
					if (cutoff <= subscription.current_period_start) return null;
					return (
						await createSubscriptionPeriodInvoice(
							subscriptionId,
							undefined,
							undefined,
							undefined,
							undefined,
							{ cutoff, amountGte },
						)
					).invoice;
				},
				{ requireTransaction: true },
			),

		createFinalSubscriptionInvoice: async (
			subscriptionId: string,
			writer?: { apiVersion: string; requestId?: string | null },
		) => {
			const claimed = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{ field: "status", value: SubscriptionStatus.CANCELED },
					{ field: "final_invoice_due_at", value: now(), operator: "lte" },
				],
				{ final_invoice_due_at: null },
			);
			if (!claimed?.ended_at) return null;
			return createSubscriptionPeriodInvoice(
				subscriptionId,
				undefined,
				{
					endedAt: claimed.ended_at,
					usageEnd: billedUsageEnd(claimed) ?? claimed.ended_at,
				},
				writer,
			);
		},

		createDeferredUsageInvoice: async (
			subscriptionId: string,
			writer?: { apiVersion: string; requestId?: string | null },
		) => {
			const pending = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (
				!pending?.usage_invoice_due_at ||
				!pending.usage_period_start ||
				!pending.usage_period_end ||
				pending.usage_invoice_due_at > now()
			) {
				return null;
			}
			const claimed = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{
						field: "usage_invoice_due_at",
						value: pending.usage_invoice_due_at,
					},
				],
				{
					usage_invoice_due_at: null,
					usage_period_start: null,
					usage_period_end: null,
				},
			);
			if (!claimed) return null;
			return (
				await createSubscriptionPeriodInvoice(
					subscriptionId,
					undefined,
					undefined,
					writer,
					{ start: pending.usage_period_start, end: pending.usage_period_end },
				)
			).invoice;
		},

		findSubscriptionUsageInvoiceDue: async (subscriptionId) => {
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			return subscription?.usage_invoice_due_at && subscription.usage_period_end
				? {
						due_at: subscription.usage_invoice_due_at,
						period_end: subscription.usage_period_end,
					}
				: null;
		},

		findSubscriptionsDueForUsageInvoice: async (before, page) =>
			(
				await findMany(
					"subscriptions",
					[
						{ field: "usage_invoice_due_at", value: before, operator: "lte" },
						{ field: "test_clock_id", value: null },
						...afterSweepCursor(page?.after),
					],
					{
						limit: sweepPageSize(page),
						sortBy: { field: "id", direction: "asc" },
					},
				)
			).flatMap((subscription) =>
				subscription.usage_period_end
					? [
							{
								id: addPrefix("subscriptions", subscription.id),
								current_period_end: Math.floor(
									subscription.usage_period_end.getTime() / 1000,
								),
							},
						]
					: [],
			),

		findSubscriptionRenewalDueAt: async (subscriptionId) => {
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!subscription) return null;
			if (
				subscription.status === SubscriptionStatus.CANCELED &&
				!subscription.final_invoice_due_at
			) {
				return null;
			}
			return renewalDueAt(
				subscription,
				await subscriptionsBillingUsage([subscription]),
			);
		},

		findSubscriptionsDueForFinalInvoice: async (before, page) =>
			(
				await findMany(
					"subscriptions",
					[
						{ field: "final_invoice_due_at", value: before, operator: "lte" },
						{ field: "status", value: SubscriptionStatus.CANCELED },
						{ field: "test_clock_id", value: null },
						...afterSweepCursor(page?.after),
					],
					{
						limit: sweepPageSize(page),
						sortBy: { field: "id", direction: "asc" },
					},
				)
			).map((subscription) => ({
				id: addPrefix("subscriptions", subscription.id),
				current_period_end: Math.floor(
					subscription.current_period_end.getTime() / 1000,
				),
			})),

		findSubscriptionsDueForRenewal: async (before, page) => {
			const limit = sweepPageSize(page);
			const subscriptions: DbSubscription[] = [];
			let after = page?.after;
			for (;;) {
				const ended = await findMany(
					"subscriptions",
					[
						{ field: "current_period_end", value: before, operator: "lte" },
						{
							field: "status",
							value: RENEWING_SUBSCRIPTION_STATUSES,
							operator: "in",
						},
						{ field: "test_clock_id", value: null },
						...afterSweepCursor(after),
					],
					{ limit, sortBy: { field: "id", direction: "asc" } },
				);
				const billingUsage = await subscriptionsBillingUsage(ended);
				for (const subscription of ended) {
					if (subscriptions.length === limit) break;
					if (renewalDueAt(subscription, billingUsage) <= before) {
						subscriptions.push(subscription);
					}
				}
				after = ended.at(-1)?.id;
				if (subscriptions.length === limit || ended.length < limit || !after) {
					break;
				}
			}
			if (!subscriptions.length) return [];

			const subscriptionIds = subscriptions.map((s) => s.id);
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionIds, operator: "in" },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(items.map((i) => i.price_id))];
			const prices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const itemsBySubscription = new Map<string, typeof items>();
			for (const item of items) {
				const existing = itemsBySubscription.get(item.subscription_id) ?? [];
				existing.push(item);
				itemsBySubscription.set(item.subscription_id, existing);
			}

			return subscriptions.map((sub) => {
				const subItems = itemsBySubscription.get(sub.id) ?? [];
				return subscriptionResponse(sub, subItems, prices);
			});
		},

		estimateSubscriptionRenewalAmount: async (subscriptionId) => {
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);
			if (!subscription) {
				throw new Error(`Subscription ${subscriptionId} not found`);
			}
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscription.id },
				{ field: "ended_at", value: null },
			]);
			const priceIds = [...new Set(items.map((item) => item.price_id))];
			const prices = priceIds.length
				? await findMany("prices", [
						{ field: "id", value: priceIds, operator: "in" },
					])
				: [];
			const priceById = new Map(prices.map((price) => [price.id, price]));
			const taxRates = await productTaxRates(prices);
			const linePrices: (DbPrice | undefined)[] = [];
			const lines: InvoicePricingLine[] = [];
			for (const item of items) {
				const price = priceById.get(item.price_id);
				if (!price || price.type === "METERED") continue;
				linePrices.push(price);
				lines.push({
					amount: (await licensedLineAmount(price, item.quantity)).amount,
					taxRate: taxRates.get(price.product_id) ?? 0,
					discountable: true,
					taxSubject: invoiceLineTaxSubject(price),
				});
			}
			const discount = await resolveInvoiceDiscounts(
				subscription,
				subscription.current_period_end,
				lines,
				linePrices,
			);
			const pricing = priceInvoiceLines(
				discount?.lines ?? lines,
				0,
				invoiceLineTax(subscription.customer_id),
			);
			return Math.max(
				0,
				pricing.total +
					subscription.pending_proration_adjustment +
					subscription.pending_proration_tax,
			);
		},

		findSubscriptionsWithExpiringTrials: async (before, page) => {
			const subscriptions = await findMany(
				"subscriptions",
				[
					{ field: "trial_end", value: before, operator: "lte" },
					{ field: "status", value: "TRIALING" },
					{ field: "test_clock_id", value: null },
					...afterSweepCursor(page?.after),
				],
				{
					limit: sweepPageSize(page),
					sortBy: { field: "id", direction: "asc" },
				},
			);
			if (!subscriptions.length) return [];

			const subscriptionIds = subscriptions.map((s) => s.id);
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionIds, operator: "in" },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(items.map((i) => i.price_id))];
			const prices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const itemsBySubscription = new Map<string, typeof items>();
			for (const item of items) {
				const existing = itemsBySubscription.get(item.subscription_id) ?? [];
				existing.push(item);
				itemsBySubscription.set(item.subscription_id, existing);
			}

			return subscriptions.map((sub) => {
				const subItems = itemsBySubscription.get(sub.id) ?? [];
				return subscriptionResponse(sub, subItems, prices);
			});
		},

		findSubscriptionsDueForDunning: async (limit) => {
			const candidates = [];
			const overridden = await anyDunningOverride();
			for (let offset = 0; candidates.length < limit; offset += limit) {
				const subscriptions = await findMany(
					"subscriptions",
					[
						{ field: "status", value: SubscriptionStatus.PAST_DUE },
						{ field: "test_clock_id", value: null },
					],
					{ limit, offset, sortBy: { field: "id", direction: "asc" } },
				);
				for (const subscription of subscriptions) {
					if (candidates.length >= limit) break;
					const [invoice] = await findMany(
						"invoices",
						[
							{ field: "subscription_id", value: subscription.id },
							{ field: "status", value: InvoiceStatus.OPEN },
							{
								field: "collection_method",
								value: CollectionMethod.CHARGE_AUTOMATICALLY,
							},
							{ field: "amount_due", value: 0, operator: "gt" },
						],
						{ sortBy: { field: "created_at", direction: "asc" }, limit: 1 },
					);
					if (!invoice) continue;
					candidates.push({
						subscription_id: addPrefix("subscriptions", subscription.id),
						invoice_id: addPrefix("invoices", invoice.id),
						attempt_count: invoice.attempt_count,
						next_payment_attempt: invoice.next_payment_attempt,
						dunning: overridden
							? await subscriptionDunning(subscription.id, subscription.dunning)
							: null,
					});
				}
				if (subscriptions.length < limit) break;
			}
			return candidates;
		},

		findPausedSubscriptionsToResume: async (before) => {
			const subscriptions = await findMany("subscriptions", [
				{ field: "resumes_at", value: before, operator: "lte" },
				{ field: "status", value: "PAUSED" },
				{ field: "test_clock_id", value: null },
			]);
			if (!subscriptions.length) return [];

			const subscriptionIds = subscriptions.map((s) => s.id);
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionIds, operator: "in" },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(items.map((i) => i.price_id))];
			const prices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const itemsBySubscription = new Map<string, typeof items>();
			for (const item of items) {
				const existing = itemsBySubscription.get(item.subscription_id) ?? [];
				existing.push(item);
				itemsBySubscription.set(item.subscription_id, existing);
			}

			return subscriptions.map((sub) => {
				const subItems = itemsBySubscription.get(sub.id) ?? [];
				return subscriptionResponse(sub, subItems, prices);
			});
		},

		findIncompleteSubscriptionsToExpire: async (startedBefore, limit) => {
			const due: string[] = [];
			let lastId: string | undefined;
			while (due.length < limit) {
				const page = await findMany(
					"subscriptions",
					[
						{ field: "status", value: SubscriptionStatus.INCOMPLETE },
						{
							field: "current_period_start",
							value: startedBefore,
							operator: "lte",
						},
						{ field: "test_clock_id", value: null },
						...(lastId
							? [{ field: "id", value: lastId, operator: "gt" as const }]
							: []),
					],
					{ limit, sortBy: { field: "id", direction: "asc" } },
				);
				lastId = page[page.length - 1]?.id;
				if (!lastId) break;

				const openInvoices = await findAll("invoices", [
					{
						field: "subscription_id",
						value: page.map((subscription) => subscription.id),
						operator: "in",
					},
					{
						field: "status",
						value: [InvoiceStatus.DRAFT, InvoiceStatus.OPEN],
						operator: "in",
					},
				]);
				const paying = openInvoices.length
					? await findAll("payment_intents", [
							{
								field: "invoice_id",
								value: openInvoices.map((invoice) => invoice.id),
								operator: "in",
							},
							{
								field: "status",
								value: [
									PaymentIntentStatus.PROCESSING,
									PaymentIntentStatus.REQUIRES_ACTION,
								],
								operator: "in",
							},
						])
					: [];
				const payingInvoices = new Set(
					paying.map((intent) => intent.invoice_id),
				);
				const waiting = new Set(
					openInvoices
						.filter((invoice) => payingInvoices.has(invoice.id))
						.map((invoice) => invoice.subscription_id),
				);
				for (const subscription of page) {
					if (due.length === limit) break;
					if (waiting.has(subscription.id)) continue;
					due.push(addPrefix("subscriptions", subscription.id));
				}
				if (page.length < limit) break;
			}
			return due;
		},

		findPendingSubscriptionInvoices: async (subscriptionId) => {
			const invoices = await findMany(
				"invoices",
				[
					{ field: "subscription_id", value: subscriptionId },
					{
						field: "status",
						value: [InvoiceStatus.DRAFT, InvoiceStatus.OPEN],
						operator: "in",
					},
				],
				{ sortBy: { field: "created_at", direction: "asc" } },
			);
			return buildInvoiceResponsesWithLines(invoices, findMany);
		},

		findHeldSubscriptionCollection: async (subscriptionId, before) => {
			const invoices = await findMany("invoices", [
				{ field: "subscription_id", value: subscriptionId },
				{
					field: "status",
					value: [InvoiceStatus.DRAFT, InvoiceStatus.OPEN],
					operator: "in",
				},
			]);
			const dueDrafts = invoices.filter(
				(invoice) =>
					invoice.status === InvoiceStatus.DRAFT &&
					invoice.auto_advance &&
					[invoice.next_payment_attempt, invoice.period_end].some(
						(at) => at !== null && at.getTime() <= before.getTime(),
					),
			);
			const openCharges = invoices.filter(
				(invoice) =>
					invoice.status === InvoiceStatus.OPEN &&
					invoice.collection_method === CollectionMethod.CHARGE_AUTOMATICALLY &&
					invoice.amount_due > 0,
			);
			return {
				due_drafts: await buildInvoiceResponsesWithLines(dueDrafts, findMany),
				open_charges: await buildInvoiceResponsesWithLines(
					openCharges,
					findMany,
				),
			};
		},

		updateSubscriptionStatus: async (
			subscriptionId: string,
			data: {
				status: SubscriptionStatus;
				current_period_start?: number;
				current_period_end?: number;
				trial_start?: number | null;
				trial_end?: number | null;
				canceled_at?: number | null;
				cancel_at?: number | null;
				ended_at?: number | null;
				paused_at?: number | null;
				resumes_at?: number | null;
			},
			expectedPriorStatuses: SubscriptionStatus[],
		): Promise<SubscriptionResponse | null> => {
			const existing = await findOne("subscriptions", [
				{ field: "id", value: subscriptionId },
			]);

			if (!existing) {
				throw new Error("Subscription not found");
			}

			const updated = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{
						field: "status",
						value: expectedPriorStatuses,
						operator: "in" as const,
					},
				],
				{
					status: data.status,
					...(data.current_period_start !== undefined && {
						current_period_start: new Date(data.current_period_start * 1000),
					}),
					...(data.current_period_end !== undefined && {
						current_period_end: new Date(data.current_period_end * 1000),
					}),
					...(data.trial_start !== undefined && {
						trial_start: data.trial_start
							? new Date(data.trial_start * 1000)
							: null,
					}),
					...(data.trial_end !== undefined && {
						trial_end: data.trial_end ? new Date(data.trial_end * 1000) : null,
					}),
					...(data.canceled_at !== undefined && {
						canceled_at: data.canceled_at
							? new Date(data.canceled_at * 1000)
							: null,
					}),
					...(data.cancel_at !== undefined && {
						cancel_at: data.cancel_at ? new Date(data.cancel_at * 1000) : null,
					}),
					...(data.ended_at !== undefined && {
						ended_at: data.ended_at ? new Date(data.ended_at * 1000) : null,
					}),
					...(data.paused_at !== undefined && {
						paused_at: data.paused_at ? new Date(data.paused_at * 1000) : null,
					}),
					...(data.resumes_at !== undefined && {
						resumes_at: data.resumes_at
							? new Date(data.resumes_at * 1000)
							: null,
					}),
				},
			);

			if (!updated) return null;

			const subscriptionItems = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);

			const priceIds = [...new Set(subscriptionItems.map((i) => i.price_id))];
			const allPrices =
				priceIds.length > 0
					? await findMany("prices", [
							{ field: "id", value: priceIds, operator: "in" },
						])
					: [];

			const priceMap = new Map(allPrices.map((p) => [p.id, p]));

			const prices = [...priceMap.values()];

			return subscriptionResponse(updated, subscriptionItems, prices);
		},

		createSubscriptionItem: async ({
			proration_behavior: prorationBehavior,
			...item
		}: {
			price_id: string;
			quantity: number;
			subscription_id: string;
			metadata?: Metadata;
			proration_behavior?: string;
		}) =>
			runWithTransaction(adapter, async () => {
				const price = await findOne("prices", [
					{ field: "id", value: item.price_id },
				]);
				if (!price) throw new Error(`Price ${item.price_id} not found`);
				await lockModifiableSubscription(item.subscription_id);
				await refuseLiveItemOnPrice(item.subscription_id, price.id, null);
				await refuseIncompleteTierSets([price]);
				await refuseSharedMeterItem(item.subscription_id, price.meter_id, true);
				const previousItems = await findMany("subscription_items", [
					{ field: "subscription_id", value: item.subscription_id },
					{ field: "ended_at", value: null },
				]);
				await billingThresholds.refuseUnsupportedItemPrices(
					item.subscription_id,
					[...previousItems.map((previous) => previous.price_id), price.id],
				);
				const itemTimestamps = createTimestampPair();
				const result = await create("subscription_items", {
					...item,
					meter_id: price.meter_id,
					metadata: item.metadata ?? {},
					...itemTimestamps,
				});
				await prorateItemChange(
					item.subscription_id,
					previousItems,
					[...previousItems, result],
					prorationBehavior,
				);
				return subscriptionItemBasicResponse(result);
			}),

		findSubscriptionItemById: async (itemId) => {
			const item = await findOne("subscription_items", [
				{ field: "id", value: itemId },
				{ field: "ended_at", value: null },
			]);
			if (!item) return null;
			return subscriptionItemBasicResponse(item);
		},

		updateSubscriptionItem: async (
			itemId: string,
			{
				proration_behavior: prorationBehavior,
				...data
			}: {
				price_id?: string;
				quantity?: number;
				metadata?: Metadata;
				proration_behavior?: string;
			},
		) =>
			runWithTransaction(adapter, async () => {
				const price = data.price_id
					? await findOne("prices", [{ field: "id", value: data.price_id }])
					: null;
				if (data.price_id && !price) {
					throw new Error(`Price ${data.price_id} not found`);
				}
				const existing = await findOne("subscription_items", [
					{ field: "id", value: itemId },
					{ field: "ended_at", value: null },
				]);
				if (!existing) {
					throw subscriptionItemGone(itemId);
				}
				await lockModifiableSubscription(existing.subscription_id);
				const locked = await findOne("subscription_items", [
					{ field: "id", value: itemId },
					{ field: "ended_at", value: null },
				]);
				if (!locked) {
					throw subscriptionItemGone(itemId);
				}
				if (price && price.id !== locked.price_id) {
					await refuseLiveItemOnPrice(
						locked.subscription_id,
						price.id,
						locked.id,
					);
					await refuseIncompleteTierSets([price]);
				}
				await refuseSharedMeterItem(
					existing.subscription_id,
					price?.meter_id ?? null,
					price !== null && price.id !== locked.price_id,
				);
				const previousItems = await findMany("subscription_items", [
					{ field: "subscription_id", value: existing.subscription_id },
					{ field: "ended_at", value: null },
				]);
				if (price && price.id !== locked.price_id) {
					await billingThresholds.refuseUnsupportedItemPrices(
						locked.subscription_id,
						[
							...previousItems
								.filter((previous) => previous.id !== locked.id)
								.map((previous) => previous.price_id),
							price.id,
						],
					);
				}
				const previousPrice =
					price && !locked.meter_id
						? await findOne("prices", [{ field: "id", value: locked.price_id }])
						: null;
				const previousMeterId =
					locked.meter_id ??
					(previousPrice?.type === "METERED" ? previousPrice.meter_id : null);
				const leavesMeter =
					!!price &&
					!!previousMeterId &&
					(price.type !== "METERED" || price.meter_id !== previousMeterId);
				const leavesReportedUsage =
					!!price &&
					!previousMeterId &&
					price.id !== locked.price_id &&
					!(
						carriesLastEverReading(previousPrice) &&
						carriesLastEverReading(price)
					) &&
					!!(await findOne("usage_records", [
						{ field: "subscription_item_id", value: locked.id },
						...(carriesLastEverReading(previousPrice)
							? []
							: [{ field: "price_id", value: locked.price_id }]),
					]));
				if (leavesMeter || leavesReportedUsage) {
					await create("subscription_items", {
						subscription_id: locked.subscription_id,
						price_id: locked.price_id,
						meter_id: locked.meter_id,
						quantity: locked.quantity,
						metadata: locked.metadata ?? {},
						ended_at: now(),
						copied_from_item_id: locked.id,
						...createTimestampPair(),
					});
				}
				const result = await update(
					"subscription_items",
					[{ field: "id", value: itemId }],
					{
						...data,
						...(price ? { meter_id: price.meter_id } : {}),
					},
				);

				if (!result) {
					throw subscriptionItemGone(itemId);
				}

				if (data.quantity !== undefined) {
					const assigned = await count("subscription_seats", [
						{ field: "subscription_item_id", value: itemId },
						{ field: "status", value: SeatStatus.ASSIGNED },
					]);
					if (assigned > data.quantity) {
						throw new ApiError(
							`Quantity ${data.quantity} is below the ${assigned} seats assigned to this subscription item`,
							"SEAT_QUANTITY_BELOW_ASSIGNED",
							409,
						);
					}
				}

				await prorateItemChange(
					existing.subscription_id,
					previousItems,
					previousItems.map((item) =>
						item.id === existing.id ? result : item,
					),
					prorationBehavior,
				);
				return subscriptionItemBasicResponse(result);
			}),

		deleteSubscriptionItem: async (
			itemId: string,
			prorationBehavior?: string,
		) =>
			runWithTransaction(adapter, async () => {
				const existing = await findOne("subscription_items", [
					{ field: "id", value: itemId },
					{ field: "ended_at", value: null },
				]);
				if (!existing) {
					throw subscriptionItemGone(itemId);
				}
				await lockModifiableSubscription(existing.subscription_id);
				const previousItems = await findMany("subscription_items", [
					{ field: "subscription_id", value: existing.subscription_id },
					{ field: "ended_at", value: null },
				]);
				if (!previousItems.some((item) => item.id === existing.id)) {
					throw subscriptionItemGone(itemId);
				}
				if (previousItems.length <= 1) {
					throw new ApiError(
						"Cannot delete the last item on a subscription. Cancel the subscription instead.",
						"LAST_ITEM",
						409,
						{ item_count: previousItems.length },
					);
				}
				await endOrRemoveSubscriptionItem(existing, now());
				await prorateItemChange(
					existing.subscription_id,
					previousItems,
					previousItems.filter((item) => item.id !== existing.id),
					prorationBehavior,
				);
				return {
					id: addPrefix("subscription_items", itemId),
					object: "subscription_item" as const,
					deleted: true as const,
				};
			}),
		listSubscriptionItems: async (
			limit,
			starting_after,
			ending_before,
			where,
		) => {
			const filters: Where[] = [{ field: "ended_at", value: null }];

			if (where?.subscription_id)
				filters.push({
					field: "subscription_id",
					value: where.subscription_id,
				});
			if (where?.price_id)
				filters.push({ field: "price_id", value: where.price_id });
			const { rows: results, hasMore } = await cursorPage(
				"subscription_items",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(subscriptionItemBasicResponse),
				has_more: hasMore,
			};
		},

		findSubscriptionItemsBySubscription: async (subscriptionId) => {
			const result = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);
			return result.map(subscriptionItemBasicResponse);
		},

		countAssignedSubscriptionSeats: async (subscriptionItemId) => {
			return count("subscription_seats", [
				{ field: "subscription_item_id", value: subscriptionItemId },
				{ field: "status", value: SeatStatus.ASSIGNED },
			]);
		},

		assignSubscriptionSeat: async ({
			subscription_item_id,
			external_seat_id,
			metadata,
		}: {
			subscription_item_id: string;
			external_seat_id: string;
			metadata?: Metadata;
		}): Promise<SubscriptionSeatResponse> => {
			const item = await update(
				"subscription_items",
				[
					{ field: "id", value: subscription_item_id },
					{ field: "ended_at", value: null },
				],
				{ updated_at: realClock.now() },
			);
			if (!item) {
				throw new ApiError(
					`No subscription item found with id: '${subscription_item_id}'`,
					"SUBSCRIPTION_ITEM_NOT_FOUND",
					404,
				);
			}
			const { quantity } = item;

			const assignedBefore = await count("subscription_seats", [
				{ field: "subscription_item_id", value: subscription_item_id },
				{ field: "status", value: SeatStatus.ASSIGNED },
			]);

			if (assignedBefore >= quantity) {
				throw new ApiError(
					`Seat limit reached: subscription item has ${assignedBefore} of ${quantity} seats assigned`,
					"SEAT_LIMIT_REACHED",
					409,
				);
			}

			const result = await create("subscription_seats", {
				subscription_item_id,
				external_seat_id,
				status: SeatStatus.ASSIGNED,
				metadata: metadata ?? {},
				...createTimestampPair(),
			});

			const assignedAfter = await count("subscription_seats", [
				{ field: "subscription_item_id", value: subscription_item_id },
				{ field: "status", value: SeatStatus.ASSIGNED },
			]);

			if (assignedAfter > quantity) {
				throw new ApiError(
					`Seat limit reached: subscription item has ${assignedAfter} of ${quantity} seats assigned`,
					"SEAT_LIMIT_REACHED",
					409,
				);
			}

			return subscriptionSeatResponse(result);
		},

		findSubscriptionSeatById: async (seatId) => {
			const seat = await findOne("subscription_seats", [
				{ field: "id", value: seatId },
			]);
			if (!seat) return null;
			return subscriptionSeatResponse(seat);
		},

		revokeSubscriptionSeat: async (seatId) => {
			const result = await update(
				"subscription_seats",
				[
					{ field: "id", value: seatId },
					{
						field: "status",
						value: REVOCABLE_SEAT_STATUSES,
						operator: "in",
					},
				],
				{ status: SeatStatus.REVOKED, revoked_at: now() },
			);
			if (!result) return null;
			return subscriptionSeatResponse(result);
		},

		listSubscriptionSeats: async (
			subscriptionItemId,
			limit,
			starting_after,
			ending_before,
			where,
		): Promise<AdapterList<SubscriptionSeatListResponse>> => {
			const filters: Where[] = [
				{ field: "subscription_item_id", value: subscriptionItemId },
			];

			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"subscription_seats",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(subscriptionSeatResponse),
				has_more: hasMore,
			};
		},

		createInvoice: async (invoice: InvoiceCreateRequest) => {
			const { days_until_due, ...rest } = invoice;
			const timestamps = createTimestampPair();
			const dueDate =
				invoice.collection_method === CollectionMethod.SEND_INVOICE
					? addDaysToDate(now(), days_until_due ?? DEFAULT_DUE_DAYS)
					: undefined;
			const customer = await findOne("customers", [
				{ field: "id", value: invoice.customer_id },
			]);
			const result = await create("invoices", {
				...rest,
				test_clock_id: customer?.test_clock_id ?? null,
				...(customer
					? {
							customer_name:
								`${customer.first_name} ${customer.last_name ?? ""}`.trim(),
							customer_email: customer.email,
							customer_phone: customer.phone_number,
						}
					: {}),
				collection_method: invoice.collection_method as CollectionMethod,
				metadata: invoice.metadata ?? {},
				...(dueDate ? { due_date: dueDate } : {}),
				...timestamps,
			});
			return buildInvoiceResponseWithLines(result, findMany);
		},

		findInvoiceById: async (invoiceId) => {
			const result = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!result) return null;
			return buildInvoiceResponseWithLines(result, findMany);
		},

		findInvoiceBillingTimeZone: async (invoiceId) => {
			const invoice = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!invoice) return null;
			if (invoice.subscription_id) {
				const subscription = await findOne("subscriptions", [
					{ field: "id", value: invoice.subscription_id },
				]);
				if (subscription) return subscription.billing_time_zone;
			}
			const customer = await findOne("customers", [
				{ field: "id", value: invoice.customer_id },
			]);
			return customer?.time_zone ?? null;
		},

		findInvoiceByNumber: async (number) => {
			const result = await findOne("invoices", [
				{ field: "number", value: number },
			]);
			if (!result) return null;
			return buildInvoiceResponseWithLines(result, findMany);
		},

		findInvoicePaymentToken: async (invoiceId) => {
			const result = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			return result?.payment_token ?? null;
		},

		findInvoiceByPaymentToken: async (token) => {
			const result = await findOne("invoices", [
				{ field: "payment_token", value: token },
			]);
			if (!result) return null;
			return buildInvoiceResponseWithLines(result, findMany);
		},

		updateInvoice: async (
			invoiceId: string,
			data: {
				description?: string;
				collection_method?: string;
				days_until_due?: number;
				auto_advance?: boolean;
				metadata?: Metadata;
				payment_method_id?: string;
				payment_intent_id?: string;
				partial_payments?: PartialPaymentsSetting | null;
			},
		) => {
			const result = await writeInvoiceFields(invoiceId, data, []);
			if (!result) throw new Error(`Invoice ${invoiceId} not found`);
			return buildInvoiceResponseWithLines(result, findMany);
		},

		updateDraftInvoice: async (
			invoiceId: string,
			data: {
				description?: string;
				collection_method?: string;
				days_until_due?: number;
				auto_advance?: boolean;
				partial_payments?: PartialPaymentsSetting | null;
				metadata?: Metadata;
			},
		) => {
			const result = await writeInvoiceFields(invoiceId, data, [
				{ field: "status", value: InvoiceStatus.DRAFT },
			]);
			return result ? buildInvoiceResponseWithLines(result, findMany) : null;
		},

		listInvoices: async (limit, startingAfter, endingBefore, where) => {
			const filters: Where[] = [];

			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.subscription_id)
				filters.push({
					field: "subscription_id",
					value: where.subscription_id,
				});
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage("invoices", filters, {
				limit,
				startingAfter,
				endingBefore,
			});

			return {
				object: "list" as const,
				data: await buildInvoiceResponsesWithLines(results, findMany),
				has_more: hasMore,
			};
		},

		findInvoicesDue: async (before) => {
			const results = await findMany("invoices", [
				{ field: "due_date", value: before, operator: "lte" },
				{ field: "status", value: "OPEN" },
			]);
			return buildInvoiceResponsesWithLines(results, findMany);
		},

		findInvoicesForRetry: async (before) => {
			const results = await findMany("invoices", [
				{ field: "next_payment_attempt", value: before, operator: "lte" },
				{ field: "status", value: "OPEN" },
			]);
			return buildInvoiceResponsesWithLines(results, findMany);
		},

		findInvoicesForDunning: async (before, limit) => {
			const now = currentClock().now();
			const collectable: DbInvoice[] = [];
			for (let offset = 0; collectable.length < limit; offset += limit) {
				const page = await findMany(
					"invoices",
					[
						{ field: "due_date", value: before, operator: "lte" },
						{ field: "status", value: "OPEN" },
						{
							field: "collection_method",
							value: CollectionMethod.SEND_INVOICE,
						},
						{ field: "test_clock_id", value: null },
						{ field: "auto_advance", value: true },
						{ field: "attempt_count", value: 0, connector: "OR" },
						{
							field: "next_payment_attempt",
							value: now,
							operator: "lte",
							connector: "OR",
						},
					],
					{
						limit,
						offset,
						sortBy: { field: "due_date", direction: "asc" },
					},
				);
				for (const invoice of await withoutPausedSubscriptions(page)) {
					if (!collectable.some((kept) => kept.id === invoice.id)) {
						collectable.push(invoice);
					}
				}
				if (page.length < limit) break;
			}
			return buildInvoiceResponsesWithLines(
				collectable.slice(0, limit),
				findMany,
			);
		},

		findInvoicesDueForAutoFinalize: async (before, page) => {
			const limit = sweepPageSize(page);
			const due: DbInvoice[] = [];
			let after = page?.after;
			while (due.length < limit) {
				const rows = await findMany(
					"invoices",
					[
						{ field: "status", value: InvoiceStatus.DRAFT },
						{ field: "auto_advance", value: true },
						{ field: "test_clock_id", value: null },
						...afterSweepCursor(after),
						{
							field: "next_payment_attempt",
							value: before,
							operator: "lte",
							connector: "OR",
						},
						{
							field: "period_end",
							value: before,
							operator: "lte",
							connector: "OR",
						},
					],
					{ limit, sortBy: { field: "id", direction: "asc" } },
				);
				due.push(...(await withoutPausedSubscriptions(rows)));
				const last = rows.at(-1);
				if (rows.length < limit || !last) break;
				after = last.id;
			}

			return buildInvoiceResponsesWithLines(due.slice(0, limit), findMany);
		},

		lockInvoice,

		lockInvoiceWithOwners: async (invoiceId: string) => {
			const invoice = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!invoice) return;
			if (invoice.subscription_id) {
				await lockSubscription(invoice.subscription_id);
			}
			await lockCustomer(invoice.customer_id);
			await lockInvoice(invoice.id);
		},

		lockDraftInvoiceLineCount: async (invoiceId: string) => {
			await internalAdapter.lockInvoiceWithOwners(invoiceId);
			const locked = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "status", value: InvoiceStatus.DRAFT },
				],
				{ updated_at: realClock.now() },
			);
			if (!locked) return null;
			return count("invoice_line_items", [
				{ field: "invoice_id", value: invoiceId },
			]);
		},

		finalizeInvoice: async (
			invoiceId: string,
			data?: { auto_advance?: boolean },
			options?: {
				requireAutoAdvance?: boolean;
				balance?: InvoiceFinalizationBalance;
			},
		) => {
			const invoice = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!invoice) return null;

			const finalizedAt = now();
			const isSendInvoice =
				invoice.collection_method === CollectionMethod.SEND_INVOICE;
			const existingDueDate = invoice.due_date
				? new Date(invoice.due_date)
				: null;
			let dueDate: Date | undefined;
			if (isSendInvoice) {
				if (!existingDueDate) {
					dueDate = addDaysToDate(finalizedAt, DEFAULT_DUE_DAYS);
				} else if (existingDueDate.getTime() <= finalizedAt.getTime()) {
					const issuedAt = invoiceIssuedAt(invoice);
					const intervalMs = issuedAt
						? Math.max(existingDueDate.getTime() - issuedAt.getTime(), 0)
						: 0;
					dueDate = new Date(
						finalizedAt.getTime() +
							(intervalMs > 0 ? intervalMs : DEFAULT_DUE_DAYS * MS_PER_DAY),
					);
				}
			}
			const paymentToken =
				isSendInvoice && !invoice.payment_token
					? generatePublicToken("pay")
					: undefined;

			return runWithTransaction(
				adapter,
				async () => {
					await internalAdapter.lockInvoiceWithOwners(invoiceId);
					const draft = await update(
						"invoices",
						[
							{ field: "id", value: invoiceId },
							{
								field: "status",
								value: FINALIZABLE_INVOICE_STATUSES,
								operator: "in",
							},
							...(options?.requireAutoAdvance
								? [{ field: "auto_advance", value: true }]
								: []),
						],
						{ updated_at: realClock.now() },
					);
					if (!draft) return null;
					const opened = await update(
						"invoices",
						[
							{ field: "id", value: invoiceId },
							{
								field: "status",
								value: FINALIZABLE_INVOICE_STATUSES,
								operator: "in",
							},
						],
						{
							status: InvoiceStatus.OPEN,
							number: await invoiceNumbers.allocate(),
							finalized_at: finalizedAt,
							...(dueDate ? { due_date: dueDate } : {}),
							...(data?.auto_advance !== undefined
								? { auto_advance: data.auto_advance }
								: {}),
							...(paymentToken ? { payment_token: paymentToken } : {}),
						},
					);
					if (!opened) return null;
					const application = await applyBalanceOnFinalize(
						internalAdapter,
						adapter,
						{ invoiceId: opened.id },
						options?.balance ?? { apiVersion: DEFAULT_VERSION },
					);
					if (application) options?.balance?.events.push(...application.events);
					let result = application?.invoice ?? opened;
					if (
						result.subscription_id &&
						result.collection_method === CollectionMethod.CHARGE_AUTOMATICALLY
					) {
						result =
							(await roundInvoiceDownToWholeShilling(invoiceId)) ?? result;
					}
					await postInvoiceFinalized(
						adapter,
						{ id: result.id, subscription_id: result.subscription_id ?? null },
						finalizedAt,
					);
					if (result.amount_due > 0) {
						return buildInvoiceResponseWithLines(result, findMany);
					}
					const settled = await update(
						"invoices",
						[
							{ field: "id", value: invoiceId },
							{
								field: "status",
								value: FINALIZED_SETTLEABLE_INVOICE_STATUSES,
								operator: "in",
							},
						],
						{
							status: InvoiceStatus.PAID,
							amount_paid: result.total - result.amount_credited,
							amount_due: 0,
							paid_at: finalizedAt,
						},
					);
					return buildInvoiceResponseWithLines(settled ?? result, findMany);
				},
				{ requireTransaction: true },
			);
		},

		payInvoiceIfCurrent: async (
			invoiceId: string,
			currentStatuses: InvoiceStatus[],
			data: {
				amount_paid: number;
				payment_method_id?: string;
				payment_intent_id?: string;
				paid_at?: number;
			},
		) => {
			const invoice = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				{ updated_at: realClock.now() },
			);
			if (!invoice) return null;

			const payable = invoice.total - invoice.amount_credited;
			const amountPaid = Math.min(
				payable,
				invoice.amount_paid + data.amount_paid,
			);
			const amountDue = payable - amountPaid;
			const result = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				{
					...(amountDue === 0 && {
						status: InvoiceStatus.PAID,
						paid_at: data.paid_at ? new Date(data.paid_at * 1000) : now(),
					}),
					amount_paid: amountPaid,
					amount_due: amountDue,
					payment_method_id: data.payment_method_id,
					payment_intent_id:
						data.payment_intent_id ?? invoice.payment_intent_id,
				},
			);
			if (!result) return null;
			return {
				invoice: await buildInvoiceResponseWithLines(result, findMany),
				unapplied:
					data.amount_paid - Math.max(0, amountPaid - invoice.amount_paid),
			};
		},

		voidInvoice: async (invoiceId: string) =>
			runWithTransaction(
				adapter,
				async () => {
					await internalAdapter.lockInvoiceWithOwners(invoiceId);
					const result = await update(
						"invoices",
						[
							{ field: "id", value: invoiceId },
							{
								field: "status",
								value: VOIDABLE_INVOICE_STATUSES,
								operator: "in",
							},
						],
						{
							status: InvoiceStatus.VOID,
							voided_at: now(),
						},
					);
					if (!result) return null;
					await postInvoiceVoided(adapter, result.id);
					const voidedLines = await findAll("invoice_line_items", [
						{ field: "invoice_id", value: result.id },
					]);
					const heldRedemptions = await findMany("discount_redemptions", [
						{ field: "customer_id", value: result.customer_id },
						{ field: "invoice_id", value: result.id },
					]);
					const discountIds = new Set(
						[...voidedLines, ...heldRedemptions].flatMap((row) =>
							row.discount_id ? [row.discount_id] : [],
						),
					);
					for (const discountId of discountIds) {
						if (!result.subscription_id) {
							await removeMany("discount_redemptions", [
								{ field: "discount_id", value: discountId },
								{ field: "customer_id", value: result.customer_id },
								{ field: "invoice_id", value: result.id },
							]);
							continue;
						}
						if (
							await discountAppliedOnLiveInvoice(
								result.subscription_id,
								discountId,
							)
						) {
							continue;
						}
						await removeMany("discount_redemptions", [
							{ field: "discount_id", value: discountId },
							{ field: "customer_id", value: result.customer_id },
							{ field: "subscription_id", value: result.subscription_id },
						]);
					}
					await restoreMeterCreditsForInvoice(result.id);
					return buildInvoiceResponseWithLines(result, findMany);
				},
				{ requireTransaction: true },
			),

		returnAppliedInvoiceBalance: (
			invoiceId: string,
			writer: CustomerBalanceWriter,
		) => returnAppliedBalance(internalAdapter, adapter, { invoiceId }, writer),

		markUncollectible: async (invoiceId: string) => {
			await requireDatabaseTransaction(adapter);
			const result = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{
						field: "status",
						value: COLLECTIBLE_INVOICE_STATUSES,
						operator: "in",
					},
				],
				{
					status: InvoiceStatus.UNCOLLECTIBLE,
					marked_uncollectible_at: now(),
				},
			);
			if (!result) return null;
			return buildInvoiceResponseWithLines(result, findMany);
		},

		stopOpenInvoiceAutoAdvance: async (invoiceId: string) => {
			const result = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "status", value: InvoiceStatus.OPEN },
					{ field: "auto_advance", value: true },
				],
				{ auto_advance: false },
			);
			if (!result) return null;
			return buildInvoiceResponseWithLines(result, findMany);
		},

		updateInvoicePaymentAttempt: async (
			invoiceId: string,
			data: {
				attempt_count: number;
				next_payment_attempt?: number | null;
			},
		) => {
			const result = await update(
				"invoices",
				[{ field: "id", value: invoiceId }],
				{
					attempt_count: data.attempt_count,
					next_payment_attempt: data.next_payment_attempt
						? new Date(data.next_payment_attempt * 1000)
						: null,
				},
			);
			if (!result) throw new Error(`Invoice ${invoiceId} not found`);
			return buildInvoiceResponseWithLines(result, findMany);
		},

		recordInvoiceFailureCode: async (invoiceId: string, code: string) => {
			await update("invoices", [{ field: "id", value: invoiceId }], {
				last_failure_code: code.slice(0, 100),
			});
		},

		startInvoiceDunning: async (invoiceId: string, startedAt: Date) => {
			await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "dunning_started_at", value: null },
				],
				{ dunning_started_at: startedAt },
			);
			const result = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			return result?.dunning_started_at ?? null;
		},

		refundInvoiceDunningAttempt: async (
			invoiceId: string,
			expectedAttemptCount: number,
			nextPaymentAttempt: Date | null,
		) => {
			const result = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "status", value: InvoiceStatus.OPEN },
					{ field: "attempt_count", value: expectedAttemptCount },
				],
				{
					attempt_count: expectedAttemptCount - 1,
					next_payment_attempt: nextPaymentAttempt,
				},
			);
			if (!result) return null;
			return buildInvoiceResponseWithLines(result, findMany);
		},

		claimInvoiceDunningReminder: async (invoiceId: string, attempt: number) => {
			const result = await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "dunning_reminded_attempt", value: null, connector: "OR" },
					{
						field: "dunning_reminded_attempt",
						value: attempt,
						operator: "ne",
						connector: "OR",
					},
				],
				{ dunning_reminded_attempt: attempt },
			);
			if (!result) return null;
			return buildInvoiceResponseWithLines(result, findMany);
		},

		findInvoiceDunningState: async (invoiceId: string) => {
			const invoice = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			if (!invoice) return null;
			const subscription = invoice.subscription_id
				? await findOne("subscriptions", [
						{ field: "id", value: invoice.subscription_id },
					])
				: null;
			const customer = subscription
				? null
				: await findOne("customers", [
						{ field: "id", value: invoice.customer_id },
					]);
			return {
				dunning_started_at: invoice.dunning_started_at,
				dunning_reminded_attempt: invoice.dunning_reminded_attempt,
				billing_time_zone:
					subscription?.billing_time_zone ?? customer?.time_zone ?? null,
				dunning: subscription
					? await subscriptionDunning(subscription.id, subscription.dunning)
					: null,
			};
		},

		findSubscriptionDunning: async (subscriptionId: string) => {
			const subscription = await findOne("subscriptions", [
				{ field: "id", value: stripPrefix(subscriptionId) },
			]);
			return subscription
				? subscriptionDunning(subscription.id, subscription.dunning)
				: null;
		},

		hasDunningOverrides: anyDunningOverride,

		ensureInvoicePaymentToken: async (invoiceId: string) => {
			await update(
				"invoices",
				[
					{ field: "id", value: invoiceId },
					{ field: "payment_token", value: null },
				],
				{ payment_token: generatePublicToken("pay") },
			);
			const result = await findOne("invoices", [
				{ field: "id", value: invoiceId },
			]);
			return result?.payment_token ?? null;
		},

		findInvoicesDueForDunningReminder: async (
			config: ResolvedDunningConfig,
			limit: number,
		) => {
			const now = currentClock().now();
			const overridden = await anyDunningOverride();
			const before = new Date(
				now.getTime() +
					(overridden
						? MAX_DUNNING_REMINDER_LEAD_HOURS * 60 * 60_000
						: dunningReminderLeadMs(config)),
			);
			const due: {
				subscription_id: string;
				invoice_id: string;
				attempt: number;
				next_payment_attempt: Date;
				remind_at: Date;
			}[] = [];
			for (let offset = 0; due.length < limit; offset += limit) {
				const page = await findMany(
					"invoices",
					[
						{ field: "status", value: InvoiceStatus.OPEN },
						{
							field: "collection_method",
							value: CollectionMethod.CHARGE_AUTOMATICALLY,
						},
						{ field: "test_clock_id", value: null },
						{ field: "subscription_id", value: null, operator: "ne" },
						{ field: "amount_due", value: 0, operator: "gt" },
						...(overridden
							? []
							: [
									{
										field: "attempt_count",
										value: maxDunningAttempts(config),
										operator: "lt" as const,
									},
								]),
						{ field: "next_payment_attempt", value: now, operator: "gt" },
						{ field: "next_payment_attempt", value: before, operator: "lte" },
					],
					{
						limit,
						offset,
						sortBy: { field: "next_payment_attempt", direction: "asc" },
					},
				);
				const subscriptionIds = [
					...new Set(
						page.flatMap((invoice) =>
							invoice.subscription_id ? [invoice.subscription_id] : [],
						),
					),
				];
				const pastDue = new Map(
					subscriptionIds.length
						? (
								await findMany("subscriptions", [
									{ field: "id", value: subscriptionIds, operator: "in" },
									{ field: "status", value: SubscriptionStatus.PAST_DUE },
									{ field: "test_clock_id", value: null },
								])
							).map((subscription) => [subscription.id, subscription] as const)
						: [],
				);
				for (const invoice of page) {
					if (due.length >= limit) break;
					const subscription = invoice.subscription_id
						? pastDue.get(invoice.subscription_id)
						: undefined;
					if (
						!subscription ||
						!invoice.next_payment_attempt ||
						invoice.dunning_reminded_attempt === invoice.attempt_count + 1
					) {
						continue;
					}
					const invoiceConfig = overridden
						? applyDunningOverride(
								config,
								await subscriptionDunning(
									subscription.id,
									subscription.dunning,
								),
							)
						: config;
					const remindAt = new Date(
						invoice.next_payment_attempt.getTime() -
							dunningReminderLeadMs(invoiceConfig),
					);
					if (
						remindAt.getTime() > now.getTime() ||
						invoice.attempt_count >= maxDunningAttempts(invoiceConfig)
					) {
						continue;
					}
					due.push({
						subscription_id: addPrefix("subscriptions", subscription.id),
						invoice_id: addPrefix("invoices", invoice.id),
						attempt: invoice.attempt_count + 1,
						next_payment_attempt: invoice.next_payment_attempt,
						remind_at: remindAt,
					});
				}
				if (page.length < limit) break;
			}
			return due;
		},

		createInvoiceItem: async (item: InvoiceItemCreateRequest) =>
			runWithTransaction(
				adapter,
				async () => {
					const invoice = await lockDraftInvoice(item.invoice_id);
					const amount = item.quantity * item.unit_amount;
					const discounted = item.discount_id
						? await lineItemDiscount(item.discount_id, amount)
						: null;
					const discountAmount = discounted?.amount ?? 0;
					const taxed = await lineTaxAmount(
						item.price_id,
						amount - discountAmount,
						invoice.customer_id,
					);
					const result = await create("invoice_line_items", {
						invoice_id: item.invoice_id,
						description: item.description,
						quantity: item.quantity,
						unit_amount: item.unit_amount,
						amount:
							taxed.net !== undefined ? taxed.net + discountAmount : amount,
						discount_id: discounted?.id ?? null,
						discount_amount: discountAmount,
						tax_amount: taxed.tax,
						currency: item.currency,
						price_id: item.price_id,
						period_start: item.invoice_period_start,
						period_end: item.invoice_period_end,
						metadata: item.metadata ?? {},
					});
					await retaxPricedLines(invoice.id);
					await recalculateInvoiceTotals(invoice);
					const line = await findOne("invoice_line_items", [
						{ field: "id", value: result.id },
					]);
					return lineItemResponse(line ?? result);
				},
				{ requireTransaction: true },
			),

		findInvoiceItemById: async (itemId: string) => {
			if (!isStorableLineItemId(itemId)) return null;
			const result = await findOne("invoice_line_items", [
				{ field: "id", value: itemId },
			]);
			if (!result) return null;
			return lineItemResponse(result);
		},

		lockInvoiceItem: async (itemId: string) =>
			lineItemResponse((await lockInvoiceLine(itemId)).line),

		updateInvoiceItem: async (itemId: string, data: InvoiceItemUpdateRequest) =>
			runWithTransaction(
				adapter,
				async () => {
					const { invoice, line: existing } = await lockInvoiceLine(itemId);
					const wholeSeconds = (value: Date | null) =>
						value === null ? null : Math.floor(value.getTime() / 1000);
					const movesPeriod = (
						requested: Date | null | undefined,
						stored: Date | null,
					) =>
						requested !== undefined &&
						wholeSeconds(requested) !== wholeSeconds(stored);
					if (
						existing.meter_id &&
						(movesPeriod(data.invoice_period_start, existing.period_start) ||
							movesPeriod(data.invoice_period_end, existing.period_end))
					) {
						throw new ApiError(
							`Invoice item ${addPrefix("invoice_line_items", itemId)} bills meter usage, and its period cannot change`,
							"INVOICE_ITEM_USAGE_PERIOD_FIXED",
							409,
						);
					}
					const keepsUsagePeriod = !!existing.meter_id;

					const amountChanged =
						data.quantity !== undefined || data.unit_amount !== undefined;
					const amount = amountChanged
						? (data.quantity ?? existing.quantity) *
							(data.unit_amount ?? existing.unit_amount)
						: existing.amount;
					if (!Number.isSafeInteger(amount)) {
						throw bodyValidationError(LINE_AMOUNT_LIMIT_MESSAGE);
					}
					const priceId =
						data.price_id !== undefined ? data.price_id : existing.price_id;
					const retax = amountChanged || data.price_id !== undefined;
					if (options.calculateLineTax && retax && !amountChanged) {
						const previousPrice = existing.price_id
							? await findOne("prices", [
									{ field: "id", value: existing.price_id },
								])
							: null;
						if (
							existing.meter_id ||
							previousPrice?.model === "TIERED" ||
							previousPrice?.model === "VOLUME" ||
							previousPrice?.transform_quantity_divide_by
						) {
							throw new ApiError(
								`Invoice line item ${addPrefix("invoice_line_items", itemId)} bills usage or tiered pricing; send quantity and unit_amount with price_id`,
								"INVOICE_ITEM_AMOUNT_REQUIRED",
								409,
							);
						}
					}
					const taxBase =
						amountChanged || !options.calculateLineTax
							? amount
							: existing.quantity * existing.unit_amount;
					if (!Number.isSafeInteger(taxBase)) {
						throw bodyValidationError(LINE_AMOUNT_LIMIT_MESSAGE);
					}
					const discountId =
						data.discount_id === undefined
							? existing.discount_id
							: data.discount_id && stripPrefix(data.discount_id);
					const rediscount =
						data.discount_id !== undefined ||
						(amountChanged && existing.discount_id !== null);
					const discounted =
						rediscount && discountId
							? await lineItemDiscount(discountId, taxBase)
							: null;
					const discountAmount = rediscount
						? (discounted?.amount ?? 0)
						: existing.discount_amount;
					const retaxLine = retax || rediscount;
					const taxed = retaxLine
						? await lineTaxAmount(
								priceId,
								taxBase - discountAmount,
								invoice.customer_id,
							)
						: undefined;

					const result = await update(
						"invoice_line_items",
						[{ field: "id", value: itemId }],
						{
							description: data.description,
							quantity: data.quantity,
							unit_amount: data.unit_amount,
							price_id: data.price_id,
							currency: data.currency,
							period_start: keepsUsagePeriod
								? undefined
								: data.invoice_period_start,
							period_end: keepsUsagePeriod
								? undefined
								: data.invoice_period_end,
							metadata: data.metadata,
							...(rediscount && {
								discount_id: discounted?.id ?? null,
								discount_amount: discountAmount,
							}),
							amount:
								taxed?.net !== undefined
									? taxed.net + discountAmount
									: amountChanged || (options.calculateLineTax && retaxLine)
										? taxBase
										: undefined,
							tax_amount: taxed?.tax,
						},
					);
					if (!result) throw new Error(`Invoice line item ${itemId} not found`);
					if (retaxLine) await retaxPricedLines(invoice.id);
					await recalculateInvoiceTotals(invoice);
					const line = retaxLine
						? await findOne("invoice_line_items", [
								{ field: "id", value: itemId },
							])
						: result;
					return lineItemResponse(line ?? result);
				},
				{ requireTransaction: true },
			),

		deleteInvoiceItem: async (itemId: string) =>
			runWithTransaction(
				adapter,
				async () => {
					const { invoice } = await lockInvoiceLine(itemId);
					await remove("invoice_line_items", [{ field: "id", value: itemId }]);
					await retaxPricedLines(invoice.id);
					await recalculateInvoiceTotals(invoice);
					return {
						id: addPrefix("invoice_line_items", itemId),
						object: "invoice_item" as const,
						deleted: true as const,
					};
				},
				{ requireTransaction: true },
			),
		listInvoiceItems: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						invoice_id?: string;
						price_id?: string;
				  }
				| undefined,
		) => {
			const filters: Where[] = [];

			if (where?.invoice_id)
				filters.push({ field: "invoice_id", value: where.invoice_id });
			if (where?.price_id)
				filters.push({ field: "price_id", value: where.price_id });
			const { rows: results, hasMore } = await cursorPage(
				"invoice_line_items",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(lineItemResponse),
				has_more: hasMore,
			};
		},

		findInvoiceItemsByInvoice: async (invoiceId: string) => {
			const results = await findAllInvoiceLines(findMany, [
				{ field: "invoice_id", value: invoiceId },
			]);

			return results.map(lineItemResponse);
		},

		deleteInvoiceItemsByInvoice: async (invoiceId: string) => {
			await removeMany("invoice_line_items", [
				{ field: "invoice_id", value: invoiceId },
			]);
		},

		createPaymentIntent: async (
			intent: {
				amount: number;
				currency: Currency.KES;
				phone_number: string;
				customer_id: string;
				provider: Providers;
				description?: string;
				subscription_id?: string;
				invoice_id?: string;
				idempotency_key?: string;
				metadata?: Metadata;
			},
			options?: { receivedPayment?: boolean },
		) => {
			const { currency, provider, ...rest } = intent;
			if (!options?.receivedPayment) {
				refuseUnchargeableAmount(intent.amount);
			}
			const timestamps = createTimestampPair();

			const result = await create("payment_intents", {
				...rest,
				test_clock_id: await customerTestClockId(intent.customer_id),
				currency,
				metadata: intent.metadata ?? {},
				payment_provider: provider,
				...timestamps,
			});
			return paymentIntentResponse(result);
		},

		findPaymentIntentById: async (intentId) => {
			const result = await findOne("payment_intents", [
				{ field: "id", value: intentId },
			]);

			if (!result) return null;

			return paymentIntentResponse(result);
		},

		findPaymentIntentByIdempotencyKey: async (key) => {
			const result = await findOne("payment_intents", [
				{ field: "idempotency_key", value: key },
			]);

			if (!result) return null;

			return paymentIntentResponse(result);
		},

		findPaymentIntentByProviderTransactionId: async (transactionId) => {
			const result = await findOne("payment_intents", [
				{ field: "provider_transaction_id", value: transactionId },
			]);

			if (!result) return null;

			return paymentIntentResponse(result);
		},

		updatePaymentIntent: async (
			intentId: string,
			data: {
				amount?: number;
				phone_number?: string;
				description?: string;
				metadata?: Metadata;
				provider_transaction_id?: string;
				provider_metadata?: Record<string, unknown>;
				last_error?: PaymentError | null;
				completed_at?: Date;
				canceled_at?: Date;
				reconciliation_required_at?: Date | null;
			},
		) => {
			const result = await update(
				"payment_intents",
				[{ field: "id", value: intentId }],
				data,
			);
			if (!result) {
				throw new Error(`Payment intent ${intentId} not found`);
			}
			return paymentIntentResponse(result);
		},

		updatePaymentIntentIfUpdatable: async (
			intentId: string,
			data: {
				amount?: number;
				phone_number?: string;
				description?: string;
				metadata?: Metadata;
				provider_metadata?: Record<string, unknown>;
			},
		) => {
			const result = await update(
				"payment_intents",
				[
					{ field: "id", value: intentId },
					{
						field: "status",
						value: UPDATABLE_PAYMENT_INTENT_STATUSES,
						operator: "in",
					},
				],
				data,
			);
			return result ? paymentIntentResponse(result) : null;
		},

		listPaymentIntents: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						customer_id?: string;
						status?: PaymentIntentStatus;
						reconciliation?: boolean;
				  }
				| undefined,
		) => {
			const filters: Where[] = [];

			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.reconciliation)
				filters.push({
					field: "reconciliation_required_at",
					value: null,
					operator: "ne",
				});
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"payment_intents",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(paymentIntentResponse),
				has_more: hasMore,
			};
		},

		findPaymentIntentDunningAttempt: async (paymentIntentId: string) => {
			const intent = await findOne("payment_intents", [
				{ field: "id", value: paymentIntentId },
			]);
			return intent?.dunning_attempt ?? null;
		},

		confirmPaymentIntent: async (
			paymentIntentId: string,
			_data?: PaymentIntentConfirmRequest,
			options?: { require_auto_advance?: boolean; dunning_attempt?: number },
		) => {
			const intent = await findOne("payment_intents", [
				{ field: "id", value: paymentIntentId },
			]);
			if (!intent) return null;
			if (intent.invoice_id) {
				const payable = await update(
					"invoices",
					[
						{ field: "id", value: intent.invoice_id },
						...(options?.require_auto_advance
							? [
									{ field: "status", value: InvoiceStatus.OPEN },
									{ field: "auto_advance", value: true },
								]
							: [
									{
										field: "status",
										value: [InvoiceStatus.OPEN, InvoiceStatus.UNCOLLECTIBLE],
										operator: "in" as const,
									},
								]),
					],
					{ updated_at: realClock.now() },
				);
				if (!payable || intent.amount > Number(payable.amount_due)) {
					return null;
				}
			}
			const result = await update(
				"payment_intents",
				[
					{ field: "id", value: paymentIntentId },
					{
						field: "status",
						value: CONFIRMABLE_PAYMENT_INTENT_STATUSES,
						operator: "in",
					},
				],
				{
					status: PaymentIntentStatus.PROCESSING,
					dunning_attempt: options?.dunning_attempt ?? null,
					provider_metadata: withNewInitiationAttempt({
						provider_metadata: intent.provider_metadata,
					}),
				},
			);
			return result ? paymentIntentResponse(result) : null;
		},

		findPaymentIntentsByCustomer: async (customerId, status) => {
			const filters: Where[] = [{ field: "customer_id", value: customerId }];
			if (status) filters.push({ field: "status", value: status });
			const results = await findMany("payment_intents", filters);
			return results.map(paymentIntentResponse);
		},

		findSucceededPaymentIntentsCompletedBetween: async (from, to) => {
			const results = await findAll("payment_intents", [
				{ field: "status", value: PaymentIntentStatus.SUCCEEDED },
				{ field: "completed_at", value: from, operator: "gte" },
				{ field: "completed_at", value: to, operator: "lte" },
			]);
			return results.map(paymentIntentResponse);
		},

		findPaymentIntentsByInvoice: async (invoiceId) => {
			const results = await findAll("payment_intents", [
				{ field: "invoice_id", value: invoiceId },
			]);
			return results.map(paymentIntentResponse);
		},

		findPaymentIntentsBySubscription: async (subscriptionId) => {
			const results = await findMany("payment_intents", [
				{ field: "subscription_id", value: subscriptionId },
			]);
			return results.map(paymentIntentResponse);
		},

		findStalePaymentIntents: async (before, limit) => {
			const supersededSince = new Date(
				realClock.now().getTime() - SUPERSEDED_PAYMENT_RECOVERY_MS,
			);
			const sources: Array<{ where: Where[]; supersededOnly: boolean }> = [
				{
					supersededOnly: false,
					where: [
						{
							field: "status",
							value: [
								PaymentIntentStatus.PROCESSING,
								PaymentIntentStatus.REQUIRES_ACTION,
							],
							operator: "in",
						},
						{ field: "provider_transaction_id", value: null, operator: "ne" },
						{ field: "updated_at", value: before, operator: "lte" },
						{ field: "test_clock_id", value: null },
					],
				},
				{
					supersededOnly: true,
					where: [
						{ field: "status", value: PaymentIntentStatus.CANCELED },
						{ field: "provider_transaction_id", value: null, operator: "ne" },
						{ field: "canceled_at", value: supersededSince, operator: "gte" },
						{ field: "updated_at", value: before, operator: "lte" },
						{ field: "test_clock_id", value: null },
					],
				},
			];
			const phases: Array<{
				where: Where;
				sortBy: { field: string; direction: "asc" };
			}> = [
				{
					where: { field: "status_checked_at", value: null },
					sortBy: { field: "updated_at", direction: "asc" },
				},
				{
					where: { field: "status_checked_at", value: before, operator: "lte" },
					sortBy: { field: "status_checked_at", direction: "asc" },
				},
			];
			const due: DbPaymentIntent[] = [];
			for (const phase of phases) {
				for (const source of sources) {
					for (let offset = 0; due.length < limit; offset += limit) {
						const page = await findMany(
							"payment_intents",
							[...source.where, phase.where],
							{ limit, offset, sortBy: phase.sortBy },
						);
						for (const row of page) {
							if (due.length >= limit) break;
							if (
								!source.supersededOnly ||
								row.metadata?.cancellation_reason === "payment_superseded"
							) {
								due.push(row);
							}
						}
						if (page.length < limit) break;
					}
				}
			}
			return due.map(paymentIntentResponse);
		},

		markPaymentIntentsStatusChecked: async (paymentIntentIds) => {
			if (paymentIntentIds.length === 0) return 0;
			const checkedAt = realClock.now();
			const rows = await findMany("payment_intents", [
				{ field: "id", value: paymentIntentIds, operator: "in" },
			]);
			let marked = 0;
			for (const row of rows) {
				// Writing updated_at back keeps the row's own time: the column stamps itself on every update.
				marked += await updateMany(
					"payment_intents",
					[
						{ field: "id", value: row.id },
						{
							field: "status",
							value: [
								PaymentIntentStatus.PROCESSING,
								PaymentIntentStatus.REQUIRES_ACTION,
								PaymentIntentStatus.CANCELED,
							],
							operator: "in",
						},
						{
							field: "updated_at",
							value: new Date(row.updated_at.getTime() + 1),
							operator: "lte",
						},
					],
					{ status_checked_at: checkedAt, updated_at: row.updated_at },
				);
			}
			return marked;
		},

		findPaymentIntentsAwaitingStkResult: async (since: Date, limit: number) => {
			const processing = await findMany(
				"payment_intents",
				[{ field: "status", value: PaymentIntentStatus.PROCESSING }],
				{ limit },
			);
			const failed = await findMany(
				"payment_intents",
				[
					{ field: "status", value: PaymentIntentStatus.FAILED },
					{ field: "created_at", value: since, operator: "gte" },
				],
				{ limit, sortBy: { field: "created_at", direction: "desc" } },
			);
			return [
				...new Map(
					[...processing, ...failed].map((intent) => [intent.id, intent]),
				).values(),
			].map(paymentIntentResponse);
		},

		findLivePaymentIntentsInFlight: async (
			customerId: string,
			phoneNumber: string,
		) => {
			const inFlight = new Map<string, DbPaymentIntent>();
			for (const owner of [
				{ field: "customer_id", value: customerId },
				{ field: "phone_number", value: phoneNumber },
			]) {
				const rows = await findMany(
					"payment_intents",
					[
						{ field: "status", value: PaymentIntentStatus.PROCESSING },
						{ field: "test_clock_id", value: null },
						owner,
					],
					{ sortBy: { field: "updated_at", direction: "desc" }, limit: 20 },
				);
				for (const row of rows) inFlight.set(row.id, row);
			}
			return [...inFlight.values()].map(paymentIntentResponse);
		},

		findUnconfirmedPaymentInitiations: async (before: Date, limit: number) => {
			const due: PublicPaymentIntentResponse[] = [];
			for (let offset = 0; due.length < limit; offset += limit) {
				const page = await findMany(
					"payment_intents",
					[
						{ field: "status", value: PaymentIntentStatus.PROCESSING },
						{ field: "provider_transaction_id", value: null },
						{ field: "updated_at", value: before, operator: "lte" },
						{ field: "test_clock_id", value: null },
					],
					{ limit, offset, sortBy: { field: "updated_at", direction: "asc" } },
				);
				for (const row of page) {
					const intent = paymentIntentResponse(row);
					const notBefore = initiationNotBefore(intent);
					if (!notBefore || notBefore <= before) due.push(intent);
				}
				if (page.length < limit) break;
			}
			return due.slice(0, limit);
		},

		updatePaymentIntentStatusIfCurrent: async (
			intentId: string,
			currentStatuses: PaymentIntentStatus[],
			data: {
				status: PaymentIntentStatus;
				metadata?: Metadata;
				provider_transaction_id?: string;
				provider_metadata?: Record<string, unknown>;
				last_error?: PaymentError | null;
				completed_at?: Date | null;
				canceled_at?: Date | null;
				updated_at?: Date;
			},
		) => {
			const result = await update(
				"payment_intents",
				[
					{ field: "id", value: intentId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				data,
			);
			return result ? paymentIntentResponse(result) : null;
		},

		createRefund: async (refund: {
			payment_intent_id: string;
			customer_id: string;
			amount: number;
			currency: Currency.KES;
			reason?: RefundReason;
			provider: Providers;
			description?: string;
			idempotency_key?: string;
			metadata?: Metadata;
			from_balance?: boolean;
			external_reversal?: { provider_reference: string; reversed_at: Date };
		}) => {
			const { currency, provider, reason, external_reversal, ...rest } = refund;
			const timestamps = createTimestampPair();

			const result = await create("refunds", {
				...rest,
				test_clock_id: await customerTestClockId(refund.customer_id),
				currency,
				reason: external_reversal ? "EXTERNAL_REVERSAL" : (reason ?? "OTHER"),
				...(external_reversal
					? {
							status: RefundStatus.SUCCEEDED,
							provider_reference: external_reversal.provider_reference,
							succeeded_at: external_reversal.reversed_at,
						}
					: { status: RefundStatus.PENDING }),
				payment_provider: provider,
				metadata: refund.metadata ?? {},
				...timestamps,
			});
			return refundResponse(result);
		},

		findRefundById: async (refundId: string) => {
			const result = await findOne("refunds", [
				{ field: "id", value: refundId },
			]);
			if (!result) return null;
			return refundResponse(result);
		},

		findRefundByIdempotencyKey: async (key: string) => {
			const result = await findOne("refunds", [
				{ field: "idempotency_key", value: key },
			]);
			if (!result) return null;
			return refundResponse(result);
		},

		findRefundByProviderReference: async (providerReference: string) => {
			const result = await findOne("refunds", [
				{ field: "provider_reference", value: providerReference },
			]);
			if (!result) return null;
			return refundResponse(result);
		},

		findRefundsByPaymentIntent: async (paymentIntentId: string) => {
			const refunds: RefundResponse[] = [];
			for (let offset = 0; ; offset += REFUND_PAGE_SIZE) {
				const page = await findMany(
					"refunds",
					[{ field: "payment_intent_id", value: paymentIntentId }],
					{
						limit: REFUND_PAGE_SIZE,
						offset,
						sortBy: { field: "id", direction: "asc" },
					},
				);
				refunds.push(...page.map(refundResponse));
				if (page.length < REFUND_PAGE_SIZE) return refunds;
			}
		},

		sumRefundAmountByPaymentIntent: async (
			paymentIntentId,
			statuses,
			excludeRefundId,
		) => {
			const [group] = await getAdapterOperations(adapter).sumBy(
				"refunds",
				"payment_intent_id",
				"amount",
				[
					{ field: "payment_intent_id", value: paymentIntentId },
					{ field: "status", value: statuses, operator: "in" },
					...(excludeRefundId
						? [{ field: "id", value: excludeRefundId, operator: "ne" as const }]
						: []),
				],
			);
			return group?.sum ?? 0;
		},

		sumReversedShillingsByPaymentIntent: async (
			paymentIntentId,
			excludeRefundId,
		) => {
			const groups = await countBy("refunds", "amount", [
				{ field: "payment_intent_id", value: paymentIntentId },
				{ field: "status", value: RefundStatus.SUCCEEDED },
				{ field: "id", value: excludeRefundId, operator: "ne" },
			]);
			return groups.reduce(
				(sum, group) =>
					sum + group.count * minorUnitsToShillings(Number(group.key)),
				0,
			);
		},

		lockPaymentIntent: async (paymentIntentId) => {
			await findMany(
				"payment_intents",
				[{ field: "id", value: paymentIntentId }],
				{ limit: 1, lock: "update" },
			);
		},

		updatePaymentIntentUnderLock: async (paymentIntentId, change) =>
			await runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"payment_intents",
					[{ field: "id", value: paymentIntentId }],
					{ limit: 1, lock: "update" },
				);
				if (!row) return null;
				const data = change(paymentIntentResponse(row));
				if (!data) return null;
				const updated = await update(
					"payment_intents",
					[{ field: "id", value: paymentIntentId }],
					data,
				);
				return updated ? paymentIntentResponse(updated) : null;
			}),

		claimPaymentInitiationAttempt: async (
			paymentIntentId: string,
			attempt: string | undefined,
		) =>
			await runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"payment_intents",
					[{ field: "id", value: paymentIntentId }],
					{ limit: 1, lock: "update" },
				);
				if (!row) return { claimed: false as const, paymentIntent: null };
				const paymentIntent = paymentIntentResponse(row);
				const metadata = claimedInitiationMetadata(
					paymentIntent,
					attempt,
					realClock.now(),
				);
				if (!metadata) return { claimed: false as const, paymentIntent };
				const claimed = await update(
					"payment_intents",
					[{ field: "id", value: paymentIntentId }],
					{ provider_metadata: metadata },
				);
				return {
					claimed: true as const,
					paymentIntent: paymentIntentResponse(claimed!),
				};
			}),
		lockRefund: async (refundId) => {
			const [row] = await findMany(
				"refunds",
				[{ field: "id", value: refundId }],
				{ limit: 1, lock: "update" },
			);
			return row ? refundResponse(row) : null;
		},

		findStaleProcessingRefunds: async (before, limit) => {
			const results = await findMany(
				"refunds",
				[
					{ field: "status", value: RefundStatus.PROCESSING },
					{ field: "updated_at", value: before, operator: "lte" },
					{ field: "test_clock_id", value: null },
				],
				{
					limit,
					sortBy: { field: "updated_at", direction: "asc" },
				},
			);
			return results.map(refundResponse);
		},

		touchProcessingRefunds: async (refundIds) => {
			if (refundIds.length === 0) return 0;
			return updateMany(
				"refunds",
				[
					{ field: "id", value: refundIds, operator: "in" },
					{ field: "status", value: RefundStatus.PROCESSING },
				],
				{ updated_at: realClock.now() },
			);
		},

		updateRefund: async (
			refundId: string,
			data: {
				transaction_id?: string | null;
				provider_reference?: string | null;
				provider_metadata?: Record<string, unknown>;
				last_error?: PaymentError | null;
				metadata?: Metadata;
			},
		) => {
			const result = await update(
				"refunds",
				[{ field: "id", value: refundId }],
				data,
			);
			if (!result) {
				throw new Error(`Refund ${refundId} not found`);
			}
			return refundResponse(result);
		},

		updateRefundStatusIfCurrent: async (
			refundId: string,
			currentStatuses: RefundStatus[],
			data: {
				status: RefundStatus;
				provider_reference?: string | null;
				provider_metadata?: Record<string, unknown>;
				last_error?: PaymentError | null;
				succeeded_at?: Date | null;
				failed_at?: Date | null;
				canceled_at?: Date | null;
			},
		) => {
			const result = await update(
				"refunds",
				[
					{ field: "id", value: refundId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				data,
			);
			return result ? refundResponse(result) : null;
		},

		listRefunds: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						payment_intent_id?: string;
						customer_id?: string;
						status?: RefundStatus;
						created_gt?: Date;
						created_gte?: Date;
						created_lt?: Date;
						created_lte?: Date;
				  }
				| undefined,
		) => {
			const filters: Where[] = [];

			if (where?.payment_intent_id)
				filters.push({
					field: "payment_intent_id",
					value: where.payment_intent_id,
				});
			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.status) filters.push({ field: "status", value: where.status });
			if (where?.created_gt)
				filters.push({
					field: "created_at",
					value: where.created_gt,
					operator: "gt",
				});
			if (where?.created_gte)
				filters.push({
					field: "created_at",
					value: where.created_gte,
					operator: "gte",
				});
			if (where?.created_lt)
				filters.push({
					field: "created_at",
					value: where.created_lt,
					operator: "lt",
				});
			if (where?.created_lte)
				filters.push({
					field: "created_at",
					value: where.created_lte,
					operator: "lte",
				});
			const { rows: results, hasMore } = await cursorPage("refunds", filters, {
				limit,
				startingAfter: starting_after,
				endingBefore: ending_before,
			});

			return {
				object: "list" as const,
				data: results.map(refundResponse),
				has_more: hasMore,
			};
		},

		createBenefit: async (benefit) => {
			const timestamps = createTimestampPair();
			const result = await create("benefits", {
				type: benefit.type,
				name: benefit.name,
				slug: benefit.slug,
				description: benefit.description ?? null,
				properties: benefit.properties ?? {},
				active: benefit.active ?? true,
				metadata: benefit.metadata ?? null,
				...timestamps,
			});
			return benefitResponse(result);
		},

		findBenefitById: async (benefitId) => {
			const result = await findOne("benefits", [
				{ field: "id", value: benefitId },
				{ field: "deleted", value: false },
			]);
			return result ? benefitResponse(result) : null;
		},

		findBenefitsByIds: async (benefitIds) => {
			if (benefitIds.length === 0) return [];
			const results = await findMany("benefits", [
				{ field: "id", value: benefitIds, operator: "in" },
				{ field: "deleted", value: false },
			]);
			return results.map(benefitResponse);
		},

		updateBenefit: async (benefitId, data) => {
			const result = await update(
				"benefits",
				[
					{ field: "id", value: benefitId },
					{ field: "deleted", value: false },
				],
				data,
			);
			if (!result) throw new Error(`Benefit ${benefitId} not found`);
			return benefitResponse(result);
		},

		softDeleteBenefit: async (benefitId) => {
			const result = await update(
				"benefits",
				[
					{ field: "id", value: benefitId },
					{ field: "deleted", value: false },
				],
				{ deleted: true, deleted_at: realClock.now(), active: false },
			);
			return result ? benefitResponse(result) : null;
		},

		countGrantedGrantsForBenefit: async (benefitId) => {
			return count("benefit_grants", [
				{ field: "benefit_id", value: benefitId },
				{ field: "status", value: "GRANTED" },
			]);
		},

		revokeUngrantedGrantsForBenefit: async (benefitId) => {
			return updateMany(
				"benefit_grants",
				[
					{ field: "benefit_id", value: benefitId },
					{
						field: "status",
						value: REVOCABLE_ON_BENEFIT_DELETE_GRANT_STATUSES,
						operator: "in",
					},
				],
				{ status: "REVOKED", revoked_at: now() },
			);
		},

		listBenefits: async (limit, starting_after, ending_before, where) => {
			const filters: Where[] = [{ field: "deleted", value: false }];
			if (where?.type) filters.push({ field: "type", value: where.type });
			if (where?.active !== undefined)
				filters.push({ field: "active", value: where.active });
			const { rows: results, hasMore } = await cursorPage("benefits", filters, {
				limit,
				startingAfter: starting_after,
				endingBefore: ending_before,
			});

			return {
				object: "list" as const,
				data: results.map(benefitResponse),
				has_more: hasMore,
			} satisfies AdapterList<BenefitListResponse>;
		},

		findProductBenefit: async (productId, benefitId) => {
			const result = await findOne("product_benefits", [
				{ field: "product_id", value: productId },
				{ field: "benefit_id", value: benefitId },
			]);
			return result
				? {
						product_id: result.product_id,
						benefit_id: result.benefit_id,
						created_at: result.created_at,
					}
				: null;
		},

		attachProductBenefit: async (productId, benefitId) => {
			const created = await create("product_benefits", {
				product_id: productId,
				benefit_id: benefitId,
			});
			const benefit = await findOne("benefits", [
				{ field: "id", value: benefitId },
			]);
			if (!benefit) throw new Error(`Benefit ${benefitId} not found`);
			return {
				object: "product_benefit" as const,
				product_id: addPrefix("products", created.product_id),
				benefit_id: addPrefix("benefits", created.benefit_id),
				benefit: benefitResponse(benefit),
				created_at: Math.floor(created.created_at.getTime() / 1000),
			} satisfies ProductBenefitResponse;
		},

		detachProductBenefit: async (productId, benefitId) => {
			const existing = await findOne("product_benefits", [
				{ field: "product_id", value: productId },
				{ field: "benefit_id", value: benefitId },
			]);
			if (!existing) return false;
			await remove("product_benefits", [{ field: "id", value: existing.id }]);
			return true;
		},

		listProductBenefits: async (
			productId,
			limit,
			starting_after,
			ending_before,
		) => {
			const linkCursor = async (
				param: CursorParam,
				benefitId: string | undefined,
			) => {
				if (benefitId === undefined) return undefined;
				const link = await findOne("product_benefits", [
					{ field: "product_id", value: productId },
					{ field: "benefit_id", value: benefitId },
				]);
				if (!link) throw new InvalidCursorError(param);
				return link.id;
			};
			const linkedBenefitIds = (
				await findMany("product_benefits", [
					{ field: "product_id", value: productId },
				])
			).map((link) => link.benefit_id);
			const deletedBenefitIds =
				linkedBenefitIds.length === 0
					? []
					: (
							await findMany("benefits", [
								{ field: "id", value: linkedBenefitIds, operator: "in" },
								{ field: "deleted", value: true },
							])
						).map((benefit) => benefit.id);
			const { rows: links, hasMore } = await cursorPage(
				"product_benefits",
				[
					{ field: "product_id", value: productId },
					...(deletedBenefitIds.length === 0
						? []
						: [
								{
									field: "benefit_id",
									value: deletedBenefitIds,
									operator: "not_in" as const,
								},
							]),
				],
				{
					limit,
					startingAfter: await linkCursor("starting_after", starting_after),
					endingBefore: await linkCursor("ending_before", ending_before),
				},
			);
			const benefits =
				links.length === 0
					? []
					: await findMany("benefits", [
							{
								field: "id",
								value: links.map((link) => link.benefit_id),
								operator: "in",
							},
							{ field: "deleted", value: false },
						]);
			const benefitsById = new Map(
				benefits.map((benefit) => [benefit.id, benefit]),
			);
			const data: ProductBenefitResponse[] = links.flatMap((link) => {
				const benefit = benefitsById.get(link.benefit_id);
				return benefit
					? [
							{
								object: "product_benefit" as const,
								product_id: addPrefix("products", link.product_id),
								benefit_id: addPrefix("benefits", link.benefit_id),
								benefit: benefitResponse(benefit),
								created_at: Math.floor(link.created_at.getTime() / 1000),
							},
						]
					: [];
			});
			return {
				object: "list" as const,
				data,
				has_more: hasMore,
			};
		},

		findBenefitsForProducts: async (productIds) => {
			if (productIds.length === 0) return [];
			const links = await findMany("product_benefits", [
				{ field: "product_id", value: productIds, operator: "in" },
			]);
			const seen = new Set<string>();
			const benefits: BenefitResponse[] = [];
			for (const link of links) {
				if (seen.has(link.benefit_id)) continue;
				seen.add(link.benefit_id);
				const benefit = await findOne("benefits", [
					{ field: "id", value: link.benefit_id },
					{ field: "deleted", value: false },
					{ field: "active", value: true },
				]);
				if (benefit) benefits.push(benefitResponse(benefit));
			}
			return benefits;
		},

		findCarriedBenefitIds: async (subscriptionId) => {
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);
			if (items.length === 0) return [];
			const prices = await findMany("prices", [
				{
					field: "id",
					value: [...new Set(items.map((item) => item.price_id))],
					operator: "in",
				},
			]);
			if (prices.length === 0) return [];
			const links = await findMany("product_benefits", [
				{
					field: "product_id",
					value: [...new Set(prices.map((price) => price.product_id))],
					operator: "in",
				},
			]);
			if (links.length === 0) return [];
			const benefits = await findMany("benefits", [
				{
					field: "id",
					value: [...new Set(links.map((link) => link.benefit_id))],
					operator: "in",
				},
				{ field: "deleted", value: false },
			]);
			return benefits.map((benefit) => addPrefix("benefits", benefit.id));
		},

		// A share lock lets grants of one benefit run in parallel while blocking the delete's exclusive row lock.
		shareLockLiveBenefit: async (benefitId) => {
			const rows = await findMany(
				"benefits",
				[
					{ field: "id", value: benefitId },
					{ field: "deleted", value: false },
				],
				{ limit: 1, lock: "share" },
			);
			return rows.length > 0;
		},

		findBenefitGrantById: async (grantId) => {
			const result = await findOne("benefit_grants", [
				{ field: "id", value: grantId },
			]);
			return result ? benefitGrantResponse(result) : null;
		},

		listBenefitGrants: async (limit, starting_after, ending_before, where) => {
			const filters: Where[] = [];
			if (where?.benefit_id)
				filters.push({ field: "benefit_id", value: where.benefit_id });
			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.subscription_id)
				filters.push({
					field: "subscription_id",
					value: where.subscription_id,
				});
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"benefit_grants",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(benefitGrantResponse),
				has_more: hasMore,
			} satisfies AdapterList<BenefitGrantListResponse>;
		},

		findBenefitGrantByScope: async (
			benefitId,
			customerId,
			subscriptionId,
			paymentIntentId,
		) => {
			const filters: Where[] = [
				{ field: "benefit_id", value: benefitId },
				{ field: "customer_id", value: customerId },
			];
			if (subscriptionId) {
				filters.push({ field: "subscription_id", value: subscriptionId });
			} else {
				filters.push({ field: "subscription_id", value: null });
				if (paymentIntentId !== undefined) {
					filters.push({ field: "payment_intent_id", value: paymentIntentId });
				}
			}
			const result = await findOne("benefit_grants", filters);
			return result ? benefitGrantResponse(result) : null;
		},
		findBenefitGrantsByPaymentIntent: async (paymentIntentId) => {
			const results = await findMany("benefit_grants", [
				{ field: "payment_intent_id", value: paymentIntentId },
			]);
			return results.map(benefitGrantResponse);
		},

		createBenefitGrant: async (grant) => {
			const timestamps = createTimestampPair();
			const result = await create("benefit_grants", {
				benefit_id: grant.benefit_id,
				customer_id: grant.customer_id,
				subscription_id: grant.subscription_id ?? null,
				payment_intent_id: grant.payment_intent_id ?? null,
				status: "PENDING",
				properties: grant.properties ?? {},
				metadata: grant.metadata ?? null,
				...timestamps,
			});
			return benefitGrantResponse(result);
		},

		updateBenefitGrantStatusIfCurrent: async (
			grantId,
			currentStatuses,
			data,
		) => {
			const result = await update(
				"benefit_grants",
				[
					{ field: "id", value: grantId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				data,
			);
			return result ? benefitGrantResponse(result) : null;
		},

		findBenefitGrantsDueForExpiry: async (before, limit) =>
			(
				await findMany(
					"benefit_grants",
					[
						{ field: "status", value: "GRANTED" },
						{ field: "expires_at", value: before, operator: "lte" },
					],
					{ limit, sortBy: { field: "expires_at", direction: "asc" } },
				)
			).map(benefitGrantResponse),

		findGrantedBenefitGrantsForScope: async (customerId, subscriptionId) => {
			const results = await findMany("benefit_grants", [
				{ field: "customer_id", value: customerId },
				{ field: "subscription_id", value: subscriptionId },
				{ field: "status", value: "GRANTED" },
			]);
			return results.map(benefitGrantResponse);
		},

		findGrantedBenefitGrantsByCustomer: async (customerId) => {
			const results = await findMany("benefit_grants", [
				{ field: "customer_id", value: customerId },
				{ field: "status", value: "GRANTED" },
			]);
			return results.map(benefitGrantResponse);
		},

		createBenefitFulfillment: async (input) => {
			const timestamps = createTimestampPair();
			const result = await create("benefit_fulfillments", {
				benefit_grant_id: input.benefit_grant_id,
				provider: input.provider,
				status: input.status ?? "PENDING",
				external_ref: input.external_ref ?? null,
				attempts: 0,
				last_error: null,
				delivered_at:
					input.status === "DELIVERED" ? timestamps.updated_at : null,
				metadata: input.metadata ?? null,
				...timestamps,
			});
			return benefitFulfillmentResponse(result);
		},

		findBenefitFulfillmentByGrantAndProvider: async (grantId, provider) => {
			const result = await findOne("benefit_fulfillments", [
				{ field: "benefit_grant_id", value: grantId },
				{ field: "provider", value: provider },
			]);
			return result ? benefitFulfillmentResponse(result) : null;
		},

		findBenefitFulfillmentsByGrant: async (grantId) => {
			const results = await findMany("benefit_fulfillments", [
				{ field: "benefit_grant_id", value: grantId },
			]);
			return results.map(benefitFulfillmentResponse);
		},

		findBenefitFulfillmentsByCustomer: async (customerId) => {
			const grants = await findMany("benefit_grants", [
				{ field: "customer_id", value: customerId },
			]);
			if (grants.length === 0) return [];
			const results = await findMany("benefit_fulfillments", [
				{
					field: "benefit_grant_id",
					value: grants.map((grant) => grant.id),
					operator: "in",
				},
			]);
			return results.map(benefitFulfillmentResponse);
		},

		findBenefitFulfillmentsByGrants: async (grantIds) => {
			if (grantIds.length === 0) return [];
			const results = await findMany("benefit_fulfillments", [
				{ field: "benefit_grant_id", value: grantIds, operator: "in" },
			]);
			return results.map(benefitFulfillmentResponse);
		},

		findStalePendingBenefitFulfillments: async (staleBefore, limit) => {
			const results = await findMany(
				"benefit_fulfillments",
				[
					{ field: "status", value: BenefitFulfillmentStatus.PENDING },
					{ field: "updated_at", value: staleBefore, operator: "lte" },
				],
				{
					limit,
					sortBy: { field: "updated_at", direction: "asc" },
				},
			);
			return results.map(benefitFulfillmentResponse);
		},

		findStaleRetriableFailedBenefitFulfillments: async (
			staleBefore,
			maxAttempts,
			limit,
		) => {
			const results = await findMany(
				"benefit_fulfillments",
				[
					{ field: "status", value: BenefitFulfillmentStatus.FAILED },
					{ field: "attempts", value: maxAttempts, operator: "lt" },
					{ field: "updated_at", value: staleBefore, operator: "lte" },
				],
				{
					limit,
					sortBy: { field: "updated_at", direction: "asc" },
				},
			);
			return results.map(benefitFulfillmentResponse);
		},

		updateBenefitFulfillmentStatusIfCurrent: async (
			fulfillmentId,
			currentStatuses,
			patch,
		) => {
			const data: Record<string, unknown> = { status: patch.status };
			if (patch.status === "DELIVERED") data.delivered_at = realClock.now();
			if (patch.external_ref !== undefined)
				data.external_ref = patch.external_ref;
			if (patch.attempts !== undefined) data.attempts = patch.attempts;
			if (patch.last_error !== undefined) data.last_error = patch.last_error;
			if (patch.metadata !== undefined) data.metadata = patch.metadata;
			const result = await update(
				"benefit_fulfillments",
				[
					{ field: "id", value: fulfillmentId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				data,
			);
			return result ? benefitFulfillmentResponse(result) : null;
		},

		upsertBenefitOauthLink: async (input) => {
			const mutableFields = {
				external_id: input.external_id,
				external_username: input.external_username ?? null,
				access_token: input.access_token ?? null,
				refresh_token: input.refresh_token ?? null,
				scopes: input.scopes ?? null,
				expires_at: input.expires_at ?? null,
				metadata: input.metadata ?? null,
			};
			const findExisting = () =>
				findOne("benefit_oauth_links", [
					{ field: "customer_id", value: input.customer_id },
					{ field: "provider", value: input.provider },
				]);
			const applyUpdate = async (id: string) => {
				const updated = await update(
					"benefit_oauth_links",
					[{ field: "id", value: id }],
					{ ...mutableFields, updated_at: realClock.now() },
				);
				if (!updated)
					throw new Error(`Benefit OAuth link ${id} vanished during upsert`);
				return benefitOauthLinkResponse(updated);
			};

			const existing = await findExisting();
			if (existing) return applyUpdate(existing.id);

			try {
				const timestamps = createTimestampPair();
				const result = await runInSavepoint(() =>
					create("benefit_oauth_links", {
						customer_id: input.customer_id,
						provider: input.provider,
						...mutableFields,
						...timestamps,
					}),
				);
				return benefitOauthLinkResponse(result);
			} catch (error) {
				if (isUniqueConstraintViolation(error)) {
					const raced = await findExisting();
					if (raced) return applyUpdate(raced.id);
				}
				throw error;
			}
		},

		findBenefitOauthLink: async (customerId, provider) => {
			const result = await findOne("benefit_oauth_links", [
				{ field: "customer_id", value: customerId },
				{ field: "provider", value: provider },
			]);
			return result ? benefitOauthLinkResponse(result) : null;
		},

		findBenefitOauthLinkProviders: async (customerId) => {
			const results = await findMany("benefit_oauth_links", [
				{ field: "customer_id", value: customerId },
			]);
			return results.map((link) => link.provider);
		},

		createBenefitFile: async (input) => {
			const timestamps = createTimestampPair();
			const result = await create("benefit_files", {
				benefit_id: input.benefit_id,
				storage_key: input.storage_key,
				filename: input.filename,
				size: input.size,
				content_type: input.content_type ?? null,
				checksum: input.checksum ?? null,
				metadata: input.metadata ?? null,
				...timestamps,
			});
			return benefitFileResponse(result);
		},

		findBenefitFilesByBenefit: async (benefitId) => {
			const results = await findMany("benefit_files", [
				{ field: "benefit_id", value: benefitId },
			]);
			return results.map(benefitFileResponse);
		},

		listBenefitFiles: async (
			benefitId,
			limit,
			starting_after,
			ending_before,
		) => {
			const { rows, hasMore } = await cursorPage(
				"benefit_files",
				[{ field: "benefit_id", value: benefitId }],
				{ limit, startingAfter: starting_after, endingBefore: ending_before },
			);
			return {
				object: "list" as const,
				data: rows.map(benefitFileResponse),
				has_more: hasMore,
			};
		},

		findBenefitFilesByBenefits: async (benefitIds) => {
			if (benefitIds.length === 0) return [];
			const results = await findMany("benefit_files", [
				{ field: "benefit_id", value: benefitIds, operator: "in" },
			]);
			return results.map(benefitFileResponse);
		},

		findBenefitFileById: async (benefitFileId) => {
			const result = await findOne("benefit_files", [
				{ field: "id", value: benefitFileId },
			]);
			return result
				? { ...benefitFileResponse(result), storage_key: result.storage_key }
				: null;
		},

		deleteBenefitFile: async (benefitFileId) => {
			const existing = await findOne("benefit_files", [
				{ field: "id", value: benefitFileId },
			]);
			if (!existing) return false;
			await remove("benefit_files", [{ field: "id", value: benefitFileId }]);
			return true;
		},

		createLicenseKey: async (input) => {
			const timestamps = createTimestampPair();
			const result = await create("license_keys", {
				benefit_grant_id: input.benefit_grant_id,
				customer_id: input.customer_id,
				...licenseKeys.storedFields(input.key),
				display_key: input.display_key,
				status: "GRANTED",
				limit_activations: input.limit_activations ?? null,
				limit_usage: input.limit_usage ?? null,
				usage: 0,
				validations: 0,
				expires_at: input.expires_at ?? null,
				metadata: input.metadata ?? null,
				...timestamps,
			});
			return licenseKeys.toResponse(result);
		},

		findLicenseKeyById: async (licenseKeyId) => {
			const result = await findOne("license_keys", [
				{ field: "id", value: licenseKeyId },
			]);
			return result ? licenseKeys.toResponse(result) : null;
		},

		findLicenseKeyByKey: (key) => licenseKeys.findByKey(key),

		sealLegacyLicenseKeys: () => licenseKeys.sealLegacyKeys(),

		lockLicenseKey: async (licenseKeyId) => {
			const result = await update(
				"license_keys",
				[{ field: "id", value: licenseKeyId }],
				{ updated_at: realClock.now() },
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		findLicenseKeysByGrant: async (benefitGrantId) => {
			const results = await findMany("license_keys", [
				{ field: "benefit_grant_id", value: benefitGrantId },
			]);
			return results.map(licenseKeys.toResponse);
		},

		findLicenseKeysByGrants: async (grantIds) => {
			if (grantIds.length === 0) return [];
			const results = await findMany("license_keys", [
				{ field: "benefit_grant_id", value: grantIds, operator: "in" },
			]);
			return results.map(licenseKeys.toResponse);
		},

		updateLicenseKeyStatusIfCurrent: async (
			licenseKeyId,
			currentStatuses,
			status,
		) => {
			const result = await update(
				"license_keys",
				[
					{ field: "id", value: licenseKeyId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				{ status },
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		revokeLicenseKeyForGrant: async (licenseKeyId) => {
			const result = await update(
				"license_keys",
				[
					{ field: "id", value: licenseKeyId },
					{
						field: "status",
						value: GRANT_REVOCABLE_LICENSE_KEY_STATUSES,
						operator: "in",
					},
				],
				{ status: LicenseKeyStatus.REVOKED, revoked_by_grant: true },
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		reactivateLicenseKeyRevokedByGrant: async (licenseKeyId) => {
			const result = await update(
				"license_keys",
				[
					{ field: "id", value: licenseKeyId },
					{
						field: "status",
						value: GRANT_RESTORABLE_LICENSE_KEY_STATUSES,
						operator: "in",
					},
					{ field: "revoked_by_grant", value: true },
				],
				{ status: LicenseKeyStatus.GRANTED, revoked_by_grant: false },
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		updateLicenseKey: async (licenseKeyId, input) => {
			const data: Record<string, unknown> = {};
			if (input.limit_activations !== undefined)
				data.limit_activations = input.limit_activations;
			if (input.limit_usage !== undefined) data.limit_usage = input.limit_usage;
			if (input.expires_at !== undefined)
				data.expires_at =
					input.expires_at === null ? null : new Date(input.expires_at * 1000);
			if (Object.keys(data).length === 0) {
				const existing = await findOne("license_keys", [
					{ field: "id", value: licenseKeyId },
				]);
				return existing ? licenseKeys.toResponse(existing) : null;
			}
			const result = await update(
				"license_keys",
				[{ field: "id", value: licenseKeyId }],
				data,
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		incrementLicenseKeyUsage: async (licenseKeyId, amount) => {
			const current = await findOne("license_keys", [
				{ field: "id", value: licenseKeyId },
			]);
			if (!current) return null;
			if (
				current.limit_usage !== null &&
				current.usage + amount > current.limit_usage
			) {
				return null;
			}
			const result = await update(
				"license_keys",
				[
					{ field: "id", value: licenseKeyId },
					{ field: "usage", value: current.usage },
				],
				{ usage: current.usage + amount },
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		recordLicenseKeyValidation: async (licenseKeyId) => {
			const current = await findOne("license_keys", [
				{ field: "id", value: licenseKeyId },
			]);
			if (!current) return null;
			const result = await update(
				"license_keys",
				[{ field: "id", value: licenseKeyId }],
				{
					validations: (current.validations ?? 0) + 1,
					last_validated_at: realClock.now(),
				},
			);
			return result ? licenseKeys.toResponse(result) : null;
		},

		findLicenseKeyActivationByLabel: async (licenseKeyId, label) => {
			const result = await findOne("license_key_activations", [
				{ field: "license_key_id", value: licenseKeyId },
				{ field: "label", value: label },
				{ field: "deleted", value: false },
			]);
			return result ? licenseKeyActivationResponse(result) : null;
		},

		countLicenseKeyActivations: async (licenseKeyId) => {
			return count("license_key_activations", [
				{ field: "license_key_id", value: licenseKeyId },
				{ field: "deleted", value: false },
			]);
		},

		createLicenseKeyActivation: async (input) => {
			const timestamps = createTimestampPair();
			const result = await create("license_key_activations", {
				license_key_id: input.license_key_id,
				label: input.label,
				conditions: {},
				meta: {},
				...timestamps,
			});
			return licenseKeyActivationResponse(result);
		},

		listLicenseKeyActivations: async (
			licenseKeyId,
			limit,
			starting_after,
			ending_before,
		) => {
			const { rows, hasMore } = await cursorPage(
				"license_key_activations",
				[
					{ field: "license_key_id", value: licenseKeyId },
					{ field: "deleted", value: false },
				],
				{ limit, startingAfter: starting_after, endingBefore: ending_before },
			);
			return {
				object: "list" as const,
				data: rows.map(licenseKeyActivationResponse),
				has_more: hasMore,
			} satisfies AdapterList<LicenseKeyActivationListResponse>;
		},

		deleteLicenseKeyActivation: async (licenseKeyId, activationId) => {
			const result = await update(
				"license_key_activations",
				[
					{ field: "id", value: activationId },
					{ field: "license_key_id", value: licenseKeyId },
					{ field: "deleted", value: false },
				],
				{ deleted: true, deleted_at: realClock.now() },
			);
			return result !== null;
		},

		listLicenseKeys: async (limit, starting_after, ending_before, where) => {
			const filters: Where[] = [];
			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"license_keys",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(licenseKeys.toResponse),
				has_more: hasMore,
			} satisfies AdapterList<LicenseKeyListResponse>;
		},

		createMeter: async (input: MeterCreate): Promise<MeterResponse> => {
			const timestamps = createTimestampPair();
			const result = await create("meters", {
				name: input.name,
				slug: input.slug,
				event_name: input.event_name,
				filter: input.filter ?? null,
				aggregation: input.aggregation,
				aggregation_property: input.aggregation_property ?? null,
				active: input.active,
				metadata: input.metadata ?? {},
				...timestamps,
			});
			return meterResponse(result);
		},

		rebuildMeterUsageRollups: async (
			meterId: string,
			customerId?: string,
			markReady?: boolean,
		) =>
			rebuildMeterRollups(adapter, rollupOps, meterId, {
				customerId,
				markReady,
			}),

		findMeterById: async (meterId: string) => {
			const result = await findOne("meters", [{ field: "id", value: meterId }]);
			return result ? meterResponse(result) : null;
		},

		findMeterBySlug: async (slug: string) => {
			const result = await findOne("meters", [{ field: "slug", value: slug }]);
			return result ? meterResponse(result) : null;
		},

		findMetersBySlugs: async (slugs: string[]) => {
			if (slugs.length === 0) return [];
			const results = await findMany("meters", [
				{ field: "slug", value: slugs, operator: "in" },
			]);
			return results.map(meterResponse);
		},

		updateMeter: async (meterId: string, input: MeterUpdate) => {
			const existing = await findOne("meters", [
				{ field: "id", value: meterId },
			]);
			if (!existing) throw new Error(`Meter ${meterId} not found`);
			const existingFilter = existing.filter ?? null;
			const billingFieldChanged =
				(input.event_name !== undefined &&
					input.event_name !== existing.event_name) ||
				(input.filter !== undefined &&
					!(
						isJsonSubset(input.filter, existingFilter) &&
						isJsonSubset(existingFilter, input.filter)
					)) ||
				(input.aggregation !== undefined &&
					input.aggregation !== existing.aggregation) ||
				(input.aggregation_property !== undefined &&
					input.aggregation_property !== existing.aggregation_property);
			if (billingFieldChanged) {
				const inUse =
					(await findOne("prices", [{ field: "meter_id", value: meterId }])) ??
					(await findOne("subscription_items", [
						{ field: "meter_id", value: meterId },
					]));
				if (inUse) {
					throw new ApiError(
						`Meter ${meterId} is used by a price, so its event_name, filter, aggregation and aggregation_property cannot change`,
						"METER_IN_USE",
						409,
					);
				}
			}
			const aggregation = input.aggregation ?? existing.aggregation;
			const aggregationProperty =
				input.aggregation_property !== undefined
					? input.aggregation_property
					: existing.aggregation_property;
			if (
				(aggregation === "COUNT" && aggregationProperty !== null) ||
				(aggregation !== "COUNT" && !aggregationProperty)
			) {
				throw new Error(
					"COUNT cannot have aggregation_property; all other aggregations require it",
				);
			}
			const updated = await runWithTransaction(adapter, async () => {
				if (input.active === false && existing.active) {
					await findMany("meters", [{ field: "id", value: meterId }], {
						limit: 1,
						lock: "update",
					});
					for (let offset = 0; ; offset += SUBSCRIPTION_ITEM_PAGE) {
						const prices = await findMany(
							"prices",
							[{ field: "meter_id", value: meterId }],
							{
								limit: SUBSCRIPTION_ITEM_PAGE,
								offset,
								sortBy: { field: "id", direction: "asc" },
							},
						);
						if (prices.length === 0) break;
						const priceFilter: Where = {
							field: "price_id",
							value: prices.map((price) => price.id),
							operator: "in",
						};
						const live =
							(await findLiveSubscriptionWithItems([
								priceFilter,
								{ field: "ended_at", value: null },
							])) ?? (await findSubscriptionBillingEndedItems([priceFilter]));
						if (live) {
							throw new ApiError(
								`Meter ${addPrefix("meters", meterId)} is billed by subscription ${addPrefix("subscriptions", live.id)} in ${live.status} status, so it cannot be deactivated`,
								"METER_IN_USE",
								409,
								{ subscription_id: addPrefix("subscriptions", live.id) },
							);
						}
						if (prices.length < SUBSCRIPTION_ITEM_PAGE) break;
					}
				}
				const result = await update(
					"meters",
					[{ field: "id", value: meterId }],
					{
						name: input.name,
						event_name: input.event_name,
						filter: input.filter,
						aggregation: input.aggregation,
						aggregation_property: input.aggregation_property,
						active: input.active,
						metadata: input.metadata,
						...(billingFieldChanged ? { rollups_ready_at: null } : {}),
						updated_at: realClock.now(),
					},
				);
				if (!result) throw new Error(`Meter ${meterId} not found`);
				return result;
			});
			return meterResponse(updated);
		},

		listMeters: async (
			limit,
			startingAfter,
			endingBefore,
			where,
		): Promise<AdapterList<MeterListResponse>> => {
			const filters: Where[] = [];
			if (where?.active !== undefined) {
				filters.push({ field: "active", value: where.active });
			}
			if (where?.event_name) {
				filters.push({ field: "event_name", value: where.event_name });
			}
			const { rows: results, hasMore } = await cursorPage("meters", filters, {
				limit,
				startingAfter,
				endingBefore,
			});
			return {
				object: "list",
				data: results.map(meterResponse),
				has_more: hasMore,
			};
		},

		createUsageEvent: async (
			input: UsageEventCreate,
			options?: UsageWriteOptions,
		): Promise<UsageEventResponse> => {
			const customer = await findOne("customers", [
				{ field: "external_id", value: input.external_customer_id },
				{ field: "deleted", value: false },
			]);
			if (!customer) {
				throw new ApiError(
					`Customer with external_id '${input.external_customer_id}' not found`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}
			const replayKey: Where[] = [
				{ field: "customer_id", value: customer.id },
				{ field: "name", value: input.event_name },
				{ field: "idempotency_key", value: input.idempotency_key },
			];
			const existing = await findOne("usage_events", replayKey);
			if (existing) return usageEventResponse(existing);

			const activeMeters = await findMany("meters", [
				{ field: "event_name", value: input.event_name },
				{ field: "active", value: true },
			]);
			if (activeMeters.length === 0) {
				throw new ApiError(
					`No active meter accepts event '${input.event_name}'`,
					"NO_ACTIVE_METER",
					400,
				);
			}
			const acceptingMeterIds = new Set<string>();
			for (const meter of activeMeters) {
				if (meter.filter && !isJsonSubset(meter.filter, input.properties)) {
					continue;
				}
				acceptingMeterIds.add(meter.id);
				const property = meter.aggregation_property;
				if (meter.aggregation === "COUNT" || !property) continue;
				if (meter.aggregation === "UNIQUE_COUNT") {
					if (readUniqueMeterValue(input.properties, property) === undefined) {
						throw new ApiError(
							`Event property '${property}' must be a string or an integer`,
							"INVALID_METER_PROPERTY",
							400,
						);
					}
					continue;
				}
				const value = readMeterProperty(input.properties, property);
				if (value === undefined || value > MAX_METER_VALUE) {
					throw new ApiError(
						`Event property '${property}' must be an integer from 0 to ${MAX_METER_VALUE}`,
						"INVALID_METER_PROPERTY",
						400,
					);
				}
			}
			try {
				const result = await runWithTransaction(
					adapter,
					async () => {
						const closedItem = await invoicedItemForUsage(
							customer.id,
							input.timestamp,
							acceptingMeterIds,
						);
						if (closedItem) {
							throw new ApiError(
								`Event timestamp ${input.timestamp.toISOString()} falls before the open billing period of subscription ${addPrefix("subscriptions", closedItem.subscription_id)}, which is already invoiced`,
								"TIMESTAMP_IN_INVOICED_PERIOD",
								400,
							);
						}
						const checkUsageCaps = await usageAlerts.guardUsageCaps(
							{ customer_id: customer.id, meter_ids: [...acceptingMeterIds] },
							input.timestamp,
							{ properties: input.properties },
						);
						const created = await create("usage_events", {
							external_customer_id: input.external_customer_id,
							customer_id: customer.id,
							name: input.event_name,
							properties: input.properties,
							idempotency_key: input.idempotency_key,
							timestamp: input.timestamp,
						});
						await applyEventToRollups(adapter, rollupOps, created);
						options?.onUsageAlertsMeasured?.(await checkUsageCaps());
						return created;
					},
					{ nested: "savepoint", requireTransaction: true },
				);
				return usageEventResponse(result);
			} catch (error) {
				if (!isUniqueConstraintViolation(error)) throw error;
				const raced = await findOne("usage_events", replayKey);
				if (!raced) throw error;
				return usageEventResponse(raced);
			}
		},

		findUsageEventById: async (eventId: string) => {
			const result = await findOne("usage_events", [
				{ field: "id", value: eventId },
			]);
			return result ? usageEventResponse(result) : null;
		},

		cancelUsageEvent: async (eventId: string) => {
			const event = await findOne("usage_events", [
				{ field: "id", value: eventId },
			]);
			if (!event) return null;
			if (event.canceled_at) return usageEventResponse(event);
			const meterEventId = addPrefix("usage_events", event.id);
			if (realClock.now().getTime() - event.created_at.getTime() > MS_PER_DAY) {
				throw new ApiError(
					`Meter event ${meterEventId} was recorded more than 24 hours ago and can no longer be canceled`,
					"METER_EVENT_CANCEL_WINDOW_CLOSED",
					409,
					{
						meter_event_id: meterEventId,
						created_at: toUnix(event.created_at),
					},
				);
			}
			const meters = (
				await findMany("meters", [{ field: "event_name", value: event.name }], {
					limit: 1000,
					sortBy: { field: "id", direction: "asc" },
				})
			).filter((meter) => meterAcceptsEvent(meter, event.properties));
			const meterIds = new Set(meters.map((meter) => meter.id));
			return runWithTransaction(
				adapter,
				async () => {
					const invoiced = event.customer_id
						? ((
								await invoicedItemForUsage(
									event.customer_id,
									event.timestamp,
									meterIds,
								)
							)?.subscription_id ??
							(await billingThresholds.invoicedUsage(
								event.customer_id,
								event.timestamp,
								meterIds,
							)))
						: null;
					if (invoiced) {
						const subscription = addPrefix("subscriptions", invoiced);
						throw new ApiError(
							`Meter event ${meterEventId} falls in a billing period of subscription ${subscription} that is already invoiced`,
							"METER_EVENT_PERIOD_INVOICED",
							409,
							{ meter_event_id: meterEventId, subscription_id: subscription },
						);
					}
					const canceled = await update(
						"usage_events",
						[
							{ field: "id", value: event.id },
							{ field: "canceled_at", value: null },
						],
						{ canceled_at: now() },
					);
					if (canceled && event.customer_id) {
						const bucketStart = bucketStartOf(event.timestamp);
						for (const meter of meters) {
							await recountRollupBucket(
								adapter,
								rollupOps,
								meter,
								event.customer_id,
								bucketStart,
							);
						}
					}
					const current =
						canceled ??
						(await findOne("usage_events", [{ field: "id", value: event.id }]));
					return current ? usageEventResponse(current) : null;
				},
				{ requireTransaction: true },
			);
		},

		findUsageEventByIdempotencyKey: async (
			customerId: string,
			eventName: string,
			idempotencyKey: string,
		) => {
			const result = await findOne("usage_events", [
				{ field: "customer_id", value: stripPrefix(customerId) },
				{ field: "name", value: eventName },
				{ field: "idempotency_key", value: idempotencyKey },
			]);
			return result ? usageEventResponse(result) : null;
		},

		listUsageEvents: async (
			limit,
			startingAfter,
			endingBefore,
			where,
		): Promise<AdapterList<UsageEventListResponse>> => {
			const filters: Where[] = [{ field: "canceled_at", value: null }];
			if (where?.customer_id) {
				filters.push({ field: "customer_id", value: where.customer_id });
			}
			if (where?.external_customer_id) {
				filters.push({
					field: "external_customer_id",
					value: where.external_customer_id,
				});
			}
			if (where?.event_name) {
				filters.push({ field: "name", value: where.event_name });
			}
			if (where?.timestamp_gte) {
				filters.push({
					field: "timestamp",
					value: where.timestamp_gte,
					operator: "gte",
				});
			}
			if (where?.timestamp_lte) {
				filters.push({
					field: "timestamp",
					value: where.timestamp_lte,
					operator: "lte",
				});
			}
			const { rows, hasMore } = await keysetPage(
				"usage_events",
				filters,
				{ field: "timestamp", direction: "desc" },
				{ limit, startingAfter, endingBefore },
			);
			return {
				object: "list",
				data: rows.map(usageEventResponse),
				has_more: hasMore,
			};
		},

		getMeterUsage: async (
			meterId,
			customerId,
			periodStart,
			periodEnd,
		): Promise<MeterUsageResponse> => {
			const meter = await findOne("meters", [{ field: "id", value: meterId }]);
			if (!meter) throw new Error(`Meter ${meterId} not found`);
			const measuredUsage = await measuredMeterUsage(
				meter,
				customerId,
				periodStart,
				periodEnd,
			);
			const storedCredits = (
				await findLiveMeterCreditRemainders(customerId, [meter.id])
			)
				.filter((remainder) => meterCreditLiveAfter(remainder, periodEnd))
				.reduce((sum, remainder) => sum + remainder.remaining, 0);
			const creditedUsage = Math.min(measuredUsage, storedCredits);
			return {
				object: "meter_usage",
				meter_id: addPrefix("meters", meter.id),
				customer_id: addPrefix("customers", customerId),
				period_start: Math.floor(periodStart.getTime() / 1000),
				period_end: Math.floor(periodEnd.getTime() / 1000),
				measured_usage: measuredUsage,
				available_credits: await liveMeterCredits(
					meter,
					customerId,
					storedCredits,
				),
				credited_usage: creditedUsage,
				billable_usage: measuredUsage - creditedUsage,
			};
		},

		findMeterCreditBalances: async (customerId, meterIds, at) => {
			if (meterIds.length === 0) return [];
			const ids = [...new Set(meterIds.map(stripPrefix))];
			const available = new Map(ids.map((id) => [id, 0]));
			for (const remainder of await findLiveMeterCreditRemainders(
				customerId,
				ids,
			)) {
				if (!meterCreditLiveAfter(remainder, at)) continue;
				available.set(
					remainder.meter_id,
					(available.get(remainder.meter_id) ?? 0) + remainder.remaining,
				);
			}
			const meters = new Map(
				(
					await findMany("meters", [
						{ field: "id", value: ids, operator: "in" },
					])
				).map((meter) => [meter.id, meter]),
			);
			const balances: { meter_id: string; available: number }[] = [];
			for (const [meterId, units] of available) {
				const meter = meters.get(meterId);
				balances.push({
					meter_id: addPrefix("meters", meterId),
					available: meter
						? await liveMeterCredits(meter, customerId, units)
						: units,
				});
			}
			return balances;
		},

		findMeterCreditsByGrants: async (benefitGrantIds, at) => {
			if (benefitGrantIds.length === 0) return [];
			const credits = await findMany("customer_meter_credits", [
				{
					field: "benefit_grant_id",
					value: benefitGrantIds.map(stripPrefix),
					operator: "in",
				},
			]);
			if (credits.length === 0) return [];
			const remainders = new Map(
				(
					await findMany("customer_meter_credit_remainders", [
						{
							field: "customer_meter_credit_id",
							value: credits.map((credit) => credit.id),
							operator: "in",
						},
					])
				).map((remainder) => [remainder.customer_meter_credit_id, remainder]),
			);
			return credits.flatMap((credit) => {
				const remainder = remainders.get(credit.id);
				if (credit.benefit_grant_id === null || !remainder) return [];
				return [
					{
						grant_id: addPrefix("benefit_grants", credit.benefit_grant_id),
						meter_id: addPrefix("meters", credit.meter_id),
						remaining: meterCreditLiveAfter(remainder, at)
							? remainder.remaining
							: 0,
						expires_at: credit.expires_at,
					},
				];
			});
		},

		consumeMeterCredits: async (
			customerId,
			meterId,
			invoiceId,
			requested,
			periodEnd,
		) => {
			return runWithTransaction(adapter, () =>
				consumeMeterCreditsForInvoice(
					customerId,
					meterId,
					invoiceId,
					requested,
					periodEnd,
				),
			);
		},

		restoreMeterCreditsForGrant: async (benefitGrantId) =>
			runWithTransaction(adapter, async () => {
				const credit = await findOne("customer_meter_credits", [
					{ field: "benefit_grant_id", value: stripPrefix(benefitGrantId) },
				]);
				if (!credit) return null;
				const lock = await lockOrOpenMeterCreditBalance(
					credit.customer_id,
					credit.meter_id,
				);
				const remainder = await findMeterCreditRemainder(credit.id);
				const idempotencyKey = `meter-credit-restore:${credit.id}:${remainder.restores}`;
				const existing = await findMeterCreditAdjustment(idempotencyKey);
				if (existing) return existing.amount;
				const give = remainder.revoked;
				if (give === 0) return 0;
				await writeMeterCreditAdjustment(
					lock,
					remainder,
					"benefit_grant_restored",
					give,
					idempotencyKey,
				);
				await expireMeterCreditUnlessHeld(
					lock,
					await writeMeterCreditRemainder(remainder, {
						remaining: remainder.remaining + give,
						revoked: 0,
						restores: remainder.restores + 1,
					}),
					await customerNow(remainder.test_clock_id),
				);
				return give;
			}),

		revokeMeterCreditsForGrant: async (benefitGrantId) =>
			runWithTransaction(adapter, async () => {
				const credit = await findOne("customer_meter_credits", [
					{ field: "benefit_grant_id", value: stripPrefix(benefitGrantId) },
				]);
				if (!credit) return 0;
				const lock = await lockOrOpenMeterCreditBalance(
					credit.customer_id,
					credit.meter_id,
				);
				const found = await findMeterCreditRemainder(credit.id);
				const { remainder } = await expireMeterCreditUnlessHeld(
					lock,
					found,
					await customerNow(found.test_clock_id),
				);
				const idempotencyKey = `meter-credit-revoke:${credit.id}:${remainder.restores}`;
				const existing = await findMeterCreditAdjustment(idempotencyKey);
				if (existing) return existing.amount;
				const take = remainder.remaining;
				if (take === 0) return 0;
				await writeMeterCreditAdjustment(
					lock,
					remainder,
					"benefit_grant_revoked",
					-take,
					idempotencyKey,
				);
				await writeMeterCreditRemainder(remainder, {
					remaining: 0,
					revoked: remainder.revoked + take,
				});
				return -take;
			}),

		insertCustomerMeterCredit: async (input) => {
			const customer = await findOne("customers", [
				{ field: "id", value: input.customer_id },
			]);
			if (!customer) throw new Error(`Customer ${input.customer_id} not found`);
			const expiresAt = input.expires_in_days
				? new Date(
						(await customerNow(customer.test_clock_id)).getTime() +
							input.expires_in_days * 86_400_000,
					)
				: null;
			for (let attempt = 0; attempt < 5; attempt++) {
				try {
					return await runWithTransaction(
						adapter,
						async () => {
							const balance = await lockOrOpenMeterCreditBalance(
								input.customer_id,
								input.meter_id,
							);
							const result = await create("customer_meter_credits", {
								customer_id: input.customer_id,
								meter_id: input.meter_id,
								amount: input.amount,
								balance_sequence: Number(balance.sequence),
								benefit_grant_id: input.benefit_grant_id ?? null,
								description: input.description ?? null,
								expires_at: expiresAt,
							});
							await create("customer_meter_credit_remainders", {
								customer_meter_credit_id: result.id,
								customer_id: result.customer_id,
								meter_id: result.meter_id,
								test_clock_id: customer.test_clock_id,
								remaining: input.amount,
								revoked: 0,
								restores: 0,
								balance_sequence: Number(balance.sequence),
								expires_at: expiresAt,
								expiry_due_at: input.amount > 0 ? expiresAt : null,
								updated_at: realClock.now(),
							});
							await shiftMeterCreditBalance(balance, input.amount);
							return { id: addPrefix("customer_meter_credits", result.id) };
						},
						{ nested: "savepoint", requireTransaction: true },
					);
				} catch (error) {
					if (!isUniqueConstraintViolation(error) || attempt === 4) throw error;
				}
			}
			throw new Error("Meter credit grant retry exhausted");
		},

		findMeterCreditsDueForExpiry: async (before, limit, after) =>
			(
				await findMany(
					"customer_meter_credit_remainders",
					[
						{ field: "test_clock_id", value: null },
						{ field: "expiry_due_at", value: before, operator: "lte" },
						...(after
							? [
									{
										field: "expiry_due_at",
										value: after.expiry_due_at,
										operator: "gte",
									} as const,
									{
										field: "expiry_due_at",
										value: after.expiry_due_at,
										operator: "gt",
										connector: "OR",
									} as const,
									{
										field: "id",
										value: after.id,
										operator: "gt",
										connector: "OR",
									} as const,
								]
							: []),
					],
					{ limit, sortBy: { field: "expiry_due_at", direction: "asc" } },
				)
			).flatMap((remainder) =>
				remainder.expiry_due_at === null
					? []
					: [
							{
								credit_id: addPrefix(
									"customer_meter_credits",
									remainder.customer_meter_credit_id,
								),
								expiry_due_at: remainder.expiry_due_at,
								id: remainder.id,
							},
						],
			),

		expireMeterCredit: async (creditId) =>
			runWithTransaction(adapter, async () => {
				const found = await findOne("customer_meter_credit_remainders", [
					{ field: "customer_meter_credit_id", value: stripPrefix(creditId) },
				]);
				if (!found) return null;
				await findMany(
					"customers",
					[{ field: "id", value: found.customer_id }],
					{ limit: 1, lock: "update" },
				);
				const lock = await lockOrOpenMeterCreditBalance(
					found.customer_id,
					found.meter_id,
				);
				const remainder = await findMeterCreditRemainder(
					found.customer_meter_credit_id,
				);
				const { expired } = await expireMeterCreditUnlessHeld(
					lock,
					remainder,
					await customerNow(remainder.test_clock_id),
				);
				return {
					customer_id: addPrefix("customers", remainder.customer_id),
					expired,
				};
			}),

		...createCustomerPortalSessionMethods({
			create,
			cursorPage,
			findMany,
			findOne,
			update,
			updateMany,
		}),
		...createDiscountCodeMethods({
			create,
			findOne,
			findMany,
			count,
			transaction: async (fn) => await runWithTransaction(adapter, fn),
		}),
		...createGuestCustomerMethods({ update, count }),
		...createBenefitPortalSessionMethods({ create, findOne, update }),
		...createLimitUsageMethods({ create, findOne, findMany, update }),
		...usageAlerts.methods,
		...createLedgerFindingMethods({
			ops: { create, findAll, findMany, findOne, update },
		}),
		...createPayoutMethods({
			ops: {
				create,
				findOne,
				findMany,
				update,
				updateMany,
				sumBy: getAdapterOperations(adapter).sumBy,
			},
			customerTestClockId,
			createTimestampPair,
			now: () => realClock.now(),
		}),

		...createTransactionMethods({
			ops: { create, findOne, findMany, update },
			transactionResponse,
			createTimestampPair,
		}),

		...createEntitlementOverrideMethods({
			create,
			findOne,
			findMany,
			update,
			remove,
		}),

		...createInvoiceExternalReferenceMethods({
			ops: { findMany, update },
			invoiceWithLines: (row) => buildInvoiceResponseWithLines(row, findMany),
		}),

		createPaymentReceipt: async (receipt) => {
			const timestamps = createTimestampPair();
			const result = await create("payment_receipts", {
				payment_provider: receipt.provider,
				provider_transaction_id: receipt.provider_transaction_id,
				payment_reference: receipt.payment_reference,
				amount: receipt.amount,
				provider_transaction_time: receipt.provider_transaction_time,
				provider_recorded_at: new Date(receipt.provider_recorded_at * 1000),
				receiver_account_id: receipt.receiver_account_id,
				receiver_reference: receipt.receiver_reference,
				account_balance_snapshot: receipt.account_balance_snapshot,
				external_reference: receipt.external_reference,
				payer_phone_number: receipt.payer_phone_number,
				normalized_payer_phone_number: receipt.normalized_payer_phone_number,
				payer_phone_number_is_masked: receipt.payer_phone_number_is_masked,
				payer_first_name: receipt.payer_first_name,
				payer_middle_name: receipt.payer_middle_name,
				payer_last_name: receipt.payer_last_name,
				matched_invoice_id: receipt.matched_invoice_id,
				payment_intent_id: receipt.payment_intent_id,
				transaction_record_id: receipt.transaction_record_id,
				raw_payload: receipt.raw_payload,
				...timestamps,
			});
			return paymentReceiptResponse(result);
		},

		findPaymentReceiptByProviderTransactionId: async (
			provider,
			providerTransactionId,
		) => {
			const result = await findOne("payment_receipts", [
				{ field: "payment_provider", value: provider },
				{ field: "provider_transaction_id", value: providerTransactionId },
			]);
			if (!result) return null;
			return paymentReceiptResponse(result);
		},

		updatePaymentReceipt: async (receiptId: string, data) => {
			const result = await update(
				"payment_receipts",
				[{ field: "id", value: receiptId }],
				data,
			);
			if (!result) {
				throw new Error(`Payment receipt ${receiptId} not found`);
			}
			return paymentReceiptResponse(result);
		},

		lockPaymentReceiptByProviderTransactionId: async (
			provider,
			providerTransactionId,
		) => {
			const [row] = await findMany(
				"payment_receipts",
				[
					{ field: "payment_provider", value: provider },
					{ field: "provider_transaction_id", value: providerTransactionId },
				],
				{ limit: 1, lock: "update" },
			);
			return row ? paymentReceiptResponse(row) : null;
		},

		updatePaymentReceiptUnderLock: async (receiptId, change) =>
			await runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"payment_receipts",
					[{ field: "id", value: receiptId }],
					{ limit: 1, lock: "update" },
				);
				if (!row) return null;
				const data = change(paymentReceiptResponse(row));
				if (!data) return null;
				const updated = await update(
					"payment_receipts",
					[{ field: "id", value: receiptId }],
					data,
				);
				return updated ? paymentReceiptResponse(updated) : null;
			}),

		findUnclaimedPaymentReceipts: async (query) => {
			const rows = await findMany(
				"payment_receipts",
				[
					{ field: "payment_provider", value: query.provider },
					{ field: "payment_reference", value: query.payment_reference },
					{ field: "amount", value: query.amount },
					{ field: "payment_intent_id", value: null },
					{ field: "matched_invoice_id", value: null },
					{
						field: "provider_recorded_at",
						value: new Date(query.recorded_from * 1000),
						operator: "gte",
					},
					{
						field: "provider_recorded_at",
						value: new Date(query.recorded_to * 1000),
						operator: "lte",
					},
				],
				{ limit: 10 },
			);
			return rows.map(paymentReceiptResponse);
		},

		findPaymentReceiptsByReference: async (query) => {
			const rows = await findMany(
				"payment_receipts",
				[
					{ field: "payment_provider", value: query.provider },
					{ field: "payment_reference", value: query.payment_reference },
					{ field: "amount", value: query.amount },
					{
						field: "provider_recorded_at",
						value: new Date(query.recorded_from * 1000),
						operator: "gte",
					},
					{
						field: "provider_recorded_at",
						value: new Date(query.recorded_to * 1000),
						operator: "lte",
					},
				],
				{ limit: 10, sortBy: { field: "id", direction: "asc" } },
			);
			return rows.map(paymentReceiptResponse);
		},

		claimPaymentReceipt: async (receiptId, paymentIntentId) => {
			const result = await update(
				"payment_receipts",
				[
					{ field: "id", value: receiptId },
					{ field: "payment_intent_id", value: null },
				],
				{ payment_intent_id: paymentIntentId },
			);
			return result ? paymentReceiptResponse(result) : null;
		},

		createAgentQuote: async (quote) => {
			const timestamps = createTimestampPair();
			const result = await create("agent_quotes", {
				agent_identity_id: quote.agent_identity_id,
				authorization_policy_id: quote.authorization_policy_id,
				customer_id: quote.customer_id,
				mode: quote.mode,
				currency: quote.currency,
				provider: quote.provider,
				status: AgentQuoteStatus.OPEN,
				total_amount: quote.total_amount,
				approval_required: quote.approval_required,
				line_items: quote.line_items.map(agentLineItemStorage),
				expires_at: new Date(quote.expires_at * 1000),
				metadata: quote.metadata ?? {},
				...timestamps,
			});
			return agentQuoteResponse(result);
		},

		findAgentQuoteById: async (quoteId) => {
			const result = await findOne("agent_quotes", [
				{ field: "id", value: quoteId },
			]);
			if (!result) return null;
			return agentQuoteResponse(result);
		},

		acceptOpenAgentQuote: async (quoteId) => {
			const acceptedAt = now();
			const result = await update(
				"agent_quotes",
				[
					{ field: "id", value: quoteId },
					{
						field: "status",
						value: AGENT_QUOTE_ACCEPT_SOURCES,
						operator: "in",
					},
					{ field: "expires_at", value: acceptedAt, operator: "gt" },
				],
				{
					status: AgentQuoteStatus.ACCEPTED,
					accepted_at: acceptedAt,
				},
			);
			if (!result) return null;
			return agentQuoteResponse(result);
		},

		expireOpenAgentQuote: async (quoteId) => {
			const result = await update(
				"agent_quotes",
				[
					{ field: "id", value: quoteId },
					{
						field: "status",
						value: AGENT_QUOTE_EXPIRE_SOURCES,
						operator: "in",
					},
				],
				{
					status: AgentQuoteStatus.EXPIRED,
				},
			);
			if (!result) return null;
			return agentQuoteResponse(result);
		},

		cancelOpenAgentQuote: async (quoteId) => {
			const result = await update(
				"agent_quotes",
				[
					{ field: "id", value: quoteId },
					{
						field: "status",
						value: AGENT_QUOTE_CANCEL_SOURCES,
						operator: "in",
					},
				],
				{
					status: AgentQuoteStatus.CANCELED,
				},
			);
			if (!result) return null;
			return agentQuoteResponse(result);
		},

		listAgentQuotes: async (limit, starting_after, ending_before, where) => {
			const filters: Where[] = [];
			if (where?.agent_identity_id) {
				filters.push({
					field: "agent_identity_id",
					value: where.agent_identity_id,
				});
			}
			if (where?.customer_id) {
				filters.push({ field: "customer_id", value: where.customer_id });
			}
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"agent_quotes",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(agentQuoteResponse),
				has_more: hasMore,
			};
		},

		createAgentOrder: async (order) => {
			const timestamps = createTimestampPair();
			const result = await create("agent_orders", {
				quote_id: order.quote_id,
				agent_identity_id: order.agent_identity_id,
				authorization_policy_id: order.authorization_policy_id,
				customer_id: order.customer_id,
				mode: order.mode,
				currency: order.currency,
				provider: order.provider,
				status: order.status,
				total_amount: order.total_amount,
				approval_required: order.approval_required,
				required_approvals: order.required_approvals,
				approval_count: 0,
				approval_expires_at: new Date(order.approval_expires_at * 1000),
				approved_at:
					order.approved_at !== undefined && order.approved_at !== null
						? new Date(order.approved_at * 1000)
						: null,
				approved_by_type: order.approved_by_type ?? null,
				approved_by_id: order.approved_by_id ?? null,
				line_items: order.line_items.map(agentLineItemStorage),
				metadata: order.metadata ?? {},
				...timestamps,
			});
			return agentOrderResponse(result);
		},

		findAgentOrderById: async (orderId) => {
			const result = await findOne("agent_orders", [
				{ field: "id", value: orderId },
			]);
			if (!result) return null;
			return agentOrderResponse(result);
		},

		findAgentOrderByQuoteId: async (quoteId) => {
			const result = await findOne("agent_orders", [
				{ field: "quote_id", value: quoteId },
			]);
			if (!result) return null;
			return agentOrderResponse(result);
		},

		findAgentOrderByCheckoutSessionId: async (checkoutSessionId) => {
			const result = await findOne("agent_orders", [
				{ field: "checkout_session_id", value: checkoutSessionId },
			]);
			if (!result) return null;
			return agentOrderResponse(result);
		},

		updateAgentOrder: async (orderId, data) => {
			const { approved_at, rejected_at, ...rest } = data;
			const updateData = {
				...rest,
				...(approved_at !== undefined
					? {
							approved_at: approved_at ? new Date(approved_at * 1000) : null,
						}
					: {}),
				...(rejected_at !== undefined
					? {
							rejected_at: rejected_at ? new Date(rejected_at * 1000) : null,
						}
					: {}),
			};
			const result = await update(
				"agent_orders",
				[{ field: "id", value: orderId }],
				updateData,
			);
			if (!result) throw new Error(`Agent order ${orderId} not found`);
			return agentOrderResponse(result);
		},

		updateAgentOrderIfStatus: async (
			orderId,
			expectedStatuses,
			data,
			conditions,
		) => {
			const { approved_at, rejected_at, ...rest } = data;
			const updateData = {
				...rest,
				...(approved_at !== undefined
					? {
							approved_at: approved_at ? new Date(approved_at * 1000) : null,
						}
					: {}),
				...(rejected_at !== undefined
					? {
							rejected_at: rejected_at ? new Date(rejected_at * 1000) : null,
						}
					: {}),
			};
			const filters: Where[] = [
				{ field: "id", value: orderId },
				{ field: "status", value: expectedStatuses, operator: "in" },
			];
			if (conditions?.approval_expires_after !== undefined) {
				filters.push({
					field: "approval_expires_at",
					value: new Date(conditions.approval_expires_after * 1000),
					operator: "gt",
				});
			}
			const result = await update("agent_orders", filters, updateData);
			if (!result) return null;
			return agentOrderResponse(result);
		},

		findAgentOrdersPastApprovalDeadline: async (before, limit, statuses) => {
			const due: DbAgentOrder[] = [];
			let after: string | undefined;
			while (due.length < limit) {
				const page = await findMany(
					"agent_orders",
					[
						{ field: "status", value: statuses, operator: "in" },
						{ field: "approval_expires_at", value: before, operator: "lte" },
						...afterSweepCursor(after),
					],
					{ limit, sortBy: { field: "id", direction: "asc" } },
				);
				if (!page.length) break;
				const clocked = new Set(
					(
						await findMany("customers", [
							{
								field: "id",
								value: [...new Set(page.map((order) => order.customer_id))],
								operator: "in",
							},
							{ field: "test_clock_id", value: null, operator: "ne" },
						])
					).map((customer) => customer.id),
				);
				for (const order of page) {
					if (clocked.has(order.customer_id)) continue;
					due.push(order);
					if (due.length === limit) break;
				}
				if (page.length < limit) break;
				after = page[page.length - 1]!.id;
			}
			return due.map(agentOrderResponse);
		},

		listAgentOrders: async (limit, starting_after, ending_before, where) => {
			const filters: Where[] = [];
			if (where?.agent_identity_id) {
				filters.push({
					field: "agent_identity_id",
					value: where.agent_identity_id,
				});
			}
			if (where?.customer_id) {
				filters.push({ field: "customer_id", value: where.customer_id });
			}
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"agent_orders",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(agentOrderResponse),
				has_more: hasMore,
			};
		},
		createAgentOrderApproval: async (approval) => {
			const result = await create("agent_order_approvals", {
				agent_order_id: approval.agent_order_id,
				approved_by_type: approval.approved_by_type,
				approved_by_id: approval.approved_by_id,
				metadata: approval.metadata ?? {},
			});
			return agentOrderApprovalResponse(result);
		},

		findAgentOrderApprovalByApprover: async (orderId, approvedById) => {
			const result = await findOne("agent_order_approvals", [
				{ field: "agent_order_id", value: orderId },
				{ field: "approved_by_id", value: approvedById },
			]);
			return result ? agentOrderApprovalResponse(result) : null;
		},

		countAgentOrderApprovals: async (orderId) =>
			count("agent_order_approvals", [
				{ field: "agent_order_id", value: orderId },
			]),

		listAgentOrderApprovals: async (
			orderId,
			limit,
			starting_after,
			ending_before,
		) => {
			const { rows, hasMore } = await cursorPage(
				"agent_order_approvals",
				[{ field: "agent_order_id", value: orderId }],
				{ limit, startingAfter: starting_after, endingBefore: ending_before },
			);
			return {
				object: "list",
				data: rows.map(agentOrderApprovalResponse),
				has_more: hasMore,
			} satisfies AdapterList<AgentOrderApprovalListResponse>;
		},

		createUsageRecord: async (
			record: {
				subscription_item_id: string;
				quantity: number;
				recorded_at?: number;
				idempotency_key: string;
				metadata?: Metadata;
			},
			options?: UsageWriteOptions,
		) =>
			runWithTransaction(adapter, async () => {
				const unlockedItem = await findOne("subscription_items", [
					{ field: "id", value: record.subscription_item_id },
				]);
				const [subscription] = unlockedItem
					? await findMany(
							"subscriptions",
							[{ field: "id", value: unlockedItem.subscription_id }],
							{ limit: 1, lock: "share" },
						)
					: [];
				const [subscriptionItem] = await findMany(
					"subscription_items",
					[
						{ field: "id", value: record.subscription_item_id },
						{ field: "ended_at", value: null },
					],
					{ limit: 1, lock: "share" },
				);

				if (!subscriptionItem) {
					throw new Error(
						`Subscription item ${record.subscription_item_id} not found`,
					);
				}

				if (
					subscription &&
					subscription.status !== SubscriptionStatus.ACTIVE &&
					subscription.status !== SubscriptionStatus.TRIALING &&
					subscription.status !== SubscriptionStatus.PAST_DUE
				) {
					throw new ApiError(
						`Cannot report usage for a subscription in ${subscription.status} status. ` +
							`Subscription must be ACTIVE, TRIALING or PAST_DUE.`,
						"SUBSCRIPTION_NOT_ACTIVE",
						409,
						{ status: subscription.status },
					);
				}
				const price = await findOne("prices", [
					{ field: "id", value: subscriptionItem.price_id },
				]);
				if (price?.type === "METERED") {
					const priceId = addPrefix("prices", price.id);
					const meterId = price.meter_id
						? addPrefix("meters", price.meter_id)
						: null;
					throw new ApiError(
						`Price ${priceId} bills from meter events of meter ${meterId} and refuses usage records`,
						"USAGE_RECORD_ON_METERED_PRICE",
						400,
						{ price_id: priceId, meter_id: meterId },
					);
				}
				const recordedAt = record.recorded_at
					? new Date(record.recorded_at * 1000)
					: now();
				if (subscription && recordedAt < openUsageBoundary(subscription)) {
					throw new ApiError(
						`recorded_at ${recordedAt.toISOString()} falls before the open billing period of subscription ${addPrefix("subscriptions", subscription.id)}, which is already invoiced`,
						"RECORDED_AT_IN_INVOICED_PERIOD",
						400,
					);
				}

				const checkUsageCaps = await usageAlerts.guardUsageCaps(
					{ subscription_item_id: subscriptionItem.id },
					recordedAt,
					{ quantity: record.quantity },
				);
				const result = await create("usage_records", {
					subscription_id: subscriptionItem.subscription_id,
					subscription_item_id: record.subscription_item_id,
					price_id: subscriptionItem.price_id,
					quantity: record.quantity,
					recorded_at: recordedAt,
					idempotency_key: record.idempotency_key,
					metadata: record.metadata ?? {},
				});
				options?.onUsageAlertsMeasured?.(await checkUsageCaps());
				return usageRecordResponse(result);
			}),

		findUsageRecordById: async (recordId: string) => {
			const result = await findOne("usage_records", [
				{ field: "id", value: recordId },
			]);
			if (!result) return null;
			return usageRecordResponse(result);
		},

		findUsageRecordByIdempotencyKey: async (key: string) => {
			const result = await findOne("usage_records", [
				{ field: "idempotency_key", value: key },
			]);
			if (!result) return null;
			return usageRecordResponse(result);
		},

		cancelUsageRecord: async (recordId: string) => {
			const record = await findOne("usage_records", [
				{ field: "id", value: recordId },
			]);
			if (!record) return null;
			if (record.canceled_at) return usageRecordResponse(record);
			const usageRecordId = addPrefix("usage_records", record.id);
			if (
				realClock.now().getTime() - record.created_at.getTime() >
				MS_PER_DAY
			) {
				throw new ApiError(
					`Usage record ${usageRecordId} was recorded more than 24 hours ago and can no longer be canceled`,
					"USAGE_RECORD_CANCEL_WINDOW_CLOSED",
					409,
					{
						usage_record_id: usageRecordId,
						created_at: toUnix(record.created_at),
					},
				);
			}
			return runWithTransaction(
				adapter,
				async () => {
					const [subscription] = await findMany(
						"subscriptions",
						[{ field: "id", value: record.subscription_id }],
						{ limit: 1, lock: "share" },
					);
					if (
						subscription &&
						record.recorded_at < openUsageBoundary(subscription)
					) {
						const subscriptionId = addPrefix("subscriptions", subscription.id);
						throw new ApiError(
							`Usage record ${usageRecordId} falls in a billing period of subscription ${subscriptionId} that is already invoiced`,
							"USAGE_RECORD_PERIOD_INVOICED",
							409,
							{
								usage_record_id: usageRecordId,
								subscription_id: subscriptionId,
							},
						);
					}
					const canceled = await update(
						"usage_records",
						[
							{ field: "id", value: record.id },
							{ field: "canceled_at", value: null },
						],
						{ canceled_at: now() },
					);
					const current =
						canceled ??
						(await findOne("usage_records", [
							{ field: "id", value: record.id },
						]));
					return current ? usageRecordResponse(current) : null;
				},
				{ requireTransaction: true },
			);
		},

		listUsageRecords: async (
			limit: number | undefined,
			startingAfter: string | undefined,
			endingBefore: string | undefined,
			where:
				| {
						subscription_id?: string;
						subscription_item_id?: string;
						recorded_at_gte?: number;
						recorded_at_lte?: number;
				  }
				| undefined,
		) => {
			const filters: Where[] = [{ field: "canceled_at", value: null }];

			if (where?.subscription_id)
				filters.push({
					field: "subscription_id",
					value: where.subscription_id,
				});
			if (where?.subscription_item_id)
				filters.push({
					field: "subscription_item_id",
					value: where.subscription_item_id,
				});
			if (where?.recorded_at_gte)
				filters.push({
					field: "recorded_at",
					value: new Date(where.recorded_at_gte * 1000),
					operator: "gte",
				});
			if (where?.recorded_at_lte)
				filters.push({
					field: "recorded_at",
					value: new Date(where.recorded_at_lte * 1000),
					operator: "lte",
				});
			const { rows, hasMore } = await keysetPage(
				"usage_records",
				filters,
				{ field: "recorded_at", direction: "desc" },
				{ limit, startingAfter, endingBefore },
			);
			return {
				object: "list" as const,
				data: rows.map(usageRecordResponse),
				has_more: hasMore,
			};
		},

		findUsageRecordsBySubscriptionItem: async (
			subscriptionItemId,
			startDate,
			endDate,
		) => {
			const filters: Where[] = [
				{ field: "subscription_item_id", value: subscriptionItemId },
				{ field: "canceled_at", value: null },
			];
			if (startDate)
				filters.push({
					field: "recorded_at",
					value: startDate,
					operator: "gte",
				});
			if (endDate)
				filters.push({ field: "recorded_at", value: endDate, operator: "lte" });

			const results = await findAll("usage_records", filters);
			return results.map(usageRecordResponse);
		},

		sumUsageBySubscriptionItem: async (
			subscriptionItemId,
			startDate,
			endDate,
		) => {
			const records = await findAll("usage_records", [
				{ field: "subscription_item_id", value: subscriptionItemId },
				{ field: "canceled_at", value: null },
				{ field: "recorded_at", value: startDate, operator: "gte" },
				{ field: "recorded_at", value: endDate, operator: "lte" },
			]);
			return records.reduce((sum: number, r) => sum + r.quantity, 0);
		},

		createEvent: async <T extends EventType>(
			event: CreateEventInput<T>,
		): Promise<EventResponse<T>> => {
			const result = await create("events", {
				type: event.type,
				data: event.data,
				object_type: event.object_type,
				object_id: event.object_id,
				api_version: event.api_version,
				idempotency_key: event.idempotency_key ?? uuidv7(),
				request_id: event.request_id,
				delivery_count: event.delivery_count ?? 0,
				successful_deliveries: event.successful_deliveries ?? 0,
				failed_deliveries: event.failed_deliveries ?? 0,
				// Set here, not by the column default: the database keeps microseconds, and the events list pages on this value read back.
				created_at: realClock.now(),
			});
			const response = eventResponse(result) as EventResponse<T>;
			const endpoints = await findAll("webhook_endpoints", [
				{ field: "is_active", value: true },
				{ field: "deleted", value: false },
				{
					field: "enabled_events",
					operator: "jsonb_contains",
					value: event.type,
				},
			]);

			for (let at = 0; at < endpoints.length; at += WEBHOOK_FAN_OUT_CHUNK) {
				await Promise.all(
					endpoints.slice(at, at + WEBHOOK_FAN_OUT_CHUNK).map((endpoint) =>
						create("webhook_deliveries", {
							endpoint_id: endpoint.id,
							event_id: result.id,
							url: endpoint.url,
							payload: webhookEventPayload(
								response,
								endpoint.event_shape ?? WebhookEventShape.SNAPSHOT,
							),
							trigger: WebHookTrigger.SYSTEM,
							...createTimestampPair(),
						}),
					),
				);
			}

			return response;
		},

		findEventById: async (eventId) => {
			const result = await findOne("events", [{ field: "id", value: eventId }]);
			if (!result) return null;
			return eventResponse(result);
		},
		findEventByIdempotencyKey: async (key) => {
			const result = await findOne("events", [
				{ field: "idempotency_key", value: key },
			]);
			if (!result) return null;
			return eventResponse(result);
		},

		updateEventDelivery: async (
			eventId: string,
			data: {
				delivery_count?: number;
				last_delivered_at?: number;
				last_delivery_status?: string;
				successful_deliveries?: number;
				failed_deliveries?: number;
			},
		) => {
			const result = await update("events", [{ field: "id", value: eventId }], {
				...data,
				last_delivered_at: data.last_delivered_at
					? new Date(data.last_delivered_at * 1000)
					: undefined,
			});
			if (!result) throw new Error(`Event ${eventId} not found`);
			return eventResponse(result);
		},

		incrementEventDeliveryCounters: async (
			eventId: string,
			outcome: { succeeded: boolean; status: string },
		) => {
			const maxAttempts = 5;
			for (let attempt = 0; attempt < maxAttempts; attempt++) {
				const current = await findOne("events", [
					{ field: "id", value: eventId },
				]);
				if (!current) throw new Error(`Event ${eventId} not found`);

				const result = await update(
					"events",
					[
						{ field: "id", value: eventId },
						{ field: "delivery_count", value: current.delivery_count },
					],
					{
						delivery_count: current.delivery_count + 1,
						successful_deliveries:
							current.successful_deliveries + (outcome.succeeded ? 1 : 0),
						failed_deliveries:
							current.failed_deliveries + (outcome.succeeded ? 0 : 1),
						last_delivered_at: realClock.now(),
						last_delivery_status: outcome.status,
					},
				);
				if (result) return eventResponse(result);
			}
			throw new Error(
				`Event ${eventId} delivery counters contended after ${maxAttempts} attempts`,
			);
		},

		listEvents: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						type?: string;
						object_type?: string;
						object_id?: string;
				  }
				| undefined,
		) => {
			const filters: Where[] = [];

			if (where?.type) filters.push({ field: "type", value: where.type });
			if (where?.object_type)
				filters.push({ field: "object_type", value: where.object_type });
			if (where?.object_id)
				filters.push({ field: "object_id", value: where.object_id });
			const { rows, hasMore } = await keysetPage(
				"events",
				filters,
				{ field: "created_at", direction: "desc" },
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);
			return {
				object: "list" as const,
				data: rows.map(eventResponse),
				has_more: hasMore,
			};
		},

		createIdempotencyRecord: async (record) => {
			const result = await create("idempotency_records", {
				...record,
				...createTimestampPair(),
			});
			return idempotencyRecordResponse(result);
		},

		findIdempotencyRecord: async (scope, key) => {
			const result = await findOne("idempotency_records", [
				{ field: "scope", value: scope },
				{ field: "key", value: key },
			]);
			return result ? idempotencyRecordResponse(result) : null;
		},

		updateIdempotencyRecord: async (recordId, data) => {
			const result = await update(
				"idempotency_records",
				[{ field: "id", value: recordId }],
				data,
			);
			if (!result) throw new Error(`Idempotency record ${recordId} not found`);
			return idempotencyRecordResponse(result);
		},

		updateIdempotencyRecordIfCurrent: async (
			recordId,
			currentLockedUntil,
			data,
		) => {
			const result = await update(
				"idempotency_records",
				[
					{ field: "id", value: recordId },
					{
						field: "status",
						value: IDEMPOTENCY_LOCK_HOLDER_STATUSES,
						operator: "in",
					},
					{ field: "locked_until", value: currentLockedUntil },
				],
				data,
			);
			return result ? idempotencyRecordResponse(result) : null;
		},

		reclaimUnreplayableIdempotencyRecord: async (recordId, lockedUntil) => {
			const result = await update(
				"idempotency_records",
				[
					{ field: "id", value: recordId },
					{
						field: "status",
						value: IDEMPOTENCY_UNREPLAYABLE_STATUSES,
						operator: "in",
					},
					{ field: "response_status", value: null },
				],
				{
					status: IdempotencyRecordStatus.PENDING,
					locked_until: lockedUntil,
					error_body: null,
					failed_at: null,
				},
			);
			return result ? idempotencyRecordResponse(result) : null;
		},

		deleteIdempotencyRecordIfCurrent: async (recordId, currentLockedUntil) => {
			const deleted = await removeMany("idempotency_records", [
				{ field: "id", value: recordId },
				{
					field: "status",
					value: IDEMPOTENCY_LOCK_HOLDER_STATUSES,
					operator: "in",
				},
				{ field: "locked_until", value: currentLockedUntil },
			]);
			return deleted > 0;
		},

		deleteExpiredIdempotencyRecords: async (before, limit) => {
			const expired = await findMany(
				"idempotency_records",
				[{ field: "expires_at", value: before, operator: "lt" }],
				{ limit, sortBy: { field: "expires_at", direction: "asc" } },
			);
			if (expired.length === 0) return 0;
			return removeMany("idempotency_records", [
				{
					field: "id",
					value: expired.map((record) => record.id),
					operator: "in",
				},
			]);
		},

		createProviderEventRecord: async (record) => {
			const result = await create("provider_event_records", {
				...record,
				...createTimestampPair(),
			});
			return providerEventRecordResponse(result);
		},

		findProviderEventRecord: async (provider, providerAccountId, eventId) => {
			const result = await findOne("provider_event_records", [
				{ field: "provider", value: provider },
				{ field: "provider_account_id", value: providerAccountId },
				{ field: "event_id", value: eventId },
			]);
			return result ? providerEventRecordResponse(result) : null;
		},

		updateProviderEventRecord: async (recordId, data) => {
			const result = await update(
				"provider_event_records",
				[{ field: "id", value: recordId }],
				data,
			);
			if (!result)
				throw new Error(`Provider event record ${recordId} not found`);
			return providerEventRecordResponse(result);
		},

		createWebhookEndpoint: async (
			endpoint: WebhookEndpointCreateRequest & {
				secret_sealed?: string | null;
			},
		) => {
			const { secret: _secret, secret_sealed, ...fields } = endpoint;
			const timestamps = createTimestampPair();
			const result = await create("webhook_endpoints", {
				...fields,
				secret_sealed: secret_sealed ?? null,
				metadata: endpoint.metadata ?? {},
				...timestamps,
			});
			return webhookEndpointResponse(result);
		},
		findWebhookEndpointSigningState: async (endpointId) => {
			const result = await findOne("webhook_endpoints", [
				{ field: "id", value: endpointId },
				{ field: "deleted", value: false },
			]);
			return result ? webhookEndpointSigningState(result) : null;
		},
		findWebhookEndpointById: async (endpointId) => {
			const result = await findOne("webhook_endpoints", [
				{ field: "id", value: endpointId },
				{ field: "deleted", value: false },
			]);
			if (!result) return null;

			return webhookEndpointResponse(result);
		},

		findWebhookEndpointsForEvent: async (eventType: string) => {
			const results = await findMany("webhook_endpoints", [
				{ field: "is_active", value: true },
				{ field: "deleted", value: false },
				{
					field: "enabled_events",
					operator: "jsonb_contains",
					value: eventType,
				},
			]);
			return results.map(webhookEndpointResponse);
		},

		findWebhookEndpointByUrl: async (url) => {
			const result = await findOne("webhook_endpoints", [
				{ field: "url", value: url },
				{ field: "deleted", value: false },
			]);
			if (!result) return null;
			return webhookEndpointResponse(result);
		},

		updateWebhookEndpoint: async (endpointId, data) =>
			runWithTransaction(adapter, async () => {
				const endpointWhere: Where[] = [
					{ field: "id", value: endpointId },
					{ field: "deleted", value: false },
				];
				if (data.is_active === false) {
					await update(
						"webhook_endpoints",
						[...endpointWhere, { field: "is_active", value: true }],
						{
							is_active: false,
							disabled_reason: WebhookEndpointDisabledReason.MANUAL,
							disabled_at: realClock.now(),
						},
					);
				}
				const result = await update("webhook_endpoints", endpointWhere, {
					...data,
					...(data.metadata !== undefined ? { metadata: data.metadata } : {}),
					...(data.is_active === true
						? {
								disabled_reason: null,
								disabled_at: null,
								failing_since: null,
								throttled_until: null,
								consecutive_failures: 0,
							}
						: {}),
					updated_at: realClock.now(),
				});
				if (!result) return null;
				return webhookEndpointResponse(result);
			}),

		rotateWebhookEndpointSecret: async (endpointId, next) =>
			runWithTransaction(adapter, async () => {
				const [row] = await findMany(
					"webhook_endpoints",
					[
						{ field: "id", value: endpointId },
						{ field: "deleted", value: false },
					],
					{ limit: 1, lock: "update" },
				);
				if (!row) return null;
				const {
					secret_sealed,
					previous_secret_sealed,
					previous_secret_expires_at,
				} = next(webhookEndpointSigningState(row));
				const updated = await update(
					"webhook_endpoints",
					[
						{ field: "id", value: row.id },
						{ field: "deleted", value: false },
					],
					{
						secret_sealed,
						previous_secret_sealed,
						previous_secret_expires_at,
						updated_at: realClock.now(),
					},
				);
				if (!updated) return null;
				return {
					endpoint: webhookEndpointResponse(updated),
					signing: webhookEndpointSigningState(updated),
				};
			}),

		recordWebhookEndpointFailure: async (endpointId, now) => {
			const consecutiveFailures = await increment(
				"webhook_endpoints",
				[{ field: "id", value: endpointId }],
				"consecutive_failures",
				1,
			);
			if (consecutiveFailures === null) return null;
			await update(
				"webhook_endpoints",
				[
					{ field: "id", value: endpointId },
					{ field: "failing_since", value: null },
				],
				{ failing_since: now },
			);
			const row = await findOne("webhook_endpoints", [
				{ field: "id", value: endpointId },
			]);
			if (!row?.failing_since) return null;
			return {
				consecutive_failures: consecutiveFailures,
				failing_since: row.failing_since,
			};
		},

		resetWebhookEndpointFailures: async (endpointId) => {
			await update("webhook_endpoints", [{ field: "id", value: endpointId }], {
				consecutive_failures: 0,
				failing_since: null,
			});
		},

		throttleWebhookEndpoint: async (endpointId, until) => {
			await update(
				"webhook_endpoints",
				[
					{ field: "id", value: endpointId },
					{ field: "throttled_until", value: null },
				],
				{ throttled_until: until },
			);
			await update(
				"webhook_endpoints",
				[
					{ field: "id", value: endpointId },
					{ field: "throttled_until", value: until, operator: "lt" },
				],
				{ throttled_until: until },
			);
		},

		disableWebhookEndpointIfActive: async (endpointId, reason, at) => {
			const result = await update(
				"webhook_endpoints",
				[
					{ field: "id", value: endpointId },
					{ field: "is_active", value: true },
					{ field: "deleted", value: false },
				],
				{
					is_active: false,
					disabled_reason: reason,
					disabled_at: at,
					updated_at: realClock.now(),
				},
			);
			return result ? webhookEndpointResponse(result) : null;
		},

		deleteWebhookEndpoint: async (endpointId) => {
			return runWithTransaction(adapter, async () => {
				await failQueuedDeliveries(
					endpointId,
					"Webhook endpoint deleted before delivery",
				);

				const updatedEndpoint = await update(
					"webhook_endpoints",
					[
						{ field: "id", value: endpointId },
						{ field: "deleted", value: false },
					],
					{
						deleted: true,
						deleted_at: realClock.now(),
					},
				);

				if (!updatedEndpoint) {
					return null;
				}

				return {
					id: addPrefix("webhook_endpoints", endpointId),
					object: "webhook_endpoint" as const,
					deleted: true,
				};
			});
		},

		failQueuedWebhookDeliveries: async (endpointId, error) =>
			failQueuedDeliveries(endpointId, error),

		listWebhookEndpoints: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						type?: EventsEnum;
						object_type?: string;
						object_id?: string;
						is_active?: boolean;
				  }
				| undefined,
		) => {
			const filters: Where[] = [{ field: "deleted", value: false }];
			if (where?.is_active !== undefined)
				filters.push({ field: "is_active", value: where.is_active });
			const { rows: results, hasMore } = await cursorPage(
				"webhook_endpoints",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(webhookEndpointResponse),
				has_more: hasMore,
			};
		},

		findActiveWebhookEndpoints: async () => {
			const results = await findMany("webhook_endpoints", [
				{ field: "deleted", value: false },
				{ field: "is_active", value: true },
			]);
			return results.map(webhookEndpointResponse);
		},

		createWebhookDelivery: async (delivery: {
			endpoint_id: string;
			event_id: string;
			url: string;
			payload: Record<string, unknown>;
			headers?: Record<string, string>;
			trigger?: WebHookTrigger;
		}) => {
			const timestamps = createTimestampPair();
			const result = await create("webhook_deliveries", {
				...delivery,
				...timestamps,
			});
			return webhookDeliveryResponse(result);
		},

		createWebhookTestDelivery: async (endpoint, input) => {
			const event = await create("events", {
				type: EventsEnum.WEBHOOK_ENDPOINT_TEST,
				data: { webhook_endpoint: endpoint },
				object_type: "webhook_endpoint",
				object_id: stripPrefix(endpoint.id),
				api_version: input.api_version,
				idempotency_key: uuidv7(),
				request_id: input.request_id,
				delivery_count: 0,
				successful_deliveries: 0,
				failed_deliveries: 0,
				created_at: realClock.now(),
			});
			const response = eventResponse(event) as EventResponse<
				typeof EventsEnum.WEBHOOK_ENDPOINT_TEST
			>;
			const delivery = await create("webhook_deliveries", {
				endpoint_id: stripPrefix(endpoint.id),
				event_id: event.id,
				url: endpoint.url,
				payload: webhookEventPayload(
					response,
					endpoint.event_shape ?? WebhookEventShape.SNAPSHOT,
				),
				trigger: WebHookTrigger.MANUAL,
				...createTimestampPair(),
			});
			return webhookDeliveryResponse(delivery);
		},

		findWebhookDeliveryById: async (deliveryId) => {
			const result = await findOne("webhook_deliveries", [
				{ field: "id", value: deliveryId },
			]);
			if (!result) return null;
			return webhookDeliveryResponse(result);
		},

		findWebhookDeliveryForSend: async (deliveryId) => {
			const delivery = await findOne("webhook_deliveries", [
				{ field: "id", value: deliveryId },
			]);
			if (!delivery) return null;
			const endpoint = await findOne("webhook_endpoints", [
				{ field: "id", value: delivery.endpoint_id },
			]);
			return {
				delivery: webhookDeliveryResponse(delivery),
				endpoint: endpoint ? webhookEndpointSigningState(endpoint) : null,
			};
		},

		listWebhookDeliveries: async (
			limit: number | undefined,
			startingAfter: string | undefined,
			endingBefore: string | undefined,
			where:
				| {
						endpoint_id?: string;
						event_id?: string;
						status?: WebHookStatus;
				  }
				| undefined,
		) => {
			const filters: Where[] = [];

			if (where?.endpoint_id)
				filters.push({ field: "endpoint_id", value: where.endpoint_id });
			if (where?.event_id)
				filters.push({ field: "event_id", value: where.event_id });
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"webhook_deliveries",
				filters,
				{
					limit,
					startingAfter,
					endingBefore,
				},
			);

			return {
				object: "list" as const,
				data: results.map(webhookDeliveryResponse),
				has_more: hasMore,
			};
		},

		findWebhookDeliveriesByEndpoint: async (endpointId) => {
			const results = await findMany("webhook_deliveries", [
				{ field: "endpoint_id", value: endpointId },
			]);
			return results.map(webhookDeliveryResponse);
		},
		findWebhookDeliveriesByEvent: async (eventId) => {
			const results = await findAll("webhook_deliveries", [
				{ field: "event_id", value: eventId },
			]);
			return results.map(webhookDeliveryResponse);
		},

		forEachPendingWebhookDeliveryPage: async (before, limit, onPage) => {
			for (const retryAt of [
				{ field: "next_retry_at", value: null },
				{ field: "next_retry_at", value: before, operator: "lte" as const },
			]) {
				let lastId: string | undefined;
				for (;;) {
					const page = await findMany(
						"webhook_deliveries",
						[
							{ field: "status", value: CLAIM_SOURCES, operator: "in" },
							retryAt,
							...(lastId
								? [{ field: "id", value: lastId, operator: "gt" as const }]
								: []),
						],
						{ limit, sortBy: { field: "id", direction: "asc" } },
					);
					const last = page.at(-1);
					if (!last) break;
					await onPage(page.map(webhookDeliveryResponse));
					if (page.length < limit) break;
					lastId = last.id;
				}
			}
		},

		findStaleProcessingWebhookDeliveries: async (before, limit) => {
			const results = await findMany(
				"webhook_deliveries",
				[
					{ field: "status", value: "PROCESSING" },
					{ field: "updated_at", value: before, operator: "lte" },
				],
				{
					limit,
					sortBy: { field: "updated_at", direction: "asc" },
				},
			);
			return results.map(webhookDeliveryResponse);
		},

		createEmailDelivery: async (input) => {
			const result = await create("email_deliveries", {
				...input,
				created_at: createTimestampPair().created_at,
			});
			return emailDeliveryResponse(result);
		},

		listEmailDeliveries: async (limit, startingAfter, endingBefore, where) => {
			const filters: Where[] = [];
			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.test_clock_id)
				filters.push({ field: "test_clock_id", value: where.test_clock_id });
			if (where?.type) filters.push({ field: "type", value: where.type });
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows, hasMore } = await cursorPage("email_deliveries", filters, {
				limit,
				startingAfter,
				endingBefore,
			});
			return {
				object: "list" as const,
				data: rows.map(emailDeliveryResponse),
				has_more: hasMore,
			};
		},

		createPluginHookDeliveries: async (eventId, entries) => {
			const rows: PluginHookDeliveryRecord[] = [];
			for (const entry of entries) {
				const created = await create("plugin_hook_deliveries", {
					event_id: stripPrefix(eventId),
					plugin_id: entry.plugin_id,
					hook: entry.hook,
					status: PluginHookDeliveryStatus.PENDING,
					...createTimestampPair(),
				});
				rows.push(pluginHookDeliveryRecord(created));
			}
			return rows;
		},

		claimPluginHookDelivery: async (delivery) => {
			const stamp = realClock.now();
			const claimed = await updateMany(
				"plugin_hook_deliveries",
				[
					{ field: "id", value: delivery.id },
					{ field: "status", value: PluginHookDeliveryStatus.PENDING },
					{ field: "claimed_at", value: delivery.claimed_at },
				],
				{ claimed_at: stamp, updated_at: stamp },
			);
			return claimed > 0;
		},

		settlePluginHookDelivery: async (id, outcome) => {
			const stamp = realClock.now();
			await update("plugin_hook_deliveries", [{ field: "id", value: id }], {
				status: outcome.status,
				error: outcome.error,
				completed_at: stamp,
				updated_at: stamp,
			});
		},

		listPendingPluginHookDeliveries: async ({ after, limit }) => {
			const rows = await findMany(
				"plugin_hook_deliveries",
				[
					{ field: "status", value: PluginHookDeliveryStatus.PENDING },
					...afterSweepCursor(after),
				],
				{ limit, sortBy: { field: "id", direction: "asc" } },
			);
			return rows.map(pluginHookDeliveryRecord);
		},

		createProviderCallback: async (input) => {
			const result = await create("provider_callbacks", {
				...input,
				provider: "DARAJA",
				outcome: ProviderCallbackOutcome.RECEIVED,
				...createTimestampPair(),
			});
			return { id: result.id };
		},

		updateProviderCallback: async (id, patch, options) => {
			const updated = await update(
				"provider_callbacks",
				[
					{ field: "id", value: id },
					...(options?.fromOutcomes
						? [
								{
									field: "outcome",
									value: options.fromOutcomes,
									operator: "in" as const,
								},
							]
						: []),
				],
				{ ...patch, updated_at: realClock.now() },
			);
			return updated !== null;
		},

		findProviderCallbackById: async (id) => {
			const result = await findOne("provider_callbacks", [
				{ field: "id", value: id },
			]);
			if (!result) return null;
			return providerCallbackResponse(result);
		},

		listProviderCallbacks: async (
			limit,
			startingAfter,
			endingBefore,
			where,
		) => {
			const filters: Where[] = [];

			if (where?.outcome)
				filters.push({ field: "outcome", value: where.outcome });
			if (where?.kind) filters.push({ field: "kind", value: where.kind });
			if (where?.payment_intent_id)
				filters.push({
					field: "payment_intent_id",
					value: where.payment_intent_id,
				});
			if (where?.created_gte)
				filters.push({
					field: "created_at",
					value: where.created_gte,
					operator: "gte",
				});
			if (where?.created_lt)
				filters.push({
					field: "created_at",
					value: where.created_lt,
					operator: "lt",
				});
			const { rows: results, hasMore } = await cursorPage(
				"provider_callbacks",
				filters,
				{
					limit,
					startingAfter,
					endingBefore,
				},
			);

			return {
				object: "list" as const,
				data: results.map(providerCallbackResponse),
				has_more: hasMore,
			};
		},

		findQueueDownStkCallbackReceipts: async (checkoutRequestId) => {
			const stored = await findMany(
				"provider_callbacks",
				[
					{ field: "provider_reference", value: checkoutRequestId },
					{ field: "kind", value: ProviderCallbackKind.STK },
					{ field: "result_code", value: "0" },
					{ field: "outcome", value: ProviderCallbackOutcome.FAILED },
				],
				{ limit: 10, sortBy: { field: "created_at", direction: "asc" } },
			);
			return [
				...new Set(
					stored.flatMap((row) =>
						row.receipt_number ? [row.receipt_number] : [],
					),
				),
			];
		},

		deleteProviderCallbacksBefore: async (before, limit) => {
			const expired = await findMany(
				"provider_callbacks",
				[{ field: "created_at", value: before, operator: "lt" }],
				{ limit, sortBy: { field: "created_at", direction: "asc" } },
			);
			if (expired.length === 0) return 0;
			return removeMany("provider_callbacks", [
				{
					field: "id",
					value: expired.map((record) => record.id),
					operator: "in",
				},
			]);
		},

		updateWebhookDeliveryStatusIfCurrent: async (
			deliveryId: string,
			expectedStatuses: WebHookStatus[],
			data: {
				status: WebHookStatus;
				status_code?: number | null;
				response_body?: string | null;
				response_time_ms?: number | null;
				error?: string | null;
				attempts?: number;
				headers?: Record<string, string>;
				next_retry_at?: number | null;
				delivered_at?: number | null;
				url?: string;
			},
			expectedAttempts?: number,
		) => {
			const result = await update(
				"webhook_deliveries",
				[
					{ field: "id", value: deliveryId },
					{ field: "status", value: expectedStatuses, operator: "in" },
					...(expectedAttempts === undefined
						? []
						: [{ field: "attempts", value: expectedAttempts }]),
				],
				{
					status: data.status,
					url: data.url,
					status_code: data.status_code,
					response_body: data.response_body,
					response_time_ms: data.response_time_ms,
					error: data.error,
					headers: data.headers,
					attempts: data.attempts,
					next_retry_at: data.next_retry_at
						? new Date(data.next_retry_at * 1000)
						: data.next_retry_at === null
							? null
							: undefined,
					delivered_at: data.delivered_at
						? new Date(data.delivered_at * 1000)
						: data.delivered_at === null
							? null
							: undefined,
				},
			);
			return result ? webhookDeliveryResponse(result) : null;
		},

		retryWebhookDelivery: async (deliveryId: string) => {
			const result = await update(
				"webhook_deliveries",
				[
					{ field: "id", value: deliveryId },
					{
						field: "status",
						value: REPLAY_SOURCES,
						operator: "in",
					},
				],
				{
					status: WebHookStatus.PENDING,
					attempts: 0,
					next_retry_at: realClock.now(),
				},
			);
			if (result) return webhookDeliveryResponse(result);
			const existing = await findOne("webhook_deliveries", [
				{ field: "id", value: deliveryId },
			]);
			if (!existing)
				throw new Error(`Webhook delivery ${deliveryId} not found`);
			throw new ApiError(
				`Webhook delivery ${addPrefix("webhook_deliveries", deliveryId)} is being sent; replay it after this attempt finishes`,
				"WEBHOOK_DELIVERY_IN_PROGRESS",
				409,
			);
		},

		redactWebhookDeliveryPayloads: async (before, limit, now) => {
			const rows = await findMany(
				"webhook_deliveries",
				[
					{
						field: "status",
						value: [WebHookStatus.SUCCEEDED, WebHookStatus.FAILED],
						operator: "in",
					},
					{ field: "created_at", value: before, operator: "lt" },
					{ field: "payload_redacted_at", value: null },
				],
				{ limit, sortBy: { field: "created_at", direction: "asc" } },
			);
			let redacted = 0;
			for (const row of rows) {
				const result = await update(
					"webhook_deliveries",
					[
						{ field: "id", value: row.id },
						{ field: "payload_redacted_at", value: null },
					],
					{
						payload: webhookDeliveryEnvelope(
							webhookDeliveryResponse(row).payload,
						),
						response_body: null,
						payload_redacted_at: now,
					},
				);
				if (result) redacted += 1;
			}
			return redacted;
		},

		redactEventData: async (before, limit, now) => {
			const rows = await findMany(
				"events",
				[
					{ field: "created_at", value: before, operator: "lt" },
					{ field: "data_redacted_at", value: null },
				],
				{ limit, sortBy: { field: "created_at", direction: "asc" } },
			);
			if (rows.length === 0) return 0;
			const statusKept = new Map<string, string>();
			for (const row of rows) {
				if (!SUBSCRIPTION_STATUS_EVENT_TYPES.has(row.type)) continue;
				const status = subscriptionStatusOfEventData(row.data);
				if (status) statusKept.set(row.id, status);
			}
			let redacted = 0;
			const plainIds = rows
				.map((row) => row.id)
				.filter((id) => !statusKept.has(id));
			if (plainIds.length > 0) {
				redacted += await updateMany(
					"events",
					[
						{ field: "id", value: plainIds, operator: "in" },
						{ field: "data_redacted_at", value: null },
					],
					{ data: {}, data_redacted_at: now },
				);
			}
			for (const [id, status] of statusKept) {
				const result = await update(
					"events",
					[
						{ field: "id", value: id },
						{ field: "data_redacted_at", value: null },
					],
					{ data: { subscription: { status } }, data_redacted_at: now },
				);
				if (result) redacted += 1;
			}
			return redacted;
		},

		deleteExpiredWebhookDeliveries: async (before, limit) => {
			const expired = await findMany(
				"webhook_deliveries",
				[
					{
						field: "status",
						value: [WebHookStatus.SUCCEEDED, WebHookStatus.FAILED],
						operator: "in",
					},
					{ field: "created_at", value: before, operator: "lt" },
				],
				{ limit, sortBy: { field: "created_at", direction: "asc" } },
			);
			if (expired.length === 0) return 0;
			return removeMany("webhook_deliveries", [
				{
					field: "id",
					value: expired.map((delivery) => delivery.id),
					operator: "in",
				},
			]);
		},

		createAuditLog: async (log) => {
			const result = await create("audit_logs", {
				action: log.action as AuditAction,
				actor_type: log.actor_type as AuditActor,
				actor_id: log.actor_id,
				object_type: log.object_type,
				object_id: log.object_id,
				changes: log.changes,
				ip_address: log.ip_address,
				user_agent: log.user_agent,
				api_version: log.api_version,
				metadata: log.metadata ?? {},
			});
			return auditLogResponse(result);
		},
		findAuditLogById: async (logId) => {
			const result = await findOne("audit_logs", [
				{ field: "id", value: logId },
			]);
			if (!result) return null;
			return auditLogResponse(result);
		},

		listAuditLogs: async (limit, startingAfter, endingBefore, where) => {
			const filters: Where[] = [];
			if (where?.action) filters.push({ field: "action", value: where.action });
			if (where?.actor_type)
				filters.push({ field: "actor_type", value: where.actor_type });
			if (where?.actor_id)
				filters.push({ field: "actor_id", value: where.actor_id });
			if (where?.object_type)
				filters.push({ field: "object_type", value: where.object_type });
			if (where?.object_id)
				filters.push({ field: "object_id", value: where.object_id });
			if (where?.created_gte)
				filters.push({
					field: "created_at",
					value: new Date(where.created_gte * 1000),
					operator: "gte",
				});
			if (where?.created_lte)
				filters.push({
					field: "created_at",
					value: new Date(where.created_lte * 1000),
					operator: "lte",
				});
			const { rows: results, hasMore } = await cursorPage(
				"audit_logs",
				filters,
				{
					limit,
					startingAfter,
					endingBefore,
				},
			);

			return {
				object: "list" as const,
				data: results.map(auditLogResponse),
				has_more: hasMore,
			};
		},

		createCheckoutSession: async (session: {
			mode: string;
			customer_id: string;
			customer_email: string;
			agent_order_id?: string;
			success_url: string;
			cancel_url: string;
			line_items: { price_id: string; quantity: number }[];
			payment_method_id?: string;
			metadata?: Metadata;
			trial_period_days?: number;
			expires_in_minutes?: number;
			allow_promotion_codes?: boolean;
			discount_id?: string | null;
			additional_discount_ids?: string[];
			payment_link_id?: string | null;
			checkout?: {
				base_url: string;
				path?: string;
			};
		}) => {
			const expires_at = session.expires_in_minutes
				? new Date(now().getTime() + session.expires_in_minutes * 60_000)
				: addDaysToDate(now(), 1);
			const publicToken = session.checkout
				? generateCheckoutSessionPublicToken()
				: null;
			const checkoutBaseUrl = session.checkout
				? normalizeCheckoutBaseUrl(session.checkout.base_url)
				: null;
			const checkoutBasePath = session.checkout
				? normalizeCheckoutBasePath(session.checkout.path)
				: null;
			const checkoutPath =
				publicToken && checkoutBasePath
					? buildCheckoutSessionPath(checkoutBasePath, publicToken)
					: null;
			const checkoutUrl =
				checkoutBaseUrl && checkoutPath
					? buildCheckoutSessionUrl(checkoutBaseUrl, checkoutPath)
					: null;
			const timestamps = createTimestampPair();

			const result = await create("checkout_sessions", {
				customer_id: session.customer_id,
				test_clock_id: await customerTestClockId(session.customer_id),
				customer_email: session.customer_email,
				agent_order_id: session.agent_order_id,
				mode: session.mode as CheckoutSessionMode,
				success_url: session.success_url,
				cancel_url: session.cancel_url,
				public_token: publicToken,
				checkout_path: checkoutPath,
				checkout_url: checkoutUrl,
				expires_at,
				metadata: session.metadata ?? {},
				trial_period_days: session.trial_period_days ?? null,
				allow_promotion_codes: session.allow_promotion_codes ?? false,
				discount_id: session.discount_id
					? stripPrefix(session.discount_id)
					: null,
				additional_discounts: additionalSessionDiscountsColumn(
					(session.additional_discount_ids ?? []).map((id) => ({
						discount_id: id,
						discount_code_id: null,
					})),
				),
				payment_link_id: session.payment_link_id
					? stripPrefix(session.payment_link_id)
					: null,
				...timestamps,
			});

			const createdLineItems: DbCheckoutSessionLineItem[] = [];
			for (const item of session.line_items) {
				const lineItem = await create("checkout_session_line_items", {
					session_id: result.id,
					price_id: item.price_id,
					quantity: item.quantity,
				});
				createdLineItems.push(lineItem);
			}

			return checkoutSessionResponse(result, createdLineItems);
		},
		findCheckoutSessionById: async (sessionId) => {
			const result = await findOne("checkout_sessions", [
				{ field: "id", value: sessionId },
			]);
			if (!result) return null;
			return checkoutSessionResponse(
				result,
				await findCheckoutLineItems([result.id]),
			);
		},
		findCheckoutSessionInternalMetadata: async (sessionId) => {
			const result = await findOne("checkout_sessions", [
				{ field: "id", value: sessionId },
			]);
			return internalMetadataOf(result);
		},
		findCheckoutSessionByPaymentIntentId: async (paymentIntentId) => {
			const result = await findOne("checkout_sessions", [
				{ field: "payment_intent_id", value: paymentIntentId },
			]);
			if (!result) return null;

			const lineItems = await findCheckoutLineItems([result.id]);

			return checkoutSessionResponse(result, lineItems);
		},
		findCheckoutSessionByAgentOrderId: async (agentOrderId) => {
			const result = await findOne("checkout_sessions", [
				{ field: "agent_order_id", value: agentOrderId },
			]);
			if (!result) return null;

			const lineItems = await findCheckoutLineItems([result.id]);

			return checkoutSessionResponse(result, lineItems);
		},
		findCheckoutSessionByPublicToken: async (publicToken) => {
			const result = await findOne("checkout_sessions", [
				{ field: "public_token", value: publicToken },
			]);
			if (!result) return null;

			const lineItems = await findCheckoutLineItems([result.id]);

			return checkoutSessionResponse(result, lineItems);
		},

		updateCheckoutSession: async (
			sessionId: string,
			data: {
				status?: CheckoutSessionStatus;
				agent_order_id?: string | null;
				payment_intent_id?: string;
				subscription_id?: string;
				completed_at?: number;
				discount_id?: string | null;
			},
		) => {
			const result = await update(
				"checkout_sessions",
				[{ field: "id", value: sessionId }],
				{
					status: data.status,
					agent_order_id: data.agent_order_id,
					payment_intent_id: data.payment_intent_id,
					subscription_id: data.subscription_id,
					discount_id:
						data.discount_id === undefined
							? undefined
							: data.discount_id && stripPrefix(data.discount_id),
					completed_at: data.completed_at
						? new Date(data.completed_at * 1000)
						: undefined,
				},
			);

			if (!result) throw new Error(`Checkout session ${sessionId} not found`);

			const lineItems = await findCheckoutLineItems([sessionId]);

			return checkoutSessionResponse(result, lineItems);
		},

		linkCheckoutSessionPaymentIntent: async (
			sessionId,
			expectedPaymentIntentId,
			expectedDiscountIds,
			paymentIntentId,
			chargeSnapshot,
		) => {
			const current = await findOne("checkout_sessions", [
				{ field: "id", value: sessionId },
			]);
			if (!current) return null;
			const internalMetadata = withCheckoutChargeSnapshot(
				internalMetadataOf(current),
				chargeSnapshot,
			);
			const result = await update(
				"checkout_sessions",
				[
					{ field: "id", value: sessionId },
					{ field: "status", value: CheckoutSessionStatus.OPEN },
					{ field: "payment_intent_id", value: expectedPaymentIntentId },
					{
						field: "discount_id",
						value: expectedDiscountIds[0]
							? stripPrefix(expectedDiscountIds[0])
							: null,
					},
				],
				{
					payment_intent_id: paymentIntentId,
					internal_metadata: expectedPaymentIntentId
						? withSupersededPaymentIntent(
								internalMetadata,
								expectedPaymentIntentId,
							)
						: internalMetadata,
				},
			);
			if (!result || !sameDiscountStack(result, expectedDiscountIds)) {
				return null;
			}

			return checkoutSessionResponse(
				result,
				await findCheckoutLineItems([result.id]),
			);
		},

		priceCheckoutSessionLineItems: async (sessionId) => {
			const priced: Array<{ price: DbPrice; quantity: number }> = [];
			for (const item of await findCheckoutLineItems([sessionId])) {
				const price = await findOne("prices", [
					{ field: "id", value: item.price_id },
				]);
				if (!price) throw new Error(`Price ${item.price_id} not found`);
				priced.push({ price, quantity: item.quantity });
			}
			const productIds = [
				...new Set(priced.map(({ price }) => price.product_id)),
			];
			const products = new Map(
				(productIds.length
					? await findMany(
							"products",
							[{ field: "id", value: productIds, operator: "in" }],
							{ limit: productIds.length },
						)
					: []
				).map((product) => [product.id, product]),
			);

			const lines: CheckoutSessionLineAmount[] = [];
			for (const { price, quantity } of priced) {
				const product = products.get(price.product_id);
				if (!product) throw new Error(`Product ${price.product_id} not found`);
				const { unitAmount, amount } = await licensedLineAmount(
					price,
					quantity,
				);
				const line = calculateLineTax(
					{
						amount,
						taxRate: productTaxPercent(product),
						productId: addPrefix("products", product.id),
						priceId: addPrefix("prices", price.id),
						currency: price.currency,
					},
					options.calculateLineTax,
				);
				lines.push({
					price_id: addPrefix("prices", price.id),
					description: product.name,
					type: price.type,
					currency: price.currency,
					quantity,
					unit_amount:
						unitAmount * quantity === line.amount ? unitAmount : null,
					price_amount: amount,
					amount: line.amount,
					tax_amount: line.taxAmount,
					tax_rate: productTaxPercent(product),
					product_id: product.id,
				});
			}
			return lines;
		},

		expireCheckoutSession: async (sessionId: string) => {
			const result = await update(
				"checkout_sessions",
				[
					{ field: "id", value: sessionId },
					{
						field: "status",
						value: EXPIRABLE_CHECKOUT_SESSION_STATUSES,
						operator: "in",
					},
				],
				{
					status: CheckoutSessionStatus.EXPIRED,
				},
			);

			if (!result) return null;

			const lineItems = await findCheckoutLineItems([sessionId]);

			return checkoutSessionResponse(result, lineItems);
		},

		completeOpenCheckoutSession: async (
			sessionId: string,
			completedAt: number,
			expectedDiscountIds,
		) => {
			const result = await update(
				"checkout_sessions",
				[
					{ field: "id", value: sessionId },
					{
						field: "status",
						value: COMPLETABLE_CHECKOUT_SESSION_STATUSES,
						operator: "in",
					},
					...(expectedDiscountIds === undefined
						? []
						: [
								{
									field: "discount_id",
									value: expectedDiscountIds[0]
										? stripPrefix(expectedDiscountIds[0])
										: null,
								},
							]),
				],
				{
					status: CheckoutSessionStatus.COMPLETE,
					completed_at: new Date(completedAt * 1000),
				},
			);

			if (!result) return null;
			if (
				expectedDiscountIds !== undefined &&
				!sameDiscountStack(result, expectedDiscountIds)
			) {
				throw new ApiError(
					"The checkout session's promotion code changed while the payment was starting; read the session again and pay.",
					"CHECKOUT_SESSION_CHANGED",
					409,
				);
			}

			const lineItems = await findCheckoutLineItems([sessionId]);

			return checkoutSessionResponse(result, lineItems);
		},

		listCheckoutSessions: async (
			limit: number | undefined,
			starting_after: string | undefined,
			ending_before: string | undefined,
			where:
				| {
						customer_id?: string;
						status?: CheckoutSessionStatus;
				  }
				| undefined,
		) => {
			const filters: Where[] = [];

			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"checkout_sessions",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			const sessionIds = results.map((s) => s.id);
			const allLineItems =
				sessionIds.length > 0 ? await findCheckoutLineItems(sessionIds) : [];

			const lineItemsBySession = allLineItems.reduce(
				(acc, item) => {
					if (!acc[item.session_id]) {
						acc[item.session_id] = [];
					}
					acc[item.session_id].push(item);
					return acc;
				},
				{} as Record<string, DbCheckoutSessionLineItem[]>,
			);

			const data = results.map((session) =>
				checkoutSessionResponse(session, lineItemsBySession[session.id] ?? []),
			);

			return {
				object: "list" as const,
				data,
				has_more: hasMore,
			};
		},

		findExpiredCheckoutSessions: async (before, limit) => {
			const sessions = await findMany(
				"checkout_sessions",
				[
					{ field: "status", value: "OPEN" },
					{ field: "expires_at", value: before, operator: "lte" },
					{ field: "test_clock_id", value: null },
				],
				{ limit, sortBy: { field: "expires_at", direction: "asc" } },
			);
			if (!sessions.length) return [];

			const sessionIds = sessions.map((s) => s.id);
			const lineItems = await findCheckoutLineItems(sessionIds);

			const lineItemsBySession = new Map<string, typeof lineItems>();
			for (const item of lineItems) {
				const existing = lineItemsBySession.get(item.session_id) ?? [];
				existing.push(item);
				lineItemsBySession.set(item.session_id, existing);
			}

			return sessions.map((session) => {
				const items = lineItemsBySession.get(session.id) ?? [];
				return checkoutSessionResponse(session, items);
			});
		},

		createCheckoutSessionLineItems: async (
			sessionId: string,
			lineItems: { price_id: string; quantity: number }[],
		) => {
			const created: DbCheckoutSessionLineItem[] = [];

			for (const item of lineItems) {
				const result = await create("checkout_session_line_items", {
					session_id: sessionId,
					price_id: item.price_id,
					quantity: item.quantity,
				});
				created.push(result);
			}

			return created.map(checkoutSessionLineItemResponse);
		},

		findCheckoutSessionLineItemsBySession: async (
			sessionId: string,
			limit: number | undefined,
			startingAfter: number | undefined,
			endingBefore: number | undefined,
		) => {
			const filters: Where[] = [];

			if (sessionId) filters.push({ field: "session_id", value: sessionId });
			const { rows: results, hasMore } = await cursorPage(
				"checkout_session_line_items",
				filters,
				{
					limit,
					startingAfter,
					endingBefore,
				},
			);

			return {
				object: "list" as const,
				data: results.map(checkoutSessionLineItemResponse),
				has_more: hasMore,
				session_id: sessionId,
			};
		},

		deleteCheckoutSessionLineItemsBySession: async (sessionId) => {
			await removeMany("checkout_session_line_items", [
				{ field: "session_id", value: sessionId },
			]);
		},

		...createSubscriptionScheduleMethods({
			ops: { create, findOne, findMany, update, count },
			keysetPage,
			createTimestampPair,
			lockSubscription,
			endOrRemoveSubscriptionItem,
		}),

		createTestClock: async ({ name, frozen_time }) =>
			testClockResponse(
				await create("test_clocks", {
					name,
					frozen_time,
					status: TestClockStatus.READY,
					outcome_queue: [],
					simulated_results: {},
					...createTimestampPair(),
				}),
			),

		findTestClockById: async (id) => {
			const result = await findOne("test_clocks", liveTestClock(id));
			return result ? testClockResponse(result) : null;
		},

		listTestClocks: async ({ limit, starting_after, ending_before }) => {
			const { rows, hasMore } = await cursorPage(
				"test_clocks",
				[{ field: "deleted_at", value: null }],
				{ limit, startingAfter: starting_after, endingBefore: ending_before },
			);
			return { data: rows.map(testClockResponse), has_more: hasMore };
		},

		countTestClockCustomers: (id) =>
			count("customers", [
				{ field: "test_clock_id", value: id },
				{ field: "deleted", value: false },
			]),

		transitionTestClock: async (id, from, patch) => {
			const result = await update(
				"test_clocks",
				[
					...liveTestClock(id),
					{ field: "status", value: from, operator: "in" },
				],
				{
					status: patch.status,
					updated_at: realClock.now(),
					...(patch.advance_target !== undefined && {
						advance_target: patch.advance_target,
					}),
					...(patch.failure !== undefined && { failure: patch.failure }),
					...(patch.frozen_time !== undefined && {
						frozen_time: patch.frozen_time,
					}),
				},
			);
			return result ? testClockResponse(result) : null;
		},

		setTestClockTime: async (id, frozenTime) => {
			const result = await update("test_clocks", liveTestClock(id), {
				frozen_time: frozenTime,
				updated_at: realClock.now(),
			});
			if (!result) {
				throw new TestClockNotFoundError(
					addPrefix("test_clocks", stripPrefix(id)),
				);
			}
		},

		softDeleteTestClock: async (id) =>
			runWithTransaction(adapter, async () => {
				const deletedAt = realClock.now();
				const deleted = await update(
					"test_clocks",
					[
						...liveTestClock(id),
						{
							field: "status",
							value: DELETABLE_TEST_CLOCK_STATUSES,
							operator: "in",
						},
					],
					{ deleted_at: deletedAt },
				);
				if (!deleted) {
					const current = await findOne("test_clocks", liveTestClock(id));
					if (!current) return false;
					const clock = testClockResponse(current);
					throw new TestClockAdvancingError({
						testClockId: clock.id,
						// SAFETY: the table's check constraint requires advance_target while ADVANCING.
						advanceTarget: clock.advance_target as number,
					});
				}
				await updateMany(
					"customers",
					[
						{ field: "test_clock_id", value: id },
						{ field: "deleted", value: false },
					],
					{ deleted: true, deleted_at: deletedAt },
				);
				return true;
			}),

		cancelTestClockSubscription: async (subscriptionId, endedAt) => {
			const result = await update(
				"subscriptions",
				[
					{ field: "id", value: subscriptionId },
					{
						field: "status",
						value: SUBSCRIPTION_CANCEL_SOURCES,
						operator: "in",
					},
				],
				{
					status: SubscriptionStatus.CANCELED,
					canceled_at: endedAt,
					ended_at: endedAt,
				},
			);
			if (!result) return null;
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: result.id },
				{ field: "ended_at", value: null },
			]);
			const prices =
				items.length > 0
					? await findMany("prices", [
							{
								field: "id",
								operator: "in",
								value: items.map((item) => item.price_id),
							},
						])
					: [];
			return subscriptionResponse(result, items, prices);
		},

		pushTestClockOutcomes: (id, outcomes) =>
			changeTestClockJson(id, (clock) => {
				const outcome_queue = [...outcomeQueueOf(clock), ...outcomes];
				return {
					patch: { outcome_queue },
					result: testClockResponse({ ...clock, outcome_queue }),
				};
			}),

		takeTestClockOutcome: (id, kind) =>
			changeTestClockJson(id, (clock) => {
				const queue = outcomeQueueOf(clock);
				const index = queue.findIndex((entry) => entry.kind === kind);
				if (index === -1) return { result: null };
				return {
					patch: { outcome_queue: queue.toSpliced(index, 1) },
					result: queue[index]!.outcome,
				};
			}),

		recordSimulatedResult: async (
			id,
			providerTransactionId,
			outcome,
			pushedAt,
		) => {
			await changeTestClockJson(id, (clock) => ({
				patch: {
					simulated_results: {
						...simulatedResultsOf(clock),
						[providerTransactionId]: {
							outcome,
							pushed_at: Math.floor(pushedAt.getTime() / 1000),
						},
					},
				},
				result: undefined,
			}));
		},

		findSimulatedResult: async (id, providerTransactionId) => {
			const clock = await findOne("test_clocks", liveTestClock(id));
			const results = simulatedResultsOf(clock);
			return results[providerTransactionId]?.outcome ?? null;
		},

		findNextTestClockEvent: async (
			testClockId,
			notAfter,
			skip = [],
			dunning = DEFAULT_DUNNING_CONFIG,
			leads: ReminderLeadDays = DEFAULT_REMINDER_LEAD_DAYS,
		) => {
			const onClock: Where = { field: "test_clock_id", value: testClockId };
			const isSkipped = (
				type: TestClockDueEvent["type"],
				id: string,
				at: Date | null,
			) =>
				at !== null &&
				skip.some(
					(entry) =>
						entry.type === type &&
						stripPrefix(entry.id) === id &&
						entry.at.getTime() === at.getTime(),
				);
			const limitFor = (type: TestClockDueEvent["type"]) =>
				1 + skip.filter((entry) => entry.type === type).length;
			const firstDue = async (
				type: "trial_end" | "resume" | "checkout_expiry",
				model: "subscriptions" | "checkout_sessions",
				status: string,
				field: "trial_end" | "resumes_at" | "expires_at",
			) =>
				(
					await findMany(
						model,
						[
							onClock,
							Array.isArray(status)
								? { field: "status", value: status, operator: "in" }
								: { field: "status", value: status },
							{ field, value: notAfter, operator: "lte" },
						],
						{ sortBy: { field, direction: "asc" }, limit: limitFor(type) },
					)
				).find((row) => !isSkipped(type, row.id, row[field]));
			const candidates: TestClockDueEvent[] = [];

			const unskipped = (due: DueRenewal[]) =>
				due.filter(({ id, at }) => !isSkipped("renewal", id, at));
			const renewal = earliestDue(
				unskipped(
					await scanDueRenewals([onClock], notAfter, (due, lastPeriodEnd) => {
						const best = earliestDue(unskipped(due), notAfter);
						return best !== null && lastPeriodEnd > best.at;
					}),
				),
				notAfter,
			);
			if (renewal) {
				candidates.push({
					type: "renewal",
					at: renewal.at,
					subscription_id: addPrefix("subscriptions", renewal.id),
					period_end: new Date(
						Math.floor(renewal.periodEnd.getTime() / 1000) * 1000,
					).toISOString(),
				});
			}
			const trial = await firstDue(
				"trial_end",
				"subscriptions",
				SubscriptionStatus.TRIALING,
				"trial_end",
			);
			if (trial) {
				candidates.push({
					type: "trial_end",
					at: trial.trial_end,
					subscription_id: addPrefix("subscriptions", trial.id),
				});
			}
			const resume = await firstDue(
				"resume",
				"subscriptions",
				SubscriptionStatus.PAUSED,
				"resumes_at",
			);
			if (resume) {
				candidates.push({
					type: "resume",
					at: resume.resumes_at,
					subscription_id: addPrefix("subscriptions", resume.id),
				});
			}
			const incomplete = (
				await findMany(
					"subscriptions",
					[
						onClock,
						{ field: "status", value: SubscriptionStatus.INCOMPLETE },
						{
							field: "current_period_start",
							value: new Date(
								notAfter.getTime() - INCOMPLETE_SUBSCRIPTION_EXPIRY_MS,
							),
							operator: "lte",
						},
					],
					{
						sortBy: { field: "current_period_start", direction: "asc" },
						limit: limitFor("incomplete_expiry"),
					},
				)
			)
				.map((row) => ({
					id: row.id,
					at: new Date(
						row.current_period_start.getTime() +
							INCOMPLETE_SUBSCRIPTION_EXPIRY_MS,
					),
				}))
				.find(({ id, at }) => !isSkipped("incomplete_expiry", id, at));
			if (incomplete) {
				candidates.push({
					type: "incomplete_expiry",
					at: incomplete.at,
					subscription_id: addPrefix("subscriptions", incomplete.id),
				});
			}
			const subscriptionReminder = earliestDue(
				(
					await findClockReminders(
						{ findMany, findOne },
						leads,
						testClockId,
						notAfter,
						() => limitFor("reminder"),
					)
				)
					.filter(({ id, at }) => !isSkipped("reminder", id, at))
					.map((due) => ({ row: due, id: due.id, at: due.at })),
				notAfter,
			);
			if (subscriptionReminder) {
				candidates.push({
					type: "reminder",
					at: subscriptionReminder.at,
					subscription_id: addPrefix("subscriptions", subscriptionReminder.id),
					kind: subscriptionReminder.row.kind,
					period_end: subscriptionReminder.row.period_end.toISOString(),
				});
			}

			const pastDue = await findMany("subscriptions", [
				onClock,
				{ field: "status", value: SubscriptionStatus.PAST_DUE },
			]);
			if (pastDue.length) {
				const retry = (
					await findMany(
						"invoices",
						[
							{
								field: "subscription_id",
								value: pastDue.map((subscription) => subscription.id),
								operator: "in",
							},
							{ field: "status", value: InvoiceStatus.OPEN },
							{
								field: "collection_method",
								value: CollectionMethod.CHARGE_AUTOMATICALLY,
							},
							{ field: "amount_due", value: 0, operator: "gt" },
							{
								field: "next_payment_attempt",
								value: notAfter,
								operator: "lte",
							},
						],
						{
							sortBy: { field: "next_payment_attempt", direction: "asc" },
							limit: limitFor("dunning"),
						},
					)
				).find(
					(row) => !isSkipped("dunning", row.id, row.next_payment_attempt),
				);
				if (retry) {
					candidates.push({
						type: "dunning",
						at: retry.next_payment_attempt,
						subscription_id: addPrefix("subscriptions", retry.subscription_id),
						invoice_id: addPrefix("invoices", retry.id),
						attempt: retry.attempt_count + 1,
					});
				}
				const pastDueConfigs = new Map(
					await Promise.all(
						pastDue.map(
							async (subscription) =>
								[
									subscription.id,
									applyDunningOverride(
										dunning,
										await subscriptionDunning(
											subscription.id,
											subscription.dunning,
										),
									),
								] as const,
						),
					),
				);
				const configOf = (subscriptionId: string | null) =>
					(subscriptionId ? pastDueConfigs.get(subscriptionId) : undefined) ??
					dunning;
				const reminder = earliestDue(
					(
						await findMany("invoices", [
							{
								field: "subscription_id",
								value: pastDue.map((subscription) => subscription.id),
								operator: "in",
							},
							{ field: "status", value: InvoiceStatus.OPEN },
							{
								field: "collection_method",
								value: CollectionMethod.CHARGE_AUTOMATICALLY,
							},
							{ field: "amount_due", value: 0, operator: "gt" },
							{ field: "next_payment_attempt", value: null, operator: "ne" },
						])
					)
						.filter(
							(row) =>
								row.attempt_count <
									maxDunningAttempts(configOf(row.subscription_id)) &&
								row.dunning_reminded_attempt !== row.attempt_count + 1,
						)
						.map((row) => ({
							row,
							id: row.id,
							at: row.next_payment_attempt
								? new Date(
										row.next_payment_attempt.getTime() -
											dunningReminderLeadMs(configOf(row.subscription_id)),
									)
								: null,
						}))
						.filter(({ id, at }) => !isSkipped("dunning_reminder", id, at)),
					notAfter,
				);
				if (reminder?.row.subscription_id) {
					candidates.push({
						type: "dunning_reminder",
						at: reminder.at,
						subscription_id: addPrefix(
							"subscriptions",
							reminder.row.subscription_id,
						),
						invoice_id: addPrefix("invoices", reminder.row.id),
						attempt: reminder.row.attempt_count + 1,
					});
				}
			}

			const drafts = await withoutPausedSubscriptions(
				await findMany("invoices", [
					onClock,
					{ field: "status", value: InvoiceStatus.DRAFT },
					{ field: "auto_advance", value: true },
				]),
			);
			const finalize = earliestDue(
				drafts
					.map((row) => {
						const times = [row.next_payment_attempt, row.period_end].filter(
							(time): time is Date => time !== null,
						);
						return {
							row,
							id: row.id,
							at: times.length
								? new Date(Math.min(...times.map((time) => time.getTime())))
								: null,
						};
					})
					.filter(({ id, at }) => !isSkipped("invoice_finalize", id, at)),
				notAfter,
			);
			if (finalize) {
				candidates.push({
					type: "invoice_finalize",
					at: finalize.at,
					invoice_id: addPrefix("invoices", finalize.row.id),
				});
			}

			const sendInvoices = await withoutPausedSubscriptions(
				await findMany("invoices", [
					onClock,
					{ field: "status", value: InvoiceStatus.OPEN },
					{ field: "collection_method", value: CollectionMethod.SEND_INVOICE },
				]),
			);
			const firstReminderAt = async (row: DbInvoice, dueDate: Date) => {
				const subscription = row.subscription_id
					? await findOne("subscriptions", [
							{ field: "id", value: row.subscription_id },
						])
					: null;
				const customer = subscription
					? null
					: await findOne("customers", [
							{ field: "id", value: row.customer_id },
						]);
				const zone = resolveBillingTimeZone({
					customerTimeZone:
						subscription?.billing_time_zone ?? customer?.time_zone,
					defaultTimeZone: defaultBillingTimeZone,
				});
				const config = applyDunningOverride(
					dunning,
					subscription
						? await subscriptionDunning(subscription.id, subscription.dunning)
						: null,
				);
				const at = nextReminderCheckAt({
					dueDate: Math.floor(dueDate.getTime() / 1000),
					attemptCount: 0,
					offsetsDays: config.invoiceReminders.offsetsDays,
					uncollectibleAfterDays:
						config.invoiceReminders.uncollectibleAfterDays,
					snapStage: (stageAt) =>
						Math.floor(
							snapToWindow(new Date(stageAt * 1000), {
								zone,
								invoiceId: row.id,
								config,
							}).getTime() / 1000,
						),
				});
				return new Date(at * 1000);
			};
			const reminder = earliestDue(
				(
					await Promise.all(
						sendInvoices.map(async (row) => ({
							row,
							id: row.id,
							at: !row.due_date
								? null
								: row.attempt_count > 0 && row.next_payment_attempt
									? row.next_payment_attempt
									: await firstReminderAt(row, row.due_date),
						})),
					)
				).filter(({ id, at }) => !isSkipped("invoice_reminder", id, at)),
				notAfter,
			);
			if (reminder) {
				candidates.push({
					type: "invoice_reminder",
					at: reminder.at,
					invoice_id: addPrefix("invoices", reminder.row.id),
				});
			}

			const checkout = await firstDue(
				"checkout_expiry",
				"checkout_sessions",
				CheckoutSessionStatus.OPEN,
				"expires_at",
			);
			if (checkout) {
				candidates.push({
					type: "checkout_expiry",
					at: checkout.expires_at,
					checkout_session_id: addPrefix("checkout_sessions", checkout.id),
				});
			}

			const creditExpiry = (
				await findMany(
					"customer_meter_credit_remainders",
					[
						onClock,
						{ field: "expiry_due_at", value: notAfter, operator: "lte" },
					],
					{
						sortBy: { field: "expiry_due_at", direction: "asc" },
						limit: limitFor("meter_credit_expiry"),
					},
				)
			).find(
				(row) =>
					!isSkipped(
						"meter_credit_expiry",
						row.customer_meter_credit_id,
						row.expiry_due_at,
					),
			);
			if (creditExpiry?.expiry_due_at) {
				candidates.push({
					type: "meter_credit_expiry",
					at: creditExpiry.expiry_due_at,
					credit_id: addPrefix(
						"customer_meter_credits",
						creditExpiry.customer_meter_credit_id,
					),
				});
			}

			const clock = await findOne("test_clocks", [
				{ field: "id", value: testClockId },
			]);
			const simulated = simulatedResultsOf(clock);
			const checkAt = (providerTransactionId: string | null) => {
				const pushedAt = providerTransactionId
					? simulated[providerTransactionId]?.pushed_at
					: undefined;
				return pushedAt === undefined
					? null
					: new Date(pushedAt * 1000 + PAYMENT_STATUS_CHECK_DELAY_MS);
			};
			const pushed = Object.keys(simulated).filter((providerTransactionId) => {
				const at = checkAt(providerTransactionId);
				return at !== null && at.getTime() <= notAfter.getTime();
			});
			if (pushed.length) {
				const intents = await findMany("payment_intents", [
					onClock,
					{
						field: "status",
						value: NON_TERMINAL_PAYMENT_INTENT_STATUSES,
						operator: "in",
					},
					{ field: "provider_transaction_id", value: pushed, operator: "in" },
				]);
				const statusCheck = earliestDue(
					intents
						.map((row) => ({
							row,
							id: row.id,
							at: checkAt(row.provider_transaction_id),
						}))
						.filter(({ id, at }) => !isSkipped("payment_status_check", id, at)),
					notAfter,
				);
				if (statusCheck) {
					candidates.push({
						type: "payment_status_check",
						at: statusCheck.at,
						payment_intent_id: addPrefix("payment_intents", statusCheck.row.id),
					});
				}
			}

			const processingRefunds = (
				await findMany("refunds", [
					onClock,
					{ field: "status", value: RefundStatus.PROCESSING },
				])
			).map(refundResponse);
			const refundCheck = earliestDue(
				processingRefunds.flatMap((refund) => {
					const pushedAt =
						isRefundStatusCheckDue(refund) && refund.provider_reference
							? simulated[refund.provider_reference]?.pushed_at
							: undefined;
					if (pushedAt === undefined) return [];
					const id = stripPrefix(refund.id);
					const at = new Date(pushedAt * 1000 + REFUND_STATUS_STALE_AFTER_MS);
					return isSkipped("refund_status_check", id, at)
						? []
						: [{ row: refund, id, at }];
				}),
				notAfter,
			);
			if (refundCheck) {
				candidates.push({
					type: "refund_status_check",
					at: refundCheck.at,
					refund_id: refundCheck.row.id,
				});
			}

			const flaggedRefunds = processingRefunds.flatMap((refund) => {
				const claimantId = conflictingRefundId(refund);
				return claimantId ? [{ refund, claimantId }] : [];
			});
			if (flaggedRefunds.length) {
				const claimants = new Map(
					(
						await findMany("refunds", [
							{
								field: "id",
								value: flaggedRefunds.map(({ claimantId }) =>
									stripPrefix(claimantId),
								),
								operator: "in",
							},
						])
					).map((row) => [addPrefix("refunds", row.id), row]),
				);
				const recheck = earliestDue(
					flaggedRefunds.flatMap(({ refund, claimantId }) => {
						const claimant = claimants.get(claimantId);
						if (
							!claimant ||
							!isReversalRecheckDue(refund, refundResponse(claimant))
						) {
							return [];
						}
						const id = stripPrefix(refund.id);
						const at = claimant.canceled_at ?? claimant.failed_at;
						return isSkipped("refund_recheck", id, at)
							? []
							: [{ row: refund, id, at }];
					}),
					notAfter,
				);
				if (recheck) {
					candidates.push({
						type: "refund_recheck",
						at: recheck.at,
						refund_id: recheck.row.id,
					});
				}
			}

			const processingPayouts = (
				await findMany("payouts", [
					onClock,
					{ field: "status", value: PayoutStatus.PROCESSING },
				])
			).map(payoutResponse);
			const payoutCheck = earliestDue(
				processingPayouts.flatMap((payout) => {
					const pushedAt = isPayoutStatusCheckDue(payout)
						? simulated[payout.originator_conversation_id]?.pushed_at
						: undefined;
					if (pushedAt === undefined) return [];
					const id = stripPrefix(payout.id);
					const at = new Date(pushedAt * 1000 + PAYOUT_STATUS_STALE_AFTER_MS);
					return isSkipped("payout_status_check", id, at)
						? []
						: [{ row: payout, id, at }];
				}),
				notAfter,
			);
			if (payoutCheck) {
				candidates.push({
					type: "payout_status_check",
					at: payoutCheck.at,
					payout_id: payoutCheck.row.id,
				});
			}

			candidates.sort(
				(a, b) =>
					a.at.getTime() - b.at.getTime() ||
					TEST_CLOCK_EVENT_ORDER.indexOf(a.type) -
						TEST_CLOCK_EVENT_ORDER.indexOf(b.type),
			);
			return candidates[0] ?? null;
		},
	};
	return internalAdapter;
};
