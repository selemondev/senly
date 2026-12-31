import type { MigrationStep } from "../step";
import { providerLedgerAccounts } from "./2026-11-22-01-provider-ledger-accounts";
import { paymentIntentProgressFold } from "./2026-11-22-02-payment-intent-progress-fold";
import { providerTypeRetype } from "./2026-11-22-03-provider-type-retype";
import { providerColumnNames } from "./2026-11-23-01-provider-column-names";
import { payerIdentifiers } from "./2026-11-23-02-payer-identifiers";
import {
	paymentReceiptColumns,
	paymentReceiptKey,
	paymentReceiptStatusBackfill,
} from "./2026-11-24-01-payment-receipt-status";
import { payerHashes } from "./2026-11-24-04-payer-hashes";
import { currencyColumns } from "./2026-11-24-07-currency-columns";
import {
	invoiceVatBasisClearDrafts,
	invoiceVatBasisColumn,
} from "./2026-11-25-01-invoice-vat-basis";
import { perCurrencyBalances } from "./2026-11-25-01-per-currency-balances";
import { discountValueSplit } from "./2026-11-26-01-discount-value-split";
import { dropIntentProviderColumns } from "./2026-11-26-02-drop-intent-provider-columns";
import { paymentReceiptAllocationsBackfill } from "./2026-11-26-03-payment-receipt-allocations";
import { providerRequestColumns } from "./2026-11-26-04-provider-request-columns";
import { eventSequence } from "./2026-11-26-05-event-sequence";
import { vatBadDebtReliefs } from "./2026-11-26-06-vat-bad-debt-reliefs";
import { providerNetworkHealth } from "./2026-11-26-07-provider-network-health";
import { payerRetention } from "./2026-11-26-08-payer-retention";
import { operatorControls } from "./2026-11-26-09-operator-controls";
import { recordedRefunds } from "./2026-11-26-10-recorded-refunds";
import { refundTransferClock } from "./2026-11-26-11-refund-transfer-clock";
import { refundScreening } from "./2026-11-26-12-refund-screening";
import { receiptAttemptAssets } from "./2026-11-28-01-receipt-attempt-assets";
import { attemptPayerPhones } from "./2026-11-28-02-attempt-payer-phones";
import { attemptReceivingAccounts } from "./2026-11-28-03-attempt-receiving-accounts";
import { x402Payments } from "./2026-11-28-04-x402-payments";
import { captureSourceIds } from "./2026-11-28-05-capture-source-ids";
import { promptGiveUpTimes } from "./2026-11-28-06-prompt-give-up-times";
import { networkHoldSettlement } from "./2026-11-28-07-network-hold-settlement";
import { dropEmailDeliveries } from "./2026-11-28-08-drop-email-deliveries";
import { dropCompletedPluginHooks } from "./2026-11-28-09-drop-completed-plugin-hooks";
import { schemaCleanup } from "./2026-11-28-10-schema-cleanup";
import { refundPayerInline } from "./2026-11-28-12-refund-payer-inline";
import { portalSessions } from "./2026-11-28-13-portal-sessions";
import { receiptNeutralColumns } from "./2026-11-28-14-receipt-neutral-columns";
import { endpointSecrets } from "./2026-11-28-15-endpoint-secrets";
import { paymentIntentWindowIndexes } from "./2026-11-28-16-payment-intent-window-indexes";
import { usageEventCustomerNameIndex } from "./2026-11-30-01-usage-event-customer-name-index";
import { paymentAttemptPayerIndex } from "./2026-11-30-02-payment-attempt-payer-index";
import { checkoutSessionPaymentLinkIndex } from "./2026-11-30-03-checkout-session-payment-link-index";
import { eventTypeCreatedIndex } from "./2026-11-30-04-event-type-created-index";
import { paymentAttemptHintKeyIndex } from "./2026-11-30-05-payment-attempt-hint-key-index";
import { paymentAttemptHintKeys } from "./2026-11-30-06-payment-attempt-hint-keys";
import { reportDateIndexes } from "./2026-11-30-07-report-date-indexes";
import { discountTrialIndexes } from "./2026-11-30-08-discount-trial-indexes";
import { invoiceCustomerIdIndex } from "./2026-11-30-09-invoice-customer-id-index";
import { callbackReceiptLookupIndexes } from "./2026-11-30-10-callback-receipt-lookup-indexes";
import { callbackReceiptNumbers } from "./2026-11-30-11-callback-receipt-numbers";
import { foreignKeyLookupIndexes } from "./2026-11-30-12-foreign-key-lookup-indexes";
import { unscopedEventsIndex } from "./2026-11-30-13-unscoped-events-index";
import { sendInvoiceCollectionMethod } from "./2026-12-17-01-send-invoice-collection-method";
import { paymentAttemptFlows } from "./2026-12-27-01-payment-attempt-flows";
import { currencyRegistry } from "./2026-12-27-02-currency-registry";
import { providerReferences } from "./2026-12-27-03-provider-references";
export { reverseProviderLedgerAccounts } from "./reverse-provider-ledger-accounts";

export const MIGRATION_STEPS: readonly MigrationStep[] = [
	providerLedgerAccounts,
	paymentIntentProgressFold,
	providerTypeRetype,
	providerColumnNames,
	payerIdentifiers,
	paymentReceiptColumns,
	paymentReceiptStatusBackfill,
	paymentReceiptKey,
	payerHashes,
	currencyColumns,
	invoiceVatBasisColumn,
	invoiceVatBasisClearDrafts,
	perCurrencyBalances,
	discountValueSplit,
	dropIntentProviderColumns,
	paymentReceiptAllocationsBackfill,
	providerRequestColumns,
	eventSequence,
	vatBadDebtReliefs,
	providerNetworkHealth,
	payerRetention,
	operatorControls,
	recordedRefunds,
	refundTransferClock,
	refundScreening,
	receiptAttemptAssets,
	attemptPayerPhones,
	attemptReceivingAccounts,
	x402Payments,
	captureSourceIds,
	promptGiveUpTimes,
	networkHoldSettlement,
	dropEmailDeliveries,
	dropCompletedPluginHooks,
	schemaCleanup,
	refundPayerInline,
	portalSessions,
	receiptNeutralColumns,
	endpointSecrets,
	paymentIntentWindowIndexes,
	usageEventCustomerNameIndex,
	paymentAttemptPayerIndex,
	checkoutSessionPaymentLinkIndex,
	eventTypeCreatedIndex,
	paymentAttemptHintKeyIndex,
	paymentAttemptHintKeys,
	reportDateIndexes,
	discountTrialIndexes,
	invoiceCustomerIdIndex,
	callbackReceiptLookupIndexes,
	callbackReceiptNumbers,
	foreignKeyLookupIndexes,
	unscopedEventsIndex,
	sendInvoiceCollectionMethod,
	paymentAttemptFlows,
	currencyRegistry,
	providerReferences,
];
