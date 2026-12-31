import {
	applyDunningOverride,
	DEFAULT_DUNNING_CONFIG,
	dunningEpisodeEnd,
	dunningReminderAt,
	extractReceiptResolution,
	extractReceiptScreening,
	formatAssetUnits,
	isReceiptUnresolvedOver7Days,
	maxDunningAttempts,
	plannedDunningRetries,
	receiptHintReferences,
	redactMaskedPayerPhone,
	resolveBillingTimeZone,
} from "@senly/core";
import type { ResolvedDunningConfig, SenlyOptions } from "@senly/core";
import {
	customerPaymentMessage,
	type PaymentErrorRegistry,
	type PaymentErrorSource,
	paymentErrorSource,
} from "@senly/core/errors";
import type { PaymentProvider } from "@senly/provider";
import type {
	NetworkReport,
	Reason as ActivationReason,
} from "@senly/provider/transfer-contract";
import {
	currencyExponent,
	isCurrency,
	packageQuantity,
	type TaxBehavior,
} from "@senly/shared";
import * as z from "zod";

import {
	agentRetrySchema,
	publishedCurrencySchema,
	benefitGrantIdSchema,
	benefitGrantStatusSchema,
	benefitIdSchema,
	checkoutSessionIdSchema,
	creditNoteIdSchema,
	CUSTOMER_DETAIL_RELATED_LIMIT,
	customerIdSchema,
	DETAIL_RELATED_LIMIT,
	discountIdSchema,
	discountStateFrom,
	DOMAIN_LIST_LIMIT_DEFAULT,
	DOMAIN_LIST_LIMIT_MAX,
	eventIdSchema,
	invoiceEmailDeliveriesSchema,
	invoiceIdSchema,
	invoiceStatusSchema,
	METER_EVENT_SCAN,
	meterIdSchema,
	subscriptionIdSchema,
	subscriptionStatusSchema,
	OVERVIEW_MONEY_WINDOW_MS,
	OVERVIEW_SCAN_CAP,
	OVERVIEW_STUCK_AFTER_MS,
	OVERVIEW_WINDOW_MS,
	PENDING_PAYOUT_STATUSES,
	UNFINISHED_PAYMENT_INTENT_STATUSES,
	packageDimensionsSchema,
	paymentAttemptKind,
	promptMetadataSchema,
	payoutAmountIssue,
	providerCallbackRouteSchema,
	providerReasonSchema,
	settledAttempt,
	paymentIntentIdSchema,
	paymentMethodIdSchema,
	payoutIdSchema,
	priceIdSchema,
	productIdSchema,
	receiptIdSchema,
	TEST_CLOCK_TIMELINE_LIMIT,
	transactionIdSchema,
	transactionChannelSchema,
	usageAlertThresholdSchema,
	webhookDeliveryIdSchema,
	webhookEndpointIdSchema,
	refundIdSchema,
	refundReviewSchema,
	refundScreeningResultSchema,
	FACET_VALUES,
} from "./contract";
import type {
	FacetCounts,
	FacetQuery,
	FacetResource,
	FacetField,
	ListOrder,
	PriceStatus,
	BenefitDetail,
	BenefitFulfillmentStatus,
	BenefitGrantDetail,
	BenefitGrantList,
	BenefitGrantListQuery,
	BenefitGrantSummary,
	BenefitList,
	BenefitListQuery,
	BenefitState,
	BenefitSummary,
	BenefitType,
	CheckoutSessionDetail,
	CheckoutSessionLineItem,
	CheckoutSessionList,
	CheckoutSessionListQuery,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	CheckoutSessionSummary,
	CreditNoteDetail,
	CorrelationHit,
	CorrelationSearch,
	CorrelationSearchQuery,
	CreditNoteList,
	CreditNoteListRow,
	InvoiceListRow,
	SubscriptionListRow,
	TestClockRef,
	PaymentIntentStatus,
	CreditNoteListQuery,
	CreditNoteOutcome,
	CreditNoteReason,
	CreditNoteStatus,
	CreditNoteSummary,
	CustomerBalanceTransaction,
	CustomerBalanceTransactionList,
	CustomerBalanceTransactionListQuery,
	CustomerBalanceTransactionType,
	CustomerDetail,
	TestClockDetail,
	CustomerInvoice,
	CustomerList,
	CustomerListQuery,
	CustomerListRow,
	CustomerPaymentIntent,
	CustomerSubscription,
	CustomerSummary,
	CustomerTransaction,
	DeliveryList,
	DeliveryListQuery,
	DeliverySummary,
	DiscountCurrencyOptionSummary,
	DiscountDetail,
	DiscountFull,
	DiscountList,
	DiscountListRow,
	DiscountListQuery,
	DiscountRedemption,
	DiscountSummary,
	DiscountTargets,
	DomainCounters,
	EventDetail,
	EventList,
	EventListQuery,
	EventSummary,
	InvoiceCollection,
	InvoiceCollectionMethod,
	InvoiceDetail,
	InvoiceEmailDelivery,
	InvoiceFull,
	InvoiceLine,
	InvoiceList,
	InvoiceListQuery,
	InvoiceDue,
	InvoiceStatus,
	InvoiceSummary,
	LedgerEntry,
	ListTotal,
	ListTotalResource,
	MeterDetail,
	MeterEvent,
	MeterEventStatus,
	MeterRow,
	MeterList,
	MeterListQuery,
	MeterSummary,
	MoneyLine,
	OverviewMoney,
	OverviewMoneyTotal,
	OverviewStuck,
	OverviewStuckKind,
	PayerMatchesSender,
	PaymentAttemptDisputeFacts,
	PaymentAttemptSummary,
	PaymentError,
	PaymentErrorAgent,
	PaymentIntentDetail,
	PaymentIntentCallback,
	PaymentIntentList,
	PaymentIntentListQuery,
	PaymentIntentReconciliation,
	PaymentIntentSummary,
	PaymentMethodDetail,
	PaymentMethodList,
	PaymentMethodListQuery,
	PaymentMethodState,
	PaymentMethodSummary,
	PaymentLinkList,
	PaymentLinkListRow,
	PaymentLinkListQuery,
	PaymentLinkSummary,
	PayoutCreateInput,
	PayoutDetail,
	PayoutCallback,
	PayoutList,
	PayoutListQuery,
	PayoutNotice,
	PayoutStatus,
	PayoutSummary,
	PriceCheckoutSession,
	PriceDetail,
	PriceFull,
	PriceList,
	PriceListQuery,
	PriceCatalogRow,
	PriceListRow,
	PriceSummary,
	PriceTier,
	ProductDetail,
	ProductFull,
	ProductList,
	ProductListQuery,
	ProductListRow,
	ProductSummary,
	ProviderCallbackKind,
	ProviderCallbackListRow,
	ProviderCallbackOutcome,
	ProviderCallbackRoute,
	ProviderCallbackSummary,
	ProviderRequestStatus,
	ProvidersReportView,
	ReceiptCandidateAttempt,
	ReceiptDetail,
	ReceiptList,
	ReceiptListQuery,
	ReceiptMatch,
	ReceiptMatchReason,
	ReceiptResolution,
	ReceiptScreening,
	ReceiptSuggestedMatches,
	ReceiptSummary,
	RefundDetail,
	RefundMode,
	RefundSummary,
	RefundTarget,
	RefundTransferStatus,
	SeatSummary,
	SubscriptionDetail,
	SubscriptionPastDue,
	SubscriptionFull,
	SubscriptionItem,
	SubscriptionList,
	SubscriptionListQuery,
	SubscriptionPlan,
	SubscriptionStatus,
	SubscriptionSummary,
	TransactionDetail,
	TransactionList,
	TransactionListQuery,
	TransactionSummary,
	UsageEventList,
	UsageEventListQuery,
	UsageEventRow,
	UsageEventStatus,
	UsageEventSummary,
	WebhookDeliveryDetail,
	WebhookEndpointDetail,
	WebhookEndpointDisabledReason,
	WebhookEndpointFull,
	WebhookEndpointList,
	WebhookEndpointListQuery,
	WebhookEndpointSummary,
	GithubRepositoryList,
} from "./contract";
import { StudioDomainError, toGithubRepositoriesDomainError } from "./errors";
import {
	type ConnectedCapabilities,
	payoutBalanceApps,
	registeredChannels,
	phonePayoutTerms,
	registeredRefund,
	simulatedPorts,
} from "./provider-capabilities";
import {
	clockSubscriptions,
	readTestClockAdvances,
} from "./read-clock-schedule";

export type CountableModel =
	| "customers"
	| "products"
	| "prices"
	| "discounts"
	| "subscriptions"
	| "invoices"
	| "payment_intents"
	| "webhook_deliveries"
	| "transactions"
	| "credit_notes"
	| "payouts"
	| "payment_methods"
	| "benefit_grants"
	| "events"
	| "payment_receipts"
	| "provider_callbacks"
	| "benefits"
	| "webhook_endpoints"
	| "meters"
	| "checkout_sessions"
	| "payment_links"
	| "usage_events";

export type DomainWhereSubquery = {
	model: CountableModel | "customer_balances";
	field: string;
	where: DomainWhere[];
};

export type DomainWhere = {
	field: string;
	value:
		| string
		| number
		| boolean
		| Date
		| string[]
		| null
		| DomainWhereSubquery;
	operator?: "eq" | "ne" | "gte" | "gt" | "lt" | "contains" | "in" | undefined;
	connector?: "AND" | "OR" | undefined;
};

export type SdkCustomer = {
	id: string;
	email: string | null;
	phone_number: string | null;
	first_name: string | null;
	last_name: string | null;
	external_id: string | null;
	metadata?: unknown;
	test_clock_id?: string | null;
	time_zone?: string | null;
	balance?: number;
	balances?: Partial<Record<string, number>>;
	created_at: number;
};

export type SdkSubscriptionItem = {
	id: string;
	price: SdkPrice;
	quantity: number;
	created_at: number;
};

export type SdkSubscription = {
	id: string;
	currency?: string;
	customer_id: string;
	status: string;
	items: SdkSubscriptionItem[];
	collection_method: string;
	cancel_at_period_end: boolean;
	canceled_at: number | null;
	current_period_start: number;
	current_period_end: number;
	trial_start: number | null;
	trial_end: number | null;
	ended_at: number | null;
	paused_at: number | null;
	resumes_at: number | null;
	billing_time_zone: string;
	billing_cycle_anchor: number | null;
	days_until_due: number | null;
	billing_thresholds?: { amount_gte: number } | null;
	created_at: number;
};

export type SdkCheckoutSessionLineItem = {
	id: number;
	price_id: string;
	quantity: number;
	created_at: number;
};

export type SdkCheckoutSession = {
	id: string;
	currency?: string;
	mode: string;
	trial_period_days?: number | null;
	customer_id: string;
	customer_email: string;
	status: string;
	url: string | null;
	success_url: string | null;
	cancel_url: string | null;
	payment_intent_id: string | null;
	subscription_id: string | null;
	line_items: SdkCheckoutSessionLineItem[];
	discount_id?: string | null;
	payment_link_id?: string | null;
	expires_at: number;
	completed_at: number | null;
	metadata?: unknown;
	created_at: number;
};

export type CheckoutPrice = {
	productId: string;
	productName: string;
	unitAmount: number;
	currency: string;
	type?: string;
	trialPeriodDays?: number | null;
	transform?: SdkPrice["transform_quantity"];
	currencyOptions?: Map<string, number>;
	meteredTierCurrencies?: Set<string>;
};

export type SdkUsageEvent = {
	id: string;
	external_customer_id: string;
	customer_id: string | null;
	event_name: string;
	properties: unknown;
	idempotency_key: string;
	timestamp: number;
	created_at: number;
	canceled_at?: number | null;
};

export type UsageEventFilter = {
	customer_id?: string;
	event_name?: string;
	timestamp_gte?: Date;
	timestamp_lte?: Date;
};

export type UsageCustomer = { name: string | null; externalId: string | null };

type SdkSubscriptionSchedule = {
	id: string;
	next_phase_at: number | null;
	phases: {
		start_date: number;
		applied_at: number | null;
		items: { price_id: string; quantity: number }[];
	}[];
};

type SdkSeat = {
	id: string;
	external_seat_id: string;
	assigned_at: number;
};

export type SdkPaymentIntentFull = {
	test_clock_id?: string | null;
	id: string;
	status: string;
	provider?: string;
	amount: number;
	currency: string;
	customer_id: string;
	phone_number?: string;
	subscription_id: string | null;
	invoice_id: string | null;
	provider_transaction_id?: string | null;
	provider_metadata?: unknown;
	latest_attempt?: {
		id?: string;
		network?: string;
		payer?: { type: string; display: string } | null;
		last_error?: unknown;
	} | null;
	idempotency_key: string | null;
	description: string | null;
	last_error?: unknown;
	metadata: unknown;
	completed_at: number | null;
	canceled_at: number | null;
	created_at: number;
	updated_at: number | null;
};

export type SdkTransactionFull = {
	id: string;
	customer_id: string;
	payment_intent_id: string;
	amount: number;
	currency?: string;
	type: string;
	status: string;
	payment_provider: string;
	provider_reference: string;
	provider_metadata: unknown;
	description: string | null;
	metadata: unknown;
	created_at: number;
	updated_at: number | null;
};

export type SdkRefund = {
	idempotency_key?: string | null;
	id: string;
	payment_intent_id: string;
	provider: string;
	amount: number;
	currency: string;
	reason: string;
	status: string;
	send_status?: ProviderRequestStatus;
	reference?: string | null;
	last_error: unknown;
	provider_metadata: unknown;
	metadata?: unknown;
	transfer_status?: RefundTransferStatus | null;
	destination?: string | null;
	created_at: number;
};

export type SdkEventFull = {
	id: string;
	type: string;
	data: unknown;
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
	redacted_at?: number | null;
	created_at: number;
};

export type SdkWebhookEndpoint = {
	id: string;
	url: string;
	description: string | null;
	enabled_events: string[];
	is_active: boolean;
	event_shape: string;
	api_version: string;
	metadata: unknown;
	previous_secret_expires_at?: number | null;
	disabled_reason?: WebhookEndpointDisabledReason | null;
	disabled_at?: number | null;
	failing_since?: number | null;
	throttled_until?: number | null;
	created_at: number;
	updated_at: number | null;
};

export type SdkWebhookDeliveryFull = {
	id: string;
	endpoint_id: string;
	event_id: string;
	url: string;
	payload: WebhookDeliveryDetail["delivery"]["payload"];
	headers: Record<string, string> | null;
	status_code: number | null;
	response_body: string | null;
	payload_redacted_at?: number | null;
	response_time_ms: number | null;
	error: string | null;
	status: string;
	attempts: number;
	next_retry_at: number | null;
	delivered_at: number | null;
	trigger: string;
	created_at: number;
	updated_at: number | null;
};

export type SdkPrice = {
	id: string;
	transform_quantity?: { divide_by: number | null; round: string | null };
	currency_options?: Partial<Record<string, { unit_amount?: number | null }>>;
	product_id: string;
	unit_amount: number | null;
	currency: string;
	type: string;
	pricing_model: string;
	billing_interval: string | null;
	billing_interval_count: number | null;
	active: boolean;
	archived_at: number | null;
	created_at: number;
};

export type SdkProduct = {
	id: string;
	name: string;
	description: string | null;
	type: string | null;
	images: string[];
	active: boolean;
	metadata: unknown;
	marketing_features: Array<{ name: string }> | null;
	package_dimensions: {
		height: number;
		length: number;
		weight: number;
		width: number;
	} | null;
	shippable: boolean;
	url: string | null;
	default_price: SdkPrice | null;
	created_at: number;
	updated_at: number | null;
};

export type SdkPriceFull = SdkPrice & {
	meter_id: string | null;
	trial_period_days: number | null;
	tax_behavior: TaxBehavior;
	usage_aggregation: string | null;
	transform_quantity: { divide_by: number | null; round: string | null };
	metadata: unknown;
	updated_at: number | null;
};

type SdkPriceTier = {
	up_to: number | null;
	unit_amount: number;
	flat_amount: number;
};

export type SdkMeter = {
	id: string;
	name: string;
	slug: string;
	event_name: string;
	filter: unknown;
	aggregation: string;
	aggregation_property: string | null;
	active: boolean;
	created_at: number;
	updated_at: number | null;
};

export type SdkDiscount = {
	id: string;
	code: string;
	name: string | null;
	description: string | null;
	type: string;
	value?: number;
	percent_off?: number | null;
	amount_off?: number | null;
	currency?: string | null;
	currency_options?: Partial<
		Record<
			string,
			{
				amount_off: number | null;
				minimum_amount: number;
				maximum_discount_amount: number;
			}
		>
	>;
	minimum_amount: number;
	maximum_discount_amount: number;
	max_uses: number | null;
	max_uses_per_customer: number;
	times_redeemed: number;
	duration: string;
	duration_in_months: number | null;
	starts_at: number | null;
	expires_at: number | null;
	applies_to_all_products: boolean;
	applies_to_all_prices: boolean;
	applies_to_all_customers: boolean;
	first_time_customer_only: boolean;
	active: boolean;
	metadata: unknown;
	created_at: number;
	updated_at: number | null;
};

const discountRedemptionRows = z.array(
	z.object({
		id: z.string(),
		customer_id: z.string(),
		invoice_id: z.string().nullable(),
		subscription_id: z.string().nullable(),
		discount_amount: z
			.union([z.number(), z.string().regex(/^\d+$/)])
			.transform(Number)
			.pipe(z.number().int()),
		currency: publishedCurrencySchema,
		created_at: z.date(),
	}),
);

type SdkPaymentIntent = {
	id: string;
	status: string;
	provider?: string;
	latest_attempt?: { network?: string } | null;
	amount: number;
	currency: string;
	created_at: number;
};

export type SdkInvoice = {
	attempt_count?: number;
	id: string;
	number: string | null;
	status: string;
	customer_id: string;
	subscription_id: string | null;
	collection_method: string;
	currency: string;
	subtotal: number;
	tax: number;
	discount: number;
	total: number;
	amount_paid: number;
	balance_applied: number;
	amount_credited?: number;
	tax_credited?: number;
	amount_due: number;
	description: string | null;
	period: { start: number | null; end: number | null };
	due_date: number | null;
	finalized_at: number | null;
	paid_at: number | null;
	voided_at: number | null;
	marked_uncollectible_at: number | null;
	billing_reason?: string | null;
	created_at: number;
	external_references?: Record<
		string,
		{
			id: string | null;
			url: string | null;
			status: string;
			updated_at: number;
		}
	>;
};

export type SdkInvoiceLine = {
	id: string;
	invoice_id: string;
	price_id: string | null;
	description: string;
	quantity: number;
	unit_amount: number;
	amount: number;
	discount_amount: number;
	tax_amount: number;
	invoice_period_start: number | null;
	invoice_period_end: number | null;
	created_at: number;
};

type SdkList<T> = { data: T[]; has_more: boolean };

export type InvoiceFilter = {
	customer_id?: string;
	subscription_id?: string;
	status?: string | readonly string[];
};

export type CustomerStatusFilter = {
	customer_id?: string;
	status?: string | readonly string[];
};

export type PaymentIntentFilter = CustomerStatusFilter & {
	reconciliation?: boolean;
};

export type TransactionFilter = CustomerStatusFilter & {
	type?: string | readonly string[];
};

export type DeliveryFilter = {
	endpoint_id?: string;
	event_id?: string;
	status?: string | readonly string[];
};

export type CustomerFilter = {
	email?: string;
	phone_number?: string;
	balance_gt?: number;
};

export type PriceFilter = {
	product_id?: string;
	active?: boolean;
	type?: string | readonly string[];
	pricing_model?: string | readonly string[];
};

export type CustomerRow = {
	id: string;
	email: string | null;
	phone_number: string | null;
	first_name: string | null;
	last_name: string | null;
	external_id: string | null;
	created_at: Date;
	metadata?: unknown;
	test_clock_id?: string | null;
	account_reference?: string | null;
};

type InvoiceListExtrasRow = {
	id: string;
	number: string | null;
	status: string;
	subscription_id: string | null;
	billing_reason: string | null;
	next_payment_attempt: Date | null;
	payment_intent_id: string | null;
	test_clock_id: string | null;
	created_at: Date;
};

export type LedgerEntryRow = {
	id: string;
	entry_group_id: string;
	account: string;
	direction: string;
	amount: number;
	currency: string;
	source_type: string;
	source_id: string;
	provider?: string | null;
	transaction_id: string | null;
	description: string | null;
	created_at: Date;
};

export type PayoutRow = {
	id: string;
	customer_id: string;
	provider: string;
	amount: number;
	from_balance: boolean;
	currency: string;
	status: PayoutStatus;
	send_status?: ProviderRequestStatus;
	recipient_identifier: string;
	receiver_party_public_name: string | null;
	originator_conversation_id: string;
	conversation_id: string | null;
	provider_reference: string | null;
	fee: number | null;
	provider_metadata: unknown;
	last_error: unknown;
	description: string | null;
	metadata: unknown;
	succeeded_at: Date | null;
	failed_at: Date | null;
	canceled_at: Date | null;
	test_clock_id: string | null;
	created_at: Date;
	updated_at: Date;
};

export type PaymentReceiptRow = {
	id: string;
	provider: string;
	status?: string;
	network?: string;
	asset_id?: string | null;
	asset_amount?: string | null;
	review_reason?: string | null;
	payer_type?: string | null;
	payer_identifier?: string | null;
	payer_hash?: string | null;
	account: string;
	provider_transaction_id: string;
	payment_reference: string;
	amount: number;
	currency: string;
	provider_transaction_time: string;
	occurred_at: Date;
	settled_at?: Date | null;
	receiver_reference: string | null;
	account_balance_snapshot: string | null;
	external_reference: string | null;
	payer_phone_number: string;
	normalized_payer_phone_number: string | null;
	payer_is_masked: boolean;
	payer_first_name: string | null;
	payer_middle_name: string | null;
	payer_last_name: string | null;
	matched_invoice_id: string | null;
	payment_intent_id: string | null;
	transaction_record_id: string | null;
	raw: unknown;
	settled_amount?: number | null;
	settled_currency?: string | null;
	created_at: Date;
	updated_at: Date;
};

export type PaymentReceiptAllocationRow = {
	id: string;
	receipt_id: string;
	payment_intent_id: string;
	attempt_id: string | null;
	amount: number;
	currency: string;
};

export type RefundRow = {
	provider: string;
	id: string;
	payment_intent_id: string;
	transaction_id: string | null;
	customer_id: string;
	amount: number;
	from_balance: boolean;
	currency: string;
	reason: string;
	status: string;
	send_status?: ProviderRequestStatus;
	reference?: string | null;
	provider_reference: string | null;
	provider_metadata: unknown;
	idempotency_key: string | null;
	last_error: unknown;
	description: string | null;
	metadata: unknown;
	succeeded_at: Date | null;
	failed_at: Date | null;
	canceled_at: Date | null;
	test_clock_id: string | null;
	created_at: Date;
	updated_at: Date;
	network?: string | null;
	provider_receipt?: string | null;
	destination?: string | null;
	destination_override?: boolean;
	source_override?: boolean;
	sent_from?: string | null;
	review_required_at?: Date | null;
	review_reason?: string | null;
	transfer_status?: RefundTransferStatus | null;
	transfer_not_found_since?: Date | null;
	screening_result?: string | null;
	screened_at?: Date | null;
	payer_type?: string | null;
	payer_identifier?: string | null;
};

export type OperatorApprovalRow = {
	id: string;
	action: string;
	object_type: string;
	object_id: string;
	status: string;
};

export type ProviderCallbackRow = {
	id: string;
	provider: string;
	route: string;
	kind: ProviderCallbackKind;
	currency: string;
	source_ip: string | null;
	headers: unknown;
	token_present: boolean;
	body: unknown;
	body_bytes: number;
	body_sha256: string | null;
	body_truncated: boolean;
	http_status: number | null;
	response_body: unknown;
	outcome: ProviderCallbackOutcome;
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

export type CustomerBalanceTransactionRow = {
	id: string;
	customer_id: string;
	amount: number;
	ending_balance: number;
	type: CustomerBalanceTransactionType;
	currency: string;
	description: string | null;
	invoice_id: string | null;
	subscription_id: string | null;
	payment_receipt_id: string | null;
	payment_intent_id: string | null;
	refund_id: string | null;
	metadata?: unknown;
	created_at: Date;
};

export type CreditNoteRow = {
	id: string;
	number: string;
	invoice_id: string;
	customer_id: string;
	status: CreditNoteStatus;
	outcome: CreditNoteOutcome;
	reason: CreditNoteReason;
	amount: number;
	tax: number;
	currency: string;
	lines: unknown;
	refund_id: string | null;
	memo: string | null;
	metadata: unknown;
	voided_at: Date | null;
	created_at: Date;
	updated_at: Date;
};

type CreditNoteRefundRow = {
	id: string;
	payment_intent_id: string;
	status: string;
	amount: number;
	currency: string;
	transaction_id?: string | null;
};

type InvoiceNumberRow = { id: string; number: string | null };

type InvoiceRawRow = {
	metadata: unknown;
	test_clock_id: string | null;
	updated_at: Date | null;
};

export type InvoiceDunningRow = {
	currency: string;
	dunning_reminded_attempt: number | null;
	id: string;
	number: string;
	auto_advance: boolean;
	attempt_count: number;
	next_payment_attempt: Date | null;
	last_failure_code: string | null;
};

type ReceiptIntentRow = { id: string; metadata: unknown };

export type PaymentMethodRow = {
	id: string;
	customer_id: string | null;
	payment_provider: string;
	payer_type: string;
	payer_identifier: string;
	payer_hash: string | null;
	is_default: boolean;
	last_used_at: Date | null;
	metadata: unknown;
	deleted: boolean;
	deleted_at: Date | null;
	created_at: Date;
	updated_at: Date | null;
};

type InvoiceChargeRow = {
	id: string;
	number: string;
	status: string;
	amount_due: number;
	currency: string;
	due_date: Date | null;
};

type SubscriptionChargeRow = {
	id: string;
	status: string;
	current_period_end: Date;
};

export type BenefitRow = {
	id: string;
	type: string;
	name: string;
	slug: string;
	description: string | null;
	properties: unknown;
	active: boolean;
	metadata: unknown;
	deleted: boolean;
	deleted_at: Date | null;
	created_at: Date;
	updated_at: Date | null;
};

type ProductBenefitRow = {
	id: number;
	product_id: string;
	benefit_id: string;
	created_at: Date;
};

export type BenefitGrantRow = {
	id: string;
	benefit_id: string;
	customer_id: string;
	subscription_id: string | null;
	payment_intent_id: string | null;
	status: string;
	granted_at: Date | null;
	revoked_at: Date | null;
	properties: unknown;
	error: string | null;
	created_at: Date;
	updated_at: Date | null;
};

export type BenefitFulfillmentRow = {
	id: string;
	benefit_grant_id: string;
	provider: string;
	status: string;
	external_ref: string | null;
	attempts: number;
	last_error: string | null;
	delivered_at: Date | null;
	created_at: Date;
	updated_at: Date | null;
};

export type BenefitFileRow = {
	id: string;
	benefit_id: string;
	filename: string;
	size: number | string;
	content_type: string | null;
	created_at: Date;
};

export type LicenseKeyRow = {
	id: string;
	display_key: string;
	status: string;
	expires_at: Date | null;
	created_at: Date;
};

type ProductRow = {
	id: string;
	name: string;
	description: string | null;
	type: string | null;
	images: string[];
	active: boolean;
	metadata: unknown;
	marketing_features: Array<{ name: string }> | null;
	package_dimensions: SdkProduct["package_dimensions"];
	shippable: boolean;
	url: string | null;
	default_price_id: string | null;
	tax: number;
	created_at: Date;
	updated_at: Date;
};

export type PriceRow = {
	id: string;
	transform_quantity_divide_by: number | null;
	transform_quantity_round: string | null;
	product_id: string;
	unit_amount: number;
	currency: string;
	type: string;
	model: string;
	billing_interval: string | null;
	billing_interval_count: number | null;
	active: boolean;
	archived_at: Date | null;
	created_at: Date;
	meter_id: string | null;
	trial_period_days: number | null;
};

export type PaymentLinkRow = {
	id: string;
	currency?: string;
	mode: CheckoutSessionMode;
	active: boolean;
	allow_promotion_codes: boolean;
	line_items: Array<{ price_id: string; quantity: number }>;
	url: string;
	created_at: Date;
};

type SubscriptionSnapshotRow = {
	id: string;
	customer_id: string;
	status: string;
	current_period_end?: Date | null;
	trial_end?: Date | null;
	created_at: Date;
	test_clock_id?: string | null;
	updated_at?: Date | null;
	metadata?: unknown;
	discount_id?: string | null;
	additional_discount_ids?: unknown;
	payment_method_id?: string | null;
};
type MeterRollupRow = {
	event_count: unknown;
	value_sum: unknown;
	max_value: unknown;
	last_value: unknown;
	last_timestamp: Date | null;
};
type SubscriptionItemRow = {
	id: string;
	subscription_id: string;
	price_id: string;
	quantity: number;
	created_at: Date;
};

export type PaymentAttemptRow = {
	id: string;
	payment_intent_id: string;
	provider: string;
	network: string;
	account: string;
	flow: string;
	status: string;
	reference: string | null;
	provider_reference: string | null;
	payer_type: string | null;
	payer_identifier: string | null;
	claimed_payer: string | null;
	payer_hash?: string | null;
	amount: number;
	currency: string;
	asset_id: string;
	asset_symbol: string;
	asset_decimals: number;
	asset_amount: string;
	asset_offset?: string;
	asset_amount_received: string;
	hint_reference?: string | null;
	next_action: unknown;
	last_error: unknown;
	raw: unknown;
	receipt_id: string | null;
	expires_at: Date | null;
	created_at: Date;
	updated_at: Date;
};

export type CustomerBalanceRow = {
	customer_id: string;
	currency: string;
	balance: number;
};

export type DiscountCurrencyOptionRow = {
	discount_id: string;
	currency: string;
	amount_off: number | null;
	minimum_amount: number;
	maximum_discount_amount: number;
};

export type TransactionTotalRow = {
	id: string;
	customer_id: string;
	amount: number;
	currency: string;
	type: string;
	status: string;
};

export type InvoiceTotalRow = {
	id: string;
	customer_id: string;
	amount_due: number;
	currency: string;
	status: string;
};

export type DomainPaymentRegistry = PaymentErrorRegistry & {
	readonly definitions?: Readonly<Record<string, PaymentProvider>>;
	readonly configured?: ConnectedCapabilities;
	readonly activation?: {
		readonly mode: "live" | "test" | "none";
		readonly storedMode: "live" | "test" | null;
		readonly currencies: readonly string[];
		readonly providers: readonly {
			readonly key: string;
			readonly name: string;
			readonly adapterId: string;
			readonly status: "active" | "inactive";
			readonly testClockOnly?: true;
			readonly callbacks?: readonly ProviderCallbackRoute[];
			readonly packages: readonly {
				readonly name: string;
				readonly range: string;
				readonly loaded: boolean;
			}[];
			readonly networks: readonly Readonly<NetworkReport>[];
		}[];
		readonly x402?: {
			readonly state: "unset" | "invalid" | "configured";
			readonly origin: string | null;
			readonly reasons: readonly unknown[];
		};
	} | null;
	networkMeta?: (
		provider: string,
		network: string,
	) => { name: string; explorerTxTemplate: string | null } | null;
	accountBalanceApps?: () => {
		provider: string;
		collect: string | null;
		payout: string | null;
	} | null;
	customerPayout?: (scope: { testClock: boolean; provider?: string }) => {
		provider: string;
		currency: string;
		min: number;
		max: number | null;
		step: number;
	} | null;
	ids?: () => readonly string[];
	has?: (id: string, testClockId?: string | null) => boolean;
	adapter?: (
		id: string,
		testClockId?: string | null,
	) => {
		describe(): {
			readonly refunds: "provider" | "recorded" | "none";
			readonly partialRefunds?: boolean;
			readonly networks: readonly {
				readonly id: string;
				readonly externalReversals?: boolean;
				readonly assets: readonly {
					readonly id: string;
					readonly symbol: string;
					readonly decimals: number;
					readonly unit?: string;
					readonly step: bigint;
				}[];
			}[];
		};
	};
	router?: () => {
		byNetwork(network: string): {
			adapter: {
				id?: string;
				collect?: {
					normalizePayer(network: string, value: string): string | null;
				};
			};
		} | null;
	};
};

type RefundChannels = ReadonlyMap<
	string,
	{
		provider: string;
		intentId: string;
		channel: string;
		refundable: boolean;
	}
>;

export type DomainContext = {
	emailDeliveries?: (invoiceId: string) => Promise<InvoiceEmailDelivery[]>;
	readRefundChannels?: (
		receiptIds: readonly string[],
	) => Promise<RefundChannels>;
	paymentRegistry: DomainPaymentRegistry;
	adapter: {
		count(data: {
			model: CountableModel;
			where?: DomainWhere[];
		}): Promise<number>;
		findMany(data: {
			model: "customers";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<CustomerRow>>>;
		findMany(data: {
			model: "customer_balances";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<CustomerBalanceRow>>>;
		findMany(data: {
			model: "discount_redemptions";
			where: DomainWhere[];
			limit: number;
			sortBy: { field: string; direction: "asc" | "desc" };
		}): Promise<unknown[]>;
		findMany(data: {
			model: "discount_currency_options";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<DiscountCurrencyOptionRow>>>;
		findMany(data: {
			model: "transactions";
			where: DomainWhere[];
			select: [
				"id",
				"payment_intent_id",
				"provider_reference",
				"status",
				"created_at",
			];
			limit: number;
			sortBy: { field: string; direction: "asc" | "desc" };
		}): Promise<
			Array<{
				id: string;
				payment_intent_id: string;
				provider_reference: string;
				status: string;
				created_at: Date;
			}>
		>;
		findMany(data: {
			model: "transactions";
			where?: DomainWhere[];
			select?: string[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<TransactionTotalRow>>>;
		findMany(data: {
			model: "ledger_entries";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<LedgerEntryRow>>>;
		findMany(data: {
			model: "payouts";
			select?: string[];
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<PayoutRow>>>;
		findMany(data: {
			model: "payment_receipts";
			where?: DomainWhere[];
			limit?: number;
			select?: string[];
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<PaymentReceiptRow>>>;
		findMany(data: {
			model: "payment_receipt_allocations";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<PaymentReceiptAllocationRow>>>;
		findMany(data: {
			model: "provider_callbacks";
			where?: DomainWhere[];
			select?: string[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<ProviderCallbackRow>>>;
		findMany(data: {
			model: "payment_methods";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<PaymentMethodRow>>>;
		findMany(data: {
			model: "payment_attempts";
			where?: DomainWhere[];
			select?: string[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<PaymentAttemptRow>>>;
		findMany(data: {
			model: "products";
			where?: DomainWhere[];
			limit?: number;
			offset?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<ProductRow>>>;
		findMany(data: {
			model: "prices";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<PriceRow>>>;
		findMany(data: {
			model: "price_currency_options";
			where: DomainWhere[];
			limit: number;
		}): Promise<
			Array<{ price_id: string; currency: string; unit_amount: number | null }>
		>;
		findMany(data: {
			model: "price_tiers";
			where: DomainWhere[];
			limit: number;
		}): Promise<Array<{ id: number; price_id: string }>>;
		findMany(data: {
			model: "price_tier_currency_options";
			where: [{ field: "price_tier_id"; value: number[]; operator: "in" }];
			limit: number;
		}): Promise<Array<{ price_tier_id: number; currency: string }>>;
		findMany(data: {
			model: "benefits";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<BenefitRow>>>;
		findMany(data: {
			model: "product_benefits";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<ProductBenefitRow>>>;
		findMany(data: {
			model: "benefit_grants";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<BenefitGrantRow>>>;
		findMany(data: {
			model: "benefit_fulfillments";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<BenefitFulfillmentRow>>>;
		findMany(data: {
			model: "benefit_files";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<BenefitFileRow>>>;
		findMany(data: {
			model: "license_keys";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<LicenseKeyRow>>>;
		findMany(data: {
			model: "checkout_session_line_items";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<
			Array<
				Partial<{
					id: number;
					session_id: string;
					price_id: string;
					quantity: number;
				}>
			>
		>;
		countBy(data: {
			model:
				| "invoice_line_items"
				| "prices"
				| "webhook_deliveries"
				| "benefit_grants"
				| "usage_events"
				| OverviewMoneyModel;
			groupBy: string;
			where?: DomainWhere[];
		}): Promise<Array<{ key: string | number; count: number }>>;
		sumBy(data: {
			model: "transactions" | OverviewMoneyModel;
			groupBy: string;
			field: string;
			where?: DomainWhere[];
		}): Promise<Array<{ key: string | number; sum: number | string | null }>>;
		findMany(data: {
			model: "subscriptions";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<SubscriptionSnapshotRow>>>;
		findMany(data: {
			model: "meter_usage_rollups";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<MeterRollupRow>>>;
		findMany(data: {
			model: "subscription_items";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<SubscriptionItemRow>>>;
		findMany(data: {
			model: "test_clocks";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<{ id: string; name: string }>>>;
		findMany(data: {
			model: "payment_intents";
			where?: DomainWhere[];
			select?: string[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<
			Array<
				Partial<{
					id: string;
					invoice_id: string | null;
					status: string;
					created_at: Date;
					metadata: unknown;
				}>
			>
		>;
		findMany(data: {
			model: "invoices";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<InvoiceListExtrasRow & InvoiceTotalRow>>>;
		findMany(data: {
			model: "refunds";
			offset?: number;
			select?: string[];
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<RefundRow>>>;
		findMany(data: {
			model: "operator_approvals";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<OperatorApprovalRow>>>;
		findMany(data: {
			model: "checkout_sessions";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<
			Array<
				Partial<{
					id: string;
					status: string;
					payment_link_id: string;
					customer_id: string;
					payment_intent_id: string | null;
					test_clock_id: string | null;
					created_at: Date;
				}>
			>
		>;
		findMany(data: {
			model:
				| "invoices"
				| "payment_intents"
				| "checkout_sessions"
				| "refunds"
				| "customer_balance_transactions"
				| "credit_notes";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<{ id: string }>>>;
		findMany(data: {
			model: "payment_links";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<PaymentLinkRow[]>;
		findMany(data: {
			model: "events";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<EventRow>>>;
		findMany(data: {
			model: "usage_alerts";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<UsageAlertRow>>>;
		findMany(data: {
			model: "meters";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<{ id: string; name: string }>>>;
		findMany(data: {
			model: "usage_events";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<
			Array<
				Partial<{
					id: string;
					name: string;
					properties: unknown;
					created_at: Date;
					canceled_at: Date | null;
				}>
			>
		>;
	};
	internalAdapter: {
		findPayoutByIdempotencyKey?(key: string): Promise<{
			customer_id: string;
			currency: string;
			amount: number;
		} | null>;
		findCustomerById(customerId: string): Promise<SdkCustomer | null>;
		listProviderNetworkHealth?(): Promise<
			Array<{
				provider: string;
				network: string;
				status: string;
				code: string | null;
				checked_at: Date;
			}>
		>;
		listCustomers(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: CustomerFilter,
			order?: ListOrder,
		): Promise<SdkList<SdkCustomer>>;
		listSubscriptions(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: CustomerStatusFilter,
			order?: ListOrder,
		): Promise<SdkList<SdkSubscription>>;
		findSubscriptionById(
			subscriptionId: string,
		): Promise<SdkSubscription | null>;
		findPaymentIntentsBySubscription(
			subscriptionId: string,
		): Promise<SdkPaymentIntentFull[]>;
		countAssignedSubscriptionSeats(subscriptionItemId: string): Promise<number>;
		listSubscriptionSeats(
			subscriptionItemId: string,
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { status?: "ASSIGNED" | "REVOKED" },
		): Promise<SdkList<SdkSeat>>;
		findPendingSubscriptionSchedule(
			subscriptionId: string,
		): Promise<SdkSubscriptionSchedule | null>;
		listPaymentIntents(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: PaymentIntentFilter,
			order?: ListOrder,
		): Promise<SdkList<SdkPaymentIntentFull>>;
		listInvoices(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: InvoiceFilter,
			order?: ListOrder,
		): Promise<SdkList<SdkInvoice>>;
		findPaymentIntentPayer?(
			intentId: string,
		): Promise<{ provider: string | null } | null>;
		findPaymentIntentById(
			intentId: string,
		): Promise<SdkPaymentIntentFull | null>;
		findTransactionById(
			transactionId: string,
		): Promise<SdkTransactionFull | null>;
		findPaymentAttemptByProviderReference(
			provider: string,
			providerReference: string,
		): Promise<{ payment_intent_id: string } | null>;
		listTransactions(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: TransactionFilter,
			order?: ListOrder,
		): Promise<SdkList<SdkTransactionFull>>;
		findTransactionsByPaymentIntent(
			paymentIntentId: string,
		): Promise<SdkTransactionFull[]>;
		findRefundsByPaymentIntent(paymentIntentId: string): Promise<SdkRefund[]>;
		findEventById(eventId: string): Promise<SdkEventFull | null>;
		listEvents(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: {
				type?: string;
				object_type?: string;
				object_id?: string;
			},
			order?: ListOrder,
		): Promise<SdkList<SdkEventFull>>;
		findWebhookEndpointById(
			endpointId: string,
		): Promise<SdkWebhookEndpoint | null>;
		listWebhookEndpoints(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { is_active?: boolean },
			order?: ListOrder,
		): Promise<SdkList<SdkWebhookEndpoint>>;
		findWebhookDeliveryById(
			deliveryId: string,
		): Promise<SdkWebhookDeliveryFull | null>;
		listWebhookDeliveries(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: DeliveryFilter,
			order?: ListOrder,
		): Promise<SdkList<SdkWebhookDeliveryFull>>;
		findWebhookDeliveriesByEvent(
			eventId: string,
		): Promise<SdkWebhookDeliveryFull[]>;
		listProducts(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { active?: boolean },
			order?: ListOrder,
		): Promise<SdkList<SdkProduct>>;
		findProductById(productId: string): Promise<SdkProduct | null>;
		findPricesByProduct(productId: string): Promise<SdkPrice[]>;
		findPricesByIds(priceIds: string[]): Promise<SdkPrice[]>;
		listPrices(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: PriceFilter,
			order?: ListOrder,
		): Promise<SdkList<SdkPrice>>;
		findPriceById(
			priceId: string,
			options?: { includeArchived?: boolean },
		): Promise<SdkPriceFull | null>;
		findPriceTiersByPrice(priceId: string): Promise<{ data: SdkPriceTier[] }>;
		findProductsByIds(productIds: string[]): Promise<SdkProduct[]>;
		listMeters(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { active?: boolean; event_name?: string },
			order?: ListOrder,
		): Promise<SdkList<SdkMeter>>;
		findMeterById(meterId: string): Promise<SdkMeter | null>;
		findCustomersByIds(customerIds: string[]): Promise<SdkCustomer[]>;
		listDiscounts(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: { code?: string; active?: boolean },
			order?: ListOrder,
		): Promise<SdkList<SdkDiscount>>;
		findDiscountById(discountId: string): Promise<SdkDiscount | null>;
		findDiscountProductIds(discountId: string): Promise<string[]>;
		findDiscountPriceIds(discountId: string): Promise<string[]>;
		findDiscountCustomerIds(discountId: string): Promise<string[]>;
		findInvoiceById(invoiceId: string): Promise<SdkInvoice | null>;
		findInvoiceByNumber(number: string): Promise<SdkInvoice | null>;
		findInvoiceItemsByInvoice(invoiceId: string): Promise<SdkInvoiceLine[]>;
		findPaymentIntentsByInvoice(
			invoiceId: string,
		): Promise<SdkPaymentIntentFull[]>;
		findInvoiceDunningState(invoiceId: string): Promise<{
			dunning?: Parameters<typeof applyDunningOverride>[1];
			dunning_started_at: Date | null;
			billing_time_zone: string | null;
		} | null>;
		listCheckoutSessions(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: CustomerStatusFilter,
			order?: ListOrder,
		): Promise<SdkList<SdkCheckoutSession>>;
		findCheckoutSessionById(
			sessionId: string,
		): Promise<SdkCheckoutSession | null>;
		findCheckoutSessionLineItemsBySession(
			sessionId: string,
			limit?: number,
			startingAfter?: number,
			endingBefore?: number,
		): Promise<SdkList<SdkCheckoutSessionLineItem>>;
		listUsageEvents(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: UsageEventFilter,
			order?: ListOrder,
		): Promise<SdkList<SdkUsageEvent>>;
	};
	// STRUCTURAL: plugin endpoint registries hold heterogeneous per-plugin handler maps resolved by namespace at runtime.
	pluginEndpoints?: { get(namespace: string): unknown };
	dunning?: ResolvedDunningConfig;
	options?: {
		testClocks?: boolean;
		payouts?: SenlyOptions["payouts"];
		billingTimeZone?: string | undefined;
		providers?: SenlyOptions["providers"];
	};
};

const STATUS = {
	activeSubscription: "ACTIVE",
	openInvoice: "OPEN",
	failedWebhook: "FAILED",
	retryingWebhook: "RETRYING",
} as const;

export const isoFromUnix = (seconds: number): string =>
	new Date(seconds * 1000).toISOString();

const isoOrNull = (seconds: number | null): string | null =>
	seconds === null ? null : isoFromUnix(seconds);

export const toCustomerSummary = (customer: SdkCustomer): CustomerSummary => ({
	id: customer.id,
	email: customer.email,
	phoneNumber: customer.phone_number,
	firstName: customer.first_name,
	lastName: customer.last_name,
	externalId: customer.external_id,
	createdAt: isoFromUnix(customer.created_at),
});

const toSubscription = (
	subscription: SdkSubscription,
): CustomerSubscription => ({
	id: subscription.id,
	// SAFETY: subscriptions.status comes from the Senly API enum matching SubscriptionStatus.
	status: subscription.status as SubscriptionStatus,
	collectionMethod: subscription.collection_method,
	cancelAtPeriodEnd: subscription.cancel_at_period_end,
	canceledAt:
		subscription.canceled_at === null
			? null
			: isoFromUnix(subscription.canceled_at),
	currentPeriodStart: isoFromUnix(subscription.current_period_start),
	currentPeriodEnd: isoFromUnix(subscription.current_period_end),
	createdAt: isoFromUnix(subscription.created_at),
});

const toPaymentIntent = (intent: SdkPaymentIntent): CustomerPaymentIntent => ({
	id: intent.id,
	status: intent.status,
	provider: intent.provider ?? intent.latest_attempt?.network ?? "",
	amount: intent.amount,
	currency: intent.currency,
	createdAt: isoFromUnix(intent.created_at),
});

const toInvoice = (invoice: SdkInvoice): CustomerInvoice => ({
	id: invoice.id,
	number: invoice.number,
	// SAFETY: invoices.status comes from the Senly API enum matching InvoiceStatus.
	status: invoice.status as InvoiceStatus,
	total: invoice.total,
	amountDue: invoice.amount_due,
	currency: invoice.currency,
	dueDate: invoice.due_date === null ? null : isoFromUnix(invoice.due_date),
	createdAt: isoFromUnix(invoice.created_at),
});

const visibleText = z.string().regex(/\S/);

const receiptMetadataSchema = z.object({
	provider_receipt_number: visibleText,
});

const lastErrorSchema = z.object({ message: visibleText });

const lastErrorCodeSchema = z.object({ code: visibleText });

const storedText = visibleText.nullable().catch(null);

const storedAgentSchema = z
	.object({
		retry: agentRetrySchema,
		wait_seconds: z.number().int().nonnegative().optional(),
		needs_customer: z.boolean(),
		instruction: visibleText,
	})
	.transform((agent): PaymentErrorAgent => ({
		retry: agent.retry,
		waitSeconds: agent.wait_seconds ?? null,
		needsCustomer: agent.needs_customer,
		instruction: agent.instruction,
	}));

const storedPaymentErrorSchema = z.object({
	code: storedText,
	message: storedText,
	action: storedText,
	provider_code: storedText,
	url: z
		.url({ protocol: /^https$/ })
		.nullable()
		.catch(null),
	agent: storedAgentSchema.nullable().catch(null),
});

export const paymentErrorOf = (
	lastError: unknown,
	source: () => PaymentErrorSource,
): PaymentError | null => {
	const parsed = storedPaymentErrorSchema.safeParse(lastError);
	if (!parsed.success) return null;
	const { code, message, action, provider_code, url, agent } = parsed.data;
	if (code === null && message === null) return null;
	return {
		code,
		message,
		action,
		customerMessage:
			code === null ? null : customerPaymentMessage(code, source()),
		providerCode: provider_code,
		url,
		agent,
	};
};

export const receiptNumberOf = (providerMetadata: unknown): string | null => {
	const parsed = receiptMetadataSchema.safeParse(providerMetadata);
	return parsed.success ? parsed.data.provider_receipt_number : null;
};

export const failureMessageOf = (lastError: unknown): string | null => {
	const parsed = lastErrorSchema.safeParse(lastError);
	return parsed.success ? parsed.data.message : null;
};

const failureCodeOf = (lastError: unknown): string | null => {
	const parsed = lastErrorCodeSchema.safeParse(lastError);
	return parsed.success ? parsed.data.code : null;
};

const lastErrorProviderCodeSchema = z.object({ provider_code: visibleText });

export const providerCodeOf = (lastError: unknown): string | null => {
	const parsed = lastErrorProviderCodeSchema.safeParse(lastError);
	return parsed.success ? parsed.data.provider_code : null;
};

const checkoutRequestMetadataSchema = z.object({
	checkout_request_id: visibleText,
});

const checkoutRequestIdOf = (providerMetadata: unknown): string | null => {
	const parsed = checkoutRequestMetadataSchema.safeParse(providerMetadata);
	return parsed.success ? parsed.data.checkout_request_id : null;
};

const storedReconciliationSchema = z.object({
	reconciliation: z.object({
		receipt_number: z.string(),
		holder_payment_intent_id: z.string(),
		flagged_at: z.number(),
		credited_at: z.number().optional(),
		balance_transaction_id: z.string().optional(),
	}),
});

const reconciliationOf = (
	providerMetadata: unknown,
): PaymentIntentReconciliation | null => {
	const parsed = storedReconciliationSchema.safeParse(providerMetadata);
	if (!parsed.success) return null;
	const stored = parsed.data.reconciliation;
	return {
		receiptNumber: stored.receipt_number,
		holderPaymentIntentId: stored.holder_payment_intent_id,
		flaggedAt: isoFromUnix(stored.flagged_at),
		creditedAt:
			stored.credited_at === undefined ? null : isoFromUnix(stored.credited_at),
		balanceTransactionId: stored.balance_transaction_id ?? null,
	};
};

export const toPaymentIntentSummary = (
	intent: SdkPaymentIntentFull,
	customerName: string | null,
	callback: PaymentIntentCallback,
): PaymentIntentSummary => {
	const lastError =
		intent.last_error ?? intent.latest_attempt?.last_error ?? null;
	const phoneNumber =
		intent.phone_number !== undefined && intent.phone_number !== ""
			? intent.phone_number
			: intent.latest_attempt?.payer?.type === "phone"
				? intent.latest_attempt.payer.display
				: null;
	return {
		id: intent.id,
		// SAFETY: payment_intents.status comes from the Senly API enum matching PaymentIntentSummary["status"].
		status: intent.status as PaymentIntentSummary["status"],
		provider: intent.provider ?? intent.latest_attempt?.network ?? "",
		amount: intent.amount,
		currency: intent.currency,
		customerId: intent.customer_id,
		customerName,
		phoneNumber,
		receiptNumber: receiptNumberOf(intent.provider_metadata),
		failureCode: failureCodeOf(lastError),
		failureMessage: failureMessageOf(lastError),
		providerCode: providerCodeOf(lastError),
		checkoutRequestId: checkoutRequestIdOf(intent.provider_metadata),
		callback,
		invoiceId: intent.invoice_id,
		subscriptionId: intent.subscription_id,
		needsReconciliation: reconciliationOf(intent.provider_metadata) !== null,
		description: intent.description,
		createdAt: isoFromUnix(intent.created_at),
	};
};

export type TransactionFacts = Pick<
	TransactionSummary,
	| "currency"
	| "failureCode"
	| "failureMessage"
	| "providerCode"
	| "channel"
	| "phoneNumber"
	| "receiptId"
	| "receiptNumber"
	| "invoiceId"
	| "invoiceNumber"
	| "callbackId"
>;

export const toTransactionSummary = (
	transaction: SdkTransactionFull,
	customerName: string | null,
	facts: TransactionFacts,
): TransactionSummary => ({
	id: transaction.id,
	// SAFETY: transactions.type comes from the Senly API enum matching TransactionSummary["type"].
	type: transaction.type as TransactionSummary["type"],
	// SAFETY: transactions.status comes from the Senly API enum matching TransactionSummary["status"].
	status: transaction.status as TransactionSummary["status"],
	customerId: transaction.customer_id,
	customerName,
	paymentIntentId: transaction.payment_intent_id,
	amount: transaction.amount,
	provider: transaction.payment_provider,
	providerReference: transaction.provider_reference,
	...facts,
	description: transaction.description,
	createdAt: isoFromUnix(transaction.created_at),
});

export const toCustomerTransaction = (
	transaction: SdkTransactionFull,
	currency?: string,
): CustomerTransaction => ({
	id: transaction.id,
	// SAFETY: transactions.type comes from the Senly API enum matching CustomerTransaction["type"].
	type: transaction.type as CustomerTransaction["type"],
	// SAFETY: transactions.status comes from the Senly API enum matching CustomerTransaction["status"].
	status: transaction.status as CustomerTransaction["status"],
	amount: transaction.amount,
	currency: currency ?? transaction.currency ?? "",
	description: transaction.description,
	createdAt: isoFromUnix(transaction.created_at),
});

const refundReviewOf = (metadata: unknown) =>
	z.object({ review: refundReviewSchema }).safeParse(metadata).data?.review ??
	null;

const hasConfiguredRefund = (value: unknown) =>
	z.object({ configured_refund: z.string().min(1) }).safeParse(value).success;
const publicProviderMetadata = (value: unknown) => {
	const metadata = z.record(z.string(), z.unknown()).safeParse(value);
	if (!metadata.success) return value ?? null;
	const { configured_refund, configured_payout, ...rest } = metadata.data;
	return configured_refund === undefined && configured_payout === undefined
		? value
		: Object.keys(rest).length
			? rest
			: null;
};

const refundModeOf = (
	reason: string,
	metadata: RefundRow["provider_metadata"] | null | undefined,
	transferStatus: RefundTransferStatus | null | undefined,
): RefundMode => {
	if (reason === "EXTERNAL_REVERSAL") return "recorded";
	if (transferStatus !== null && transferStatus !== undefined) {
		return "recorded";
	}
	const parsed = z.object({ mode: z.string().optional() }).safeParse(metadata);
	if (parsed.success && parsed.data.mode === "recorded") {
		return "recorded";
	}
	return "provider";
};

const refundSendStatusOf = (
	sendStatus: ProviderRequestStatus | undefined,
	lastError: RefundRow["last_error"] | null | undefined,
	status: string,
): ProviderRequestStatus => {
	if (sendStatus !== undefined) return sendStatus;
	if (status.toLowerCase() === "outcome_unknown") return "outcome_unknown";
	const code = failureCodeOf(lastError);
	if (
		code === "reversal_outcome_unknown" ||
		code === "provider_outcome_unknown"
	) {
		return "outcome_unknown";
	}
	return "not_sent";
};

const refundMetadataReferenceSchema = z.object({
	reference: z.string().min(1),
});

export const refundMetadataReferenceOf = (metadata: unknown): string | null => {
	const parsed = refundMetadataReferenceSchema.safeParse(metadata);
	return parsed.success ? parsed.data.reference : null;
};

export const hasUnknownRefundReference = async (
	ctx: DomainContext,
	reference: string,
	paymentIntentId: string,
): Promise<boolean> => {
	const limit = 100;
	for (let offset = 0; ; offset += limit) {
		const rows = await ctx.adapter.findMany({
			model: "refunds",
			where: [
				{
					field: "payment_intent_id",
					value: paymentIntentId.slice(INTENT_ID_PREFIX.length),
				},
			],
			select: ["reference", "metadata", "send_status", "status", "last_error"],
			sortBy: { field: "id", direction: "asc" },
			offset,
			limit,
		});
		if (
			rows.some(
				(row) =>
					(row.reference === reference ||
						refundMetadataReferenceOf(row.metadata) === reference) &&
					refundSendStatusOf(
						row.send_status,
						row.last_error,
						row.status ?? "",
					) === "outcome_unknown",
			)
		)
			return true;
		if (rows.length < limit) return false;
	}
};

export const toRefundSummary = (
	refund: SdkRefund,
	registry: DomainPaymentRegistry,
	destinations: ReadonlyMap<string, string> = new Map(),
): RefundSummary => ({
	id: refund.id,
	paymentIntentId: refund.payment_intent_id,
	provider: refund.provider,
	mode: refundModeOf(
		refund.reason,
		refund.provider_metadata,
		refund.transfer_status,
	),
	status: refund.status,
	sendStatus: refundSendStatusOf(
		refund.send_status,
		refund.last_error,
		refund.status,
	),
	reference: refund.reference ?? refundMetadataReferenceOf(refund.metadata),
	amount: refund.amount,
	currency: refund.currency,
	reason: refund.reason,
	error: paymentErrorOf(refund.last_error, () =>
		paymentErrorSource(registry, { provider: refund.provider }),
	),
	review: refundReviewOf(refund.provider_metadata),
	transferStatus: refund.transfer_status ?? null,
	destination:
		destinations.get(physicalRefundId(refund.id)) ?? refund.destination ?? null,
	createdAt: isoFromUnix(refund.created_at),
});

const physicalRefundId = (id: string): string =>
	id.startsWith(REFUND_ID_PREFIX) ? id.slice(REFUND_ID_PREFIX.length) : id;

const REFUND_TRANSFER_NOT_FOUND_AFTER_MS = 24 * 60 * 60 * 1000;

const refundDestinationOf = (row: Partial<RefundRow>): string | null =>
	row.payer_type === "address" ? (row.payer_identifier ?? null) : null;

const refundDestinationsOf = async (
	ctx: DomainContext,
	refundIds: readonly string[],
): Promise<Map<string, string>> => {
	if (refundIds.length === 0) return new Map();
	const rows = await ctx.adapter.findMany({
		model: "refunds",
		where: [
			{
				field: "id",
				value: refundIds.map(physicalRefundId),
				operator: "in",
			},
		],
		limit: refundIds.length,
	});
	const destinations = new Map<string, string>();
	for (const row of rows) {
		const destination = refundDestinationOf(row);
		if (row.id === undefined || destination === null) continue;
		destinations.set(physicalRefundId(row.id), destination);
	}
	return destinations;
};

const pendingRefundApprovalId = async (
	ctx: DomainContext,
	refundId: string,
): Promise<string | null> => {
	const [approval] = await ctx.adapter
		.findMany({
			model: "operator_approvals",
			where: [
				{ field: "action", value: "refund.transfer" },
				{
					field: "object_id",
					value: [refundId, physicalRefundId(refundId)],
					operator: "in",
				},
				{ field: "status", value: "pending" },
			],
			limit: 1,
		})
		.catch((): Array<Partial<OperatorApprovalRow>> => []);
	return approval?.id ?? null;
};

const refundTransferFailsAt = (row: RefundRow): string | null => {
	if (row.status !== "PROCESSING" || row.transfer_status !== "checking") {
		return null;
	}
	const since = row.transfer_not_found_since ?? null;
	if (since === null) return null;
	return new Date(
		since.getTime() + REFUND_TRANSFER_NOT_FOUND_AFTER_MS,
	).toISOString();
};

const refundDescription = (
	registry: DomainPaymentRegistry,
	provider: string,
	clock: string | null,
) =>
	registry.has?.(provider, clock) === true
		? registry.adapter?.(provider, clock).describe()
		: undefined;

const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));

const checkoutChannels = async (
	ctx: DomainContext,
	attempts: readonly (Partial<PaymentAttemptRow> | undefined)[],
) => {
	const ids = attempts.flatMap((attempt) =>
		attempt?.receipt_id && paymentAttemptKind(attempt.flow ?? "") === "checkout"
			? [attempt.receipt_id]
			: [],
	);
	return ids.length ? ctx.readRefundChannels?.(ids) : undefined;
};

const refundChannel = (
	channels: RefundChannels | undefined,
	attempt: Partial<PaymentAttemptRow> | undefined,
	existing = false,
) => {
	if (
		!channels ||
		!attempt ||
		paymentAttemptKind(attempt.flow ?? "") !== "checkout"
	)
		return undefined;
	const proof = attempt.receipt_id && channels.get(attempt.receipt_id);
	return proof &&
		proof.intentId === attempt.payment_intent_id &&
		proof.provider === attempt.provider &&
		(existing || proof.refundable)
		? proof.channel
		: null;
};

const refundTerms = (
	ctx: DomainContext,
	intent: SdkPaymentIntentFull,
	settled: Partial<PaymentAttemptRow> | undefined,
	channels: RefundChannels | undefined,
) => {
	if (
		intent.status !== "SUCCEEDED" ||
		!settled?.provider ||
		!settled.network ||
		!settled.asset_id ||
		settled.currency !== intent.currency ||
		!isCurrency(intent.currency)
	)
		return null;
	const { provider, network } = settled;
	const registry = ctx.paymentRegistry;
	const registered = registeredRefund(
		ctx,
		provider,
		network,
		intent.currency,
		!!intent.test_clock_id,
		settled.flow,
		refundChannel(channels, settled),
	);
	if (registered !== undefined) {
		if (
			!registered ||
			settled.asset_id !== intent.currency ||
			!settled.receipt_id ||
			!settled.flow
		)
			return null;
		if (intent.test_clock_id)
			return registry.has?.(provider, intent.test_clock_id) ? registered : null;
		return registry.configured?.refundSources.some(
			(source) =>
				source.registration === provider && source.account === settled.account,
		)
			? registered
			: null;
	}
	const description = refundDescription(
		registry,
		provider,
		intent.test_clock_id ?? null,
	);
	if (!description) return null;
	const mode = description.refunds;
	if (mode !== "provider" && mode !== "recorded") return null;
	const configured = description.networks.find(
		(candidate) => candidate.id === network,
	);
	const asset = configured?.assets.find(
		(candidate) => candidate.id === settled.asset_id,
	);
	if (!asset || asset.unit !== intent.currency || asset.step <= 0n) return null;
	const digits = asset.decimals - currencyExponent(intent.currency);
	const scale = 10n ** BigInt(Math.abs(digits));
	const step = Number(
		digits < 0 ? asset.step * scale : asset.step / gcd(asset.step, scale),
	);
	if (!Number.isSafeInteger(step)) return null;
	return {
		mode,
		network,
		step,
		partialRefunds: description.partialRefunds === true,
		externalReversal:
			mode === "provider" && configured?.externalReversals === true,
		networkName: registry.networkMeta?.(provider, network)?.name ?? null,
	} satisfies Omit<RefundTarget, "payer" | "refundable">;
};

const refundTargetOf = async (
	ctx: DomainContext,
	intent: SdkPaymentIntentFull,
	settled: Partial<PaymentAttemptRow> | undefined,
	refunds: readonly SdkRefund[],
	receipt?: Partial<PaymentReceiptRow>,
): Promise<RefundTarget | null> => {
	const terms = refundTerms(
		ctx,
		intent,
		settled,
		await checkoutChannels(ctx, [settled]),
	);
	if (!terms || !settled) return null;
	const payer =
		receipt?.status === "SETTLED" &&
		receipt.provider === settled.provider &&
		receipt.network === settled.network
			? receipt.payer_identifier
			: null;
	const held = refunds
		.filter(
			(refund) =>
				refund.currency === intent.currency &&
				(refund.status === "PENDING" ||
					refund.status === "PROCESSING" ||
					refund.status === "SUCCEEDED"),
		)
		.reduce((sum, refund) => sum + refund.amount, 0);
	return {
		...terms,
		payer:
			terms.mode === "recorded"
				? (payer ?? settled.payer_identifier ?? null)
				: null,
		refundable: Math.max(0, intent.amount - held),
	};
};

export const readRefundTarget = async (
	ctx: DomainContext,
	id: string,
	idempotencyKey?: string,
): Promise<RefundTarget | null> => {
	const intent = await ctx.internalAdapter.findPaymentIntentById(id);
	if (!intent || intent.status !== "SUCCEEDED") return null;
	const physicalId = intent.id.slice(INTENT_ID_PREFIX.length);
	const [{ attemptRows }, payer, refunds] = await Promise.all([
		readIntentAttempts(ctx, physicalId),
		ctx.internalAdapter.findPaymentIntentPayer?.(id),
		ctx.internalAdapter.findRefundsByPaymentIntent(physicalId),
	]);
	const settled = settledAttempt(attemptRows);
	if (!payer?.provider || payer.provider !== settled?.provider) return null;
	const previous =
		idempotencyKey === undefined
			? refunds
			: refunds.filter((refund) => refund.idempotency_key !== idempotencyKey);
	return refundTargetOf(ctx, intent, settled, previous);
};

export const toEventSummary = (event: SdkEventFull): EventSummary => ({
	id: event.id,
	type: event.type,
	objectType: event.object_type,
	objectId: event.object_id,
	deliveryCount: event.delivery_count,
	lastDeliveryStatus: event.last_delivery_status,
	successfulDeliveries: event.successful_deliveries,
	failedDeliveries: event.failed_deliveries,
	createdAt: isoFromUnix(event.created_at),
});

export const toEndpointSummary = (
	endpoint: SdkWebhookEndpoint,
): WebhookEndpointSummary => ({
	id: endpoint.id,
	url: endpoint.url,
	description: endpoint.description,
	isActive: endpoint.is_active,
	disabledReason: endpoint.disabled_reason ?? null,
	failingSince: isoOrNull(endpoint.failing_since ?? null),
	throttledUntil: isoOrNull(endpoint.throttled_until ?? null),
	eventShape: endpoint.event_shape,
	apiVersion: endpoint.api_version,
	createdAt: isoFromUnix(endpoint.created_at),
});

export const toEndpointFull = (
	endpoint: SdkWebhookEndpoint,
): WebhookEndpointFull => ({
	...toEndpointSummary(endpoint),
	enabledEvents: endpoint.enabled_events,
	metadata: endpoint.metadata,
	previousSecretExpiresAt: isoOrNull(
		endpoint.previous_secret_expires_at ?? null,
	),
	disabledAt: isoOrNull(endpoint.disabled_at ?? null),
	// SAFETY: persisted webhook endpoints always have a unix timestamp updated_at.
	updatedAt: isoFromUnix(endpoint.updated_at as number),
});

const eventTypePayloadSchema = z.object({ type: z.string() });

export const eventTypeFromPayload = (payload: unknown): string | null => {
	const parsed = eventTypePayloadSchema.safeParse(payload);
	return parsed.success ? parsed.data.type : null;
};

export const toDeliverySummary = (
	delivery: SdkWebhookDeliveryFull,
): DeliverySummary => ({
	id: delivery.id,
	endpointId: delivery.endpoint_id,
	eventId: delivery.event_id,
	eventType: eventTypeFromPayload(delivery.payload),
	url: delivery.url,
	// SAFETY: webhook_deliveries.status comes from the Senly API enum matching DeliverySummary["status"].
	status: delivery.status as DeliverySummary["status"],
	attempts: delivery.attempts,
	statusCode: delivery.status_code,
	responseTimeMs: delivery.response_time_ms,
	deliveredAt:
		delivery.delivered_at === null ? null : isoFromUnix(delivery.delivered_at),
	nextRetryAt:
		delivery.next_retry_at === null
			? null
			: isoFromUnix(delivery.next_retry_at),
	// SAFETY: webhook_deliveries.trigger comes from the Senly API enum matching DeliverySummary["trigger"].
	trigger: delivery.trigger as DeliverySummary["trigger"],
	createdAt: isoFromUnix(delivery.created_at),
});

export const toLedgerEntry = (row: LedgerEntryRow): LedgerEntry => ({
	id: row.id,
	entryGroupId: row.entry_group_id,
	account: row.account,
	// SAFETY: ledger_entries.direction is stored as the LedgerEntry["direction"] enum.
	direction: row.direction as LedgerEntry["direction"],
	amount: row.amount,
	currency: row.currency,
	sourceType: row.source_type,
	sourceId: row.source_id,
	transactionId: row.transaction_id,
	description: row.description,
	createdAt: isoFromUnix(Math.floor(row.created_at.getTime() / 1000)),
});

export const toPriceSummary = (
	price: SdkPrice,
	defaultPriceId: string | null,
): PriceSummary => ({
	id: price.id,
	productId: price.product_id,
	unitAmount:
		price.pricing_model === "TIERED" || price.pricing_model === "VOLUME"
			? null
			: price.unit_amount,
	currency: price.currency,
	// SAFETY: prices.type comes from the Senly API enum matching PriceSummary["type"].
	type: price.type as PriceSummary["type"],
	// SAFETY: prices.pricing_model comes from the Senly API enum matching PriceSummary["model"].
	model: price.pricing_model as PriceSummary["model"],
	// SAFETY: prices.billing_interval comes from the Senly API enum matching PriceSummary["billingInterval"].
	billingInterval: price.billing_interval as PriceSummary["billingInterval"],
	billingIntervalCount: price.billing_interval_count,
	active: price.active,
	archivedAt:
		price.archived_at === null ? null : isoFromUnix(price.archived_at),
	isDefault: price.id === defaultPriceId,
	createdAt: isoFromUnix(price.created_at),
});

export const toProductSummary = (product: SdkProduct): ProductSummary => ({
	id: product.id,
	name: product.name,
	description: product.description,
	// SAFETY: products.type comes from the Senly API enum matching ProductSummary["type"].
	type: product.type as ProductSummary["type"],
	active: product.active,
	defaultPrice:
		product.default_price === null
			? null
			: toPriceSummary(product.default_price, product.default_price.id),
	createdAt: isoFromUnix(product.created_at),
});

export const toPriceFull = (
	price: SdkPriceFull,
	defaultPriceId: string | null,
): PriceFull => ({
	...toPriceSummary(price, defaultPriceId),
	meterId: price.meter_id,
	trialPeriodDays: price.trial_period_days,
	taxBehavior: price.tax_behavior,
	usageAggregation: price.usage_aggregation,
	transformQuantity: {
		divideBy: price.transform_quantity.divide_by,
		round: price.transform_quantity.round,
	},
	metadata: price.metadata,
	updatedAt: price.updated_at === null ? null : isoFromUnix(price.updated_at),
});

const toPriceTier = (tier: SdkPriceTier): PriceTier => ({
	upTo: tier.up_to,
	unitAmount: tier.unit_amount,
	flatAmount: tier.flat_amount,
});

export const toMeterSummary = (meter: SdkMeter): MeterSummary => ({
	id: meter.id,
	name: meter.name,
	slug: meter.slug,
	eventName: meter.event_name,
	aggregation: meter.aggregation,
	aggregationProperty: meter.aggregation_property,
	active: meter.active,
	createdAt: isoFromUnix(meter.created_at),
});

const toDiscountCurrencyOptions = (
	options: SdkDiscount["currency_options"],
) => {
	const entries: Array<[string, DiscountCurrencyOptionSummary]> = [];
	if (options !== undefined) {
		for (const [currency, option] of Object.entries(options)) {
			if (option === undefined) continue;
			entries.push([
				currency,
				{
					amountOff: option.amount_off,
					minimumAmount: option.minimum_amount,
					maximumDiscountAmount: option.maximum_discount_amount,
				},
			]);
		}
	}
	return Object.fromEntries(entries);
};

const toDiscountType = (raw: string): DiscountSummary["type"] =>
	raw === "PERCENTAGE" ? "PERCENTAGE" : "FIXED_AMOUNT";

export const toDiscountSummary = (
	discount: SdkDiscount,
	now: Date,
	currencyOptions?: DiscountSummary["currencyOptions"],
): DiscountSummary => {
	const type = toDiscountType(discount.type);
	const percentOff =
		discount.percent_off ??
		(type === "PERCENTAGE" ? (discount.value ?? null) : null);
	const amountOff =
		discount.amount_off ??
		(type === "FIXED_AMOUNT" ? (discount.value ?? null) : null);
	const fields = {
		id: discount.id,
		code: discount.code,
		name: discount.name,
		type,
		value:
			discount.value ??
			(type === "PERCENTAGE" ? (percentOff ?? 0) : (amountOff ?? 0)),
		percentOff,
		amountOff,
		currency: discount.currency ?? null,
		currencyOptions:
			currencyOptions ?? toDiscountCurrencyOptions(discount.currency_options),
		// SAFETY: discounts.duration comes from the Senly API enum matching DiscountSummary["duration"].
		duration: discount.duration as DiscountSummary["duration"],
		durationInMonths: discount.duration_in_months,
		maxUses: discount.max_uses,
		timesRedeemed: discount.times_redeemed,
		active: discount.active,
		startsAt:
			discount.starts_at === null ? null : isoFromUnix(discount.starts_at),
		expiresAt:
			discount.expires_at === null ? null : isoFromUnix(discount.expires_at),
		createdAt: isoFromUnix(discount.created_at),
	};
	return { ...fields, state: discountStateFrom(fields, now) };
};

const toDiscountFull = (
	discount: SdkDiscount,
	now: Date,
	currencyOptions?: Record<string, DiscountCurrencyOptionSummary>,
): DiscountFull => ({
	...toDiscountSummary(discount, now, currencyOptions),
	description: discount.description,
	minimumAmount: discount.minimum_amount,
	maximumDiscountAmount: discount.maximum_discount_amount,
	maxUsesPerCustomer: discount.max_uses_per_customer,
	firstTimeCustomerOnly: discount.first_time_customer_only,
	appliesToAllProducts: discount.applies_to_all_products,
	appliesToAllPrices: discount.applies_to_all_prices,
	appliesToAllCustomers: discount.applies_to_all_customers,
	metadata: discount.metadata,
	updatedAt:
		discount.updated_at === null ? null : isoFromUnix(discount.updated_at),
});

export const toDiscountRedemptions = async (
	ctx: DomainContext,
	raw: readonly unknown[],
): Promise<DiscountRedemption[]> => {
	const rows = discountRedemptionRows.parse(raw);
	const names = await readCustomerNames(
		ctx,
		rows.map((row) => `${CUSTOMER_ID_PREFIX}${row.customer_id}`),
	);
	return rows.map((row) => {
		const customerId = `${CUSTOMER_ID_PREFIX}${row.customer_id}`;
		return {
			id: `dr_${row.id}`,
			customerId,
			customerName: names.get(customerId) ?? null,
			invoiceId: prefixedOrNull(INVOICE_ID_PREFIX, row.invoice_id),
			subscriptionId: prefixedOrNull(
				SUBSCRIPTION_ID_PREFIX,
				row.subscription_id,
			),
			discountAmount: row.discount_amount,
			currency: row.currency,
			createdAt: isoFromUnix(unixFromDate(row.created_at)),
		};
	});
};

export const customerDisplayName = (customer: SdkCustomer): string | null => {
	const name = [customer.first_name, customer.last_name]
		.filter((part): part is string => part !== null && part !== "")
		.join(" ");
	if (name !== "") return name;
	if (customer.email !== null && customer.email !== "") {
		const at = customer.email.indexOf("@");
		return at === -1 ? customer.email : customer.email.slice(0, at);
	}
	return customer.phone_number === "" ? null : customer.phone_number;
};

const SECONDS_PER_DAY = 86_400;

const daysUntilDueOf = (invoice: SdkInvoice): number | null =>
	invoice.status === "DRAFT" &&
	invoice.collection_method === "SEND_INVOICE" &&
	invoice.due_date !== null
		? Math.round((invoice.due_date - invoice.created_at) / SECONDS_PER_DAY)
		: null;

export const toInvoiceSummary = (
	invoice: SdkInvoice,
	customerName: string | null,
): InvoiceSummary => ({
	id: invoice.id,
	number: invoice.number,
	// SAFETY: invoices.status comes from the Senly API enum matching InvoiceStatus.
	status: invoice.status as InvoiceStatus,
	customerId: invoice.customer_id,
	customerName,
	// SAFETY: invoices.collection_method comes from the Senly API enum matching InvoiceCollectionMethod.
	collectionMethod: invoice.collection_method as InvoiceCollectionMethod,
	currency: invoice.currency,
	total: invoice.total,
	amountDue: invoice.amount_due,
	dueDate: isoOrNull(invoice.due_date),
	paidAt: isoOrNull(invoice.paid_at),
	createdAt: isoFromUnix(invoice.created_at),
});

export const toInvoiceFull = (
	invoice: SdkInvoice,
	customerName: string | null,
): InvoiceFull => ({
	...toInvoiceSummary(invoice, customerName),
	description: invoice.description,
	subscriptionId: invoice.subscription_id,
	subtotal: invoice.subtotal,
	tax: invoice.tax,
	discount: invoice.discount,
	amountPaid: invoice.amount_paid,
	balanceApplied: invoice.balance_applied,
	amountCredited: Number(invoice.amount_credited ?? 0),
	taxCredited: Number(invoice.tax_credited ?? 0),
	daysUntilDue: daysUntilDueOf(invoice),
	periodStart: isoOrNull(invoice.period.start),
	periodEnd: isoOrNull(invoice.period.end),
	finalizedAt: isoOrNull(invoice.finalized_at),
	voidedAt: isoOrNull(invoice.voided_at),
	markedUncollectibleAt: isoOrNull(invoice.marked_uncollectible_at),
	externalReferences: Object.entries(invoice.external_references ?? {})
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, reference]) => ({
			key,
			status: reference.status,
			id: reference.id,
			url: reference.url,
			updatedAt: isoFromUnix(reference.updated_at),
		})),
	billingReason: invoice.billing_reason === "THRESHOLD" ? "THRESHOLD" : null,
});

export const toInvoiceLine = (line: SdkInvoiceLine): InvoiceLine => ({
	id: line.id,
	description: line.description,
	quantity: line.quantity,
	unitAmount: line.unit_amount,
	amount: line.amount,
	taxAmount: line.tax_amount,
	discountAmount: line.discount_amount,
	priceId: line.price_id,
	periodStart: isoOrNull(line.invoice_period_start),
	periodEnd: isoOrNull(line.invoice_period_end),
});

export const readCounters = async (
	ctx: DomainContext,
	now: Date,
): Promise<DomainCounters> => {
	const since = new Date(now.getTime() - OVERVIEW_WINDOW_MS);
	const createdSince: DomainWhere = {
		field: "created_at",
		value: since,
		operator: "gte",
	};
	const notDeleted: DomainWhere = { field: "deleted", value: false };

	const [
		customers,
		products,
		allPrices,
		archivedPrices,
		discounts,
		activeSubscriptions,
		openInvoices,
		paymentIntents24h,
		failedWebhooks24h,
	] = await Promise.all([
		ctx.adapter.count({ model: "customers", where: [notDeleted] }),
		ctx.adapter.count({ model: "products", where: [notDeleted] }),
		ctx.adapter.count({ model: "prices" }),
		ctx.adapter.count({ model: "prices", where: [ARCHIVED_PRICE] }),
		ctx.adapter.count({ model: "discounts", where: [notDeleted] }),
		ctx.adapter.count({
			model: "subscriptions",
			where: [{ field: "status", value: STATUS.activeSubscription }],
		}),
		ctx.adapter.count({
			model: "invoices",
			where: [{ field: "status", value: STATUS.openInvoice }],
		}),
		ctx.adapter.count({ model: "payment_intents", where: [createdSince] }),
		ctx.adapter.count({
			model: "webhook_deliveries",
			where: [{ field: "status", value: STATUS.failedWebhook }, createdSince],
		}),
	]);

	return {
		customers,
		products,
		prices: allPrices - archivedPrices,
		discounts,
		activeSubscriptions,
		openInvoices,
		paymentIntents24h,
		failedWebhooks24h,
	};
};

type OverviewMoneyModel =
	| "payment_intents"
	| "refunds"
	| "payouts"
	| "invoices";

const byCurrency = (a: OverviewMoneyTotal, b: OverviewMoneyTotal): number =>
	a.currency.localeCompare(b.currency);

const readTotalsByCurrency = async (
	ctx: DomainContext,
	model: OverviewMoneyModel,
	field: string,
	where: DomainWhere[],
): Promise<OverviewMoneyTotal[]> => {
	const [counts, sums] = await Promise.all([
		ctx.adapter.countBy({ model, groupBy: "currency", where }),
		ctx.adapter.sumBy({ model, groupBy: "currency", field, where }),
	]);
	const amounts = new Map(
		sums.map((group) => [String(group.key), Number(group.sum ?? 0)]),
	);
	return counts
		.map((group) => ({
			currency: String(group.key),
			amount: amounts.get(String(group.key)) ?? 0,
			count: group.count,
		}))
		.sort(byCurrency);
};

const stuckOf = (
	kind: OverviewStuckKind,
	totals: OverviewMoneyTotal[],
	capped = false,
): OverviewStuck => ({
	kind,
	count: totals.reduce((sum, total) => sum + total.count, 0),
	capped,
	totals,
});

const readUnmatchedReceipts = async (
	ctx: DomainContext,
): Promise<OverviewStuck> => {
	// SAFETY: the select lists amount, currency and raw, so each payment_receipts row carries them.
	const rows = (await ctx.adapter.findMany({
		model: "payment_receipts",
		where: [
			...UNLINKED_RECEIPT,
			{ field: "status", value: "HELD", operator: "ne" },
			{ field: "status", value: "IGNORED", operator: "ne" },
			{ field: "status", value: "NEEDS_REVIEW", operator: "ne" },
		],
		select: ["id", "amount", "currency", "raw"],
		limit: OVERVIEW_SCAN_CAP + 1,
		sortBy: { field: "id", direction: "asc" },
	})) as Array<Pick<PaymentReceiptRow, "amount" | "currency" | "raw">>;
	const totals = new Map<string, OverviewMoneyTotal>();
	for (const row of rows.slice(0, OVERVIEW_SCAN_CAP)) {
		if (isUnverifiedReceipt(row)) continue;
		const total = totals.get(row.currency) ?? {
			currency: row.currency,
			amount: 0,
			count: 0,
		};
		total.amount += row.amount;
		total.count += 1;
		totals.set(row.currency, total);
	}
	return stuckOf(
		"unmatched_receipts",
		[...totals.values()].sort(byCurrency),
		rows.length > OVERVIEW_SCAN_CAP,
	);
};

export const readMoneyOverview = async (
	ctx: DomainContext,
	now: Date,
): Promise<OverviewMoney> => {
	const since = new Date(now.getTime() - OVERVIEW_MONEY_WINDOW_MS);
	const stuckBefore = new Date(now.getTime() - OVERVIEW_STUCK_AFTER_MS);
	const createdBefore: DomainWhere = {
		field: "created_at",
		value: stuckBefore,
		operator: "lt",
	};

	const [
		received,
		refunded,
		unfinishedIntents,
		intentsToReconcile,
		unmatchedReceipts,
		pendingPayouts,
		failedPayouts,
		pastDueInvoices,
	] = await Promise.all([
		readTotalsByCurrency(ctx, "payment_intents", "amount", [
			{ field: "status", value: "SUCCEEDED" },
			{ field: "completed_at", value: since, operator: "gte" },
		]),
		readTotalsByCurrency(ctx, "refunds", "amount", [
			{ field: "status", value: "SUCCEEDED" },
			{ field: "succeeded_at", value: since, operator: "gte" },
		]),
		readTotalsByCurrency(ctx, "payment_intents", "amount", [
			{
				field: "status",
				value: [...UNFINISHED_PAYMENT_INTENT_STATUSES],
				operator: "in",
			},
			createdBefore,
		]),
		readTotalsByCurrency(ctx, "payment_intents", "amount", [
			{ field: "reconciliation_required_at", value: null, operator: "ne" },
		]),
		readUnmatchedReceipts(ctx),
		readTotalsByCurrency(ctx, "payouts", "amount", [
			{
				field: "status",
				value: [...PENDING_PAYOUT_STATUSES],
				operator: "in",
			},
			createdBefore,
		]),
		readTotalsByCurrency(ctx, "payouts", "amount", [
			{ field: "status", value: "FAILED" },
		]),
		readTotalsByCurrency(
			ctx,
			"invoices",
			"amount_due",
			openInvoiceDue("past", now),
		),
	]);

	return {
		since: since.toISOString(),
		stuckBefore: stuckBefore.toISOString(),
		received,
		refunded,
		stuck: [
			stuckOf("unfinished_payment_intents", unfinishedIntents),
			stuckOf("payment_intents_to_reconcile", intentsToReconcile),
			unmatchedReceipts,
			stuckOf("pending_payouts", pendingPayouts),
			stuckOf("failed_payouts", failedPayouts),
			stuckOf("past_due_invoices", pastDueInvoices),
		],
	};
};

export const CUSTOMER_ID_PREFIX = "cus_";

const SEARCH_SCAN_BATCH = 200;

type CursorWindow = {
	direction: ListOrder;
	bound: string | null;
	backward: boolean;
};

const cursorWindow = (
	query: {
		startingAfter?: string | undefined;
		endingBefore?: string | undefined;
		order?: ListOrder | undefined;
	},
	prefix: string,
): CursorWindow => {
	const order = query.order ?? "desc";
	if (query.endingBefore !== undefined) {
		return {
			direction: order === "asc" ? "desc" : "asc",
			bound: query.endingBefore.slice(prefix.length),
			backward: true,
		};
	}
	return {
		direction: order,
		bound:
			query.startingAfter === undefined
				? null
				: query.startingAfter.slice(prefix.length),
		backward: false,
	};
};

const pastBound = (direction: ListOrder, bound: string): DomainWhere => ({
	field: "id",
	value: bound,
	operator: direction === "asc" ? "gt" : "lt",
});

type CursorPage<T> = { rows: T[]; hasMore: boolean };

const cursorPage = <T>(
	rows: T[],
	limit: number,
	backward: boolean,
): CursorPage<T> => {
	const page = rows.slice(0, limit);
	if (backward) page.reverse();
	return { rows: page, hasMore: rows.length > limit };
};

const oneOrMany = (values: readonly string[]): string | readonly string[] => {
	const [only, ...rest] = values;
	return only !== undefined && rest.length === 0 ? only : values;
};

const whereIn = (
	field: string,
	values: readonly string[] | undefined,
): DomainWhere[] => {
	const [only, ...rest] = values ?? [];
	if (only === undefined) return [];
	if (rest.length === 0) return [{ field, value: only }];
	return [{ field, value: [only, ...rest], operator: "in" }];
};

const sameClause = (a: DomainWhere, b: DomainWhere): boolean =>
	a.field === b.field &&
	(a.operator ?? "eq") === (b.operator ?? "eq") &&
	(a.value instanceof Date && b.value instanceof Date
		? a.value.getTime() === b.value.getTime()
		: a.value === b.value);

type WhereUnion<Row> = {
	where: DomainWhere[];
	keep: ((row: Row) => boolean) | null;
};

const whereAny = <Value extends string, Row>(
	values: readonly Value[],
	where: Readonly<Record<Value, readonly DomainWhere[]>>,
	holds: Readonly<Record<Value, (row: Row) => boolean>>,
): WhereUnion<Row> => {
	const groups = values.map((value) => where[value]);
	const [first, ...others] = groups;
	if (first === undefined) return { where: [], keep: null };
	if (others.length === 0) return { where: [...first], keep: null };
	const shared = first.filter((clause) =>
		others.every((group) => group.some((other) => sameClause(clause, other))),
	);
	const narrows = groups.every((group) =>
		group.some((clause) => !shared.some((kept) => sameClause(clause, kept))),
	);
	return {
		where: shared,
		keep: narrows ? (row) => values.some((value) => holds[value](row)) : null,
	};
};

const caseFoldedPattern = (term: string): string => {
	let pattern = "";
	for (const char of term) {
		if (char === "\\" || char === "%" || char === "_") pattern += `\\${char}`;
		else pattern += char.toLowerCase() === char.toUpperCase() ? char : "_";
	}
	return pattern;
};

const includesTerm = (value: string | null, term: string): boolean =>
	value !== null && value.toLowerCase().includes(term);

export const rowToCustomerSummary = (row: CustomerRow): CustomerSummary => ({
	id: `${CUSTOMER_ID_PREFIX}${row.id}`,
	email: row.email,
	phoneNumber: row.phone_number,
	firstName: row.first_name,
	lastName: row.last_name,
	externalId: row.external_id,
	createdAt: isoFromUnix(Math.floor(row.created_at.getTime() / 1000)),
});

export const customerMatchesTerm = (
	row: Pick<CustomerRow, "email" | "phone_number" | "first_name" | "last_name">,
	term: string,
): boolean =>
	term
		.toLowerCase()
		.split(/\s+/)
		.filter((word) => word !== "")
		.every((word) => {
			const phoneWord = /^\+?\d+$/.test(word) ? phoneSearchKey(word) : word;
			return (
				includesTerm(row.email, word) ||
				includesTerm(row.phone_number, phoneWord) ||
				includesTerm(row.first_name, word) ||
				includesTerm(row.last_name, word)
			);
		});

const customerTermClauses = (term: string): DomainWhere[] => {
	const lead = term
		.trim()
		.split(/\s+/)
		.reduce((longest, word) => (word.length > longest.length ? word : longest));
	const phonePattern = /^\+?\d+$/.test(lead) ? phoneSearchKey(lead) : lead;
	return [
		{ field: "email", value: caseFoldedPattern(lead) },
		{ field: "phone_number", value: caseFoldedPattern(phonePattern) },
		{ field: "first_name", value: caseFoldedPattern(lead) },
		{ field: "last_name", value: caseFoldedPattern(lead) },
	].map((clause) => ({
		...clause,
		operator: "contains" as const,
		connector: "OR" as const,
	}));
};

const customerIdsMatching = async (
	ctx: DomainContext,
	term: string,
): Promise<string[]> => {
	const rows = await ctx.adapter.findMany({
		model: "customers",
		where: [{ field: "deleted", value: false }, ...customerTermClauses(term)],
		limit: NAME_MATCH_LIMIT,
	});
	// SAFETY: the customers model returns full customer rows; the overload types them as Partial.
	return (rows as CustomerRow[])
		.filter((row) => customerMatchesTerm(row, term))
		.map((row) => row.id);
};

const searchCustomers = async (
	ctx: DomainContext,
	query: CustomerListQuery,
	term: string,
): Promise<CustomerList> => {
	const or = customerTermClauses(term);

	const holdsBalance: DomainWhere = {
		field: "id",
		operator: "in",
		value: {
			model: "customer_balances",
			field: "customer_id",
			where: [{ field: "balance", value: 0, operator: "gt" }],
		},
	};

	const {
		direction,
		backward,
		bound: start,
	} = cursorWindow(query, CUSTOMER_ID_PREFIX);
	let bound = start;

	const matched: CustomerRow[] = [];
	for (;;) {
		const and: DomainWhere[] = [{ field: "deleted", value: false }];
		if (query.hasBalance === true) and.push(holdsBalance);
		if (bound !== null) and.push(pastBound(direction, bound));

		const page = await ctx.adapter.findMany({
			model: "customers",
			where: [...and, ...or],
			limit: SEARCH_SCAN_BATCH,
			sortBy: { field: "id", direction },
		});
		// SAFETY: adapter.findMany without select returns complete customers rows.
		const rows = page as CustomerRow[];

		for (const row of rows) {
			if (customerMatchesTerm(row, term)) matched.push(row);
		}

		if (matched.length > query.limit || rows.length < SEARCH_SCAN_BATCH) break;
		bound = rows[rows.length - 1]?.id ?? null;
	}

	const cut = cursorPage(matched, query.limit, backward);
	return {
		data: await withSnapshots(ctx, cut.rows.map(rowToCustomerSummary)),
		hasMore: cut.hasMore,
	};
};

export const readCustomers = async (
	ctx: DomainContext,
	query: CustomerListQuery,
): Promise<CustomerList> => {
	if (query.search !== undefined) {
		return searchCustomers(ctx, query, query.search);
	}

	const page = await ctx.internalAdapter.listCustomers(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		query.hasBalance === true ? { balance_gt: 0 } : undefined,
		query.order,
	);

	return {
		data: await withSnapshots(ctx, page.data.map(toCustomerSummary)),
		hasMore: page.has_more,
	};
};

export const readCustomerPayoutTerms = async (
	ctx: DomainContext,
	input: PayoutCreateInput,
) => {
	const { customerId, idempotencyKey } = input;
	const previous =
		await ctx.internalAdapter.findPayoutByIdempotencyKey?.(idempotencyKey);
	if (
		previous?.customer_id === customerId &&
		previous.currency === input.currency &&
		previous.amount === input.amount
	)
		return "replay" as const;
	const customer = await ctx.internalAdapter.findCustomerById(customerId);
	if (!customer)
		throw new StudioDomainError(
			"unknown_customer",
			"The customer could not be found.",
		);
	if (!customer.phone_number)
		throw new StudioDomainError(
			"payout_recipient_missing",
			"This customer has no phone number.",
		);
	return (
		phonePayoutTerms(ctx, !!customer.test_clock_id).find(
			(terms) => terms.currency === input.currency,
		) ?? null
	);
};

const providerReason = ({ type, ...details }: ActivationReason) =>
	providerReasonSchema.parse({ ...details, kind: type });

export const readProviderReport = (
	ctx: Pick<DomainContext, "paymentRegistry" | "options">,
): ProvidersReportView => {
	const payouts = {
		regular: phonePayoutTerms(ctx, false),
		testClock: phonePayoutTerms(ctx, true),
	};
	const balanceApps = payoutBalanceApps(ctx.paymentRegistry);
	const balanceProvider =
		balanceApps.length === 1 ? balanceApps[0]!.provider : null;
	const activation = ctx.paymentRegistry?.activation;
	if (activation === null || activation === undefined) {
		return {
			payouts,
			balanceApps,
			balanceProvider,
			mode: "none",
			storedMode: null,
			currencies: [],
			providers: [],
		};
	}
	return {
		payouts,
		balanceApps,
		balanceProvider,
		mode: activation.mode,
		storedMode: activation.storedMode,
		currencies: [...activation.currencies],
		providers: activation.providers.map((provider) => {
			const channels = Map.groupBy(
				registeredChannels(ctx, provider.key),
				([id, method]) => method.network ?? id,
			);
			const callbacks = new Map<string, ProviderCallbackRoute["delivery"]>(
				ctx.paymentRegistry.configured?.callbacks
					?.filter((route) => route.registration === provider.key)
					.map((route) => [route.name, route.relay?.delivery]),
			);
			return {
				testClockOnly: provider.testClockOnly,
				key: provider.key,
				name: provider.name,
				adapterId: provider.adapterId,
				status: provider.status,
				callbacks: provider.callbacks?.flatMap((route) => {
					const result = providerCallbackRouteSchema.safeParse({
						...route,
						delivery: callbacks.get(route.name),
					});
					return result.success ? [result.data] : [];
				}),
				packages: provider.packages.map((pkg) => ({
					name: pkg.name,
					range: pkg.range,
					loaded: pkg.loaded,
				})),
				networks: provider.networks.map((network) => {
					const methods =
						channels.get(network.id)?.map(([, method]) => method) ?? [];
					return {
						testClockPorts: ctx.options?.testClocks
							? simulatedPorts(methods)
							: [],
						id: network.id,
						slug: network.slug,
						name: network.name,
						mode: network.mode,
						channels: methods.map((method) => method.name),
						canSavePhone:
							!provider.testClockOnly &&
							provider.status === "active" &&
							network.state === "active" &&
							network.ports.includes("collect") &&
							methods.some((method) => method.flow === "PUSH_PROMPT"),
						assets: [...network.assets],
						state: network.state,
						ports: [...network.ports],
						reasons: network.reasons.map(providerReason),
						warnings: network.warnings.map(providerReason),
					};
				}),
			};
		}),
	};
};

const groupMoneyLines = (
	rows: ReadonlyArray<{ currency?: string | null; amount: number }>,
): MoneyLine[] => {
	const totals = new Map<string, number>();
	for (const row of rows) {
		const currency = row.currency?.trim();
		if (currency === undefined || currency === "") continue;
		totals.set(currency, (totals.get(currency) ?? 0) + Number(row.amount));
	}
	return [...totals.entries()]
		.filter(([, amount]) => amount !== 0)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([currency, amount]) => ({ amount, currency }));
};

const readCustomerBalances = async (
	ctx: DomainContext,
	customer: SdkCustomer,
): Promise<Record<string, number>> => {
	const balances: Record<string, number> = {};
	for (const [currency, amount] of Object.entries(customer.balances ?? {})) {
		if (amount !== undefined && Number.isFinite(amount)) {
			balances[currency] = amount;
		}
	}
	if (Object.keys(balances).length > 0) return balances;
	const rows = await ctx.adapter
		.findMany({
			model: "customer_balances",
			where: [
				{
					field: "customer_id",
					value: customer.id.slice(CUSTOMER_ID_PREFIX.length),
				},
			],
			limit: 50,
		})
		.catch(() => []);
	for (const row of rows) {
		if (row.currency !== undefined && row.balance !== undefined) {
			balances[row.currency] = Number(row.balance);
		}
	}
	return balances;
};

export const readCustomerDetail = async (
	ctx: DomainContext,
	customerId: string,
	clockOf: (
		testClockId: string,
	) => Promise<CustomerDetail["testClock"]> = async () => null,
): Promise<CustomerDetail> => {
	if (!customerIdSchema.safeParse(customerId).success) {
		throw new StudioDomainError(
			"unknown_customer",
			`"${customerId}" is not a customer id.`,
		);
	}

	const customer = await ctx.internalAdapter.findCustomerById(customerId);
	if (customer === null) {
		throw new StudioDomainError(
			"unknown_customer",
			`no customer "${customerId}" on this instance.`,
		);
	}

	const where = { customer_id: customer.id };
	const [
		subscriptions,
		paymentIntents,
		invoices,
		transactions,
		events,
		paymentMethods,
		benefitGrants,
		usageAlerts,
		figures,
		creditNotes,
		payouts,
		balances,
	] = await Promise.all([
		ctx.internalAdapter.listSubscriptions(
			CUSTOMER_DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			where,
		),
		ctx.internalAdapter.listPaymentIntents(
			CUSTOMER_DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			where,
		),
		ctx.internalAdapter.listInvoices(
			CUSTOMER_DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			where,
		),
		ctx.internalAdapter.listTransactions(
			CUSTOMER_DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			where,
		),
		ctx.internalAdapter.listEvents(
			CUSTOMER_DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			{
				object_type: "customer",
				object_id: customer.id,
			},
		),
		readCustomerPaymentMethods(
			ctx,
			customer.id.slice(CUSTOMER_ID_PREFIX.length),
		),
		readCustomerBenefitGrants(
			ctx,
			customer.id.slice(CUSTOMER_ID_PREFIX.length),
		),
		readCustomerUsageAlerts(ctx, customer.id.slice(CUSTOMER_ID_PREFIX.length)),
		readCustomerFigures(ctx, customer.id),
		readCreditNotes(ctx, {
			limit: CUSTOMER_DETAIL_RELATED_LIMIT,
			customer: customer.id,
		}),
		readPayouts(ctx, {
			limit: CUSTOMER_DETAIL_RELATED_LIMIT,
			customer: customer.id,
		}),
		readCustomerBalances(ctx, customer),
	]);
	const testClock =
		customer.test_clock_id === null || customer.test_clock_id === undefined
			? null
			: await clockOf(customer.test_clock_id);

	const intentCurrencyById = new Map(
		paymentIntents.data.map((intent) => [intent.id, intent.currency]),
	);
	const missingTxnCurrencies = transactions.data.filter(
		(txn) =>
			txn.currency === undefined &&
			!intentCurrencyById.has(txn.payment_intent_id),
	);
	if (missingTxnCurrencies.length > 0) {
		const rawTxns = await ctx.adapter
			.findMany({
				model: "transactions",
				where: [
					{
						field: "id",
						value: missingTxnCurrencies.map((txn) =>
							txn.id.slice(TRANSACTION_ID_PREFIX.length),
						),
						operator: "in",
					},
				],
				limit: missingTxnCurrencies.length,
			})
			.catch(() => []);
		for (const row of rawTxns) {
			if (row.id !== undefined && row.currency !== undefined) {
				const found = transactions.data.find(
					(txn) => txn.id === `${TRANSACTION_ID_PREFIX}${row.id}`,
				);
				if (found !== undefined) {
					intentCurrencyById.set(found.payment_intent_id, row.currency);
				}
			}
		}
	}

	return {
		customer: {
			...toCustomerSummary(customer),
			metadata: customer.metadata ?? null,
			timeZone: customer.time_zone ?? null,
			balances,
		},
		subscriptions: subscriptions.data.map(toSubscription),
		paymentIntents: paymentIntents.data.map(toPaymentIntent),
		invoices: invoices.data.map(toInvoice),
		transactions: transactions.data.map((txn) =>
			toCustomerTransaction(
				txn,
				txn.currency ?? intentCurrencyById.get(txn.payment_intent_id),
			),
		),
		events: events.data.map(toEventSummary),
		paymentMethods,
		benefitGrants,
		usageAlerts,
		...figures,
		creditNotes: creditNotes.data,
		payouts: payouts.data,
		testClock,
	};
};

const CUSTOMER_LIVE_SUBSCRIPTION_STATUSES = ["ACTIVE", "TRIALING"];

const readCustomerFigures = async (
	ctx: DomainContext,
	customerId: string,
): Promise<Pick<CustomerDetail, "summary" | "counts">> => {
	const customerUuid = customerId.slice(CUSTOMER_ID_PREFIX.length);
	const owned: DomainWhere = { field: "customer_id", value: customerUuid };
	const [
		paidRows,
		owedRows,
		lastPayment,
		activeSubscriptions,
		subscriptions,
		invoices,
		paymentIntents,
		transactions,
		creditNotes,
		payouts,
		paymentMethods,
		benefitGrants,
		events,
	] = await Promise.all([
		ctx.adapter.findMany({
			model: "transactions",
			where: [
				owned,
				{ field: "status", value: PAID_TRANSACTION.status },
				{ field: "type", value: PAID_TRANSACTION.type },
			],
			limit: UNCAPPED,
		}),
		ctx.adapter.findMany({
			model: "invoices",
			where: [owned, { field: "status", value: "OPEN" }],
			limit: UNCAPPED,
		}),
		ctx.internalAdapter.listTransactions(1, undefined, undefined, {
			customer_id: customerId,
			status: PAID_TRANSACTION.status,
			type: PAID_TRANSACTION.type,
		}),
		ctx.adapter.count({
			model: "subscriptions",
			where: [
				owned,
				{
					field: "status",
					value: CUSTOMER_LIVE_SUBSCRIPTION_STATUSES,
					operator: "in",
				},
			],
		}),
		ctx.adapter.count({ model: "subscriptions", where: [owned] }),
		ctx.adapter.count({ model: "invoices", where: [owned] }),
		ctx.adapter.count({ model: "payment_intents", where: [owned] }),
		ctx.adapter.count({ model: "transactions", where: [owned] }),
		ctx.adapter.count({ model: "credit_notes", where: [owned] }),
		ctx.adapter.count({ model: "payouts", where: [owned] }),
		ctx.adapter.count({
			model: "payment_methods",
			where: [owned, ...LIVE_PAYMENT_METHODS],
		}),
		ctx.adapter.count({ model: "benefit_grants", where: [owned] }),
		ctx.adapter.count({
			model: "events",
			where: [
				{ field: "object_type", value: "customer" },
				{ field: "object_id", value: customerUuid },
			],
		}),
	]);
	const [payment] = lastPayment.data;
	const paymentRow =
		payment === undefined
			? undefined
			: paidRows.find(
					(row) => `${TRANSACTION_ID_PREFIX}${row.id}` === payment.id,
				);
	return {
		summary: {
			totalPaid: groupMoneyLines(
				paidRows.map((row) => ({
					currency: row.currency,
					amount: Number(row.amount ?? 0),
				})),
			),
			amountOwed: groupMoneyLines(
				owedRows.map((row) => ({
					currency: row.currency,
					amount: Number(row.amount_due ?? 0),
				})),
			),
			activeSubscriptions,
			lastPayment:
				payment === undefined
					? null
					: {
							transactionId: payment.id,
							amount: payment.amount,
							currency: payment.currency ?? paymentRow?.currency ?? "",
							at: isoFromUnix(payment.created_at),
						},
		},
		counts: {
			subscriptions,
			invoices,
			paymentIntents,
			transactions,
			creditNotes,
			payouts,
			paymentMethods,
			benefitGrants,
			events,
		},
	};
};

const INTENT_ID_PREFIX = "pi_";
const TRANSACTION_ID_PREFIX = "txn_";
const EVENT_ID_PREFIX = "evt_";
const ENDPOINT_ID_PREFIX = "we_";
const BALANCE_TRANSACTION_ID_PREFIX = "cbt_";
const CREDIT_NOTE_ID_PREFIX = "cn_";

const prefixedOrNull = (prefix: string, id: string | null): string | null =>
	id === null ? null : `${prefix}${id}`;

const uniqueIds = (ids: ReadonlyArray<string | null>): string[] => [
	...new Set(ids.flatMap((id) => (id === null ? [] : [id]))),
];

const readInvoiceNumbers = async (
	ctx: DomainContext,
	invoiceIds: string[],
): Promise<Map<string, string | null>> => {
	if (invoiceIds.length === 0) return new Map();
	const invoices = await ctx.adapter.findMany({
		model: "invoices",
		where: [{ field: "id", value: invoiceIds, operator: "in" }],
		limit: invoiceIds.length,
	});
	return new Map(
		// SAFETY: adapter.findMany without select returns complete invoices rows.
		(invoices as InvoiceNumberRow[]).map((invoice) => [
			invoice.id,
			invoice.number,
		]),
	);
};

const readReceiptNumbers = async (
	ctx: DomainContext,
	receiptIds: string[],
): Promise<Map<string, string>> => {
	if (receiptIds.length === 0) return new Map();
	const receipts = await ctx.adapter.findMany({
		model: "payment_receipts",
		where: [{ field: "id", value: receiptIds, operator: "in" }],
		limit: receiptIds.length,
	});
	return new Map(
		// SAFETY: adapter.findMany without select returns complete payment_receipts rows.
		(receipts as PaymentReceiptRow[]).map((receipt) => [
			receipt.id,
			receipt.provider_transaction_id,
		]),
	);
};

const creditNoteMetadataSchema = z.object({
	credit_note_id: creditNoteIdSchema,
});

const readCreditNoteNumbers = async (
	ctx: DomainContext,
	creditNoteIds: string[],
): Promise<Map<string, string>> => {
	if (creditNoteIds.length === 0) return new Map();
	const notes = await ctx.adapter.findMany({
		model: "credit_notes",
		where: [
			{
				field: "id",
				value: creditNoteIds.map((id) =>
					id.slice(CREDIT_NOTE_ID_PREFIX.length),
				),
				operator: "in",
			},
		],
		limit: creditNoteIds.length,
	});
	return new Map(
		// SAFETY: adapter.findMany without select returns complete credit_notes rows.
		(notes as CreditNoteRow[]).map((note) => [
			`${CREDIT_NOTE_ID_PREFIX}${note.id}`,
			note.number,
		]),
	);
};

const toCustomerBalanceTransactions = async (
	ctx: DomainContext,
	rows: CustomerBalanceTransactionRow[],
): Promise<CustomerBalanceTransaction[]> => {
	const creditNoteIds = rows.map((row) => {
		const parsed = creditNoteMetadataSchema.safeParse(row.metadata);
		return parsed.success ? parsed.data.credit_note_id : null;
	});
	const [invoiceNumbers, receiptNumbers, creditNoteNumbers] = await Promise.all(
		[
			readInvoiceNumbers(ctx, uniqueIds(rows.map((row) => row.invoice_id))),
			readReceiptNumbers(
				ctx,
				uniqueIds(rows.map((row) => row.payment_receipt_id)),
			),
			readCreditNoteNumbers(ctx, uniqueIds(creditNoteIds)),
		],
	);
	return rows.map((row, index) => ({
		id: `${BALANCE_TRANSACTION_ID_PREFIX}${row.id}`,
		customerId: `${CUSTOMER_ID_PREFIX}${row.customer_id}`,
		type: row.type,
		amount: row.amount,
		endingBalance: Number(row.ending_balance),
		currency: row.currency,
		description: row.description,
		invoiceId: prefixedOrNull(INVOICE_ID_PREFIX, row.invoice_id),
		invoiceNumber:
			row.invoice_id === null
				? null
				: (invoiceNumbers.get(row.invoice_id) ?? null),
		subscriptionId: prefixedOrNull(SUBSCRIPTION_ID_PREFIX, row.subscription_id),
		paymentReceiptId: row.payment_receipt_id,
		receiptNumber:
			row.payment_receipt_id === null
				? null
				: (receiptNumbers.get(row.payment_receipt_id) ?? null),
		paymentIntentId: prefixedOrNull(INTENT_ID_PREFIX, row.payment_intent_id),
		refundId: prefixedOrNull(REFUND_ID_PREFIX, row.refund_id),
		creditNoteId: creditNoteIds[index] ?? null,
		creditNoteNumber: creditNoteNumbers.get(creditNoteIds[index] ?? "") ?? null,
		createdAt: isoFromUnix(unixFromDate(row.created_at)),
	}));
};

export const readCustomerBalanceTransactions = async (
	ctx: DomainContext,
	customerId: string,
	query: CustomerBalanceTransactionListQuery,
): Promise<CustomerBalanceTransactionList> => {
	if (!customerIdSchema.safeParse(customerId).success) {
		throw new StudioDomainError(
			"unknown_customer",
			`"${customerId}" is not a customer id.`,
		);
	}
	const customer = await ctx.internalAdapter.findCustomerById(customerId);
	if (customer === null) {
		throw new StudioDomainError(
			"unknown_customer",
			`no customer "${customerId}" on this instance.`,
		);
	}

	const { direction, backward, bound } = cursorWindow(
		query,
		BALANCE_TRANSACTION_ID_PREFIX,
	);
	const where: DomainWhere[] = [
		{
			field: "customer_id",
			value: customerId.slice(CUSTOMER_ID_PREFIX.length),
		},
	];
	if (bound !== null) where.push(pastBound(direction, bound));
	const rows = await ctx.adapter.findMany({
		model: "customer_balance_transactions",
		where,
		limit: query.limit + 1,
		sortBy: { field: "id", direction },
	});
	const cut = cursorPage(
		// SAFETY: adapter.findMany without select returns complete customer_balance_transactions rows.
		rows as CustomerBalanceTransactionRow[],
		query.limit,
		backward,
	);
	return {
		data: await toCustomerBalanceTransactions(ctx, cut.rows),
		hasMore: cut.hasMore,
	};
};

const INTENT_ID_PREFIX_PATTERN = /^pi_/;

const searchPaymentIntents = async (
	ctx: DomainContext,
	query: PaymentIntentListQuery,
	term: string,
): Promise<PaymentIntentList> => {
	const [customerIds, attempts] = await Promise.all([
		customerIdsMatching(ctx, term),
		ctx.adapter.findMany({
			model: "payment_attempts",
			where: [
				{
					field: "provider_reference",
					value: referenceCases(term),
					operator: "in",
				},
			],
			limit: NAME_MATCH_LIMIT,
		}),
	]);
	const intentIds = new Set(
		attempts.flatMap((row) =>
			row.payment_intent_id === undefined
				? []
				: [row.payment_intent_id.replace(INTENT_ID_PREFIX_PATTERN, "")],
		),
	);
	if (term.startsWith(INTENT_ID_PREFIX)) {
		intentIds.add(term.slice(INTENT_ID_PREFIX.length));
	}

	const or: DomainWhere[] = [];
	if (intentIds.size > 0) {
		or.push({
			field: "id",
			value: [...intentIds],
			operator: "in",
			connector: "OR",
		});
	}
	if (customerIds.length > 0) {
		or.push({
			field: "customer_id",
			value: customerIds,
			operator: "in",
			connector: "OR",
		});
	}
	if (or.length === 0) return { data: [], hasMore: false };
	return readPaymentIntentRows(ctx, query, or);
};

const readPaymentIntentRows = async (
	ctx: DomainContext,
	query: PaymentIntentListQuery,
	or: DomainWhere[],
): Promise<PaymentIntentList> => {
	const { direction, backward, bound } = cursorWindow(query, INTENT_ID_PREFIX);
	const where: DomainWhere[] = whereIn("status", query.status);
	if (query.customer !== undefined) {
		where.push({
			field: "customer_id",
			value: query.customer.slice(CUSTOMER_ID_PREFIX.length),
		});
	}
	if (query.reconciliation === true) {
		where.push({
			field: "reconciliation_required_at",
			value: null,
			operator: "ne",
		});
	}
	if (query.createdBefore !== undefined) {
		where.push({
			field: "created_at",
			value: new Date(query.createdBefore),
			operator: "lt",
		});
	}
	if (bound !== null) where.push(pastBound(direction, bound));

	const rows = await ctx.adapter.findMany({
		model: "payment_intents",
		where: [...where, ...or],
		limit: query.limit + 1,
		sortBy: { field: "id", direction },
	});
	const cut = cursorPage(rows, query.limit, backward);
	const intents = await Promise.all(
		cut.rows.flatMap((row) =>
			row.id === undefined
				? []
				: [
						ctx.internalAdapter.findPaymentIntentById(
							`${INTENT_ID_PREFIX}${row.id}`,
						),
					],
		),
	);
	return {
		data: await paymentIntentListRows(
			ctx,
			intents.filter((intent) => intent !== null),
		),
		hasMore: cut.hasMore,
	};
};

export const readPaymentIntents = async (
	ctx: DomainContext,
	query: PaymentIntentListQuery,
): Promise<PaymentIntentList> => {
	if (query.search !== undefined) {
		return searchPaymentIntents(ctx, query, query.search);
	}
	if (query.createdBefore !== undefined) {
		return readPaymentIntentRows(ctx, query, []);
	}

	const where: PaymentIntentFilter = {};
	if (query.customer !== undefined) where.customer_id = query.customer;
	if (query.status !== undefined) where.status = oneOrMany(query.status);
	if (query.reconciliation === true) where.reconciliation = true;

	const page = await ctx.internalAdapter.listPaymentIntents(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
		query.order,
	);

	return {
		data: await paymentIntentListRows(ctx, page.data),
		hasMore: page.has_more,
	};
};

const findPaymentReceipt = async (
	ctx: DomainContext,
	physicalId: string,
	attempt?: Partial<PaymentAttemptRow>,
): Promise<Partial<PaymentReceiptRow> | undefined> => {
	const where: DomainWhere[] = [
		{ field: "payment_intent_id", value: physicalId },
	];
	if (attempt?.receipt_id)
		where.push({ field: "id", value: attempt.receipt_id });
	else if (attempt?.provider && attempt.network) {
		where.push(
			{ field: "provider", value: attempt.provider },
			{ field: "network", value: attempt.network },
		);
	}
	const [receipt] = await ctx.adapter.findMany({
		model: "payment_receipts",
		where,
		limit: 1,
		sortBy: { field: "created_at", direction: "desc" },
	});
	return receipt;
};

const ATTEMPT_ID_PREFIX = "pat_";

const networkNameOf = (
	registry: DomainPaymentRegistry | undefined,
	provider: string,
	network: string,
): string => registry?.networkMeta?.(provider, network)?.name ?? network;

const attemptRawSchema = z
	.object({
		sender: z.string().nullable().optional(),
		from: z.string().nullable().optional(),
		block_time: z.union([z.number(), z.string()]).nullable().optional(),
		blockTime: z.union([z.number(), z.string()]).nullable().optional(),
		exact_amount: z.string().nullable().optional(),
		tx_hash: z.string().nullable().optional(),
		transaction: z.string().nullable().optional().catch(undefined),
	})
	.passthrough();

const sendTransferActionSchema = z.object({
	type: z.literal("send_transfer"),
	recipient: z.string().min(1),
});

const isoFromUnknownTime = (
	value: number | string | null | undefined,
): string | null => {
	if (value === null || value === undefined) return null;
	if (Number.isFinite(value)) {
		const numeric = Number(value);
		return isoFromUnix(numeric > 1e12 ? Math.floor(numeric / 1000) : numeric);
	}
	const text = String(value);
	const parsed = Date.parse(text);
	return Number.isNaN(parsed) ? text : new Date(parsed).toISOString();
};

const toPaymentAttemptSummary = (
	row: Partial<PaymentAttemptRow>,
	registry: DomainPaymentRegistry,
	latest: SdkPaymentIntentFull["latest_attempt"],
): PaymentAttemptSummary | null => {
	if (row.id === undefined || row.created_at === undefined) return null;
	const id = row.id.startsWith(ATTEMPT_ID_PREFIX)
		? row.id
		: `${ATTEMPT_ID_PREFIX}${row.id}`;
	const phone =
		(latest?.id === id || latest?.id === row.id) &&
		latest.payer?.type === "phone"
			? latest.payer
			: null;
	const provider = row.provider ?? "";
	const network = row.network ?? "";
	const networkName = networkNameOf(registry, provider, network);
	const kind = paymentAttemptKind(row.flow ?? "");
	const transfer = kind === "transfer";
	const raw = transfer ? attemptRawSchema.safeParse(row.raw).data : null;
	const payerMatchesSender: PayerMatchesSender =
		transfer &&
		row.claimed_payer !== null &&
		row.claimed_payer !== undefined &&
		row.claimed_payer.trim() !== ""
			? "claimed"
			: "none";
	const attemptCreatedAt = isoFromUnix(unixFromDate(row.created_at));
	const sender =
		raw?.sender ??
		raw?.from ??
		(transfer && row.payer_type === "address" ? row.payer_identifier : null) ??
		null;
	const blockTime = isoFromUnknownTime(
		raw?.block_time ?? raw?.blockTime ?? null,
	);
	const exactAmount =
		raw?.exact_amount ?? row.asset_amount_received ?? row.asset_amount ?? null;
	const transactionHash = raw?.transaction ?? raw?.tx_hash ?? null;
	const hasDisputeFacts =
		sender !== null ||
		blockTime !== null ||
		payerMatchesSender === "claimed" ||
		(transfer &&
			row.payer_type === "address" &&
			row.asset_amount_received !== null &&
			row.asset_amount_received !== undefined &&
			row.asset_amount_received !== "0");
	const disputeFacts: PaymentAttemptDisputeFacts | null = hasDisputeFacts
		? {
				sender,
				blockTime,
				attemptCreatedAt,
				exactAmount,
				assetSymbol: row.asset_symbol ?? null,
				currency: row.currency ?? "",
				amount: Number(row.amount ?? 0),
				transactionHash,
			}
		: null;
	const meta = transfer ? registry.networkMeta?.(provider, network) : null;
	const txRef =
		transactionHash ?? row.provider_reference ?? row.reference ?? null;
	const template = meta?.explorerTxTemplate;
	const explorerUrl =
		transactionHash && template?.includes("{tx}")
			? (z
					.url({ protocol: /^https$/ })
					.safeParse(
						template.replaceAll("{tx}", encodeURIComponent(transactionHash)),
					).data ?? null)
			: null;
	return {
		id,
		provider,
		providerReference: row.provider_reference ?? null,
		network,
		networkName,
		flow: row.flow ?? "",
		status: row.status ?? "",
		amount: Number(row.amount ?? 0),
		currency: row.currency ?? "",
		assetId: row.asset_id ?? null,
		assetSymbol: row.asset_symbol ?? null,
		assetDecimals: row.asset_decimals ?? null,
		assetAmount: row.asset_amount ?? null,
		assetAmountReceived: row.asset_amount_received ?? null,
		payer:
			transfer && row.payer_identifier && row.payer_type === "address"
				? {
						type: row.payer_type,
						display: row.payer_identifier,
					}
				: phone,
		receivingAddress: transfer
			? (sendTransferActionSchema.safeParse(row.next_action).data?.recipient ??
				null)
			: null,
		payerMatchesSender,
		disputeFacts,
		transactionHash,
		paymentLine:
			txRef !== null
				? {
						text:
							kind === "checkout" ? txRef : `${networkName} ${txRef}`.trim(),
						explorerUrl,
					}
				: null,
		error: paymentErrorOf(row.last_error, () =>
			paymentErrorSource(registry, { provider, network }),
		),
		receiptId: row.receipt_id ?? null,
		expiresAt: dateOrNull(row.expires_at ?? null),
		createdAt: attemptCreatedAt,
		updatedAt: dateOrNull(row.updated_at ?? null),
	};
};

const readIntentAttempts = async (ctx: DomainContext, id: string) => {
	const recent = (limit: number, status?: string) => {
		const where: DomainWhere[] = [{ field: "payment_intent_id", value: id }];
		if (status) where.push({ field: "status", value: status });
		return ctx.adapter.findMany({
			model: "payment_attempts",
			where,
			limit,
			sortBy: { field: "created_at", direction: "desc" },
		});
	};
	const rows = await recent(DETAIL_RELATED_LIMIT + 1);
	const attemptsTruncated = rows.length > DETAIL_RELATED_LIMIT;
	const attemptRows = rows.slice(0, DETAIL_RELATED_LIMIT).reverse();
	const settled = settledAttempt(attemptRows);
	if (attemptsTruncated && settled?.status !== "SUCCEEDED") {
		const [success] = await recent(1, "SUCCEEDED");
		const earlier =
			success ??
			(!settled ? (await recent(1, "SUCCEEDED_LATE"))[0] : undefined);
		if (earlier) {
			attemptRows.shift();
			attemptRows.unshift(earlier);
		}
	}
	return { attemptRows, attemptsTruncated };
};

export const readPaymentIntentDetail = async (
	ctx: DomainContext,
	intentId: string,
): Promise<PaymentIntentDetail> => {
	if (!paymentIntentIdSchema.safeParse(intentId).success) {
		throw new StudioDomainError(
			"unknown_payment_intent",
			`"${intentId}" is not a payment intent id.`,
		);
	}

	const intent = await ctx.internalAdapter.findPaymentIntentById(intentId);
	if (intent === null) {
		throw new StudioDomainError(
			"unknown_payment_intent",
			`no payment intent "${intentId}" on this instance.`,
		);
	}

	const physicalId = intent.id.slice(INTENT_ID_PREFIX.length);
	const [
		events,
		transactions,
		refunds,
		callbackRows,
		{ attemptRows, attemptsTruncated },
	] = await Promise.all([
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "payment_intent",
			object_id: physicalId,
		}),
		ctx.internalAdapter.findTransactionsByPaymentIntent(physicalId),
		ctx.internalAdapter.findRefundsByPaymentIntent(physicalId),
		ctx.adapter.findMany({
			model: "provider_callbacks",
			where: [{ field: "payment_intent_id", value: physicalId }],
			limit: DETAIL_RELATED_LIMIT,
			sortBy: { field: "id", direction: "desc" },
		}),
		readIntentAttempts(ctx, physicalId),
	]);
	const selected = settledAttempt(attemptRows) ?? attemptRows.at(-1);
	const prompt =
		paymentAttemptKind(selected?.flow ?? "") === "prompt"
			? promptMetadataSchema.safeParse(selected?.raw).data
			: undefined;
	const newestTransactions = [...transactions]
		.sort((a, b) => b.created_at - a.created_at)
		.slice(0, DETAIL_RELATED_LIMIT);
	const [[summary], transactionSummaries, invoice, [session], receipt] =
		await Promise.all([
			toPaymentIntentSummaries(ctx, [intent]),
			toTransactionSummaries(ctx, newestTransactions),
			intent.invoice_id === null
				? null
				: ctx.internalAdapter.findInvoiceById(
						intent.invoice_id.slice(INVOICE_ID_PREFIX.length),
					),
			ctx.adapter.findMany({
				model: "checkout_sessions",
				where: [{ field: "payment_intent_id", value: physicalId }],
				limit: 1,
			}),
			findPaymentReceipt(ctx, physicalId, selected),
		]);
	if (summary === undefined) {
		throw new Error("a payment intent mapped to no summary");
	}

	const lastError =
		intent.last_error ?? intent.latest_attempt?.last_error ?? null;
	const provider = intent.provider ?? intent.latest_attempt?.network ?? "";
	const attempts = attemptRows
		.map((row) =>
			toPaymentAttemptSummary(row, ctx.paymentRegistry, intent.latest_attempt),
		)
		.filter((attempt): attempt is PaymentAttemptSummary => attempt !== null);
	const shownRefunds = [...refunds]
		.sort((a, b) => b.created_at - a.created_at)
		.slice(0, DETAIL_RELATED_LIMIT);
	const refundTarget = await refundTargetOf(
		ctx,
		intent,
		settledAttempt(attemptRows),
		refunds,
		receipt,
	);
	const destinations = await refundDestinationsOf(
		ctx,
		shownRefunds.map((refund) => refund.id),
	);
	return {
		intent: {
			...summary,
			supportsRefunds: refundTarget !== null,
			reconciliation: reconciliationOf(intent.provider_metadata),
			providerTransactionId:
				receipt?.provider_transaction_id ??
				intent.provider_transaction_id ??
				null,
			providerMetadata: intent.provider_metadata ?? prompt ?? null,
			idempotencyKey: intent.idempotency_key,
			lastError,
			error: paymentErrorOf(lastError, () =>
				paymentErrorSource(ctx.paymentRegistry, {
					provider,
					network: intent.latest_attempt?.network,
				}),
			),
			metadata: intent.metadata,
			completedAt:
				intent.completed_at === null ? null : isoFromUnix(intent.completed_at),
			canceledAt:
				intent.canceled_at === null ? null : isoFromUnix(intent.canceled_at),
			// SAFETY: persisted payment intents always have a unix timestamp updated_at.
			updatedAt: isoFromUnix(intent.updated_at as number),
		},
		attempts,
		attemptsTruncated,
		events: events.data.map(toEventSummary),
		transactions: transactionSummaries,
		refunds: shownRefunds.map((refund) =>
			toRefundSummary(refund, ctx.paymentRegistry, destinations),
		),
		refundTarget,
		paybillReceiptId: receipt?.id ?? null,
		// SAFETY: adapter.findMany without select returns complete provider_callbacks rows.
		callbacks: (callbackRows as ProviderCallbackRow[]).map(
			toProviderCallbackSummary,
		),
		invoice:
			invoice === null
				? null
				: { status: invoice.status, paidAt: isoOrNull(invoice.paid_at) },
		checkoutSessionId:
			session?.id === undefined
				? null
				: `${CHECKOUT_SESSION_ID_PREFIX}${session.id}`,
	};
};

export const readRefundDetail = async (
	ctx: DomainContext,
	refundId: string,
): Promise<RefundDetail> => {
	if (!refundIdSchema.safeParse(refundId).success) {
		throw new StudioDomainError(
			"unknown_refund",
			`"${refundId}" is not a refund id.`,
		);
	}
	const physicalId = refundId.slice(REFUND_ID_PREFIX.length);
	const [found] = await ctx.adapter.findMany({
		model: "refunds",
		where: [{ field: "id", value: physicalId }],
		limit: 1,
	});
	if (found === undefined) {
		throw new StudioDomainError(
			"unknown_refund",
			`no refund "${refundId}" on this instance.`,
		);
	}
	// SAFETY: adapter.findMany without select returns complete refunds rows.
	const row = found as RefundRow;
	const customerId = `${CUSTOMER_ID_PREFIX}${row.customer_id}`;
	const [names, events, callbackRows, approvalId, paidAttempt] =
		await Promise.all([
			readCustomerNames(ctx, [customerId]),
			ctx.internalAdapter.listEvents(
				DETAIL_RELATED_LIMIT,
				undefined,
				undefined,
				{
					object_type: "refund",
					object_id: physicalId,
				},
			),
			ctx.adapter.findMany({
				model: "provider_callbacks",
				where: [{ field: "refund_id", value: physicalId }],
				limit: DETAIL_RELATED_LIMIT,
				sortBy: { field: "id", direction: "desc" },
			}),
			row.transfer_status === "awaiting_approval"
				? pendingRefundApprovalId(ctx, refundId)
				: null,
			(row.network == null && row.transfer_status != null) ||
			hasConfiguredRefund(row.provider_metadata)
				? readIntentAttempts(ctx, row.payment_intent_id).then(
						({ attemptRows }) => {
							const settled = settledAttempt(attemptRows);
							return settled?.provider === row.provider ? settled : undefined;
						},
					)
				: undefined,
		]);
	const paidNetwork = row.network ?? paidAttempt?.network ?? null;
	const channel = refundChannel(
		await checkoutChannels(ctx, [paidAttempt]),
		paidAttempt,
		true,
	);
	const testClockId =
		row.test_clock_id === null
			? null
			: `${CLOCK_ID_PREFIX}${row.test_clock_id}`;
	const description = refundDescription(
		ctx.paymentRegistry,
		row.provider,
		testClockId,
	);
	const registered = registeredRefund(
		ctx,
		row.provider,
		paidNetwork,
		row.currency,
		!!testClockId,
		paidAttempt?.flow,
		channel,
	);
	const network = registered?.network ?? paidNetwork;
	const supportedMode =
		registered !== undefined
			? registered &&
				hasConfiguredRefund(row.provider_metadata) &&
				row.amount % registered.step === 0
				? "provider"
				: null
			: description?.refunds === "provider" &&
				  (!network || description.networks.some((n) => n.id === network))
				? "provider"
				: description?.refunds === "recorded" &&
					  network &&
					  ctx.paymentRegistry.router?.().byNetwork(network)?.adapter.id ===
							row.provider
					? "recorded"
					: null;
	return {
		refund: {
			id: refundId,
			paymentIntentId: `${INTENT_ID_PREFIX}${row.payment_intent_id}`,
			provider: row.provider,
			supportedMode,
			mode: refundModeOf(
				row.reason,
				row.provider_metadata,
				row.transfer_status,
			),
			status: row.status,
			sendStatus: refundSendStatusOf(
				row.send_status,
				row.last_error,
				row.status,
			),
			reference: row.reference ?? refundMetadataReferenceOf(row.metadata),
			amount: Number(row.amount),
			currency: row.currency,
			reason: row.reason,
			error: paymentErrorOf(row.last_error, () =>
				paymentErrorSource(ctx.paymentRegistry, {
					provider: row.provider,
				}),
			),
			review: refundReviewOf(row.provider_metadata),
			transferStatus: row.transfer_status ?? null,
			destination: refundDestinationOf(row) ?? row.destination ?? null,
			createdAt: isoFromUnix(unixFromDate(row.created_at)),
			customerId,
			customerName: names.get(customerId) ?? null,
			transactionId: prefixedOrNull(TRANSACTION_ID_PREFIX, row.transaction_id),
			fromBalance: row.from_balance,
			providerReference: row.provider_reference,
			providerMetadata: publicProviderMetadata(row.provider_metadata),
			idempotencyKey: row.idempotency_key,
			description: row.description,
			metadata: row.metadata ?? null,
			testClockId,
			succeededAt: dateOrNull(row.succeeded_at),
			failedAt: dateOrNull(row.failed_at),
			canceledAt: dateOrNull(row.canceled_at),
			updatedAt: isoFromUnix(unixFromDate(row.updated_at)),
			network,
			destinationOverride: row.destination_override ?? false,
			sourceOverride: row.source_override ?? false,
			sentFrom: row.sent_from ?? null,
			providerReceipt: row.provider_receipt ?? null,
			reviewRequiredAt: dateOrNull(row.review_required_at ?? null),
			reviewReason: row.review_reason ?? null,
			screeningResult:
				refundScreeningResultSchema.safeParse(row.screening_result).data ??
				null,
			screenedAt: dateOrNull(row.screened_at ?? null),
			transferFailsAt: refundTransferFailsAt(row),
			errorField:
				z
					.object({ details: z.object({ field: z.string() }) })
					.safeParse(row.last_error).data?.details.field ?? null,
			approvalId,
		},
		events: events.data.map(toEventSummary),
		// SAFETY: adapter.findMany without select returns complete provider_callbacks rows.
		callbacks: (callbackRows as ProviderCallbackRow[]).map(
			toProviderCallbackSummary,
		),
	};
};

export const readTransactions = async (
	ctx: DomainContext,
	query: TransactionListQuery,
): Promise<TransactionList> => {
	const where: TransactionFilter = {};
	if (query.customer !== undefined) where.customer_id = query.customer;
	if (query.status !== undefined) where.status = oneOrMany(query.status);
	if (query.type !== undefined) where.type = oneOrMany(query.type);

	const page = await ctx.internalAdapter.listTransactions(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
		query.order,
	);

	return {
		data: await toTransactionSummaries(ctx, page.data),
		hasMore: page.has_more,
	};
};

export const readTransactionDetail = async (
	ctx: DomainContext,
	transactionId: string,
): Promise<TransactionDetail> => {
	if (!transactionIdSchema.safeParse(transactionId).success) {
		throw new StudioDomainError(
			"unknown_transaction",
			`"${transactionId}" is not a transaction id.`,
		);
	}

	const transaction =
		await ctx.internalAdapter.findTransactionById(transactionId);
	if (transaction === null) {
		throw new StudioDomainError(
			"unknown_transaction",
			`no transaction "${transactionId}" on this instance.`,
		);
	}

	const physicalId = transaction.id.slice(TRANSACTION_ID_PREFIX.length);
	const [rows, [summary]] = await Promise.all([
		ctx.adapter.findMany({
			model: "ledger_entries",
			where: [{ field: "transaction_id", value: physicalId }],
			sortBy: { field: "entry_group_id", direction: "asc" },
		}),
		toTransactionSummaries(ctx, [transaction]),
	]);
	if (summary === undefined) {
		throw new Error("a transaction mapped to no summary");
	}
	// SAFETY: adapter.findMany without select returns complete ledger_entries rows.
	const ledger = rows as LedgerEntryRow[];

	return {
		transaction: {
			...summary,
			providerMetadata: transaction.provider_metadata,
			metadata: transaction.metadata,
			// SAFETY: persisted transactions always have a unix timestamp updated_at.
			updatedAt: isoFromUnix(transaction.updated_at as number),
		},
		ledger: ledger.map(toLedgerEntry),
		paybillReceiptId: summary.receiptId,
	};
};

const UNLINKED_RECEIPT: DomainWhere[] = [
	{ field: "matched_invoice_id", value: null },
	{ field: "payment_intent_id", value: null },
];

const INTENT_ONLY_RECEIPT: DomainWhere[] = [
	{ field: "matched_invoice_id", value: null },
	{ field: "payment_intent_id", value: null, operator: "ne" },
];

const RECEIPT_MATCH_WHERE: Record<ReceiptMatch, DomainWhere[]> = {
	matched: [{ field: "matched_invoice_id", value: null, operator: "ne" }],
	credited: INTENT_ONLY_RECEIPT,
	claimed: INTENT_ONLY_RECEIPT,
	unmatched: UNLINKED_RECEIPT,
	unverified: UNLINKED_RECEIPT,
	held: [{ field: "status", value: "HELD" }],
	needs_review: [{ field: "status", value: "NEEDS_REVIEW" }],
	ignored: [{ field: "status", value: "IGNORED" }],
};

const balanceFundingMetadataSchema = z.object({
	kind: z.literal("balance_funding"),
});

const receiptVerificationSchema = z.object({ verification: z.unknown() });

const isUnverifiedReceipt = (row: Pick<PaymentReceiptRow, "raw">): boolean => {
	const parsed = receiptVerificationSchema.safeParse(row.raw);
	return parsed.success && Boolean(parsed.data.verification);
};

const receiptMatchOf = (
	row: Pick<
		PaymentReceiptRow,
		"matched_invoice_id" | "payment_intent_id" | "raw" | "status"
	>,
	fundingIntentIds: ReadonlySet<string>,
): ReceiptMatch => {
	if (row.matched_invoice_id !== null) return "matched";
	if (row.payment_intent_id !== null) {
		return fundingIntentIds.has(row.payment_intent_id) ? "credited" : "claimed";
	}
	if (isUnverifiedReceipt(row)) return "unverified";
	if (row.status === "HELD") return "held";
	if (row.status === "IGNORED") return "ignored";
	if (row.status === "NEEDS_REVIEW") return "needs_review";
	return "unmatched";
};

export const readFundingIntentIds = async (
	ctx: DomainContext,
	rows: ReadonlyArray<PaymentReceiptRow>,
): Promise<Set<string>> => {
	const intentIds = uniqueIds(
		rows.map((row) =>
			row.matched_invoice_id === null ? row.payment_intent_id : null,
		),
	);
	if (intentIds.length === 0) return new Set();
	const intents = await ctx.adapter.findMany({
		model: "payment_intents",
		where: [{ field: "id", value: intentIds, operator: "in" }],
		limit: intentIds.length,
	});
	return new Set(
		// SAFETY: adapter.findMany without select returns complete payment_intents rows.
		(intents as ReceiptIntentRow[]).flatMap((intent) =>
			balanceFundingMetadataSchema.safeParse(intent.metadata).success
				? [intent.id]
				: [],
		),
	);
};

const blankToNull = (value: string | null): string | null =>
	value === null || value.trim() === "" ? null : value;

const receiptPayerName = (row: PaymentReceiptRow): string | null => {
	const name = [
		row.payer_first_name,
		row.payer_middle_name,
		row.payer_last_name,
	]
		.flatMap((part) => {
			const trimmed = part?.trim() ?? "";
			return trimmed === "" ? [] : [trimmed];
		})
		.join(" ");
	return name === "" ? null : name;
};

const receiptMatchesTerm = (row: PaymentReceiptRow, term: string): boolean =>
	term
		.toLowerCase()
		.split(/\s+/)
		.filter((word) => word !== "")
		.every((word) => {
			const phoneWord = word.startsWith("+") ? word.slice(1) : word;
			return (
				includesTerm(row.provider_transaction_id, word) ||
				includesTerm(row.payment_reference, word) ||
				includesTerm(row.payer_phone_number, phoneWord) ||
				includesTerm(row.normalized_payer_phone_number, phoneWord) ||
				includesTerm(row.payer_first_name, word) ||
				includesTerm(row.payer_middle_name, word) ||
				includesTerm(row.payer_last_name, word)
			);
		});

const receiptSearchClauses = (term: string): DomainWhere[] => {
	const lead = term
		.trim()
		.split(/\s+/)
		.reduce((longest, word) => (word.length > longest.length ? word : longest));
	const pattern = caseFoldedPattern(lead);
	const phonePattern = caseFoldedPattern(
		lead.startsWith("+") ? lead.slice(1) : lead,
	);
	return [
		{ field: "provider_transaction_id", value: pattern },
		{ field: "payment_reference", value: pattern },
		{ field: "payer_phone_number", value: phonePattern },
		{ field: "normalized_payer_phone_number", value: phonePattern },
		{ field: "payer_first_name", value: pattern },
		{ field: "payer_middle_name", value: pattern },
		{ field: "payer_last_name", value: pattern },
	].map((clause) => ({
		...clause,
		operator: "contains" as const,
		connector: "OR" as const,
	}));
};

type ReceiptLinks = Pick<
	ReceiptSummary,
	| "customerId"
	| "customerName"
	| "matchReason"
	| "unappliedAmount"
	| "callbackId"
>;

const NO_RECEIPT_LINKS: ReceiptLinks = {
	customerId: null,
	customerName: null,
	matchReason: null,
	unappliedAmount: 0,
	callbackId: null,
};

type ReceiptOwnerRow = { id: string; customer_id: string };
type ReceiptReferenceRow = { number: string | null };
type ReceiptSurplusRow = { payment_receipt_id: string | null; amount: number };

const receiptMatchReasonOf = (
	row: PaymentReceiptRow,
	match: ReceiptMatch,
	invoiceNumbers: ReadonlySet<string>,
): ReceiptMatchReason | null => {
	if (match === "unverified") return "unverified";
	if (match !== "unmatched") return null;
	return invoiceNumbers.has(row.payment_reference)
		? "invoice_not_applied"
		: "unknown_account";
};

const readReceiptLinks = async (
	ctx: DomainContext,
	rows: PaymentReceiptRow[],
	fundingIntentIds: ReadonlySet<string>,
): Promise<Map<string, ReceiptLinks>> => {
	const invoiceIds = uniqueIds(rows.map((row) => row.matched_invoice_id));
	const intentIds = uniqueIds(
		rows.map((row) =>
			row.matched_invoice_id === null ? row.payment_intent_id : null,
		),
	);
	const references = uniqueIds(
		rows.map((row) =>
			row.matched_invoice_id === null && row.payment_intent_id === null
				? row.payment_reference
				: null,
		),
	);
	const receiptIds = rows.map((row) => row.id);
	// SAFETY: adapter.findMany without select returns complete invoices, payment_intents, and customer_balance_transactions rows.
	const [invoices, intents, referenced, surplus, callbackIds] =
		await Promise.all([
			invoiceIds.length === 0
				? []
				: (ctx.adapter.findMany({
						model: "invoices",
						where: [{ field: "id", value: invoiceIds, operator: "in" }],
						limit: invoiceIds.length,
					}) as Promise<ReceiptOwnerRow[]>),
			intentIds.length === 0
				? []
				: (ctx.adapter.findMany({
						model: "payment_intents",
						where: [{ field: "id", value: intentIds, operator: "in" }],
						limit: intentIds.length,
					}) as Promise<ReceiptOwnerRow[]>),
			references.length === 0
				? []
				: (ctx.adapter.findMany({
						model: "invoices",
						where: [{ field: "number", value: references, operator: "in" }],
						limit: references.length,
					}) as Promise<ReceiptReferenceRow[]>),
			receiptIds.length === 0
				? []
				: (ctx.adapter.findMany({
						model: "customer_balance_transactions",
						where: [
							{
								field: "payment_receipt_id",
								value: receiptIds,
								operator: "in",
							},
							{ field: "type", value: "PAYMENT_RECEIPT" },
						],
						limit: receiptIds.length * CALLBACK_SCAN_PER_RECORD,
					}) as Promise<ReceiptSurplusRow[]>),
			latestCallbackIds(ctx, "payment_receipt_id", receiptIds),
		]);
	const ownerIds = new Map<string, string>();
	for (const owner of [...invoices, ...intents]) {
		ownerIds.set(owner.id, `${CUSTOMER_ID_PREFIX}${owner.customer_id}`);
	}
	const names = await readCustomerNames(ctx, [...new Set(ownerIds.values())]);
	const knownNumbers = new Set(
		referenced.flatMap((invoice) =>
			invoice.number === null ? [] : [invoice.number],
		),
	);
	const surplusByReceipt = new Map<string, number>();
	for (const entry of surplus) {
		if (entry.payment_receipt_id === null) continue;
		surplusByReceipt.set(
			entry.payment_receipt_id,
			(surplusByReceipt.get(entry.payment_receipt_id) ?? 0) +
				Math.abs(entry.amount),
		);
	}
	return new Map(
		rows.map((row) => {
			const match = receiptMatchOf(row, fundingIntentIds);
			const ownerKey = row.matched_invoice_id ?? row.payment_intent_id;
			const customerId =
				ownerKey === null ? null : (ownerIds.get(ownerKey) ?? null);
			const unapplied =
				match === "unmatched" || match === "unverified"
					? row.amount
					: match === "matched"
						? (surplusByReceipt.get(row.id) ?? 0)
						: 0;
			return [
				row.id,
				{
					customerId,
					customerName:
						customerId === null ? null : (names.get(customerId) ?? null),
					matchReason: receiptMatchReasonOf(row, match, knownNumbers),
					unappliedAmount: unapplied,
					callbackId: callbackIds.get(row.id) ?? null,
				},
			];
		}),
	);
};

const receiptAssetOf = (
	row: PaymentReceiptRow,
	registry?: DomainPaymentRegistry,
): { readonly symbol: string; readonly decimals: number } | null => {
	const assetId = row.asset_id ?? null;
	if (
		assetId === null ||
		registry?.adapter === undefined ||
		registry.has?.(row.provider) !== true
	) {
		return null;
	}
	const network = row.network ?? "";
	return (
		registry
			.adapter(row.provider)
			.describe()
			.networks.filter(
				(candidate) => network === "" || candidate.id === network,
			)
			.flatMap((candidate) => candidate.assets)
			.find((asset) => asset.id === assetId) ?? null
	);
};

const toReceiptSummary = (
	row: PaymentReceiptRow,
	invoiceNumber: string | null,
	fundingIntentIds: ReadonlySet<string>,
	links: ReceiptLinks,
	registry?: DomainPaymentRegistry,
): ReceiptSummary => {
	const match = receiptMatchOf(row, fundingIntentIds);
	const asset = receiptAssetOf(row, registry);
	const network = row.network ?? "";
	const networkName =
		network === ""
			? row.provider
			: networkNameOf(registry, row.provider, network);
	const payerPhone = row.payer_is_masked
		? redactMaskedPayerPhone(row.payer_phone_number)
		: row.payer_phone_number;
	const payerDisplay =
		row.payer_identifier ?? (payerPhone !== "" ? payerPhone : null);
	const meta =
		network === ""
			? null
			: (registry?.networkMeta?.(row.provider, network) ?? null);
	const explorerUrl =
		meta?.explorerTxTemplate && row.provider_transaction_id
			? meta.explorerTxTemplate.replace("{tx}", row.provider_transaction_id)
			: null;
	const screeningCore = extractReceiptScreening({
		review_reason: row.review_reason ?? null,
		raw: row.raw,
	});
	const screening: ReceiptScreening | null =
		screeningCore === null
			? null
			: {
					status: screeningCore.status,
					reason: screeningCore.reason,
					provider: screeningCore.provider,
					checkedAt:
						screeningCore.checked_at === null
							? null
							: isoFromUnix(screeningCore.checked_at),
				};
	return {
		...links,
		id: row.id,
		status: row.status ?? match,
		match,
		provider: row.provider,
		network,
		networkName,
		receiptNumber: row.provider_transaction_id,
		accountReference: row.payment_reference,
		amount: row.amount,
		currency: row.currency,
		assetId: row.asset_id ?? null,
		assetAmount: row.asset_amount ?? null,
		assetSymbol: asset?.symbol ?? null,
		assetDecimals: asset?.decimals ?? null,
		reviewReason: row.review_reason ?? null,
		payer:
			payerDisplay === null
				? null
				: { type: row.payer_type ?? "phone", display: payerDisplay },
		payerIdentifier:
			row.payer_identifier ??
			row.normalized_payer_phone_number ??
			(payerPhone !== "" ? payerPhone : null),
		screening,
		paymentLine: {
			text: `${networkName} ${row.provider_transaction_id}`.trim(),
			explorerUrl,
		},
		payerName: receiptPayerName(row),
		payerPhone,
		payerPhoneMasked: row.payer_is_masked,
		paybill: row.account,
		account: row.account,
		invoiceId:
			row.matched_invoice_id === null
				? null
				: `${INVOICE_ID_PREFIX}${row.matched_invoice_id}`,
		invoiceNumber,
		paymentIntentId:
			row.payment_intent_id === null
				? null
				: `${INTENT_ID_PREFIX}${row.payment_intent_id}`,
		transactionId:
			row.transaction_record_id === null
				? null
				: `${TRANSACTION_ID_PREFIX}${row.transaction_record_id}`,
		occurredAt: isoFromUnix(unixFromDate(row.occurred_at)),
		receivedAt: isoFromUnix(unixFromDate(row.occurred_at)),
		createdAt: isoFromUnix(unixFromDate(row.created_at)),
	};
};

export const toReceiptSummaries = async (
	ctx: DomainContext,
	rows: PaymentReceiptRow[],
	fundingIntentIds: ReadonlySet<string>,
): Promise<ReceiptSummary[]> => {
	const [numbers, links] = await Promise.all([
		readInvoiceNumbers(
			ctx,
			uniqueIds(rows.map((row) => row.matched_invoice_id)),
		),
		readReceiptLinks(ctx, rows, fundingIntentIds),
	]);
	return rows.map((row) =>
		toReceiptSummary(
			row,
			row.matched_invoice_id === null
				? null
				: (numbers.get(row.matched_invoice_id) ?? null),
			fundingIntentIds,
			links.get(row.id) ?? NO_RECEIPT_LINKS,
			ctx.paymentRegistry,
		),
	);
};

const RECEIPT_CANDIDATE_SCAN_LIMIT = 200;
const RECEIPT_SUGGESTED_LIMIT = 5;
const RECEIPT_SUGGESTED_LATE_MS = 7 * 86_400_000;
const RECEIPT_SUGGESTED_SHORT_MAX_MAJOR = 50n;

const LIVE_RECEIPT_ATTEMPT_STATUSES = new Set([
	"STARTED",
	"PENDING",
	"OUTCOME_UNKNOWN",
]);
const RELEASED_RECEIPT_ATTEMPT_STATUSES = new Set(["FAILED", "SUPERSEDED"]);

const bigintSchema = z.bigint();
const safeIntegerSchema = z.number().int().safe();
const stringSchema = z.string();
const integerTextSchema = z.string().regex(/^-?\d+$/);

const parseBigIntSafe = (
	value: bigint | number | string | null | undefined,
): bigint => {
	const asBig = bigintSchema.safeParse(value);
	if (asBig.success) return asBig.data;
	const asInt = safeIntegerSchema.safeParse(value);
	if (asInt.success) return BigInt(asInt.data);
	const asStr = stringSchema.safeParse(value);
	if (asStr.success) {
		const trimmed = asStr.data.trim();
		if (integerTextSchema.safeParse(trimmed).success) {
			return BigInt(trimmed);
		}
	}
	return 0n;
};

const canonicalPayer = (
	registry: DomainPaymentRegistry,
	network: string,
	value: string,
): string | null => {
	const collect = registry.router?.().byNetwork(network)?.adapter.collect;
	if (collect !== undefined) return collect.normalizePayer(network, value);
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed.toLowerCase();
};

const candidateShortfall = (
	attempt: Partial<PaymentAttemptRow>,
	receiptUnits: bigint,
): bigint => {
	const attemptUnits = parseBigIntSafe(attempt.asset_amount);
	const offsetUnits = parseBigIntSafe(attempt.asset_offset);
	const receivedUnits = parseBigIntSafe(attempt.asset_amount_received);
	const expectedUnits =
		attemptUnits > offsetUnits ? attemptUnits - offsetUnits : attemptUnits;
	const remainingExpected =
		expectedUnits > receivedUnits ? expectedUnits - receivedUnits : 0n;
	if (remainingExpected > receiptUnits) return remainingExpected - receiptUnits;
	const remainingReserved =
		attemptUnits > receivedUnits ? attemptUnits - receivedUnits : 0n;
	return remainingReserved > receiptUnits
		? remainingReserved - receiptUnits
		: 0n;
};

const candidatePayerClaim = (
	registry: DomainPaymentRegistry,
	attempt: Partial<PaymentAttemptRow>,
	receipt: PaymentReceiptRow,
): PayerMatchesSender => {
	if (!attempt.claimed_payer || !receipt.payer_identifier) return "none";
	const network = receipt.network ?? "";
	const claim = canonicalPayer(
		registry,
		attempt.network ?? network,
		attempt.claimed_payer,
	);
	const sender = canonicalPayer(registry, network, receipt.payer_identifier);
	return claim !== null && claim === sender ? "claimed" : "none";
};

const readReceiptReviewExtras = async (
	ctx: DomainContext,
	row: PaymentReceiptRow,
): Promise<{
	hintingAttempts: ReceiptCandidateAttempt[];
	suggestedMatches: ReceiptSuggestedMatches;
	resolution: ReceiptResolution | null;
	canReassignCredit: boolean;
	unresolvedOver7Days: boolean;
}> => {
	const unresolvedOver7Days = isReceiptUnresolvedOver7Days({
		status: row.status ?? "UNMATCHED",
		occurred_at: row.occurred_at,
	});
	const coreResolution = extractReceiptResolution(row);
	let resolution: ReceiptResolution | null = null;
	if (coreResolution !== null) {
		resolution = {
			action: coreResolution.action,
			actor: coreResolution.actor,
			note: coreResolution.note,
			resolvedAt: isoFromUnix(coreResolution.resolved_at),
			paymentAttemptId: coreResolution.payment_attempt_id,
			customerId: coreResolution.customer_id,
		};
		if (coreResolution.override_screening !== undefined) {
			resolution.overrideScreening = coreResolution.override_screening;
		}
		if (coreResolution.confirm_competing_hints !== undefined) {
			resolution.confirmCompetingHints = coreResolution.confirm_competing_hints;
		}
		if (coreResolution.transfer_predates_attempt !== undefined) {
			resolution.transferPredatesAttempt =
				coreResolution.transfer_predates_attempt;
		}
	}

	const network = row.network ?? "";
	const refs = receiptHintReferences({
		provider_transaction_id: row.provider_transaction_id,
		external_reference: row.external_reference,
		raw: row.raw,
	});
	const emptyAttempts = (): Array<Partial<PaymentAttemptRow>> => [];
	const [hintCandidateRows, openCandidateRows, allocationRows] =
		await Promise.all([
			refs.size === 0 || network === ""
				? Promise.resolve(emptyAttempts())
				: ctx.adapter
						.findMany({
							model: "payment_attempts",
							where: [
								{ field: "provider", value: row.provider },
								{ field: "network", value: network },
								{ field: "hint_reference", value: null, operator: "ne" },
							],
							limit: RECEIPT_CANDIDATE_SCAN_LIMIT,
						})
						.catch(emptyAttempts),
			network === "" || !row.asset_id
				? Promise.resolve(emptyAttempts())
				: ctx.adapter
						.findMany({
							model: "payment_attempts",
							where: [
								{ field: "provider", value: row.provider },
								{ field: "network", value: network },
								{ field: "asset_id", value: row.asset_id },
								{
									field: "status",
									value: [
										...LIVE_RECEIPT_ATTEMPT_STATUSES,
										...RELEASED_RECEIPT_ATTEMPT_STATUSES,
									],
									operator: "in",
								},
							],
							limit: RECEIPT_CANDIDATE_SCAN_LIMIT,
						})
						.catch(emptyAttempts),
			row.status === "SETTLED"
				? ctx.adapter
						.findMany({
							model: "payment_receipt_allocations",
							where: [{ field: "receipt_id", value: row.id }],
							limit: 20,
						})
						.catch(() => [])
				: Promise.resolve([]),
		]);

	const matchedHints = hintCandidateRows.filter((attempt) => {
		const hint = attempt.hint_reference?.trim().toLowerCase();
		if (!hint) return false;
		if (refs.has(hint)) return true;
		const colonIdx = hint.indexOf(":");
		return colonIdx > 0 && refs.has(hint.slice(0, colonIdx).trim());
	});

	const allAttempts = [...matchedHints, ...openCandidateRows];
	const intentIds = uniqueIds(
		allAttempts.map((attempt) => attempt.payment_intent_id ?? null),
	);
	const allocationIntentIds = uniqueIds(
		allocationRows.map((alloc) => alloc.payment_intent_id ?? null),
	);
	const lookupIntentIds = uniqueIds([...intentIds, ...allocationIntentIds]);
	const intents =
		lookupIntentIds.length === 0
			? []
			: await ctx.adapter
					.findMany({
						model: "payment_intents",
						where: [{ field: "id", value: lookupIntentIds, operator: "in" }],
						limit: lookupIntentIds.length,
					})
					.catch(() => []);
	type IntentMetaRow = {
		id: string;
		status?: string;
		customer_id?: string | null;
		invoice_id?: string | null;
		metadata?: unknown;
	};
	const intentById = new Map<string, IntentMetaRow>();
	for (const intent of intents) {
		if (intent.id !== undefined) {
			intentById.set(intent.id, { ...intent, id: intent.id });
		}
	}

	const customerIds = uniqueIds(
		[...intentById.values()].map((intent) =>
			intent.customer_id ? `${CUSTOMER_ID_PREFIX}${intent.customer_id}` : null,
		),
	);
	const invoiceIds = uniqueIds(
		[...intentById.values()].map((intent) => intent.invoice_id ?? null),
	);
	const [customerNames, invoiceNumbers] = await Promise.all([
		customerIds.length === 0
			? Promise.resolve(new Map<string, string>())
			: readCustomerNames(ctx, customerIds),
		invoiceIds.length === 0
			? Promise.resolve(new Map<string, string>())
			: readInvoiceNumbers(ctx, invoiceIds),
	]);

	const receiptUnits = parseBigIntSafe(row.asset_amount ?? row.amount);

	const toCandidate = (
		attempt: Partial<PaymentAttemptRow>,
	): ReceiptCandidateAttempt | null => {
		if (!attempt.id || !attempt.payment_intent_id || !attempt.created_at) {
			return null;
		}
		const intent = intentById.get(attempt.payment_intent_id);
		const customerId = intent?.customer_id
			? `${CUSTOMER_ID_PREFIX}${intent.customer_id}`
			: null;
		const invoiceId = intent?.invoice_id
			? `${INVOICE_ID_PREFIX}${intent.invoice_id}`
			: null;
		const decimals = attempt.asset_decimals ?? 2;
		const shortfall = candidateShortfall(attempt, receiptUnits);
		const createdAtDate = attempt.created_at;
		return {
			attemptId: attempt.id.startsWith(ATTEMPT_ID_PREFIX)
				? attempt.id
				: `${ATTEMPT_ID_PREFIX}${attempt.id}`,
			paymentIntentId: `${INTENT_ID_PREFIX}${attempt.payment_intent_id}`,
			customerId,
			customerName:
				customerId === null ? null : (customerNames.get(customerId) ?? null),
			invoiceId,
			invoiceNumber:
				intent?.invoice_id == null
					? null
					: (invoiceNumbers.get(intent.invoice_id) ?? null),
			status: attempt.status ?? "PENDING",
			flow: attempt.flow ?? "PAYER_TRANSFER",
			amount: Number(attempt.amount ?? 0),
			currency: attempt.currency ?? row.currency,
			assetId: attempt.asset_id ?? row.asset_id ?? row.currency,
			assetSymbol: attempt.asset_symbol ?? row.currency,
			assetDecimals: decimals,
			assetAmount: String(attempt.asset_amount ?? "0"),
			assetAmountReceived: String(attempt.asset_amount_received ?? "0"),
			shortfallBaseUnits: shortfall.toString(),
			shortfallDisplay:
				shortfall > 0n ? formatAssetUnits(shortfall, decimals) : null,
			hintReference: attempt.hint_reference ?? null,
			payerIdentifier: attempt.payer_identifier ?? null,
			payerMatchesSender: candidatePayerClaim(
				ctx.paymentRegistry,
				attempt,
				row,
			),
			predatesAttempt: row.occurred_at.getTime() < createdAtDate.getTime(),
			createdAt: isoFromUnix(unixFromDate(createdAtDate)),
			expiresAt:
				attempt.expires_at == null
					? null
					: isoFromUnix(unixFromDate(attempt.expires_at)),
		};
	};

	const hintingAttempts = matchedHints
		.sort(
			(a, b) => (b.created_at?.getTime() ?? 0) - (a.created_at?.getTime() ?? 0),
		)
		.map(toCandidate)
		.filter((item): item is ReceiptCandidateAttempt => item !== null);

	const nowMs = Date.now();
	const lateCutoffMs =
		Math.min(nowMs, row.occurred_at.getTime()) - RECEIPT_SUGGESTED_LATE_MS;
	const openAttempts = openCandidateRows.filter((attempt) => {
		const intent = attempt.payment_intent_id
			? intentById.get(attempt.payment_intent_id)
			: undefined;
		if (!intent) return false;
		if (intent.status === "SUCCEEDED" || intent.status === "CANCELED") {
			return false;
		}
		return attempt.currency === row.currency;
	});

	const late = openAttempts
		.filter((attempt) => {
			if (!RELEASED_RECEIPT_ATTEMPT_STATUSES.has(attempt.status ?? "")) {
				return false;
			}
			const releasedMs = (
				attempt.expires_at ??
				attempt.updated_at ??
				attempt.created_at
			)?.getTime();
			return releasedMs !== undefined && releasedMs >= lateCutoffMs;
		})
		.map((attempt) => {
			const attemptUnits = parseBigIntSafe(attempt.asset_amount);
			const offsetUnits = parseBigIntSafe(attempt.asset_offset);
			const expectedUnits =
				attemptUnits > offsetUnits ? attemptUnits - offsetUnits : attemptUnits;
			const exact =
				attemptUnits === receiptUnits || expectedUnits === receiptUnits;
			const diff =
				expectedUnits >= receiptUnits
					? expectedUnits - receiptUnits
					: receiptUnits - expectedUnits;
			const releasedMs =
				(
					attempt.expires_at ??
					attempt.updated_at ??
					attempt.created_at
				)?.getTime() ?? 0;
			return { attempt, exact, diff, releasedMs };
		})
		.sort((a, b) => {
			if (a.exact !== b.exact) return a.exact ? -1 : 1;
			if (a.diff !== b.diff) return a.diff < b.diff ? -1 : 1;
			return b.releasedMs - a.releasedMs;
		})
		.slice(0, RECEIPT_SUGGESTED_LIMIT)
		.map(({ attempt }) => toCandidate(attempt))
		.filter((item): item is ReceiptCandidateAttempt => item !== null);

	const short = openAttempts
		.filter((attempt) => {
			const isLive = LIVE_RECEIPT_ATTEMPT_STATUSES.has(attempt.status ?? "");
			const isRecent =
				(attempt.created_at?.getTime() ?? 0) >= lateCutoffMs ||
				(attempt.updated_at?.getTime() ?? 0) >= lateCutoffMs;
			if (!isLive && !isRecent) return false;
			const shortfall = candidateShortfall(attempt, receiptUnits);
			if (shortfall <= 0n) return false;
			const maxShortfall =
				RECEIPT_SUGGESTED_SHORT_MAX_MAJOR *
				10n ** BigInt(Math.max(0, attempt.asset_decimals ?? 2));
			return shortfall <= maxShortfall;
		})
		.map((attempt) => ({
			attempt,
			isLive: LIVE_RECEIPT_ATTEMPT_STATUSES.has(attempt.status ?? ""),
			shortfall: candidateShortfall(attempt, receiptUnits),
		}))
		.sort((a, b) => {
			if (a.isLive !== b.isLive) return a.isLive ? -1 : 1;
			if (a.shortfall !== b.shortfall)
				return a.shortfall < b.shortfall ? -1 : 1;
			return (
				(b.attempt.created_at?.getTime() ?? 0) -
				(a.attempt.created_at?.getTime() ?? 0)
			);
		})
		.slice(0, RECEIPT_SUGGESTED_LIMIT)
		.map(({ attempt }) => toCandidate(attempt))
		.filter((item): item is ReceiptCandidateAttempt => item !== null);

	let canReassignCredit = false;
	if (row.status === "SETTLED" && allocationRows.length > 0) {
		const hasBalanceIntent = allocationRows.some((alloc) => {
			const intent = alloc.payment_intent_id
				? intentById.get(alloc.payment_intent_id)
				: undefined;
			return (
				intent !== undefined &&
				balanceFundingMetadataSchema.safeParse(intent.metadata).success
			);
		});
		canReassignCredit = hasBalanceIntent;
	}

	return {
		hintingAttempts,
		suggestedMatches: { late, short },
		resolution,
		canReassignCredit,
		unresolvedOver7Days,
	};
};

export const readReceipts = async (
	ctx: DomainContext,
	query: ReceiptListQuery,
): Promise<ReceiptList> => {
	const { direction, backward, bound: start } = cursorWindow(query, "");
	const matches =
		query.match === undefined || query.match.length === 0
			? undefined
			: query.match;
	const [onlyMatch, ...otherMatches] = matches ?? [];
	const match = otherMatches.length === 0 ? onlyMatch : undefined;
	const reviewReason = query.reviewReason;
	const filters: DomainWhere[] = [
		...(match === undefined ? [] : RECEIPT_MATCH_WHERE[match]),
		...(reviewReason === undefined
			? []
			: [{ field: "review_reason", value: reviewReason }]),
	];
	const term = query.search;
	const or = term === undefined ? [] : receiptSearchClauses(term);
	const scans =
		term !== undefined ||
		reviewReason !== undefined ||
		(matches !== undefined && match !== "matched");
	const batch = scans ? SEARCH_SCAN_BATCH : query.limit + 1;

	let bound = start;
	const kept: PaymentReceiptRow[] = [];
	const fundingIntentIds = new Set<string>();
	for (;;) {
		const and = [...filters];
		if (bound !== null) and.push(pastBound(direction, bound));

		const page = await ctx.adapter.findMany({
			model: "payment_receipts",
			where: [...and, ...or],
			limit: batch,
			sortBy: { field: "id", direction },
		});
		// SAFETY: adapter.findMany without select returns complete payment_receipts rows.
		const rows = page as PaymentReceiptRow[];
		for (const id of await readFundingIntentIds(ctx, rows)) {
			fundingIntentIds.add(id);
		}

		for (const row of rows) {
			if (
				(term === undefined || receiptMatchesTerm(row, term)) &&
				(reviewReason === undefined || row.review_reason === reviewReason) &&
				(matches === undefined ||
					matches.includes(receiptMatchOf(row, fundingIntentIds)))
			) {
				kept.push(row);
			}
		}

		if (!scans || kept.length > query.limit) break;
		if (rows.length < batch) break;
		bound = rows[rows.length - 1]?.id ?? null;
	}

	const cut = cursorPage(kept, query.limit, backward);
	return {
		data: await toReceiptSummaries(ctx, cut.rows, fundingIntentIds),
		hasMore: cut.hasMore,
	};
};

export const readReceiptDetail = async (
	ctx: DomainContext,
	receiptId: string,
): Promise<ReceiptDetail> => {
	if (!receiptIdSchema.safeParse(receiptId).success) {
		throw new StudioDomainError(
			"unknown_receipt",
			`"${receiptId}" is not a receipt id.`,
		);
	}

	const [found] = await ctx.adapter.findMany({
		model: "payment_receipts",
		where: [{ field: "id", value: receiptId }],
		limit: 1,
	});
	if (found === undefined) {
		throw new StudioDomainError(
			"unknown_receipt",
			`no receipt "${receiptId}" on this instance.`,
		);
	}
	// SAFETY: adapter.findMany without select returns complete payment_receipts rows.
	const row = found as PaymentReceiptRow;

	const invoice =
		row.matched_invoice_id === null
			? null
			: await ctx.internalAdapter.findInvoiceById(row.matched_invoice_id);
	const intent =
		invoice === null && row.payment_intent_id !== null
			? await ctx.internalAdapter.findPaymentIntentById(
					`${INTENT_ID_PREFIX}${row.payment_intent_id}`,
				)
			: null;
	const fundingIntentIds = new Set(
		intent !== null &&
			row.payment_intent_id !== null &&
			balanceFundingMetadataSchema.safeParse(intent.metadata).success
			? [row.payment_intent_id]
			: [],
	);
	const [links, reviewExtras] = await Promise.all([
		readReceiptLinks(ctx, [row], fundingIntentIds),
		readReceiptReviewExtras(ctx, row),
	]);

	return {
		receipt: {
			...toReceiptSummary(
				row,
				invoice?.number ?? null,
				fundingIntentIds,
				links.get(row.id) ?? NO_RECEIPT_LINKS,
				ctx.paymentRegistry,
			),
			receiverReference: blankToNull(row.receiver_reference),
			externalReference: blankToNull(row.external_reference),
			balanceAfter: blankToNull(row.account_balance_snapshot),
			providerTime: row.provider_transaction_time,
			updatedAt: isoFromUnix(unixFromDate(row.updated_at)),
		},
		hintingAttempts: reviewExtras.hintingAttempts,
		suggestedMatches: reviewExtras.suggestedMatches,
		resolution: reviewExtras.resolution,
		canReassignCredit: reviewExtras.canReassignCredit,
		unresolvedOver7Days: reviewExtras.unresolvedOver7Days,
		raw: row.raw,
	};
};

const PROVIDER_CALLBACK_ID_PREFIX = "pcb_";
const REFUND_ID_PREFIX = "ref_";

const toProviderCallbackSummary = (
	row: ProviderCallbackRow,
): ProviderCallbackSummary => ({
	id: `${PROVIDER_CALLBACK_ID_PREFIX}${row.id}`,
	provider: row.provider,
	kind: row.kind,
	outcome: row.outcome,
	outcomeCode: row.outcome_code,
	providerCode: row.provider_code,
	amount: row.amount,
	currency: row.currency,
	providerReference: row.provider_reference,
	paymentIntentId:
		row.payment_intent_id === null
			? null
			: `${INTENT_ID_PREFIX}${row.payment_intent_id}`,
	createdAt: isoFromUnix(unixFromDate(row.created_at)),
});

const CALLBACK_BODY_SCAN_DEPTH = 6;
const CALLBACK_PHONE_KEYS = new Set(["phonenumber", "msisdn"]);
const MASKED_PHONE = /^[+*\d]*\d[+*\d]*$/;

const callbackKey = (key: string): string =>
	key.toLowerCase().replace(/[^a-z0-9]/g, "");

const callbackResultDescSchema = z.object({ ResultDesc: visibleText });
const callbackRecordSchema = z.record(z.string(), z.unknown());
const callbackLabelSchema = z.string();
const callbackPhoneCandidateSchema = z.union([
	z.string(),
	z.number().transform((value) => String(value)),
]);

const matchMaskedPhone = (candidate: unknown): string | null => {
	const parsed = callbackPhoneCandidateSchema.safeParse(candidate);
	if (!parsed.success || !MASKED_PHONE.test(parsed.data)) return null;
	const digits = parsed.data.replace(/\D/g, "");
	if (parsed.data.includes("*") && digits.length <= 4) return parsed.data;
	return digits.length >= 8 ? `••••${digits.slice(-4)}` : "••••";
};

const callbackResultDescriptionOf = (
	value: unknown,
	depth = 0,
): string | null => {
	if (depth > CALLBACK_BODY_SCAN_DEPTH) return null;
	const direct = callbackResultDescSchema.safeParse(value);
	if (direct.success) return direct.data.ResultDesc;
	const record = callbackRecordSchema.safeParse(value);
	const children = record.success
		? Object.values(record.data)
		: Array.isArray(value)
			? value
			: null;
	if (children === null) return null;
	for (const child of children) {
		const found = callbackResultDescriptionOf(child, depth + 1);
		if (found !== null) return found;
	}
	return null;
};

const callbackPhoneOf = (value: unknown, depth = 0): string | null => {
	if (depth > CALLBACK_BODY_SCAN_DEPTH) return null;
	const record = callbackRecordSchema.safeParse(value);
	if (record.success) {
		const label = callbackLabelSchema.safeParse(
			record.data.Name ?? record.data.Key,
		);
		if (label.success && CALLBACK_PHONE_KEYS.has(callbackKey(label.data))) {
			const matched = matchMaskedPhone(record.data.Value);
			if (matched !== null) return matched;
		}
		for (const [key, entry] of Object.entries(record.data)) {
			if (CALLBACK_PHONE_KEYS.has(callbackKey(key))) {
				const matched = matchMaskedPhone(entry);
				if (matched !== null) return matched;
			}
		}
		for (const child of Object.values(record.data)) {
			const found = callbackPhoneOf(child, depth + 1);
			if (found !== null) return found;
		}
		return null;
	}
	if (!Array.isArray(value)) return null;
	for (const child of value) {
		const found = callbackPhoneOf(child, depth + 1);
		if (found !== null) return found;
	}
	return null;
};

const callbackObjectOf = (
	row: ProviderCallbackRow,
	payoutId: string | null,
): ProviderCallbackListRow["object"] => {
	if (row.payment_receipt_id !== null) {
		return { type: "receipt", id: row.payment_receipt_id };
	}
	if (row.payment_intent_id !== null) {
		return {
			type: "payment_intent",
			id: `${INTENT_ID_PREFIX}${row.payment_intent_id}`,
		};
	}
	if (payoutId !== null) return { type: "payout", id: payoutId };
	if (row.refund_id !== null) {
		return { type: "refund", id: `${REFUND_ID_PREFIX}${row.refund_id}` };
	}
	return null;
};

const toProviderCallbackListRow = (
	row: ProviderCallbackRow,
	payoutId: string | null,
): ProviderCallbackListRow => ({
	...toProviderCallbackSummary(row),
	resultDescription: callbackResultDescriptionOf(row.body),
	phone: callbackPhoneOf(row.body),
	receiptNumber: row.receipt_number,
	httpStatus: row.http_status,
	durationMs: row.duration_ms,
	object: callbackObjectOf(row, payoutId),
});

const payoutKey = (provider: string, reference: string) =>
	JSON.stringify([provider, reference]);

export const toProviderCallbackListRows = async (
	ctx: DomainContext,
	rows: ProviderCallbackRow[],
): Promise<ProviderCallbackListRow[]> => {
	const references = [
		...new Set(
			rows.flatMap((row) =>
				row.payment_intent_id === null &&
				row.payment_receipt_id === null &&
				row.refund_id === null &&
				row.provider_reference !== null
					? [row.provider_reference]
					: [],
			),
		),
	];
	const payouts =
		references.length === 0
			? []
			: await ctx.adapter.findMany({
					model: "payouts",
					where: [
						{
							field: "originator_conversation_id",
							value: references,
							operator: "in",
						},
					],
					select: ["id", "provider", "originator_conversation_id"],
					limit: references.length,
				});
	const ids = new Map<string, string>();
	for (const payout of payouts) {
		if (payout.id && payout.provider && payout.originator_conversation_id)
			ids.set(
				payoutKey(payout.provider, payout.originator_conversation_id),
				`${PAYOUT_ID_PREFIX}${payout.id}`,
			);
	}
	return rows.map((row) =>
		toProviderCallbackListRow(
			row,
			row.provider_reference && !row.refund_id
				? (ids.get(payoutKey(row.provider, row.provider_reference)) ?? null)
				: null,
		),
	);
};

const referenceCases = (term: string): string[] => [
	...new Set([term, term.toLowerCase(), term.toUpperCase()]),
];

const readPayoutsByReference = async (
	ctx: DomainContext,
	term: string,
): Promise<PayoutRow[]> => {
	const cases = referenceCases(term);
	// SAFETY: adapter.findMany without select returns complete payouts rows.
	return (await ctx.adapter.findMany({
		model: "payouts",
		where: (
			[
				"originator_conversation_id",
				"conversation_id",
				"provider_reference",
			] as const
		).map((field) => ({
			field,
			value: cases,
			operator: "in" as const,
			connector: "OR" as const,
		})),
		limit: CORRELATION_HIT_CAP,
		sortBy: { field: "id", direction: "desc" },
	})) as PayoutRow[];
};

const CORRELATION_HIT_CAP = 10;

const CHECKOUT_REQUEST_ID = /^ws_co_/i;

export const readCorrelationSearch = async (
	ctx: DomainContext,
	query: CorrelationSearchQuery,
): Promise<CorrelationSearch> => {
	const term = query.q;
	const cases = referenceCases(term);
	const registeredProviders = [
		...new Set([
			...(ctx.paymentRegistry?.ids?.() ?? []),
			...Object.keys(ctx.paymentRegistry?.configured?.methods ?? {}),
		]),
	];
	const [
		attemptRows,
		fallbackAttempts,
		transactionMatches,
		callbackRows,
		receiptRows,
		payouts,
	] = await Promise.all([
		ctx.adapter
			.findMany({
				model: "payment_attempts",
				where: [{ field: "provider_reference", value: cases, operator: "in" }],
				limit: CORRELATION_HIT_CAP,
			})
			.catch(() => []),
		registeredProviders.length > 0
			? Promise.all(
					registeredProviders.flatMap((provider) =>
						cases.map((value) =>
							ctx.internalAdapter.findPaymentAttemptByProviderReference(
								provider,
								value,
							),
						),
					),
				)
			: Promise.all(
					cases.map((value) =>
						ctx.internalAdapter.findPaymentAttemptByProviderReference(
							"",
							value,
						),
					),
				),
		ctx.adapter.findMany({
			model: "transactions",
			where: [{ field: "provider_reference", value: cases, operator: "in" }],
			select: [
				"id",
				"payment_intent_id",
				"provider_reference",
				"status",
				"created_at",
			],
			limit: CORRELATION_HIT_CAP,
			sortBy: { field: "id", direction: "desc" },
		}),
		ctx.adapter.findMany({
			model: "provider_callbacks",
			where: (["provider_reference", "receipt_number"] as const).map(
				(field) => ({
					field,
					value: cases,
					operator: "in" as const,
					connector: "OR" as const,
				}),
			),
			limit: CORRELATION_HIT_CAP,
			sortBy: { field: "id", direction: "desc" },
		}),
		ctx.adapter.findMany({
			model: "payment_receipts",
			where: [
				{ field: "provider_transaction_id", value: cases, operator: "in" },
			],
			limit: CORRELATION_HIT_CAP,
		}),
		readPayoutsByReference(ctx, term),
	]);

	const matchedIntentIds = [
		...new Set([
			...attemptRows.flatMap((row) =>
				row.payment_intent_id === undefined
					? []
					: [
							row.payment_intent_id.startsWith(INTENT_ID_PREFIX)
								? row.payment_intent_id
								: `${INTENT_ID_PREFIX}${row.payment_intent_id}`,
						],
			),
			...fallbackAttempts.flatMap((attempt) =>
				attempt === null ? [] : [attempt.payment_intent_id],
			),
		]),
	];
	const intentMatches = await Promise.all(
		matchedIntentIds.map((id) => ctx.internalAdapter.findPaymentIntentById(id)),
	);

	const hits: CorrelationHit[] = [];
	const directIntentIds = new Set<string>();
	const linkedIntentIds = new Set<string>();

	for (const transaction of transactionMatches) {
		hits.push({
			type: "transaction",
			id: `${TRANSACTION_ID_PREFIX}${transaction.id}`,
			matchedOn: CHECKOUT_REQUEST_ID.test(transaction.provider_reference)
				? "checkout_request_id"
				: "provider_receipt",
			status: transaction.status,
			createdAt: isoFromUnix(unixFromDate(transaction.created_at)),
		});
		linkedIntentIds.add(`${INTENT_ID_PREFIX}${transaction.payment_intent_id}`);
	}

	for (const intent of intentMatches) {
		if (intent === null) continue;
		directIntentIds.add(intent.id);
		hits.push({
			type: "payment_intent",
			id: intent.id,
			matchedOn: "checkout_request_id",
			status: intent.status,
			createdAt: isoFromUnix(intent.created_at),
		});
	}

	// SAFETY: adapter.findMany without select returns complete provider_callbacks rows.
	const callbacks = callbackRows as ProviderCallbackRow[];
	for (const row of callbacks) {
		if (row.payment_intent_id)
			linkedIntentIds.add(`${INTENT_ID_PREFIX}${row.payment_intent_id}`);
	}
	for await (const { row } of payoutCallbacks(ctx, payouts)) {
		if (row.payment_intent_id)
			linkedIntentIds.add(`${INTENT_ID_PREFIX}${row.payment_intent_id}`);
		if (linkedIntentIds.size >= CORRELATION_HIT_CAP) break;
	}

	// SAFETY: adapter.findMany without select returns complete payment_receipts rows.
	for (const row of receiptRows as PaymentReceiptRow[]) {
		hits.push({
			type: "receipt",
			id: row.id,
			matchedOn: "provider_receipt",
			status: row.status ?? null,
			createdAt: isoFromUnix(unixFromDate(row.created_at)),
		});
		if (row.payment_intent_id !== null) {
			linkedIntentIds.add(`${INTENT_ID_PREFIX}${row.payment_intent_id}`);
		}
	}

	for (const payout of payouts) {
		hits.push({
			type: "payout",
			id: `${PAYOUT_ID_PREFIX}${payout.id}`,
			matchedOn: cases.includes(payout.provider_reference ?? "")
				? "provider_receipt"
				: "conversation_id",
			status: payout.status,
			createdAt: isoFromUnix(unixFromDate(payout.created_at)),
		});
	}

	const linkedIntents = await Promise.all(
		[...linkedIntentIds]
			.filter((id) => !directIntentIds.has(id))
			.slice(0, CORRELATION_HIT_CAP)
			.map((id) => ctx.internalAdapter.findPaymentIntentById(id)),
	);
	for (const intent of linkedIntents) {
		if (intent === null) continue;
		hits.push({
			type: "payment_intent",
			id: intent.id,
			matchedOn: "linked",
			status: intent.status,
			createdAt: isoFromUnix(intent.created_at),
		});
	}

	return { term, hits };
};

const PAYMENT_METHOD_ID_PREFIX = "pm_";

const PAYMENT_METHOD_STATE_WHERE: Record<PaymentMethodState, DomainWhere[]> = {
	default: [
		{ field: "deleted", value: false },
		{ field: "is_default", value: true },
	],
	attached: [
		{ field: "deleted", value: false },
		{ field: "customer_id", value: null, operator: "ne" },
	],
	detached: [
		{ field: "deleted", value: false },
		{ field: "customer_id", value: null },
	],
	deleted: [{ field: "deleted", value: true }],
};

export const LIVE_PAYMENT_METHODS: DomainWhere[] = [
	{ field: "deleted", value: false },
];

const PAYMENT_METHOD_STATE_HOLDS: Record<
	PaymentMethodState,
	(row: PaymentMethodRow) => boolean
> = {
	default: (row) => !row.deleted && row.is_default,
	attached: (row) => !row.deleted && row.customer_id !== null,
	detached: (row) => !row.deleted && row.customer_id === null,
	deleted: (row) => row.deleted,
};

const paymentMethodStateOf = (
	row: Pick<PaymentMethodRow, "deleted" | "customer_id" | "is_default">,
): PaymentMethodState => {
	if (row.deleted) return "deleted";
	if (row.customer_id === null) return "detached";
	return row.is_default ? "default" : "attached";
};

const phoneSearchKey = (term: string): string => {
	const digits = term.replace(/\D/g, "");
	if (digits === "") return term.trim().toLowerCase();
	const local = digits.startsWith("0") ? digits.slice(1) : digits;
	return local === "" ? digits : local;
};

export const isoFromDate = (date: Date | null): string | null =>
	date === null ? null : isoFromUnix(unixFromDate(date));

const metadataNetworkSchema = z.object({ network: z.string().optional() });

const paymentMethodNetworkOf = (
	metadata: PaymentMethodRow["metadata"],
): string | null => {
	const parsed = metadataNetworkSchema.safeParse(metadata);
	if (!parsed.success) return null;
	const network = parsed.data.network;
	return network !== undefined && network.trim() !== "" ? network : null;
};

const toPaymentMethodSummary = (
	row: PaymentMethodRow,
	customerName: string | null,
): PaymentMethodSummary => ({
	id: `${PAYMENT_METHOD_ID_PREFIX}${row.id}`,
	state: paymentMethodStateOf(row),
	provider: row.payment_provider,
	payerType: row.payer_type ?? "phone",
	network: paymentMethodNetworkOf(row.metadata),
	phoneNumber: row.payer_identifier,
	customerId:
		row.customer_id === null ? null : `${CUSTOMER_ID_PREFIX}${row.customer_id}`,
	customerName,
	lastUsedAt: isoFromDate(row.last_used_at),
	createdAt: isoFromUnix(unixFromDate(row.created_at)),
});

export const toPaymentMethodSummaries = async (
	ctx: DomainContext,
	rows: PaymentMethodRow[],
): Promise<PaymentMethodSummary[]> => {
	const names = await readCustomerNames(
		ctx,
		rows.flatMap((row) =>
			row.customer_id === null
				? []
				: [`${CUSTOMER_ID_PREFIX}${row.customer_id}`],
		),
	);
	return rows.map((row) =>
		toPaymentMethodSummary(
			row,
			row.customer_id === null
				? null
				: (names.get(`${CUSTOMER_ID_PREFIX}${row.customer_id}`) ?? null),
		),
	);
};

export const readPaymentMethods = async (
	ctx: DomainContext,
	query: PaymentMethodListQuery,
): Promise<PaymentMethodList> => {
	const {
		direction,
		backward,
		bound: start,
	} = cursorWindow(query, PAYMENT_METHOD_ID_PREFIX);
	const states =
		query.state === undefined || query.state.length === 0
			? undefined
			: query.state;
	const union: WhereUnion<PaymentMethodRow> =
		states === undefined
			? { where: [...LIVE_PAYMENT_METHODS], keep: null }
			: whereAny(
					states,
					PAYMENT_METHOD_STATE_WHERE,
					PAYMENT_METHOD_STATE_HOLDS,
				);
	const filters = union.where;
	if (query.customer !== undefined) {
		filters.push({
			field: "customer_id",
			value: query.customer.slice(CUSTOMER_ID_PREFIX.length),
		});
	}
	const key =
		query.search === undefined ? undefined : phoneSearchKey(query.search);
	if (key !== undefined) {
		filters.push({
			field: "payer_identifier",
			value: caseFoldedPattern(key),
			operator: "contains",
		});
	}
	const scans = key !== undefined || union.keep !== null;
	const batch = scans ? SEARCH_SCAN_BATCH : query.limit + 1;

	let bound = start;
	const kept: PaymentMethodRow[] = [];
	for (;;) {
		const page = await ctx.adapter.findMany({
			model: "payment_methods",
			where:
				bound === null ? filters : [...filters, pastBound(direction, bound)],
			limit: batch,
			sortBy: { field: "id", direction },
		});
		// SAFETY: adapter.findMany without select returns complete payment_methods rows.
		const rows = page as PaymentMethodRow[];

		for (const row of rows) {
			if (
				(key === undefined || includesTerm(row.payer_identifier, key)) &&
				(union.keep === null || union.keep(row))
			) {
				kept.push(row);
			}
		}

		if (!scans || kept.length > query.limit) break;
		if (rows.length < batch) break;
		bound = rows[rows.length - 1]?.id ?? null;
	}

	const cut = cursorPage(kept, query.limit, backward);
	return {
		data: await toPaymentMethodSummaries(ctx, cut.rows),
		hasMore: cut.hasMore,
	};
};

const LIVE_SUBSCRIPTION_STATUSES = subscriptionStatusSchema.options.filter(
	(status) => status !== "CANCELED" && status !== "INCOMPLETE_EXPIRED",
);

const UNSETTLED_INVOICE_STATUSES: InvoiceStatus[] = ["DRAFT", "OPEN"];

const readSubscriptionsCharging = async (
	ctx: DomainContext,
	physicalId: string,
): Promise<PaymentMethodDetail["subscriptions"]> => {
	const found = await ctx.adapter.findMany({
		model: "subscriptions",
		where: [
			{ field: "payment_method_id", value: physicalId },
			{ field: "status", value: LIVE_SUBSCRIPTION_STATUSES, operator: "in" },
		],
		limit: DETAIL_RELATED_LIMIT,
		sortBy: { field: "created_at", direction: "desc" },
	});
	// SAFETY: adapter.findMany without select returns complete subscriptions rows.
	const rows = found as SubscriptionChargeRow[];
	const planNames = await readPlanNames(
		ctx,
		rows.map((row) => row.id),
	);
	return rows.map((row) => ({
		id: `${SUBSCRIPTION_ID_PREFIX}${row.id}`,
		status: row.status,
		productName: planNames.get(row.id) ?? null,
		currentPeriodEnd: isoFromDate(row.current_period_end),
	}));
};

const readInvoicesCharging = async (
	ctx: DomainContext,
	physicalId: string,
): Promise<PaymentMethodDetail["invoices"]> => {
	const found = await ctx.adapter.findMany({
		model: "invoices",
		where: [
			{ field: "payment_method_id", value: physicalId },
			{ field: "status", value: UNSETTLED_INVOICE_STATUSES, operator: "in" },
		],
		limit: DETAIL_RELATED_LIMIT,
		sortBy: { field: "created_at", direction: "desc" },
	});
	// SAFETY: adapter.findMany without select returns complete invoices rows.
	return (found as InvoiceChargeRow[]).map((row) => ({
		id: `${INVOICE_ID_PREFIX}${row.id}`,
		number: row.number,
		status: row.status,
		amountDue: row.amount_due,
		currency: row.currency,
		dueDate: isoFromDate(row.due_date),
	}));
};

export const readPaymentMethodDetail = async (
	ctx: DomainContext,
	paymentMethodId: string,
): Promise<PaymentMethodDetail> => {
	if (!paymentMethodIdSchema.safeParse(paymentMethodId).success) {
		throw new StudioDomainError(
			"unknown_payment_method",
			`"${paymentMethodId}" is not a payment method id.`,
		);
	}

	const physicalId = paymentMethodId.slice(PAYMENT_METHOD_ID_PREFIX.length);
	const [found] = await ctx.adapter.findMany({
		model: "payment_methods",
		where: [{ field: "id", value: physicalId }],
		limit: 1,
	});
	if (found === undefined) {
		throw new StudioDomainError(
			"unknown_payment_method",
			`no payment method "${paymentMethodId}" on this instance.`,
		);
	}
	// SAFETY: adapter.findMany without select returns complete payment_methods rows.
	const row = found as PaymentMethodRow;

	const [customerName, subscriptions, invoices, events] = await Promise.all([
		row.customer_id === null
			? null
			: readCustomerName(ctx, `${CUSTOMER_ID_PREFIX}${row.customer_id}`),
		readSubscriptionsCharging(ctx, row.id),
		readInvoicesCharging(ctx, row.id),
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "payment_method",
			object_id: row.id,
		}),
	]);

	return {
		paymentMethod: {
			...toPaymentMethodSummary(row, customerName),
			metadata: row.metadata ?? null,
			deletedAt: isoFromDate(row.deleted_at),
			updatedAt: isoFromDate(row.updated_at),
		},
		subscriptions,
		invoices,
		events: events.data.map(toEventSummary),
	};
};

const readCustomerPaymentMethods = async (
	ctx: DomainContext,
	customerUuid: string,
): Promise<CustomerDetail["paymentMethods"]> => {
	const owned: DomainWhere[] = [
		{ field: "customer_id", value: customerUuid },
		...LIVE_PAYMENT_METHODS,
	];
	const [defaults, newest] = await Promise.all([
		ctx.adapter.findMany({
			model: "payment_methods",
			where: [...owned, { field: "is_default", value: true }],
			limit: 1,
		}),
		ctx.adapter.findMany({
			model: "payment_methods",
			where: owned,
			limit: CUSTOMER_DETAIL_RELATED_LIMIT,
			sortBy: { field: "id", direction: "desc" },
		}),
	]);
	// SAFETY: adapter.findMany without select returns complete payment_methods rows.
	const [first] = defaults as PaymentMethodRow[];
	const rows = [
		...(first === undefined ? [] : [first]),
		// SAFETY: adapter.findMany without select returns complete payment_methods rows.
		...(newest as PaymentMethodRow[]).filter((row) => row.id !== first?.id),
	].slice(0, CUSTOMER_DETAIL_RELATED_LIMIT);
	return rows.map((row) => ({
		id: `${PAYMENT_METHOD_ID_PREFIX}${row.id}`,
		phoneNumber: row.payer_identifier,
		payerType: row.payer_type ?? "phone",
		network: paymentMethodNetworkOf(row.metadata),
		provider: row.payment_provider,
		isDefault: row.is_default,
		lastUsedAt: isoFromDate(row.last_used_at),
		createdAt: isoFromUnix(unixFromDate(row.created_at)),
	}));
};

export const BENEFIT_ID_PREFIX = "ben_";
const BENEFIT_GRANT_ID_PREFIX = "bgr_";
export const BENEFIT_FULFILLMENT_ID_PREFIX = "bfl_";
export const BENEFIT_FILE_ID_PREFIX = "bfi_";
export const LICENSE_KEY_ID_PREFIX = "lk_";

const LIVE_BENEFITS: DomainWhere[] = [{ field: "deleted", value: false }];

const BENEFIT_STATE_WHERE: Record<BenefitState, DomainWhere[]> = {
	active: [...LIVE_BENEFITS, { field: "active", value: true }],
	inactive: [...LIVE_BENEFITS, { field: "active", value: false }],
	deleted: [{ field: "deleted", value: true }],
};

const BENEFIT_STATE_HOLDS: Record<BenefitState, (row: BenefitRow) => boolean> =
	{
		active: (row) => !row.deleted && row.active,
		inactive: (row) => !row.deleted && !row.active,
		deleted: (row) => row.deleted,
	};

const NOT_DELETED: DomainWhere[] = [{ field: "deleted", value: false }];

const LIST_TOTALS: Record<
	ListTotalResource,
	{ model: CountableModel; where?: DomainWhere[] }
> = {
	invoices: { model: "invoices" },
	subscriptions: { model: "subscriptions" },
	payment_intents: { model: "payment_intents" },
	transactions: { model: "transactions" },
	credit_notes: { model: "credit_notes" },
	payouts: { model: "payouts" },
	receipts: { model: "payment_receipts" },
	payment_methods: { model: "payment_methods", where: LIVE_PAYMENT_METHODS },
	benefits: { model: "benefits", where: LIVE_BENEFITS },
	benefit_grants: { model: "benefit_grants" },
	events: { model: "events" },
	webhook_endpoints: { model: "webhook_endpoints", where: NOT_DELETED },
	webhook_deliveries: { model: "webhook_deliveries" },
	meters: { model: "meters" },
	checkout_sessions: { model: "checkout_sessions" },
	payment_links: { model: "payment_links" },
	usage_events: {
		model: "usage_events",
		where: [{ field: "canceled_at", value: null }],
	},
	promotion_codes: { model: "discounts", where: NOT_DELETED },
};

export const readListTotal = async (
	ctx: DomainContext,
	resource: ListTotalResource,
): Promise<ListTotal> => ({
	resource,
	total: await ctx.adapter.count(LIST_TOTALS[resource]),
});

const benefitStateOf = (
	row: Pick<BenefitRow, "deleted" | "active">,
): BenefitState => {
	if (row.deleted) return "deleted";
	return row.active ? "active" : "inactive";
};

const DELIVERED_BENEFIT_TYPES: BenefitType[] = [
	"DISCORD",
	"GITHUB_REPOSITORY",
	"SLACK_CONNECT",
];

const FULFILLMENT_SEVERITY: Record<BenefitFulfillmentStatus, number> = {
	DELIVERED: 0,
	PENDING: 1,
	FAILED: 2,
	REVOCATION_REQUIRED: 3,
};

const worseFulfillment = (
	current: BenefitFulfillmentStatus | null,
	next: BenefitFulfillmentStatus,
): BenefitFulfillmentStatus =>
	current === null || FULFILLMENT_SEVERITY[next] > FULFILLMENT_SEVERITY[current]
		? next
		: current;

const grantFulfillment = (
	grantStatus: string,
	delivered: boolean,
	worst: BenefitFulfillmentStatus | null,
): BenefitFulfillmentStatus | null =>
	worst ?? (delivered && grantStatus === "GRANTED" ? "PENDING" : null);

const readWorstFulfillments = async (
	ctx: DomainContext,
	grantIds: string[],
): Promise<Map<string, BenefitFulfillmentStatus | null>> => {
	const worst = new Map<string, BenefitFulfillmentStatus | null>(
		grantIds.map((id) => [id, null]),
	);
	if (grantIds.length === 0) return worst;
	const found = await ctx.adapter.findMany({
		model: "benefit_fulfillments",
		where: [{ field: "benefit_grant_id", value: grantIds, operator: "in" }],
		limit: UNCAPPED,
	});
	// SAFETY: adapter.findMany without select returns complete benefit_fulfillments rows.
	for (const row of found as BenefitFulfillmentRow[]) {
		worst.set(
			row.benefit_grant_id,
			worseFulfillment(
				worst.get(row.benefit_grant_id) ?? null,
				// SAFETY: benefit_fulfillments.status is stored as the BenefitFulfillmentStatus enum.
				row.status as BenefitFulfillmentStatus,
			),
		);
	}
	return worst;
};

const readBenefitsById = async (
	ctx: DomainContext,
	benefitIds: string[],
): Promise<Map<string, BenefitRow>> => {
	const unique = [...new Set(benefitIds)];
	if (unique.length === 0) return new Map();
	const found = await ctx.adapter.findMany({
		model: "benefits",
		where: [{ field: "id", value: unique, operator: "in" }],
		limit: unique.length,
	});
	// SAFETY: adapter.findMany without select returns complete benefits rows.
	return new Map((found as BenefitRow[]).map((row) => [row.id, row]));
};

const readBenefitProducts = async (
	ctx: DomainContext,
	benefitIds: string[],
): Promise<Map<string, ProductRow[]>> => {
	const linked = new Map<string, ProductRow[]>(
		benefitIds.map((id) => [id, []]),
	);
	if (benefitIds.length === 0) return linked;
	const found = await ctx.adapter.findMany({
		model: "product_benefits",
		where: [{ field: "benefit_id", value: benefitIds, operator: "in" }],
		limit: UNCAPPED,
		sortBy: { field: "id", direction: "asc" },
	});
	// SAFETY: adapter.findMany without select returns complete product_benefits rows.
	const links = found as ProductBenefitRow[];
	const productIds = [...new Set(links.map((link) => link.product_id))];
	const products =
		productIds.length === 0
			? []
			: await ctx.adapter.findMany({
					model: "products",
					where: [
						{ field: "id", value: productIds, operator: "in" },
						{ field: "deleted", value: false },
					],
					limit: productIds.length,
				});
	const live = new Map(
		// SAFETY: adapter.findMany without select returns complete products rows.
		(products as ProductRow[]).map((product) => [product.id, product]),
	);
	for (const link of links) {
		const product = live.get(link.product_id);
		if (product !== undefined) linked.get(link.benefit_id)?.push(product);
	}
	return linked;
};

const readGrantCounts = async (
	ctx: DomainContext,
	benefitIds: string[],
	status: "GRANTED" | "REVOKED",
): Promise<Map<string, number>> => {
	if (benefitIds.length === 0) return new Map();
	const groups = await ctx.adapter.countBy({
		model: "benefit_grants",
		groupBy: "benefit_id",
		where: [
			{ field: "benefit_id", value: benefitIds, operator: "in" },
			{ field: "status", value: status },
		],
	});
	return new Map(groups.map((group) => [String(group.key), group.count]));
};

const configurationText = (parts: Array<string | undefined>): string | null => {
	const text = parts.filter((part) => part !== undefined).join(" · ");
	return text === "" ? null : text;
};

const propertyTextValueSchema = z.union([
	z.string().min(1),
	z.number().transform((value) => String(value)),
]);
const propertyRecordSchema = z.record(z.string(), z.unknown());

export const benefitConfiguration = (
	type: string,
	properties: unknown,
): string | null => {
	const parsedProperties = propertyRecordSchema.safeParse(properties);
	const record = parsedProperties.success ? parsedProperties.data : null;
	const text = (key: string): string | undefined => {
		if (record === null) return undefined;
		const parsed = propertyTextValueSchema.safeParse(record[key]);
		return parsed.success ? parsed.data : undefined;
	};
	const meter = text("meter_slug");
	const units = text("units");
	switch (type) {
		case "CUSTOM":
			return text("note") ?? null;
		case "CREDITS":
			return configurationText([
				units === undefined || meter === undefined
					? undefined
					: `${units} credits on ${meter}`,
			]);
		case "LICENSE_KEYS":
			return configurationText([
				text("prefix") === undefined ? undefined : `Prefix ${text("prefix")}`,
				text("limit_activations") === undefined
					? undefined
					: `${text("limit_activations")} activations`,
				text("expires_days") === undefined
					? undefined
					: `Expires after ${text("expires_days")} days`,
			]);
		case "FEATURE_FLAG":
			return text("flag") ?? null;
		case "DISCORD":
			return configurationText([
				text("guild_id") === undefined
					? undefined
					: `Server ${text("guild_id")}`,
				text("role_id") === undefined ? undefined : `Role ${text("role_id")}`,
			]);
		case "GITHUB_REPOSITORY":
			return configurationText([
				text("owner") === undefined || text("repository") === undefined
					? undefined
					: `${text("owner")}/${text("repository")}`,
				text("permission"),
			]);
		case "SLACK_CONNECT":
			return text("channel_id") ?? null;
		case "LIMIT":
			return text("key") === undefined || text("limit") === undefined
				? null
				: `${text("key")}: ${text("limit")}`;
		default:
			return null;
	}
};

const toBenefitSummary = (
	row: BenefitRow,
	productCount: number,
	grantedCount: number,
	revokedCount: number,
): BenefitSummary => {
	// SAFETY: benefits.type is constrained by the database schema to BenefitType values.
	const type = row.type as BenefitType;
	return {
		id: `${BENEFIT_ID_PREFIX}${row.id}`,
		name: row.name,
		slug: row.slug,
		type,
		state: benefitStateOf(row),
		description: row.description,
		productCount,
		grantedCount,
		revokedCount,
		configuration: benefitConfiguration(row.type, row.properties),
		createdAt: isoFromUnix(unixFromDate(row.created_at)),
	};
};

export const toBenefitSummaries = async (
	ctx: DomainContext,
	rows: BenefitRow[],
): Promise<BenefitSummary[]> => {
	const ids = rows.map((row) => row.id);
	const [products, granted, revoked] = await Promise.all([
		readBenefitProducts(ctx, ids),
		readGrantCounts(ctx, ids, "GRANTED"),
		readGrantCounts(ctx, ids, "REVOKED"),
	]);
	return rows.map((row) =>
		toBenefitSummary(
			row,
			products.get(row.id)?.length ?? 0,
			granted.get(row.id) ?? 0,
			revoked.get(row.id) ?? 0,
		),
	);
};

export const readBenefits = async (
	ctx: DomainContext,
	query: BenefitListQuery,
): Promise<BenefitList> => {
	const {
		direction,
		backward,
		bound: start,
	} = cursorWindow(query, BENEFIT_ID_PREFIX);
	const states =
		query.state === undefined || query.state.length === 0
			? undefined
			: query.state;
	const union: WhereUnion<BenefitRow> =
		states === undefined
			? { where: [...LIVE_BENEFITS], keep: null }
			: whereAny(states, BENEFIT_STATE_WHERE, BENEFIT_STATE_HOLDS);
	const filters = [...union.where, ...whereIn("type", query.type)];
	const term = query.search?.toLowerCase();
	const or: DomainWhere[] =
		term === undefined
			? []
			: ["name", "slug"].map((field) => ({
					field,
					value: caseFoldedPattern(term),
					operator: "contains" as const,
					connector: "OR" as const,
				}));
	const scans = term !== undefined || union.keep !== null;
	const batch = scans ? SEARCH_SCAN_BATCH : query.limit + 1;

	let bound = start;
	const kept: BenefitRow[] = [];
	for (;;) {
		const and =
			bound === null ? filters : [...filters, pastBound(direction, bound)];
		const page = await ctx.adapter.findMany({
			model: "benefits",
			where: [...and, ...or],
			limit: batch,
			sortBy: { field: "id", direction },
		});
		// SAFETY: adapter.findMany without select returns complete benefits rows.
		const rows = page as BenefitRow[];

		for (const row of rows) {
			if (
				(term === undefined ||
					includesTerm(row.name, term) ||
					includesTerm(row.slug, term)) &&
				(union.keep === null || union.keep(row))
			) {
				kept.push(row);
			}
		}

		if (!scans || kept.length > query.limit) break;
		if (rows.length < batch) break;
		bound = rows[rows.length - 1]?.id ?? null;
	}

	const cut = cursorPage(kept, query.limit, backward);
	return {
		data: await toBenefitSummaries(ctx, cut.rows),
		hasMore: cut.hasMore,
	};
};

type GrantLookups = {
	benefits: ReadonlyMap<string, BenefitRow>;
	customerNames: ReadonlyMap<string, string | null>;
	fulfillments: ReadonlyMap<string, BenefitFulfillmentStatus | null>;
};

const readGrantLookups = async (
	ctx: DomainContext,
	rows: BenefitGrantRow[],
	known: Partial<Pick<GrantLookups, "benefits" | "fulfillments">> = {},
): Promise<GrantLookups> => {
	const [benefits, customerNames, fulfillments] = await Promise.all([
		known.benefits ??
			readBenefitsById(
				ctx,
				rows.map((row) => row.benefit_id),
			),
		readCustomerNames(
			ctx,
			rows.map((row) => `${CUSTOMER_ID_PREFIX}${row.customer_id}`),
		),
		known.fulfillments ??
			readWorstFulfillments(
				ctx,
				rows.map((row) => row.id),
			),
	]);
	return { benefits, customerNames, fulfillments };
};

const toBenefitGrantSummary = (
	row: BenefitGrantRow,
	lookups: GrantLookups,
): BenefitGrantSummary => {
	const benefit = lookups.benefits.get(row.benefit_id);
	if (benefit === undefined) {
		throw new Error(
			`benefit grant ${row.id} names benefit ${row.benefit_id}, which has no row`,
		);
	}
	// SAFETY: benefit_grants.status and benefits.type are constrained by the database schema to BenefitGrantSummary["status"] and BenefitType.
	const benefitType = benefit.type as BenefitType;
	// SAFETY: benefit_grants.status is constrained by the database schema to BenefitGrantSummary["status"].
	const status = row.status as BenefitGrantSummary["status"];
	return {
		id: `${BENEFIT_GRANT_ID_PREFIX}${row.id}`,
		status,
		benefitId: `${BENEFIT_ID_PREFIX}${row.benefit_id}`,
		benefitName: benefit.name,
		benefitType,
		customerId: `${CUSTOMER_ID_PREFIX}${row.customer_id}`,
		customerName:
			lookups.customerNames.get(`${CUSTOMER_ID_PREFIX}${row.customer_id}`) ??
			null,
		subscriptionId:
			row.subscription_id === null
				? null
				: `${SUBSCRIPTION_ID_PREFIX}${row.subscription_id}`,
		paymentIntentId:
			row.payment_intent_id === null
				? null
				: `${INTENT_ID_PREFIX}${row.payment_intent_id}`,
		fulfillmentStatus: grantFulfillment(
			row.status,
			DELIVERED_BENEFIT_TYPES.includes(benefitType),
			lookups.fulfillments.get(row.id) ?? null,
		),
		grantedAt: isoFromDate(row.granted_at),
		revokedAt: isoFromDate(row.revoked_at),
		error: row.error,
		createdAt: isoFromUnix(unixFromDate(row.created_at)),
	};
};

export const toBenefitGrantSummaries = async (
	ctx: DomainContext,
	rows: BenefitGrantRow[],
	known: Partial<Pick<GrantLookups, "benefits" | "fulfillments">> = {},
): Promise<BenefitGrantSummary[]> => {
	const lookups = await readGrantLookups(ctx, rows, known);
	return rows.map((row) => toBenefitGrantSummary(row, lookups));
};

const readDeliveredBenefitIds = async (
	ctx: DomainContext,
): Promise<string[]> => {
	const found = await ctx.adapter.findMany({
		model: "benefits",
		where: [{ field: "type", value: DELIVERED_BENEFIT_TYPES, operator: "in" }],
		limit: UNCAPPED,
	});
	return found.flatMap((row) => (row.id === undefined ? [] : [row.id]));
};

export const readBenefitGrants = async (
	ctx: DomainContext,
	query: BenefitGrantListQuery,
): Promise<BenefitGrantList> => {
	const {
		direction,
		backward,
		bound: start,
	} = cursorWindow(query, BENEFIT_GRANT_ID_PREFIX);
	const filters: DomainWhere[] = whereIn("status", query.status);
	if (query.benefit !== undefined) {
		filters.push({
			field: "benefit_id",
			value: query.benefit.slice(BENEFIT_ID_PREFIX.length),
		});
	}
	if (query.customer !== undefined) {
		filters.push({
			field: "customer_id",
			value: query.customer.slice(CUSTOMER_ID_PREFIX.length),
		});
	}
	const wanted =
		query.fulfillment === undefined || query.fulfillment.length === 0
			? undefined
			: query.fulfillment;
	if (wanted !== undefined) {
		const delivered = await readDeliveredBenefitIds(ctx);
		if (delivered.length === 0) return { data: [], hasMore: false };
		filters.push({ field: "benefit_id", value: delivered, operator: "in" });
	}
	const batch = wanted === undefined ? query.limit + 1 : SEARCH_SCAN_BATCH;

	let bound = start;
	const kept: BenefitGrantRow[] = [];
	const fulfillments = new Map<string, BenefitFulfillmentStatus | null>();
	for (;;) {
		const page = await ctx.adapter.findMany({
			model: "benefit_grants",
			where:
				bound === null ? filters : [...filters, pastBound(direction, bound)],
			limit: batch,
			sortBy: { field: "id", direction },
		});
		// SAFETY: adapter.findMany without select returns complete benefit_grants rows.
		const rows = page as BenefitGrantRow[];

		if (wanted === undefined) {
			kept.push(...rows);
			break;
		}
		const worst = await readWorstFulfillments(
			ctx,
			rows.map((row) => row.id),
		);
		for (const row of rows) {
			const status = grantFulfillment(
				row.status,
				true,
				worst.get(row.id) ?? null,
			);
			if (status !== null && wanted.includes(status)) {
				kept.push(row);
				fulfillments.set(row.id, status);
			}
		}

		if (kept.length > query.limit || rows.length < batch) break;
		bound = rows[rows.length - 1]?.id ?? null;
	}

	const cut = cursorPage(kept, query.limit, backward);
	return {
		data: await toBenefitGrantSummaries(
			ctx,
			cut.rows,
			wanted === undefined ? {} : { fulfillments },
		),
		hasMore: cut.hasMore,
	};
};

export const readBenefitDetail = async (
	ctx: DomainContext,
	benefitId: string,
): Promise<BenefitDetail> => {
	if (!benefitIdSchema.safeParse(benefitId).success) {
		throw new StudioDomainError(
			"unknown_benefit",
			`"${benefitId}" is not a benefit id.`,
		);
	}

	const physicalId = benefitId.slice(BENEFIT_ID_PREFIX.length);
	const [found] = await ctx.adapter.findMany({
		model: "benefits",
		where: [{ field: "id", value: physicalId }],
		limit: 1,
	});
	if (found === undefined) {
		throw new StudioDomainError(
			"unknown_benefit",
			`no benefit "${benefitId}" on this instance.`,
		);
	}
	// SAFETY: adapter.findMany without select returns complete benefits rows.
	const row = found as BenefitRow;

	const ofBenefit: DomainWhere[] = [{ field: "benefit_id", value: row.id }];
	const [products, groups, grantRows, fileRows, events] = await Promise.all([
		readBenefitProducts(ctx, [row.id]),
		ctx.adapter.countBy({
			model: "benefit_grants",
			groupBy: "status",
			where: ofBenefit,
		}),
		ctx.adapter.findMany({
			model: "benefit_grants",
			where: ofBenefit,
			limit: DETAIL_RELATED_LIMIT,
			sortBy: { field: "id", direction: "desc" },
		}),
		row.type === "FILE_DOWNLOADS"
			? ctx.adapter.findMany({
					model: "benefit_files",
					where: ofBenefit,
					limit: UNCAPPED,
					sortBy: { field: "created_at", direction: "asc" },
				})
			: [],
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "benefit",
			object_id: row.id,
		}),
	]);

	const grantCounts: BenefitDetail["grantCounts"] = {
		PENDING: 0,
		GRANTED: 0,
		FAILED: 0,
		REVOKED: 0,
	};
	for (const group of groups) {
		const status = benefitGrantStatusSchema.safeParse(group.key);
		if (status.success) grantCounts[status.data] = group.count;
	}
	const linked = products.get(row.id) ?? [];

	// SAFETY: adapter.findMany without select returns complete benefit_grants rows.
	const grants = grantRows as BenefitGrantRow[];
	// SAFETY: adapter.findMany without select returns complete benefit_files rows.
	const files = fileRows as BenefitFileRow[];
	return {
		benefit: {
			...toBenefitSummary(
				row,
				linked.length,
				grantCounts.GRANTED,
				grantCounts.REVOKED,
			),
			properties: row.properties,
			metadata: row.metadata ?? null,
			updatedAt: isoFromDate(row.updated_at),
			deletedAt: isoFromDate(row.deleted_at),
		},
		products: linked.map((product) => ({
			id: `${PRODUCT_ID_PREFIX}${product.id}`,
			name: product.name,
			active: product.active,
		})),
		grantCounts,
		grants: await toBenefitGrantSummaries(ctx, grants, {
			benefits: new Map([[row.id, row]]),
		}),
		files: files.map((file) => ({
			id: `${BENEFIT_FILE_ID_PREFIX}${file.id}`,
			filename: file.filename,
			size: Number(file.size),
			contentType: file.content_type,
			createdAt: isoFromUnix(unixFromDate(file.created_at)),
		})),
		events: events.data.map(toEventSummary),
	};
};

const readGrantEvents = async (
	ctx: DomainContext,
	grantId: string,
): Promise<EventSummary[]> => {
	const found = await ctx.adapter.findMany({
		model: "events",
		where: [
			{ field: "object_type", value: "benefit_grant" },
			{ field: "object_id", value: grantId },
		],
		limit: DETAIL_RELATED_LIMIT,
		sortBy: { field: "created_at", direction: "desc" },
	});
	// SAFETY: adapter.findMany without select returns complete events rows.
	return (found as EventRow[]).map((event) => ({
		id: `${EVENT_ID_PREFIX}${event.id}`,
		type: event.type,
		objectType: event.object_type,
		objectId: event.object_id,
		deliveryCount: event.delivery_count,
		lastDeliveryStatus: event.last_delivery_status,
		successfulDeliveries: event.successful_deliveries,
		failedDeliveries: event.failed_deliveries,
		createdAt: isoFromUnix(unixFromDate(event.created_at)),
	}));
};

const readGrantChain = async (
	ctx: DomainContext,
	row: BenefitGrantRow,
): Promise<BenefitGrantDetail["chain"]> => {
	const [attached, subscription, intent] = await Promise.all([
		ctx.adapter.findMany({
			model: "product_benefits",
			where: [{ field: "benefit_id", value: row.benefit_id }],
			limit: UNCAPPED,
		}),
		row.subscription_id === null
			? null
			: ctx.internalAdapter.findSubscriptionById(row.subscription_id),
		row.payment_intent_id === null
			? null
			: ctx.internalAdapter.findPaymentIntentById(row.payment_intent_id),
	]);
	const attachedIds = new Set(
		attached.flatMap((link) =>
			link.product_id === undefined
				? []
				: [`${PRODUCT_ID_PREFIX}${link.product_id}`],
		),
	);

	let purchasedIds: string[] = [];
	if (subscription !== null) {
		purchasedIds = subscription.items.map((item) => item.price.product_id);
	} else if (row.payment_intent_id !== null) {
		const sessions = await ctx.adapter.findMany({
			model: "checkout_sessions",
			where: [
				{
					field: "payment_intent_id",
					value: row.payment_intent_id,
				},
			],
			limit: UNCAPPED,
		});
		const sessionIds = sessions.flatMap((session) =>
			session.id === undefined ? [] : [session.id],
		);
		const lines =
			sessionIds.length === 0
				? []
				: await ctx.adapter.findMany({
						model: "checkout_session_line_items",
						where: [{ field: "session_id", value: sessionIds, operator: "in" }],
						limit: UNCAPPED,
					});
		const prices = await readPricesById(
			ctx,
			lines.flatMap((line) =>
				line.price_id === undefined ? [] : [publicPriceId(line.price_id)],
			),
		);
		purchasedIds = [...prices.values()].map((price) => price.productId);
	}
	const grantingProductId =
		purchasedIds.find((id) => attachedIds.has(id)) ?? null;
	const [firstItem] = subscription === null ? [] : itemsInOrder(subscription);
	const names = await readProductNames(ctx, [
		...(grantingProductId === null ? [] : [grantingProductId]),
		...(firstItem === undefined ? [] : [firstItem.price.product_id]),
	]);

	// SAFETY: subscriptions.status is constrained by the database schema to SubscriptionStatus values.
	return {
		product:
			grantingProductId === null
				? null
				: {
						id: grantingProductId,
						name: names.get(grantingProductId) ?? grantingProductId,
					},
		subscription:
			subscription === null
				? null
				: {
						id: `${SUBSCRIPTION_ID_PREFIX}${row.subscription_id}`,
						status: subscription.status as SubscriptionStatus,
						productName:
							firstItem === undefined
								? null
								: (names.get(firstItem.price.product_id) ?? null),
					},
		paymentIntent:
			intent === null
				? null
				: {
						id: `${INTENT_ID_PREFIX}${row.payment_intent_id}`,
						status: intent.status,
						amount: intent.amount,
						currency: intent.currency,
					},
	};
};

export const readBenefitGrantDetail = async (
	ctx: DomainContext,
	grantId: string,
): Promise<BenefitGrantDetail> => {
	if (!benefitGrantIdSchema.safeParse(grantId).success) {
		throw new StudioDomainError(
			"unknown_benefit_grant",
			`"${grantId}" is not a benefit grant id.`,
		);
	}

	const physicalId = grantId.slice(BENEFIT_GRANT_ID_PREFIX.length);
	const [found] = await ctx.adapter.findMany({
		model: "benefit_grants",
		where: [{ field: "id", value: physicalId }],
		limit: 1,
	});
	if (found === undefined) {
		throw new StudioDomainError(
			"unknown_benefit_grant",
			`no benefit grant "${grantId}" on this instance.`,
		);
	}
	// SAFETY: adapter.findMany without select returns complete benefit_grants rows.
	const row = found as BenefitGrantRow;

	const ofGrant: DomainWhere[] = [{ field: "benefit_grant_id", value: row.id }];
	const [fulfillmentRows, keyRows] = await Promise.all([
		ctx.adapter.findMany({
			model: "benefit_fulfillments",
			where: ofGrant,
			limit: UNCAPPED,
			sortBy: { field: "created_at", direction: "asc" },
		}),
		ctx.adapter.findMany({
			model: "license_keys",
			where: ofGrant,
			limit: UNCAPPED,
			sortBy: { field: "created_at", direction: "desc" },
		}),
	]);
	// SAFETY: adapter.findMany without select returns complete benefit_fulfillments rows.
	const fulfillments = fulfillmentRows as BenefitFulfillmentRow[];
	// SAFETY: adapter.findMany without select returns complete license_keys rows.
	const licenseKeyRows = keyRows as LicenseKeyRow[];

	// SAFETY: benefit_fulfillments.status is constrained by the database schema to BenefitFulfillmentStatus values.
	const [lookups, events, chain] = await Promise.all([
		readGrantLookups(ctx, [row], {
			fulfillments: new Map([
				[
					row.id,
					fulfillments.reduce<BenefitFulfillmentStatus | null>(
						(worst, fulfillment) =>
							worseFulfillment(
								worst,
								fulfillment.status as BenefitFulfillmentStatus,
							),
						null,
					),
				],
			]),
		}),
		readGrantEvents(ctx, row.id),
		readGrantChain(ctx, row),
	]);

	// SAFETY: benefit_fulfillments.status is constrained by the database schema to BenefitFulfillmentStatus values.
	return {
		grant: {
			...toBenefitGrantSummary(row, lookups),
			error: row.error,
			properties: row.properties,
			updatedAt: isoFromDate(row.updated_at),
		},
		fulfillments: fulfillments.map((fulfillment) => ({
			id: `${BENEFIT_FULFILLMENT_ID_PREFIX}${fulfillment.id}`,
			provider: fulfillment.provider,
			status: fulfillment.status as BenefitFulfillmentStatus,
			attempts: fulfillment.attempts,
			lastError: fulfillment.last_error,
			externalRef: fulfillment.external_ref,
			deliveredAt: isoFromDate(fulfillment.delivered_at),
			createdAt: isoFromUnix(unixFromDate(fulfillment.created_at)),
			updatedAt: isoFromDate(fulfillment.updated_at),
		})),
		licenseKeys: licenseKeyRows.map((key) => ({
			id: `${LICENSE_KEY_ID_PREFIX}${key.id}`,
			displayKey: key.display_key,
			status: key.status,
			expiresAt: isoFromDate(key.expires_at),
			createdAt: isoFromUnix(unixFromDate(key.created_at)),
		})),
		chain,
		events,
	};
};

const readCustomerBenefitGrants = async (
	ctx: DomainContext,
	customerUuid: string,
): Promise<CustomerDetail["benefitGrants"]> => {
	const found = await ctx.adapter.findMany({
		model: "benefit_grants",
		where: [{ field: "customer_id", value: customerUuid }],
		limit: CUSTOMER_DETAIL_RELATED_LIMIT,
		sortBy: { field: "id", direction: "desc" },
	});
	// SAFETY: adapter.findMany without select returns complete benefit_grants rows.
	return toBenefitGrantSummaries(ctx, found as BenefitGrantRow[]);
};

const USAGE_ALERT_ID_PREFIX = "ua_";

type UsageAlertRow = {
	id: string;
	meter_id: string | null;
	subscription_item_id: string | null;
	usage_limit: number | null;
	thresholds: unknown;
	stop_at_limit: boolean;
	created_at: Date;
};

const usageAlertThresholdsOf = (
	value: unknown,
): CustomerDetail["usageAlerts"][number]["thresholds"] => {
	const parsed = z.array(usageAlertThresholdSchema).safeParse(value);
	return parsed.success ? parsed.data : [];
};

const readCustomerUsageAlerts = async (
	ctx: DomainContext,
	customerUuid: string,
): Promise<CustomerDetail["usageAlerts"]> => {
	// SAFETY: adapter.findMany without select returns complete usage_alerts rows.
	const found = (await ctx.adapter.findMany({
		model: "usage_alerts",
		where: [{ field: "customer_id", value: customerUuid }],
		limit: DETAIL_RELATED_LIMIT,
		sortBy: { field: "id", direction: "desc" },
	})) as UsageAlertRow[];
	const meterIds = uniqueIds(found.map((row) => row.meter_id));
	const itemIds = uniqueIds(found.map((row) => row.subscription_item_id));
	const [meters, items] = await Promise.all([
		meterIds.length === 0
			? []
			: ctx.adapter.findMany({
					model: "meters",
					where: [{ field: "id", value: meterIds, operator: "in" }],
					limit: meterIds.length,
				}),
		itemIds.length === 0
			? []
			: ctx.adapter.findMany({
					model: "subscription_items",
					where: [{ field: "id", value: itemIds, operator: "in" }],
					limit: itemIds.length,
				}),
	]);
	const meterNames = new Map(
		meters.flatMap((meter) =>
			meter.id === undefined || meter.name === undefined
				? []
				: [[meter.id, meter.name] as const],
		),
	);
	const itemSubscriptions = new Map(
		items.flatMap((item) =>
			item.id === undefined || item.subscription_id === undefined
				? []
				: [[item.id, item.subscription_id] as const],
		),
	);
	return found.map((row) => {
		const subscriptionUuid =
			row.subscription_item_id === null
				? undefined
				: itemSubscriptions.get(row.subscription_item_id);
		return {
			id: `${USAGE_ALERT_ID_PREFIX}${row.id}`,
			meterId: prefixedOrNull(METER_ID_PREFIX, row.meter_id),
			meterName:
				row.meter_id === null ? null : (meterNames.get(row.meter_id) ?? null),
			subscriptionItemId: prefixedOrNull(
				SUBSCRIPTION_ITEM_ID_PREFIX,
				row.subscription_item_id,
			),
			subscriptionId:
				subscriptionUuid === undefined
					? null
					: `${SUBSCRIPTION_ID_PREFIX}${subscriptionUuid}`,
			limit: row.usage_limit,
			thresholds: usageAlertThresholdsOf(row.thresholds),
			stopAtLimit: row.stop_at_limit,
			createdAt: isoFromUnix(unixFromDate(row.created_at)),
		};
	});
};

const readProductBenefits = async (
	ctx: DomainContext,
	productUuid: string,
): Promise<ProductDetail["benefits"]> => {
	const found = await ctx.adapter.findMany({
		model: "product_benefits",
		where: [{ field: "product_id", value: productUuid }],
		limit: UNCAPPED,
		sortBy: { field: "id", direction: "asc" },
	});
	// SAFETY: adapter.findMany without select returns complete product_benefits rows.
	const links = found as ProductBenefitRow[];
	const benefits = await readBenefitsById(
		ctx,
		links.map((link) => link.benefit_id),
	);
	return links.flatMap((link) => {
		const benefit = benefits.get(link.benefit_id);
		// SAFETY: benefits.type is constrained by the database schema to BenefitType values.
		return benefit === undefined || benefit.deleted
			? []
			: [
					{
						id: `${BENEFIT_ID_PREFIX}${benefit.id}`,
						name: benefit.name,
						type: benefit.type as BenefitType,
						state: benefitStateOf(benefit),
					},
				];
	});
};

const optionalNonEmptyString = z.string().min(1).catch("");

const nonEmptyOrNull = (value: string | undefined): string | null =>
	value !== undefined && value !== "" ? value : null;

const eventDataSchema = z.object({
	domain: z.string().optional().catch(undefined),
	resource: z
		.object({
			number: optionalNonEmptyString.optional(),
			name: optionalNonEmptyString.optional(),
			email: optionalNonEmptyString.optional(),
			customer_id: optionalNonEmptyString.optional(),
			customer: optionalNonEmptyString.optional(),
		})
		.optional()
		.catch(undefined),
	related: z
		.object({
			customerId: optionalNonEmptyString.optional(),
		})
		.optional()
		.catch(undefined),
	request: z
		.object({
			method: optionalNonEmptyString.optional(),
			route: optionalNonEmptyString.optional(),
			requestId: optionalNonEmptyString.optional(),
		})
		.optional()
		.catch(undefined),
});

type ParsedEventData = z.infer<typeof eventDataSchema>;

const parseEventData = (value: unknown): ParsedEventData | null => {
	const parsed = eventDataSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
};

const objectLabelOf = (
	resource: ParsedEventData["resource"],
): string | null => {
	if (resource === undefined) return null;
	return (
		nonEmptyOrNull(resource.number) ??
		nonEmptyOrNull(resource.name) ??
		nonEmptyOrNull(resource.email) ??
		null
	);
};

const eventCustomerIdOf = (
	event: SdkEventFull,
	resource: ParsedEventData["resource"],
	related: ParsedEventData["related"],
): string | null => {
	const found =
		event.object_type === "customer"
			? event.object_id
			: (nonEmptyOrNull(resource?.customer_id) ??
				nonEmptyOrNull(resource?.customer) ??
				nonEmptyOrNull(related?.customerId));
	if (found === null) return null;
	return found.startsWith(CUSTOMER_ID_PREFIX)
		? found
		: `${CUSTOMER_ID_PREFIX}${found}`;
};

const eventCausedByOf = (
	event: SdkEventFull,
	data: ParsedEventData | null,
): EventList["data"][number]["causedBy"] => {
	const request = data?.request;
	if (request !== undefined) {
		return {
			kind: "api",
			method: nonEmptyOrNull(request.method),
			route: nonEmptyOrNull(request.route),
			requestId: nonEmptyOrNull(request.requestId) ?? event.request_id,
		};
	}
	return {
		kind: data?.domain === "test_clock" ? "test_clock" : "system",
		method: null,
		route: null,
		requestId: event.request_id,
	};
};

export const toEventListRows = async (
	ctx: DomainContext,
	events: SdkEventFull[],
): Promise<EventList["data"]> => {
	const extras = events.map((event) => {
		const data = parseEventData(event.data);
		const resource = data?.resource;
		const related = data?.related;
		return {
			event,
			objectLabel: objectLabelOf(resource),
			customerId: eventCustomerIdOf(event, resource, related),
			causedBy: eventCausedByOf(event, data),
		};
	});
	const names = await readCustomerNames(
		ctx,
		extras.flatMap((extra) =>
			extra.customerId === null ? [] : [extra.customerId],
		),
	);

	return extras.map((extra) => ({
		...toEventSummary(extra.event),
		objectLabel: extra.objectLabel,
		customerId: extra.customerId,
		customerName:
			extra.customerId === null ? null : (names.get(extra.customerId) ?? null),
		causedBy: extra.causedBy,
	}));
};

type EventFilter = {
	type?: string;
	object_type?: string;
	object_id?: string;
};

export const readEvents = async (
	ctx: DomainContext,
	query: EventListQuery,
): Promise<EventList> => {
	const where: EventFilter = {};
	if (query.type !== undefined) where.type = query.type;
	if (query.objectType !== undefined) where.object_type = query.objectType;
	if (query.objectId !== undefined) where.object_id = query.objectId;

	const page = await ctx.internalAdapter.listEvents(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
		query.order,
	);

	return {
		data: await toEventListRows(ctx, page.data),
		hasMore: page.has_more,
	};
};

export const readEventDetail = async (
	ctx: DomainContext,
	eventId: string,
): Promise<EventDetail> => {
	if (!eventIdSchema.safeParse(eventId).success) {
		throw new StudioDomainError(
			"unknown_event",
			`"${eventId}" is not an event id.`,
		);
	}

	const event = await ctx.internalAdapter.findEventById(eventId);
	if (event === null) {
		throw new StudioDomainError(
			"unknown_event",
			`no event "${eventId}" on this instance.`,
		);
	}

	const physicalId = event.id.slice(EVENT_ID_PREFIX.length);
	const deliveries =
		await ctx.internalAdapter.findWebhookDeliveriesByEvent(physicalId);
	const deliveredTo = new Set(
		deliveries.map((delivery) => delivery.endpoint_id),
	);
	const endpoints = await ctx.internalAdapter.listWebhookEndpoints(100);
	const skippedEndpoints = endpoints.data.flatMap((endpoint) => {
		if (deliveredTo.has(endpoint.id)) return [];
		const reason = endpoint.enabled_events.includes(event.type)
			? endpoint.created_at > event.created_at
				? ("created_after" as const)
				: endpoint.is_active
					? null
					: ("disabled" as const)
			: ("not_subscribed" as const);
		return reason === null
			? []
			: [
					{
						id: endpoint.id,
						url: endpoint.url,
						description: endpoint.description,
						reason,
					},
				];
	});

	return {
		event: {
			...toEventSummary(event),
			data: event.data,
			redactedAt: isoOrNull(event.redacted_at ?? null),
			apiVersion: event.api_version,
			idempotencyKey: event.idempotency_key,
			requestId: event.request_id,
			lastDeliveredAt:
				event.last_delivered_at === null
					? null
					: isoFromUnix(event.last_delivered_at),
			causedBy: eventCausedByOf(event, parseEventData(event.data)),
		},
		deliveries: [...deliveries]
			.sort((a, b) => b.created_at - a.created_at)
			.map(toDeliverySummary),
		skippedEndpoints,
	};
};

const readDeliveryCounts = async (
	ctx: DomainContext,
	endpointIds: string[],
	filters: DomainWhere[],
): Promise<Map<string, number>> => {
	if (endpointIds.length === 0) return new Map();
	const groups = await ctx.adapter.countBy({
		model: "webhook_deliveries",
		groupBy: "endpoint_id",
		where: [
			{
				field: "endpoint_id",
				value: endpointIds.map((id) => id.slice(ENDPOINT_ID_PREFIX.length)),
				operator: "in",
			},
			...filters,
		],
	});
	return new Map(
		groups.map((group) => [
			`${ENDPOINT_ID_PREFIX}${String(group.key)}`,
			group.count,
		]),
	);
};

const readLastDeliveries = async (
	ctx: DomainContext,
	endpointIds: string[],
): Promise<
	Map<string, NonNullable<WebhookEndpointList["data"][number]["lastDelivery"]>>
> => {
	const latest = await Promise.all(
		endpointIds.map(async (id) => {
			const page = await ctx.internalAdapter.listWebhookDeliveries(
				1,
				undefined,
				undefined,
				{ endpoint_id: id },
			);
			return [id, page.data[0]] as const;
		}),
	);
	// SAFETY: webhook_deliveries.status is constrained by the database schema to DeliverySummary["status"].
	return new Map(
		latest.flatMap(([id, delivery]) =>
			delivery === undefined
				? []
				: [
						[
							id,
							{
								id: delivery.id,
								status: delivery.status as DeliverySummary["status"],
								statusCode: delivery.status_code,
								at: isoFromUnix(
									delivery.delivered_at ??
										delivery.updated_at ??
										delivery.created_at,
								),
							},
						] as const,
					],
		),
	);
};

type WebhookEndpointFilter = { is_active?: boolean };

export const readWebhookEndpoints = async (
	ctx: DomainContext,
	query: WebhookEndpointListQuery,
	now: Date,
): Promise<WebhookEndpointList> => {
	const where: WebhookEndpointFilter = {};
	if (query.active !== undefined) where.is_active = query.active;

	const page = await ctx.internalAdapter.listWebhookEndpoints(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
		query.order,
	);

	const ids = page.data.map((endpoint) => endpoint.id);
	const createdSince: DomainWhere = {
		field: "created_at",
		value: new Date(now.getTime() - OVERVIEW_WINDOW_MS),
		operator: "gte",
	};
	const [failed, total, retrying, last] = await Promise.all([
		readDeliveryCounts(ctx, ids, [
			{ field: "status", value: STATUS.failedWebhook },
			createdSince,
		]),
		readDeliveryCounts(ctx, ids, [createdSince]),
		readDeliveryCounts(ctx, ids, [
			{ field: "status", value: STATUS.retryingWebhook },
		]),
		readLastDeliveries(ctx, ids),
	]);
	return {
		data: page.data.map((endpoint) => ({
			...toEndpointSummary(endpoint),
			enabledEventCount: endpoint.enabled_events.length,
			failedDeliveries24h: failed.get(endpoint.id) ?? 0,
			totalDeliveries24h: total.get(endpoint.id) ?? 0,
			pendingRetries: retrying.get(endpoint.id) ?? 0,
			lastDelivery: last.get(endpoint.id) ?? null,
		})),
		hasMore: page.has_more,
	};
};

export const readWebhookEndpointDetail = async (
	ctx: DomainContext,
	endpointId: string,
): Promise<WebhookEndpointDetail> => {
	if (!webhookEndpointIdSchema.safeParse(endpointId).success) {
		throw new StudioDomainError(
			"unknown_webhook_endpoint",
			`"${endpointId}" is not a webhook endpoint id.`,
		);
	}

	const endpoint =
		await ctx.internalAdapter.findWebhookEndpointById(endpointId);
	if (endpoint === null) {
		throw new StudioDomainError(
			"unknown_webhook_endpoint",
			`no webhook endpoint "${endpointId}" on this instance.`,
		);
	}

	return { endpoint: toEndpointFull(endpoint) };
};

export const readWebhookDeliveries = async (
	ctx: DomainContext,
	query: DeliveryListQuery,
): Promise<DeliveryList> => {
	const where: DeliveryFilter = {};
	if (query.endpointId !== undefined) where.endpoint_id = query.endpointId;
	if (query.status !== undefined) where.status = oneOrMany(query.status);

	const createdAfter =
		query.createdAfter === undefined ? null : Date.parse(query.createdAfter);
	const forward = query.endingBefore === undefined;
	const pageSize =
		createdAfter !== null && forward ? query.limit + 1 : query.limit;
	const page = await ctx.internalAdapter.listWebhookDeliveries(
		pageSize,
		query.startingAfter,
		query.endingBefore,
		where,
		query.order,
	);
	if (createdAfter === null) {
		return { data: page.data.map(toDeliverySummary), hasMore: page.has_more };
	}
	const kept = page.data.filter(
		(delivery) => delivery.created_at * 1000 >= createdAfter,
	);
	if (!forward) {
		return { data: kept.map(toDeliverySummary), hasMore: page.has_more };
	}
	return {
		data: kept.slice(0, query.limit).map(toDeliverySummary),
		hasMore: kept.length > query.limit,
	};
};

export const readWebhookDeliveryDetail = async (
	ctx: DomainContext,
	deliveryId: string,
): Promise<WebhookDeliveryDetail> => {
	if (!webhookDeliveryIdSchema.safeParse(deliveryId).success) {
		throw new StudioDomainError(
			"unknown_webhook_delivery",
			`"${deliveryId}" is not a webhook delivery id.`,
		);
	}

	const delivery =
		await ctx.internalAdapter.findWebhookDeliveryById(deliveryId);
	if (delivery === null) {
		throw new StudioDomainError(
			"unknown_webhook_delivery",
			`no webhook delivery "${deliveryId}" on this instance.`,
		);
	}

	const [event, endpoint] = await Promise.all([
		ctx.internalAdapter.findEventById(delivery.event_id),
		ctx.internalAdapter.findWebhookEndpointById(delivery.endpoint_id),
	]);

	return {
		delivery: {
			...toDeliverySummary(delivery),
			responseBody: delivery.response_body,
			error: delivery.error,
			headers: delivery.headers ?? {},
			payload: delivery.payload,
			payloadRedactedAt: isoOrNull(delivery.payload_redacted_at ?? null),
			updatedAt: isoFromUnix(delivery.updated_at ?? delivery.created_at),
		},
		event: event === null ? null : toEventSummary(event),
		endpoint: endpoint === null ? null : toEndpointSummary(endpoint),
	};
};

export const PRODUCT_ID_PREFIX = "prod_";
export const PRICE_ID_PREFIX = "price_";
const METER_ID_PREFIX = "mtr_";

const ARCHIVED_PRICES_LIMIT = 25;

export const ARCHIVED_PRICE: DomainWhere = {
	field: "archived_at",
	value: new Date(0),
	operator: "gt",
};

const LIVE_PRICE: DomainWhere = { field: "archived_at", value: null };

const PRICE_STATUS_WHERE: Record<PriceStatus, DomainWhere[]> = {
	active: [LIVE_PRICE, { field: "active", value: true }],
	inactive: [LIVE_PRICE, { field: "active", value: false }],
	archived: [ARCHIVED_PRICE],
};

const PRICE_STATUS_HOLDS: Record<PriceStatus, (row: PriceRow) => boolean> = {
	active: (row) => row.archived_at === null && row.active,
	inactive: (row) => row.archived_at === null && !row.active,
	archived: (row) => row.archived_at !== null && row.archived_at.getTime() > 0,
};

type FacetWhere = Readonly<Record<string, readonly DomainWhere[]>>;

type FacetCounter = {
	model: CountableModel;
	where: FacetWhere;
	whereAt?: (now: Date) => FacetWhere;
};

const openInvoiceDue = (due: InvoiceDue, now: Date): DomainWhere[] => [
	{ field: "status", value: "OPEN" },
	...(due === "past"
		? [{ field: "due_date", value: now, operator: "lt" as const }]
		: [
				{
					field: "due_date",
					value: now,
					operator: "gte" as const,
					connector: "OR" as const,
				},
				{ field: "due_date", value: null, connector: "OR" as const },
			]),
];

const columnFacet = (
	model: CountableModel,
	column: string,
	values: readonly string[],
	base: readonly DomainWhere[] = [],
): FacetCounter => ({
	model,
	where: Object.fromEntries(
		values.map((value) => [value, [...base, { field: column, value }]]),
	),
});

type FacetCounters = {
	[R in FacetResource]: { [F in FacetField<R>]: FacetCounter };
};

const INVOICE_STATUS_FACET = columnFacet(
	"invoices",
	"status",
	FACET_VALUES.invoices.status,
);

const FACET_COUNTERS = {
	invoices: {
		status: {
			...INVOICE_STATUS_FACET,
			whereAt: (now) => ({
				OPEN: openInvoiceDue("current", now),
				PAST_DUE: openInvoiceDue("past", now),
			}),
		},
	},
	subscriptions: {
		status: columnFacet(
			"subscriptions",
			"status",
			FACET_VALUES.subscriptions.status,
		),
	},
	payment_intents: {
		status: columnFacet(
			"payment_intents",
			"status",
			FACET_VALUES.payment_intents.status,
		),
	},
	transactions: {
		status: columnFacet(
			"transactions",
			"status",
			FACET_VALUES.transactions.status,
		),
		type: columnFacet("transactions", "type", FACET_VALUES.transactions.type),
	},
	credit_notes: {
		status: columnFacet(
			"credit_notes",
			"status",
			FACET_VALUES.credit_notes.status,
		),
		outcome: columnFacet(
			"credit_notes",
			"outcome",
			FACET_VALUES.credit_notes.outcome,
		),
	},
	payouts: {
		status: columnFacet("payouts", "status", FACET_VALUES.payouts.status),
	},
	payment_methods: {
		state: { model: "payment_methods", where: PAYMENT_METHOD_STATE_WHERE },
	},
	benefits: {
		type: columnFacet(
			"benefits",
			"type",
			FACET_VALUES.benefits.type,
			LIVE_BENEFITS,
		),
		state: { model: "benefits", where: BENEFIT_STATE_WHERE },
	},
	benefit_grants: {
		status: columnFacet(
			"benefit_grants",
			"status",
			FACET_VALUES.benefit_grants.status,
		),
	},
	webhook_deliveries: {
		status: columnFacet(
			"webhook_deliveries",
			"status",
			FACET_VALUES.webhook_deliveries.status,
		),
	},
	checkout_sessions: {
		status: columnFacet(
			"checkout_sessions",
			"status",
			FACET_VALUES.checkout_sessions.status,
		),
	},
	prices: {
		status: { model: "prices", where: PRICE_STATUS_WHERE },
		type: columnFacet("prices", "type", FACET_VALUES.prices.type, [LIVE_PRICE]),
		model: columnFacet("prices", "model", FACET_VALUES.prices.model, [
			LIVE_PRICE,
		]),
	},
} satisfies FacetCounters;

export const readFacetCounts = async (
	ctx: DomainContext,
	query: FacetQuery,
): Promise<FacetCounts> => {
	const counters: Readonly<Record<string, FacetCounter>> =
		FACET_COUNTERS[query.resource];
	const counter = counters[query.field];
	if (counter === undefined) {
		throw new StudioDomainError(
			"invalid_query",
			`${query.resource} has no facet counts for "${query.field}".`,
		);
	}
	const counts = await Promise.all(
		Object.entries({
			...counter.where,
			...counter.whereAt?.(new Date()),
		}).map(
			async ([value, where]) =>
				[
					value,
					await ctx.adapter.count({ model: counter.model, where: [...where] }),
				] as const,
		),
	);
	return {
		resource: query.resource,
		field: query.field,
		counts: Object.fromEntries(counts),
	};
};

export const unixFromDate = (date: Date): number =>
	Math.floor(date.getTime() / 1000);

const productFromRow = (
	row: ProductRow,
	defaultPrice: SdkPrice | null,
): SdkProduct => ({
	id: `${PRODUCT_ID_PREFIX}${row.id}`,
	name: row.name,
	description: row.description,
	type: row.type,
	images: row.images,
	active: row.active,
	metadata: row.metadata,
	marketing_features: row.marketing_features,
	package_dimensions: row.package_dimensions,
	shippable: row.shippable,
	url: row.url,
	default_price: defaultPrice,
	created_at: unixFromDate(row.created_at),
	updated_at: unixFromDate(row.updated_at),
});

export const priceFromRow = (row: PriceRow): SdkPrice => ({
	id: `${PRICE_ID_PREFIX}${row.id}`,
	product_id: `${PRODUCT_ID_PREFIX}${row.product_id}`,
	unit_amount: row.unit_amount,
	currency: row.currency,
	type: row.type,
	pricing_model: row.model,
	billing_interval: row.billing_interval,
	billing_interval_count: row.billing_interval_count,
	active: row.active,
	archived_at: row.archived_at === null ? null : unixFromDate(row.archived_at),
	created_at: unixFromDate(row.created_at),
});

const readPriceCounts = async (
	ctx: DomainContext,
	productIds: string[],
): Promise<Map<string, number>> => {
	if (productIds.length === 0) return new Map();
	const groups = await ctx.adapter.countBy({
		model: "prices",
		groupBy: "product_id",
		where: [
			{
				field: "product_id",
				value: productIds.map((id) => id.slice(PRODUCT_ID_PREFIX.length)),
				operator: "in",
			},
			{ field: "active", value: true },
		],
	});
	return new Map(
		groups.map((group) => [
			`${PRODUCT_ID_PREFIX}${String(group.key)}`,
			group.count,
		]),
	);
};

const readLiveSubscribersByPrice = async (
	ctx: DomainContext,
	physicalPriceIds: string[],
): Promise<Map<string, Set<string>>> => {
	const subscribers = new Map<string, Set<string>>();
	if (physicalPriceIds.length === 0) return subscribers;
	const items = await ctx.adapter.findMany({
		model: "subscription_items",
		where: [
			{ field: "price_id", value: physicalPriceIds, operator: "in" },
			{ field: "ended_at", value: null },
		],
		limit: UNCAPPED,
	});
	const subscriptionIds = [
		...new Set(items.flatMap((item) => item.subscription_id ?? [])),
	];
	if (subscriptionIds.length === 0) return subscribers;
	const live = await ctx.adapter.findMany({
		model: "subscriptions",
		where: [
			{ field: "id", value: subscriptionIds, operator: "in" },
			{ field: "status", value: LIVE_SUBSCRIPTION_STATUSES, operator: "in" },
		],
		limit: UNCAPPED,
	});
	const liveIds = new Set(live.flatMap((row) => row.id ?? []));
	for (const item of items) {
		if (
			item.price_id === undefined ||
			item.subscription_id === undefined ||
			!liveIds.has(item.subscription_id)
		) {
			continue;
		}
		const set = subscribers.get(item.price_id) ?? new Set<string>();
		set.add(item.subscription_id);
		subscribers.set(item.price_id, set);
	}
	return subscribers;
};

const readTierCounts = async (
	ctx: DomainContext,
	prices: ReadonlyArray<{ id: string; pricing_model: string }>,
): Promise<Map<string, number>> => {
	const tiered = prices.filter(
		(price) =>
			price.pricing_model === "TIERED" || price.pricing_model === "VOLUME",
	);
	const counts = await Promise.all(
		tiered.map(
			async (price) =>
				[
					price.id,
					(
						await ctx.internalAdapter.findPriceTiersByPrice(
							price.id.slice(PRICE_ID_PREFIX.length),
						)
					).data.length,
				] as const,
		),
	);
	return new Map(counts);
};

const readProductSubscriptionCounts = async (
	ctx: DomainContext,
	productIds: string[],
): Promise<Map<string, number>> => {
	if (productIds.length === 0) return new Map();
	// SAFETY: adapter.findMany without select returns complete prices rows.
	const prices = (await ctx.adapter.findMany({
		model: "prices",
		where: [
			{
				field: "product_id",
				value: productIds.map((id) => id.slice(PRODUCT_ID_PREFIX.length)),
				operator: "in",
			},
		],
		limit: UNCAPPED,
	})) as PriceRow[];
	const subscribers = await readLiveSubscribersByPrice(
		ctx,
		prices.map((price) => price.id),
	);
	const byProduct = new Map<string, Set<string>>();
	for (const price of prices) {
		const set = byProduct.get(price.product_id) ?? new Set<string>();
		for (const id of subscribers.get(price.id) ?? []) set.add(id);
		byProduct.set(price.product_id, set);
	}
	return new Map(
		[...byProduct].map(([productId, set]) => [
			`${PRODUCT_ID_PREFIX}${productId}`,
			set.size,
		]),
	);
};

const readProductBenefitCounts = async (
	ctx: DomainContext,
	productIds: string[],
): Promise<Map<string, number>> => {
	if (productIds.length === 0) return new Map();
	// SAFETY: adapter.findMany without select returns complete product_benefits rows.
	const links = (await ctx.adapter.findMany({
		model: "product_benefits",
		where: [
			{
				field: "product_id",
				value: productIds.map((id) => id.slice(PRODUCT_ID_PREFIX.length)),
				operator: "in",
			},
		],
		limit: UNCAPPED,
	})) as ProductBenefitRow[];
	const counts = new Map<string, number>();
	for (const link of links) {
		const id = `${PRODUCT_ID_PREFIX}${link.product_id}`;
		counts.set(id, (counts.get(id) ?? 0) + 1);
	}
	return counts;
};

const withPriceCounts = async (
	ctx: DomainContext,
	products: SdkProduct[],
): Promise<ProductListRow[]> => {
	const ids = products.map((product) => product.id);
	const defaults = products.flatMap((product) =>
		product.default_price === null ? [] : [product.default_price],
	);
	const [counts, subscriptions, benefits, tiers] = await Promise.all([
		readPriceCounts(ctx, ids),
		readProductSubscriptionCounts(ctx, ids),
		readProductBenefitCounts(ctx, ids),
		readTierCounts(ctx, defaults),
	]);
	return products.map((product) => ({
		...toProductSummary(product),
		priceCount: counts.get(product.id) ?? 0,
		subscriptionCount: subscriptions.get(product.id) ?? 0,
		benefitCount: benefits.get(product.id) ?? 0,
		defaultPriceTierCount:
			product.default_price === null
				? null
				: (tiers.get(product.default_price.id) ?? null),
		updatedAt:
			product.updated_at === null ? null : isoFromUnix(product.updated_at),
	}));
};

const searchProducts = async (
	ctx: DomainContext,
	query: ProductListQuery,
	term: string,
): Promise<ProductList> => {
	const lowered = term.toLowerCase();
	const {
		direction,
		backward,
		bound: start,
	} = cursorWindow(query, PRODUCT_ID_PREFIX);
	let bound = start;

	const filters: DomainWhere[] = [
		{ field: "deleted", value: false },
		{ field: "name", value: caseFoldedPattern(term), operator: "contains" },
	];
	if (query.active !== undefined) {
		filters.push({ field: "active", value: query.active });
	}

	const matched: ProductRow[] = [];
	for (;;) {
		const where =
			bound === null ? filters : [...filters, pastBound(direction, bound)];
		const page = await ctx.adapter.findMany({
			model: "products",
			where,
			limit: SEARCH_SCAN_BATCH,
			sortBy: { field: "id", direction },
		});
		// SAFETY: adapter.findMany without select returns complete products rows.
		const rows = page as ProductRow[];
		for (const row of rows) {
			if (includesTerm(row.name, lowered)) matched.push(row);
		}

		if (matched.length > query.limit || rows.length < SEARCH_SCAN_BATCH) break;
		bound = rows[rows.length - 1]?.id ?? null;
	}

	const { rows: pageRows, hasMore } = cursorPage(
		matched,
		query.limit,
		backward,
	);
	const defaultIds = pageRows.flatMap((row) =>
		row.default_price_id === null ? [] : [row.default_price_id],
	);
	const defaults =
		defaultIds.length === 0
			? []
			: await ctx.internalAdapter.findPricesByIds(defaultIds);
	const defaultById = new Map(defaults.map((price) => [price.id, price]));

	return {
		data: await withPriceCounts(
			ctx,
			pageRows.map((row) =>
				productFromRow(
					row,
					row.default_price_id === null
						? null
						: (defaultById.get(`${PRICE_ID_PREFIX}${row.default_price_id}`) ??
								null),
				),
			),
		),
		hasMore,
	};
};

export const readProducts = async (
	ctx: DomainContext,
	query: ProductListQuery,
): Promise<ProductList> => {
	if (query.search !== undefined) {
		return searchProducts(ctx, query, query.search);
	}

	const where = query.active === undefined ? {} : { active: query.active };

	const page = await ctx.internalAdapter.listProducts(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
		query.order,
	);

	return {
		data: await withPriceCounts(ctx, page.data),
		hasMore: page.has_more,
	};
};

const packageDimensionsFrom = (
	value: unknown,
): ProductFull["packageDimensions"] => {
	const parsed = packageDimensionsSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
};

const finiteNumberSchema = z.number();

const productTaxPercent = (
	row: { tax?: unknown; tax_basis_points?: unknown } | undefined,
): number | null => {
	const basisPoints = finiteNumberSchema.safeParse(row?.tax_basis_points);
	if (basisPoints.success) {
		return basisPoints.data / 100;
	}
	const tax = finiteNumberSchema.safeParse(row?.tax);
	return tax.success ? tax.data : null;
};

export const readProductDetail = async (
	ctx: DomainContext,
	productId: string,
): Promise<ProductDetail> => {
	if (!productIdSchema.safeParse(productId).success) {
		throw new StudioDomainError(
			"unknown_product",
			`"${productId}" is not a product id.`,
		);
	}

	const physicalId = productId.slice(PRODUCT_ID_PREFIX.length);
	const product = await ctx.internalAdapter.findProductById(physicalId);
	if (product === null) {
		throw new StudioDomainError(
			"unknown_product",
			`no product "${productId}" on this instance.`,
		);
	}

	const archivedWhere: DomainWhere[] = [
		{ field: "product_id", value: physicalId },
		ARCHIVED_PRICE,
	];
	const [
		prices,
		archivedRows,
		archivedPriceCount,
		events,
		productRows,
		benefits,
		subscriptionCounts,
	] = await Promise.all([
		ctx.internalAdapter.findPricesByProduct(physicalId),
		ctx.adapter.findMany({
			model: "prices",
			where: archivedWhere,
			limit: ARCHIVED_PRICES_LIMIT,
			sortBy: { field: "id", direction: "desc" },
		}),
		ctx.adapter.count({ model: "prices", where: archivedWhere }),
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "product",
			object_id: physicalId,
		}),
		ctx.adapter.findMany({
			model: "products",
			where: [{ field: "id", value: physicalId }],
			limit: 1,
		}),
		readProductBenefits(ctx, physicalId),
		readProductSubscriptionCounts(ctx, [productId]),
	]);

	// SAFETY: adapter.findMany without select returns complete prices rows.
	const archivedPriceRows = archivedRows as PriceRow[];
	const defaultPriceId = product.default_price?.id ?? null;
	return {
		product: {
			...toProductSummary(product),
			images: product.images,
			url: product.url,
			shippable: product.shippable,
			packageDimensions: packageDimensionsFrom(product.package_dimensions),
			tax: productTaxPercent(productRows[0]),
			marketingFeatures: product.marketing_features ?? [],
			metadata: product.metadata,
			updatedAt:
				product.updated_at === null ? null : isoFromUnix(product.updated_at),
		},
		prices: [...prices]
			.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
			.map((price) => toPriceSummary(price, defaultPriceId)),
		archivedPrices: archivedPriceRows.map((row) =>
			toPriceSummary(priceFromRow(row), defaultPriceId),
		),
		archivedPriceCount,
		subscriptionCount: subscriptionCounts.get(productId) ?? 0,
		events: events.data.map(toEventSummary),
		benefits,
	};
};

const readStoredPrices = async (
	ctx: DomainContext,
	query: PriceListQuery,
	union: WhereUnion<PriceRow>,
): Promise<SdkList<SdkPrice>> => {
	const filters: DomainWhere[] = [...union.where];
	if (query.product !== undefined) {
		filters.push({
			field: "product_id",
			value: query.product.slice(PRODUCT_ID_PREFIX.length),
		});
	}
	filters.push(
		...whereIn("type", query.type),
		...whereIn("model", query.model),
	);
	const {
		direction,
		backward,
		bound: start,
	} = cursorWindow(query, PRICE_ID_PREFIX);
	const batch = union.keep === null ? query.limit + 1 : SEARCH_SCAN_BATCH;

	let bound = start;
	const kept: PriceRow[] = [];
	for (;;) {
		// SAFETY: a findMany on the prices model answers whole PriceRow rows.
		const found = (await ctx.adapter.findMany({
			model: "prices",
			where:
				bound === null ? filters : [...filters, pastBound(direction, bound)],
			limit: batch,
			sortBy: { field: "id", direction },
		})) as PriceRow[];
		for (const row of found) {
			if (union.keep === null || union.keep(row)) kept.push(row);
		}
		if (union.keep === null || kept.length > query.limit) break;
		if (found.length < batch) break;
		bound = found[found.length - 1]?.id ?? null;
	}
	const page = cursorPage(kept, query.limit, backward);

	return {
		data: page.rows.map(priceFromRow),
		has_more: page.hasMore,
	};
};

export const toPriceListRows = async (
	ctx: DomainContext,
	prices: SdkPrice[],
): Promise<PriceListRow[]> => {
	const productIds = [...new Set(prices.map((price) => price.product_id))];
	const products =
		productIds.length === 0
			? []
			: await ctx.internalAdapter.findProductsByIds(productIds);
	const productById = new Map(products.map((product) => [product.id, product]));

	return prices.map((price) => {
		const product = productById.get(price.product_id);
		return {
			...toPriceSummary(price, product?.default_price?.id ?? null),
			productName: product?.name ?? null,
		};
	});
};

const toPriceCatalogRows = async (
	ctx: DomainContext,
	prices: SdkPrice[],
): Promise<PriceCatalogRow[]> => {
	if (prices.length === 0) return [];
	const physicalIds = prices.map((price) =>
		price.id.slice(PRICE_ID_PREFIX.length),
	);
	// SAFETY: adapter.findMany without select returns complete prices rows.
	const [base, stored, subscribers, tiers] = await Promise.all([
		toPriceListRows(ctx, prices),
		ctx.adapter.findMany({
			model: "prices",
			where: [{ field: "id", value: physicalIds, operator: "in" }],
			limit: physicalIds.length,
		}) as Promise<PriceRow[]>,
		readLiveSubscribersByPrice(ctx, physicalIds),
		readTierCounts(ctx, prices),
	]);
	const storedById = new Map(stored.map((row) => [row.id, row]));
	const meterIds = [...new Set(stored.flatMap((row) => row.meter_id ?? []))];
	const meters =
		meterIds.length === 0
			? []
			: await ctx.adapter.findMany({
					model: "meters",
					where: [{ field: "id", value: meterIds, operator: "in" }],
					limit: meterIds.length,
				});
	const meterNames = new Map(
		meters.flatMap((meter) =>
			meter.id === undefined || meter.name === undefined
				? []
				: [[meter.id, meter.name] as const],
		),
	);
	return base.map((row) => {
		const physical = row.id.slice(PRICE_ID_PREFIX.length);
		const price = storedById.get(physical);
		const meterId = price?.meter_id ?? null;
		return {
			...row,
			meterId: prefixedOrNull(METER_ID_PREFIX, meterId),
			meterName: meterId === null ? null : (meterNames.get(meterId) ?? null),
			subscriptionCount: subscribers.get(physical)?.size ?? 0,
			trialPeriodDays: price?.trial_period_days ?? null,
			tierCount: tiers.get(row.id) ?? null,
		};
	});
};

export const readPrices = async (
	ctx: DomainContext,
	query: PriceListQuery,
): Promise<PriceList> => {
	const statuses = query.status ?? [];
	let page: SdkList<SdkPrice>;
	if (statuses.includes("archived")) {
		page = await readStoredPrices(
			ctx,
			query,
			whereAny(statuses, PRICE_STATUS_WHERE, PRICE_STATUS_HOLDS),
		);
	} else {
		const live = new Set(statuses);
		const where: PriceFilter = {};
		if (query.product !== undefined) where.product_id = query.product;
		if (live.size === 1) where.active = live.has("active");
		if (query.type !== undefined) where.type = oneOrMany(query.type);
		if (query.model !== undefined) where.pricing_model = oneOrMany(query.model);

		page = await ctx.internalAdapter.listPrices(
			query.limit,
			query.startingAfter,
			query.endingBefore,
			where,
			query.order,
		);
	}

	return {
		data: await toPriceCatalogRows(ctx, page.data),
		hasMore: page.has_more,
	};
};

const sumByKey = (
	rows: ReadonlyArray<{
		key: string | undefined;
		quantity: number | undefined;
	}>,
): Map<string, number> => {
	const totals = new Map<string, number>();
	for (const { key, quantity } of rows) {
		if (key === undefined) continue;
		totals.set(key, (totals.get(key) ?? 0) + (quantity ?? 0));
	}
	return totals;
};

const readPriceUsage = async (
	ctx: DomainContext,
	physicalId: string,
): Promise<
	Pick<
		PriceDetail,
		| "subscriptions"
		| "subscriptionCount"
		| "checkoutSessions"
		| "checkoutSessionCount"
	>
> => {
	const [items, lines] = await Promise.all([
		ctx.adapter.findMany({
			model: "subscription_items",
			where: [
				{ field: "price_id", value: physicalId },
				{ field: "ended_at", value: null },
			],
			limit: UNCAPPED,
		}),
		ctx.adapter.findMany({
			model: "checkout_session_line_items",
			where: [{ field: "price_id", value: physicalId }],
			limit: UNCAPPED,
		}),
	]);
	const subscriptionQuantities = sumByKey(
		items.map((item) => ({
			key: item.subscription_id,
			quantity: item.quantity,
		})),
	);
	const sessionQuantities = sumByKey(
		lines.map((line) => ({ key: line.session_id, quantity: line.quantity })),
	);
	const [subscriptionRows, sessionRows] = await Promise.all([
		subscriptionQuantities.size === 0
			? []
			: ctx.adapter.findMany({
					model: "subscriptions",
					where: [
						{
							field: "id",
							value: [...subscriptionQuantities.keys()],
							operator: "in",
						},
					],
					limit: DETAIL_RELATED_LIMIT,
					sortBy: { field: "created_at", direction: "desc" },
				}),
		sessionQuantities.size === 0
			? []
			: ctx.adapter.findMany({
					model: "checkout_sessions",
					where: [
						{
							field: "id",
							value: [...sessionQuantities.keys()],
							operator: "in",
						},
					],
					limit: DETAIL_RELATED_LIMIT,
					sortBy: { field: "created_at", direction: "desc" },
				}),
	]);
	const names = await readCustomerNames(
		ctx,
		[...subscriptionRows, ...sessionRows].flatMap((row) =>
			row.customer_id === undefined
				? []
				: [`${CUSTOMER_ID_PREFIX}${row.customer_id}`],
		),
	);
	const nameOf = (customerUuid: string): string | null =>
		names.get(`${CUSTOMER_ID_PREFIX}${customerUuid}`) ?? null;

	// SAFETY: subscriptions.status and checkout_sessions.status are constrained by the database schema to SubscriptionStatus and PriceCheckoutSession["status"].
	return {
		subscriptions: subscriptionRows.flatMap((row) =>
			row.id === undefined ||
			row.customer_id === undefined ||
			row.status === undefined ||
			row.created_at === undefined
				? []
				: [
						{
							id: `${SUBSCRIPTION_ID_PREFIX}${row.id}`,
							customerId: `${CUSTOMER_ID_PREFIX}${row.customer_id}`,
							customerName: nameOf(row.customer_id),
							status: row.status as SubscriptionStatus,
							quantity: subscriptionQuantities.get(row.id) ?? 0,
							currentPeriodEnd: isoFromDate(row.current_period_end ?? null),
							createdAt: isoFromUnix(unixFromDate(row.created_at)),
						},
					],
		),
		subscriptionCount: subscriptionQuantities.size,
		checkoutSessions: sessionRows.flatMap((row) =>
			row.id === undefined ||
			row.customer_id === undefined ||
			row.status === undefined ||
			row.created_at === undefined
				? []
				: [
						{
							id: `${CHECKOUT_SESSION_ID_PREFIX}${row.id}`,
							customerId: `${CUSTOMER_ID_PREFIX}${row.customer_id}`,
							customerName: nameOf(row.customer_id),
							status: row.status as PriceCheckoutSession["status"],
							quantity: sessionQuantities.get(row.id) ?? 0,
							createdAt: isoFromUnix(unixFromDate(row.created_at)),
						},
					],
		),
		checkoutSessionCount: sessionQuantities.size,
	};
};

export const readPriceDetail = async (
	ctx: DomainContext,
	priceId: string,
): Promise<PriceDetail> => {
	if (!priceIdSchema.safeParse(priceId).success) {
		throw new StudioDomainError(
			"unknown_price",
			`"${priceId}" is not a price id.`,
		);
	}

	const physicalId = priceId.slice(PRICE_ID_PREFIX.length);
	const price = await ctx.internalAdapter.findPriceById(physicalId, {
		includeArchived: true,
	});
	if (price === null) {
		throw new StudioDomainError(
			"unknown_price",
			`no price "${priceId}" on this instance.`,
		);
	}

	const [tiers, product, meter, events, usage] = await Promise.all([
		ctx.internalAdapter.findPriceTiersByPrice(physicalId),
		ctx.internalAdapter.findProductById(
			price.product_id.slice(PRODUCT_ID_PREFIX.length),
		),
		price.meter_id === null
			? null
			: ctx.internalAdapter.findMeterById(
					price.meter_id.slice(METER_ID_PREFIX.length),
				),
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "price",
			object_id: physicalId,
		}),
		readPriceUsage(ctx, physicalId),
	]);

	return {
		price: toPriceFull(price, product?.default_price?.id ?? null),
		tiers: tiers.data.map(toPriceTier),
		product: product === null ? null : toProductSummary(product),
		meter: meter === null ? null : toMeterSummary(meter),
		events: events.data.map(toEventSummary),
		...usage,
	};
};

const METER_ACTIVITY_SCAN = 1000;
const MS_PER_DAY = 86_400_000;

const readMeterActivity = async (
	ctx: DomainContext,
	meter: SdkMeter,
	since: Date,
): Promise<{ events24h: number; lastEventAt: string | null }> => {
	const named: DomainWhere = { field: "name", value: meter.event_name };
	const live: DomainWhere[] = [
		named,
		{ field: "created_at", value: since, operator: "gte" },
		{ field: "canceled_at", value: null },
	];
	if (meter.filter === null || meter.filter === undefined) {
		const [groups, latest] = await Promise.all([
			ctx.adapter.countBy({
				model: "usage_events",
				groupBy: "name",
				where: live,
			}),
			ctx.adapter.findMany({
				model: "usage_events",
				where: [named],
				limit: 1,
				sortBy: { field: "created_at", direction: "desc" },
			}),
		]);
		const created = latest[0]?.created_at;
		return {
			events24h: groups[0]?.count ?? 0,
			lastEventAt: created === undefined ? null : created.toISOString(),
		};
	}
	const recent = await ctx.adapter.findMany({
		model: "usage_events",
		where: [named],
		limit: METER_ACTIVITY_SCAN,
		sortBy: { field: "created_at", direction: "desc" },
	});
	const matching = recent.filter((event) =>
		jsonContains(meter.filter, event.properties),
	);
	const newest = matching[0]?.created_at;
	return {
		events24h: matching.filter(
			(event) =>
				event.canceled_at === null &&
				(event.created_at?.getTime() ?? 0) >= since.getTime(),
		).length,
		lastEventAt: newest === undefined ? null : newest.toISOString(),
	};
};

const toMeterRows = async (
	ctx: DomainContext,
	meters: SdkMeter[],
	now: Date,
): Promise<MeterRow[]> => {
	if (meters.length === 0) return [];
	const since = new Date(now.getTime() - MS_PER_DAY);
	const [priceGroups, activity] = await Promise.all([
		ctx.adapter.countBy({
			model: "prices",
			groupBy: "meter_id",
			where: [
				{
					field: "meter_id",
					value: meters.map((meter) => meter.id.slice(METER_ID_PREFIX.length)),
					operator: "in",
				},
				{ field: "archived_at", value: null },
			],
		}),
		Promise.all(meters.map((meter) => readMeterActivity(ctx, meter, since))),
	]);
	const priceCounts = new Map(
		priceGroups.map((group) => [String(group.key), group.count]),
	);
	return meters.map((meter, index) => ({
		...toMeterSummary(meter),
		priceCount: priceCounts.get(meter.id.slice(METER_ID_PREFIX.length)) ?? 0,
		events24h: activity[index]?.events24h ?? 0,
		lastEventAt: activity[index]?.lastEventAt ?? null,
	}));
};

type MeterFilter = { active?: boolean; event_name?: string };

export const readMeters = async (
	ctx: DomainContext,
	query: MeterListQuery,
	now: Date,
): Promise<MeterList> => {
	const where: MeterFilter = {};
	if (query.active !== undefined) where.active = query.active;
	if (query.eventName !== undefined) where.event_name = query.eventName;

	const page = await ctx.internalAdapter.listMeters(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
		query.order,
	);
	return {
		data: await toMeterRows(ctx, page.data, now),
		hasMore: page.has_more,
	};
};

const DISCOUNT_ID_PREFIX = "di_";

const readDiscountCurrencyOptionsMap = async (
	ctx: DomainContext,
	discountIds: string[],
): Promise<Map<string, Record<string, DiscountCurrencyOptionSummary>>> => {
	const result = new Map<
		string,
		Record<string, DiscountCurrencyOptionSummary>
	>();
	if (discountIds.length === 0) return result;
	const rows = await ctx.adapter
		.findMany({
			model: "discount_currency_options",
			where: [{ field: "discount_id", value: discountIds, operator: "in" }],
			limit: discountIds.length * 20,
		})
		.catch(() => []);
	for (const row of rows) {
		if (row.discount_id === undefined || row.currency === undefined) continue;
		const bucket = result.get(row.discount_id) ?? {};
		bucket[row.currency] = {
			amountOff:
				row.amount_off === null || row.amount_off === undefined
					? null
					: Number(row.amount_off),
			minimumAmount: Number(row.minimum_amount ?? 0),
			maximumDiscountAmount: Number(row.maximum_discount_amount ?? 0),
		};
		result.set(row.discount_id, bucket);
	}
	return result;
};

type DiscountFilter = { code?: string; active?: boolean };

export const readDiscounts = async (
	ctx: DomainContext,
	query: DiscountListQuery,
	now: Date,
): Promise<DiscountList> => {
	const where: DiscountFilter = {};
	if (query.code !== undefined) where.code = query.code;
	if (query.active !== undefined) where.active = query.active;

	const page = await ctx.internalAdapter.listDiscounts(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
		query.order,
	);

	const optionsByDiscount = await readDiscountCurrencyOptionsMap(
		ctx,
		page.data.map((discount) => discount.id.slice(DISCOUNT_ID_PREFIX.length)),
	);

	const data = await Promise.all(
		page.data.map(async (discount): Promise<DiscountListRow> => {
			const physicalId = discount.id.slice(DISCOUNT_ID_PREFIX.length);
			const [productIds, priceIds] = await Promise.all([
				discount.applies_to_all_products
					? []
					: ctx.internalAdapter.findDiscountProductIds(physicalId),
				discount.applies_to_all_prices
					? []
					: ctx.internalAdapter.findDiscountPriceIds(physicalId),
			]);
			const options =
				discount.currency_options !== undefined
					? toDiscountCurrencyOptions(discount.currency_options)
					: (optionsByDiscount.get(physicalId) ?? {});
			return {
				...toDiscountSummary(discount, now, options),
				appliesToAllProducts: discount.applies_to_all_products,
				appliesToAllPrices: discount.applies_to_all_prices,
				productCount: productIds.length,
				priceCount: priceIds.length,
				firstTimeCustomerOnly: discount.first_time_customer_only,
				minimumAmount: discount.minimum_amount,
				maxUsesPerCustomer: discount.max_uses_per_customer,
			};
		}),
	);

	return { data, hasMore: page.has_more };
};

const resolveTargets = async <T extends { id: string }>(
	ids: string[],
	find: (ids: string[]) => Promise<T[]>,
): Promise<T[]> => {
	const capped = ids.slice(0, DOMAIN_LIST_LIMIT_DEFAULT);
	if (capped.length === 0) return [];
	const byId = new Map((await find(capped)).map((row) => [row.id, row]));
	return capped.flatMap((id) => {
		const row = byId.get(id);
		return row === undefined ? [] : [row];
	});
};

const readDiscountTargets = async (
	ctx: DomainContext,
	physicalId: string,
): Promise<DiscountTargets> => {
	const [productIds, priceIds, customerIds] = await Promise.all([
		ctx.internalAdapter.findDiscountProductIds(physicalId),
		ctx.internalAdapter.findDiscountPriceIds(physicalId),
		ctx.internalAdapter.findDiscountCustomerIds(physicalId),
	]);
	const [products, prices, customers] = await Promise.all([
		resolveTargets(productIds, (ids) =>
			ctx.internalAdapter.findProductsByIds(ids),
		),
		resolveTargets(priceIds, (ids) => ctx.internalAdapter.findPricesByIds(ids)),
		resolveTargets(customerIds, (ids) =>
			ctx.internalAdapter.findCustomersByIds(ids),
		),
	]);

	return {
		products: products.map(toProductSummary),
		productCount: productIds.length,
		prices: await toPriceListRows(ctx, prices),
		priceCount: priceIds.length,
		customers: customers.map(toCustomerSummary),
		customerCount: customerIds.length,
	};
};

export const readDiscountDetail = async (
	ctx: DomainContext,
	discountId: string,
	now: Date,
): Promise<DiscountDetail> => {
	if (!discountIdSchema.safeParse(discountId).success) {
		throw new StudioDomainError(
			"unknown_discount",
			`"${discountId}" is not a discount id.`,
		);
	}

	const physicalId = discountId.slice(DISCOUNT_ID_PREFIX.length);
	const discount = await ctx.internalAdapter.findDiscountById(physicalId);
	if (discount === null) {
		throw new StudioDomainError(
			"unknown_discount",
			`no discount "${discountId}" on this instance.`,
		);
	}

	const [targets, redemptions, events, optionsByDiscount] = await Promise.all([
		readDiscountTargets(ctx, physicalId),
		ctx.adapter.findMany({
			model: "discount_redemptions",
			where: [{ field: "discount_id", value: physicalId }],
			limit: DETAIL_RELATED_LIMIT,
			sortBy: { field: "id", direction: "desc" },
		}),
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "discount",
			object_id: physicalId,
		}),
		readDiscountCurrencyOptionsMap(ctx, [physicalId]),
	]);

	const options =
		discount.currency_options !== undefined
			? toDiscountCurrencyOptions(discount.currency_options)
			: (optionsByDiscount.get(physicalId) ?? {});

	return {
		discount: toDiscountFull(discount, now, options),
		targets,
		redemptions: await toDiscountRedemptions(ctx, redemptions),
		events: events.data.map(toEventSummary),
	};
};

export const INVOICE_ID_PREFIX = "in_";

const lineNumber = (lineId: string): number =>
	Number(lineId.slice("il_".length));

const sameId = (stored: string | null, wanted: string): boolean =>
	stored !== null && stored.toLowerCase() === wanted.toLowerCase();

export const readCustomerName = async (
	ctx: DomainContext,
	customerId: string,
): Promise<string | null> => {
	const [customer] = await ctx.internalAdapter.findCustomersByIds([
		customerId.slice(CUSTOMER_ID_PREFIX.length),
	]);
	return customer === undefined ? null : customerDisplayName(customer);
};

export const readCustomerNames = async (
	ctx: DomainContext,
	customerIds: string[],
): Promise<Map<string, string | null>> => {
	const unique = [...new Set(customerIds)];
	const customers =
		unique.length === 0
			? []
			: await ctx.internalAdapter.findCustomersByIds(
					unique.map((id) => id.slice(CUSTOMER_ID_PREFIX.length)),
				);
	return new Map(
		customers.map((customer) => [customer.id, customerDisplayName(customer)]),
	);
};

const PAID_TRANSACTION = { status: "COMPLETED", type: "PAYMENT" } as const;

const UNCAPPED = Number.MAX_SAFE_INTEGER;

type CustomerSnapshot = Pick<
	CustomerListRow,
	| "subscription"
	| "subscriptionCount"
	| "lastPayment"
	| "totalPaid"
	| "testClock"
	| "metadata"
>;

const readClockRefs = async (
	ctx: DomainContext,
	clockIds: ReadonlyArray<string | null | undefined>,
): Promise<Map<string, TestClockRef>> => {
	const bare = [
		...new Set(
			clockIds.filter((id): id is string => id !== null && id !== undefined),
		),
	];
	if (bare.length === 0) return new Map();
	const rows = await ctx.adapter.findMany({
		model: "test_clocks",
		where: [{ field: "id", value: bare, operator: "in" }],
		limit: bare.length,
	});
	return new Map(
		rows.flatMap((row) =>
			row.id === undefined || row.name === undefined
				? []
				: [
						[
							row.id,
							{ id: `${CLOCK_ID_PREFIX}${row.id}`, name: row.name },
						] as const,
					],
		),
	);
};

const readPlanNames = async (
	ctx: DomainContext,
	subscriptionIds: string[],
): Promise<Map<string, string>> => {
	if (subscriptionIds.length === 0) return new Map();
	const items = await ctx.adapter.findMany({
		model: "subscription_items",
		where: [
			{
				field: "subscription_id",
				value: subscriptionIds,
				operator: "in",
			},
			{ field: "ended_at", value: null },
		],
		limit: UNCAPPED,
	});
	const firstItem = new Map<string, SubscriptionItemRow>();
	for (const item of items) {
		if (
			item.id === undefined ||
			item.subscription_id === undefined ||
			item.price_id === undefined ||
			item.created_at === undefined
		) {
			continue;
		}
		const current = firstItem.get(item.subscription_id);
		// SAFETY: Guarded above that id, subscription_id, price_id, and created_at are defined.
		const candidate = item as SubscriptionItemRow;
		if (
			current === undefined ||
			candidate.created_at.getTime() < current.created_at.getTime() ||
			(candidate.created_at.getTime() === current.created_at.getTime() &&
				candidate.id.localeCompare(current.id) < 0)
		) {
			firstItem.set(item.subscription_id, candidate);
		}
	}
	const priceIds = [
		...new Set([...firstItem.values()].map((item) => item.price_id)),
	];
	const prices =
		priceIds.length === 0
			? []
			: await ctx.adapter.findMany({
					model: "prices",
					where: [{ field: "id", value: priceIds, operator: "in" }],
					limit: priceIds.length,
				});
	const productOfPrice = new Map(
		prices.flatMap((price) =>
			price.id === undefined || price.product_id === undefined
				? []
				: [[price.id, `${PRODUCT_ID_PREFIX}${price.product_id}`] as const],
		),
	);
	const productNames = await readProductNames(ctx, [
		...productOfPrice.values(),
	]);

	const names = new Map<string, string>();
	for (const [subscriptionId, item] of firstItem) {
		const productId = productOfPrice.get(item.price_id);
		const name =
			productId === undefined ? undefined : productNames.get(productId);
		if (name !== undefined) names.set(subscriptionId, name);
	}
	return names;
};

const readCustomerSnapshots = async (
	ctx: DomainContext,
	customerIds: string[],
): Promise<Map<string, CustomerSnapshot>> => {
	const snapshots = new Map<string, CustomerSnapshot>(
		customerIds.map((id) => [
			id,
			{
				subscription: null,
				subscriptionCount: 0,
				lastPayment: null,
				totalPaid: [],
				testClock: null,
				metadata: null,
			},
		]),
	);
	if (customerIds.length === 0) return snapshots;
	const bare = customerIds.map((id) => id.slice(CUSTOMER_ID_PREFIX.length));
	const owned: DomainWhere = {
		field: "customer_id",
		value: bare,
		operator: "in",
	};

	const [paidRows, subscriptions, owners, lastIntents] = await Promise.all([
		ctx.adapter
			.findMany({
				model: "transactions",
				where: [
					owned,
					{ field: "status", value: PAID_TRANSACTION.status },
					{ field: "type", value: PAID_TRANSACTION.type },
				],
				limit: UNCAPPED,
			})
			.catch(() => []),
		ctx.adapter.findMany({
			model: "subscriptions",
			where: [owned],
			limit: UNCAPPED,
			sortBy: { field: "created_at", direction: "desc" },
		}),
		ctx.adapter.findMany({
			model: "customers",
			where: [{ field: "id", value: bare, operator: "in" }],
			limit: bare.length,
		}),
		Promise.all(
			bare.map((id) =>
				ctx.adapter.findMany({
					model: "payment_intents",
					where: [{ field: "customer_id", value: id }],
					limit: 1,
					sortBy: { field: "created_at", direction: "desc" },
				}),
			),
		),
	]);
	const clockRefs = await readClockRefs(
		ctx,
		owners.map((row) => row.test_clock_id),
	);

	for (const row of owners) {
		if (row.id === undefined) continue;
		const snapshot = snapshots.get(`${CUSTOMER_ID_PREFIX}${row.id}`);
		if (snapshot === undefined) continue;
		snapshot.metadata = row.metadata ?? null;
		snapshot.testClock =
			row.test_clock_id === null || row.test_clock_id === undefined
				? null
				: (clockRefs.get(row.test_clock_id) ?? null);
	}
	for (const [index, [intent]] of lastIntents.entries()) {
		const id = bare[index];
		const snapshot =
			id === undefined
				? undefined
				: snapshots.get(`${CUSTOMER_ID_PREFIX}${id}`);
		if (
			snapshot === undefined ||
			intent === undefined ||
			intent.status === undefined ||
			intent.created_at === undefined
		) {
			continue;
		}
		// SAFETY: payment_intents.status is constrained by the database schema to PaymentIntentStatus values.
		snapshot.lastPayment = {
			status: intent.status as PaymentIntentStatus,
			at: intent.created_at.toISOString(),
		};
	}
	for (const row of subscriptions) {
		if (row.customer_id === undefined) continue;
		const snapshot = snapshots.get(`${CUSTOMER_ID_PREFIX}${row.customer_id}`);
		if (snapshot !== undefined) snapshot.subscriptionCount += 1;
	}

	const paidByCustomer = new Map<
		string,
		Array<{ currency?: string | null; amount: number }>
	>();
	for (const row of paidRows) {
		if (row.customer_id === undefined) continue;
		const list = paidByCustomer.get(row.customer_id) ?? [];
		list.push({ currency: row.currency, amount: Number(row.amount ?? 0) });
		paidByCustomer.set(row.customer_id, list);
	}
	for (const [customerUuid, list] of paidByCustomer) {
		const snapshot = snapshots.get(`${CUSTOMER_ID_PREFIX}${customerUuid}`);
		if (snapshot !== undefined) snapshot.totalPaid = groupMoneyLines(list);
	}

	const newest = new Map<string, SubscriptionSnapshotRow>();
	for (const row of subscriptions) {
		if (
			row.id === undefined ||
			row.customer_id === undefined ||
			row.status === undefined
		)
			continue;
		if (row.created_at === undefined || newest.has(row.customer_id)) continue;
		// SAFETY: Guarded above that id, customer_id, status, and created_at are defined.
		newest.set(row.customer_id, row as SubscriptionSnapshotRow);
	}
	const planNames = await readPlanNames(
		ctx,
		[...newest.values()].map((row) => row.id),
	);

	for (const [customerUuid, row] of newest) {
		const snapshot = snapshots.get(`${CUSTOMER_ID_PREFIX}${customerUuid}`);
		if (snapshot === undefined) continue;
		// SAFETY: subscriptions.status is constrained by the database schema to SubscriptionStatus values.
		snapshot.subscription = {
			id: `${SUBSCRIPTION_ID_PREFIX}${row.id}`,
			status: row.status as SubscriptionStatus,
			productName: planNames.get(row.id) ?? null,
		};
	}
	return snapshots;
};

export const withSnapshots = async (
	ctx: DomainContext,
	customers: CustomerSummary[],
): Promise<CustomerListRow[]> => {
	const snapshots = await readCustomerSnapshots(
		ctx,
		customers.map((customer) => customer.id),
	);
	return customers.map((customer) => {
		const snapshot = snapshots.get(customer.id);
		return {
			...customer,
			subscription: snapshot?.subscription ?? null,
			subscriptionCount: snapshot?.subscriptionCount ?? 0,
			lastPayment: snapshot?.lastPayment ?? null,
			totalPaid: snapshot?.totalPaid ?? [],
			testClock: snapshot?.testClock ?? null,
			metadata: snapshot?.metadata ?? null,
		};
	});
};

const toInvoiceSummaries = async (
	ctx: DomainContext,
	invoices: SdkInvoice[],
): Promise<InvoiceSummary[]> => {
	const names = await readCustomerNames(
		ctx,
		invoices.map((invoice) => invoice.customer_id),
	);
	return invoices.map((invoice) =>
		toInvoiceSummary(invoice, names.get(invoice.customer_id) ?? null),
	);
};

const readDraftLineCounts = async (
	ctx: DomainContext,
	invoices: SdkInvoice[],
): Promise<Map<string, number>> => {
	const ids = invoices.flatMap((invoice) =>
		invoice.status === "DRAFT"
			? [invoice.id.slice(INVOICE_ID_PREFIX.length)]
			: [],
	);
	if (ids.length === 0) return new Map();
	const groups = await ctx.adapter.countBy({
		model: "invoice_line_items",
		groupBy: "invoice_id",
		where: [{ field: "invoice_id", value: ids, operator: "in" }],
	});
	return new Map(
		groups.map(({ key, count }) => [`${INVOICE_ID_PREFIX}${key}`, count]),
	);
};

export const toInvoiceListRows = async (
	ctx: DomainContext,
	invoices: SdkInvoice[],
): Promise<InvoiceListRow[]> => {
	const [summaries, draftLineCounts] = await Promise.all([
		toInvoiceSummaries(ctx, invoices),
		readDraftLineCounts(ctx, invoices),
	]);
	const bare = invoices.map((invoice) =>
		invoice.id.slice(INVOICE_ID_PREFIX.length),
	);
	const customerUuids = uniqueIds(
		invoices.map((invoice) =>
			invoice.customer_id.slice(CUSTOMER_ID_PREFIX.length),
		),
	);
	const extras =
		bare.length === 0
			? []
			: await ctx.adapter.findMany({
					model: "invoices",
					where: [{ field: "id", value: bare, operator: "in" }],
					limit: bare.length,
				});
	const intentIds = uniqueIds(
		extras.map((row) => row.payment_intent_id ?? null),
	);
	const scheduled = new Set(
		extras.filter((row) => row.next_payment_attempt).map((row) => row.id),
	);
	const [intents, customers, clockRefs, reminders] = await Promise.all([
		intentIds.length === 0
			? Promise.resolve([])
			: ctx.adapter.findMany({
					model: "payment_intents",
					where: [{ field: "id", value: intentIds, operator: "in" }],
					limit: intentIds.length,
				}),
		customerUuids.length === 0
			? Promise.resolve([])
			: ctx.adapter.findMany({
					model: "customers",
					where: [{ field: "id", value: customerUuids, operator: "in" }],
					limit: customerUuids.length,
				}),
		readClockRefs(
			ctx,
			extras.map((row) => row.test_clock_id),
		),
		Promise.all(
			invoices.map(async (invoice, index) => {
				const physicalId = bare[index];
				if (!physicalId || !scheduled.has(physicalId)) return null;
				return (
					(await readInvoiceCollection(ctx, invoice, physicalId))
						?.nextReminderAt ?? null
				);
			}),
		),
	]);
	const extraOf = new Map(extras.map((row) => [row.id, row] as const));
	const intentStatus = new Map(
		intents.map((intent) => [intent.id, intent.status] as const),
	);
	const accountOf = new Map(
		customers.map(
			(customer) => [customer.id, customer.account_reference] as const,
		),
	);
	return summaries.map((summary, index) => {
		const extra = extraOf.get(bare[index]);
		const intentId = extra?.payment_intent_id ?? null;
		const status = intentId === null ? undefined : intentStatus.get(intentId);
		// SAFETY: payment_intents.status is constrained by the database schema to PaymentIntentStatus values.
		return {
			...summary,
			draftLineCount: draftLineCounts.get(summary.id) ?? 0,
			subscriptionId: invoices[index]?.subscription_id ?? null,
			billingReason: extra?.billing_reason ?? null,
			attemptCount: invoices[index]?.attempt_count ?? 0,
			nextReminderAt: reminders[index] ?? null,
			paymentIntent:
				intentId === null || status === undefined
					? null
					: {
							id: `${INTENT_ID_PREFIX}${intentId}`,
							status: status as PaymentIntentStatus,
						},
			accountNumber:
				accountOf.get(summary.customerId.slice(CUSTOMER_ID_PREFIX.length)) ??
				null,
			testClock:
				extra?.test_clock_id === null || extra?.test_clock_id === undefined
					? null
					: (clockRefs.get(extra.test_clock_id) ?? null),
		};
	});
};

const CALLBACK_SCAN_PER_RECORD = 25;
const PUSH_CALLBACK_WAIT_SECONDS = 45;
const PAYOUT_CALLBACK_WAIT_SECONDS = 120;

type CallbackLinkRow = Pick<
	ProviderCallbackRow,
	"id" | "payment_intent_id" | "payment_receipt_id"
>;

// One bounded query per page; a record with more than 25 callbacks can push an older record's newest callback out of the scan.
const latestCallbackIds = async (
	ctx: DomainContext,
	field: "payment_intent_id" | "payment_receipt_id",
	physicalIds: string[],
): Promise<Map<string, string>> => {
	if (physicalIds.length === 0) return new Map();
	// SAFETY: adapter.findMany without select returns complete provider_callbacks rows.
	const rows = (await ctx.adapter.findMany({
		model: "provider_callbacks",
		where: [{ field, value: physicalIds, operator: "in" }],
		limit: physicalIds.length * CALLBACK_SCAN_PER_RECORD,
		sortBy: { field: "id", direction: "desc" },
	})) as CallbackLinkRow[];
	const latest = new Map<string, string>();
	for (const row of rows) {
		const key = row[field];
		if (key !== null && !latest.has(key)) {
			latest.set(key, `${PROVIDER_CALLBACK_ID_PREFIX}${row.id}`);
		}
	}
	return latest;
};

const intentCallbackOf = (
	intent: SdkPaymentIntentFull,
	received: boolean,
): PaymentIntentCallback => {
	if (received) return "received";
	if (intent.status !== "PROCESSING") return "none";
	const waited = Date.now() / 1000 - (intent.updated_at ?? intent.created_at);
	return waited < PUSH_CALLBACK_WAIT_SECONDS ? "waiting" : "none";
};

const paymentIntentListRows = async (
	ctx: DomainContext,
	intents: SdkPaymentIntentFull[],
) => {
	const ids = intents.flatMap((intent) =>
		intent.status === "SUCCEEDED"
			? [intent.id.slice(INTENT_ID_PREFIX.length)]
			: [],
	);
	const [summaries, attempts] = await Promise.all([
		toPaymentIntentSummaries(ctx, intents),
		ids.length === 0 ||
		(!ctx.paymentRegistry.adapter && !ctx.paymentRegistry.configured)
			? []
			: ctx.adapter.findMany({
					model: "payment_attempts",
					where: [
						{ field: "payment_intent_id", operator: "in", value: ids },
						{
							field: "status",
							operator: "in",
							value: ["SUCCEEDED", "SUCCEEDED_LATE"],
						},
					],
					select: [
						"payment_intent_id",
						"provider",
						"network",
						"asset_id",
						"flow",
						"receipt_id",
						"account",
						"currency",
						"status",
					],
					sortBy: { field: "id", direction: "asc" },
				}),
	]);
	const byIntent = Map.groupBy(attempts, (row) => row.payment_intent_id);
	const channels = await checkoutChannels(ctx, attempts);
	return summaries.map((summary, index) => {
		const intent = intents[index];
		const settled = settledAttempt(
			byIntent.get(summary.id.slice(INTENT_ID_PREFIX.length)) ?? [],
		);
		return {
			...summary,
			supportsRefunds:
				!!intent && refundTerms(ctx, intent, settled, channels) !== null,
		};
	});
};

export const toPaymentIntentSummaries = async (
	ctx: DomainContext,
	intents: SdkPaymentIntentFull[],
): Promise<PaymentIntentSummary[]> => {
	const [names, callbackIds] = await Promise.all([
		readCustomerNames(
			ctx,
			intents.map((intent) => intent.customer_id),
		),
		latestCallbackIds(
			ctx,
			"payment_intent_id",
			intents.map((intent) => intent.id.slice(INTENT_ID_PREFIX.length)),
		),
	]);
	return intents.map((intent) =>
		toPaymentIntentSummary(
			intent,
			names.get(intent.customer_id) ?? null,
			intentCallbackOf(
				intent,
				callbackIds.has(intent.id.slice(INTENT_ID_PREFIX.length)),
			),
		),
	);
};

const transactionReceiptMetadataSchema = z.object({
	receiptNumber: visibleText,
});

const transactionAttempt = (
	transaction: SdkTransactionFull,
	attempts: readonly Partial<PaymentAttemptRow>[],
	receiptId: string | null,
	allocatedId: string | null,
) => {
	const candidates = attempts.filter(
		(attempt) =>
			attempt.provider === transaction.payment_provider &&
			(!receiptId || !attempt.receipt_id || attempt.receipt_id === receiptId),
	);
	if (allocatedId)
		return candidates.find((attempt) => attempt.id === allocatedId);
	if (receiptId) {
		const linked = candidates.filter(
			(attempt) => attempt.receipt_id === receiptId,
		);
		if (linked.length) return linked.length === 1 ? linked[0] : undefined;
	}
	const reference =
		checkoutRequestIdOf(transaction.provider_metadata) ??
		transaction.provider_reference;
	const matches = candidates.filter(
		(attempt) =>
			attempt.provider_reference === reference ||
			attempt.reference === reference,
	);
	if (matches.length) return matches.length === 1 ? matches[0] : undefined;
	const compatible = candidates.filter((attempt) => {
		if (attempt.receipt_id && attempt.receipt_id !== receiptId) return false;
		switch (transaction.status) {
			case "COMPLETED":
			case "REVERSED":
				return (
					attempt.status === "SUCCEEDED" || attempt.status === "SUCCEEDED_LATE"
				);
			case "FAILED":
				return (
					attempt.status === "FAILED" &&
					!attempt.provider_reference &&
					!attempt.reference
				);
			case "PENDING":
				return (
					attempt.status === "PENDING" &&
					!attempt.provider_reference &&
					!attempt.reference
				);
			default:
				return false;
		}
	});
	return compatible.length === 1 ? compatible[0] : undefined;
};

const transactionPhone = (attempt: Partial<PaymentAttemptRow> | undefined) => {
	if (attempt?.payer_type !== "phone" || !attempt.payer_identifier) return null;
	const digits = attempt.payer_identifier.replace(/\D/g, "");
	return digits.length >= 8 ? `••••${digits.slice(-4)}` : "••••";
};

export const toTransactionSummaries = async (
	ctx: DomainContext,
	transactions: SdkTransactionFull[],
): Promise<TransactionSummary[]> => {
	const intentIds = uniqueIds(
		transactions.map((transaction) =>
			transaction.payment_intent_id.slice(INTENT_ID_PREFIX.length),
		),
	);
	const transactionIds = transactions.map((transaction) =>
		transaction.id.slice(TRANSACTION_ID_PREFIX.length),
	);
	if (!transactions.length) return [];
	const [names, intents, receipts, attempts, callbacks, stored] =
		await Promise.all([
			readCustomerNames(
				ctx,
				transactions.map((transaction) => transaction.customer_id),
			),
			ctx.adapter.findMany({
				model: "payment_intents",
				where: [{ field: "id", value: intentIds, operator: "in" }],
				select: ["id", "invoice_id"],
				limit: intentIds.length,
			}),
			ctx.adapter.findMany({
				model: "payment_receipts",
				where: [
					{
						field: "transaction_record_id",
						value: transactionIds,
						operator: "in",
						connector: "OR",
					},
					{
						field: "payment_intent_id",
						value: intentIds,
						operator: "in",
						connector: "OR",
					},
				],
				select: [
					"id",
					"transaction_record_id",
					"provider_transaction_id",
					"provider",
					"payment_intent_id",
				],
			}),
			ctx.adapter.findMany({
				model: "payment_attempts",
				where: [
					{ field: "payment_intent_id", value: intentIds, operator: "in" },
				],
				select: [
					"id",
					"payment_intent_id",
					"provider",
					"provider_reference",
					"reference",
					"receipt_id",
					"flow",
					"status",
					"payer_type",
					"payer_identifier",
					"last_error",
				],
			}),
			ctx.adapter.findMany({
				model: "provider_callbacks",
				where: [
					{ field: "payment_intent_id", value: intentIds, operator: "in" },
				],
				select: [
					"id",
					"provider",
					"payment_intent_id",
					"provider_reference",
					"payment_receipt_id",
					"receipt_number",
				],
				sortBy: { field: "id", direction: "desc" },
				limit: intentIds.length * CALLBACK_SCAN_PER_RECORD,
			}),
			ctx.adapter.findMany({
				model: "transactions",
				where: [{ field: "id", value: transactionIds, operator: "in" }],
				select: ["id", "currency"],
				limit: transactionIds.length,
			}),
		]);
	const currencies = new Map(stored.map((row) => [row.id, row.currency]));
	const callbacksByIntent = Map.groupBy(
		callbacks,
		(callback) => callback.payment_intent_id,
	);
	const receiptById = new Map(receipts.map((receipt) => [receipt.id, receipt]));
	const intentById = new Map(intents.map((intent) => [intent.id, intent]));
	const attemptsByIntent = Map.groupBy(
		attempts,
		(attempt) => attempt.payment_intent_id,
	);
	const receiptsByTransaction = Map.groupBy(
		receipts,
		(receipt) => receipt.transaction_record_id,
	);
	const receiptIds = receipts.flatMap((receipt) =>
		receipt.id ? [receipt.id] : [],
	);
	const [invoiceNumbers, allocations] = await Promise.all([
		readInvoiceNumbers(
			ctx,
			uniqueIds(intents.map((intent) => intent.invoice_id ?? null)),
		),
		receiptIds.length
			? ctx.adapter.findMany({
					model: "payment_receipt_allocations",
					where: [{ field: "receipt_id", value: receiptIds, operator: "in" }],
				})
			: [],
	]);
	const allocationsByReceipt = Map.groupBy(
		allocations,
		(allocation) => allocation.receipt_id,
	);
	return transactions.map((transaction) => {
		const intentId = transaction.payment_intent_id.slice(
			INTENT_ID_PREFIX.length,
		);
		const physicalId = transaction.id.slice(TRANSACTION_ID_PREFIX.length);
		const currency = currencies.get(physicalId) ?? transaction.currency;
		if (!currency) throw new Error("The transaction has no recorded currency.");
		const intent = intentById.get(intentId);
		const linked = receiptsByTransaction
			.get(physicalId)
			?.filter(
				(receipt) =>
					receipt.provider === transaction.payment_provider &&
					(!receipt.payment_intent_id ||
						receipt.payment_intent_id === intentId),
			);
		const direct = linked?.length === 1 ? linked[0] : undefined;
		const allocation = direct?.id
			? allocationsByReceipt
					.get(direct.id)
					?.find((row) => row.payment_intent_id === intentId)
			: undefined;
		const attempt = transactionAttempt(
			transaction,
			attemptsByIntent.get(intentId) ?? [],
			direct?.id ?? null,
			allocation?.attempt_id ?? null,
		);
		const fromAttempt = attempt?.receipt_id
			? receiptById.get(attempt.receipt_id)
			: undefined;
		const receipt =
			direct ??
			(fromAttempt?.payment_intent_id === intentId &&
			fromAttempt.provider === transaction.payment_provider &&
			!fromAttempt.transaction_record_id
				? fromAttempt
				: undefined);
		const receiptId = receipt?.id ?? null;
		const receiptNumber =
			receipt?.provider_transaction_id ??
			transactionReceiptMetadataSchema.safeParse(transaction.provider_metadata)
				.data?.receiptNumber ??
			null;
		const callback = callbacksByIntent.get(intentId)?.find((row) => {
			if (row.provider !== transaction.payment_provider) return false;
			if (row.payment_receipt_id) return row.payment_receipt_id === receiptId;
			if (row.receipt_number) return row.receipt_number === receiptNumber;
			return (
				row.provider_reference &&
				(row.provider_reference === transaction.provider_reference ||
					row.provider_reference === attempt?.provider_reference)
			);
		});
		const failed = transaction.status === "FAILED" ? attempt : undefined;
		return toTransactionSummary(
			transaction,
			names.get(transaction.customer_id) ?? null,
			{
				currency,
				failureCode:
					failed === undefined ? null : failureCodeOf(failed.last_error),
				failureMessage:
					failed === undefined ? null : failureMessageOf(failed.last_error),
				providerCode:
					failed === undefined ? null : providerCodeOf(failed.last_error),
				channel:
					transactionChannelSchema.safeParse(attempt?.flow?.toLowerCase())
						.data ?? null,
				phoneNumber: transactionPhone(attempt),
				receiptId,
				receiptNumber,
				invoiceId: prefixedOrNull(
					INVOICE_ID_PREFIX,
					intent?.invoice_id ?? null,
				),
				invoiceNumber:
					intent?.invoice_id == null
						? null
						: (invoiceNumbers.get(intent.invoice_id) ?? null),
				callbackId: prefixedOrNull(
					PROVIDER_CALLBACK_ID_PREFIX,
					callback?.id ?? null,
				),
			},
		);
	});
};

const readInvoiceByNumber = async (
	ctx: DomainContext,
	query: InvoiceListQuery,
	number: string,
): Promise<InvoiceList> => {
	const invoice = await ctx.internalAdapter.findInvoiceByNumber(number);
	const now = Date.now();
	const dueMatches =
		invoice === null ||
		query.due === undefined ||
		invoice.status !== "OPEN" ||
		(invoice.due_date !== null && invoice.due_date * 1000 < now) ===
			(query.due === "past");
	const matches =
		invoice !== null &&
		dueMatches &&
		(query.status === undefined ||
			query.status.length === 0 ||
			query.status.some((status) => status === invoice.status)) &&
		(query.customer === undefined ||
			sameId(invoice.customer_id, query.customer)) &&
		(query.subscription === undefined ||
			sameId(invoice.subscription_id, query.subscription));
	return {
		data: matches ? await toInvoiceListRows(ctx, [invoice]) : [],
		hasMore: false,
	};
};

const readInvoicesByDue = async (
	ctx: DomainContext,
	query: InvoiceListQuery,
	due: InvoiceDue,
): Promise<InvoiceList> => {
	const statuses = query.status ?? invoiceStatusSchema.options;
	const others = statuses.filter((status) => status !== "OPEN");
	const or: DomainWhere[] = [];
	if (others.length > 0) {
		or.push({
			field: "status",
			value: others,
			operator: "in",
			connector: "OR",
		});
	}
	if (statuses.includes("OPEN")) {
		or.push({
			field: "id",
			operator: "in",
			value: {
				model: "invoices",
				field: "id",
				where: openInvoiceDue(due, new Date()),
			},
			connector: "OR",
		});
	}

	const { direction, backward, bound } = cursorWindow(query, INVOICE_ID_PREFIX);
	const where: DomainWhere[] = [];
	if (query.customer !== undefined) {
		where.push({
			field: "customer_id",
			value: query.customer.slice(CUSTOMER_ID_PREFIX.length),
		});
	}
	if (query.subscription !== undefined) {
		where.push({
			field: "subscription_id",
			value: query.subscription.slice(SUBSCRIPTION_ID_PREFIX.length),
		});
	}
	if (bound !== null) where.push(pastBound(direction, bound));

	const rows = await ctx.adapter.findMany({
		model: "invoices",
		where: [...where, ...or],
		limit: query.limit + 1,
		sortBy: { field: "id", direction },
	});
	const cut = cursorPage(rows, query.limit, backward);
	const invoices = await Promise.all(
		cut.rows.flatMap((row) =>
			row.id === undefined ? [] : [ctx.internalAdapter.findInvoiceById(row.id)],
		),
	);
	return {
		data: await toInvoiceListRows(
			ctx,
			invoices.filter((invoice) => invoice !== null),
		),
		hasMore: cut.hasMore,
	};
};

export const readInvoices = async (
	ctx: DomainContext,
	query: InvoiceListQuery,
): Promise<InvoiceList> => {
	if (query.number !== undefined) {
		return readInvoiceByNumber(ctx, query, query.number);
	}
	if (query.due !== undefined) {
		return readInvoicesByDue(ctx, query, query.due);
	}

	const where: InvoiceFilter = {};
	if (query.status !== undefined) where.status = oneOrMany(query.status);
	if (query.customer !== undefined) where.customer_id = query.customer;
	if (query.subscription !== undefined) {
		where.subscription_id = query.subscription;
	}

	const page = await ctx.internalAdapter.listInvoices(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
		query.order,
	);

	return {
		data: await toInvoiceListRows(ctx, page.data),
		hasMore: page.has_more,
	};
};

export type InvoiceDunningState = {
	zone: string;
	startedAt: Date | null;
	config: ResolvedDunningConfig;
};

export const toInvoiceCollection = (input: {
	row: InvoiceDunningRow;
	state: InvoiceDunningState;
	lastFailureCode: string | null;
	attemptCount: number;
}): InvoiceCollection => {
	const {
		row,
		state: { zone, startedAt, config },
	} = input;
	const end = startedAt && dunningEpisodeEnd(startedAt, config);
	const cursor =
		row.attempt_count + (startedAt && !row.last_failure_code ? 1 : 0);
	const plannedReminders = plannedDunningRetries({
		attemptCount: cursor,
		nextPaymentAttempt: row.next_payment_attempt,
		dunningStartedAt: startedAt,
		zone,
		invoiceId: row.id,
		config,
		autoCharge: row.auto_advance && Boolean(config.emails.retryUpcoming),
	}).flatMap((at, index) => {
		if (
			(index === 0 && row.dunning_reminded_attempt === row.attempt_count + 1) ||
			(end && at.getTime() >= Math.floor(end.getTime() / 1000) * 1000)
		)
			return [];
		const reminder = dunningReminderAt({
			at,
			startedAt,
			lastFailureCode: row.last_failure_code,
			zone,
			currency: row.currency,
			invoiceId: row.id,
			config,
		});
		return [(reminder ?? at).toISOString()];
	});
	return {
		attemptCount: input.attemptCount,
		lastFailureCode: input.lastFailureCode,
		remindersStopped:
			!row.auto_advance ||
			!config.emails.retryUpcoming ||
			cursor >= maxDunningAttempts(config),
		nextReminderAt: plannedReminders[0] ?? null,
		plannedReminders,
		endsUnpaidBy: end?.toISOString() ?? null,
		timeZone: zone,
	};
};

const findInvoiceDunningRow = async (
	ctx: DomainContext,
	where: DomainWhere[],
): Promise<InvoiceDunningRow | null> => {
	const rows = await ctx.adapter.findMany({
		model: "invoices",
		where,
		limit: 1,
		sortBy: { field: "created_at", direction: "asc" },
	});
	// SAFETY: adapter.findMany without select returns complete invoices rows.
	return (rows as InvoiceDunningRow[])[0] ?? null;
};

const readDunningState = async (
	ctx: DomainContext,
	physicalInvoiceId: string,
): Promise<InvoiceDunningState> => {
	const state =
		await ctx.internalAdapter.findInvoiceDunningState(physicalInvoiceId);
	return {
		zone: resolveBillingTimeZone({
			customerTimeZone: state?.billing_time_zone ?? undefined,
			defaultTimeZone: ctx.options?.billingTimeZone,
		}),
		startedAt: state?.dunning_started_at ?? null,
		config: applyDunningOverride(
			ctx.dunning ?? DEFAULT_DUNNING_CONFIG,
			state?.dunning,
		),
	};
};

const paymentFailedEventSchema = z.object({
	error: z.object({ code: z.string() }),
});

const latestFailureCode = async (
	ctx: DomainContext,
	row: InvoiceDunningRow,
	intentsNewestFirst: readonly SdkPaymentIntentFull[],
): Promise<string | null> => {
	if (row.last_failure_code) return row.last_failure_code;
	const physicalInvoiceId = row.id;
	const [event] = await ctx.adapter.findMany({
		model: "events",
		where: [
			{ field: "object_type", value: "invoice" },
			{ field: "object_id", value: physicalInvoiceId },
			{ field: "type", value: "invoice.payment_failed" },
		],
		limit: 1,
		sortBy: { field: "created_at", direction: "desc" },
	});
	const parsed = paymentFailedEventSchema.safeParse(event?.data);
	if (parsed.success) return parsed.data.error.code;
	const failed = intentsNewestFirst.find(
		(intent) => intent.status === "FAILED",
	);
	return failed === undefined
		? null
		: failureCodeOf(failed.last_error ?? failed.latest_attempt?.last_error);
};

const readInvoiceCollection = async (
	ctx: DomainContext,
	invoice: SdkInvoice,
	physicalId: string,
	intentsNewestFirst?: readonly SdkPaymentIntentFull[],
): Promise<InvoiceCollection | null> => {
	if (
		invoice.status !== STATUS.openInvoice ||
		invoice.due_date !== null ||
		invoice.subscription_id === null
	) {
		return null;
	}
	const [row, state] = await Promise.all([
		findInvoiceDunningRow(ctx, [{ field: "id", value: physicalId }]),
		readDunningState(ctx, physicalId),
	]);
	return row === null
		? null
		: toInvoiceCollection({
				row,
				state,
				attemptCount: invoice.attempt_count ?? 0,
				lastFailureCode: intentsNewestFirst
					? await latestFailureCode(ctx, row, intentsNewestFirst)
					: row.last_failure_code,
			});
};

const requireInvoice = async (ctx: DomainContext, invoiceId: string) => {
	if (!invoiceIdSchema.safeParse(invoiceId).success) {
		throw new StudioDomainError(
			"unknown_invoice",
			`"${invoiceId}" is not an invoice id.`,
		);
	}

	const physicalId = invoiceId.slice(INVOICE_ID_PREFIX.length);
	const invoice = await ctx.internalAdapter.findInvoiceById(physicalId);
	if (invoice === null) {
		throw new StudioDomainError(
			"unknown_invoice",
			`no invoice "${invoiceId}" on this instance.`,
		);
	}

	return { invoice, physicalId };
};

export const readInvoiceEmailDeliveries = async (
	ctx: DomainContext,
	invoiceId: string,
): Promise<InvoiceEmailDelivery[] | null> => {
	const { invoice } = await requireInvoice(ctx, invoiceId);
	if (!ctx.emailDeliveries) return null;
	try {
		return invoiceEmailDeliveriesSchema.parse(
			await ctx.emailDeliveries(invoice.id),
		);
	} catch {
		throw new StudioDomainError(
			"domain_unavailable",
			"Email delivery status is unavailable.",
		);
	}
};

export const readInvoiceDetail = async (
	ctx: DomainContext,
	invoiceId: string,
): Promise<InvoiceDetail> => {
	const { invoice, physicalId } = await requireInvoice(ctx, invoiceId);
	const [customerName, lines, intents, events, [row], receiptRows] =
		await Promise.all([
			readCustomerName(ctx, invoice.customer_id),
			ctx.internalAdapter.findInvoiceItemsByInvoice(physicalId),
			ctx.internalAdapter.findPaymentIntentsByInvoice(physicalId),
			ctx.internalAdapter.listEvents(
				DETAIL_RELATED_LIMIT,
				undefined,
				undefined,
				{ object_type: "invoice", object_id: physicalId },
			),
			ctx.adapter.findMany({
				model: "invoices",
				where: [{ field: "id", value: physicalId }],
				limit: 1,
			}),
			ctx.adapter.findMany({
				model: "payment_receipts",
				where: [{ field: "matched_invoice_id", value: physicalId }],
				limit: DETAIL_RELATED_LIMIT,
				sortBy: { field: "id", direction: "desc" },
			}),
		]);

	const intentsNewestFirst = [...intents].sort(
		(a, b) => b.created_at - a.created_at,
	);
	const transactions = (
		await Promise.all(
			intentsNewestFirst.map((intent) =>
				ctx.internalAdapter.findTransactionsByPaymentIntent(
					intent.id.slice(INTENT_ID_PREFIX.length),
				),
			),
		)
	)
		.flat()
		.sort((a, b) => b.created_at - a.created_at);
	// SAFETY: adapter.findMany without select returns complete payment_receipts rows.
	const receipts = receiptRows as PaymentReceiptRow[];
	// SAFETY: adapter.findMany without select returns complete invoices rows.
	const invoiceRow = row as InvoiceRawRow | undefined;
	const clockId = invoiceRow?.test_clock_id ?? null;
	const testClock =
		clockId === null
			? null
			: ((await readClockRefs(ctx, [clockId])).get(clockId) ?? null);

	return {
		emailTracking: !!ctx.emailDeliveries,
		invoice: toInvoiceFull(invoice, customerName),
		lines: [...lines]
			.sort((a, b) => lineNumber(a.id) - lineNumber(b.id))
			.map(toInvoiceLine),
		paymentIntents: await toPaymentIntentSummaries(
			ctx,
			intentsNewestFirst.slice(0, DETAIL_RELATED_LIMIT),
		),
		timeline: events.data.map(toEventSummary),
		collection: await readInvoiceCollection(
			ctx,
			invoice,
			physicalId,
			intentsNewestFirst,
		),
		transactions: await toTransactionSummaries(
			ctx,
			transactions.slice(0, DETAIL_RELATED_LIMIT),
		),
		receipts: await toReceiptSummaries(
			ctx,
			receipts,
			await readFundingIntentIds(ctx, receipts),
		),
		metadata: invoiceRow?.metadata ?? null,
		updatedAt:
			invoiceRow?.updated_at === null || invoiceRow?.updated_at === undefined
				? null
				: isoFromUnix(unixFromDate(invoiceRow.updated_at)),
		testClock,
		raw: invoiceRow ?? null,
	};
};

const creditNoteLinesSchema = z.array(
	z.object({
		invoice_item_id: z.string(),
		description: z.string(),
		amount: z.number(),
		tax: z.number(),
	}),
);

const toCreditNoteSummary = (
	row: CreditNoteRow,
	invoiceNumber: string | null,
	customerName: string | null,
): CreditNoteSummary => {
	const lines = creditNoteLinesSchema.safeParse(row.lines);
	return {
		id: `${CREDIT_NOTE_ID_PREFIX}${row.id}`,
		number: row.number,
		status: row.status,
		outcome: row.outcome,
		reason: row.reason,
		amount: Number(row.amount),
		tax: Number(row.tax),
		currency: row.currency,
		invoiceId: `${INVOICE_ID_PREFIX}${row.invoice_id}`,
		invoiceNumber,
		customerId: `${CUSTOMER_ID_PREFIX}${row.customer_id}`,
		customerName,
		refundId: prefixedOrNull(REFUND_ID_PREFIX, row.refund_id),
		lines: lines.success
			? lines.data.map((line) => ({
					invoiceLineId: line.invoice_item_id,
					description: line.description,
					amount: line.amount,
					tax: line.tax,
				}))
			: [],
		voidedAt:
			row.voided_at === null ? null : isoFromUnix(unixFromDate(row.voided_at)),
		createdAt: isoFromUnix(unixFromDate(row.created_at)),
	};
};

const toCreditNoteSummaries = async (
	ctx: DomainContext,
	rows: CreditNoteRow[],
): Promise<CreditNoteSummary[]> => {
	const [invoiceNumbers, customerNames] = await Promise.all([
		readInvoiceNumbers(ctx, uniqueIds(rows.map((row) => row.invoice_id))),
		readCustomerNames(
			ctx,
			rows.map((row) => `${CUSTOMER_ID_PREFIX}${row.customer_id}`),
		),
	]);
	return rows.map((row) =>
		toCreditNoteSummary(
			row,
			invoiceNumbers.get(row.invoice_id) ?? null,
			customerNames.get(`${CUSTOMER_ID_PREFIX}${row.customer_id}`) ?? null,
		),
	);
};

export const toCreditNoteListRows = async (
	ctx: DomainContext,
	rows: CreditNoteRow[],
): Promise<CreditNoteListRow[]> => {
	const summaries = await toCreditNoteSummaries(ctx, rows);
	const refundIds = uniqueIds(rows.map((row) => row.refund_id));
	const refunds =
		refundIds.length === 0
			? []
			: await ctx.adapter.findMany({
					model: "refunds",
					where: [{ field: "id", value: refundIds, operator: "in" }],
					limit: refundIds.length,
				});
	const byId = new Map(
		refunds.flatMap((refund) =>
			refund.id === undefined ||
			refund.status === undefined ||
			refund.payment_intent_id === undefined
				? []
				: [
						[
							refund.id,
							{
								id: `${REFUND_ID_PREFIX}${refund.id}`,
								paymentIntentId: `${INTENT_ID_PREFIX}${refund.payment_intent_id}`,
								status: refund.status,
							},
						] as const,
					],
		),
	);
	return summaries.map((summary, index) => {
		const refundId = rows[index]?.refund_id ?? null;
		return {
			...summary,
			refund: refundId === null ? null : (byId.get(refundId) ?? null),
		};
	});
};

export const readCreditNotes = async (
	ctx: DomainContext,
	query: CreditNoteListQuery,
): Promise<CreditNoteList> => {
	const { direction, backward, bound } = cursorWindow(
		query,
		CREDIT_NOTE_ID_PREFIX,
	);
	const where: DomainWhere[] = [];
	if (query.invoice !== undefined) {
		where.push({
			field: "invoice_id",
			value: query.invoice.slice(INVOICE_ID_PREFIX.length),
		});
	}
	if (query.customer !== undefined) {
		where.push({
			field: "customer_id",
			value: query.customer.slice(CUSTOMER_ID_PREFIX.length),
		});
	}
	where.push(
		...whereIn("status", query.status),
		...whereIn("outcome", query.outcome),
	);
	if (bound !== null) where.push(pastBound(direction, bound));
	const rows = await ctx.adapter.findMany({
		model: "credit_notes",
		where,
		limit: query.limit + 1,
		sortBy: { field: "id", direction },
	});
	// SAFETY: a findMany on the credit_notes model answers whole CreditNoteRow rows.
	const cut = cursorPage(rows as CreditNoteRow[], query.limit, backward);
	return {
		data: await toCreditNoteListRows(ctx, cut.rows),
		hasMore: cut.hasMore,
	};
};

export const readCreditNoteDetail = async (
	ctx: DomainContext,
	creditNoteId: string,
): Promise<CreditNoteDetail> => {
	if (!creditNoteIdSchema.safeParse(creditNoteId).success) {
		throw new StudioDomainError(
			"unknown_credit_note",
			`"${creditNoteId}" is not a credit note id.`,
		);
	}
	const [found] = await ctx.adapter.findMany({
		model: "credit_notes",
		where: [
			{ field: "id", value: creditNoteId.slice(CREDIT_NOTE_ID_PREFIX.length) },
		],
		limit: 1,
	});
	if (found === undefined) {
		throw new StudioDomainError(
			"unknown_credit_note",
			`no credit note "${creditNoteId}" on this instance.`,
		);
	}
	// SAFETY: adapter.findMany without select returns complete credit_notes rows.
	const row = found as CreditNoteRow;
	const [[summary], refunds] = await Promise.all([
		toCreditNoteSummaries(ctx, [row]),
		row.refund_id === null
			? Promise.resolve([])
			: ctx.adapter.findMany({
					model: "refunds",
					where: [{ field: "id", value: row.refund_id }],
					limit: 1,
				}),
	]);
	// SAFETY: adapter.findMany without select returns complete refunds rows.
	const refund = (refunds as CreditNoteRefundRow[])[0];
	const [events, invoiceRows] = await Promise.all([
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "credit_note",
			object_id: row.id,
		}),
		ctx.adapter.findMany({
			model: "invoices",
			where: [{ field: "id", value: row.invoice_id }],
			limit: 1,
		}),
	]);
	const clockId = invoiceRows[0]?.test_clock_id ?? null;
	const testClock =
		clockId === null
			? null
			: ((await readClockRefs(ctx, [clockId])).get(clockId) ?? null);
	return {
		creditNote: {
			...(summary ?? toCreditNoteSummary(row, null, null)),
			memo: row.memo,
			metadata: row.metadata ?? null,
			updatedAt: isoFromUnix(unixFromDate(row.updated_at)),
		},
		refund:
			refund === undefined
				? null
				: {
						id: `${REFUND_ID_PREFIX}${refund.id}`,
						paymentIntentId: `${INTENT_ID_PREFIX}${refund.payment_intent_id}`,
						transactionId:
							refund.transaction_id === null ||
							refund.transaction_id === undefined
								? null
								: `${TRANSACTION_ID_PREFIX}${refund.transaction_id}`,
						status: refund.status,
						amount: Number(refund.amount),
						currency: refund.currency,
					},
		timeline: events.data.map(toEventSummary),
		testClock,
		raw: row,
	};
};

const PAYOUT_ID_PREFIX = "po_";
const CLOCK_ID_PREFIX = "clock_";

const storedPayoutMetadataSchema = z.object({
	initiation_outcome: z.string().optional().catch(undefined),
	reconciliation: z
		.object({
			pending: z.boolean().optional().catch(undefined),
			reason: z.string().optional().catch(undefined),
		})
		.optional()
		.catch(undefined),
});

export const payoutNoticesOf = (providerMetadata: unknown): PayoutNotice[] => {
	const parsed = storedPayoutMetadataSchema.safeParse(providerMetadata);
	if (!parsed.success) return [];
	const notices: PayoutNotice[] = [];
	if (parsed.data.reconciliation?.pending === true) {
		notices.push({
			kind: "reconciliation_pending",
			reason: parsed.data.reconciliation.reason ?? null,
		});
	}
	if (parsed.data.initiation_outcome === "unknown") {
		notices.push({ kind: "outcome_unknown", reason: null });
	}
	return notices;
};

type PayoutCallbackSeen = "result" | "timeout";

async function* payoutCallbacks(
	ctx: DomainContext,
	payouts: readonly PayoutRow[],
) {
	if (!payouts.length) return;
	const owners = new Set(
		payouts.map((row) =>
			payoutKey(row.provider, row.originator_conversation_id),
		),
	);
	const where: DomainWhere[] = [
		{
			field: "provider_reference",
			operator: "in",
			value: payouts.map((row) => row.originator_conversation_id),
		},
		{
			field: "provider",
			operator: "in",
			value: [...new Set(payouts.map((row) => row.provider))],
		},
	];
	const limit = 100;
	let after: string | undefined;
	for (;;) {
		const page = await ctx.adapter.findMany({
			model: "provider_callbacks",
			select: [
				"id",
				"provider",
				"provider_reference",
				"outcome_code",
				"payment_intent_id",
			],
			where:
				after === undefined
					? where
					: [...where, { field: "id", operator: "gt", value: after }],
			sortBy: { field: "id", direction: "asc" },
			limit,
		});
		for (const row of page) {
			if (!row.provider || !row.provider_reference) continue;
			const key = payoutKey(row.provider, row.provider_reference);
			if (owners.has(key)) yield { key, row };
		}
		const last = page.at(-1)?.id;
		if (page.length < limit || !last || last === after) return;
		after = last;
	}
}

const readPayoutCallbacks = async (
	ctx: DomainContext,
	rows: PayoutRow[],
): Promise<Map<string, PayoutCallbackSeen>> => {
	const seen = new Map<string, PayoutCallbackSeen>();
	let completed = 0;
	for await (const { key, row } of payoutCallbacks(ctx, rows)) {
		if (seen.get(key) === "result") continue;
		if (row.outcome_code === "timeout") seen.set(key, "timeout");
		else {
			seen.set(key, "result");
			if (++completed === rows.length) break;
		}
	}
	return seen;
};

const payoutCallbackOf = (
	row: PayoutRow,
	seen: PayoutCallbackSeen | undefined,
): PayoutCallback => {
	if (seen !== undefined) return seen;
	if (row.status !== "PROCESSING") return "none";
	const waited = Date.now() / 1000 - unixFromDate(row.updated_at);
	return waited < PAYOUT_CALLBACK_WAIT_SECONDS ? "waiting" : "none";
};

const metadataAccountSchema = z.object({
	account: z.string().optional(),
	app: z.string().optional(),
});

const payoutAccountOf = (metadata: PayoutRow["metadata"]): string | null => {
	const parsed = metadataAccountSchema.safeParse(metadata);
	if (!parsed.success) return null;
	const account = parsed.data.account ?? parsed.data.app;
	return account !== undefined && account.trim() !== "" ? account : null;
};

export const toPayoutSummary = (
	row: PayoutRow,
	customerName: string | null,
	callback: PayoutCallback,
): PayoutSummary => {
	const notices = payoutNoticesOf(row.provider_metadata);
	const sendStatus: ProviderRequestStatus =
		row.send_status ??
		(notices.some((notice) => notice.kind === "outcome_unknown")
			? "outcome_unknown"
			: "not_sent");
	return {
		id: `${PAYOUT_ID_PREFIX}${row.id}`,
		provider: row.provider,
		customerId: `${CUSTOMER_ID_PREFIX}${row.customer_id}`,
		customerName,
		amount: Number(row.amount),
		currency: row.currency,
		status: row.status,
		sendStatus,
		account:
			payoutAccountOf(row.provider_metadata) ?? payoutAccountOf(row.metadata),
		phoneNumber: /^\d+$/.test(row.recipient_identifier)
			? `+${row.recipient_identifier}`
			: row.recipient_identifier,
		receiverName: row.receiver_party_public_name,
		providerReference: row.provider_reference,
		conversationId: row.conversation_id,
		failureMessage: failureMessageOf(row.last_error),
		providerCode: providerCodeOf(row.last_error),
		callback,
		description: row.description,
		fromBalance: row.from_balance,
		needsReconciliation: notices.length > 0,
		createdAt: isoFromUnix(unixFromDate(row.created_at)),
	};
};

const dateOrNull = (date: Date | null): string | null =>
	date === null ? null : isoFromUnix(unixFromDate(date));

const PHONE_TERM = /^[+\d\s().-]+$/;
// A name search reads at most 500 customers; a name shared by more is cut off rather than scanned to the end.
const NAME_MATCH_LIMIT = 500;

const customerIdsNamed = async (
	ctx: DomainContext,
	term: string,
): Promise<string[]> => {
	const words = term.toLowerCase().split(/\s+/);
	const lead = words.reduce((longest, word) =>
		word.length > longest.length ? word : longest,
	);
	// SAFETY: adapter.findMany without select returns complete customers rows.
	const rows = (await ctx.adapter.findMany({
		model: "customers",
		where: ["first_name", "last_name"].map((field) => ({
			field,
			value: caseFoldedPattern(lead),
			operator: "contains" as const,
			connector: "OR" as const,
		})),
		limit: NAME_MATCH_LIMIT,
	})) as Array<Pick<CustomerRow, "id" | "first_name" | "last_name">>;
	return rows
		.filter((row) =>
			words.every(
				(word) =>
					includesTerm(row.first_name, word) ||
					includesTerm(row.last_name, word),
			),
		)
		.map((row) => row.id);
};

const PAYOUT_REFERENCE_TERM = /^(?=.*\d)[A-Za-z0-9_-]{8,}$/;

const PAYOUT_REFERENCE_FIELDS = [
	"provider_reference",
	"conversation_id",
	"originator_conversation_id",
];

export const readPayouts = async (
	ctx: DomainContext,
	query: PayoutListQuery,
): Promise<PayoutList> => {
	const { direction, backward, bound } = cursorWindow(query, PAYOUT_ID_PREFIX);
	const where: DomainWhere[] = [];
	const or: DomainWhere[] = [];
	if (query.search !== undefined) {
		if (PHONE_TERM.test(query.search)) {
			where.push({
				field: "recipient_identifier",
				value: caseFoldedPattern(phoneSearchKey(query.search)),
				operator: "contains",
			});
		} else if (PAYOUT_REFERENCE_TERM.test(query.search)) {
			for (const field of PAYOUT_REFERENCE_FIELDS) {
				or.push({
					field,
					value: caseFoldedPattern(query.search),
					operator: "contains",
					connector: "OR",
				});
			}
		} else {
			const ids = await customerIdsNamed(ctx, query.search);
			if (ids.length === 0) return { data: [], hasMore: false };
			where.push({ field: "customer_id", value: ids, operator: "in" });
		}
	}
	where.push(...whereIn("status", query.status));
	if (query.customer !== undefined) {
		where.push({
			field: "customer_id",
			value: query.customer.slice(CUSTOMER_ID_PREFIX.length),
		});
	}
	if (query.createdBefore !== undefined) {
		where.push({
			field: "created_at",
			value: new Date(query.createdBefore),
			operator: "lt",
		});
	}
	if (bound !== null) where.push(pastBound(direction, bound));
	// SAFETY: adapter.findMany without select returns complete payouts rows.
	const rows = (await ctx.adapter.findMany({
		model: "payouts",
		where: [...where, ...or],
		limit: query.limit + 1,
		sortBy: { field: "id", direction },
	})) as PayoutRow[];
	const cut = cursorPage(rows, query.limit, backward);
	return {
		data: await toPayoutRows(ctx, cut.rows),
		hasMore: cut.hasMore,
	};
};

export const toPayoutRows = async (
	ctx: DomainContext,
	rows: PayoutRow[],
): Promise<PayoutList["data"]> => {
	const [names, callbacks] = await Promise.all([
		readCustomerNames(
			ctx,
			rows.map((row) => `${CUSTOMER_ID_PREFIX}${row.customer_id}`),
		),
		readPayoutCallbacks(ctx, rows),
	]);
	return rows.map((row) =>
		toPayoutSummary(
			row,
			names.get(`${CUSTOMER_ID_PREFIX}${row.customer_id}`) ?? null,
			payoutCallbackOf(
				row,
				callbacks.get(payoutKey(row.provider, row.originator_conversation_id)),
			),
		),
	);
};

export const readPayoutDetail = async (
	ctx: DomainContext,
	payoutId: string,
): Promise<PayoutDetail> => {
	if (!payoutIdSchema.safeParse(payoutId).success) {
		throw new StudioDomainError(
			"unknown_payout",
			`"${payoutId}" is not a payout id.`,
		);
	}
	const [found] = await ctx.adapter.findMany({
		model: "payouts",
		where: [{ field: "id", value: payoutId.slice(PAYOUT_ID_PREFIX.length) }],
		limit: 1,
	});
	if (found === undefined) {
		throw new StudioDomainError(
			"unknown_payout",
			`no payout "${payoutId}" on this instance.`,
		);
	}
	// SAFETY: adapter.findMany without select returns complete payouts rows.
	const row = found as PayoutRow;
	const customerId = `${CUSTOMER_ID_PREFIX}${row.customer_id}`;
	const [names, callbacks, callbackRows] = await Promise.all([
		readCustomerNames(ctx, [customerId]),
		readPayoutCallbacks(ctx, [row]),
		ctx.adapter.findMany({
			model: "provider_callbacks",
			where: [
				{ field: "provider", value: row.provider },
				{ field: "provider_reference", value: row.originator_conversation_id },
			],
			limit: DETAIL_RELATED_LIMIT,
			sortBy: { field: "id", direction: "desc" },
		}),
	]);
	const callback = payoutCallbackOf(
		row,
		callbacks.get(payoutKey(row.provider, row.originator_conversation_id)),
	);
	const failure = paymentErrorOf(row.last_error, () =>
		paymentErrorSource(ctx.paymentRegistry, { provider: row.provider }),
	);
	// SAFETY: adapter.findMany without select returns complete provider_callbacks rows.
	const callbacksList = callbackRows as ProviderCallbackRow[];
	const terms =
		phonePayoutTerms(ctx, !!row.test_clock_id, row.provider).find(
			(terms) => terms.currency === row.currency,
		) ?? null;
	const summary = toPayoutSummary(row, names.get(customerId) ?? null, callback);
	return {
		payout: {
			...summary,
			canProcess:
				terms?.provider === row.provider &&
				(!ctx.paymentRegistry.configured ||
					z
						.object({ configured_payout: z.string().min(1) })
						.safeParse(row.provider_metadata).success) &&
				payoutAmountIssue(terms, summary) === null &&
				!!row.recipient_identifier.trim(),
			originatorConversationId: row.originator_conversation_id,
			fee: row.fee === null ? null : Number(row.fee),
			error: failure === null ? null : { ...failure, customerMessage: null },
			notices: payoutNoticesOf(row.provider_metadata),
			testClockId:
				row.test_clock_id === null
					? null
					: `${CLOCK_ID_PREFIX}${row.test_clock_id}`,
			providerMetadata: publicProviderMetadata(row.provider_metadata),
			metadata: row.metadata ?? null,
			succeededAt: dateOrNull(row.succeeded_at),
			failedAt: dateOrNull(row.failed_at),
			canceledAt: dateOrNull(row.canceled_at),
			updatedAt: isoFromUnix(unixFromDate(row.updated_at)),
		},
		callbacks: callbacksList.map(toProviderCallbackSummary),
	};
};

export const SUBSCRIPTION_ID_PREFIX = "sub_";
const SUBSCRIPTION_ITEM_ID_PREFIX = "si_";

const itemsInOrder = <
	Item extends { id: string; created_at: number },
>(subscription: {
	items: Item[];
}): Item[] =>
	[...subscription.items].sort(
		(a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id),
	);

const productNameOf = (
	price: { product_id: string },
	productNames: ReadonlyMap<string, string>,
): string => productNames.get(price.product_id) ?? price.product_id;

export type SdkSubscriptionRow = Pick<
	SdkSubscription,
	| "id"
	| "currency"
	| "customer_id"
	| "status"
	| "collection_method"
	| "cancel_at_period_end"
	| "canceled_at"
	| "current_period_start"
	| "current_period_end"
	| "trial_end"
	| "created_at"
> & {
	items: Array<
		Pick<SdkSubscriptionItem, "id" | "created_at" | "quantity"> & {
			price: Pick<
				SdkPrice,
				| "product_id"
				| "type"
				| "unit_amount"
				| "currency"
				| "currency_options"
				| "transform_quantity"
				| "billing_interval"
				| "billing_interval_count"
			>;
		}
	>;
};

type ItemPrice = SdkSubscriptionRow["items"][number]["price"];

const itemUnitAmount = (
	price: ItemPrice,
	currency = price.currency,
): number | null =>
	currency === price.currency
		? price.unit_amount
		: (price.currency_options?.[currency]?.unit_amount ?? null);

const billedQuantity = (
	quantity: number,
	transform: SdkPrice["transform_quantity"],
) =>
	packageQuantity(
		quantity,
		transform?.divide_by ?? null,
		transform?.round ?? null,
	);

const sameCadence = (a: ItemPrice, b: ItemPrice): boolean =>
	a.billing_interval === b.billing_interval &&
	(a.billing_interval_count ?? 1) === (b.billing_interval_count ?? 1);

export const planOf = (
	items: SdkSubscriptionRow["items"],
	productNames: ReadonlyMap<string, string>,
	subscriptionCurrency?: string,
): SubscriptionPlan | null => {
	const ordered = itemsInOrder({ items });
	const anchor =
		ordered.find((item) => item.price.type !== "METERED") ?? ordered[0];
	if (anchor === undefined) return null;
	const currency = subscriptionCurrency ?? anchor.price.currency;
	const billed = ordered.filter(
		(item) =>
			item.price.type !== "METERED" &&
			(subscriptionCurrency !== undefined ||
				item.price.currency === currency) &&
			sameCadence(item.price, anchor.price),
	);
	let amount: number | null = billed.length === 0 ? null : 0;
	for (const item of billed) {
		const unitAmount = itemUnitAmount(item.price, currency);
		if (amount === null || unitAmount === null) {
			amount = null;
			break;
		}
		amount +=
			unitAmount * billedQuantity(item.quantity, item.price.transform_quantity);
	}
	return {
		productName: productNameOf(anchor.price, productNames),
		unitAmount: itemUnitAmount(anchor.price, currency),
		quantity: anchor.quantity,
		...(anchor.price.transform_quantity?.divide_by && {
			billedQuantity: billedQuantity(
				anchor.quantity,
				anchor.price.transform_quantity,
			),
		}),
		amount,
		itemCount: billed.length,
		usageOnly: billed.length === 0,
		currency,
		interval: anchor.price.billing_interval,
		intervalCount: anchor.price.billing_interval_count,
	};
};

export const toSubscriptionSummary = (
	subscription: SdkSubscriptionRow,
	customerName: string | null,
	productNames: ReadonlyMap<string, string>,
): SubscriptionSummary => {
	// SAFETY: subscriptions.status and collection_method are constrained by the database schema to SubscriptionStatus and InvoiceCollectionMethod.
	return {
		id: subscription.id,
		customerId: subscription.customer_id,
		customerName,
		status: subscription.status as SubscriptionStatus,
		plan: planOf(subscription.items, productNames, subscription.currency),
		collectionMethod: subscription.collection_method as InvoiceCollectionMethod,
		cancelAtPeriodEnd: subscription.cancel_at_period_end,
		canceledAt: isoOrNull(subscription.canceled_at),
		currentPeriodStart: isoFromUnix(subscription.current_period_start),
		currentPeriodEnd: isoFromUnix(subscription.current_period_end),
		trialEnd: isoOrNull(subscription.trial_end),
		createdAt: isoFromUnix(subscription.created_at),
	};
};

const readProductNames = async (
	ctx: DomainContext,
	productIds: string[],
): Promise<Map<string, string>> => {
	const unique = [...new Set(productIds)];
	if (unique.length === 0) return new Map();
	const rows = await ctx.adapter.findMany({
		model: "products",
		where: [
			{
				field: "id",
				value: unique.map((id) => id.slice(PRODUCT_ID_PREFIX.length)),
				operator: "in",
			},
		],
		limit: unique.length,
	});
	return new Map(
		rows.flatMap((row) =>
			row.id === undefined || row.name === undefined
				? []
				: [[`${PRODUCT_ID_PREFIX}${row.id}`, row.name] as const],
		),
	);
};

export const toSubscriptionSummaries = async (
	ctx: DomainContext,
	subscriptions: SdkSubscription[],
): Promise<SubscriptionListRow[]> => {
	const bare = subscriptions.map((subscription) =>
		subscription.id.slice(SUBSCRIPTION_ID_PREFIX.length),
	);
	const [names, productNames, owners, latest] = await Promise.all([
		readCustomerNames(
			ctx,
			subscriptions.map((subscription) => subscription.customer_id),
		),
		readProductNames(
			ctx,
			subscriptions.flatMap((subscription) => {
				const [first] = itemsInOrder(subscription);
				return first === undefined ? [] : [first.price.product_id];
			}),
		),
		bare.length === 0
			? Promise.resolve([])
			: ctx.adapter.findMany({
					model: "subscriptions",
					where: [{ field: "id", value: bare, operator: "in" }],
					limit: bare.length,
				}),
		Promise.all(
			bare.map((id) =>
				ctx.adapter.findMany({
					model: "invoices",
					where: [{ field: "subscription_id", value: id }],
					limit: 1,
					sortBy: { field: "created_at", direction: "desc" },
				}),
			),
		),
	]);
	const clockRefs = await readClockRefs(
		ctx,
		owners.map((row) => row.test_clock_id),
	);
	const clockOf = new Map(
		owners.flatMap((row) =>
			row.id === undefined ||
			row.test_clock_id === null ||
			row.test_clock_id === undefined
				? []
				: [[row.id, clockRefs.get(row.test_clock_id) ?? null] as const],
		),
	);
	return subscriptions.map((subscription, index) => {
		const [invoice] = latest[index] ?? [];
		// SAFETY: invoices.status is constrained by the database schema to InvoiceStatus values.
		return {
			...toSubscriptionSummary(
				subscription,
				names.get(subscription.customer_id) ?? null,
				productNames,
			),
			latestInvoice:
				invoice === undefined ||
				invoice.id === undefined ||
				invoice.status === undefined
					? null
					: {
							id: `${INVOICE_ID_PREFIX}${invoice.id}`,
							number: invoice.number ?? null,
							status: invoice.status as InvoiceStatus,
						},
			testClock:
				clockOf.get(subscription.id.slice(SUBSCRIPTION_ID_PREFIX.length)) ??
				null,
		};
	});
};

const searchSubscriptions = async (
	ctx: DomainContext,
	query: SubscriptionListQuery,
	term: string,
): Promise<SubscriptionList> => {
	const customerIds = await customerIdsMatching(ctx, term);
	const or: DomainWhere[] = [];
	if (term.startsWith(SUBSCRIPTION_ID_PREFIX)) {
		or.push({
			field: "id",
			value: term.slice(SUBSCRIPTION_ID_PREFIX.length),
			connector: "OR",
		});
	}
	if (customerIds.length > 0) {
		or.push({
			field: "customer_id",
			value: customerIds,
			operator: "in",
			connector: "OR",
		});
	}
	if (or.length === 0) return { data: [], hasMore: false };

	const { direction, backward, bound } = cursorWindow(
		query,
		SUBSCRIPTION_ID_PREFIX,
	);
	const where: DomainWhere[] = whereIn("status", query.status);
	if (query.customer !== undefined) {
		where.push({
			field: "customer_id",
			value: query.customer.slice(CUSTOMER_ID_PREFIX.length),
		});
	}
	if (bound !== null) where.push(pastBound(direction, bound));

	const rows = await ctx.adapter.findMany({
		model: "subscriptions",
		where: [...where, ...or],
		limit: query.limit + 1,
		sortBy: { field: "id", direction },
	});
	const cut = cursorPage(rows, query.limit, backward);
	const subscriptions = await Promise.all(
		cut.rows.flatMap((row) =>
			row.id === undefined
				? []
				: [ctx.internalAdapter.findSubscriptionById(row.id)],
		),
	);
	return {
		data: await toSubscriptionSummaries(
			ctx,
			subscriptions.filter((subscription) => subscription !== null),
		),
		hasMore: cut.hasMore,
	};
};

export const readSubscriptions = async (
	ctx: DomainContext,
	query: SubscriptionListQuery,
): Promise<SubscriptionList> => {
	if (query.search !== undefined) {
		return searchSubscriptions(ctx, query, query.search);
	}

	const where: CustomerStatusFilter = {};
	if (query.status !== undefined) where.status = oneOrMany(query.status);
	if (query.customer !== undefined) where.customer_id = query.customer;

	const page = await ctx.internalAdapter.listSubscriptions(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
		query.order,
	);

	return {
		data: await toSubscriptionSummaries(ctx, page.data),
		hasMore: page.has_more,
	};
};

const findSubscription = async (
	ctx: DomainContext,
	subscriptionId: string,
): Promise<SdkSubscription> => {
	if (!subscriptionIdSchema.safeParse(subscriptionId).success) {
		throw new StudioDomainError(
			"unknown_subscription",
			`"${subscriptionId}" is not a subscription id.`,
		);
	}
	const subscription = await ctx.internalAdapter.findSubscriptionById(
		subscriptionId.slice(SUBSCRIPTION_ID_PREFIX.length),
	);
	if (subscription === null) {
		throw new StudioDomainError(
			"unknown_subscription",
			`no subscription "${subscriptionId}" on this instance.`,
		);
	}
	return subscription;
};

export const readSubscriptionSummary = async (
	ctx: DomainContext,
	subscriptionId: string,
): Promise<SubscriptionSummary> => {
	const subscription = await findSubscription(ctx, subscriptionId);
	const [first] = itemsInOrder(subscription);
	const [customerName, productNames] = await Promise.all([
		readCustomerName(ctx, subscription.customer_id),
		readProductNames(ctx, first === undefined ? [] : [first.price.product_id]),
	]);
	return toSubscriptionSummary(subscription, customerName, productNames);
};

const readSeats = async (
	ctx: DomainContext,
	itemId: string,
): Promise<SubscriptionItem["seats"]> => {
	const physicalId = itemId.slice(SUBSCRIPTION_ITEM_ID_PREFIX.length);
	const [assigned, page] = await Promise.all([
		ctx.internalAdapter.countAssignedSubscriptionSeats(physicalId),
		ctx.internalAdapter.listSubscriptionSeats(
			physicalId,
			DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			{ status: "ASSIGNED" },
		),
	]);
	return {
		assigned,
		list: page.data.map((seat): SeatSummary => ({
			id: seat.id,
			externalSeatId: seat.external_seat_id,
			assignedAt: isoFromUnix(seat.assigned_at),
		})),
	};
};

const toSubscriptionFull = (
	subscription: SdkSubscription,
	customerName: string | null,
	productNames: ReadonlyMap<string, string>,
): SubscriptionFull => ({
	...toSubscriptionSummary(subscription, customerName, productNames),
	trialStart: isoOrNull(subscription.trial_start),
	endedAt: isoOrNull(subscription.ended_at),
	pausedAt: isoOrNull(subscription.paused_at),
	resumesAt: isoOrNull(subscription.resumes_at),
	billingTimeZone: subscription.billing_time_zone,
	billingCycleAnchor: isoOrNull(subscription.billing_cycle_anchor),
	daysUntilDue: subscription.days_until_due,
	billingThresholdAmountGte:
		subscription.billing_thresholds?.amount_gte ?? null,
});

const readPastDue = async (
	ctx: DomainContext,
	subscription: SdkSubscription,
	physicalId: string,
	intentsNewestFirst: readonly SdkPaymentIntentFull[],
): Promise<SubscriptionPastDue | null> => {
	if (subscription.status !== "PAST_DUE") return null;
	const row = await findInvoiceDunningRow(ctx, [
		{ field: "subscription_id", value: physicalId },
		{ field: "status", value: STATUS.openInvoice },
		{ field: "due_date", value: null },
	]);
	if (row === null) return null;
	const invoiceId = `${INVOICE_ID_PREFIX}${row.id}`;
	const [state, invoice, lastFailureCode] = await Promise.all([
		readDunningState(ctx, row.id),
		ctx.internalAdapter.findInvoiceById(row.id),
		latestFailureCode(
			ctx,
			row,
			intentsNewestFirst.filter((intent) =>
				sameId(intent.invoice_id, invoiceId),
			),
		),
	]);
	return {
		invoiceId,
		invoiceNumber: row.number,
		collection: toInvoiceCollection({
			row,
			state,
			attemptCount: invoice?.attempt_count ?? 0,
			lastFailureCode,
		}),
	};
};

const readSubscriptionExtras = async (
	ctx: DomainContext,
	subscription: SdkSubscription,
	physicalId: string,
	items: ReadonlyArray<SdkSubscriptionItem>,
	productNames: ReadonlyMap<string, string>,
): Promise<
	Pick<
		SubscriptionDetail,
		| "metadata"
		| "updatedAt"
		| "testClock"
		| "raw"
		| "discounts"
		| "paymentMethod"
		| "usage"
		| "benefitGrants"
		| "upcomingInvoice"
	>
> => {
	const priceIds = items.map((item) =>
		item.price.id.slice(PRICE_ID_PREFIX.length),
	);
	const [[row], priceRows, grants] = await Promise.all([
		ctx.adapter.findMany({
			model: "subscriptions",
			where: [{ field: "id", value: physicalId }],
			limit: 1,
		}),
		priceIds.length === 0
			? []
			: ctx.adapter.findMany({
					model: "prices",
					where: [{ field: "id", value: priceIds, operator: "in" }],
					limit: priceIds.length,
				}),
		ctx.adapter.findMany({
			model: "benefit_grants",
			where: [{ field: "subscription_id", value: physicalId }],
			limit: DETAIL_RELATED_LIMIT,
			sortBy: { field: "id", direction: "desc" },
		}),
	]);
	const additional = z
		.array(z.string())
		.safeParse(row?.additional_discount_ids);
	const discountIds = uniqueIds([
		row?.discount_id ?? null,
		...(additional.success ? additional.data : []),
	]);
	const paymentMethodId = row?.payment_method_id ?? null;
	const clockId = row?.test_clock_id ?? null;
	// SAFETY: adapter.findMany without select returns complete benefit_grants rows.
	const grantRows = grants as BenefitGrantRow[];
	const [discounts, [method], clockRefs, benefitGrants] = await Promise.all([
		Promise.all(
			discountIds.map((id) => ctx.internalAdapter.findDiscountById(id)),
		),
		paymentMethodId === null
			? []
			: ctx.adapter.findMany({
					model: "payment_methods",
					where: [{ field: "id", value: paymentMethodId }],
					limit: 1,
				}),
		readClockRefs(ctx, [clockId]),
		toBenefitGrantSummaries(ctx, grantRows),
	]);

	// SAFETY: adapter.findMany without select returns complete prices rows.
	const prices = new Map(
		(priceRows as PriceRow[]).map((price) => [price.id, price]),
	);
	const meterIdOf = (item: SdkSubscriptionItem): string | null =>
		prices.get(item.price.id.slice(PRICE_ID_PREFIX.length))?.meter_id ?? null;
	const periodStart = isoFromUnix(subscription.current_period_start);
	const periodEnd = isoFromUnix(subscription.current_period_end);
	const usageByMeter = new Map(
		await Promise.all(
			uniqueIds(items.map(meterIdOf)).map(async (meterId) => {
				const [meter, rollups] = await Promise.all([
					ctx.internalAdapter.findMeterById(meterId),
					ctx.adapter.findMany({
						model: "meter_usage_rollups",
						where: [
							{ field: "meter_id", value: meterId },
							{ field: "customer_id", value: subscription.customer_id },
							{
								field: "bucket_start",
								value: new Date(subscription.current_period_start * 1000),
								operator: "gte",
							},
							{
								field: "bucket_start",
								value: new Date(subscription.current_period_end * 1000),
								operator: "lt",
							},
						],
						limit: UNCAPPED,
					}),
				]);
				return [meterId, { meter, rollups }] as const;
			}),
		),
	);
	const usage: SubscriptionDetail["usage"] = items.flatMap((item) => {
		const meterId = meterIdOf(item);
		const found = meterId === null ? undefined : usageByMeter.get(meterId);
		if (meterId === null || found === undefined || found.meter === null) {
			return [];
		}
		const { meter, rollups } = found;
		const eventCount = rollups.reduce(
			(sum, rollup) => sum + Number(rollup.event_count ?? 0),
			0,
		);
		const total = rollups.reduce(
			(sum, rollup) => sum + Number(rollup.value_sum ?? 0),
			0,
		);
		const maxes = rollups.flatMap((rollup) =>
			rollup.max_value === null || rollup.max_value === undefined
				? []
				: [Number(rollup.max_value)],
		);
		const value =
			meter.aggregation === "COUNT"
				? eventCount
				: meter.aggregation === "SUM"
					? total
					: meter.aggregation === "MAX"
						? Math.max(0, ...maxes)
						: null;
		return [
			{
				itemId: item.id,
				productName: productNameOf(item.price, productNames),
				meterId: `${METER_ID_PREFIX}${meterId}`,
				meterName: meter.name,
				aggregation: meter.aggregation,
				aggregationProperty: meter.aggregation_property,
				eventCount,
				value,
				periodStart,
				periodEnd,
			},
		];
	});

	const reason =
		subscription.status === "TRIALING" && subscription.trial_end !== null
			? "trial_end"
			: "renewal";
	const renews =
		(subscription.status === "ACTIVE" || subscription.status === "TRIALING") &&
		!subscription.cancel_at_period_end &&
		subscription.ended_at === null &&
		items.length > 0;
	const currency = subscription.currency ?? items[0]?.price.currency ?? "";
	const lines = items.map((item) => {
		const metered = item.price.type === "METERED" || meterIdOf(item) !== null;
		const fixed =
			!metered &&
			(item.price.pricing_model === "FLAT" ||
				item.price.pricing_model === "PER_UNIT" ||
				item.price.pricing_model === "PACKAGE");
		const unitAmount = fixed ? itemUnitAmount(item.price, currency) : null;
		return {
			itemId: item.id,
			description: productNameOf(item.price, productNames),
			quantity: item.quantity,
			unitAmount,
			amount:
				unitAmount === null
					? null
					: unitAmount *
						billedQuantity(item.quantity, item.price.transform_quantity),
			metered,
		};
	});
	const total = lines.every((line) => line.amount !== null)
		? lines.reduce((sum, line) => sum + (line.amount ?? 0), 0)
		: null;

	return {
		metadata: row?.metadata ?? null,
		updatedAt:
			row?.updated_at === null || row?.updated_at === undefined
				? null
				: isoFromUnix(unixFromDate(row.updated_at)),
		testClock: clockId === null ? null : (clockRefs.get(clockId) ?? null),
		raw: row ?? null,
		discounts: discounts.flatMap((discount) =>
			discount === null ? [] : [toDiscountSummary(discount, new Date())],
		),
		paymentMethod:
			method === undefined || method.id === undefined
				? null
				: {
						id: `${PAYMENT_METHOD_ID_PREFIX}${method.id}`,
						phoneNumber: method.payer_identifier ?? "",
						isDefault: method.is_default ?? false,
						deleted: method.deleted ?? false,
					},
		usage,
		benefitGrants,
		upcomingInvoice: renews
			? {
					at:
						reason === "trial_end" && subscription.trial_end !== null
							? isoFromUnix(subscription.trial_end)
							: periodEnd,
					reason,
					currency,
					total,
					lines,
				}
			: null,
	};
};

export const readSubscriptionDetail = async (
	ctx: DomainContext,
	subscriptionId: string,
): Promise<SubscriptionDetail> => {
	const subscription = await findSubscription(ctx, subscriptionId);
	const physicalId = subscriptionId.slice(SUBSCRIPTION_ID_PREFIX.length);

	const [
		customerName,
		productNames,
		items,
		invoices,
		intents,
		events,
		[credit],
		pending,
	] = await Promise.all([
		readCustomerName(ctx, subscription.customer_id),
		readProductNames(
			ctx,
			subscription.items.map((item) => item.price.product_id),
		),
		Promise.all(
			itemsInOrder(subscription).map(async (item) => ({
				item,
				seats: await readSeats(ctx, item.id),
			})),
		),
		ctx.internalAdapter.listInvoices(
			DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			{ subscription_id: subscription.id },
		),
		ctx.internalAdapter.findPaymentIntentsBySubscription(physicalId),
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "subscription",
			object_id: physicalId,
		}),
		ctx.adapter.findMany({
			model: "customer_balance_transactions",
			where: [
				{ field: "subscription_id", value: physicalId },
				{ field: "type", value: "PRORATION_CREDIT" },
			],
			limit: 1,
		}),
		ctx.internalAdapter.findPendingSubscriptionSchedule(subscription.id),
	]);
	// SAFETY: adapter.findMany without select returns complete customer_balance_transactions rows.
	const prorationCredit =
		credit === undefined ? null : (credit as CustomerBalanceTransactionRow);
	const pendingPrices = await readPricesById(
		ctx,
		(pending?.phases ?? []).flatMap((phase) =>
			phase.items.map((item) => item.price_id),
		),
	);

	const intentsNewestFirst = [...intents].sort(
		(a, b) => b.created_at - a.created_at,
	);

	return {
		subscription: toSubscriptionFull(subscription, customerName, productNames),
		items: items.map(({ item, seats }): SubscriptionItem => ({
			id: item.id,
			priceId: item.price.id,
			productId: item.price.product_id,
			productName: productNameOf(item.price, productNames),
			unitAmount: itemUnitAmount(item.price, subscription.currency),
			currency: subscription.currency ?? item.price.currency,
			interval: item.price.billing_interval,
			intervalCount: item.price.billing_interval_count,
			quantity: item.quantity,
			...(item.price.transform_quantity?.divide_by && {
				billedQuantity:
					item.price.type === "METERED"
						? null
						: billedQuantity(item.quantity, item.price.transform_quantity),
			}),
			seats,
		})),
		pendingChange:
			pending === null || pending.next_phase_at === null
				? null
				: {
						scheduleId: pending.id,
						nextPhaseAt: isoFromUnix(pending.next_phase_at),
						phases: pending.phases
							.filter((phase) => phase.applied_at === null)
							.map((phase) => ({
								startsAt: isoFromUnix(phase.start_date),
								items: phase.items.map((item) => ({
									priceId: item.price_id,
									productName:
										pendingPrices.get(item.price_id)?.productName ??
										item.price_id,
									quantity: item.quantity,
								})),
							})),
					},
		invoices: await toInvoiceSummaries(ctx, invoices.data),
		paymentIntents: await toPaymentIntentSummaries(
			ctx,
			intentsNewestFirst.slice(0, DETAIL_RELATED_LIMIT),
		),
		timeline: events.data.map(toEventSummary),
		pastDue: await readPastDue(
			ctx,
			subscription,
			physicalId,
			intentsNewestFirst,
		),
		balanceCredit:
			prorationCredit === null
				? null
				: {
						id: `${BALANCE_TRANSACTION_ID_PREFIX}${prorationCredit.id}`,
						amount: prorationCredit.amount,
						currency: prorationCredit.currency,
						createdAt: isoFromUnix(unixFromDate(prorationCredit.created_at)),
					},
		...(await readSubscriptionExtras(
			ctx,
			subscription,
			physicalId,
			itemsInOrder(subscription),
			productNames,
		)),
	};
};

export const CHECKOUT_SESSION_ID_PREFIX = "cs_";
const PAYMENT_LINK_ID_PREFIX = "plink_";

const linesInOrder = (session: {
	line_items: SdkCheckoutSessionLineItem[];
}): SdkCheckoutSessionLineItem[] =>
	[...session.line_items].sort((a, b) => a.id - b.id);

const publicPriceId = (id: string): string =>
	id.startsWith(PRICE_ID_PREFIX) ? id : `${PRICE_ID_PREFIX}${id}`;

type CheckoutLines = {
	currency?: string;
	mode: string;
	trial_period_days?: number | null;
	line_items: ReadonlyArray<{ price_id: string; quantity: number }>;
};

const pricedCheckout = (
	input: CheckoutLines,
	prices: ReadonlyMap<string, CheckoutPrice>,
	source: "session" | "link",
) => {
	const startsTrial =
		source === "session" &&
		input.mode === "SUBSCRIPTION" &&
		(input.trial_period_days != null
			? input.trial_period_days > 0
			: input.line_items.some(
					(line) =>
						(prices.get(publicPriceId(line.price_id))?.trialPeriodDays ?? 0) >
						0,
				));
	const [first] = input.line_items;
	const currency =
		input.currency ??
		(first && prices.get(publicPriceId(first.price_id))?.currency);
	const lineItems: CheckoutSessionLineItem[] = [];
	let amount = 0;
	for (const line of input.line_items) {
		const priceId = publicPriceId(line.price_id);
		const price = prices.get(priceId);
		if (price === undefined || currency === undefined) continue;
		const metered = source === "session" && price.type === "METERED";
		const unitAmount =
			metered && price.meteredTierCurrencies?.has(currency)
				? null
				: price.currency === currency
					? price.unitAmount
					: price.currencyOptions?.get(currency);
		if (unitAmount === undefined) continue;
		const lineAmount =
			startsTrial || metered || unitAmount === null
				? 0
				: unitAmount * billedQuantity(line.quantity, price.transform);
		lineItems.push({
			priceId,
			productId: price.productId,
			productName: price.productName,
			unitAmount,
			currency,
			quantity: line.quantity,
			amount: lineAmount,
		});
		amount += lineAmount;
	}
	if (lineItems.length !== input.line_items.length || lineItems.length === 0) {
		return { lineItems, amount: 0, currency: null, startsTrial };
	}
	return { lineItems, amount, currency: currency ?? null, startsTrial };
};

export const toCheckoutSessionSummary = (
	session: SdkCheckoutSession,
	customerName: string | null,
	prices: ReadonlyMap<string, CheckoutPrice>,
	now: Date,
): CheckoutSessionSummary => {
	const lines = linesInOrder(session);
	const { amount, currency } = pricedCheckout(
		{ ...session, line_items: lines },
		prices,
		"session",
	);
	// SAFETY: checkout_sessions.mode and status are constrained by the database schema to CheckoutSessionMode and CheckoutSessionStatus.
	return {
		id: session.id,
		customerId: session.customer_id,
		customerName,
		customerEmail: session.customer_email,
		mode: session.mode as CheckoutSessionMode,
		status: session.status as CheckoutSessionStatus,
		pastExpiry:
			session.status === "OPEN" && session.expires_at * 1000 < now.getTime(),
		amount,
		currency,
		itemCount: lines.length,
		linkUrl: session.url,
		paymentIntentId: session.payment_intent_id,
		subscriptionId: session.subscription_id,
		expiresAt: isoFromUnix(session.expires_at),
		completedAt: isoOrNull(session.completed_at),
		createdAt: isoFromUnix(session.created_at),
		paymentLinkId:
			session.payment_link_id === undefined || session.payment_link_id === null
				? null
				: session.payment_link_id.startsWith(PAYMENT_LINK_ID_PREFIX)
					? session.payment_link_id
					: `${PAYMENT_LINK_ID_PREFIX}${session.payment_link_id}`,
		metadata: session.metadata ?? null,
		items: lines.flatMap((line) => {
			const price = prices.get(line.price_id);
			return price === undefined
				? []
				: [{ productName: price.productName, quantity: line.quantity }];
		}),
	};
};

const readMeteredTierCurrencies = async (
	ctx: DomainContext,
	prices: ReadonlyMap<string, CheckoutPrice>,
	priceIds: string[],
) => {
	if (priceIds.length === 0) return;
	const tiers = await ctx.adapter.findMany({
		model: "price_tiers",
		where: [{ field: "price_id", value: priceIds, operator: "in" }],
		limit: UNCAPPED,
	});
	if (tiers.length === 0) return;
	const options = await ctx.adapter.findMany({
		model: "price_tier_currency_options",
		where: [
			{
				field: "price_tier_id",
				value: tiers.map((tier) => tier.id),
				operator: "in",
			},
		],
		limit: UNCAPPED,
	});
	const byPrice = Map.groupBy(tiers, (tier) => tier.price_id);
	for (const [currency, rows] of Map.groupBy(
		options,
		(option) => option.currency,
	)) {
		const covered = new Set(rows.map((row) => row.price_tier_id));
		for (const [id, priceTiers] of byPrice) {
			if (priceTiers.every((tier) => covered.has(tier.id)))
				prices.get(publicPriceId(id))?.meteredTierCurrencies?.add(currency);
		}
	}
};

const readLinePrices = async (
	ctx: DomainContext,
	groups: ReadonlyArray<CheckoutLines>,
	source: "session" | "link" = "session",
): Promise<Map<string, CheckoutPrice>> => {
	const prices = await readPricesById(
		ctx,
		groups.flatMap((group) =>
			group.line_items.map((line) => publicPriceId(line.price_id)),
		),
	);
	const alternates = new Set<string>();
	const tieredMeters = new Set<string>();
	for (const { currency, line_items } of groups) {
		if (!currency) continue;
		for (const line of line_items) {
			const id = publicPriceId(line.price_id);
			const price = prices.get(id);
			if (!price || price.currency === currency) continue;
			const ids =
				source === "session" && price.meteredTierCurrencies
					? tieredMeters
					: alternates;
			ids.add(id.slice(PRICE_ID_PREFIX.length));
		}
	}
	const [options] = await Promise.all([
		alternates.size === 0
			? []
			: ctx.adapter.findMany({
					model: "price_currency_options",
					where: [
						{ field: "price_id", value: [...alternates], operator: "in" },
					],
					limit: UNCAPPED,
				}),
		readMeteredTierCurrencies(ctx, prices, [...tieredMeters]),
	]);
	for (const option of options) {
		const price = prices.get(publicPriceId(option.price_id));
		if (!price || option.unit_amount === null) continue;
		price.currencyOptions ??= new Map();
		price.currencyOptions.set(option.currency, Number(option.unit_amount));
	}
	return prices;
};

const readPricesById = async (
	ctx: DomainContext,
	priceIds: string[],
): Promise<Map<string, CheckoutPrice>> => {
	const unique = [...new Set(priceIds)];
	if (unique.length === 0) return new Map();
	const found = await ctx.adapter.findMany({
		model: "prices",
		where: [
			{
				field: "id",
				value: unique.map((id) => id.slice(PRICE_ID_PREFIX.length)),
				operator: "in",
			},
		],
		limit: unique.length,
	});
	// SAFETY: adapter.findMany without select returns complete prices rows.
	const rows = found as PriceRow[];
	const productNames = await readProductNames(
		ctx,
		rows.map((row) => `${PRODUCT_ID_PREFIX}${row.product_id}`),
	);
	return new Map(
		rows.map((row) => {
			const productId = `${PRODUCT_ID_PREFIX}${row.product_id}`;
			return [
				`${PRICE_ID_PREFIX}${row.id}`,
				{
					productId,
					productName: productNameOf({ product_id: productId }, productNames),
					type: row.type,
					trialPeriodDays: row.trial_period_days,
					meteredTierCurrencies:
						row.type === "METERED" &&
						(row.model === "TIERED" || row.model === "VOLUME")
							? new Set([row.currency])
							: undefined,
					transform: {
						divide_by: row.transform_quantity_divide_by,
						round: row.transform_quantity_round,
					},
					unitAmount: row.unit_amount,
					currency: row.currency,
				},
			] as const;
		}),
	);
};

export const toCheckoutSessionRows = async (
	ctx: DomainContext,
	sessions: SdkCheckoutSession[],
	now: Date,
): Promise<CheckoutSessionList["data"]> => {
	const [names, prices] = await Promise.all([
		readCustomerNames(
			ctx,
			sessions.map((session) => session.customer_id),
		),
		readLinePrices(ctx, sessions),
	]);
	return sessions.map((session) =>
		toCheckoutSessionSummary(
			session,
			names.get(session.customer_id) ?? null,
			prices,
			now,
		),
	);
};

export const readCheckoutSessions = async (
	ctx: DomainContext,
	query: CheckoutSessionListQuery,
	now: Date,
): Promise<CheckoutSessionList> => {
	const where: CustomerStatusFilter = {};
	if (query.status !== undefined) where.status = oneOrMany(query.status);
	if (query.customer !== undefined) where.customer_id = query.customer;

	const page = await ctx.internalAdapter.listCheckoutSessions(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
		query.order,
	);

	return {
		data: await toCheckoutSessionRows(ctx, page.data, now),
		hasMore: page.has_more,
	};
};

const findCheckoutSession = async (
	ctx: DomainContext,
	sessionId: string,
): Promise<SdkCheckoutSession> => {
	if (!checkoutSessionIdSchema.safeParse(sessionId).success) {
		throw new StudioDomainError(
			"unknown_checkout_session",
			`"${sessionId}" is not a checkout session id.`,
		);
	}
	const physicalId = sessionId.slice(CHECKOUT_SESSION_ID_PREFIX.length);
	const session = await ctx.internalAdapter.findCheckoutSessionById(physicalId);
	if (session === null) {
		throw new StudioDomainError(
			"unknown_checkout_session",
			`no checkout session "${sessionId}" on this instance.`,
		);
	}
	const lines: SdkCheckoutSessionLineItem[] = [];
	let cursor: number | undefined;
	for (;;) {
		const page =
			await ctx.internalAdapter.findCheckoutSessionLineItemsBySession(
				physicalId,
				DOMAIN_LIST_LIMIT_MAX,
				cursor,
			);
		lines.push(...page.data);
		const last = page.data.at(-1);
		if (!page.has_more || last === undefined) break;
		cursor = last.id;
	}
	return { ...session, line_items: linesInOrder({ line_items: lines }) };
};

export const readCheckoutSessionSummary = async (
	ctx: DomainContext,
	sessionId: string,
	now: Date,
): Promise<CheckoutSessionSummary> => {
	const session = await findCheckoutSession(ctx, sessionId);
	const [customerName, prices] = await Promise.all([
		readCustomerName(ctx, session.customer_id),
		readLinePrices(ctx, [session]),
	]);
	return toCheckoutSessionSummary(session, customerName, prices, now);
};

const resolveRedirect = (
	path: string | null,
	linkUrl: string | null,
): string | null => {
	if (path === null || linkUrl === null) return null;
	try {
		return new URL(path, new URL(linkUrl).origin).toString();
	} catch {
		return null;
	}
};

const readSessionInvoice = async (
	ctx: DomainContext,
	session: SdkCheckoutSession,
	intent: { invoice_id: string | null } | null,
): Promise<SdkInvoice | null> => {
	const fromIntent = intent?.invoice_id ?? null;
	let physical =
		fromIntent === null
			? null
			: fromIntent.startsWith(INVOICE_ID_PREFIX)
				? fromIntent.slice(INVOICE_ID_PREFIX.length)
				: fromIntent;
	if (physical === null && session.subscription_id !== null) {
		const [first] = await ctx.adapter.findMany({
			model: "invoices",
			where: [
				{
					field: "subscription_id",
					value: session.subscription_id.startsWith(SUBSCRIPTION_ID_PREFIX)
						? session.subscription_id.slice(SUBSCRIPTION_ID_PREFIX.length)
						: session.subscription_id,
				},
			],
			limit: 1,
			sortBy: { field: "created_at", direction: "asc" },
		});
		physical = first?.id ?? null;
	}
	return physical === null
		? null
		: ctx.internalAdapter.findInvoiceById(physical);
};

export const readCheckoutSessionDetail = async (
	ctx: DomainContext,
	sessionId: string,
	now: Date,
): Promise<CheckoutSessionDetail> => {
	const session = await findCheckoutSession(ctx, sessionId);
	const physicalId = sessionId.slice(CHECKOUT_SESSION_ID_PREFIX.length);
	const intentId = session.payment_intent_id;

	const discountId = session.discount_id ?? null;
	const paymentLinkId = session.payment_link_id ?? null;

	const [customerName, prices, intent, events, discount, [rawRow]] =
		await Promise.all([
			readCustomerName(ctx, session.customer_id),
			readLinePrices(ctx, [session]),
			intentId === null
				? null
				: ctx.internalAdapter.findPaymentIntentById(
						intentId.slice(INTENT_ID_PREFIX.length),
					),
			ctx.internalAdapter.listEvents(
				DETAIL_RELATED_LIMIT,
				undefined,
				undefined,
				{ object_type: "checkout_session", object_id: physicalId },
			),
			discountId === null
				? null
				: ctx.internalAdapter.findDiscountById(
						discountId.startsWith(DISCOUNT_ID_PREFIX)
							? discountId.slice(DISCOUNT_ID_PREFIX.length)
							: discountId,
					),
			ctx.adapter.findMany({
				model: "checkout_sessions",
				where: [{ field: "id", value: physicalId }],
				limit: 1,
			}),
		]);
	const {
		lineItems,
		currency,
		amount: subtotal,
		startsTrial,
	} = pricedCheckout(session, prices, "session");
	const invoice = startsTrial
		? null
		: await readSessionInvoice(ctx, session, intent);
	const testClockId = rawRow?.test_clock_id ?? null;
	const testClock =
		testClockId === null
			? null
			: ((await readClockRefs(ctx, [testClockId])).get(testClockId) ?? null);

	return {
		session: toCheckoutSessionSummary(session, customerName, prices, now),
		successPath: session.success_url,
		cancelPath: session.cancel_url,
		successUrl: resolveRedirect(session.success_url, session.url),
		cancelUrl: resolveRedirect(session.cancel_url, session.url),
		metadata: session.metadata ?? null,
		lineItems,
		paymentIntent:
			intent === null
				? null
				: ((await toPaymentIntentSummaries(ctx, [intent]))[0] ?? null),
		discount:
			discountId === null
				? null
				: {
						id: discountId.startsWith(DISCOUNT_ID_PREFIX)
							? discountId
							: `${DISCOUNT_ID_PREFIX}${discountId}`,
						code: discount?.code ?? null,
					},
		paymentLinkId:
			paymentLinkId === null || paymentLinkId.startsWith(PAYMENT_LINK_ID_PREFIX)
				? paymentLinkId
				: `${PAYMENT_LINK_ID_PREFIX}${paymentLinkId}`,
		timeline: events.data.map(toEventSummary),
		totals:
			currency === null
				? null
				: invoice === null
					? {
							subtotal,
							discount: null,
							tax: null,
							total: subtotal === 0 || discountId === null ? subtotal : null,
							currency,
							fromInvoice: false,
						}
					: {
							subtotal: invoice.subtotal,
							discount: invoice.discount,
							tax: invoice.tax,
							total: invoice.total,
							currency: invoice.currency,
							fromInvoice: true,
						},
		invoice:
			invoice === null
				? null
				: {
						id: invoice.id.startsWith(INVOICE_ID_PREFIX)
							? invoice.id
							: `${INVOICE_ID_PREFIX}${invoice.id}`,
						number: invoice.number ?? null,
						status: invoice.status,
					},
		testClock,
		raw: rawRow ?? null,
	};
};

const toPaymentLinkSummary = (
	row: PaymentLinkRow,
	prices: ReadonlyMap<string, CheckoutPrice>,
): PaymentLinkSummary => {
	const { lineItems, currency, amount } = pricedCheckout(row, prices, "link");
	return {
		id: `${PAYMENT_LINK_ID_PREFIX}${row.id}`,
		url: row.url,
		mode: row.mode,
		active: row.active,
		allowPromotionCodes: row.allow_promotion_codes,
		lineItems: lineItems.flatMap(
			({ priceId, productName, unitAmount, currency, quantity }) =>
				unitAmount === null
					? []
					: [
							{
								priceId,
								productName,
								unitAmount,
								currency,
								quantity,
							},
						],
		),
		amount,
		currency,
		createdAt: row.created_at.toISOString(),
	};
};

export const readPaymentLinks = async (
	ctx: DomainContext,
	query: PaymentLinkListQuery,
): Promise<PaymentLinkList> => {
	const where: DomainWhere[] = [];
	if (query.active !== undefined) {
		where.push({ field: "active", value: query.active });
	}
	const { direction, backward, bound } = cursorWindow(
		query,
		PAYMENT_LINK_ID_PREFIX,
	);
	if (bound !== null) where.push(pastBound(direction, bound));

	const found = await ctx.adapter.findMany({
		model: "payment_links",
		where,
		limit: query.limit + 1,
		sortBy: { field: "id", direction },
	});
	const page = cursorPage(found, query.limit, backward);
	const prices = await readLinePrices(ctx, page.rows, "link");
	const physicalIds = page.rows.map((row) => row.id);
	const sessions =
		physicalIds.length === 0
			? []
			: await ctx.adapter.findMany({
					model: "checkout_sessions",
					where: [
						{ field: "payment_link_id", value: physicalIds, operator: "in" },
					],
					limit: UNCAPPED,
				});
	const sessionCounts = new Map<string, { total: number; completed: number }>();
	for (const session of sessions) {
		if (session.payment_link_id === undefined) continue;
		const current = sessionCounts.get(session.payment_link_id) ?? {
			total: 0,
			completed: 0,
		};
		current.total += 1;
		if (session.status === "COMPLETE") current.completed += 1;
		sessionCounts.set(session.payment_link_id, current);
	}
	return {
		data: page.rows.map((row): PaymentLinkListRow => ({
			...toPaymentLinkSummary(row, prices),
			sessionCount: sessionCounts.get(row.id)?.total ?? 0,
			completedSessionCount: sessionCounts.get(row.id)?.completed ?? 0,
		})),
		hasMore: page.hasMore,
	};
};

const propertyValueSchema = z.union([z.string(), z.number()]);

const propertyValue = (value: unknown): string | number => {
	const parsed = propertyValueSchema.safeParse(value);
	return parsed.success ? parsed.data : JSON.stringify(value);
};

// STRUCTURAL: converts arbitrary JSON usage event property bags into display key/value entries.
const eventPropertyEntries = (
	properties: unknown,
): Array<[string, string | number]> => {
	if (!(properties instanceof Object) || Array.isArray(properties)) return [];
	return Object.entries(properties).map(([key, value]) => [
		key,
		propertyValue(value),
	]);
};

export const toUsageEventSummary = (
	event: SdkUsageEvent,
	customerName: string | null,
): UsageEventSummary => ({
	id: event.id,
	customerId: event.customer_id,
	customerName,
	externalCustomerId: event.external_customer_id,
	eventName: event.event_name,
	properties: Object.fromEntries(eventPropertyEntries(event.properties)),
	timestamp: isoFromUnix(event.timestamp),
	createdAt: isoFromUnix(event.created_at),
});

const toUsageEventSummaries = async (
	ctx: DomainContext,
	events: SdkUsageEvent[],
): Promise<UsageEventSummary[]> => {
	const names = await readCustomerNames(
		ctx,
		events.flatMap((event) =>
			event.customer_id === null ? [] : [event.customer_id],
		),
	);
	return events.map((event) =>
		toUsageEventSummary(
			event,
			event.customer_id === null
				? null
				: (names.get(event.customer_id) ?? null),
		),
	);
};

// STRUCTURAL: recursively tests JSON containment between arbitrary meter filter and event property trees.
const jsonContains = (expected: unknown, actual: unknown): boolean => {
	if (!(expected instanceof Object) || Array.isArray(expected)) {
		return Object.is(expected, actual);
	}
	if (!(actual instanceof Object) || Array.isArray(actual)) {
		return false;
	}
	const actualEntries = new Map(Object.entries(actual));
	return Object.entries(expected).every(([key, value]) =>
		jsonContains(value, actualEntries.get(key)),
	);
};

// STRUCTURAL: passes an unparsed usage event property bag into JSON containment matching against meter.filter.
const meterAccepts = (meter: SdkMeter, properties: unknown): boolean =>
	meter.filter === null ||
	meter.filter === undefined ||
	jsonContains(meter.filter, properties);

const usageEventStatus = (
	event: SdkUsageEvent,
	meters: readonly unknown[],
): UsageEventStatus => {
	if (event.canceled_at !== null && event.canceled_at !== undefined) {
		return "canceled";
	}
	if (event.customer_id === null) return "unknown_customer";
	return meters.length === 0 ? "no_meter" : "accepted";
};

export const toUsageEventRows = async (
	ctx: DomainContext,
	events: SdkUsageEvent[],
): Promise<UsageEventRow[]> => {
	const summaries = await toUsageEventSummaries(ctx, events);
	const eventNames = [...new Set(events.map((event) => event.event_name))];
	const listed = await Promise.all(
		eventNames.map((eventName) =>
			ctx.internalAdapter.listMeters(
				DOMAIN_LIST_LIMIT_MAX,
				undefined,
				undefined,
				{ event_name: eventName },
			),
		),
	);
	const metersByName = new Map(
		eventNames.map((eventName, index) => [
			eventName,
			listed[index]?.data ?? [],
		]),
	);
	return summaries.map((summary, index): UsageEventRow => {
		const event = events[index];
		if (event === undefined) throw new Error("usage event row lost its event");
		const meters = (metersByName.get(event.event_name) ?? [])
			.filter((meter) => meterAccepts(meter, event.properties))
			.map((meter) => ({
				id: meter.id,
				name: meter.name,
				active: meter.active,
			}));
		return {
			...summary,
			idempotencyKey: event.idempotency_key,
			status: usageEventStatus(event, meters),
			meters,
		};
	});
};

export const readUsageEvents = async (
	ctx: DomainContext,
	query: UsageEventListQuery,
): Promise<UsageEventList> => {
	const where: UsageEventFilter = {};
	if (query.customer !== undefined) where.customer_id = query.customer;
	if (query.eventName !== undefined) where.event_name = query.eventName;
	if (query.from !== undefined) where.timestamp_gte = new Date(query.from);
	if (query.to !== undefined) where.timestamp_lte = new Date(query.to);

	const page = await ctx.internalAdapter.listUsageEvents(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
		query.order,
	);
	return {
		data: await toUsageEventRows(ctx, page.data),
		hasMore: page.has_more,
	};
};

const findMeter = async (
	ctx: DomainContext,
	meterId: string,
): Promise<SdkMeter> => {
	if (!meterIdSchema.safeParse(meterId).success) {
		throw new StudioDomainError(
			"unknown_meter",
			`"${meterId}" is not a meter id.`,
		);
	}
	const meter = await ctx.internalAdapter.findMeterById(
		meterId.slice(METER_ID_PREFIX.length),
	);
	if (meter === null) {
		throw new StudioDomainError(
			"unknown_meter",
			`no meter "${meterId}" on this instance.`,
		);
	}
	return meter;
};

const meterEventStatus = (
	meter: SdkMeter,
	event: SdkUsageEvent,
): MeterEventStatus => {
	if (event.canceled_at !== null && event.canceled_at !== undefined) {
		return "canceled";
	}
	if (event.customer_id === null) return "unknown_customer";
	return meterAccepts(meter, event.properties) ? "counted" : "filtered_out";
};

const scanMeterEvents = async (
	ctx: DomainContext,
	meter: SdkMeter,
): Promise<SdkUsageEvent[]> => {
	const scanned: SdkUsageEvent[] = [];
	let cursor: string | undefined;
	while (scanned.length < METER_EVENT_SCAN) {
		const page = await ctx.internalAdapter.listUsageEvents(
			DOMAIN_LIST_LIMIT_MAX,
			cursor,
			undefined,
			{ event_name: meter.event_name },
		);
		scanned.push(...page.data);
		const last = page.data.at(-1);
		if (!page.has_more || last === undefined) break;
		cursor = last.id;
	}
	return scanned;
};

export const readMeterDetail = async (
	ctx: DomainContext,
	meterId: string,
): Promise<MeterDetail> => {
	const meter = await findMeter(ctx, meterId);
	const [priceRows, scanned] = await Promise.all([
		ctx.adapter.findMany({
			model: "prices",
			where: [
				{ field: "meter_id", value: meterId.slice(METER_ID_PREFIX.length) },
			],
			limit: DOMAIN_LIST_LIMIT_MAX,
			sortBy: { field: "id", direction: "desc" },
		}),
		scanMeterEvents(ctx, meter),
	]);
	// SAFETY: adapter.findMany without select returns complete prices rows.
	const prices = (priceRows as PriceRow[]).map(priceFromRow);
	const classified = scanned.map((event) => ({
		event,
		status: meterEventStatus(meter, event),
	}));
	const recent = classified.slice(0, DETAIL_RELATED_LIMIT);
	const rejected = classified.filter(({ status }) => status !== "counted");
	const shown = [
		...recent,
		...rejected
			.slice(0, DETAIL_RELATED_LIMIT)
			.filter(({ event }) => !recent.some((one) => one.event.id === event.id)),
	];
	const [priceList, summaries] = await Promise.all([
		toPriceListRows(ctx, prices),
		toUsageEventSummaries(
			ctx,
			shown.map(({ event }) => event),
		),
	]);
	const withStatus = new Map(
		shown.map(({ status }, index): [string, MeterEvent] => {
			const summary = summaries[index];
			if (summary === undefined) throw new Error("meter event lost its row");
			return [summary.id, { ...summary, status }];
		}),
	);
	const events = (rows: typeof classified): MeterEvent[] =>
		rows.flatMap(({ event }) => {
			const found = withStatus.get(event.id);
			return found === undefined ? [] : [found];
		});
	return {
		meter: toMeterSummary(meter),
		filter: meter.filter ?? null,
		updatedAt: isoOrNull(meter.updated_at),
		prices: priceList,
		recentEvents: events(recent),
		rejectedEvents: events(rejected.slice(0, DETAIL_RELATED_LIMIT)),
		rejectedCount: rejected.length,
		scannedCount: scanned.length,
	};
};

export const readUsageCustomer = async (
	ctx: DomainContext,
	customerId: string,
): Promise<UsageCustomer | null> => {
	if (!customerIdSchema.safeParse(customerId).success) return null;
	const customer = await ctx.internalAdapter.findCustomerById(
		customerId.slice(CUSTOMER_ID_PREFIX.length),
	);
	return customer === null
		? null
		: { name: customerDisplayName(customer), externalId: customer.external_id };
};

const TEST_CLOCK_ID_PREFIX = "clock_";

const TEST_CLOCK_CUSTOMER_LIMIT = 100;

const onClock = (testClockId: string): DomainWhere => ({
	field: "test_clock_id",
	value: testClockId.startsWith(TEST_CLOCK_ID_PREFIX)
		? testClockId.slice(TEST_CLOCK_ID_PREFIX.length)
		: testClockId,
});

type EventRow = {
	id: string;
	type: string;
	object_type: string | null;
	object_id: string | null;
	delivery_count: number;
	last_delivery_status: string | null;
	successful_deliveries: number;
	failed_deliveries: number;
	created_at: Date;
	data?: unknown;
};

export const readTestClockCustomerCounts = (
	ctx: DomainContext,
	testClockIds: ReadonlyArray<string>,
): Promise<number[]> =>
	Promise.all(
		testClockIds.map((id) =>
			ctx.adapter.count({
				model: "customers",
				where: [onClock(id), { field: "deleted", value: false }],
			}),
		),
	);

export const readTestClockRecords = async (
	ctx: DomainContext,
	testClockId: string,
): Promise<
	Pick<TestClockDetail, "customers" | "timeline" | "subscriptions" | "advances">
> => {
	const clock = onClock(testClockId);
	const [customers, subscriptions, invoices, intents, sessions, refunds] =
		await Promise.all([
			ctx.adapter.findMany({
				model: "customers",
				where: [clock, { field: "deleted", value: false }],
				limit: TEST_CLOCK_CUSTOMER_LIMIT,
				sortBy: { field: "created_at", direction: "desc" },
			}),
			ctx.adapter.findMany({
				model: "subscriptions",
				where: [clock],
				limit: UNCAPPED,
			}),
			ctx.adapter.findMany({
				model: "invoices",
				where: [clock],
				limit: UNCAPPED,
			}),
			ctx.adapter.findMany({
				model: "payment_intents",
				where: [clock],
				limit: UNCAPPED,
			}),
			ctx.adapter.findMany({
				model: "checkout_sessions",
				where: [clock],
				limit: UNCAPPED,
			}),
			ctx.adapter.findMany({
				model: "refunds",
				where: [clock],
				limit: UNCAPPED,
			}),
		]);

	const owned: Array<[string, ReadonlyArray<Partial<{ id: string }>>]> = [
		[TEST_CLOCK_ID_PREFIX, [{ id: String(clock.value) }]],
		[CUSTOMER_ID_PREFIX, customers],
		["sub_", subscriptions],
		["in_", invoices],
		[INTENT_ID_PREFIX, intents],
		["cs_", sessions],
		["ref_", refunds],
	];
	const objectIds = owned.flatMap(([prefix, rows]) =>
		rows.flatMap((row) =>
			row.id === undefined ? [] : [row.id, `${prefix}${row.id}`],
		),
	);

	const events = await ctx.adapter.findMany({
		model: "events",
		where: [{ field: "object_id", value: objectIds, operator: "in" }],
		limit: TEST_CLOCK_TIMELINE_LIMIT,
		sortBy: { field: "created_at", direction: "desc" },
	});

	const advances = await readTestClockAdvances(ctx, testClockId, objectIds);
	// SAFETY: adapter.findMany without select returns complete customers rows.
	const customerRows = customers as CustomerRow[];
	// SAFETY: adapter.findMany without select returns complete events rows.
	const eventRows = events as EventRow[];

	return {
		subscriptions: clockSubscriptions(subscriptions),
		advances,
		customers: customerRows.map(rowToCustomerSummary),
		timeline: eventRows.map((row) => ({
			id: `${EVENT_ID_PREFIX}${row.id}`,
			type: row.type,
			objectType: row.object_type,
			objectId: row.object_id,
			deliveryCount: row.delivery_count,
			lastDeliveryStatus: row.last_delivery_status,
			successfulDeliveries: row.successful_deliveries,
			failedDeliveries: row.failed_deliveries,
			createdAt: row.created_at.toISOString(),
		})),
	};
};

const GITHUB_NOT_CONFIGURED =
	"Add the github plugin to createSenly to pick a repository.";

const githubRepositoriesAnswerSchema = z.object({
	data: z.array(
		z.object({
			owner: z.string(),
			name: z.string(),
			private: z.boolean(),
			owner_type: z.enum(["Organization", "User"]),
			paid_plan: z.boolean().nullable(),
		}),
	),
});

type GithubRepositoriesRawAnswer = z.input<
	typeof githubRepositoriesAnswerSchema
>;

const githubPluginEndpointsSchema = z.object({
	listRepositories: z.custom<() => Promise<GithubRepositoriesRawAnswer>>(
		(value) => value instanceof Function,
	),
});

export const readGithubRepositories = async (
	ctx: DomainContext,
): Promise<GithubRepositoryList> => {
	const parsedEndpoints = githubPluginEndpointsSchema.safeParse(
		ctx.pluginEndpoints?.get("github"),
	);
	if (!parsedEndpoints.success) {
		throw new StudioDomainError("github_not_configured", GITHUB_NOT_CONFIGURED);
	}
	let answer: GithubRepositoriesRawAnswer;
	try {
		answer = await parsedEndpoints.data.listRepositories();
	} catch (error) {
		throw toGithubRepositoriesDomainError(error);
	}
	const parsed = githubRepositoriesAnswerSchema.safeParse(answer);
	if (!parsed.success) {
		throw new StudioDomainError(
			"domain_unavailable",
			"the github plugin listed repositories in a shape this studio does not read; update @senly/core and @senly/studio to the same release.",
		);
	}
	return {
		data: parsed.data.data.map((repository) => ({
			owner: repository.owner,
			name: repository.name,
			private: repository.private,
			ownerType: repository.owner_type,
			paidPlan: repository.paid_plan,
		})),
	};
};
