import type { ErrorContext, PaymentError } from "@senly/errors/types";
import type { PublicLogger } from "@senly/logger";
import type {
	PaymentAttemptStatus,
	PaymentReceiptStatus,
	ProviderRequestStatus,
	RefundTransferState,
	X402PaymentEvent,
	X402PaymentState,
	IdempotencyRecordStatus as WrittenIdempotencyRecordStatus,
	ProviderEventRecordStatus as WrittenProviderEventRecordStatus,
} from "@senly/machines";
import type {
	AgentIdentityStatus,
	AgentOrderStatus,
	AgentQuoteStatus,
	AuditAction,
	AuditActor,
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	CheckoutSessionMode,
	CheckoutSessionStatus,
	Currency,
	InvoiceStatus,
	LicenseKeyStatus,
	Model,
	PaymentIntentStatus,
	PayoutStatus,
	Price as PriceType,
	ProviderCallbackOutcome,
	RefundReason,
	RefundStatus,
	SubscriptionScheduleStatus,
	SubscriptionStatus,
	TaxBehavior,
	TestClockStatus,
	Transaction,
	CustomerStateUsageLimit,
	TransactionStatus,
	WebHookStatus,
	WebHookTrigger,
	WebhookEndpointDisabledReason,
} from "@senly/shared";
import type {
	EndpointContext,
	EndpointOptions,
	InputContext,
} from "better-call";
import type { ConnectionOptions } from "bullmq";

import type { CheckoutChargeSnapshot } from "@/core/checkout/charge-snapshot";
import type { Clock } from "@/core/context/clock";
import type { ServingState } from "@/core/context/serving-gate";
import type {
	CustomerBalanceEffectsInput,
	CustomerBalanceWriter,
	InvoiceFinalizationBalance,
} from "@/core/customer-balance";
import type {
	EventDataFor,
	EventType as CoreEventTypeArg,
} from "@/core/db/adapters/internal/adapter-event-types";
import type { UnknownRecord } from "@/core/db/adapters/internal/adapter-types";
import type { DiscountCodeMethods } from "@/core/db/adapters/internal/discount-codes";
import type { GuestCustomerMethods } from "@/core/db/adapters/internal/guest-customers";
import type { LimitUsageMethods } from "@/core/db/adapters/internal/limit-usage";
import type { ListOrder } from "@/core/db/adapters/internal/pagination";
import type { PortalSessionMethods } from "@/core/db/adapters/internal/portal-sessions";
import type { ProviderNetworkHealthMethods } from "@/core/db/adapters/internal/provider-network-health";
import type { ProviderWatchCursorMethods } from "@/core/db/adapters/internal/provider-watch-cursors";
import type { InvoiceEmailDelivery } from "@/core/emails/delivery";
import type { AsyncLocalStorage } from "@/core/hooks";
import type { Violation } from "@/core/invariants";
import type { PartialPaymentsSetting } from "@/core/invoices/partial-payments";
import type { VatBasis } from "@/core/ledger/tax-allocation";
import type { MeterRollupRebuild } from "@/core/metering/rollups";
import type { PromptSendPhase } from "@/core/payments/attempts/attempt-rounds";
import type { AttemptWindowMs } from "@/core/payments/attempts/windows";
import type { NextActionBody } from "@/core/payments/contract";
import type { PayerIdentifier } from "@/core/payments/payer-identifier";
import type { ResolvedSenlyPlugin } from "@/core/plugins/runtime";
import type {
	SenlyEndpointRegistry,
	SenlyPluginEndpointTree,
	SenlyPluginEvents,
	SenlyPluginSchema,
	SenlyWrappedEndpointTree,
} from "@/core/plugins/types";
import type { SenlyRuntimeEvents } from "@/core/runtime/events";
import type {
	AgentAuthorizationPolicyCreateRequest,
	AgentAuthorizationPolicyListResponse,
	AgentAuthorizationPolicyResponse,
	AgentAuthorizationPolicyUpdateRequest,
	AgentIdentityCreateRequest,
	AgentIdentityListResponse,
	AgentIdentityResponse,
	AgentIdentityUpdateRequest,
	AgentLineItemSnapshot,
	AgentOrderApprovalListResponse,
	AgentOrderApprovalResponse,
	AgentOrderListResponse,
	AgentOrderResponse,
	AgentQuoteListResponse,
	AgentQuoteResponse,
	AuditLogListResponse,
	AuditLogResponse,
	BenefitFileResponse,
	BenefitFileListResponse,
	BenefitFulfillmentProvider,
	BenefitFulfillmentResponse,
	BenefitGrantResponse,
	BenefitGrantListResponse,
	BenefitListResponse,
	BenefitOauthLinkResponse,
	BenefitOauthProvider,
	BenefitResponse,
	CheckoutSessionCreateRequest,
	CheckoutSessionLineItemCreateRequest,
	CheckoutSessionLineItemListResponse,
	CheckoutSessionLineItemResponse,
	CheckoutSessionListResponse,
	CheckoutSessionResponse as PublicCheckoutSessionResponse,
	CustomerCreate as PublicCustomerCreate,
	CustomerDeleteResponse,
	CustomerListResponse,
	CustomerResponse as PublicCustomerResponse,
	CustomerUpdate,
	DiscountCreateRequest,
	DiscountDeleteResponse,
	DiscountListResponse,
	DiscountRedemptionListResponse,
	DiscountRedemptionResponse,
	DiscountResponse,
	DiscountUpdateRequest,
	EntitlementOverrideResponse,
	EventListResponse,
	EventResponse,
	EventType,
	InvoiceDraftCreateRequest,
	InvoiceExternalReference,
	InvoiceExternalReferenceInput,
	InvoiceFinalizeRequest,
	InvoiceItemCreateRequest,
	InvoiceItemDeleteResponse,
	InvoiceItemListResponse,
	InvoiceItemsResponse,
	InvoiceItemUpdateRequest,
	InvoiceListResponse,
	InvoicePayRequest,
	InvoiceResponse as PublicInvoiceResponse,
	LedgerFindingListResponse,
	LedgerFindingResponse,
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
	PaymentIntentCreateRequest,
	PaymentIntentListResponse,
	PaymentIntentResponse as PublicPaymentIntentResponse,
	PaymentMethodAttachRequest,
	PaymentMethodListResponse,
	PaymentMethodResponse,
	PaymentMethodUpdateRequest,
	PriceCreateRequest,
	PriceDeleteResponse,
	PriceListResponse,
	PriceResponse,
	PriceTierCreateRequest,
	PriceTierListResponse,
	PriceTierResponse,
	PriceUpdateRequest,
	ProductBenefitListResponse,
	ProductBenefitResponse,
	ProductCreateRequest,
	OperatorApprovalReason,
	OperatorApprovalRequest,
	OperatorApprovalResult,
	PayoutListResponse,
	PayoutResponse as PublicPayoutResponse,
	ProductDeleteResponse,
	ProductListResponse,
	ProductResponse,
	ProductUpdateRequest,
	ProviderCallbackResponse,
	RefundListResponse,
	RefundResponse as PublicRefundResponse,
	RefundScreeningResult,
	SubscriptionCancelRequest,
	SubscriptionCancelResponse,
	SubscriptionCreateRequest,
	SubscriptionItemCreateRequest,
	SubscriptionItemDeleteResponse,
	SubscriptionItemListResponse,
	SubscriptionItemRequest,
	SubscriptionItemsResponse,
	SubscriptionItemUpdateRequest,
	SubscriptionListResponse,
	SubscriptionPauseRequest,
	SubscriptionResponse as PublicSubscriptionResponse,
	SubscriptionResumeRequest,
	SubscriptionScheduleListResponse,
	SubscriptionScheduleResponse,
	SubscriptionSeatListResponse,
	SubscriptionSeatResponse,
	SubscriptionUpdateRequest,
	TransactionListResponse,
	TransactionResponse,
	UsageAlertCreateRequest,
	UsageAlertDeletedResponse,
	UsageAlertListResponse,
	UsageAlertResponse,
	UsageAlertUpdateRequest,
	UsageAlertThreshold,
	UsageEventCreate,
	UsageEventListResponse,
	UsageEventResponse,
	UsageRecordCreateRequest,
	UsageRecordListResponse,
	UsageRecordResponse,
	WebhookDeliveryListResponse,
	WebhookDeliveryResponse,
	WebhookEndpointCreateRequest,
	WebhookEndpointDeleteResponse,
	WebhookEndpointListResponse,
	WebhookEndpointResponse,
	WebhookEndpointUpdateRequest,
	X402PaymentListResponse,
	X402PaymentResponse,
} from "@/core/schemas";
import type { ReminderLeadDays } from "@/core/subscriptions/reminders";
import type {
	DunningOverride,
	ResolvedDunningConfig,
} from "@/core/subscriptions/retry-policy";
import type { TestClockOutcomeName } from "@/core/test-clocks/outcomes";
import type { Tracing } from "@/core/tracing";
import type { Metadata } from "@/core/utils/metadata";

import type { ProviderRegistry } from "../../payments/provider-registry";
import type { X402Facilitator } from "../../payments/x402/facilitator";
import type { NetworkDirectory } from "../../providers/types";
import type { SmsSender } from "../../sms/sender";
import type { DBAdapter, DBTransactionAdapter } from "../db/adapter";
import type { SenlyDBSchema } from "../db/db.interface";
import type { DbCustomer, DbMeter, DbSubscriptionItem } from "../db/schema/db";
import type { SenlyOptions } from "../init";
import type { InternalQueues } from "../queues.interface";
import type { StorageAdapter } from "../storage";
export type RequestStateWeakMap = WeakMap<object, unknown>;

export type AdapterList<T> = Omit<T, "url">;

export type OneOrMany<T> = T | readonly T[];

export type PaymentMethodRecordInput = {
	customer_id: string;
	provider: string;
	payer: PayerIdentifier;
	metadata?: Metadata | undefined;
};

export type SweepPage = { limit: number; after?: string };

/** Prefixed `clock_…` test clock id copied from the customer at create. */
export type TestClockRef = { test_clock_id: string | null };

export type WebhookEndpointSigningState = {
	id: string;
	url: string;
	is_active: boolean;
	deleted: boolean;
	disabled_reason: WebhookEndpointDisabledReason | null;
	secret_sealed: string;
	previous_secret_sealed: string | null;
	previous_secret_expires_at: Date | null;
	failing_since: Date | null;
	consecutive_failures: number;
	throttled_until: Date | null;
};

type CustomerCreate = PublicCustomerCreate & {
	test_clock_id?: string;
	time_zone?: string | null;
};
type CustomerResponse = PublicCustomerResponse & TestClockRef;
type SubscriptionResponse = PublicSubscriptionResponse & TestClockRef;
type InvoiceResponse = PublicInvoiceResponse & TestClockRef;
type PaymentIntentResponse = PublicPaymentIntentResponse & TestClockRef;
type RefundResponse = PublicRefundResponse & TestClockRef;
export type PayoutRecord = PublicPayoutResponse & TestClockRef;
type CheckoutSessionResponse = PublicCheckoutSessionResponse & TestClockRef;

export type TestClockOutcomeKind = "payment" | "refund" | "payout";

export type TestClockOutcome = {
	kind: TestClockOutcomeKind;
	network: string;
	outcome: TestClockOutcomeName;
};
export type TestClockFailure = {
	code: string;
	message: string;
	context: ErrorContext;
};

/** One phase to store on a new schedule; it starts where the previous phase's iterations end. */
export type SubscriptionSchedulePhasePlan = {
	iterations: number | null;
	items: { price_id: string; quantity: number }[];
	discount_ids?: string[];
};

export type SubscriptionCreateInput = Omit<
	SubscriptionCreateRequest,
	"items" | "phases"
> & { items: SubscriptionItemRequest[] };

/** What applying a due schedule phase at a renewal boundary did. */
export type SubscriptionScheduleTransition = {
	outcome: "applied" | "completed" | "failed";
	schedule: SubscriptionScheduleResponse;
	previous: SubscriptionScheduleResponse;
	usageItems: DbSubscriptionItem[] | null;
};

export type TestClockResponse = {
	id: string;
	object: "test_clock";
	name: string;
	frozen_time: number;
	status: TestClockStatus;
	advance_target: number | null;
	failure: TestClockFailure | null;
	outcome_queue: TestClockOutcome[];
	created_at: number;
	updated_at: number;
};
/** Ties at the same `at` run in this union's order, then by id. */
export type TestClockDueEvent =
	| { type: "meter_credit_expiry"; at: Date; credit_id: string }
	| { type: "renewal"; at: Date; subscription_id: string; period_end: string }
	| {
			type: "reminder";
			at: Date;
			subscription_id: string;
			kind: "trial" | "renewal";
			period_end: string;
	  }
	| { type: "trial_end"; at: Date; subscription_id: string }
	| { type: "resume"; at: Date; subscription_id: string }
	| { type: "incomplete_expiry"; at: Date; subscription_id: string }
	| {
			type: "dunning";
			at: Date;
			subscription_id: string;
			invoice_id: string;
			attempt: number;
	  }
	| {
			type: "dunning_reminder";
			at: Date;
			subscription_id: string;
			invoice_id: string;
			attempt: number;
	  }
	| { type: "invoice_finalize"; at: Date; invoice_id: string }
	| { type: "invoice_reminder"; at: Date; invoice_id: string }
	| { type: "checkout_expiry"; at: Date; checkout_session_id: string }
	| { type: "refund_recheck"; at: Date; refund_id: string }
	| { type: "refund_transfer_check"; at: Date; refund_id: string }
	| { type: "payment_status_check"; at: Date; attempt_id: string }
	| { type: "payout_status_check"; at: Date; payout_id: string };

export interface PaymentReceiptRecord {
	id: string;
	provider: string;
	provider_transaction_id: string;
	payment_reference: string;
	currency: Currency;
	amount: number;
	provider_transaction_time: string;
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
	status: PaymentReceiptStatus;
	network: string;
	asset_id: string;
	asset_amount: string;
	account: string;
	payer_type: string | null;
	payer_identifier: string | null;
	payer_removed_at: number | null;
	occurred_at: number;
	settled_at: number | null;
	settled_amount: number | null;
	settled_currency: Currency | null;
	review_reason: string | null;
	raw: UnknownRecord;
	created_at: number;
	updated_at: number;
}

export type ProviderMetadata = PaymentAttemptRecord["raw"];

export type PaymentReceiptReviewReason =
	| "unverified"
	| "low_value"
	| "settled_transfer_missing"
	| "settlement_held"
	| "relocated_transfer";

export type PaymentAttemptFlow =
	| "HOSTED"
	| "POPUP"
	| "PUSH_PROMPT"
	| "PAYER_TRANSFER"
	| "UNSOLICITED";

export type { PaymentAttemptStatus };

export interface PaymentAttemptRecord {
	id: string;
	payment_intent_id: string;
	provider: string;
	network: string;
	account: string;
	flow: PaymentAttemptFlow;
	status: PaymentAttemptStatus;
	reference: string | null;
	provider_reference: string | null;
	link_reference: string | null;
	payer_type: string | null;
	payer_identifier: string | null;
	payer_hash: string | null;
	claimed_payer?: string | null;
	payer_removed_at: Date | null;
	amount: number;
	currency: string;
	asset_id: string;
	asset_symbol: string;
	asset_decimals: number;
	asset_unit: string;
	asset_amount: bigint;
	asset_offset: bigint;
	asset_amount_received: bigint;
	next_action: unknown;
	last_error: unknown;
	raw: unknown;
	receipt_id: string | null;
	hint_reference: string | null;
	hint_checked_at: Date | null;
	dunning_attempt: number | null;
	sent_at: Date | null;
	checked_at: Date | null;
	reconciliation_required_at: Date | null;
	expires_at: Date | null;
	watch_until: Date | null;
	next_check_at: Date | null;
	created_at: Date;
	updated_at: Date;
}

type PaymentAttemptRequiredField =
	| "payment_intent_id"
	| "provider"
	| "network"
	| "account"
	| "flow"
	| "amount"
	| "currency"
	| "asset_id"
	| "asset_symbol"
	| "asset_decimals"
	| "asset_unit"
	| "asset_amount";

export interface PaymentReceiptInsert {
	provider: string;
	provider_transaction_id: string;
	payment_reference: string;
	amount: number;
	currency: Currency;
	provider_transaction_time: string;
	occurred_at: number;
	account: string;
	receiver_reference?: string;
	account_balance_snapshot?: string;
	external_reference?: string;
	payer_phone_number: string;
	normalized_payer_phone_number?: string;
	payer_type?: string | null;
	payer_identifier?: string | null;
	payer_hash?: string | null;
	payer_is_masked: boolean;
	payer_first_name?: string;
	payer_middle_name?: string;
	payer_last_name?: string;
	matched_invoice_id?: string;
	payment_intent_id?: string;
	transaction_record_id?: string;
	raw: PaymentReceiptRecord["raw"];
	network: string;
	asset_id: string;
	asset_amount: string;
	simulated?: boolean;
	status?: PaymentReceiptStatus;
	review_reason?: string | null;
}

export type PaymentAttemptInsert = Pick<
	PaymentAttemptRecord,
	PaymentAttemptRequiredField
> &
	Partial<
		Omit<
			PaymentAttemptRecord,
			PaymentAttemptRequiredField | "id" | "created_at" | "updated_at"
		>
	>;

export interface PaymentAttemptMatchKeyRecord {
	id: string;
	attempt_id: string;
	provider: string;
	network: string;
	match_key: string;
	group_id: string | null;
	offset: bigint | null;
	active: boolean;
	reserved: boolean;
	released_at: Date | null;
	quarantine_until: Date | null;
	created_at: Date;
	updated_at: Date;
}

export type PaymentAttemptMatchKeyInsert = Pick<
	PaymentAttemptMatchKeyRecord,
	"attempt_id" | "provider" | "network" | "match_key"
> &
	({ group_id?: null; offset?: null } | { group_id: string; offset: bigint });

export interface PaymentReservationGroupKey {
	provider: string;
	network: string;
	account: string;
	asset_id: string;
	step_amount: bigint;
}

export interface PaymentReservationGroupRecord extends PaymentReservationGroupKey {
	id: string;
	created_at: Date;
}

export interface PaymentInstanceStateRecord {
	mode: "live" | "test";
	set_at: Date;
}

export interface ProviderNetworkAccountRecord {
	provider: string;
	network: string;
	account: string;
	accepted_at: Date;
	accepted_by: string | null;
}

export type OperatorApprovalStatus = "pending" | "approved" | "canceled";

export interface RefundTransferUpdate {
	transfer_status?: RefundTransferState;
	network?: string | null;
	provider_receipt?: string | null;
	source_override?: boolean;
	sent_from?: string | null;
	review_required_at?: Date | null;
	review_reason?: string | null;
	transfer_not_found_since?: Date | null;
	transfer_checked_at?: Date | null;
}

export interface RefundTransferClock {
	not_found_since: Date | null;
	checked_at: Date | null;
}

export type OperatorApprovalKind = "second_actor" | "timed_self";

export type OperatorApprovalRecord = OperatorApprovalRequest & {
	id: string;
	object_type: string;
	object_id: string;
	reasons: OperatorApprovalReason[];
	amount: number | null;
	currency: string | null;
	status: OperatorApprovalStatus;
	approval_kind: OperatorApprovalKind | null;
	requested_by: string;
	requested_at: Date;
	self_approve_after: Date;
	decided_by: string | null;
	decided_at: Date | null;
	result: OperatorApprovalResult | null;
	created_at: Date;
	updated_at: Date;
};

export type OperatorApprovalInsert = OperatorApprovalRequest & {
	object_type: string;
	object_id: string;
	reasons: readonly OperatorApprovalReason[];
	amount: number | null;
	currency: string | null;
	requested_by: string;
	requested_at: Date;
	self_approve_after: Date;
};

export interface OperatorApprovalUpdate {
	status: Exclude<OperatorApprovalStatus, "pending">;
	approval_kind: OperatorApprovalKind | null;
	decided_by: string;
	decided_at: Date;
	result: OperatorApprovalResult | null;
}

export interface X402PaymentRecord {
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
}

export interface X402AuthorizationKey {
	network: string;
	asset_id: string;
	payer: string;
	nonce: string;
}

export interface X402PaymentSave extends X402AuthorizationKey {
	verification: { readonly isValid: true };
	provider: string;
	payment_intent_id: string;
	attempt_id: string;
	resource_url: string;
	method: string;
	payment_identifier: string | null;
	request_fingerprint: string;
	customer_id?: string | null;
	agent_identity_id?: string | null;
	authorization_policy_id?: string | null;
}

export type X402PaymentSaved =
	| { kind: "saved"; payment: X402PaymentRecord }
	| { kind: "existing"; payment: X402PaymentRecord };

export type X402LapsedPayment = {
	payment: X402PaymentRecord;
	attempt: PaymentAttemptRecord;
};

export type X402PaymentPatch = Partial<
	Pick<
		X402PaymentRecord,
		| "send_status"
		| "facilitator_transaction"
		| "claimed_until"
		| "delivered_at"
		| "kept_at"
	>
>;

export type PaymentAttemptStatusChange = Pick<PaymentAttemptRecord, "status"> &
	Partial<
		Pick<
			PaymentAttemptRecord,
			| "provider_reference"
			| "hint_reference"
			| "hint_checked_at"
			| "claimed_payer"
			| "receipt_id"
			| "asset_amount_received"
			| "next_action"
			| "last_error"
			| "raw"
			| "sent_at"
			| "checked_at"
			| "reconciliation_required_at"
			| "next_check_at"
		>
	>;

export type ProviderCallbackInsert = {
	provider: string;
	route: string;
	kind: string;
	source_ip: string | null;
	headers: Record<string, string>;
	token_present: boolean;
	body: unknown;
	body_bytes: number;
	body_sha256: string | null;
	body_truncated: boolean;
	provider_reference?: string | null;
	provider_code?: string | null;
	amount?: number | null;
	currency: Currency;
	payment_intent_id?: string | null;
};

export type ProviderCallbackPatch = Partial<{
	kind: string;
	body: unknown;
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
	processed_at: Date | null;
}>;

export type IdempotencyRecordStatus =
	| WrittenIdempotencyRecordStatus
	| "expired";

export interface IdempotencyRecord {
	id: string;
	scope: string;
	key: string;
	request_hash: string;
	status: IdempotencyRecordStatus;
	response_body: string | null;
	response_status: number | null;
	error_body: string | null;
	/** Lock expiry in epoch ms; also the generation that fences completion. */
	locked_until: number | null;
	completed_at: number | null;
	failed_at: number | null;
	expires_at: number;
	created_at: number;
	updated_at: number;
}

export type ProviderEventRecordStatus =
	| WrittenProviderEventRecordStatus
	| "failed";

export interface ProviderEventRecord {
	id: string;
	provider: string;
	provider_account_id: string;
	event_id: string;
	event_type: string;
	payment_intent_id: string | null;
	checkout_session_id: string | null;
	raw_payload: string;
	payload_hash: string;
	status: ProviderEventRecordStatus;
	processed_at: number | null;
	created_at: number;
	updated_at: number;
}

export interface AgentAuthorizationPolicyRecord extends AgentAuthorizationPolicyResponse {}

export interface AgentIdentityRecord extends AgentIdentityResponse {}
export interface AgentQuoteRecord extends AgentQuoteResponse {}
export interface AgentOrderRecord extends AgentOrderResponse {}
export type HookContext = {
	adapter: DBTransactionAdapter;
	pendingHooks: Array<() => Promise<void>>;
	inTransaction: boolean;
	withoutTransaction?: boolean;
};

export interface RedisClientConfig<T> {
	client: T;

	keyPrefix?: string;
}

export interface RequestState<T> {
	get(): Promise<T>;
	set(value: T): Promise<void>;

	readonly ref: Readonly<object>;
}
export interface SenlyGlobal {
	version: string;
	epoch: number;
	context: {
		clockAsyncStorage?: AsyncLocalStorage<Clock>;
		endpointContextAsyncStorage?: AsyncLocalStorage<PaymentEndpointContext>;
		requestStateAsyncStorage?: AsyncLocalStorage<RequestStateWeakMap>;
		adapterAsyncStorage?: AsyncLocalStorage<HookContext>;
	} & Record<string, AsyncLocalStorage<unknown>>;
}

export interface SubscriptionResumeResult {
	subscription: SubscriptionResponse;
	period_restarted: boolean;
	unbilled_usage_period: {
		start: Date;
		end: Date;
		creditCutoff?: Date;
	} | null;
}

/** A checkout session line priced from its stored price and product tax, in minor units. */
export interface CheckoutSessionLineAmount {
	price_id: string;
	description: string;
	type: string;
	currency: string;
	quantity: number;
	unit_amount: number | null;
	price_amount: number;
	amount: number;
	tax_amount: number;
	tax_rate: number;
	tax_behavior?: `${TaxBehavior}`;
	product_id: string;
	trial_period_days: number | null;
}

export type LedgerFindingInput = {
	finding_key: string;
	invariant: string;
	severity: LedgerFindingResponse["severity"];
	detail: string;
	evidence: Violation["evidence"];
};

export type UsageAlertTarget =
	| { customer_id: string; event_name: string }
	| { customer_id: string; meter_ids: string[] }
	| { subscription_item_id: string };

export type UsageAlertEvaluation = {
	usage_alert: UsageAlertResponse;
	usage: number;
	period_start: number;
	legacy_period_start: number;
	reached: UsageAlertThreshold[];
	blocked: boolean;
};

export type UsageWriteOptions = {
	onUsageAlertsMeasured?: (evaluations: UsageAlertEvaluation[]) => void;
	resolved?: { customer: DbCustomer; meters: readonly DbMeter[] };
};

export type PluginHookDeliveryRecord = {
	handoff_at?: Date;
	scheduled_for?: Date;
	created_at?: Date;
	id: string;
	event_id: string;
	plugin_id: string;
	hook: string;
	claimed_at: Date | null;
};

export interface ProviderReference {
	provider: string;
	reference: string;
}

export interface InternalAdapter<_Options extends SenlyOptions = SenlyOptions>
	extends
		PortalSessionMethods,
		DiscountCodeMethods,
		GuestCustomerMethods,
		LimitUsageMethods,
		ProviderNetworkHealthMethods,
		ProviderWatchCursorMethods {
	createAgentIdentity(
		identity: AgentIdentityCreateRequest,
	): Promise<AgentIdentityRecord>;
	findAgentIdentityById(
		agent_identity_id: string,
	): Promise<AgentIdentityRecord | null>;
	updateAgentIdentity(
		agent_identity_id: string,
		data: AgentIdentityUpdateRequest,
	): Promise<AgentIdentityRecord>;
	listAgentIdentities(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: { status?: AgentIdentityStatus },
	): Promise<AdapterList<AgentIdentityListResponse>>;

	createAgentAuthorizationPolicy(
		policy: AgentAuthorizationPolicyCreateRequest &
			Pick<AgentAuthorizationPolicyResponse, "allowed_providers">,
	): Promise<AgentAuthorizationPolicyRecord>;
	findAgentAuthorizationPolicyById(
		policy_id: string,
	): Promise<AgentAuthorizationPolicyRecord | null>;
	findAgentAuthorizationPolicyLimits(
		policy_id: string,
	): Promise<Array<{ currency: Currency; max_amount: number }>>;
	updateAgentAuthorizationPolicy(
		policy_id: string,
		data: AgentAuthorizationPolicyUpdateRequest,
	): Promise<AgentAuthorizationPolicyRecord>;
	listAgentAuthorizationPolicies(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: { agent_identity_id?: string; active?: boolean },
	): Promise<AdapterList<AgentAuthorizationPolicyListResponse>>;

	ensureInvoiceNumberSequence(): Promise<void>;
	createCustomer(customer: CustomerCreate): Promise<CustomerResponse>;
	findCustomerById(customer_id: string): Promise<CustomerResponse | null>;
	findCustomerContactById(
		customer_id: string,
	): Promise<Pick<CustomerResponse, "email" | "phone_number"> | null>;
	findCustomersByEmail(email: string): Promise<CustomerResponse[]>;
	findCustomerByExternalId(
		external_id: string,
	): Promise<CustomerResponse | null>;
	findCustomerByAccountReference(
		account_reference: string,
	): Promise<CustomerResponse | null>;
	lockCustomer(customer_id: string): Promise<void>;
	/** Increments the customer's state version and returns it; throws CUSTOMER_NOT_FOUND. */
	bumpCustomerStateVersion(customer_id: string): Promise<number>;
	findCustomerStateVersion(customer_id: string): Promise<number | null>;
	findCustomerByPhone(phone_number: string): Promise<CustomerResponse | null>;
	updateCustomer(
		customer_id: string,
		data: CustomerUpdate,
	): Promise<CustomerResponse>;
	deleteCustomer(customer_id: string): Promise<CustomerDeleteResponse>;
	listCustomers(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			email?: string;
			phone_number?: string;
			external_id?: string;
			balance_gt?: number;
			currency?: Currency;
			test_clock_id?: string;
		},
		order?: ListOrder,
	): Promise<AdapterList<CustomerListResponse>>;

	createDiscount(discount: DiscountCreateRequest): Promise<DiscountResponse>;
	findDiscountById(discount_id: string): Promise<DiscountResponse | null>;
	findDiscountByCode(code: string): Promise<DiscountResponse | null>;
	updateDiscount(
		discount_id: string,
		data: DiscountUpdateRequest,
	): Promise<DiscountResponse>;
	deleteDiscount(discount_id: string): Promise<DiscountDeleteResponse>;
	listDiscounts(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: { code?: string; active?: boolean },
		order?: ListOrder,
	): Promise<AdapterList<DiscountListResponse>>;

	addDiscountProducts(
		discount_id: string,
		product_ids: string[],
	): Promise<void>;
	removeDiscountProducts(
		discount_id: string,
		product_ids: string[],
	): Promise<void>;
	findDiscountProductIds(discount_id: string): Promise<string[]>;

	addDiscountPrices(discount_id: string, priceIds: string[]): Promise<void>;
	removeDiscountPrices(discount_id: string, priceIds: string[]): Promise<void>;
	findDiscountPriceIds(discount_id: string): Promise<string[]>;

	addDiscountCustomers(
		discount_id: string,
		customer_ids: string[],
	): Promise<void>;
	removeDiscountCustomers(
		discount_id: string,
		customer_ids: string[],
	): Promise<void>;
	findDiscountCustomerIds(discount_id: string): Promise<string[]>;

	createDiscountRedemption(redemption: {
		discount_id: string;
		customer_id: string;
		invoice_id?: string;
		subscription_id?: string;
		discount_amount: number;
		currency: Currency;
	}): Promise<DiscountRedemptionResponse>;
	findDiscountRedemptionById(
		redemption_id: string,
	): Promise<DiscountRedemptionResponse | null>;
	listDiscountRedemptions(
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
	): Promise<AdapterList<DiscountRedemptionListResponse>>;
	countDiscountRedemptions(
		discount_id: string,
		customer_id?: string,
	): Promise<number>;

	createCheckoutSession(
		session: Omit<
			CheckoutSessionCreateRequest,
			"customer_id" | "customer_email" | "customer_name" | "discounts"
		> & {
			customer_id: string;
			customer_email: string;
			currency: Currency;
			agent_order_id?: string;
			discount_id?: string | null;
			additional_discount_ids?: string[];
			payment_link_id?: string | null;
		},
	): Promise<CheckoutSessionResponse>;
	findCheckoutSessionById(
		session_id: string,
	): Promise<CheckoutSessionResponse | null>;
	findCheckoutSessionInternalMetadata(session_id: string): Promise<Metadata>;
	findCheckoutSessionByPaymentIntentId(
		payment_intent_id: string,
	): Promise<CheckoutSessionResponse | null>;
	findCheckoutSessionByAgentOrderId(
		agent_order_id: string,
	): Promise<CheckoutSessionResponse | null>;
	findCheckoutSessionByPublicToken(
		public_token: string,
	): Promise<CheckoutSessionResponse | null>;
	updateCheckoutSession(
		session_id: string,
		data: Partial<{
			status: CheckoutSessionStatus;
			agent_order_id: string | null;
			payment_intent_id: string;
			subscription_id: string;
			completed_at: number;
			discount_id: string | null;
		}>,
	): Promise<CheckoutSessionResponse>;
	linkCheckoutSessionPaymentIntent(
		session_id: string,
		expected_payment_intent_id: string | null,
		expected_discount_ids: readonly string[],
		payment_intent_id: string,
		charge_snapshot: CheckoutChargeSnapshot,
		expected_currency?: Currency,
	): Promise<CheckoutSessionResponse | null>;
	priceCheckoutSessionLineItems(
		session_id: string,
		currency?: Currency,
	): Promise<CheckoutSessionLineAmount[]>;
	expireCheckoutSession(
		session_id: string,
	): Promise<CheckoutSessionResponse | null>;
	completeOpenCheckoutSession(
		session_id: string,
		completed_at: number,
		expected_discount_ids?: readonly string[],
		expected_currency?: Currency,
		expected_payment_intent_id?: string,
	): Promise<CheckoutSessionResponse | null>;
	recordCheckoutEntitledBenefits(
		session_id: string,
		benefit_ids: readonly string[],
	): Promise<void>;
	listCheckoutSessions(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			customer_id?: string;
			status?: OneOrMany<CheckoutSessionStatus>;
		},
		order?: ListOrder,
	): Promise<AdapterList<CheckoutSessionListResponse>>;
	findExpiredCheckoutSessions(
		before: Date,
		limit: number,
	): Promise<CheckoutSessionResponse[]>;

	createCheckoutSessionLineItems(
		session_id: string,
		line_items: CheckoutSessionLineItemCreateRequest[],
	): Promise<CheckoutSessionLineItemResponse[]>;
	findCheckoutSessionLineItemsBySession(
		session_id: string,
		limit?: number,
		starting_after?: number,
		ending_before?: number,
	): Promise<AdapterList<CheckoutSessionLineItemListResponse>>;
	deleteCheckoutSessionLineItemsBySession(session_id: string): Promise<void>;

	createEvent<T extends CoreEventTypeArg>(event: {
		type: T;
		data: EventDataFor<T>;
		object_type?: string;
		object_id?: string;
		api_version: string;
		idempotency_key?: string;
		request_id?: string;
	}): Promise<EventResponse>;
	findEventById(event_id: string): Promise<EventResponse | null>;
	findEventByIdempotencyKey(key: string): Promise<EventResponse | null>;
	findEventObjectIdsByIdempotencyKeys(
		keys: readonly string[],
	): Promise<Map<string, string | null>>;
	updateEventDelivery(
		event_id: string,
		data: {
			delivery_count?: number;
			last_delivered_at?: number;
			last_delivery_status?: string;
			successful_deliveries?: number;
			failed_deliveries?: number;
		},
	): Promise<EventResponse>;
	/** Atomically increments the event's delivery counters for one attempt. */
	incrementEventDeliveryCounters(
		event_id: string,
		outcome: { succeeded: boolean; status: string },
	): Promise<EventResponse>;
	listEvents(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: { type?: EventType; object_type?: string; object_id?: string },
		order?: ListOrder,
	): Promise<AdapterList<EventListResponse>>;

	createIdempotencyRecord(record: {
		scope: string;
		key: string;
		request_hash: string;
		status: IdempotencyRecordStatus;
		response_body?: string | null;
		response_status?: number | null;
		error_body?: string | null;
		locked_until?: Date | null;
		completed_at?: Date | null;
		failed_at?: Date | null;
		expires_at: Date;
	}): Promise<IdempotencyRecord>;
	findIdempotencyRecord(
		scope: string,
		key: string,
	): Promise<IdempotencyRecord | null>;
	updateIdempotencyRecord(
		record_id: string,
		data: Partial<{
			status: IdempotencyRecordStatus;
			response_body: string | null;
			response_status: number | null;
			error_body: string | null;
			locked_until: Date | null;
			completed_at: Date | null;
			failed_at: Date | null;
			expires_at: Date;
		}>,
	): Promise<IdempotencyRecord>;
	updateIdempotencyRecordIfCurrent(
		record_id: string,
		current_locked_until: Date,
		data: Partial<{
			status: IdempotencyRecordStatus;
			response_body: string | null;
			response_status: number | null;
			error_body: string | null;
			locked_until: Date | null;
			completed_at: Date | null;
			failed_at: Date | null;
			expires_at: Date;
		}>,
	): Promise<IdempotencyRecord | null>;
	reclaimUnreplayableIdempotencyRecord(
		record_id: string,
		locked_until: Date,
	): Promise<IdempotencyRecord | null>;
	deleteIdempotencyRecordIfCurrent(
		record_id: string,
		current_locked_until: Date,
	): Promise<boolean>;
	deleteExpiredIdempotencyRecords(before: Date, limit: number): Promise<number>;

	createProviderEventRecord(record: {
		provider: string;
		provider_account_id: string;
		event_id: string;
		event_type: string;
		payment_intent_id?: string | null;
		checkout_session_id?: string | null;
		raw_payload: string;
		provider_receipt_number?: string | null;
		payload_hash: string;
		status: ProviderEventRecordStatus;
		processed_at?: Date | null;
	}): Promise<ProviderEventRecord>;
	findProviderEventRecord(
		provider: string,
		provider_account_id: string,
		event_id: string,
	): Promise<ProviderEventRecord | null>;
	updateProviderEventRecord(
		record_id: string,
		data: Partial<{
			payment_intent_id: string | null;
			checkout_session_id: string | null;
			status: ProviderEventRecordStatus;
			processed_at: Date | null;
		}>,
	): Promise<ProviderEventRecord>;

	createAuditLog(log: {
		action: AuditAction;
		actor_type: AuditActor;
		actor_id?: string;
		object_type: string;
		object_id: string;
		changes?: NonNullable<AuditLogResponse["changes"]>;
		ip_address?: string;
		user_agent?: string;
		api_version?: string;
		metadata?: Metadata;
	}): Promise<AuditLogResponse>;
	findAuditLogById(logId: string): Promise<AuditLogResponse | null>;
	listAuditLogs(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			action?: AuditAction;
			actor_type?: AuditActor;
			actor_id?: string;
			object_type?: string;
			object_id?: string;
			created_gte?: number;
			created_lte?: number;
		},
	): Promise<AdapterList<AuditLogListResponse>>;

	createInvoice(
		invoice: InvoiceDraftCreateRequest & { currency: Currency },
	): Promise<InvoiceResponse>;
	findInvoiceById(invoice_id: string): Promise<InvoiceResponse | null>;
	findInvoiceBillingTimeZone(invoice_id: string): Promise<string | null>;
	findInvoiceByNumber(number: string): Promise<InvoiceResponse | null>;
	findInvoicePaymentToken(invoice_id: string): Promise<string | null>;
	findInvoicePaymentTokens(
		invoice_ids: string[],
	): Promise<ReadonlyMap<string, string>>;
	findInvoiceByPaymentToken(token: string): Promise<InvoiceResponse | null>;
	/** Locks the invoice row and merges one namespace's reference; call inside a transaction. */
	setInvoiceExternalReference(
		invoice_id: string,
		namespace: string,
		reference: InvoiceExternalReferenceInput,
	): Promise<{
		invoice: InvoiceResponse;
		previous: Record<string, InvoiceExternalReference>;
		changed: boolean;
	} | null>;
	updateInvoice(
		invoice_id: string,
		data: {
			description?: string;
			collection_method?: string;
			days_until_due?: number | null;
			auto_advance?: boolean;
			metadata?: Metadata;
			payment_intent_id?: string;
			payment_method_id?: string;
			partial_payments?: PartialPaymentsSetting | null;
		},
	): Promise<InvoiceResponse>;
	updateDraftInvoice(
		invoice_id: string,
		data: {
			description?: string;
			collection_method?: string;
			days_until_due?: number | null;
			auto_advance?: boolean;
			partial_payments?: PartialPaymentsSetting | null;
			metadata?: Metadata;
		},
	): Promise<InvoiceResponse | null>;
	lockInvoice(invoice_id: string): Promise<void>;
	lockInvoiceWithOwners(invoice_id: string): Promise<void>;
	lockDraftInvoiceLineCount(invoice_id: string): Promise<number | null>;
	finalizeInvoice(
		invoice_id: string,
		data?: InvoiceFinalizeRequest,
		options?: {
			requireAutoAdvance?: boolean;
			balance?: InvoiceFinalizationBalance;
		},
	): Promise<InvoiceResponse | null>;
	payInvoiceIfCurrent(
		invoice_id: string,
		current_statuses: InvoiceStatus[],
		data: InvoicePayRequest & {
			amount_paid: number;
			payment_intent_id?: string;
			paid_at?: number;
		},
	): Promise<{ invoice: InvoiceResponse; unapplied: number } | null>;
	createRenewalInvoice(
		subscriptionId: string,
		/** `null` bills no metered or reported usage; omitted bills the current period; SUM and COUNT units after `creditCutoff` spend only credits live at `end`; `usageItems` bills usage on the items held before a scheduled phase replaced them. */
		usagePeriod?: {
			start: Date;
			end: Date;
			creditCutoff?: Date;
			usageItems?: DbSubscriptionItem[];
		} | null,
	): Promise<InvoiceResponse | null>;
	/** Bills a canceled subscription's deferred final invoice once its due time passed; null when none is due or nothing is billed. */
	createFinalSubscriptionInvoice(
		subscriptionId: string,
		writer?: CustomerBalanceWriter,
	): Promise<{
		invoice: InvoiceResponse | null;
		balanceEffects: CustomerBalanceEffectsInput | null;
	} | null>;
	createDeferredUsageInvoice(
		subscriptionId: string,
		writer?: CustomerBalanceWriter,
	): Promise<InvoiceResponse | null>;
	findThresholdBilledSubscriptionIds(customerId: string): Promise<string[]>;
	findDraftThresholdInvoiceIds(subscriptionId: string): Promise<string[]>;
	createThresholdInvoice(
		subscriptionId: string,
	): Promise<InvoiceResponse | null>;
	voidInvoice(invoice_id: string): Promise<InvoiceResponse | null>;
	returnAppliedInvoiceBalance(
		invoice_id: string,
		writer: CustomerBalanceWriter,
	): Promise<{ events: EventResponse[] } | null>;
	markUncollectible(invoice_id: string): Promise<InvoiceResponse | null>;
	stopOpenInvoiceAutoAdvance(
		invoice_id: string,
	): Promise<InvoiceResponse | null>;
	listInvoices(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			customer_id?: string;
			subscription_id?: string;
			status?: OneOrMany<InvoiceStatus>;
		},
		order?: ListOrder,
	): Promise<AdapterList<InvoiceListResponse>>;
	sumPayableInvoices(customer_id: string): Promise<{
		count: number;
		amountsDue: Record<string, number>;
	}>;
	findInvoicesDue(before: Date): Promise<InvoiceResponse[]>;
	findInvoicesForRetry(before: Date): Promise<InvoiceResponse[]>;
	findInvoicesForDunning(
		before: Date,
		limit: number,
	): Promise<InvoiceResponse[]>;
	findInvoicesDueForAutoFinalize(
		before: Date,
		page?: SweepPage,
	): Promise<InvoiceResponse[]>;
	updateInvoicePaymentAttempt(
		invoice_id: string,
		data: {
			attempt_count: number;
			next_payment_attempt?: number | null;
		},
	): Promise<InvoiceResponse>;
	recordInvoiceFailureCode(invoice_id: string, code: string): Promise<void>;
	startInvoiceDunning(
		invoice_id: string,
		started_at: Date,
	): Promise<Date | null>;
	refundInvoiceDunningAttempt(
		invoice_id: string,
		expected_attempt_count: number,
		next_payment_attempt: Date | null,
	): Promise<InvoiceResponse | null>;
	claimInvoiceDunningReminder(
		invoice_id: string,
		attempt: number,
	): Promise<InvoiceResponse | null>;
	findInvoiceDunningState(invoice_id: string): Promise<{
		last_failure_code?: string | null;
		attempt_count?: number;
		next_payment_attempt?: Date | null;
		dunning_started_at: Date | null;
		dunning_reminded_attempt: number | null;
		billing_time_zone: string | null;
		dunning: DunningOverride | null;
	} | null>;
	findSubscriptionDunning(
		subscription_id: string,
	): Promise<DunningOverride | null>;
	ensureInvoicePaymentToken(invoice_id: string): Promise<string | null>;
	hasDunningOverrides(): Promise<boolean>;
	findInvoicesDueForDunningReminder(
		config: ResolvedDunningConfig,
		limit: number,
	): Promise<
		{
			subscription_id: string;
			invoice_id: string;
			attempt: number;
			next_payment_attempt: Date;
			remind_at: Date;
		}[]
	>;

	createInvoiceItem(
		item: Omit<InvoiceItemCreateRequest, "currency"> & { currency: Currency },
	): Promise<InvoiceItemsResponse>;
	/** Adds several lines to one draft invoice, then re-taxes and re-totals the invoice once. */
	createInvoiceItems(
		invoice_id: string,
		items: readonly (Omit<
			InvoiceItemCreateRequest,
			"currency" | "invoice_id"
		> & {
			currency: Currency;
		})[],
	): Promise<InvoiceItemsResponse[]>;
	findInvoiceItemById(item_id: string): Promise<InvoiceItemsResponse | null>;
	/** Locks the line's draft invoice and reads the line under that lock; call inside a transaction. */
	lockInvoiceItem(item_id: string): Promise<InvoiceItemsResponse>;
	updateInvoiceItem(
		item_id: string,
		data: InvoiceItemUpdateRequest,
	): Promise<InvoiceItemsResponse>;
	deleteInvoiceItem(item_id: string): Promise<InvoiceItemDeleteResponse>;
	listInvoiceItems(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			invoice_id?: string;
			price_id?: string;
		},
	): Promise<AdapterList<InvoiceItemListResponse>>;
	findInvoiceItemsByInvoice(
		invoice_id: string,
	): Promise<InvoiceItemsResponse[]>;
	deleteInvoiceItemsByInvoice(invoice_id: string): Promise<void>;

	createPrice(price: PriceCreateRequest): Promise<PriceResponse>;
	findPriceById(
		price_id: string,
		options?: { includeArchived?: boolean },
	): Promise<PriceResponse | null>;
	updatePrice(
		price_id: string,
		data: PriceUpdateRequest,
	): Promise<PriceResponse>;
	archivePrice(price_id: string): Promise<PriceDeleteResponse>;
	listPrices(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			product_id?: string;
			active?: boolean;
			currency?: Currency;
			type?: OneOrMany<PriceType>;
			pricing_model?: OneOrMany<Model>;
		},
		order?: ListOrder,
	): Promise<AdapterList<PriceListResponse>>;
	findPricesByProduct(product_id: string): Promise<PriceResponse[]>;
	findActivePricesByProduct(product_id: string): Promise<PriceResponse[]>;
	findProductsByIds(ids: string[]): Promise<ProductResponse[]>;
	findPricesByIds(
		ids: string[],
		options?: { includeArchived?: boolean },
	): Promise<PriceResponse[]>;
	findCustomersByIds(ids: string[]): Promise<CustomerResponse[]>;
	createPriceTiers(
		price_id: string,
		tiers: PriceTierCreateRequest[],
	): Promise<PriceTierResponse[]>;
	findPriceTiersByPrice(price_id: string): Promise<PriceTierListResponse>;
	listPriceTiers(
		price_id: string,
		limit?: number,
		starting_after?: number,
		ending_before?: number,
	): Promise<PriceTierListResponse>;
	deletePriceTiersByPrice(price_id: string): Promise<void>;
	replacePriceTiers(
		price_id: string,
		tiers: PriceTierCreateRequest[],
	): Promise<PriceTierResponse[]>;
	lockPriceTiersForChange(price_id: string): Promise<void>;
	createPaymentIntent(
		intent: Omit<PaymentIntentCreateRequest, "currency"> & {
			currency: Currency;
			idempotency_key?: string;
		},
		options?: { receivedPayment?: boolean },
	): Promise<PaymentIntentResponse>;
	findPaymentIntentById(
		intent_id: string,
	): Promise<PaymentIntentResponse | null>;
	findPaymentIntentDunningAttempt(intent_id: string): Promise<number | null>;
	findPaymentIntentByIdempotencyKey(
		key: string,
	): Promise<PaymentIntentResponse | null>;
	findPaymentIntentByProviderTransactionId(
		provider: string,
		transaction_id: string,
	): Promise<PaymentIntentResponse | null>;
	updatePaymentIntent(
		intent_id: string,
		data: {
			amount?: number;
			phone_number?: string;
			description?: string;
			metadata?: Metadata;
			provider_transaction_id?: string;
			provider_metadata?: ProviderMetadata;
			last_error?: PaymentError | null;
			completed_at?: Date;
			canceled_at?: Date;
			reconciliation_required_at?: Date | null;
		},
	): Promise<PaymentIntentResponse>;
	updatePaymentIntentIfUpdatable(
		intent_id: string,
		data: {
			amount?: number;
			phone_number?: string;
			description?: string;
			metadata?: Metadata;
			provider_metadata?: ProviderMetadata;
		},
	): Promise<PaymentIntentResponse | null>;
	confirmPaymentIntent(
		intent_id: string,
		data?: PaymentIntentConfirmRequest,
		options?: {
			require_auto_advance?: boolean;
			dunning_attempt?: number;
			not_before?: Date;
			prepared?: {
				provider: string;
				network: string;
				flow: PaymentAttemptFlow;
				asset_id: string;
				asset_symbol: string;
				asset_decimals: number;
				asset_unit: string;
				asset_amount: bigint;
				account: string;
				payer_type: "phone" | "address" | null;
				payer_identifier: string | null;
				next_action: NextActionBody | null;
				exact_amount?: true | undefined;
			};
		},
	): Promise<PaymentIntentResponse | null>;
	findPaymentIntentPayer(intent_id: string): Promise<{
		phone_number: string | null;
		provider: string | null;
	} | null>;
	listPaymentIntents(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			customer_id?: string;
			status?: OneOrMany<PaymentIntentStatus>;
			reconciliation?: boolean;
		},
		order?: ListOrder,
	): Promise<AdapterList<PaymentIntentListResponse>>;
	findPaymentIntentsByCustomer(
		customer_id: string,
		status?: PaymentIntentStatus,
	): Promise<PaymentIntentResponse[]>;
	findPaymentIntentsByInvoice(
		invoice_id: string,
	): Promise<PaymentIntentResponse[]>;
	findPaymentIntentsBySubscription(
		subscription_id: string,
	): Promise<PaymentIntentResponse[]>;
	findPaymentIntentsAwaitingPromptResult(
		phone_numbers: string[],
		since: Date,
	): Promise<PaymentIntentResponse[]>;
	findLivePaymentIntentsInFlight(
		customer_id: string,
		phone_number: string,
	): Promise<PaymentIntentResponse[]>;
	findUnconfirmedPaymentInitiations(
		before: Date,
		limit: number,
	): Promise<PaymentIntentResponse[]>;
	findStalePaymentIntents(
		before: Date,
		limit: number,
	): Promise<PaymentIntentResponse[]>;
	markPaymentIntentsStatusChecked(
		payment_intent_ids: string[],
	): Promise<number>;
	updatePaymentIntentStatusIfCurrent(
		intent_id: string,
		current_statuses: PaymentIntentStatus[],
		data: {
			status: PaymentIntentStatus;
			metadata?: Metadata;
			provider_transaction_id?: string;
			provider_metadata?: ProviderMetadata;
			last_error?: PaymentError | null;
			completed_at?: Date | null;
			canceled_at?: Date | null;
			updated_at?: Date;
		},
	): Promise<PaymentIntentResponse | null>;
	createRefund(refund: {
		payment_intent_id: string;
		customer_id: string;
		amount: number;
		currency: Currency;
		reason?: RefundReason;
		provider: string;
		configured_refund?: string;
		reference?: string;
		description?: string;
		idempotency_key?: string;
		metadata?: Metadata;
		from_balance?: boolean;
		external_reversal?: {
			provider_reference: string;
			reversed_at: Date;
			reason?: "TRANSFER_MISSING";
		};
		resolution_correction?: { succeeded_at: Date };
		review_reason?: string | null;
		review_required_at?: Date | null;
		recorded?: {
			destination: string;
			payer_identifier: string;
			destination_override: boolean;
			transfer_status: RefundTransferState;
			screening_result: RefundScreeningResult | null;
			screened_at: Date | null;
		};
	}): Promise<RefundResponse>;
	findRefundDestination(refund_id: string): Promise<string | null>;
	findRefundSendState(refund_id: string): Promise<{
		configured?: string;
		send_status: ProviderRequestStatus;
		sent_at: Date | null;
		reference: string;
	} | null>;
	findRefundById(refund_id: string): Promise<RefundResponse | null>;
	findRefundByIdempotencyKey(key: string): Promise<RefundResponse | null>;
	findRefundByProviderReference(
		input: ProviderReference,
	): Promise<RefundResponse | null>;
	findRefundsByPaymentIntent(
		payment_intent_id: string,
	): Promise<RefundResponse[]>;
	sumRefundAmountByPaymentIntent(
		payment_intent_id: string,
		statuses: RefundStatus[],
		exclude_refund_id?: string,
	): Promise<number>;
	sumReversedStepUnitsByPaymentIntent(
		payment_intent_id: string,
		exclude_refund_id: string,
		step: number,
	): Promise<number>;
	findSucceededPaymentIntentsCompletedBetween(
		from: Date,
		to: Date,
	): Promise<PaymentIntentResponse[]>;
	lockPaymentIntent(payment_intent_id: string): Promise<void>;
	updatePaymentIntentUnderLock(
		payment_intent_id: string,
		change: (current: PaymentIntentResponse) => {
			provider_metadata: ProviderMetadata;
			provider_transaction_id?: string;
			last_error?: PaymentError | null;
		} | null,
		written?: (updated: PaymentIntentResponse) => Promise<void>,
	): Promise<PaymentIntentResponse | null>;
	claimPaymentInitiationAttempt(
		payment_intent_id: string,
		attempt: string | undefined,
	): Promise<
		| { claimed: true; paymentIntent: PaymentIntentResponse }
		| {
				claimed: false;
				paymentIntent: PaymentIntentResponse | null;
				phase: PromptSendPhase;
		  }
	>;
	lockRefund(refund_id: string): Promise<RefundResponse | null>;
	findStaleProcessingRefunds(
		before: Date,
		limit: number,
		providers: readonly string[],
	): Promise<Array<{ id: string; action: "send" | "check" }>>;
	findCheckingRecordedRefunds(limit: number): Promise<RefundResponse[]>;
	findRefundTransferClock(
		refund_id: string,
	): Promise<RefundTransferClock | null>;
	setRefundTransferClock(
		refund_id: string,
		clock: RefundTransferClock,
	): Promise<boolean>;
	touchProcessingRefunds(refund_ids: string[]): Promise<number>;
	updateRefund(
		refund_id: string,
		data: {
			transaction_id?: string | null;
			reference?: string | null;
			provider_reference?: string | null;
			send_status?: ProviderRequestStatus;
			sent_at?: Date | null;
			provider_metadata?: ProviderMetadata;
			last_error?: PaymentError | null;
			metadata?: Metadata;
		},
	): Promise<RefundResponse>;
	updateRefundStatusIfCurrent(
		refund_id: string,
		current_statuses: RefundStatus[],
		data: RefundTransferUpdate & {
			status: RefundStatus;
			reference?: string | null;
			provider_reference?: string | null;
			send_status?: ProviderRequestStatus;
			sent_at?: Date | null;
			provider_metadata?: ProviderMetadata;
			last_error?: RefundResponse["last_error"];
			succeeded_at?: Date | null;
			failed_at?: Date | null;
			canceled_at?: Date | null;
		},
	): Promise<RefundResponse | null>;
	listRefunds(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			payment_intent_id?: string;
			customer_id?: string;
			status?: RefundStatus;
			created_gt?: Date;
			created_gte?: Date;
			created_lt?: Date;
			created_lte?: Date;
		},
	): Promise<AdapterList<RefundListResponse>>;

	createPayout(payout: {
		provider: string;
		configured_payout?: string;
		customer_id: string;
		amount: number;
		currency: Currency;
		recipient_identifier: string;
		originator_conversation_id: string;
		description?: string;
		idempotency_key?: string;
		metadata?: Metadata;
		from_balance?: boolean;
	}): Promise<PayoutRecord>;
	findPayoutSendState(payout_id: string): Promise<{
		configured?: string;
		send_status: ProviderRequestStatus;
		sent_at: Date | null;
		reference: string;
	} | null>;
	findPayoutById(payout_id: string): Promise<PayoutRecord | null>;
	findPayoutByIdempotencyKey(key: string): Promise<PayoutRecord | null>;
	findPayoutByOriginatorConversationId(
		originator_conversation_id: string,
		provider: string,
	): Promise<PayoutRecord | null>;
	lockPayout(payout_id: string): Promise<PayoutRecord | null>;
	findStaleProcessingPayouts(
		before: Date,
		limit: number,
	): Promise<PayoutRecord[]>;
	touchProcessingPayouts(payout_ids: string[]): Promise<number>;
	updatePayout(
		payout_id: string,
		data: {
			conversation_id?: string | null;
			receiver_party_public_name?: string | null;
			provider_reference?: string | null;
			send_status?: ProviderRequestStatus;
			sent_at?: Date | null;
			provider_metadata?: ProviderMetadata;
			last_error?: PaymentError | null;
			metadata?: Metadata;
		},
	): Promise<PayoutRecord>;
	updatePayoutStatusIfCurrent(
		payout_id: string,
		current_statuses: PayoutStatus[],
		data: {
			status: PayoutStatus;
			conversation_id?: string | null;
			receiver_party_public_name?: string | null;
			provider_reference?: string | null;
			send_status?: ProviderRequestStatus;
			sent_at?: Date | null;
			provider_metadata?: ProviderMetadata;
			last_error?: PayoutRecord["last_error"];
			fee?: number | null;
			succeeded_at?: Date | null;
			failed_at?: Date | null;
			canceled_at?: Date | null;
		},
	): Promise<PayoutRecord | null>;
	listPayouts(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			customer_id?: string;
			status?: PayoutStatus;
			created_gt?: Date;
			created_gte?: Date;
			created_lt?: Date;
			created_lte?: Date;
		},
	): Promise<AdapterList<PayoutListResponse>>;
	lockPayoutLimit(currency: Currency): Promise<void>;
	sumPayoutAmountSince(
		since: Date,
		statuses: PayoutStatus[],
		currency: Currency,
	): Promise<number>;

	createBenefit(benefit: {
		type: BenefitResponse["type"];
		name: string;
		slug: string;
		description?: string | null;
		properties: BenefitResponse["properties"];
		active?: boolean;
		metadata?: Metadata | null;
	}): Promise<BenefitResponse>;
	findBenefitById(benefit_id: string): Promise<BenefitResponse | null>;
	findBenefitsByIds(benefit_ids: string[]): Promise<BenefitResponse[]>;
	updateBenefit(
		benefit_id: string,
		data: {
			name?: string;
			description?: string | null;
			properties?: BenefitResponse["properties"];
			active?: boolean;
			metadata?: Metadata | null;
		},
	): Promise<BenefitResponse>;
	softDeleteBenefit(benefit_id: string): Promise<BenefitResponse | null>;
	countGrantedGrantsForBenefit(benefit_id: string): Promise<number>;
	revokeUngrantedGrantsForBenefit(benefit_id: string): Promise<number>;
	listBenefits(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			type?: BenefitResponse["type"];
			active?: boolean;
		},
	): Promise<AdapterList<BenefitListResponse>>;

	findProductBenefit(
		product_id: string,
		benefit_id: string,
	): Promise<{
		product_id: string;
		benefit_id: string;
		created_at: Date;
	} | null>;
	attachProductBenefit(
		product_id: string,
		benefit_id: string,
	): Promise<ProductBenefitResponse>;
	detachProductBenefit(
		product_id: string,
		benefit_id: string,
	): Promise<boolean>;
	listProductBenefits(
		product_id: string,
		limit?: number,
		starting_after?: string,
		ending_before?: string,
	): Promise<AdapterList<ProductBenefitListResponse>>;
	findBenefitsForProducts(product_ids: string[]): Promise<BenefitResponse[]>;
	/** Live benefit ids linked to the products of the subscription's current items, active or not. */
	findCarriedBenefitIds(subscription_id: string): Promise<string[]>;
	findSeatBenefits(
		subscription_id: string,
		seat_id?: string,
	): Promise<
		{ seat_id: string; customer_id: string; benefits: BenefitResponse[] }[]
	>;
	/** Takes a share lock on the benefit row; false when the benefit is deleted or missing. */
	shareLockLiveBenefit(benefit_id: string): Promise<boolean>;

	findBenefitGrantById(grant_id: string): Promise<BenefitGrantResponse | null>;
	listBenefitGrants(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			benefit_id?: string;
			customer_id?: string;
			subscription_id?: string;
			status?: BenefitGrantStatus;
		},
	): Promise<AdapterList<BenefitGrantListResponse>>;
	findBenefitGrantByScope(
		benefit_id: string,
		customer_id: string,
		subscription_id: string | null,
		payment_intent_id?: string | null,
	): Promise<BenefitGrantResponse | null>;
	findSeatBenefitGrant(
		benefit_id: string,
		subscription_seat_id: string,
	): Promise<BenefitGrantResponse | null>;
	findBenefitGrantsByPaymentIntent(
		payment_intent_id: string,
	): Promise<BenefitGrantResponse[]>;
	createBenefitGrant(grant: {
		benefit_id: string;
		customer_id: string;
		subscription_id?: string | null;
		payment_intent_id?: string | null;
		subscription_seat_id?: string | null;
		properties: BenefitGrantResponse["properties"];
		metadata?: Metadata | null;
	}): Promise<BenefitGrantResponse>;
	updateBenefitGrantStatusIfCurrent(
		grant_id: string,
		current_statuses: BenefitGrantStatus[],
		data: {
			status: BenefitGrantStatus;
			granted_at?: Date | null;
			revoked_at?: Date | null;
			expires_at?: Date | null;
			error?: string | null;
		},
	): Promise<BenefitGrantResponse | null>;
	findBenefitGrantsDueForExpiry(
		before: Date,
		limit: number,
	): Promise<BenefitGrantResponse[]>;
	findGrantedBenefitGrantsForScope(
		customer_id: string,
		subscription_id: string,
	): Promise<BenefitGrantResponse[]>;
	findGrantedSeatBenefitGrants(
		subscription_id: string,
	): Promise<BenefitGrantResponse[]>;
	findGrantedBenefitGrantsByCustomer(
		customer_id: string,
	): Promise<BenefitGrantResponse[]>;

	createBenefitFulfillment(input: {
		benefit_grant_id: string;
		provider: BenefitFulfillmentProvider;
		status?: BenefitFulfillmentStatus;
		external_ref?: string | null;
		metadata?: Metadata | null;
	}): Promise<BenefitFulfillmentResponse>;
	findBenefitFulfillmentByGrantAndProvider(
		benefit_grant_id: string,
		provider: BenefitFulfillmentProvider,
	): Promise<BenefitFulfillmentResponse | null>;
	findBenefitFulfillmentsByGrant(
		benefit_grant_id: string,
	): Promise<BenefitFulfillmentResponse[]>;
	findBenefitFulfillmentsByCustomer(
		customer_id: string,
	): Promise<BenefitFulfillmentResponse[]>;
	findBenefitFulfillmentsByGrants(
		benefit_grant_ids: string[],
	): Promise<BenefitFulfillmentResponse[]>;
	findStalePendingBenefitFulfillments(
		stale_before: Date,
		limit: number,
	): Promise<BenefitFulfillmentResponse[]>;
	findStaleRetriableFailedBenefitFulfillments(
		stale_before: Date,
		max_attempts: number,
		limit: number,
	): Promise<BenefitFulfillmentResponse[]>;
	updateBenefitFulfillmentStatusIfCurrent(
		fulfillment_id: string,
		current_statuses: BenefitFulfillmentStatus[],
		patch: {
			status: BenefitFulfillmentStatus;
			external_ref?: string | null;
			attempts?: number;
			last_error?: string | null;
			metadata?: Metadata | null;
		},
		expectedAttempts?: number,
	): Promise<BenefitFulfillmentResponse | null>;

	upsertBenefitOauthLink(input: {
		customer_id: string;
		provider: BenefitOauthProvider;
		external_id: string;
		external_username?: string | null;
		access_token?: string | null;
		refresh_token?: string | null;
		scopes?: string | null;
		expires_at?: Date | null;
		metadata?: Metadata | null;
	}): Promise<BenefitOauthLinkResponse>;
	findBenefitOauthLink(
		customer_id: string,
		provider: BenefitOauthProvider,
	): Promise<BenefitOauthLinkResponse | null>;
	findBenefitOauthLinkProviders(
		customer_id: string,
	): Promise<BenefitOauthProvider[]>;

	createBenefitFile(input: {
		benefit_id: string;
		storage_key: string;
		filename: string;
		size: number;
		content_type?: string | null;
		checksum?: string | null;
		metadata?: Metadata | null;
	}): Promise<BenefitFileResponse>;
	findBenefitFilesByBenefit(benefit_id: string): Promise<BenefitFileResponse[]>;
	listBenefitFiles(
		benefit_id: string,
		limit?: number,
		starting_after?: string,
		ending_before?: string,
	): Promise<AdapterList<BenefitFileListResponse>>;
	findBenefitFilesByBenefits(
		benefit_ids: string[],
	): Promise<BenefitFileResponse[]>;
	findBenefitFileById(
		benefit_file_id: string,
	): Promise<(BenefitFileResponse & { storage_key: string }) | null>;
	deleteBenefitFile(benefit_file_id: string): Promise<boolean>;

	createLicenseKey(input: {
		benefit_grant_id: string;
		customer_id: string;
		key: string;
		display_key: string;
		limit_activations?: number | null;
		limit_usage?: number | null;
		expires_at?: Date | null;
		metadata?: Metadata | null;
	}): Promise<LicenseKeyResponse>;
	findLicenseKeyById(
		license_key_id: string,
	): Promise<LicenseKeyResponse | null>;
	findLicenseKeyByKey(key: string): Promise<LicenseKeyResponse | null>;
	sealLegacyLicenseKeys(): Promise<number>;
	lockLicenseKey(license_key_id: string): Promise<LicenseKeyResponse | null>;
	findLicenseKeysByGrant(
		benefit_grant_id: string,
	): Promise<LicenseKeyResponse[]>;
	findLicenseKeysByGrants(
		benefit_grant_ids: string[],
	): Promise<LicenseKeyResponse[]>;
	updateLicenseKeyStatusIfCurrent(
		license_key_id: string,
		current_statuses: LicenseKeyStatus[],
		status: LicenseKeyStatus,
	): Promise<LicenseKeyResponse | null>;
	revokeLicenseKeyForGrant(
		license_key_id: string,
	): Promise<LicenseKeyResponse | null>;
	reactivateLicenseKeyRevokedByGrant(
		license_key_id: string,
	): Promise<LicenseKeyResponse | null>;
	updateLicenseKey(
		license_key_id: string,
		input: {
			limit_activations?: number | null;
			limit_usage?: number | null;
			expires_at?: number | null;
		},
	): Promise<LicenseKeyResponse | null>;
	incrementLicenseKeyUsage(
		license_key_id: string,
		amount: number,
	): Promise<LicenseKeyResponse | null>;
	recordLicenseKeyValidation(
		license_key_id: string,
	): Promise<LicenseKeyResponse | null>;
	findLicenseKeyActivationByLabel(
		license_key_id: string,
		label: string,
	): Promise<LicenseKeyActivationResponse | null>;
	countLicenseKeyActivations(license_key_id: string): Promise<number>;
	createLicenseKeyActivation(input: {
		license_key_id: string;
		label: string;
	}): Promise<LicenseKeyActivationResponse>;
	listLicenseKeyActivations(
		license_key_id: string,
		limit?: number,
		starting_after?: string,
		ending_before?: string,
	): Promise<AdapterList<LicenseKeyActivationListResponse>>;
	deleteLicenseKeyActivation(
		license_key_id: string,
		activation_id: string,
	): Promise<boolean>;
	listLicenseKeys(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			customer_id?: string;
			status?: LicenseKeyStatus;
		},
	): Promise<AdapterList<LicenseKeyListResponse>>;

	createMeter(input: MeterCreate): Promise<MeterResponse>;
	findMeterById(meter_id: string): Promise<MeterResponse | null>;
	findMeterBySlug(slug: string): Promise<MeterResponse | null>;
	findMetersBySlugs(slugs: string[]): Promise<MeterResponse[]>;
	updateMeter(meter_id: string, input: MeterUpdate): Promise<MeterResponse>;
	rebuildMeterUsageRollups(
		meter_id: string,
		customer_id?: string,
		mark_ready?: boolean,
	): Promise<MeterRollupRebuild | null>;
	listMeters(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: { active?: boolean; event_name?: string },
		order?: ListOrder,
	): Promise<AdapterList<MeterListResponse>>;
	createUsageEvent(
		input: UsageEventCreate,
		options?: UsageWriteOptions,
	): Promise<UsageEventResponse>;
	findUsageEventById(event_id: string): Promise<UsageEventResponse | null>;
	/** Null when no such event exists; an event canceled before is returned unchanged. */
	cancelUsageEvent(event_id: string): Promise<UsageEventResponse | null>;
	findUsageEventByIdempotencyKey(
		customer_id: string,
		event_name: string,
		idempotency_key: string,
	): Promise<UsageEventResponse | null>;
	listUsageEvents(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			customer_id?: string;
			external_customer_id?: string;
			event_name?: string;
			timestamp_gte?: Date;
			timestamp_lte?: Date;
		},
		order?: ListOrder,
	): Promise<AdapterList<UsageEventListResponse>>;
	getMeterUsage(
		meter_id: string,
		customer_id: string,
		period_start: Date,
		period_end: Date,
	): Promise<MeterUsageResponse>;
	getMeterUsages(
		customer_id: string,
		periods: { meter_id: string; period_start: Date; period_end: Date }[],
	): Promise<({ meter: MeterResponse; usage: MeterUsageResponse } | null)[]>;
	findMeterCreditBalances(
		customer_id: string,
		meter_ids: string[],
		at: Date,
	): Promise<{ meter_id: string; available: number }[]>;
	findMeterCreditsByGrants(
		benefit_grant_ids: string[],
		at: Date,
	): Promise<
		{
			grant_id: string;
			meter_id: string;
			remaining: number;
			expires_at: Date | null;
		}[]
	>;
	consumeMeterCredits(
		customer_id: string,
		meter_id: string,
		invoice_id: string,
		requested: number,
		period_end: Date,
	): Promise<number>;
	restoreMeterCreditsForGrant(benefit_grant_id: string): Promise<number | null>;
	revokeMeterCreditsForGrant(benefit_grant_id: string): Promise<number>;
	insertCustomerMeterCredit(input: {
		customer_id: string;
		meter_id: string;
		amount: number;
		benefit_grant_id?: string | null;
		description?: string | null;
		expires_in_days?: number | null;
	}): Promise<{ id: string }>;
	findMeterCreditsDueForExpiry(
		before: Date,
		limit: number,
		after?: { expiry_due_at: Date; id: string },
	): Promise<{ credit_id: string; expiry_due_at: Date; id: string }[]>;
	expireMeterCredit(
		credit_id: string,
	): Promise<{ customer_id: string; expired: number } | null>;

	createPaymentMethod(
		method: PaymentMethodRecordInput,
	): Promise<PaymentMethodResponse>;
	findPaymentMethodById(
		method_id: string,
	): Promise<PaymentMethodResponse | null>;
	findPaymentMethodPayer(method_id: string): Promise<{
		id: string;
		customer_id: string | null;
		provider: string;
		payer: PayerIdentifier | null;
	} | null>;
	findPaymentMethodByCustomerPayer(
		customer_id: string,
		payer: PayerIdentifier,
	): Promise<PaymentMethodResponse | null>;
	updatePaymentMethod(
		method_id: string,
		data: PaymentMethodUpdateRequest,
	): Promise<PaymentMethodResponse>;
	attachPaymentMethod(
		method_id: string,
		data: PaymentMethodAttachRequest,
	): Promise<PaymentMethodResponse>;
	detachPaymentMethod(
		method_id: string,
		customer_id: string,
	): Promise<PaymentMethodResponse>;
	deletePaymentMethod(method_id: string): Promise<{
		id: string;
		object: "payment_method";
		deleted: true;
	}>;
	listPaymentMethods(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			customer_id?: string;
			provider?: string;
		},
	): Promise<AdapterList<PaymentMethodListResponse>>;
	findPaymentMethodsByCustomer(
		customer_id: string,
	): Promise<PaymentMethodResponse[]>;
	updatePaymentMethodLastUsed(
		method_id: string,
	): Promise<PaymentMethodResponse>;

	createProduct(product: ProductCreateRequest): Promise<ProductResponse>;
	findProductById(product_id: string): Promise<ProductResponse | null>;
	findProductByName(name: string): Promise<ProductResponse | null>;
	updateProduct(
		product_id: string,
		data: ProductUpdateRequest,
	): Promise<ProductResponse>;
	deleteProduct(product_id: string): Promise<ProductDeleteResponse>;
	listProducts(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: { active?: boolean },
		order?: ListOrder,
	): Promise<AdapterList<ProductListResponse>>;
	findActiveProducts(): Promise<ProductResponse[]>;

	createSubscription(
		subscription: SubscriptionCreateInput,
	): Promise<SubscriptionResponse>;
	findSubscriptionById(
		subscription_id: string,
	): Promise<SubscriptionResponse | null>;
	lockSubscription(subscription_id: string): Promise<SubscriptionStatus | null>;
	updateSubscription(
		subscription_id: string,
		data: SubscriptionUpdateRequest,
	): Promise<SubscriptionResponse>;
	cancelSubscription(
		subscription_id: string,
		data?: Omit<SubscriptionCancelRequest, "refund"> & {
			refund?: boolean;
			/** Ends the subscription at its current period end and keeps the requested `canceled_at`. */
			end_at_period_end?: boolean;
			/** Defers the final invoice of a subscription that bills usage until the finalization grace after its end. */
			defer_final_invoice?: boolean;
		},
		writer?: { apiVersion: string; requestId?: string | null },
	): Promise<
		| (SubscriptionCancelResponse & {
				balance_effects: CustomerBalanceEffectsInput | null;
		  })
		| null
	>;
	/** Null when the subscription is no longer ACTIVE. */
	pauseSubscription(
		subscription_id: string,
		data?: Pick<SubscriptionPauseRequest, "resumes_at">,
	): Promise<SubscriptionResponse | null>;
	resumeSubscription(
		subscription_id: string,
		data?: SubscriptionResumeRequest,
	): Promise<SubscriptionResumeResult | null>;
	listSubscriptions(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			customer_id?: string;
			status?: OneOrMany<SubscriptionStatus>;
		},
		order?: ListOrder,
	): Promise<AdapterList<SubscriptionListResponse>>;
	findSubscriptionsByCustomer(
		customer_id: string,
		status?: SubscriptionStatus,
	): Promise<SubscriptionResponse[]>;
	findSubscriptionPeriodsByIds(subscription_ids: string[]): Promise<
		{
			id: string;
			status: SubscriptionStatus;
			current_period_end: number;
			cancel_at_period_end: boolean;
		}[]
	>;
	findSubscriptionsByPaymentMethod(
		payment_method_id: string,
		status?: SubscriptionStatus,
	): Promise<SubscriptionResponse[]>;
	/** A canceled subscription's pending final invoice time, else its period end plus the finalization grace when it bills usage and does not cancel at period end; null when there is nothing to run. */
	findSubscriptionRenewalDueAt(subscription_id: string): Promise<Date | null>;
	findSubscriptionsDueForRenewal(
		before: Date,
		page?: SweepPage,
	): Promise<SubscriptionResponse[]>;
	findSubscriptionsDueForFinalInvoice(
		before: Date,
		page?: SweepPage,
	): Promise<{ id: string; current_period_end: number }[]>;
	/** Licensed amount, after discount and tax, of the next period invoice; metered usage is not included. */
	estimateSubscriptionRenewalAmount(subscription_id: string): Promise<number>;
	findSubscriptionUsageInvoiceDue(
		subscription_id: string,
	): Promise<{ due_at: Date; period_end: Date } | null>;
	findSubscriptionsDueForUsageInvoice(
		before: Date,
		page?: SweepPage,
	): Promise<{ id: string; current_period_end: number }[]>;
	findSubscriptionsWithExpiringTrials(
		before: Date,
		page?: SweepPage,
	): Promise<SubscriptionResponse[]>;
	findPausedSubscriptionsToResume(
		before: Date,
	): Promise<SubscriptionResponse[]>;
	findIncompleteSubscriptionsToExpire(
		startedBefore: Date,
		limit: number,
	): Promise<string[]>;
	findPendingSubscriptionInvoices(
		subscription_id: string,
	): Promise<InvoiceResponse[]>;
	findHeldSubscriptionCollection(
		subscription_id: string,
		before: Date,
	): Promise<{
		due_drafts: InvoiceResponse[];
		open_charges: InvoiceResponse[];
	}>;
	findSubscriptionsDueForDunning(
		limit: number,
		config?: ResolvedDunningConfig,
	): Promise<
		{
			subscription_id: string;
			invoice_id: string;
			attempt_count: number;
			next_payment_attempt: Date | null;
			dunning: DunningOverride | null;
		}[]
	>;
	updateSubscriptionStatus(
		subscription_id: string,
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
		expected_prior_statuses: SubscriptionStatus[],
	): Promise<SubscriptionResponse | null>;

	advanceSubscriptionPeriod(
		subscriptionId: string,
		options?: {
			expectedStatuses?: SubscriptionStatus[];
			newStatus?: SubscriptionStatus;
			/** Unix seconds; a period that no longer ends here is left alone (null). */
			expectedPeriodEnd?: number;
		},
	): Promise<{
		current_period_start: number;
		current_period_end: number;
		ended_period: { start: Date; end: Date };
	} | null>;

	createSubscriptionItem(
		item: SubscriptionItemCreateRequest,
	): Promise<SubscriptionItemsResponse>;
	findSubscriptionItemById(
		item_id: string,
	): Promise<SubscriptionItemsResponse | null>;
	updateSubscriptionItem(
		item_id: string,
		data: SubscriptionItemUpdateRequest,
	): Promise<SubscriptionItemsResponse>;
	deleteSubscriptionItem(
		item_id: string,
		proration_behavior?: string,
	): Promise<SubscriptionItemDeleteResponse>;
	listSubscriptionItems(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			subscription_id?: string;
			price_id?: string;
		},
	): Promise<AdapterList<SubscriptionItemListResponse>>;
	findSubscriptionItemsBySubscription(
		subscription_id: string,
	): Promise<SubscriptionItemsResponse[]>;

	countAssignedSubscriptionSeats(subscription_item_id: string): Promise<number>;
	assignSubscriptionSeat(input: {
		subscription_item_id: string;
		external_seat_id: string;
		customer_id?: string | null;
		metadata?: Metadata;
	}): Promise<SubscriptionSeatResponse>;
	findSubscriptionSeatById(
		seat_id: string,
	): Promise<SubscriptionSeatResponse | null>;
	revokeSubscriptionSeat(
		seat_id: string,
	): Promise<SubscriptionSeatResponse | null>;
	listSubscriptionSeats(
		subscription_item_id: string,
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: { status?: "ASSIGNED" | "REVOKED" },
	): Promise<AdapterList<SubscriptionSeatListResponse>>;

	findEntitlementOverride(
		subscription_id: string,
		key: string,
	): Promise<EntitlementOverrideResponse | null>;
	listEntitlementOverridesBySubscription(
		subscription_id: string,
	): Promise<EntitlementOverrideResponse[]>;
	findEntitlementOverridesByCustomer(
		customer_id: string,
	): Promise<EntitlementOverrideResponse[]>;
	createEntitlementOverride(input: {
		subscription_id: string;
		customer_id: string;
		key: string;
		limit: number;
	}): Promise<EntitlementOverrideResponse>;
	updateEntitlementOverrideLimit(
		override_id: string,
		limit: number,
	): Promise<EntitlementOverrideResponse | null>;
	deleteEntitlementOverride(override_id: string): Promise<boolean>;

	createSubscriptionSchedule(schedule: {
		subscription_id: string;
		customer_id: string;
		current?: SubscriptionSchedulePhasePlan;
		phases: SubscriptionSchedulePhasePlan[];
		metadata?: Metadata;
	}): Promise<SubscriptionScheduleResponse>;
	findSubscriptionScheduleById(
		schedule_id: string,
	): Promise<SubscriptionScheduleResponse | null>;
	findPendingSubscriptionSchedule(
		subscription_id: string,
	): Promise<SubscriptionScheduleResponse | null>;
	findPendingSubscriptionPhases(subscription_ids: string[]): Promise<
		{
			id: string;
			start_date: number;
			items: SubscriptionScheduleResponse["phases"][number]["items"];
		}[]
	>;
	listSubscriptionSchedules(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			subscription_id?: string;
			customer_id?: string;
			status?: SubscriptionScheduleStatus;
		},
	): Promise<AdapterList<SubscriptionScheduleListResponse>>;
	cancelSubscriptionSchedule(
		schedule_id: string,
	): Promise<SubscriptionScheduleResponse | null>;
	updateSubscriptionSchedulePhases(
		schedule_id: string,
		phases: SubscriptionSchedulePhasePlan[],
	): Promise<{
		schedule: SubscriptionScheduleResponse;
		previous: SubscriptionScheduleResponse;
	} | null>;
	applyDueSubscriptionSchedule(
		subscription_id: string,
		boundary: Date,
	): Promise<SubscriptionScheduleTransition | null>;

	createTransaction(transaction: {
		customer_id: string;
		payment_intent_id: string;
		amount: number;
		currency: Currency;
		type: Transaction;
		status: TransactionStatus;
		provider: string;
		provider_reference: string;
		provider_metadata?: ProviderMetadata;
		description?: string;
		metadata?: Metadata;
	}): Promise<TransactionResponse>;
	findTransactionById(
		transaction_id: string,
	): Promise<TransactionResponse | null>;
	findTransactionByProviderReference(
		input: ProviderReference,
	): Promise<TransactionResponse | null>;
	listTransactions(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			customer_id?: string;
			status?: OneOrMany<TransactionStatus>;
			type?: OneOrMany<Transaction>;
		},
		order?: ListOrder,
	): Promise<AdapterList<TransactionListResponse>>;
	findTransactionsByCustomer(
		customer_id: string,
	): Promise<TransactionResponse[]>;
	findTransactionsByPaymentIntent(
		payment_intent_id: string,
	): Promise<TransactionResponse[]>;
	updateTransactionStatusIfCurrent(
		transaction_id: string,
		currentStatuses: TransactionStatus[],
		data: {
			status: TransactionStatus;
			provider_metadata?: ProviderMetadata;
		},
	): Promise<TransactionResponse | null>;

	replaceTransactionProviderReference(
		transaction_id: string,
		current_reference: string,
		reference: string,
	): Promise<TransactionResponse | null>;

	createPaymentReceipt(
		data: PaymentReceiptInsert,
	): Promise<PaymentReceiptRecord>;
	recordPushPromptReceipt(
		data: PaymentReceiptInsert & {
			payment_intent_id: string;
			settled_at?: Date;
		},
	): Promise<PaymentReceiptRecord>;
	findPaymentReceiptById(
		receipt_id: string,
	): Promise<PaymentReceiptRecord | null>;
	findPaymentReceiptByProviderTransactionId(
		provider: string,
		network: string,
		provider_transaction_id: string,
	): Promise<PaymentReceiptRecord | null>;
	findSettledReceiptForPaymentIntent(
		payment_intent_id: string,
	): Promise<PaymentReceiptRecord | null>;
	createPaymentAttempt(
		data: PaymentAttemptInsert,
		options?: { window?: AttemptWindowMs },
	): Promise<PaymentAttemptRecord>;
	findPaymentAttempt(attempt_id: string): Promise<PaymentAttemptRecord | null>;
	findDuePaymentAttemptChecks(
		now: Date,
		limit: number,
	): Promise<PaymentAttemptRecord[]>;
	findPaymentAttemptByProviderReference(
		provider: string,
		provider_reference: string,
	): Promise<PaymentAttemptRecord | null>;
	listPaymentAttemptsForIntent(
		payment_intent_id: string,
	): Promise<PaymentAttemptRecord[]>;
	listPaymentAttemptsForIntents(
		payment_intent_ids: readonly string[],
	): Promise<Map<string, PaymentAttemptRecord[]>>;
	lockPaymentAttemptsForIntent(
		payment_intent_id: string,
	): Promise<PaymentAttemptRecord[]>;
	findLatestPaymentAttempts(
		payment_intent_ids: string[],
	): Promise<Map<string, PaymentAttemptRecord>>;
	createPaymentAttemptMatchKey(
		data: PaymentAttemptMatchKeyInsert,
	): Promise<PaymentAttemptMatchKeyRecord>;
	findHeldPaymentAttemptMatchKey(
		provider: string,
		network: string,
		match_key: string,
	): Promise<PaymentAttemptMatchKeyRecord | null>;
	listPaymentAttemptMatchKeysForAttempt(
		attempt_id: string,
	): Promise<PaymentAttemptMatchKeyRecord[]>;
	listReservedPaymentAttemptMatchKeysForGroup(
		group_id: string,
	): Promise<PaymentAttemptMatchKeyRecord[]>;
	listPaymentAttemptMatchKeysForGroup(
		group_id: string,
	): Promise<PaymentAttemptMatchKeyRecord[]>;
	releasePaymentAttemptMatchKeys(
		attempt_id: string,
		release: { released_at: Date; quarantine_until: Date },
	): Promise<number>;
	releasePaymentAttemptMatchKeyById(
		id: string,
		release: { released_at: Date; quarantine_until: Date },
	): Promise<number>;
	freePaymentAttemptMatchKeys(group_id: string, now: Date): Promise<number>;
	freeExpiredQuarantinedMatchKeys(now: Date): Promise<number>;
	lockPaymentReservationGroup(
		group: PaymentReservationGroupKey,
	): Promise<PaymentReservationGroupRecord>;
	findPaymentIntentLatestAttemptId(
		payment_intent_id: string,
	): Promise<string | null>;
	setPaymentIntentLatestAttempt(
		payment_intent_id: string,
		attempt_id: string,
	): Promise<void>;
	addPaymentIntentAmountReceived(
		payment_intent_id: string,
		delta: number,
	): Promise<number>;
	findPaymentInstanceState(): Promise<PaymentInstanceStateRecord | null>;
	stampPaymentInstanceMode(
		mode: PaymentInstanceStateRecord["mode"],
	): Promise<PaymentInstanceStateRecord>;
	holdsPaymentsOffTestClock(): Promise<boolean>;
	holdsProviderRecords(provider: string): Promise<boolean>;
	hasRecentProviderAttempts(
		filter: { except: readonly { provider: string; network: string }[] },
		since: Date,
	): Promise<boolean>;
	findProviderNetworkAccount(
		provider: string,
		network: string,
	): Promise<ProviderNetworkAccountRecord | null>;
	listProviderNetworkAccounts(): Promise<ProviderNetworkAccountRecord[]>;
	pinProviderNetworkAccount(input: {
		provider: string;
		network: string;
		account: string;
		accepted_by?: string | null;
	}): Promise<ProviderNetworkAccountRecord>;
	createOperatorApproval(
		input: OperatorApprovalInsert,
	): Promise<OperatorApprovalRecord>;
	findOperatorApprovalById(
		approvalId: string,
	): Promise<OperatorApprovalRecord | null>;
	lockOperatorApproval(
		approvalId: string,
	): Promise<OperatorApprovalRecord | null>;
	listOperatorApprovals(
		limit?: number,
		startingAfter?: string,
		endingBefore?: string,
		where?: {
			status?: OperatorApprovalStatus;
			object_type?: string;
			object_id?: string;
		},
	): Promise<{
		object: "list";
		data: OperatorApprovalRecord[];
		has_more: boolean;
	}>;
	updateOperatorApproval(
		approvalId: string,
		patch: OperatorApprovalUpdate,
	): Promise<OperatorApprovalRecord | null>;
	saveX402Payment(input: X402PaymentSave): Promise<X402PaymentSaved>;
	findX402PaymentById(paymentId: string): Promise<X402PaymentRecord | null>;
	findX402PaymentByAuthorization(
		key: X402AuthorizationKey,
	): Promise<X402PaymentRecord | null>;
	findX402PaymentByAttempt(
		attemptId: string,
	): Promise<X402PaymentRecord | null>;
	findLapsedX402Payments(
		asOf: Date,
		page: SweepPage,
	): Promise<X402LapsedPayment[]>;
	lockX402PaymentByIntent(
		paymentIntentId: string,
	): Promise<X402PaymentRecord | null>;
	moveX402Payment(
		paymentId: string,
		event: X402PaymentEvent,
		patch?: X402PaymentPatch,
		claim?: { claimed_until: Date },
	): Promise<X402PaymentRecord | null>;
	keepX402Payment(
		paymentId: string,
		keptAt: Date,
	): Promise<X402PaymentRecord | null>;
	claimX402Payment(
		paymentId: string,
		claim: { now: Date; until: Date },
	): Promise<X402PaymentRecord | null>;
	describeX402Payments(
		payments: readonly X402PaymentRecord[],
	): Promise<X402PaymentResponse[]>;
	listX402Payments(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: { status?: X402PaymentState },
	): Promise<AdapterList<X402PaymentListResponse>>;
	updatePaymentAttemptStatusIfCurrent(
		attempt_id: string,
		current_statuses: PaymentAttemptStatus[],
		data: PaymentAttemptStatusChange,
	): Promise<PaymentAttemptRecord | null>;
	extendLivePayerTransferAttemptsForNetwork(
		provider: string,
		network: string,
		durationMs: number,
		createdBefore: Date,
	): Promise<PaymentAttemptRecord[]>;
	extendAttemptWatchUntil(
		attempt_id: string,
		minWatchUntil: Date,
	): Promise<PaymentAttemptRecord | null>;
	updatePaymentReceipt(
		receipt_id: string,
		data: {
			amount?: number;
			matched_invoice_id?: string | null;
			payment_intent_id?: string | null;
			transaction_record_id?: string | null;
			raw?: UnknownRecord;
			payer_phone_number?: string | null;
			normalized_payer_phone_number?: string | null;
			payer_is_masked?: boolean;
			payer_first_name?: string | null;
			payer_middle_name?: string | null;
			payer_last_name?: string | null;
			settled_at?: Date;
			settled_amount?: number;
			status?: PaymentReceiptStatus;
			review_reason?: string | null;
		},
	): Promise<PaymentReceiptRecord>;
	lockPaymentReceiptByProviderTransactionId(
		provider: string,
		network: string,
		provider_transaction_id: string,
	): Promise<PaymentReceiptRecord | null>;
	updatePaymentReceiptUnderLock(
		receipt_id: string,
		change: (current: PaymentReceiptRecord) => {
			amount?: number;
			raw: UnknownRecord;
			payer_phone_number?: string | null;
			normalized_payer_phone_number?: string | null;
			payer_is_masked?: boolean;
			payer_first_name?: string | null;
			payer_middle_name?: string | null;
			payer_last_name?: string | null;
		} | null,
	): Promise<PaymentReceiptRecord | null>;
	findUnclaimedPaymentReceipts(query: {
		provider: string;
		payment_reference: string;
		amount: number;
		recorded_from: number;
		recorded_to: number;
	}): Promise<PaymentReceiptRecord[]>;
	findPaymentReceiptsByReference(query: {
		provider: string;
		payment_reference: string;
		amount: number;
		recorded_from: number;
		recorded_to: number;
	}): Promise<PaymentReceiptRecord[]>;
	claimPaymentReceipt(
		receipt_id: string,
		payment_intent_id: string,
		settled_at?: Date,
	): Promise<PaymentReceiptRecord | null>;
	reviewPaymentReceipt(
		receipt_id: string,
		reason: PaymentReceiptReviewReason,
	): Promise<PaymentReceiptRecord | null>;
	listPaymentReceiptsInReview(query: {
		provider: string;
		network: string;
		review_reason: PaymentReceiptReviewReason;
		limit: number;
	}): Promise<PaymentReceiptRecord[]>;
	listUnverifiedPaymentReceipts(query: {
		provider: string;
		network: string;
		limit: number;
	}): Promise<PaymentReceiptRecord[]>;
	flagSettledPaymentReceiptNeedsReview(
		receipt_id: string,
		reason: PaymentReceiptReviewReason,
	): Promise<PaymentReceiptRecord | null>;

	createAgentQuote(data: {
		agent_identity_id: string;
		authorization_policy_id: string;
		customer_id: string;
		mode: CheckoutSessionMode;
		currency: Currency;
		provider: string;
		total_amount: number;
		approval_required: boolean;
		line_items: AgentLineItemSnapshot[];
		expires_at: number;
		metadata?: Metadata;
	}): Promise<AgentQuoteRecord>;
	findAgentQuoteById(quote_id: string): Promise<AgentQuoteRecord | null>;
	acceptOpenAgentQuote(quote_id: string): Promise<AgentQuoteRecord | null>;
	expireOpenAgentQuote(quote_id: string): Promise<AgentQuoteRecord | null>;
	cancelOpenAgentQuote(quote_id: string): Promise<AgentQuoteRecord | null>;
	listAgentQuotes(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			agent_identity_id?: string;
			customer_id?: string;
			status?: AgentQuoteStatus;
		},
	): Promise<AdapterList<AgentQuoteListResponse>>;

	createAgentOrder(data: {
		quote_id: string;
		agent_identity_id: string;
		authorization_policy_id: string;
		customer_id: string;
		mode: CheckoutSessionMode;
		currency: Currency;
		provider: string;
		total_amount: number;
		approval_required: boolean;
		status: AgentOrderStatus;
		required_approvals: number;
		approval_expires_at: number;
		approved_at?: number | null;
		approved_by_type?: "human" | null;
		approved_by_id?: string | null;
		line_items: AgentLineItemSnapshot[];
		metadata?: Metadata;
	}): Promise<AgentOrderRecord>;
	findAgentOrderById(order_id: string): Promise<AgentOrderRecord | null>;
	findAgentOrderByQuoteId(quote_id: string): Promise<AgentOrderRecord | null>;
	findAgentOrderByCheckoutSessionId(
		checkout_session_id: string,
	): Promise<AgentOrderRecord | null>;
	updateAgentOrder(
		order_id: string,
		data: {
			status?: AgentOrderStatus;
			approved_at?: number | null;
			approved_by_type?: "human" | null;
			approved_by_id?: string | null;
			approval_count?: number;
			rejected_at?: number | null;
			rejected_by_type?: "human" | null;
			rejected_by_id?: string | null;
			rejection_reason?: string | null;
			checkout_session_id?: string | null;
			payment_intent_id?: string | null;
			invoice_id?: string | null;
			metadata?: Metadata;
		},
	): Promise<AgentOrderRecord>;
	findAgentOrdersPastApprovalDeadline(
		before: Date,
		limit: number,
		statuses: AgentOrderStatus[],
	): Promise<AgentOrderRecord[]>;
	updateAgentOrderIfStatus(
		order_id: string,
		expected_statuses: AgentOrderStatus[],
		data: {
			status?: AgentOrderStatus;
			approved_at?: number | null;
			approved_by_type?: "human" | null;
			approved_by_id?: string | null;
			approval_count?: number;
			rejected_at?: number | null;
			rejected_by_type?: "human" | null;
			rejected_by_id?: string | null;
			rejection_reason?: string | null;
			checkout_session_id?: string | null;
			payment_intent_id?: string | null;
			invoice_id?: string | null;
			metadata?: Metadata;
		},
		conditions?: {
			approval_expires_after?: number;
		},
	): Promise<AgentOrderRecord | null>;
	listAgentOrders(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			agent_identity_id?: string;
			customer_id?: string;
			status?: AgentOrderStatus;
		},
	): Promise<AdapterList<AgentOrderListResponse>>;
	createAgentOrderApproval(data: {
		agent_order_id: string;
		approved_by_type: "human";
		approved_by_id: string;
		metadata?: Metadata;
	}): Promise<AgentOrderApprovalResponse>;
	findAgentOrderApprovalByApprover(
		order_id: string,
		approved_by_id: string,
	): Promise<AgentOrderApprovalResponse | null>;
	countAgentOrderApprovals(order_id: string): Promise<number>;
	listAgentOrderApprovals(
		order_id: string,
		limit?: number,
		starting_after?: string,
		ending_before?: string,
	): Promise<AdapterList<AgentOrderApprovalListResponse>>;

	createUsageRecord(
		record: UsageRecordCreateRequest,
		options?: UsageWriteOptions,
	): Promise<UsageRecordResponse>;

	createUsageAlert(input: UsageAlertCreateRequest): Promise<UsageAlertResponse>;
	findUsageAlertById(alert_id: string): Promise<UsageAlertResponse | null>;
	updateUsageAlert(
		alert_id: string,
		input: UsageAlertUpdateRequest,
	): Promise<UsageAlertResponse | null>;
	listUsageAlerts(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			customer_id?: string;
			meter_id?: string;
			subscription_item_id?: string;
		},
	): Promise<AdapterList<UsageAlertListResponse>>;
	deleteUsageAlert(alert_id: string): Promise<UsageAlertDeletedResponse | null>;
	/** Locks the target's usage alerts for the transaction and measures each in its current period, reusing `measured` evaluations. */
	evaluateUsageAlerts(
		target: UsageAlertTarget,
		measured?: UsageAlertEvaluation[],
	): Promise<UsageAlertEvaluation[]>;
	/** True when one of the target's usage alerts refuses usage past its limit. */
	hasUsageCap(target: UsageAlertTarget): Promise<boolean>;
	findUsageLimits(customer_id: string): Promise<CustomerStateUsageLimit[]>;

	recordLedgerFindings(
		findings: LedgerFindingInput[],
		options: { at: Date },
	): Promise<{ detected: LedgerFindingResponse[]; resolved: number }>;
	listLedgerFindings(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
	): Promise<AdapterList<LedgerFindingListResponse>>;

	findUsageRecordById(record_id: string): Promise<UsageRecordResponse | null>;
	findUsageRecordByIdempotencyKey(
		key: string,
	): Promise<UsageRecordResponse | null>;
	/** Null when no such record exists; a record canceled before is returned unchanged. */
	cancelUsageRecord(record_id: string): Promise<UsageRecordResponse | null>;
	listUsageRecords(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			subscription_id?: string;
			subscription_item_id?: string;
			recorded_at_gte?: number;
			recorded_at_lte?: number;
		},
	): Promise<AdapterList<UsageRecordListResponse>>;
	findUsageRecordsBySubscriptionItem(
		subscription_item_id: string,
		start_date?: Date,
		end_date?: Date,
	): Promise<UsageRecordResponse[]>;
	sumUsageBySubscriptionItem(
		subscription_item_id: string,
		start_date: Date,
		end_date: Date,
	): Promise<number>;

	createWebhookEndpoint(
		endpoint: WebhookEndpointCreateRequest & {
			secret_sealed: string;
		},
	): Promise<WebhookEndpointResponse>;
	findWebhookEndpointSigningState(
		endpoint_id: string,
	): Promise<WebhookEndpointSigningState | null>;
	findWebhookEndpointById(
		endpoint_id: string,
	): Promise<WebhookEndpointResponse | null>;
	findWebhookEndpointByUrl(
		url: string,
	): Promise<WebhookEndpointResponse | null>;
	updateWebhookEndpoint(
		endpoint_id: string,
		data: WebhookEndpointUpdateRequest,
	): Promise<WebhookEndpointResponse | null>;
	rotateWebhookEndpointSecret(
		endpoint_id: string,
		next: (current: WebhookEndpointSigningState) => {
			secret_sealed: string;
			previous_secret_sealed: string | null;
			previous_secret_expires_at: Date | null;
		},
	): Promise<{
		endpoint: WebhookEndpointResponse;
		signing: WebhookEndpointSigningState;
	} | null>;
	recordWebhookEndpointFailure(
		endpoint_id: string,
		now: Date,
	): Promise<{
		consecutive_failures: number;
		failing_since: Date;
		became_failing: boolean;
		endpoint: WebhookEndpointResponse;
	} | null>;
	resetWebhookEndpointFailures(endpoint_id: string): Promise<void>;
	throttleWebhookEndpoint(endpoint_id: string, until: Date): Promise<void>;
	disableWebhookEndpointIfActive(
		endpoint_id: string,
		reason: WebhookEndpointDisabledReason,
		at: Date,
	): Promise<WebhookEndpointResponse | null>;
	deleteWebhookEndpoint(
		endpoint_id: string,
	): Promise<WebhookEndpointDeleteResponse | null>;
	failQueuedWebhookDeliveries(
		endpoint_id: string,
		error: string,
	): Promise<number>;
	listWebhookEndpoints(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: { is_active?: boolean },
		order?: ListOrder,
	): Promise<AdapterList<WebhookEndpointListResponse>>;
	findActiveWebhookEndpoints(): Promise<WebhookEndpointResponse[]>;
	findWebhookEndpointsForEvent(
		event_type: string,
	): Promise<WebhookEndpointResponse[]>;

	createWebhookDelivery(delivery: {
		endpoint_id: string;
		event_id: string;
		url: string;
		payload: WebhookDeliveryResponse["payload"];
		headers?: Record<string, string>;
		trigger?: WebHookTrigger;
	}): Promise<WebhookDeliveryResponse>;
	createWebhookTestDelivery(
		endpoint: WebhookEndpointResponse,
		input: { api_version: string; request_id?: string },
	): Promise<WebhookDeliveryResponse>;
	findWebhookDeliveryById(
		delivery_id: string,
	): Promise<WebhookDeliveryResponse | null>;
	findWebhookDeliveryForSend(delivery_id: string): Promise<{
		delivery: WebhookDeliveryResponse;
		endpoint: WebhookEndpointSigningState | null;
	} | null>;
	listWebhookDeliveries(
		limit?: number,
		starting_after?: string,
		ending_before?: string,
		where?: {
			endpoint_id?: string;
			event_id?: string;
			status?: OneOrMany<WebHookStatus>;
		},
		order?: ListOrder,
	): Promise<AdapterList<WebhookDeliveryListResponse>>;
	findWebhookDeliveriesByEndpoint(
		endpoint_id: string,
	): Promise<WebhookDeliveryResponse[]>;
	findWebhookDeliveriesByEvent(
		event_id: string,
	): Promise<WebhookDeliveryResponse[]>;
	forEachPendingWebhookDeliveryPage(
		before: Date,
		limit: number,
		onPage: (page: WebhookDeliveryResponse[]) => Promise<void>,
	): Promise<void>;
	findStaleProcessingWebhookDeliveries(
		before: Date,
		limit: number,
	): Promise<WebhookDeliveryResponse[]>;
	createPluginHookDeliveries(
		eventId: string,
		entries: readonly { plugin_id: string; hook: string }[],
	): Promise<PluginHookDeliveryRecord[]>;
	findPendingHookDelivery(
		hook: string,
		owner: string,
	): Promise<PluginHookDeliveryRecord | null>;
	reserveUsageAlertDelivery(
		id: string,
		pluginId: string,
	): Promise<string | null>;
	settleUsageAlertDelivery(
		id: string,
		outcome: "complete" | "rejected" | { retryAt: Date | null },
	): Promise<void>;
	claimPluginHookDelivery(
		delivery: Pick<
			PluginHookDeliveryRecord,
			| "id"
			| "claimed_at"
			| "handoff_at"
			| "scheduled_for"
			| "created_at"
			| "hook"
		>,
	): Promise<boolean>;
	deferRenewalEmail(id: string, at: Date): Promise<void>;
	reserveRenewalEmail(id: string, keyed: boolean): Promise<boolean>;
	releaseRenewalEmail(id: string, permanentError?: string): Promise<void>;
	completePluginHookDelivery(
		id: string,
		reservedRenewal?: boolean,
	): Promise<void>;
	failPluginHookDelivery(id: string, error: string): Promise<void>;
	listPendingPluginHookDeliveries(page: {
		usageAlertsBefore?: Date;
		collectionBefore?: Date;
		benefitsBefore?: Date;
		after?: string;
		limit: number;
	}): Promise<PluginHookDeliveryRecord[]>;
	createProviderCallback(
		input: ProviderCallbackInsert,
	): Promise<{ id: string }>;
	updateProviderCallback(
		id: string,
		patch: ProviderCallbackPatch,
		options?: { fromOutcomes?: ProviderCallbackOutcome[] },
	): Promise<boolean>;
	findProviderCallbackById(
		id: string,
	): Promise<ProviderCallbackResponse | null>;
	listProviderCallbacks(
		limit: number | undefined,
		starting_after: string | undefined,
		ending_before: string | undefined,
		where?: {
			outcome?: ProviderCallbackOutcome;
			kind?: string;
			payment_intent_id?: string;
			provider_reference?: string;
			receipt_number?: string;
			refund_id?: string;
			created_gte?: Date;
			created_lt?: Date;
		},
	): Promise<{
		object: "list";
		data: ProviderCallbackResponse[];
		has_more: boolean;
	}>;
	listProviderCallbackFacts(where: {
		payment_intent_id?: string;
		provider_reference?: string;
		receipt_number?: string;
		refund_id?: string;
		created_gte?: Date;
	}): Promise<
		Array<{
			route: string;
			receivedAt: Date;
			facts: Record<string, string | number | boolean | null>;
		}>
	>;
	deleteProviderCallbacksBefore(before: Date, limit: number): Promise<number>;
	/** Compare-and-set on `expected_statuses` and, when given, `expected_attempts`; null on a lost race. */
	updateWebhookDeliveryStatusIfCurrent(
		delivery_id: string,
		expected_statuses: WebHookStatus[],
		data: {
			status: WebHookStatus;
			status_code?: number | null;
			response_body?: string | null;
			response_time_ms?: number | null;
			error?: string | null;
			headers?: Record<string, string>;
			attempts?: number;
			next_retry_at?: number | null;
			delivered_at?: number | null;
			url?: string;
		},
		expected_attempts?: number,
	): Promise<WebhookDeliveryResponse | null>;
	retryWebhookDelivery(delivery_id: string): Promise<WebhookDeliveryResponse>;
	/** Moves every listed delivery that is not being sent back to PENDING in one transaction and returns the ones it moved. */
	retryWebhookDeliveries(
		delivery_ids: string[],
	): Promise<WebhookDeliveryResponse[]>;
	redactWebhookDeliveryPayloads(
		before: Date,
		limit: number,
		now: Date,
	): Promise<number>;
	redactEventData(before: Date, limit: number, now: Date): Promise<number>;
	deleteExpiredWebhookDeliveries(before: Date, limit: number): Promise<number>;
	deleteExpiredPluginHookFailures(before: Date, limit: number): Promise<number>;
	purgeExpiredPayerAddresses(
		before: Date,
		limit: number,
		now: Date,
	): Promise<number>;

	createTestClock(input: {
		name: string;
		frozen_time: Date;
	}): Promise<TestClockResponse>;
	/** Excludes deleted clocks. */
	findTestClockById(id: string): Promise<TestClockResponse | null>;
	listTestClocks(input: {
		limit: number;
		starting_after?: string;
		ending_before?: string;
	}): Promise<{ data: TestClockResponse[]; has_more: boolean }>;
	countTestClockCustomers(id: string): Promise<number>;
	/** Compare-and-set on `status`; null when the clock is not in one of `from`. */
	transitionTestClock(
		id: string,
		from: TestClockStatus[],
		patch: {
			status: TestClockStatus;
			advance_target?: Date | null;
			failure?: TestClockFailure | null;
			frozen_time?: Date;
		},
	): Promise<TestClockResponse | null>;
	setTestClockTime(id: string, frozenTime: Date): Promise<void>;
	/** Also soft-deletes the clock's customers. */
	softDeleteTestClock(id: string): Promise<boolean>;
	cancelTestClockSubscription(
		subscription_id: string,
		ended_at: Date,
	): Promise<SubscriptionResponse | null>;
	pushTestClockOutcomes(
		id: string,
		outcomes: TestClockOutcome[],
	): Promise<TestClockResponse>;
	/** Removes and returns the first queued outcome of `kind` and `network`; each entry goes to exactly one caller. */
	takeTestClockOutcome(
		id: string,
		kind: TestClockOutcomeKind,
		network?: string,
	): Promise<TestClockOutcomeName | null>;
	/** `pushedAt` is the time the provider sent the prompt. */
	recordSimulatedResult(
		id: string,
		providerTransactionId: string,
		outcome: TestClockOutcomeName,
		pushedAt: Date,
	): Promise<void>;
	findSimulatedResult(
		id: string,
		providerTransactionId: string,
	): Promise<TestClockOutcomeName | null>;
	/** Earliest due event on the clock with time `<= notAfter`; `skip` drops events matching type, primary id and exact `at`. */
	findNextTestClockEvent(
		testClockId: string,
		notAfter: Date,
		skip?: ReadonlyArray<{
			type: TestClockDueEvent["type"];
			id: string;
			at: Date;
		}>,
		dunning?: ResolvedDunningConfig,
		leads?: ReminderLeadDays,
	): Promise<TestClockDueEvent | null>;
}
export type InfoContext = {
	appName: string;
	baseURL: string;
	tunnelURL: string;
	version: string;
};

export type RefundChannel = {
	provider: string;
	intentId: string;
	channel: string;
	refundable: boolean;
};

export type PaymentContext<Options extends SenlyOptions = SenlyOptions> =
	InfoContext & {
		options: Options;
		emailDeliveries?:
			| ((invoiceId: string) => Promise<InvoiceEmailDelivery[]>)
			| undefined;
		vatBasis?: VatBasis;
		adapter: DBAdapter<Options>;
		dunning: ResolvedDunningConfig;
		internalAdapter: InternalAdapter<Options>;
		secret: string;
		tables: SenlyDBSchema;
		logger: PublicLogger;
		internalQueues?: InternalQueues;
		smsSender?: SmsSender;
		paymentRegistry: ProviderRegistry;
		readRefundChannels: (
			receiptIds: readonly string[],
		) => Promise<ReadonlyMap<string, RefundChannel>>;
		networkDirectory: NetworkDirectory;
		x402Facilitator: X402Facilitator | null;
		/** Storage for FILE_DOWNLOADS benefit files. */
		storage?: StorageAdapter;
		runtimeEvents: SenlyRuntimeEvents;
		plugins: ResolvedSenlyPlugin[];
		pluginNamespaces: Record<string, SenlyPluginEndpointTree>;
		pluginApiNamespaces: Record<string, SenlyWrappedEndpointTree>;
		pluginServerNamespaces: Record<string, SenlyWrappedEndpointTree>;
		pluginSchemas: Record<string, SenlyPluginSchema>;
		pluginEvents: Record<string, SenlyPluginEvents>;
		pluginEndpoints: SenlyEndpointRegistry;
		queueConnection?: ConnectionOptions;
		close?: () => Promise<void>;
		tracing?: Tracing;
		serving?: ServingState;
	};

/** `requestId` is present once `requestIdMiddleware` has run for the request. */
export type PaymentRequestContext<Options extends SenlyOptions = SenlyOptions> =
	PaymentContext<Options> & { requestId?: string };

export type PaymentEndpointContext = Partial<
	InputContext<string, EndpointOptions> &
		EndpointContext<string, EndpointOptions>
> & {
	context: PaymentContext;
};

export type GenericEndpointContext<
	Options extends SenlyOptions = SenlyOptions,
> = EndpointContext<string, EndpointOptions> & {
	context: PaymentRequestContext<Options>;
};
