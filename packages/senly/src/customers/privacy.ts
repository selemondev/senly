import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	PaymentIntentStatus,
	PayoutStatus,
	RefundStatus,
} from "@senly/shared";

import { getCurrentAdapter, runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import { integerDecimalString } from "@/core/db/adapters/internal/adapter-shared";
import { refundResponse } from "@/core/db/adapters/internal/responses/billing";
import type { ModelMap } from "@/core/db/hooks";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import {
	removePayer,
	type ScrubOptions,
	scrubSensitiveText,
	scrubSensitiveValues,
} from "@/core/payments/payer-identifier";
import { isReversalFailureUnconfirmed } from "@/core/payments/refund-reversal-claim";
import { isRemovedX402Payer } from "@/core/payments/x402/payment-keys";
import type {
	CustomerAnonymizeResponse,
	CustomerExportResponse,
} from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	DbAgentOrder,
	DbAgentQuote,
	DbBenefitGrant,
	DbCheckoutSession,
	DbCreditNote,
	DbCustomer,
	DbCustomerBalanceTransaction,
	DbEvent,
	DbInvoice,
	DbLicenseKey,
	DbPaymentAttempt,
	DbPaymentIntent,
	DbPaymentMethod,
	DbPaymentReceipt,
	DbPaymentReceiptAllocation,
	DbPayout,
	DbProviderCallback,
	DbProviderEventRecord,
	DbRefund,
	DbRefundParty,
	DbSubscription,
	DbSubscriptionSchedule,
	DbTransaction,
	DbUsageAlert,
	DbVatBadDebtRelief,
	DbX402Payment,
	DbWebhookDelivery,
} from "@/core/types/db/schema/db";
import type { Metadata } from "@/core/utils/metadata";

const QUERY_CHUNK = 500;
const REMOVED_IDENTIFIER = "[removed]";
const ANONYMIZED_FIRST_NAME = "Anonymized";
const MIN_SUBSTRING_EXTERNAL_ID_LENGTH = 6;
const NUMERIC_OR_BOOLEAN_RE = /^(?:\d+|true|false|null)$/i;

const OPEN_INTENT_STATUSES: ReadonlySet<string> = new Set([
	PaymentIntentStatus.PROCESSING,
	PaymentIntentStatus.REQUIRES_ACTION,
]);

const LOCKABLE_INTENT_STATUSES: ReadonlySet<string> = new Set([
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.PROCESSING,
	PaymentIntentStatus.REQUIRES_ACTION,
]);

const LIVE_ATTEMPT_STATUSES: ReadonlySet<string> = new Set([
	"STARTED",
	"PENDING",
	"OUTCOME_UNKNOWN",
]);

const FINAL_RECEIPT_STATUSES: ReadonlySet<string> = new Set([
	"SETTLED",
	"IGNORED",
	"DROPPED",
]);

const OPEN_REFUND_STATUSES: ReadonlySet<string> = new Set([
	RefundStatus.PENDING,
	RefundStatus.PROCESSING,
]);

const OPEN_PAYOUT_STATUSES: ReadonlySet<string> = new Set([
	PayoutStatus.PENDING,
	PayoutStatus.PROCESSING,
]);

export interface CustomerPrivacyAuditContext {
	apiVersion: string;
	requestId?: string | null;
	ipAddress?: string | undefined;
	userAgent?: string | undefined;
	instanceSecret?: string | undefined;
}

const anonymizedEmailFor = (customerId: string): string =>
	`anonymized-${stripPrefix(customerId)}@anonymized.invalid`;

const findInChunks = async <Row>(
	ids: readonly string[],
	loader: (chunk: string[]) => Promise<Row[]>,
): Promise<Row[]> => {
	const unique = [...new Set(ids)];
	if (unique.length === 0) return [];
	const rows: Row[] = [];
	for (let at = 0; at < unique.length; at += QUERY_CHUNK) {
		rows.push(...(await loader(unique.slice(at, at + QUERY_CHUNK))));
	}
	return rows;
};

interface CustomerLinkedRecords {
	customer: DbCustomer;
	paymentMethods: DbPaymentMethod[];
	paymentIntents: DbPaymentIntent[];
	invoices: DbInvoice[];
	paymentAttempts: DbPaymentAttempt[];
	paymentReceipts: DbPaymentReceipt[];
	receiptAllocations: DbPaymentReceiptAllocation[];
	transactions: DbTransaction[];
	balanceTransactions: DbCustomerBalanceTransaction[];
	refunds: DbRefund[];
	refundParties: DbRefundParty[];
	payouts: DbPayout[];
	subscriptions: DbSubscription[];
	subscriptionSchedules: DbSubscriptionSchedule[];
	checkoutSessions: DbCheckoutSession[];
	creditNotes: DbCreditNote[];
	benefitGrants: DbBenefitGrant[];
	licenseKeys: DbLicenseKey[];
	agentOrders: DbAgentOrder[];
	agentQuotes: DbAgentQuote[];
	usageAlerts: DbUsageAlert[];
	vatBadDebtReliefs: DbVatBadDebtRelief[];
	x402Payments: DbX402Payment[];
}

const loadCustomerRecords = async (
	adapter: DBAdapter,
	customer: DbCustomer,
): Promise<CustomerLinkedRecords> => {
	const { findAll } = getAdapterOperations(adapter);
	const customerId = customer.id;

	const paymentMethods = await findAll("payment_methods", [
		{ field: "customer_id", value: customerId },
	]);
	const paymentIntents = await findAll("payment_intents", [
		{ field: "customer_id", value: customerId },
	]);
	const invoices = await findAll("invoices", [
		{ field: "customer_id", value: customerId },
	]);
	const transactions = await findAll("transactions", [
		{ field: "customer_id", value: customerId },
	]);
	const balanceTransactions = await findAll("customer_balance_transactions", [
		{ field: "customer_id", value: customerId },
	]);
	const refunds = await findAll("refunds", [
		{ field: "customer_id", value: customerId },
	]);
	const payouts = await findAll("payouts", [
		{ field: "customer_id", value: customerId },
	]);
	const subscriptions = await findAll("subscriptions", [
		{ field: "customer_id", value: customerId },
	]);
	const checkoutSessions = await findAll("checkout_sessions", [
		{ field: "customer_id", value: customerId },
	]);
	const creditNotes = await findAll("credit_notes", [
		{ field: "customer_id", value: customerId },
	]);
	const benefitGrants = await findAll("benefit_grants", [
		{ field: "customer_id", value: customerId },
	]);
	const licenseKeys = await findAll("license_keys", [
		{ field: "customer_id", value: customerId },
	]);
	const agentOrders = await findAll("agent_orders", [
		{ field: "customer_id", value: customerId },
	]);
	const agentQuotes = await findAll("agent_quotes", [
		{ field: "customer_id", value: customerId },
	]);
	const usageAlerts = await findAll("usage_alerts", [
		{ field: "customer_id", value: customerId },
	]);

	const intentIds = paymentIntents.map((row) => String(row.id));
	const invoiceIds = invoices.map((row) => String(row.id));
	const transactionIds = transactions.map((row) => String(row.id));
	const refundIds = refunds.map((row) => String(row.id));
	const subscriptionIds = subscriptions.map((row) => String(row.id));

	const paymentAttempts = await findInChunks(intentIds, (chunk) =>
		findAll("payment_attempts", [
			{ field: "payment_intent_id", value: chunk, operator: "in" },
		]),
	);
	const attemptIds = paymentAttempts.map((row) => String(row.id));

	const allocationsByIntent = await findInChunks(intentIds, (chunk) =>
		findAll("payment_receipt_allocations", [
			{ field: "payment_intent_id", value: chunk, operator: "in" },
		]),
	);
	const allocationsByAttempt = await findInChunks(attemptIds, (chunk) =>
		findAll("payment_receipt_allocations", [
			{ field: "attempt_id", value: chunk, operator: "in" },
		]),
	);
	const allocationMap = new Map<string, DbPaymentReceiptAllocation>();
	for (const row of [...allocationsByIntent, ...allocationsByAttempt]) {
		allocationMap.set(String(row.id), row);
	}
	const receiptAllocations = [...allocationMap.values()];

	const receiptsByIntent = await findInChunks(intentIds, (chunk) =>
		findAll("payment_receipts", [
			{ field: "payment_intent_id", value: chunk, operator: "in" },
		]),
	);
	const receiptsByInvoice = await findInChunks(invoiceIds, (chunk) =>
		findAll("payment_receipts", [
			{ field: "matched_invoice_id", value: chunk, operator: "in" },
		]),
	);
	const receiptsByTransaction = await findInChunks(transactionIds, (chunk) =>
		findAll("payment_receipts", [
			{ field: "transaction_record_id", value: chunk, operator: "in" },
		]),
	);
	const receiptsByAccountRef = customer.account_reference
		? await findAll("payment_receipts", [
				{ field: "payment_reference", value: customer.account_reference },
			])
		: [];
	const directReceiptIds: string[] = [];
	for (const row of paymentAttempts) {
		if (row.receipt_id) directReceiptIds.push(String(row.receipt_id));
	}
	for (const row of receiptAllocations) {
		if (row.receipt_id) directReceiptIds.push(String(row.receipt_id));
	}
	const receiptsByDirectId = await findInChunks(directReceiptIds, (chunk) =>
		findAll("payment_receipts", [
			{ field: "id", value: chunk, operator: "in" },
		]),
	);

	const refundParties = await findInChunks(refundIds, (chunk) =>
		findAll("refund_parties", [
			{ field: "refund_id", value: chunk, operator: "in" },
		]),
	);
	const subscriptionSchedules = await findInChunks(subscriptionIds, (chunk) =>
		findAll("subscription_schedules", [
			{ field: "subscription_id", value: chunk, operator: "in" },
		]),
	);
	const vatBadDebtReliefs = await findInChunks(invoiceIds, (chunk) =>
		findAll("vat_bad_debt_reliefs", [
			{ field: "invoice_id", value: chunk, operator: "in" },
		]),
	);
	const x402Payments = await findInChunks(intentIds, (chunk) =>
		findAll("x402_payments", [
			{ field: "payment_intent_id", value: chunk, operator: "in" },
		]),
	);

	const receiptMap = new Map<string, DbPaymentReceipt>();
	for (const row of [
		...receiptsByIntent,
		...receiptsByInvoice,
		...receiptsByTransaction,
		...receiptsByAccountRef,
		...receiptsByDirectId,
	]) {
		receiptMap.set(String(row.id), row);
	}

	return {
		customer,
		paymentMethods,
		paymentIntents,
		invoices,
		paymentAttempts,
		paymentReceipts: [...receiptMap.values()],
		receiptAllocations,
		transactions,
		balanceTransactions,
		refunds,
		refundParties,
		payouts,
		subscriptions,
		subscriptionSchedules,
		checkoutSessions,
		creditNotes,
		benefitGrants,
		licenseKeys,
		agentOrders,
		agentQuotes,
		usageAlerts,
		vatBadDebtReliefs,
		x402Payments,
	};
};

interface CollectedScrubTargets {
	substrings: Set<string>;
	exactValues: Set<string>;
}

const addNonEmpty = (target: Set<string>, value: string | null | undefined) => {
	const trimmed = value?.trim();
	if (trimmed && trimmed !== REMOVED_IDENTIFIER) {
		target.add(trimmed);
	}
};

const collectScrubTargets = (
	records: CustomerLinkedRecords,
): CollectedScrubTargets => {
	const substrings = new Set<string>();
	const exactValues = new Set<string>();
	const { customer } = records;

	if (!customer.email.endsWith("@anonymized.invalid")) {
		addNonEmpty(substrings, customer.email);
	}
	if (customer.phone_number) addNonEmpty(substrings, customer.phone_number);
	if (customer.external_id) {
		const trimmed = customer.external_id.trim();
		if (trimmed.length > 0 && trimmed !== REMOVED_IDENTIFIER) {
			if (
				trimmed.length < MIN_SUBSTRING_EXTERNAL_ID_LENGTH ||
				NUMERIC_OR_BOOLEAN_RE.test(trimmed)
			) {
				exactValues.add(trimmed);
			} else {
				substrings.add(trimmed);
			}
		}
	}

	for (const method of records.paymentMethods) {
		addNonEmpty(substrings, method.payer_identifier);
	}
	for (const attempt of records.paymentAttempts) {
		addNonEmpty(substrings, attempt.payer_identifier);
	}
	for (const receipt of records.paymentReceipts) {
		addNonEmpty(substrings, receipt.payer_identifier);
		addNonEmpty(substrings, receipt.payer_phone_number);
		addNonEmpty(substrings, receipt.normalized_payer_phone_number);
	}
	for (const party of records.refundParties) {
		addNonEmpty(substrings, party.payer_identifier);
	}
	for (const payment of records.x402Payments) {
		if (!isRemovedX402Payer(payment.payer)) {
			addNonEmpty(substrings, payment.payer);
		}
	}
	for (const payout of records.payouts) {
		addNonEmpty(substrings, payout.recipient_identifier);
		addNonEmpty(substrings, payout.receiver_party_public_name);
	}
	return { substrings, exactValues };
};

type PrefixedModel =
	| "customers"
	| "customer_balance_transactions"
	| "payment_methods"
	| "payment_intents"
	| "payment_attempts"
	| "payment_receipts"
	| "transactions"
	| "refunds"
	| "payouts"
	| "invoices"
	| "checkout_sessions"
	| "subscriptions"
	| "subscription_schedules"
	| "credit_notes"
	| "benefit_grants"
	| "license_keys"
	| "agent_orders"
	| "agent_quotes"
	| "usage_alerts"
	| "vat_bad_debt_reliefs"
	| "x402_payments";

const collectRelatedEventKeysByType = (
	records: CustomerLinkedRecords,
): Map<string, string[]> => {
	const byType = new Map<string, Set<string>>();
	const addTyped = (
		objectType: string,
		rawId: string,
		model?: PrefixedModel,
	) => {
		let bucket = byType.get(objectType);
		if (!bucket) {
			bucket = new Set<string>();
			byType.set(objectType, bucket);
		}
		const stripped = stripPrefix(rawId);
		bucket.add(stripped);
		if (model) {
			bucket.add(addPrefix(model, stripped));
		}
	};

	addTyped("customer", records.customer.id, "customers");
	for (const row of records.balanceTransactions) {
		addTyped(
			"customer_balance_transaction",
			row.id,
			"customer_balance_transactions",
		);
	}
	for (const row of records.paymentMethods) {
		addTyped("payment_method", row.id, "payment_methods");
	}
	for (const row of records.paymentIntents) {
		addTyped("payment_intent", row.id, "payment_intents");
	}
	for (const row of records.paymentAttempts) {
		addTyped("payment_attempt", row.id, "payment_attempts");
	}
	for (const row of records.paymentReceipts) {
		addTyped("payment_receipt", row.id, "payment_receipts");
	}
	for (const row of records.receiptAllocations) {
		addTyped("payment_receipt_allocation", row.id);
	}
	for (const row of records.transactions) {
		addTyped("transaction", row.id, "transactions");
	}
	for (const row of records.refunds) {
		addTyped("refund", row.id, "refunds");
	}
	for (const row of records.payouts) {
		addTyped("payout", row.id, "payouts");
	}
	for (const row of records.invoices) {
		addTyped("invoice", row.id, "invoices");
	}
	for (const row of records.checkoutSessions) {
		addTyped("checkout_session", row.id, "checkout_sessions");
	}
	for (const row of records.subscriptions) {
		addTyped("subscription", row.id, "subscriptions");
	}
	for (const row of records.subscriptionSchedules) {
		addTyped("subscription_schedule", row.id, "subscription_schedules");
	}
	for (const row of records.creditNotes) {
		addTyped("credit_note", row.id, "credit_notes");
	}
	for (const row of records.benefitGrants) {
		addTyped("benefit_grant", row.id, "benefit_grants");
	}
	for (const row of records.licenseKeys) {
		addTyped("license_key", row.id, "license_keys");
	}
	for (const row of records.agentOrders) {
		addTyped("agent_order", row.id, "agent_orders");
	}
	for (const row of records.agentQuotes) {
		addTyped("agent_quote", row.id, "agent_quotes");
	}
	for (const row of records.usageAlerts) {
		addTyped("usage_alert", row.id, "usage_alerts");
	}
	for (const row of records.vatBadDebtReliefs) {
		addTyped("vat_bad_debt_relief", row.id, "vat_bad_debt_reliefs");
	}
	for (const row of records.x402Payments) {
		addTyped("x402_payment", row.id, "x402_payments");
	}

	const result = new Map<string, string[]>();
	for (const [objectType, ids] of byType) {
		result.set(objectType, [...ids]);
	}
	return result;
};

const timestampMs = (value: Date | null | undefined): number =>
	value instanceof Date ? value.getTime() : 0;

const byCreatedAtAsc = <Row extends Record<string, unknown>>(
	rows: readonly Row[],
): Row[] =>
	[...rows].sort((a, b) => {
		const leftDate = a.created_at instanceof Date ? a.created_at : null;
		const rightDate = b.created_at instanceof Date ? b.created_at : null;
		const diff = timestampMs(leftDate) - timestampMs(rightDate);
		if (diff !== 0) return diff;
		const leftId = String(a.id ?? "");
		const rightId = String(b.id ?? "");
		return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
	});

const isOpenRefund = (row: DbRefund): boolean => {
	if (OPEN_REFUND_STATUSES.has(row.status)) return true;
	if (row.send_status === "outcome_unknown") return true;
	if (row.status === RefundStatus.FAILED) {
		return isReversalFailureUnconfirmed(refundResponse(row));
	}
	return false;
};

const isOpenPayout = (row: DbPayout): boolean =>
	OPEN_PAYOUT_STATUSES.has(row.status) || row.send_status === "outcome_unknown";

export const exportCustomerData = async (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	customerId: string,
	audit: CustomerPrivacyAuditContext,
	now: Date = realClock.now(),
): Promise<CustomerExportResponse> => {
	const strippedId = stripPrefix(customerId);
	const { findOne, findAll } = getAdapterOperations(adapter);
	const customer = await findOne("customers", [
		{ field: "id", value: strippedId },
	]);
	if (!customer) {
		throw new ApiError(
			`No customer found with id: '${customerId}'`,
			"CUSTOMER_NOT_FOUND",
			404,
		);
	}

	const records = await loadCustomerRecords(adapter, customer);
	const prefixedCustomerId = addPrefix("customers", customer.id);
	const byCustomer = [{ field: "customer_id", value: customer.id }];
	const meterCredits = await findAll("customer_meter_credits", byCustomer);
	const meterCreditAdjustments = await findAll(
		"customer_meter_credit_adjustments",
		byCustomer,
	);
	const meterCreditRemainders = await findAll(
		"customer_meter_credit_remainders",
		byCustomer,
	);
	const limitUsageCounters = await findAll("limit_usage_counters", byCustomer);
	const limitUsageChanges = await findAll("limit_usage_changes", byCustomer);
	const remainderByCredit = new Map(
		meterCreditRemainders.map((row) => [row.customer_meter_credit_id, row]),
	);

	const payload: CustomerExportResponse = {
		object: "customer_export",
		exported_at: Math.floor(now.getTime() / 1000),
		customer: {
			id: prefixedCustomerId,
			email: customer.email,
			first_name: customer.first_name,
			last_name: customer.last_name ?? null,
			phone_number: customer.phone_number ?? null,
			external_id: customer.external_id ?? null,
			time_zone: customer.time_zone ?? null,
			account_reference: customer.account_reference ?? null,
			// SAFETY: customer.metadata is validated as string-valued metadata on write.
			metadata: (customer.metadata ?? {}) as Metadata,
			deleted: customer.deleted,
			deleted_at: toUnix(customer.deleted_at),
			created_at: Math.floor(customer.created_at.getTime() / 1000),
			updated_at: toUnix(customer.updated_at),
		},
		payment_methods: byCreatedAtAsc(records.paymentMethods).map((row) => ({
			id: addPrefix("payment_methods", row.id),
			provider: row.payment_provider,
			payer_type: row.payer_type,
			payer_identifier: row.payer_identifier,
			is_default: row.is_default,
			deleted: row.deleted,
			created_at: Math.floor(row.created_at.getTime() / 1000),
		})),
		payment_attempts: byCreatedAtAsc(records.paymentAttempts).map((row) => ({
			id: addPrefix("payment_attempts", row.id),
			payment_intent_id: addPrefix("payment_intents", row.payment_intent_id),
			provider: row.provider,
			network: row.network,
			flow: row.flow,
			status: row.status,
			amount: row.amount,
			currency: row.currency,
			asset_id: row.asset_id,
			asset_symbol: row.asset_symbol,
			asset_amount: integerDecimalString(
				"payment_attempts",
				"asset_amount",
				row.asset_amount,
			),
			provider_reference: row.provider_reference,
			payer_type: row.payer_type,
			payer_identifier: row.payer_identifier,
			payer_removed_at: toUnix(row.payer_removed_at),
			receipt_id: row.receipt_id
				? addPrefix("payment_receipts", row.receipt_id)
				: null,
			created_at: Math.floor(row.created_at.getTime() / 1000),
		})),
		payment_receipts: byCreatedAtAsc(records.paymentReceipts).map((row) => ({
			id: addPrefix("payment_receipts", row.id),
			provider: row.provider,
			network: row.network,
			provider_transaction_id: row.provider_transaction_id,
			payment_reference: row.payment_reference,
			amount: row.amount,
			currency: row.currency,
			asset_id: row.asset_id,
			asset_amount: integerDecimalString(
				"payment_receipts",
				"asset_amount",
				row.asset_amount,
			),
			status: row.status,
			payment_intent_id: row.payment_intent_id
				? addPrefix("payment_intents", row.payment_intent_id)
				: null,
			matched_invoice_id: row.matched_invoice_id
				? addPrefix("invoices", row.matched_invoice_id)
				: null,
			transaction_record_id: row.transaction_record_id
				? addPrefix("transactions", row.transaction_record_id)
				: null,
			payer_type: row.payer_type,
			payer_identifier: row.payer_identifier,
			payer_phone_number: row.payer_phone_number,
			payer_removed_at: toUnix(row.payer_removed_at),
			occurred_at: Math.floor(row.occurred_at.getTime() / 1000),
			settled_at: toUnix(row.settled_at),
			created_at: Math.floor(row.created_at.getTime() / 1000),
		})),
		transactions: byCreatedAtAsc(records.transactions).map((row) => ({
			id: addPrefix("transactions", row.id),
			payment_intent_id: addPrefix("payment_intents", row.payment_intent_id),
			provider: row.provider,
			provider_reference: row.provider_reference,
			type: row.type,
			status: row.status,
			amount: row.amount,
			currency: row.currency,
			created_at: Math.floor(row.created_at.getTime() / 1000),
		})),
		refunds: byCreatedAtAsc(records.refunds).map((row) => ({
			id: addPrefix("refunds", row.id),
			payment_intent_id: addPrefix("payment_intents", row.payment_intent_id),
			transaction_id: row.transaction_id
				? addPrefix("transactions", row.transaction_id)
				: null,
			provider: row.provider,
			provider_reference: row.provider_reference,
			status: row.status,
			amount: row.amount,
			currency: row.currency,
			reason: row.reason,
			created_at: Math.floor(row.created_at.getTime() / 1000),
		})),
		refund_parties: byCreatedAtAsc(records.refundParties).map((row) => ({
			id: addPrefix("refund_parties", row.id),
			refund_id: addPrefix("refunds", row.refund_id),
			role: row.role,
			payer_type: row.payer_type,
			payer_identifier: row.payer_identifier,
			created_at: Math.floor(row.created_at.getTime() / 1000),
		})),
		payouts: byCreatedAtAsc(records.payouts).map((row) => ({
			id: addPrefix("payouts", row.id),
			provider: row.provider,
			provider_reference: row.provider_reference,
			status: row.status,
			amount: row.amount,
			currency: row.currency,
			recipient_identifier: row.recipient_identifier,
			created_at: Math.floor(row.created_at.getTime() / 1000),
		})),
		meter_credits: byCreatedAtAsc(meterCredits).map((row) => {
			const remainder = remainderByCredit.get(row.id);
			return {
				id: addPrefix("customer_meter_credits", row.id),
				meter_id: addPrefix("meters", row.meter_id),
				amount: row.amount,
				remaining: remainder?.remaining ?? null,
				revoked: remainder?.revoked ?? null,
				benefit_grant_id: row.benefit_grant_id
					? addPrefix("benefit_grants", row.benefit_grant_id)
					: null,
				description: row.description ?? null,
				expires_at: toUnix(row.expires_at),
				created_at: Math.floor(row.created_at.getTime() / 1000),
				adjustments: byCreatedAtAsc(
					meterCreditAdjustments.filter(
						(adjustment) => adjustment.customer_meter_credit_id === row.id,
					),
				).map((adjustment) => ({
					id: addPrefix("customer_meter_credit_adjustments", adjustment.id),
					amount: adjustment.amount,
					reason: adjustment.reason,
					created_at: Math.floor(adjustment.created_at.getTime() / 1000),
				})),
			};
		}),
		limit_usage_counters: byCreatedAtAsc(limitUsageCounters).map((row) => ({
			counter_key: row.counter_key,
			used: row.used,
			created_at: Math.floor(row.created_at.getTime() / 1000),
			updated_at: toUnix(row.updated_at),
			changes: byCreatedAtAsc(
				limitUsageChanges.filter(
					(change) => change.counter_key === row.counter_key,
				),
			).map((change) => ({
				operation: change.operation,
				amount: change.amount,
				used_after: change.used_after,
				created_at: Math.floor(change.created_at.getTime() / 1000),
			})),
		})),
	};

	const exportAuditMetadata: Metadata = {
		action: "customer.export",
	};
	if (audit.requestId) {
		exportAuditMetadata.request_id = audit.requestId;
	}
	await internalAdapter.createAuditLog({
		action: AuditAction.CREATE,
		actor_type: AuditActor.API,
		object_type: "customer",
		object_id: prefixedCustomerId,
		changes: {
			after: {
				exported: true,
				payment_methods: payload.payment_methods.length,
				payment_attempts: payload.payment_attempts.length,
				payment_receipts: payload.payment_receipts.length,
				transactions: payload.transactions.length,
				refunds: payload.refunds.length,
				refund_parties: payload.refund_parties.length,
				payouts: payload.payouts.length,
				meter_credits: payload.meter_credits.length,
				limit_usage_counters: payload.limit_usage_counters.length,
			},
		},
		api_version: audit.apiVersion,
		ip_address: audit.ipAddress,
		user_agent: audit.userAgent,
		metadata: exportAuditMetadata,
	});

	return payload;
};

export const anonymizeCustomerData = async (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	customerId: string,
	audit: CustomerPrivacyAuditContext,
	now: Date = realClock.now(),
): Promise<CustomerAnonymizeResponse> =>
	runWithTransaction(
		adapter,
		async () => {
			const strippedId = stripPrefix(customerId);
			const { findAll, findOne, update } = getAdapterOperations(adapter);

			await internalAdapter.lockCustomer(strippedId);
			const existing = await findOne("customers", [
				{ field: "id", value: strippedId },
			]);
			if (!existing) {
				throw new ApiError(
					`No customer found with id: '${customerId}'`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}

			const initialIntents = await findAll("payment_intents", [
				{ field: "customer_id", value: strippedId },
			]);
			const lockableIntentIds: string[] = [];
			for (const row of initialIntents) {
				if (LOCKABLE_INTENT_STATUSES.has(row.status)) {
					lockableIntentIds.push(String(row.id));
				}
			}
			lockableIntentIds.sort();
			for (const intentId of lockableIntentIds) {
				await internalAdapter.lockPaymentIntent(intentId);
			}

			const records = await loadCustomerRecords(adapter, existing);

			const openIntents = records.paymentIntents.filter((row) =>
				OPEN_INTENT_STATUSES.has(row.status),
			).length;
			const liveAttempts = records.paymentAttempts.filter((row) =>
				LIVE_ATTEMPT_STATUSES.has(row.status),
			).length;
			const openReceipts = records.paymentReceipts.filter(
				(row) => !FINAL_RECEIPT_STATUSES.has(row.status),
			).length;
			const openRefunds = records.refunds.filter(isOpenRefund).length;
			const openPayouts = records.payouts.filter(isOpenPayout).length;

			if (
				openIntents > 0 ||
				liveAttempts > 0 ||
				openReceipts > 0 ||
				openRefunds > 0 ||
				openPayouts > 0
			) {
				throw new ApiError(
					`Customer '${addPrefix("customers", strippedId)}' has open payments, receipts, refunds or payouts and cannot be anonymized until they finish.`,
					"CUSTOMER_HAS_OPEN_PAYMENTS",
					409,
					{
						open_intents: openIntents,
						live_attempts: liveAttempts,
						open_receipts: openReceipts,
						open_refunds: openRefunds,
						open_payouts: openPayouts,
					},
				);
			}

			const { substrings, exactValues } = collectScrubTargets(records);
			const hasScrubTargets = substrings.size > 0 || exactValues.size > 0;
			const scrubOpts: ScrubOptions = { exactValues };
			const extraScrubValues = [...substrings];
			const exactScrubValues = [...exactValues];

			const payerRemoval = await removePayer(
				adapter,
				{
					attemptIds: records.paymentAttempts.map((row) => String(row.id)),
					receiptIds: records.paymentReceipts.map((row) => String(row.id)),
					refundIds: records.refunds.map((row) => String(row.id)),
					extraScrubValues,
					exactScrubValues,
					includeAlreadyRemoved: true,
					instanceSecret: audit.instanceSecret,
				},
				now,
			);

			let removedMethods = 0;
			for (const method of records.paymentMethods) {
				if (
					method.payer_identifier === REMOVED_IDENTIFIER &&
					method.payer_hash === null &&
					method.deleted
				) {
					continue;
				}
				const updated = await update(
					"payment_methods",
					[{ field: "id", value: method.id }],
					{
						payer_identifier: REMOVED_IDENTIFIER,
						payer_hash: null,
						is_default: false,
						metadata: {},
						deleted: true,
						deleted_at: method.deleted_at ?? now,
					},
				);
				if (updated) removedMethods += 1;
			}

			const anonymizedEmail = anonymizedEmailFor(strippedId);
			await update("customers", [{ field: "id", value: strippedId }], {
				email: anonymizedEmail,
				first_name: ANONYMIZED_FIRST_NAME,
				last_name: null,
				phone_number: null,
				external_id: null,
				payment_method_id: null,
				metadata: {},
				deleted: true,
				deleted_at: existing.deleted_at ?? now,
			});

			for (const invoice of records.invoices) {
				const scrubbedMeta =
					invoice.metadata && hasScrubTargets
						? scrubSensitiveValues(invoice.metadata, substrings, scrubOpts)
						: invoice.metadata;
				if (
					invoice.customer_name !== null ||
					invoice.customer_email !== null ||
					invoice.customer_phone !== null ||
					scrubbedMeta !== invoice.metadata
				) {
					const invoicePatch: ModelMap["invoices"]["update"] = {
						customer_name: null,
						customer_email: null,
						customer_phone: null,
					};
					if (scrubbedMeta !== invoice.metadata) {
						invoicePatch.metadata = scrubbedMeta;
					}
					await update(
						"invoices",
						[{ field: "id", value: invoice.id }],
						invoicePatch,
					);
				}
			}

			for (const session of records.checkoutSessions) {
				const scrubbedMeta =
					session.metadata && hasScrubTargets
						? scrubSensitiveValues(session.metadata, substrings, scrubOpts)
						: session.metadata;
				const scrubbedInternal =
					session.internal_metadata && hasScrubTargets
						? scrubSensitiveValues(
								session.internal_metadata,
								substrings,
								scrubOpts,
							)
						: session.internal_metadata;
				if (
					session.customer_email !== anonymizedEmail ||
					scrubbedMeta !== session.metadata ||
					scrubbedInternal !== session.internal_metadata
				) {
					const sessionPatch: ModelMap["checkout_sessions"]["update"] = {
						customer_email: anonymizedEmail,
					};
					if (scrubbedMeta !== session.metadata) {
						sessionPatch.metadata = scrubbedMeta;
					}
					if (scrubbedInternal !== session.internal_metadata) {
						sessionPatch.internal_metadata = scrubbedInternal;
					}
					await update(
						"checkout_sessions",
						[{ field: "id", value: session.id }],
						sessionPatch,
					);
				}
			}

			if (hasScrubTargets) {
				for (const tx of records.transactions) {
					const scrubbedProviderMeta =
						tx.provider_metadata !== null && tx.provider_metadata !== undefined
							? scrubSensitiveValues(
									tx.provider_metadata,
									substrings,
									scrubOpts,
								)
							: tx.provider_metadata;
					const scrubbedMeta =
						tx.metadata !== null && tx.metadata !== undefined
							? scrubSensitiveValues(tx.metadata, substrings, scrubOpts)
							: tx.metadata;
					const scrubbedDescription =
						tx.description !== null && tx.description !== undefined
							? scrubSensitiveText(
									String(tx.description),
									substrings,
									scrubOpts,
								)
							: tx.description;
					if (
						scrubbedProviderMeta !== tx.provider_metadata ||
						scrubbedMeta !== tx.metadata ||
						scrubbedDescription !== tx.description
					) {
						const txPatch: ModelMap["transactions"]["update"] = {};
						if (scrubbedProviderMeta !== tx.provider_metadata) {
							txPatch.provider_metadata = scrubbedProviderMeta;
						}
						if (scrubbedMeta !== tx.metadata) txPatch.metadata = scrubbedMeta;
						if (scrubbedDescription !== tx.description) {
							txPatch.description = scrubbedDescription;
						}
						await update(
							"transactions",
							[{ field: "id", value: tx.id }],
							txPatch,
						);
					}
				}

				for (const intent of records.paymentIntents) {
					if (intent.status === PaymentIntentStatus.SUCCEEDED) continue;
					const scrubbedMeta =
						intent.metadata !== null && intent.metadata !== undefined
							? scrubSensitiveValues(intent.metadata, substrings, scrubOpts)
							: intent.metadata;
					const scrubbedDescription =
						intent.description !== null && intent.description !== undefined
							? scrubSensitiveText(
									String(intent.description),
									substrings,
									scrubOpts,
								)
							: intent.description;
					if (
						scrubbedMeta !== intent.metadata ||
						scrubbedDescription !== intent.description
					) {
						const intentPatch: ModelMap["payment_intents"]["update"] = {};
						if (scrubbedMeta !== intent.metadata) {
							intentPatch.metadata = scrubbedMeta;
						}
						if (scrubbedDescription !== intent.description) {
							intentPatch.description = scrubbedDescription;
						}
						await update(
							"payment_intents",
							[{ field: "id", value: intent.id }],
							intentPatch,
						);
					}
				}

				for (const refund of records.refunds) {
					if (refund.status === RefundStatus.SUCCEEDED) continue;
					const scrubbedProviderMeta =
						refund.provider_metadata !== null &&
						refund.provider_metadata !== undefined
							? scrubSensitiveValues(
									refund.provider_metadata,
									substrings,
									scrubOpts,
								)
							: refund.provider_metadata;
					const scrubbedMeta =
						refund.metadata !== null && refund.metadata !== undefined
							? scrubSensitiveValues(refund.metadata, substrings, scrubOpts)
							: refund.metadata;
					const scrubbedLastError =
						refund.last_error !== null && refund.last_error !== undefined
							? scrubSensitiveValues(refund.last_error, substrings, scrubOpts)
							: refund.last_error;
					const scrubbedDescription =
						refund.description !== null && refund.description !== undefined
							? scrubSensitiveText(
									String(refund.description),
									substrings,
									scrubOpts,
								)
							: refund.description;
					if (
						scrubbedProviderMeta !== refund.provider_metadata ||
						scrubbedMeta !== refund.metadata ||
						scrubbedLastError !== refund.last_error ||
						scrubbedDescription !== refund.description
					) {
						const refundPatch: ModelMap["refunds"]["update"] = {};
						if (scrubbedProviderMeta !== refund.provider_metadata) {
							refundPatch.provider_metadata = scrubbedProviderMeta;
						}
						if (scrubbedMeta !== refund.metadata) {
							refundPatch.metadata = scrubbedMeta;
						}
						if (scrubbedLastError !== refund.last_error) {
							refundPatch.last_error = scrubbedLastError;
						}
						if (scrubbedDescription !== refund.description) {
							refundPatch.description = scrubbedDescription;
						}
						await update(
							"refunds",
							[{ field: "id", value: refund.id }],
							refundPatch,
						);
					}
				}

				for (const payout of records.payouts) {
					if (payout.status === PayoutStatus.SUCCEEDED) continue;
					const scrubbedProviderMeta =
						payout.provider_metadata !== null &&
						payout.provider_metadata !== undefined
							? scrubSensitiveValues(
									payout.provider_metadata,
									substrings,
									scrubOpts,
								)
							: payout.provider_metadata;
					const scrubbedMeta =
						payout.metadata !== null && payout.metadata !== undefined
							? scrubSensitiveValues(payout.metadata, substrings, scrubOpts)
							: payout.metadata;
					const scrubbedLastError =
						payout.last_error !== null && payout.last_error !== undefined
							? scrubSensitiveValues(payout.last_error, substrings, scrubOpts)
							: payout.last_error;
					const scrubbedDescription =
						payout.description !== null && payout.description !== undefined
							? scrubSensitiveText(
									String(payout.description),
									substrings,
									scrubOpts,
								)
							: payout.description;
					if (
						payout.recipient_identifier !== REMOVED_IDENTIFIER ||
						payout.receiver_party_public_name !== null ||
						scrubbedProviderMeta !== payout.provider_metadata ||
						scrubbedMeta !== payout.metadata ||
						scrubbedLastError !== payout.last_error ||
						scrubbedDescription !== payout.description
					) {
						const payoutPatch: ModelMap["payouts"]["update"] = {
							recipient_identifier: REMOVED_IDENTIFIER,
							receiver_party_public_name: null,
						};
						if (scrubbedProviderMeta !== payout.provider_metadata) {
							payoutPatch.provider_metadata = scrubbedProviderMeta;
						}
						if (scrubbedMeta !== payout.metadata) {
							payoutPatch.metadata = scrubbedMeta;
						}
						if (scrubbedLastError !== payout.last_error) {
							payoutPatch.last_error = scrubbedLastError;
						}
						if (scrubbedDescription !== payout.description) {
							payoutPatch.description = scrubbedDescription;
						}
						await update(
							"payouts",
							[{ field: "id", value: payout.id }],
							payoutPatch,
						);
					}
				}

				for (const sub of records.subscriptions) {
					const scrubbedMeta =
						sub.metadata !== null && sub.metadata !== undefined
							? scrubSensitiveValues(sub.metadata, substrings, scrubOpts)
							: sub.metadata;
					if (scrubbedMeta !== sub.metadata) {
						await update("subscriptions", [{ field: "id", value: sub.id }], {
							metadata: scrubbedMeta,
						});
					}
				}

				for (const note of records.creditNotes) {
					const scrubbedMeta =
						note.metadata !== null && note.metadata !== undefined
							? scrubSensitiveValues(note.metadata, substrings, scrubOpts)
							: note.metadata;
					const scrubbedMemo =
						note.memo !== null && note.memo !== undefined
							? scrubSensitiveText(String(note.memo), substrings, scrubOpts)
							: note.memo;
					if (scrubbedMeta !== note.metadata || scrubbedMemo !== note.memo) {
						const notePatch: ModelMap["credit_notes"]["update"] = {};
						if (scrubbedMeta !== note.metadata) {
							notePatch.metadata = scrubbedMeta;
						}
						if (scrubbedMemo !== note.memo) notePatch.memo = scrubbedMemo;
						await update(
							"credit_notes",
							[{ field: "id", value: note.id }],
							notePatch,
						);
					}
				}

				const intentIds = records.paymentIntents.map((row) => String(row.id));
				const receiptIds = records.paymentReceipts.map((row) => String(row.id));
				const refundIds = records.refunds.map((row) => String(row.id));
				const sessionIds = records.checkoutSessions.map((row) =>
					String(row.id),
				);

				const callbacksByIntent = await findInChunks(intentIds, (chunk) =>
					findAll("provider_callbacks", [
						{ field: "payment_intent_id", value: chunk, operator: "in" },
					]),
				);
				const callbacksByReceipt = await findInChunks(receiptIds, (chunk) =>
					findAll("provider_callbacks", [
						{ field: "payment_receipt_id", value: chunk, operator: "in" },
					]),
				);
				const callbacksByRefund = await findInChunks(refundIds, (chunk) =>
					findAll("provider_callbacks", [
						{ field: "refund_id", value: chunk, operator: "in" },
					]),
				);
				const eventRecordsByIntent = await findInChunks(intentIds, (chunk) =>
					findAll("provider_event_records", [
						{ field: "payment_intent_id", value: chunk, operator: "in" },
					]),
				);
				const eventRecordsBySession = await findInChunks(sessionIds, (chunk) =>
					findAll("provider_event_records", [
						{ field: "checkout_session_id", value: chunk, operator: "in" },
					]),
				);

				const linkedRecordIds: string[] = [];
				for (const row of [
					...callbacksByIntent,
					...callbacksByReceipt,
					...callbacksByRefund,
				]) {
					if (row.provider_event_record_id) {
						linkedRecordIds.push(String(row.provider_event_record_id));
					}
				}
				const eventRecordsByCallback = await findInChunks(
					linkedRecordIds,
					(chunk) =>
						findAll("provider_event_records", [
							{ field: "id", value: chunk, operator: "in" },
						]),
				);

				const recordMap = new Map<string, DbProviderEventRecord>();
				for (const row of [
					...eventRecordsByIntent,
					...eventRecordsBySession,
					...eventRecordsByCallback,
				]) {
					recordMap.set(String(row.id), row);
				}

				const callbacksByEventRecord = await findInChunks(
					[...recordMap.keys()],
					(chunk) =>
						findAll("provider_callbacks", [
							{
								field: "provider_event_record_id",
								value: chunk,
								operator: "in",
							},
						]),
				);

				const callbackMap = new Map<string, DbProviderCallback>();
				for (const row of [
					...callbacksByIntent,
					...callbacksByReceipt,
					...callbacksByRefund,
					...callbacksByEventRecord,
				]) {
					callbackMap.set(String(row.id), row);
				}

				for (const row of callbackMap.values()) {
					const scrubbedBody =
						row.body !== null && row.body !== undefined
							? scrubSensitiveValues(row.body, substrings, scrubOpts)
							: row.body;
					const scrubbedResponse =
						row.response_body !== null && row.response_body !== undefined
							? scrubSensitiveValues(row.response_body, substrings, scrubOpts)
							: row.response_body;
					if (
						scrubbedBody !== row.body ||
						scrubbedResponse !== row.response_body
					) {
						const callbackPatch: ModelMap["provider_callbacks"]["update"] = {};
						if (scrubbedBody !== row.body) {
							callbackPatch.body = scrubbedBody;
						}
						if (scrubbedResponse !== row.response_body) {
							callbackPatch.response_body = scrubbedResponse;
						}
						await update(
							"provider_callbacks",
							[{ field: "id", value: row.id }],
							callbackPatch,
						);
					}
				}

				for (const row of recordMap.values()) {
					const scrubbedPayload = scrubSensitiveText(
						row.raw_payload,
						substrings,
						scrubOpts,
					);
					if (scrubbedPayload !== row.raw_payload) {
						await update(
							"provider_event_records",
							[{ field: "id", value: row.id }],
							{ raw_payload: scrubbedPayload },
						);
					}
				}
			}

			const eventKeysByType = collectRelatedEventKeysByType(records);
			const rawAdapter = await getCurrentAdapter(adapter);
			const findRawEvents = async (
				where: {
					field: string;
					value: string | string[] | null;
					operator?: "in" | "gt";
				}[],
			): Promise<DbEvent[]> => {
				const rows: DbEvent[] = [];
				let lastId: string | undefined;
				for (;;) {
					const page = await rawAdapter.findMany<"events">({
						model: "events",
						where: lastId
							? [...where, { field: "id", value: lastId, operator: "gt" }]
							: where,
						limit: QUERY_CHUNK,
						sortBy: { field: "id", direction: "asc" },
					});
					rows.push(...page);
					const last = page.at(-1);
					if (!last || page.length < QUERY_CHUNK) return rows;
					lastId = String(last.id);
				}
			};

			const uniqueEvents = new Map<string, DbEvent>();
			for (const [objectType, ids] of eventKeysByType) {
				const typedEvents = await findInChunks<DbEvent>(ids, (chunk) =>
					findRawEvents([
						{ field: "object_type", value: objectType },
						{ field: "object_id", value: chunk, operator: "in" },
					]),
				);
				for (const row of typedEvents) {
					uniqueEvents.set(String(row.id), row);
				}
			}
			if (hasScrubTargets) {
				const unscopedEvents = await findRawEvents([
					{ field: "object_id", value: null },
				]);
				for (const row of unscopedEvents) {
					uniqueEvents.set(String(row.id), row);
				}
			}

			let scrubbedEvents = 0;
			for (const event of uniqueEvents.values()) {
				const isCustomerLifecycleEvent =
					event.object_type === "customer" ||
					String(event.type).startsWith("customer.");
				if (isCustomerLifecycleEvent) {
					const alreadyEmpty =
						event.data !== null &&
						Object.prototype.toString.call(event.data) === "[object Object]" &&
						Object.keys(event.data).length === 0;
					if (!alreadyEmpty || event.data_redacted_at === null) {
						const updated = await update(
							"events",
							[{ field: "id", value: event.id }],
							{
								data: {},
								data_redacted_at: event.data_redacted_at ?? now,
							},
						);
						if (updated) scrubbedEvents += 1;
					}
					continue;
				}
				const scrubbedData = hasScrubTargets
					? scrubSensitiveValues(event.data, substrings, scrubOpts)
					: event.data;
				if (scrubbedData !== event.data) {
					const updated = await update(
						"events",
						[{ field: "id", value: event.id }],
						{ data: scrubbedData },
					);
					if (updated) scrubbedEvents += 1;
				}
			}

			const eventIds = [...uniqueEvents.keys()];
			const deliveries = await findInChunks<DbWebhookDelivery>(
				eventIds,
				(chunk) =>
					findAll("webhook_deliveries", [
						{ field: "event_id", value: chunk, operator: "in" },
					]),
			);
			let scrubbedDeliveries = 0;
			for (const delivery of deliveries) {
				const scrubbedPayload = hasScrubTargets
					? scrubSensitiveValues(delivery.payload, substrings, scrubOpts)
					: delivery.payload;
				const scrubbedResponse =
					delivery.response_body !== null &&
					delivery.response_body !== undefined &&
					hasScrubTargets
						? scrubSensitiveText(
								String(delivery.response_body),
								substrings,
								scrubOpts,
							)
						: delivery.response_body;
				const scrubbedError =
					delivery.error !== null &&
					delivery.error !== undefined &&
					hasScrubTargets
						? scrubSensitiveText(String(delivery.error), substrings, scrubOpts)
						: delivery.error;
				if (
					scrubbedPayload !== delivery.payload ||
					scrubbedResponse !== delivery.response_body ||
					scrubbedError !== delivery.error
				) {
					const deliveryPatch: ModelMap["webhook_deliveries"]["update"] = {};
					if (scrubbedPayload !== delivery.payload) {
						deliveryPatch.payload = scrubbedPayload;
					}
					if (scrubbedResponse !== delivery.response_body) {
						deliveryPatch.response_body = scrubbedResponse;
					}
					if (scrubbedError !== delivery.error) {
						deliveryPatch.error = scrubbedError;
					}
					const updated = await update(
						"webhook_deliveries",
						[{ field: "id", value: delivery.id }],
						deliveryPatch,
					);
					if (updated) scrubbedDeliveries += 1;
				}
			}

			const removed = {
				payment_attempts: payerRemoval.attempts,
				payment_receipts: payerRemoval.receipts,
				refund_parties: payerRemoval.refundParties,
				payment_methods: removedMethods,
				events: scrubbedEvents,
				webhook_deliveries: scrubbedDeliveries,
			};

			const prefixedCustomerId = addPrefix("customers", strippedId);
			const anonymizeAuditMetadata: Metadata = {
				action: "customer.anonymize",
			};
			if (audit.requestId) {
				anonymizeAuditMetadata.request_id = audit.requestId;
			}
			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.API,
				object_type: "customer",
				object_id: prefixedCustomerId,
				changes: {
					after: {
						anonymized: true,
						removed,
					},
				},
				api_version: audit.apiVersion,
				ip_address: audit.ipAddress,
				user_agent: audit.userAgent,
				metadata: anonymizeAuditMetadata,
			});

			return {
				id: prefixedCustomerId,
				object: "customer",
				anonymized: true,
				anonymized_at: Math.floor(now.getTime() / 1000),
				removed,
			};
		},
		{ requireTransaction: true },
	);
